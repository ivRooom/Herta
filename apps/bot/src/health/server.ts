import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@herta/logger';
import {
  parseGuildBotProfileUpdate,
  type GuildBotProfile,
  type GuildBotProfileUpdate,
} from '../profile/guild-bot-profile.js';
import { fetchGuildCommandCatalog, GuildCommandCatalogError } from './command-catalog.js';
import type { HealthConfig } from './config.js';
import {
  fetchGuildArchivedForumThreads,
  GuildForumThreadCatalogError,
} from './forum-thread-catalog.js';
import type { GuildConfigurationOptions } from './guild-options.js';
import type { GuildMemberOption } from './guild-members.js';
import {
  createGuildRole,
  deleteGuildRole,
  GuildRoleMutationError,
  parseGuildRoleCreateInput,
} from './guild-role-mutations.js';
import { isAuthorizedInternalApiRequest, isConfiguredInternalApiSecret } from './internal-auth.js';
import { parseManualBirthdayDeliveryInput } from './manual-birthday-delivery-input.js';
import {
  parseOnboardingWelcomeTestSendInput,
  type OnboardingWelcomeChannelItem,
  type OnboardingWelcomeTestSendResult,
} from './onboarding-welcome.js';
import {
  parseDailyBonusTestSendInput,
  type DailyBonusTestChannelItem,
  type DailyBonusTestSendInput,
  type DailyBonusTestSendResult,
} from './daily-bonus-test-send.js';
import { parseMbtiRoleReconciliationInput } from './mbti-role-reconciliation-input.js';
import { PhoneChatFetchError, type PhoneChatThreadMessages } from './phone-chat.js';
import type { ManualBirthdayDeliveryResult } from '../plugins/birthday-role.js';
import type { MbtiRoleReconciliationResult } from '../plugins/mbti-roles.js';
import {
  GuildMessageStudioSendError,
  parseGuildMessageStudioSendInput,
  sendGuildMessageStudioMessage,
} from './message-studio-send.js';
import {
  ReleaseNotificationSendError,
  parseReleaseNotificationSendInput,
  sendReleaseNotification,
} from './release-notifications-send.js';
import { createUnknownHealthResponse } from './service.js';
import type { HertaHealthResponse, PublicServiceStatus } from './types.js';

export interface HealthHttpServerOptions {
  config: HealthConfig;
  logger: Logger;
  version: string;
  getHealth: () => Promise<HertaHealthResponse>;
  getGuildOptions?: (guildId: string) => Promise<GuildConfigurationOptions | null>;
  searchGuildMembers?: (
    guildId: string,
    query: string,
    limit: number,
  ) => Promise<GuildMemberOption[] | null>;
  getGuildBotProfile?: (guildId: string) => Promise<GuildBotProfile | null>;
  updateGuildBotProfile?: (
    guildId: string,
    input: GuildBotProfileUpdate,
  ) => Promise<GuildBotProfile | null>;
  reconcileMbtiRole?: (
    guildId: string,
    input: { discordUserId: string; resultType: string },
  ) => Promise<MbtiRoleReconciliationResult | null>;
  runManualBirthdayDelivery?: (
    guildId: string,
    input: { discordUserId: string; localDate: string },
  ) => Promise<ManualBirthdayDeliveryResult>;
  getOnboardingWelcomeChannels?: (
    guildId: string,
  ) => Promise<OnboardingWelcomeChannelItem[] | null>;
  getPhoneChatMessages?: (
    guildId: string,
    threadId: string,
    limit: number,
    after?: string,
  ) => Promise<PhoneChatThreadMessages | null>;
  runOnboardingWelcomeTestSend?: (
    guildId: string,
    input: { channelId: string; deadlineAt?: number; requestId?: string },
  ) => Promise<OnboardingWelcomeTestSendResult>;
  getDailyBonusTestChannels?: (guildId: string) => Promise<DailyBonusTestChannelItem[] | null>;
  runDailyBonusTestSend?: (
    guildId: string,
    input: DailyBonusTestSendInput,
  ) => Promise<DailyBonusTestSendResult>;
  internalApiSecret?: string;
  releaseNotifyEnabled?: boolean;
  releaseNotifySecret?: string;
  now?: () => Date;
  uptimeSeconds?: () => number;
}

