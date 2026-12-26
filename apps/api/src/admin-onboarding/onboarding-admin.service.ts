import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { OnboardingBotGateway } from './onboarding-bot-gateway';
import { guildNotFoundError, validationError } from './onboarding-admin.errors';
import {
  isDiscordId,
  isRecord,
  isValidWelcomeBackgroundUrl,
  MAX_WELCOME_CARD_TAGLINE_LENGTH,
  MAX_WELCOME_MESSAGE_LENGTH,
  normalizeOnboardingWelcomeConfig,
  WELCOME_CARD_BACKGROUND_PRESETS,
  type OnboardingWelcomeConfig,
} from './onboarding-config';

/**
 * moderation プラグインの ModerationAdminPrismaClient と同じ構造的
 * インターフェース。実体は @herta/db の PrismaClient を module 側で
 * 注入する。
 */
export interface OnboardingAdminPrismaClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $transaction<T>(callback: (tx: OnboardingAdminTransactionClient) => Promise<T>): Promise<T>;
  auditLog: {
    create(args: Record<string, unknown>): Promise<unknown>;
  };
}

export interface OnboardingAdminTransactionClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  auditLog: {
    create(args: Record<string, unknown>): Promise<unknown>;
  };
}

export const ONBOARDING_ADMIN_PRISMA = 'ONBOARDING_ADMIN_PRISMA';
export const ONBOARDING_BOT_GATEWAY = 'ONBOARDING_BOT_GATEWAY';

const ONBOARDING_PLUGIN_ID = 'onboarding';

/**
 * plugins カタログ行の最小値。guild_plugins.plugin_id は plugins.id への
 * FK のため、カタログ行が無い DB では guild_plugins への INSERT が
 * 失敗する。Studio は保存時にカタログ行を upsert するが、この API が
 * 最初の書き込みになる環境でも通るよう、更新トランザクション内で
 * 行の存在を保証する。値の正本は @herta/plugin-catalog の onboarding
 * manifest で、ここに入れるのは mbti 分離 migration
 * (20260925110000_mbti_plugin_split) と同じ最小限の妥当な値
 * (Studio が保存すれば正しい値へ上書きされる)。
 */
const ONBOARDING_CATALOG_ROW = {
  name: 'Onboarding',
  description: '参加・退出メッセージ、ウェルカムカードと新規メンバーへのAuto Roleを提供します',
  version: '1.2.0',
  author: 'Herta',
  category: 'utility',
} as const;

export interface UpdateWelcomeConfigInput {
  actorId?: unknown;
  welcomeEnabled?: unknown;
  welcomeChannelId?: unknown;
  welcomeMessage?: unknown;
  welcomeCardEnabled?: unknown;
  welcomeCardTagline?: unknown;
  welcomeCardBackgroundPreset?: unknown;
  welcomeCardBackgroundUrl?: unknown;
}

export interface TestSendInput {
  actorId?: unknown;
  channelId?: unknown;
  /**
   * 冪等キー。呼び出し側がリトライ時に同じ値を渡すと、Bot 側は
   * 送信済み結果を返して再投稿しない。未指定なら呼び出しごとに
   * 生成する (その場合の再送抑止は同一リクエスト内の伝播まで)。
   * Bot 側 (onboarding-welcome.ts) と同じ形式規則を複製している。
   */
  requestId?: unknown;
}

/** requestId として受け付ける形式 (Bot 側と同じ規則) */
export const TEST_SEND_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

@Injectable()
export class OnboardingAdminService {
  private readonly logger = new Logger(OnboardingAdminService.name);

  constructor(
    private readonly prisma: OnboardingAdminPrismaClient,
    private readonly botGateway: OnboardingBotGateway,
  ) {}

