import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { DailyBonusBotGateway, DailyBonusTestDesign } from './daily-bonus-bot-gateway';
import { guildNotFoundError, validationError } from './daily-bonus-admin.errors';

/**
 * moderation / onboarding の AdminPrismaClient と同じ構造的
 * インターフェース。実体は @herta/db の PrismaClient を module 側で
 * 注入する。本サービスは監査ログの記録と Guild 存在確認だけに使い、
 * ボーナスカードの設定データは持たない (正本は ivrm-web 側)。
 */
export interface DailyBonusAdminPrismaClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  auditLog: {
    create(args: Record<string, unknown>): Promise<unknown>;
  };
}

export const DAILY_BONUS_ADMIN_PRISMA = 'DAILY_BONUS_ADMIN_PRISMA';
export const DAILY_BONUS_BOT_GATEWAY = 'DAILY_BONUS_BOT_GATEWAY';

const DISCORD_ID_PATTERN = /^\d{17,20}$/;
const DESIGN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MEDIA_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_CHARACTER_BYTE_SIZE = 10 * 1024 * 1024;

/** requestId として受け付ける形式 (Bot 側と同じ規則) */
export const DAILY_BONUS_TEST_SEND_REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface DailyBonusChannelsInput {
  actorId?: unknown;
}

export interface DailyBonusTestSendInput {
  actorId?: unknown;
  channelId?: unknown;
  design?: unknown;
  /**
   * 冪等キー。呼び出し側がリトライ時に同じ値を渡すと、Bot 側は
   * 送信済み結果を返して再投稿しない。未指定なら呼び出しごとに
   * 生成する (その場合の再送抑止は同一リクエスト内の伝播まで)。
   */
  requestId?: unknown;
}

@Injectable()
export class DailyBonusAdminService {
  private readonly logger = new Logger(DailyBonusAdminService.name);

  constructor(
    private readonly prisma: DailyBonusAdminPrismaClient,
    private readonly botGateway: DailyBonusBotGateway,
  ) {}

  /** guildId 形式 (400) と Guild 存在 (404) の境界検証。全エンドポイント共通 */
  async assertGuildExists(guildId: string): Promise<void> {
    if (!DISCORD_ID_PATTERN.test(guildId)) {
      throw validationError('guildId の形式が不正です');
    }
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM guilds WHERE id = $1',
      guildId,
    );
    if (!rows || rows.length === 0) throw guildNotFoundError();
  }

  async listChannels(guildId: string, input: DailyBonusChannelsInput) {
    await this.assertGuildExists(guildId);
    requireActorId(input.actorId);
    const items = await this.botGateway.listChannels(guildId);
    return { status: 'ok' as const, items };
  }

  async testSend(guildId: string, input: DailyBonusTestSendInput) {
    await this.assertGuildExists(guildId);
    const actorId = requireActorId(input.actorId);
    const requestId = resolveTestSendRequestId(input.requestId);

    if (typeof input.channelId !== 'string' || !DISCORD_ID_PATTERN.test(input.channelId)) {
      throw validationError('channelId は数字文字列で指定してください');
    }
    const channelId = input.channelId;
    const design = parseDesign(input.design);

    // 監査は Bot へ依頼する前に attempt として記録する (welcome と
    // 同じ方式)。ここで失敗したら送信自体を行わない。結果は送信後の
    // follow-up 行に残すため、「投稿されたのに監査が無い」状態に
    // ならない。
    await this.prisma.auditLog.create({
      data: {
        guildId,
        actorId,
        event: 'daily_bonus.card.test_send',
        targetType: 'channel',
        targetId: channelId,
        changes: {},
        metadata: {
          source: 'dashboard',
          phase: 'attempt',
          requestId,
          designId: design.designId,
          theme: design.theme,
        },
        severity: 'info',
      },
    });

    const result = await this.botGateway.testSend(guildId, { channelId, design, requestId });

    // 結果の記録は best-effort (welcome と同じ理由: 投稿は既に成立
    // しているため、ここで失敗して呼び出し側をエラーにすると
    // リトライで二重投稿になる)。
    try {
      await this.prisma.auditLog.create({
        data: {
          guildId,
          actorId,
          event: 'daily_bonus.card.test_send',
          targetType: 'channel',
          targetId: result.channelId,
          changes: {},
          metadata: {
            source: 'dashboard',
            phase: 'sent',
            requestId,
            designId: design.designId,
            theme: design.theme,
            channelId: result.channelId,
            messageId: result.messageId,
            characterAttached: result.characterAttached,
          },
          severity: 'info',
        },
      });
    } catch (error) {
      this.logger.warn(
        `daily bonus test_send の結果監査に失敗しました (requestId=${requestId}): ${String(error)}`,
      );
    }

    return {
      status: 'sent' as const,
      channelId: result.channelId,
      messageId: result.messageId,
      characterAttached: result.characterAttached,
    };
  }
}

function requireActorId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 128) {
    throw validationError('actorId が不正です');
  }
  return value;
}

function resolveTestSendRequestId(value: unknown): string {
  if (value === undefined || value === null) return randomUUID();
  if (typeof value !== 'string' || !DAILY_BONUS_TEST_SEND_REQUEST_ID_PATTERN.test(value)) {
    throw validationError('requestId の形式が不正です');
  }
  return value;
}

/**
 * デザイン入力の検証。Bot 側 (daily-bonus-test-send.ts) の parse と
 * 同じ規則を複製する (web API が解決した描画最小形だけを受け取る)。
 */
function parseDesign(value: unknown): DailyBonusTestDesign {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw validationError('design が不正です');
  }
  const source = value as Record<string, unknown>;
  const designId = typeof source.designId === 'string' ? source.designId.trim() : '';
  if (!DESIGN_ID_PATTERN.test(designId)) {
    throw validationError('design.designId の形式が不正です');
  }
  if (source.theme !== 'herta' && source.theme !== 'cyrene') {
    throw validationError('design.theme が不正です');
  }
  const design: DailyBonusTestDesign = { designId, theme: source.theme };
  if (source.characterMediaId !== undefined && source.characterMediaId !== null) {
    if (
      typeof source.characterMediaId !== 'string' ||
      !MEDIA_ID_PATTERN.test(source.characterMediaId)
    ) {
      throw validationError('design.characterMediaId の形式が不正です');
    }
    design.characterMediaId = source.characterMediaId;
  }
  if (source.characterMimeType !== undefined && source.characterMimeType !== null) {
    if (typeof source.characterMimeType !== 'string' || source.characterMimeType.length > 128) {
      throw validationError('design.characterMimeType が不正です');
    }
    design.characterMimeType = source.characterMimeType;
  }
  if (source.characterByteSize !== undefined && source.characterByteSize !== null) {
    if (
      typeof source.characterByteSize !== 'number' ||
      !Number.isSafeInteger(source.characterByteSize) ||
      source.characterByteSize < 0 ||
      source.characterByteSize > MAX_CHARACTER_BYTE_SIZE
    ) {
      throw validationError('design.characterByteSize が不正です');
    }
    design.characterByteSize = source.characterByteSize;
  }
  for (const key of ['focalX', 'focalY'] as const) {
    const entry = source[key];
    if (entry !== undefined) {
      if (typeof entry !== 'number' || !Number.isFinite(entry) || entry < 0 || entry > 1) {
        throw validationError(`design.${key} が不正です`);
      }
      design[key] = entry;
    }
  }
  return design;
}
