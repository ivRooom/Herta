import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { splitByJstDay, splitByJstHour } from '@herta/shared';
import { guildNotFoundError, validationError } from './external-game-sessions.errors';

/**
 * 外部ゲームセッション (iOS ショートカット等、Discord presence 以外の経路) の
 * 受け口サービス (#1245)。Moderation Admin サービスと同じ構造的インターフェースで、
 * 実体は @herta/db の PrismaClient を module 側で注入する。
 *
 * セッションの正本は community_external_game_sessions (presence 由来の
 * community_game_sessions とは独立。Bot 再起動時の reset の影響を受けない)。
 * 終了時に presence 経路と同じ按分で community_game_activity_daily と
 * community_game_activity_hourly_daily へ加算する (application_id は番兵 '')。
 */
export interface ExternalGameSessionRow {
  id: string;
  guildId: string;
  userId: string;
  activityName: string;
  source: string;
  startedAt: Date;
  endedAt: Date | null;
  endReason: string | null;
  startEventId: string;
  endEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface ExternalGameSessionDelegate {
  findFirst(args: { where: Record<string, unknown> }): Promise<ExternalGameSessionRow | null>;
  create(args: { data: Record<string, unknown> }): Promise<ExternalGameSessionRow>;
  update(args: {
    where: { id: string };
    data: Record<string, unknown>;
  }): Promise<ExternalGameSessionRow>;
}

interface GameActivityDailyDelegate {
  upsert(args: {
    where: Record<string, unknown>;
    create: Record<string, unknown>;
    update: Record<string, unknown>;
  }): Promise<unknown>;
}

export interface ExternalGameSessionsPrismaClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $transaction<T>(callback: (tx: ExternalGameSessionsPrismaClient) => Promise<T>): Promise<T>;
  communityExternalGameSession: ExternalGameSessionDelegate;
  communityGameActivityDaily: GameActivityDailyDelegate;
  communityGameActivityHourlyDaily: GameActivityDailyDelegate;
}

export const EXTERNAL_GAME_SESSIONS_PRISMA = 'EXTERNAL_GAME_SESSIONS_PRISMA';

/** 1セッションの計上上限 (12時間)。超えた分は数えず end_reason='cap' で締める。 */
export const EXTERNAL_GAME_SESSION_MAX_SECONDS = 12 * 60 * 60;
/** occurredAt がサーバー時刻からこの幅を超えてずれていたらサーバー時刻を採用する。 */
export const EXTERNAL_GAME_SESSION_OCCURRED_AT_TOLERANCE_MS = 5 * 60 * 1000;
export const EXTERNAL_GAME_SESSION_DEFAULT_SOURCE = 'ios_shortcut';
/** community_game_activity_daily 側の「application_id 未収集」を表す番兵 (bot 側と同一)。 */
const GAME_APPLICATION_ID_UNKNOWN = '';

const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_PATTERN = /^[a-z0-9_]{1,32}$/;

export interface ExternalGameSessionEventInput {
  discordUserId?: unknown;
  guildId?: unknown;
  eventId?: unknown;
  event?: unknown;
  game?: unknown;
  occurredAt?: unknown;
  source?: unknown;
  endReason?: unknown;
}

export interface NormalizedExternalGameSessionEvent {
  discordUserId: string;
  guildId: string;
  eventId: string;
  event: 'start' | 'stop';
  game: string;
  occurredAt: Date;
  source: string;
  endReason: 'closed' | 'manual';
}

export interface ExternalGameSessionEventResult {
  ok: true;
  state: 'started' | 'stopped' | 'already';
  sessionId?: string;
  countedSeconds: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireSnowflake(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SNOWFLAKE_PATTERN.test(value)) {
    throw validationError(`${field} の形式が不正です`);
  }
  return value;
}