  /** guildId 形式 (400) と Guild 存在 (404) の境界検証。全エンドポイント共通 */
  async assertGuildExists(guildId: string): Promise<void> {
    assertGuildIdFormat(guildId);
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM guilds WHERE id = $1',
      guildId,
    );
    if (!rows[0]) throw guildNotFoundError();
  }

  async getConfig(guildId: string) {
    await this.assertGuildExists(guildId);
    const plugin = await this.getPluginConfig(guildId);
    return { guildId, enabled: plugin.enabled, config: plugin.config };
  }

  async updateConfig(guildId: string, input: UpdateWelcomeConfigInput) {
    await this.assertGuildExists(guildId);
    const actorId = requireActorId(input.actorId);
    const updates = validateConfigUpdates(input);
    if (Object.keys(updates).length === 0) {
      throw validationError('更新するウェルカム設定フィールドがありません');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // guild_plugins.plugin_id の FK 先である plugins カタログ行を
      // 先に保証する (無い DB では後続の INSERT が FK エラーになる)。
      await tx.$executeRawUnsafe(
        `INSERT INTO plugins (id, name, description, version, author, category, is_official, manifest, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, true, '{}'::jsonb, NOW())
         ON CONFLICT (id) DO NOTHING`,
        ONBOARDING_PLUGIN_ID,
        ONBOARDING_CATALOG_ROW.name,
        ONBOARDING_CATALOG_ROW.description,
        ONBOARDING_CATALOG_ROW.version,
        ONBOARDING_CATALOG_ROW.author,
        ONBOARDING_CATALOG_ROW.category,
      );

      // 行が無い場合は空行を先に作ってからロック付きで読み直す。
      // 行が無い状態での upsert 競合は後勝ちで先行パッチを消し得るため、
      // 行の存在を保証してから FOR UPDATE で直列化する。
      await tx.$executeRawUnsafe(
        `INSERT INTO guild_plugins (guild_id, plugin_id, enabled, config, config_version, installed_at, updated_at)
         VALUES ($1, $2, false, '{}'::jsonb, 1, NOW(), NOW())
         ON CONFLICT (guild_id, plugin_id) DO NOTHING`,
        guildId,
        ONBOARDING_PLUGIN_ID,
      );

      const rows = await tx.$queryRawUnsafe<Array<{ enabled: boolean; config: unknown }>>(
        'SELECT enabled, config FROM guild_plugins WHERE guild_id = $1 AND plugin_id = $2 FOR UPDATE',
        guildId,
        ONBOARDING_PLUGIN_ID,
      );
      const current = rows[0];
      const enabled = current?.enabled ?? false;
      const rawConfig = isRecord(current?.config) ? current.config : {};
      const before = normalizeOnboardingWelcomeConfig(rawConfig);
      // 対象キーだけを差し替え、Auto Role・退出メッセージ等の
      // 対象外キーと未知のキーはそのまま保持する
      const mergedRaw: Record<string, unknown> = { ...rawConfig, ...updates };
      const after = normalizeOnboardingWelcomeConfig(mergedRaw);

      await tx.$executeRawUnsafe(
        `UPDATE guild_plugins
           SET config = $3::jsonb,
               config_version = config_version + 1,
               updated_at = NOW()
         WHERE guild_id = $1 AND plugin_id = $2`,
        guildId,
        ONBOARDING_PLUGIN_ID,
        JSON.stringify(mergedRaw),
      );

      await tx.auditLog.create({
        data: {
          guildId,
          actorId,
          event: 'onboarding.config.update',
          targetType: 'guild_plugin_config',
          targetId: guildId,
          changes: { before, after },
          metadata: { source: 'dashboard', pluginId: ONBOARDING_PLUGIN_ID },
          severity: 'info',
        },
      });

      return { guildId, enabled, config: after };
    });
    return result;
  }

  async listChannels(guildId: string) {
    await this.assertGuildExists(guildId);
    const items = await this.botGateway.listChannels(guildId);
    return { items };
  }

  async testSend(guildId: string, input: TestSendInput) {
    await this.assertGuildExists(guildId);
    const actorId = requireActorId(input.actorId);
    const requestId = resolveTestSendRequestId(input.requestId);

    let channelId: string;
    if (input.channelId !== undefined && input.channelId !== null) {
      if (!isDiscordId(input.channelId)) {
        throw validationError('channelId は数字文字列で指定してください');
      }
      channelId = input.channelId;
      // チャンネルが明示された場合は、プラグイン有効判定を Bot 側へ
      // 委ねる。同じ requestId のリトライでは Bot が保持した送信結果
      // をゲートより先に返すため、送信後にプラグインが無効化されて
      // いても投稿済みの結果が返る。新規送信では Bot が
      // plugin_not_enabled を返し、gateway が同じ検証エラーへ
      // 写像するので、呼び出し側から見た拒否の形は変わらない。
    } else {
      // 投稿先が未指定の場合は保存済み設定から決める必要があるため、
      // ここで設定を読み、有効判定も従来どおり先に行う。
      const plugin = await this.getPluginConfig(guildId);
      if (!plugin.enabled) {
        throw validationError('Onboarding プラグインが有効化されていません');
      }
      if (plugin.config.welcomeChannelId) {
        channelId = plugin.config.welcomeChannelId;
      } else {
        throw validationError('投稿先チャンネルが未設定です');
      }
    }

    // 監査は Bot へ依頼する前に attempt として記録する。ここで失敗
    // したら送信自体を行わない。結果 (messageId 等) は送信後の
    // follow-up 行に残し、そちらが失敗しても attempt 行は残るため、
    // 「投稿されたのに監査が無い」状態にはならない。
    await this.prisma.auditLog.create({
      data: {
        guildId,
        actorId,
        event: 'onboarding.welcome.test_send',
        targetType: 'guild_plugin_config',
        targetId: guildId,
        changes: {},
        metadata: {
          source: 'dashboard',
          pluginId: ONBOARDING_PLUGIN_ID,
          channelId,
          requestId,
          outcome: 'attempted',
        },
        severity: 'info',
      },
    });

    const result = await this.botGateway.testSend(guildId, channelId, requestId);

    // 結果の記録は best-effort とする。投稿は既に成立しているため、
    // ここで失敗して呼び出し側をエラーにすると、リトライで二重投稿
    // になる。attempt 行は残るので試行自体は追跡できる。
    try {
      await this.prisma.auditLog.create({
        data: {
          guildId,
          actorId,
          event: 'onboarding.welcome.test_send',
          targetType: 'guild_plugin_config',
          targetId: guildId,
          changes: {},
          metadata: {
            source: 'dashboard',
            pluginId: ONBOARDING_PLUGIN_ID,
            channelId: result.channelId,
            messageId: result.messageId,
            cardAttached: result.cardAttached,
            requestId,
            outcome: 'sent',
          },
          severity: 'info',
        },
      });
    } catch (error) {
      this.logger.warn(
        `ウェルカムテスト送信の結果監査の記録に失敗しました (guildId=${guildId}, messageId=${result.messageId})`,
        error instanceof Error ? error.stack : undefined,
      );
    }

    return {
      status: 'sent' as const,
      channelId: result.channelId,
      messageId: result.messageId,
      cardAttached: result.cardAttached,
    };
  }

  private async getPluginConfig(
    guildId: string,
  ): Promise<{ enabled: boolean; config: OnboardingWelcomeConfig }> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ enabled: boolean; config: unknown }>>(
      'SELECT enabled, config FROM guild_plugins WHERE guild_id = $1 AND plugin_id = $2',
      guildId,
      ONBOARDING_PLUGIN_ID,
    );
    const row = rows[0];
    return {
      enabled: row?.enabled ?? false,
      config: normalizeOnboardingWelcomeConfig(row?.config),
    };
  }
}