const HTTP_STATUS_BY_HEALTH: Record<PublicServiceStatus, number> = {
  operational: 200,
  degraded: 200,
  maintenance: 200,
  outage: 503,
  unknown: 503,
};

const MAX_INTERNAL_JSON_BODY_BYTES = 1_500_000;

/** Onboarding テスト送信の Bot 側期限。呼び出し側 gateway の打ち切り (30秒) より短く置く */
const ONBOARDING_WELCOME_TEST_SEND_DEADLINE_MS = 25_000;
/** ボーナスカード テスト送信の Bot 側期限 (welcome と同じ考え方) */
const DAILY_BONUS_TEST_SEND_DEADLINE_MS = 25_000;
const MAX_MESSAGE_STUDIO_INTERNAL_BODY_BYTES = 30_000_000;
const MAX_GUILD_ROLE_MUTATION_BODY_BYTES = 8 * 1024;

class RequestBodyTooLargeError extends Error {}
class InvalidJsonBodyError extends Error {}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('health endpoint timeout')), timeoutMs);
  });

  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const contentLength = Number(request.headers['content-length'] ?? '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    request.resume();
    throw new RequestBodyTooLargeError();
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;

    request.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(buffer);
    });
    request.once('error', reject);
    request.once('end', () => {
      if (tooLarge) {
        reject(new RequestBodyTooLargeError());
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
      } catch {
        reject(new InvalidJsonBodyError());
      }
    });
  });
}

export class HealthHttpServer {
  private readonly server: Server;
  private readonly now: () => Date;
  private readonly uptimeSeconds: () => number;

  constructor(private readonly options: HealthHttpServerOptions) {
    this.now = options.now ?? (() => new Date());
    this.uptimeSeconds = options.uptimeSeconds ?? (() => process.uptime());
    this.server = createServer((request, response) => {
      void this.handleRequest(request, response);
    });
  }