/** 中継 body の検証と正規化。ゲーム名は既存日次と同じく trim + 128文字切り。 */
export function normalizeExternalGameSessionEvent(
  body: unknown,
  now: Date,
): NormalizedExternalGameSessionEvent {
  if (!isRecord(body)) throw validationError('リクエストボディが不正です');
  const input = body as ExternalGameSessionEventInput;

  const discordUserId = requireSnowflake(input.discordUserId, 'discordUserId');
  const guildId = requireSnowflake(input.guildId, 'guildId');

  if (typeof input.eventId !== 'string' || !UUID_PATTERN.test(input.eventId)) {
    throw validationError('eventId の形式が不正です');
  }
  if (input.event !== 'start' && input.event !== 'stop') {
    throw validationError('event の形式が不正です');
  }
  if (typeof input.game !== 'string') throw validationError('game の形式が不正です');
  const game = input.game.trim().slice(0, 128);
  if (!game) throw validationError('game が空です');

  let occurredAt = now;
  if (input.occurredAt !== undefined) {
    if (typeof input.occurredAt !== 'string') {
      throw validationError('occurredAt の形式が不正です');
    }
    const parsed = new Date(input.occurredAt);
    if (Number.isNaN(parsed.getTime())) throw validationError('occurredAt の形式が不正です');
    // 端末時刻のずれで JST 日境界を壊さないため、±5分を超えたらサーバー時刻を使う
    occurredAt =
      Math.abs(parsed.getTime() - now.getTime()) > EXTERNAL_GAME_SESSION_OCCURRED_AT_TOLERANCE_MS
        ? now
        : parsed;
  }

  let source = EXTERNAL_GAME_SESSION_DEFAULT_SOURCE;
  if (input.source !== undefined) {
    if (typeof input.source !== 'string' || !SOURCE_PATTERN.test(input.source)) {
      throw validationError('source の形式が不正です');
    }
    source = input.source;
  }

  let endReason: 'closed' | 'manual' = 'closed';
  if (input.endReason !== undefined) {
    if (input.endReason !== 'closed' && input.endReason !== 'manual') {
      throw validationError('endReason の形式が不正です');
    }
    endReason = input.endReason;
  }

  return {
    discordUserId,
    guildId,
    eventId: input.eventId,
    event: input.event,
    game,
    occurredAt,
    source,
    endReason,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

@Injectable()
export class ExternalGameSessionsService {
  constructor(private readonly prisma: ExternalGameSessionsPrismaClient) {}

  async handleEvent(
    body: unknown,
    now: Date = new Date(),
  ): Promise<ExternalGameSessionEventResult> {
    const event = normalizeExternalGameSessionEvent(body, now);
    try {
      return await this.prisma.$transaction((tx) => this.handleEventInTransaction(tx, event));
    } catch (error) {
      // 並行到着で部分ユニークインデックス / event_id ユニークに触れた場合は
      // 「既に処理済み」として冪等に応答する (先行処理が正)。
      if (isUniqueViolation(error)) return { ok: true, state: 'already', countedSeconds: 0 };
      throw error;
    }
  }

  private async handleEventInTransaction(
    tx: ExternalGameSessionsPrismaClient,
    event: NormalizedExternalGameSessionEvent,
  ): Promise<ExternalGameSessionEventResult> {
    const guilds = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM guilds WHERE id = $1',
      event.guildId,
    );
    if (!guilds[0]) throw guildNotFoundError();

    // 冪等: 同じ eventId の再送は、開始・終了どちらの行に残っていても再処理しない
    const duplicated = await tx.communityExternalGameSession.findFirst({
      where: { OR: [{ startEventId: event.eventId }, { endEventId: event.eventId }] },
    });
    if (duplicated) {
      return { ok: true, state: 'already', sessionId: duplicated.id, countedSeconds: 0 };
    }

    const open = await tx.communityExternalGameSession.findFirst({
      where: {
        guildId: event.guildId,
        userId: event.discordUserId,
        activityName: event.game,
        endedAt: null,
      },
    });

    if (event.event === 'start') {
      let countedSeconds = 0;
      if (open) {
        // 同ゲームの再開始: 旧セッションを superseded で締めてから新規開始する
        countedSeconds = await this.closeSession(tx, open, event.occurredAt, 'superseded', null);
      }
      const created = await tx.communityExternalGameSession.create({
        data: {
          id: randomUUID(),
          guildId: event.guildId,
          userId: event.discordUserId,
          activityName: event.game,
          source: event.source,
          startedAt: event.occurredAt,
          startEventId: event.eventId,
        },
      });
      return { ok: true, state: 'started', sessionId: created.id, countedSeconds };
    }

    if (!open) return { ok: true, state: 'already', countedSeconds: 0 };
    const countedSeconds = await this.closeSession(
      tx,
      open,
      event.occurredAt,
      event.endReason,
      event.eventId,
    );
    return { ok: true, state: 'stopped', sessionId: open.id, countedSeconds };
  }

  /**
   * セッションを締め、[startedAt, effectiveEnd) を JST 日境界・時間境界で
   * 按分して日次/時間帯別テーブルへ加算する。12時間を超える分は数えず、
   * その場合は理由を 'cap' に倒す (lazy cap)。
   */
  private async closeSession(
    tx: ExternalGameSessionsPrismaClient,
    session: ExternalGameSessionRow,
    rawEndedAt: Date,
    endReason: 'closed' | 'manual' | 'superseded',
    endEventId: string | null,
  ): Promise<number> {
    const capEnd = new Date(session.startedAt.getTime() + EXTERNAL_GAME_SESSION_MAX_SECONDS * 1000);
    const capped = rawEndedAt > capEnd;
    let effectiveEnd = capped ? capEnd : rawEndedAt;
    if (effectiveEnd < session.startedAt) effectiveEnd = session.startedAt;

    await tx.communityExternalGameSession.update({
      where: { id: session.id },
      data: {
        endedAt: effectiveEnd,
        endReason: capped ? 'cap' : endReason,
        endEventId,
      },
    });

    let total = 0;
    for (const chunk of splitByJstDay(session.startedAt, effectiveEnd)) {
      total += chunk.seconds;
      await tx.communityGameActivityDaily.upsert({
        where: {
          guildId_userId_activityName_applicationId_activityDate: {
            guildId: session.guildId,
            userId: session.userId,
            activityName: session.activityName,
            applicationId: GAME_APPLICATION_ID_UNKNOWN,
            activityDate: chunk.date,
          },
        },
        create: {
          guildId: session.guildId,
          userId: session.userId,
          activityName: session.activityName,
          applicationId: GAME_APPLICATION_ID_UNKNOWN,
          activityDate: chunk.date,
          value: BigInt(chunk.seconds),
        },
        update: { value: { increment: BigInt(chunk.seconds) } },
      });
    }
    for (const chunk of splitByJstHour(session.startedAt, effectiveEnd)) {
      await tx.communityGameActivityHourlyDaily.upsert({
        where: {
          guildId_userId_activityName_applicationId_activityDate_hour: {
            guildId: session.guildId,
            userId: session.userId,
            activityName: session.activityName,
            applicationId: GAME_APPLICATION_ID_UNKNOWN,
            activityDate: chunk.date,
            hour: chunk.hour,
          },
        },
        create: {
          guildId: session.guildId,
          userId: session.userId,
          activityName: session.activityName,
          applicationId: GAME_APPLICATION_ID_UNKNOWN,
          activityDate: chunk.date,
          hour: chunk.hour,
          value: BigInt(chunk.seconds),
        },
        update: { value: { increment: BigInt(chunk.seconds) } },
      });
    }
    return total;
  }
}