export function assertGuildIdFormat(guildId: string): void {
  if (!/^\d+$/.test(guildId)) {
    throw validationError('guildId は数字文字列で指定してください');
  }
}

/**
 * 冪等キーを確定する。呼び出し側指定があれば形式を検証してそのまま
 * 使い (リトライで同じキーが届くことが再送抑止の前提)、無ければ
 * この呼び出し専用のキーを生成する。
 */
function resolveTestSendRequestId(value: unknown): string {
  if (value === undefined || value === null) return randomUUID();
  if (typeof value !== 'string' || !TEST_SEND_REQUEST_ID_PATTERN.test(value)) {
    throw validationError('requestId の形式が不正です');
  }
  return value;
}

function requireActorId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw validationError('actorId が必要です');
  }
  return value.trim();
}

function validateConfigUpdates(input: UpdateWelcomeConfigInput): Partial<OnboardingWelcomeConfig> {
  const updates: Partial<OnboardingWelcomeConfig> = {};

  if (input.welcomeEnabled !== undefined) {
    if (typeof input.welcomeEnabled !== 'boolean') {
      throw validationError('welcomeEnabled は真偽値で指定してください');
    }
    updates.welcomeEnabled = input.welcomeEnabled;
  }
  if (input.welcomeChannelId !== undefined) {
    if (input.welcomeChannelId !== null && !isDiscordId(input.welcomeChannelId)) {
      throw validationError('welcomeChannelId は数字文字列または null で指定してください');
    }
    updates.welcomeChannelId = input.welcomeChannelId as string | null;
  }
  if (input.welcomeMessage !== undefined) {
    if (typeof input.welcomeMessage !== 'string') {
      throw validationError('welcomeMessage は文字列で指定してください');
    }
    const trimmed = input.welcomeMessage.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_WELCOME_MESSAGE_LENGTH) {
      throw validationError(
        `welcomeMessage は1以上${MAX_WELCOME_MESSAGE_LENGTH}文字以内で指定してください`,
      );
    }
    updates.welcomeMessage = trimmed;
  }
  if (input.welcomeCardEnabled !== undefined) {
    if (typeof input.welcomeCardEnabled !== 'boolean') {
      throw validationError('welcomeCardEnabled は真偽値で指定してください');
    }
    updates.welcomeCardEnabled = input.welcomeCardEnabled;
  }
  if (input.welcomeCardTagline !== undefined) {
    if (typeof input.welcomeCardTagline !== 'string') {
      throw validationError('welcomeCardTagline は文字列で指定してください');
    }
    const trimmed = input.welcomeCardTagline.trim();
    // 上限は Unicode code points で数える (bot 側 normalize と同規則)
    if (Array.from(trimmed).length > MAX_WELCOME_CARD_TAGLINE_LENGTH) {
      throw validationError(
        `welcomeCardTagline は${MAX_WELCOME_CARD_TAGLINE_LENGTH}文字以内で指定してください`,
      );
    }
    // 空文字は「タグライン行を出さない」指定として有効
    updates.welcomeCardTagline = trimmed;
  }
  if (input.welcomeCardBackgroundPreset !== undefined) {
    if (
      typeof input.welcomeCardBackgroundPreset !== 'string' ||
      !(WELCOME_CARD_BACKGROUND_PRESETS as readonly string[]).includes(
        input.welcomeCardBackgroundPreset,
      )
    ) {
      throw validationError('welcomeCardBackgroundPreset が不正です');
    }
    updates.welcomeCardBackgroundPreset =
      input.welcomeCardBackgroundPreset as OnboardingWelcomeConfig['welcomeCardBackgroundPreset'];
  }
  if (input.welcomeCardBackgroundUrl !== undefined) {
    if (input.welcomeCardBackgroundUrl !== null) {
      if (
        typeof input.welcomeCardBackgroundUrl !== 'string' ||
        !isValidWelcomeBackgroundUrl(input.welcomeCardBackgroundUrl)
      ) {
        throw validationError('welcomeCardBackgroundUrl は https の URL で指定してください');
      }
      updates.welcomeCardBackgroundUrl = input.welcomeCardBackgroundUrl.trim();
    } else {
      updates.welcomeCardBackgroundUrl = null;
    }
  }

  return updates;
}