  async start(): Promise<void> {
    if (this.server.listening) return;

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.options.config.port, this.options.config.host);
    });

    const address = this.server.address();
    const port = typeof address === 'object' && address ? address.port : this.options.config.port;
    this.options.logger.info(
      { host: this.options.config.host, port },
      `Herta health endpoint listening on ${this.options.config.host}:${port}`,
    );
  }

  async stop(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()));
    });
  }

  getAddress(): AddressInfo | null {
    const address = this.server.address();
    return typeof address === 'object' ? address : null;
  }

  private async handleRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
  ): Promise<void> {
    const method = request.method ?? 'GET';
    const requestUrl = new URL(request.url ?? '/', 'http://localhost');
    const pathname = requestUrl.pathname;

    const guildArchivedForumThreadsMatch =
      /^\/internal\/guilds\/(\d{17,20})\/message-studio\/forums\/(\d{17,20})\/threads$/u.exec(
        pathname,
      );
    if (guildArchivedForumThreadsMatch) {
      await this.handleArchivedForumThreadsRequest(
        request,
        response,
        method,
        guildArchivedForumThreadsMatch[1]!,
        guildArchivedForumThreadsMatch[2]!,
        requestUrl,
      );
      return;
    }

    const guildMessageStudioMatch = /^\/internal\/guilds\/(\d+)\/message-studio\/send$/u.exec(
      pathname,
    );
    if (guildMessageStudioMatch) {
      await this.handleMessageStudioSendRequest(
        request,
        response,
        method,
        guildMessageStudioMatch[1]!,
      );
      return;
    }

    if (pathname === '/internal/release-notifications/send') {
      await this.handleReleaseNotificationSendRequest(request, response, method);
      return;
    }

    const guildRoleMutationMatch = /^\/internal\/guilds\/(\d+)\/roles(?:\/(\d+))?$/u.exec(pathname);
    if (guildRoleMutationMatch) {
      await this.handleGuildRoleMutationRequest(
        request,
        response,
        method,
        guildRoleMutationMatch[1]!,
        guildRoleMutationMatch[2] ?? null,
      );
      return;
    }

    const guildCommandCatalogMatch = /^\/internal\/guilds\/(\d+)\/commands$/u.exec(pathname);
    if (guildCommandCatalogMatch) {
      await this.handleGuildCommandCatalogRequest(
        request,
        response,
        method,
        guildCommandCatalogMatch[1]!,
      );
      return;
    }

    const guildBotProfileMatch = /^\/internal\/guilds\/(\d+)\/bot-profile$/u.exec(pathname);
    if (guildBotProfileMatch) {
      await this.handleGuildBotProfileRequest(request, response, method, guildBotProfileMatch[1]!);
      return;
    }

    const mbtiRoleReconciliationMatch =
      /^\/internal\/guilds\/(\d+)\/mbti\/role-reconciliation$/u.exec(pathname);
    if (mbtiRoleReconciliationMatch) {
      await this.handleMbtiRoleReconciliationRequest(
        request,
        response,
        method,
        mbtiRoleReconciliationMatch[1]!,
      );
      return;
    }

    const manualBirthdayDeliveryMatch =
      /^\/internal\/guilds\/(\d+)\/birthday\/manual-delivery$/u.exec(pathname);
    if (manualBirthdayDeliveryMatch) {
      await this.handleManualBirthdayDeliveryRequest(
        request,
        response,
        method,
        manualBirthdayDeliveryMatch[1]!,
      );
      return;
    }

    const guildMemberSearchMatch = /^\/internal\/guilds\/(\d+)\/members$/u.exec(pathname);
    if (guildMemberSearchMatch) {
      const internalApiSecret = this.options.internalApiSecret;
      if (!isConfiguredInternalApiSecret(internalApiSecret)) {
        this.sendJson(response, 503, { status: 'internal_api_not_configured' });
        return;
      }
      if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
        this.sendJson(response, 401, { status: 'unauthorized' });
        return;
      }
      if (method !== 'GET') {
        response.setHeader('Allow', 'GET');
        this.sendJson(response, 405, { status: 'method_not_allowed' });
        return;
      }
      if (!this.options.searchGuildMembers) {
        this.sendJson(response, 404, { status: 'not_found' });
        return;
      }

      const query = requestUrl.searchParams.get('query')?.trim() ?? '';
      if (!/^\d{17,20}$/u.test(query) && query.length < 2) {
        this.sendJson(response, 400, { status: 'query_too_short' });
        return;
      }
      const requestedLimit = Number.parseInt(requestUrl.searchParams.get('limit') ?? '20', 10);
      const limit = Number.isFinite(requestedLimit)
        ? Math.max(1, Math.min(20, requestedLimit))
        : 20;
      try {
        const members = await withTimeout(
          this.options.searchGuildMembers(guildMemberSearchMatch[1]!, query, limit),
          this.options.config.checkTimeoutMs + 2_000,
        );
        if (!members) {
          this.sendJson(response, 404, { status: 'guild_not_found' });
          return;
        }
        this.sendJson(response, 200, { members });
      } catch {
        this.sendJson(response, 503, { status: 'unavailable' });
      }
      return;
    }

    const onboardingChannelsMatch = /^\/internal\/guilds\/(\d+)\/onboarding\/channels$/u.exec(
      pathname,
    );
    if (onboardingChannelsMatch) {
      await this.handleOnboardingWelcomeChannelsRequest(
        request,
        response,
        method,
        onboardingChannelsMatch[1]!,
      );
      return;
    }

    const onboardingTestSendMatch = /^\/internal\/guilds\/(\d+)\/onboarding\/test-send$/u.exec(
      pathname,
    );
    if (onboardingTestSendMatch) {
      await this.handleOnboardingWelcomeTestSendRequest(
        request,
        response,
        method,
        onboardingTestSendMatch[1]!,
      );
      return;
    }

    const phoneChatMessagesMatch = /^\/internal\/guilds\/(\d+)\/phone-chat\/messages$/u.exec(
      pathname,
    );
    if (phoneChatMessagesMatch) {
      await this.handlePhoneChatMessagesRequest(
        request,
        response,
        method,
        phoneChatMessagesMatch[1]!,
        requestUrl,
      );
      return;
    }

    const dailyBonusChannelsMatch = /^\/internal\/guilds\/(\d+)\/daily-bonus\/channels$/u.exec(
      pathname,
    );
    if (dailyBonusChannelsMatch) {
      await this.handleDailyBonusTestChannelsRequest(
        request,
        response,
        method,
        dailyBonusChannelsMatch[1]!,
      );
      return;
    }

    const dailyBonusTestSendMatch = /^\/internal\/guilds\/(\d+)\/daily-bonus\/test-send$/u.exec(
      pathname,
    );
    if (dailyBonusTestSendMatch) {
      await this.handleDailyBonusTestSendRequest(
        request,
        response,
        method,
        dailyBonusTestSendMatch[1]!,
      );
      return;
    }

    const guildOptionsMatch = /^\/internal\/guilds\/(\d+)\/options$/u.exec(pathname);
    if (guildOptionsMatch) {
      const internalApiSecret = this.options.internalApiSecret;
      if (!isConfiguredInternalApiSecret(internalApiSecret)) {
        this.sendJson(response, 503, { status: 'internal_api_not_configured' });
        return;
      }
      if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
        this.sendJson(response, 401, { status: 'unauthorized' });
        return;
      }
      if (method !== 'GET') {
        response.setHeader('Allow', 'GET');
        this.sendJson(response, 405, { status: 'method_not_allowed' });
        return;
      }
      if (!this.options.getGuildOptions) {
        this.sendJson(response, 404, { status: 'not_found' });
        return;
      }
      try {
        const options = await withTimeout(
          this.options.getGuildOptions(guildOptionsMatch[1]!),
          this.options.config.checkTimeoutMs + 1_000,
        );
        if (!options) {
          this.sendJson(response, 404, { status: 'guild_not_found' });
          return;
        }
        this.sendJson(response, 200, options);
      } catch {
        this.sendJson(response, 503, { status: 'unavailable' });
      }
      return;
    }
    if (pathname !== '/healthz') {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }

    let health: HertaHealthResponse;
    try {
      health = await withTimeout(
        this.options.getHealth(),
        this.options.config.checkTimeoutMs + 250,
      );
    } catch {
      health = createUnknownHealthResponse(this.now(), this.options.version, this.uptimeSeconds());
    }

    this.sendJson(response, HTTP_STATUS_BY_HEALTH[health.status], health);
  }

  private async handleArchivedForumThreadsRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
    forumId: string,
    requestUrl: URL,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }

    const token = process.env['DISCORD_BOT_TOKEN']?.trim();
    if (!token) {
      this.sendJson(response, 503, { status: 'discord_bot_not_configured' });
      return;
    }

    const before = requestUrl.searchParams.get('before')?.trim() || null;
    if (before && before.length > 64) {
      this.sendJson(response, 400, { status: 'invalid_before' });
      return;
    }
    const requestedLimit = Number.parseInt(requestUrl.searchParams.get('limit') ?? '50', 10);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(50, requestedLimit)) : 50;

    try {
      const page = await withTimeout(
        fetchGuildArchivedForumThreads(token, guildId, forumId, before, limit),
        this.options.config.checkTimeoutMs + 5_000,
      );
      this.sendJson(response, 200, page);
    } catch (error) {
      if (error instanceof GuildForumThreadCatalogError) {
        this.options.logger.warn(
          { guildId, forumId, status: error.status, code: error.code, errorName: error.name },
          'Archived Forum Thread Catalog取得に失敗しました',
        );
        this.sendJson(response, error.status, { status: error.code });
        return;
      }
      this.options.logger.error(
        { guildId, forumId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Archived Forum Thread Catalog取得で予期しないエラーが発生しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleGuildRoleMutationRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
    roleId: string | null,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }

    const token = process.env['DISCORD_BOT_TOKEN']?.trim();
    if (!token) {
      this.sendJson(response, 503, { status: 'discord_bot_not_configured' });
      return;
    }

    try {
      if (method === 'POST' && roleId === null) {
        let rawBody: unknown;
        try {
          rawBody = await readJsonBody(request, MAX_GUILD_ROLE_MUTATION_BODY_BYTES);
        } catch (error) {
          this.sendJson(response, error instanceof RequestBodyTooLargeError ? 413 : 400, {
            status:
              error instanceof RequestBodyTooLargeError ? 'payload_too_large' : 'invalid_json',
          });
          return;
        }
        const input = parseGuildRoleCreateInput(rawBody);
        if (!input) {
          this.sendJson(response, 400, { status: 'invalid_role_input' });
          return;
        }
        const role = await createGuildRole(token, guildId, input);
        this.sendJson(response, 201, { role });
        return;
      }

      if (method === 'DELETE' && roleId !== null) {
        const operationId = request.headers['x-herta-operation-id'];
        if (typeof operationId !== 'string') {
          this.sendJson(response, 400, { status: 'missing_operation_id' });
          return;
        }
        const role = await deleteGuildRole(token, guildId, roleId, operationId);
        this.sendJson(response, 200, { deleted: true, role });
        return;
      }

      response.setHeader('Allow', roleId === null ? 'POST' : 'DELETE');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
    } catch (error) {
      if (error instanceof GuildRoleMutationError) {
        this.options.logger.warn(
          { guildId, roleId, status: error.status, errorName: error.name, code: error.code },
          'Discord Role内部操作に失敗しました',
        );
        this.sendJson(response, error.status, { status: error.code });
        return;
      }
      this.options.logger.error(
        { guildId, roleId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Discord Role内部操作で予期しないエラーが発生しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleGuildCommandCatalogRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }

    const token = process.env['DISCORD_BOT_TOKEN']?.trim();
    const applicationId = process.env['DISCORD_CLIENT_ID']?.trim();
    if (!token || !applicationId) {
      this.sendJson(response, 503, { status: 'discord_bot_not_configured' });
      return;
    }

    try {
      const catalog = await withTimeout(
        fetchGuildCommandCatalog(token, applicationId, guildId),
        this.options.config.checkTimeoutMs + 5_000,
      );
      this.sendJson(response, 200, catalog);
    } catch (error) {
      if (error instanceof GuildCommandCatalogError) {
        this.options.logger.warn(
          { guildId, status: error.status, errorName: error.name },
          'Guild Command Catalog取得に失敗しました',
        );
        const status = error.status === 404 || error.status === 429 ? error.status : 503;
        this.sendJson(response, status, {
          status:
            status === 429 ? 'rate_limited' : status === 404 ? 'guild_not_found' : 'unavailable',
        });
        return;
      }
      this.options.logger.error(
        { guildId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Guild Command Catalog取得で予期しないエラーが発生しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleMessageStudioSendRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'POST') {
      response.setHeader('Allow', 'POST');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }

    const token = process.env['DISCORD_BOT_TOKEN']?.trim();
    if (!token) {
      this.sendJson(response, 503, { status: 'discord_bot_not_configured' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_MESSAGE_STUDIO_INTERNAL_BODY_BYTES);
    } catch (error) {
      this.sendJson(response, error instanceof RequestBodyTooLargeError ? 413 : 400, {
        status: error instanceof RequestBodyTooLargeError ? 'payload_too_large' : 'invalid_json',
      });
      return;
    }

    const input = parseGuildMessageStudioSendInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_message_input' });
      return;
    }

    try {
      const result = await sendGuildMessageStudioMessage(token, guildId, input);
      this.sendJson(response, 201, { result });
    } catch (error) {
      if (error instanceof GuildMessageStudioSendError) {
        this.options.logger.warn(
          { guildId, status: error.status, errorName: error.name },
          'Message Studio内部送信に失敗しました',
        );
        this.sendJson(response, error.status, { status: 'discord_publish_failed' });
        return;
      }
      this.options.logger.error(
        { guildId, errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Message Studio内部送信で予期しないエラーが発生しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleReleaseNotificationSendRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
  ): Promise<void> {
    if (!this.options.releaseNotifyEnabled) {
      this.sendJson(response, 503, { status: 'release_notify_disabled' });
      return;
    }
    const releaseNotifySecret = this.options.releaseNotifySecret;
    if (!isConfiguredInternalApiSecret(releaseNotifySecret)) {
      this.sendJson(response, 503, { status: 'release_notify_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, releaseNotifySecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'POST') {
      response.setHeader('Allow', 'POST');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }

    const token = process.env['DISCORD_BOT_TOKEN']?.trim();
    if (!token) {
      this.sendJson(response, 503, { status: 'discord_bot_not_configured' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
    } catch (error) {
      this.sendJson(response, error instanceof RequestBodyTooLargeError ? 413 : 400, {
        status: error instanceof RequestBodyTooLargeError ? 'payload_too_large' : 'invalid_json',
      });
      return;
    }

    const input = parseReleaseNotificationSendInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_message_input' });
      return;
    }

    try {
      const result = await sendReleaseNotification(token, input);
      this.sendJson(response, 201, { result });
    } catch (error) {
      if (error instanceof ReleaseNotificationSendError) {
        this.options.logger.warn(
          { channelId: input.channelId, status: error.status, errorName: error.name },
          'Release通知の内部送信に失敗しました',
        );
        this.sendJson(response, error.status, { status: 'discord_publish_failed' });
        return;
      }
      this.options.logger.error(
        { errorName: error instanceof Error ? error.name : 'UnknownError' },
        'Release通知の内部送信で予期しないエラーが発生しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleGuildBotProfileRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }

    if (method === 'GET') {
      if (!this.options.getGuildBotProfile) {
        this.sendJson(response, 404, { status: 'not_found' });
        return;
      }
      try {
        const profile = await withTimeout(
          this.options.getGuildBotProfile(guildId),
          this.options.config.checkTimeoutMs + 2_000,
        );
        if (!profile) {
          this.sendJson(response, 404, { status: 'guild_not_found' });
          return;
        }
        this.sendJson(response, 200, { profile });
      } catch (error) {
        this.options.logger.warn(
          { err: error, guildId },
          'Bot Guildプロフィール取得に失敗しました',
        );
        this.sendJson(response, 503, { status: 'unavailable' });
      }
      return;
    }

    if (method === 'PATCH') {
      if (!this.options.updateGuildBotProfile) {
        this.sendJson(response, 404, { status: 'not_found' });
        return;
      }

      let rawBody: unknown;
      try {
        rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          this.sendJson(response, 413, { status: 'payload_too_large' });
          return;
        }
        this.sendJson(response, 400, { status: 'invalid_json' });
        return;
      }

      const input = parseGuildBotProfileUpdate(rawBody);
      if (!input) {
        this.sendJson(response, 400, { status: 'invalid_profile_input' });
        return;
      }

      try {
        const profile = await this.options.updateGuildBotProfile(guildId, input);
        if (!profile) {
          this.sendJson(response, 404, { status: 'guild_not_found' });
          return;
        }
        this.sendJson(response, 200, { profile });
      } catch (error) {
        this.options.logger.warn(
          { err: error, guildId },
          'Bot Guildプロフィール更新に失敗しました',
        );
        this.sendJson(response, 503, { status: 'unavailable' });
      }
      return;
    }

    response.setHeader('Allow', 'GET, PATCH');
    this.sendJson(response, 405, { status: 'method_not_allowed' });
  }

  private async handleMbtiRoleReconciliationRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'PATCH') {
      response.setHeader('Allow', 'PATCH');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.reconcileMbtiRole) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        this.sendJson(response, 413, { status: 'payload_too_large' });
        return;
      }
      this.sendJson(response, 400, { status: 'invalid_json' });
      return;
    }

    const input = parseMbtiRoleReconciliationInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_reconciliation_input' });
      return;
    }

    try {
      const result = await this.options.reconcileMbtiRole(guildId, input);
      if (!result) {
        this.sendJson(response, 404, { status: 'guild_or_member_not_found' });
        return;
      }
      this.sendJson(response, 200, { result });
    } catch (error) {
      this.options.logger.warn(
        { err: error, guildId },
        'MBTI Web診断のRole付与(内部API)に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleManualBirthdayDeliveryRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'POST') {
      response.setHeader('Allow', 'POST');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.runManualBirthdayDelivery) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        this.sendJson(response, 413, { status: 'payload_too_large' });
        return;
      }
      this.sendJson(response, 400, { status: 'invalid_json' });
      return;
    }

    const input = parseManualBirthdayDeliveryInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_manual_delivery_input' });
      return;
    }

    try {
      // Every refusal the plugin can produce (not enabled, out
      // of range, not a recipient, …) rides inside the result
      // as a reason code, so the caller maps one shape; only a
      // thrown failure becomes a transport-level 503.
      const result = await this.options.runManualBirthdayDelivery(guildId, input);
      this.sendJson(response, 200, { result });
    } catch (error) {
      this.options.logger.warn({ err: error, guildId }, '誕生日手動配信(内部API)に失敗しました');
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleOnboardingWelcomeChannelsRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.getOnboardingWelcomeChannels) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    try {
      const items = await withTimeout(
        this.options.getOnboardingWelcomeChannels(guildId),
        this.options.config.checkTimeoutMs + 5_000,
      );
      if (!items) {
        this.sendJson(response, 404, { status: 'guild_not_found' });
        return;
      }
      this.sendJson(response, 200, { items });
    } catch (error) {
      this.options.logger.warn(
        { err: error, guildId },
        'Onboarding Welcomeチャンネル一覧(内部API)の取得に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handlePhoneChatMessagesRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
    requestUrl: URL,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.getPhoneChatMessages) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    const threadId = requestUrl.searchParams.get('threadId')?.trim() ?? '';
    if (!/^\d{17,20}$/u.test(threadId)) {
      this.sendJson(response, 400, { status: 'invalid_thread_id' });
      return;
    }
    const after = requestUrl.searchParams.get('after')?.trim() ?? '';
    if (after && !/^\d{17,20}$/u.test(after)) {
      this.sendJson(response, 400, { status: 'invalid_after' });
      return;
    }
    const requestedLimit = Number.parseInt(requestUrl.searchParams.get('limit') ?? '50', 10);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(50, requestedLimit)) : 50;

    try {
      const page = await withTimeout(
        this.options.getPhoneChatMessages(guildId, threadId, limit, after || undefined),
        this.options.config.checkTimeoutMs + 5_000,
      );
      if (!page) {
        this.sendJson(response, 404, { status: 'guild_not_found' });
        return;
      }
      this.sendJson(response, 200, { thread: page.thread, messages: page.messages });
    } catch (error) {
      if (error instanceof PhoneChatFetchError) {
        this.sendJson(response, error.status, { status: error.code });
        return;
      }
      this.options.logger.warn(
        { err: error, guildId, threadId },
        'スマホチャット中継(内部API)の取得に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleOnboardingWelcomeTestSendRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'POST') {
      response.setHeader('Allow', 'POST');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.runOnboardingWelcomeTestSend) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        this.sendJson(response, 413, { status: 'payload_too_large' });
        return;
      }
      this.sendJson(response, 400, { status: 'invalid_json' });
      return;
    }

    const input = parseOnboardingWelcomeTestSendInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_test_send_input' });
      return;
    }

    try {
      // 投稿可否・プラグイン有効状態などの拒否は結果内の status で
      // 返り、呼び出し側 (apps/api) が契約のエラーコードへ写像する。
      // 呼び出し側 (apps/api) の gateway は 30 秒で打ち切るため、
      // それより前に Bot 側の送信期限を置き、期限切れの投稿
      // (結果を記録できない投稿) を防ぐ。
      const result = await this.options.runOnboardingWelcomeTestSend(guildId, {
        channelId: input.channelId,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        deadlineAt: Date.now() + ONBOARDING_WELCOME_TEST_SEND_DEADLINE_MS,
      });
      if (result.status === 'deadline_exceeded') {
        this.sendJson(response, 503, { status: 'unavailable' });
        return;
      }
      if (result.status === 'sent') {
        this.sendJson(response, 201, {
          result: {
            messageId: result.messageId,
            channelId: result.channelId,
            cardAttached: result.cardAttached,
          },
        });
        return;
      }
      if (result.status === 'guild_not_found') {
        this.sendJson(response, 404, { status: 'guild_not_found' });
        return;
      }
      if (result.status === 'plugin_not_enabled') {
        this.sendJson(response, 409, { status: 'plugin_not_enabled' });
        return;
      }
      if (result.status === 'channel_conflict') {
        this.sendJson(response, 409, { status: 'channel_conflict' });
        return;
      }
      this.sendJson(response, 400, { status: 'channel_not_sendable' });
    } catch (error) {
      this.options.logger.warn(
        { err: error, guildId },
        'Onboarding Welcomeテスト送信(内部API)に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleDailyBonusTestChannelsRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'GET') {
      response.setHeader('Allow', 'GET');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.getDailyBonusTestChannels) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    try {
      const items = await withTimeout(
        this.options.getDailyBonusTestChannels(guildId),
        this.options.config.checkTimeoutMs + 5_000,
      );
      if (!items) {
        this.sendJson(response, 404, { status: 'guild_not_found' });
        return;
      }
      this.sendJson(response, 200, { items });
    } catch (error) {
      this.options.logger.warn(
        { err: error, guildId },
        'Daily Bonusチャンネル一覧(内部API)の取得に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private async handleDailyBonusTestSendRequest(
    request: IncomingMessage,
    response: import('node:http').ServerResponse,
    method: string,
    guildId: string,
  ): Promise<void> {
    const internalApiSecret = this.options.internalApiSecret;
    if (!isConfiguredInternalApiSecret(internalApiSecret)) {
      this.sendJson(response, 503, { status: 'internal_api_not_configured' });
      return;
    }
    if (!isAuthorizedInternalApiRequest(request.headers.authorization, internalApiSecret)) {
      this.sendJson(response, 401, { status: 'unauthorized' });
      return;
    }
    if (method !== 'POST') {
      response.setHeader('Allow', 'POST');
      this.sendJson(response, 405, { status: 'method_not_allowed' });
      return;
    }
    if (!this.options.runDailyBonusTestSend) {
      this.sendJson(response, 404, { status: 'not_found' });
      return;
    }

    let rawBody: unknown;
    try {
      rawBody = await readJsonBody(request, MAX_INTERNAL_JSON_BODY_BYTES);
    } catch (error) {
      if (error instanceof RequestBodyTooLargeError) {
        this.sendJson(response, 413, { status: 'payload_too_large' });
        return;
      }
      this.sendJson(response, 400, { status: 'invalid_json' });
      return;
    }

    const input = parseDailyBonusTestSendInput(rawBody);
    if (!input) {
      this.sendJson(response, 400, { status: 'invalid_test_send_input' });
      return;
    }

    try {
      // 投稿可否などの拒否は結果内の status で返り、呼び出し側
      // (apps/api) が契約のエラーコードへ写像する。gateway の打ち切り
      // (30秒) より前に Bot 側の送信期限を置く (welcome と同じ方式)。
      const result = await this.options.runDailyBonusTestSend(guildId, {
        ...input,
        deadlineAt: Date.now() + DAILY_BONUS_TEST_SEND_DEADLINE_MS,
      });
      if (result.status === 'deadline_exceeded') {
        this.sendJson(response, 503, { status: 'unavailable' });
        return;
      }
      if (result.status === 'sent') {
        this.sendJson(response, 201, {
          result: {
            messageId: result.messageId,
            channelId: result.channelId,
            characterAttached: result.characterAttached,
          },
        });
        return;
      }
      if (result.status === 'guild_not_found') {
        this.sendJson(response, 404, { status: 'guild_not_found' });
        return;
      }
      if (result.status === 'channel_conflict') {
        this.sendJson(response, 409, { status: 'channel_conflict' });
        return;
      }
      this.sendJson(response, 400, { status: 'channel_not_sendable' });
    } catch (error) {
      this.options.logger.warn(
        { err: error, guildId },
        'Daily Bonusテスト送信(内部API)に失敗しました',
      );
      this.sendJson(response, 503, { status: 'unavailable' });
    }
  }

  private sendJson(
    response: import('node:http').ServerResponse,
    statusCode: number,
    payload: object,
  ): void {
    const body = JSON.stringify(payload);
    response.statusCode = statusCode;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    response.end(body);
  }
}
