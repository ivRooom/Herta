import { ModerationValidationError } from './config.js';
import type { ModerationPrismaClient, ModerationTransactionClient } from './service.js';
import type {
  ViolationScoreDetectionKind,
  ViolationScoreThreshold,
  ViolationScoreThresholdAction,
} from './violation-score-config.js';
import {
  selectCrossedViolationScoreThreshold,
  VIOLATION_SCORE_DETECTION_KINDS,
} from './violation-score-config.js';

export interface ModerationViolationScoreEventRecord {
  id: string;
  guildId: string;
  userId: string;
  detectionId: string | null;
  detectionKind: ViolationScoreDetectionKind;
  points: number;
  idempotencyKey: string;
  occurredAt: Date;
  expiresAt: Date;
  createdAt: Date;
}

export interface RecordModerationViolationScoreResult {
  inserted: boolean;
  event: ModerationViolationScoreEventRecord | null;
  scoreBefore: number;
  scoreAfter: number;
  // thresholds を渡した場合のみ設定される。閾値到達の記録は加算と同一
  // トランザクションで書かれるため、加算がコミットされたのに到達記録だけが
  // 失われることはない。
  crossedThreshold: ViolationScoreThreshold | null;
  thresholdAction: ModerationViolationThresholdActionRecord | null;
}

export interface ModerationViolationScoreSummary {
  userId: string;
  currentScore: number;
  activeEventCount: number;
  totalEventCount: number;
  lastViolationAt: Date | null;
}

export interface ModerationViolationOffender {
  userId: string;
  currentScore: number;
  activeEventCount: number;
  lastViolationAt: Date | null;
}

export interface ModerationViolationThresholdActionRecord {
  id: string;
  guildId: string;
  userId: string;
  thresholdPoints: number;
  action: ViolationScoreThresholdAction;
  scoreEventId: string;
  scoreAfter: number;
  idempotencyKey: string;
  createdAt: Date;
}

interface ModerationViolationScoreEventRow {
  id: string;
  guild_id: string;
  user_id: string;
  detection_id: string | null;
  detection_kind: string;
  points: number;
  idempotency_key: string;
  occurred_at: Date;
  expires_at: Date;
  created_at: Date;
}

interface ModerationViolationThresholdActionRow {
  id: string;
  guild_id: string;
  user_id: string;
  threshold_points: number;
  action: string;
  score_event_id: string;
  score_after: number;
  idempotency_key: string;
  created_at: Date;
}

const ALLOWED_DETECTION_KINDS = new Set<string>(VIOLATION_SCORE_DETECTION_KINDS);
const ALLOWED_THRESHOLD_ACTIONS = new Set<string>(['warn', 'timeout', 'kick', 'ban', 'blacklist']);

export function createModerationViolationScoreIdempotencyKey(detectionId: string): string {
  assertUuid(detectionId, '検知ID');
  return `violation-score:${detectionId}`;
}

export function createModerationViolationThresholdActionIdempotencyKey(input: {
  scoreEventId: string;
  thresholdPoints: number;
}): string {
  assertUuid(input.scoreEventId, '点数イベントID');
  return `violation-score-threshold:${input.scoreEventId}:${input.thresholdPoints}`;
}

// 現在値は台帳（履歴）からの集計を正とする。現在値カラムは持たない:
// 減衰（有効期間切れ）を時刻ベースで自然に表現でき、二重管理による
// 集計ずれが起きないため。集計は (guild_id, user_id, expires_at) の
// インデックスで範囲を絞る。
export async function recordModerationViolationScore(
  prisma: ModerationPrismaClient,
  input: {
    guildId: string;
    userId: string;
    detectionId: string;
    detectionKind: ViolationScoreDetectionKind;
    points: number;
    occurredAt: Date;
    decayDays: number;
    // 渡された場合、閾値の跨ぎ判定と到達記録の書き込みを加算と同一
    // トランザクションで行う。省略時は従来どおり加算のみを行う。
    thresholds?: ViolationScoreThreshold[];
  },
): Promise<RecordModerationViolationScoreResult> {
  assertDiscordId(input.guildId, 'Guild ID');
  assertDiscordId(input.userId, 'User ID');
  assertUuid(input.detectionId, '検知ID');
  const detectionKind = normalizeDetectionKind(input.detectionKind);
  const points = normalizePoints(input.points);
  const occurredAt = normalizeDate(input.occurredAt, '検知日時');
  if (!Number.isSafeInteger(input.decayDays) || input.decayDays < 1 || input.decayDays > 365) {
    throw new ModerationValidationError('点数の有効期間が不正です');
  }
  const expiresAt = new Date(occurredAt.getTime() + input.decayDays * 24 * 60 * 60 * 1000);
  const idempotencyKey = createModerationViolationScoreIdempotencyKey(input.detectionId);

  return prisma.$transaction(async (tx) => {
    // 同一 Guild・同一ユーザーへの加算を直列化する。現在値の読み取り→挿入→
    // 閾値判定が競合すると、同じ跨ぎを二重に発火させたり取りこぼしたりする。
    await tx.$queryRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
      `moderation-violation-score:${input.guildId}:${input.userId}`,
    );

    const scoreBefore = await queryCurrentScore(tx, {
      guildId: input.guildId,
      userId: input.userId,
      at: occurredAt,
    });

    const inserted = await tx.$executeRawUnsafe(
      `INSERT INTO moderation_violation_score_events (
         guild_id,
         user_id,
         detection_id,
         detection_kind,
         points,
         idempotency_key,
         occurred_at,
         expires_at
       ) VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      input.guildId,
      input.userId,
      input.detectionId,
      detectionKind,
      points,
      idempotencyKey,
      occurredAt,
      expiresAt,
    );

    if (inserted === 0) {
      // 同一検知の再処理では、既存行が加算前スナップショットに含まれるため
      // scoreBefore がそのまま現在値になる（二重加算しない）。
      const existing = await queryScoreEventByIdempotencyKey(tx, {
        guildId: input.guildId,
        idempotencyKey,
      });
      return {
        inserted: false,
        event: existing,
        scoreBefore,
        scoreAfter: scoreBefore,
        crossedThreshold: null,
        thresholdAction: null,
      };
    }

    const event = await queryScoreEventByIdempotencyKey(tx, {
      guildId: input.guildId,
      idempotencyKey,
    });
    const scoreAfter = scoreBefore + points;

    let crossedThreshold: ViolationScoreThreshold | null = null;
    let thresholdAction: ModerationViolationThresholdActionRecord | null = null;
    if (event && input.thresholds && input.thresholds.length > 0) {
      crossedThreshold = selectCrossedViolationScoreThreshold(
        input.thresholds,
        scoreBefore,
        scoreAfter,
      );
      if (crossedThreshold) {
        // 到達記録は加算と同一トランザクションで書く。別書き込みにすると、
        // その失敗で到達の事実自体が失われ、再処理でも回復できない。
        thresholdAction = await insertViolationThresholdAction(tx, {
          guildId: input.guildId,
          userId: input.userId,
          threshold: crossedThreshold,
          scoreEventId: event.id,
          scoreAfter,
        });
      }
    }

    return { inserted: true, event, scoreBefore, scoreAfter, crossedThreshold, thresholdAction };
  });
}

export async function recordModerationViolationThresholdAction(
  prisma: ModerationPrismaClient,
  input: {
    guildId: string;
    userId: string;
    threshold: ViolationScoreThreshold;
    scoreEventId: string;
    scoreAfter: number;
  },
): Promise<ModerationViolationThresholdActionRecord | null> {
  assertDiscordId(input.guildId, 'Guild ID');
  assertDiscordId(input.userId, 'User ID');
  assertUuid(input.scoreEventId, '点数イベントID');
  if (!ALLOWED_THRESHOLD_ACTIONS.has(input.threshold.action)) {
    throw new ModerationValidationError('閾値処置が不正です');
  }
  if (
    !Number.isSafeInteger(input.threshold.points) ||
    input.threshold.points < 1 ||
    !Number.isSafeInteger(input.scoreAfter) ||
    input.scoreAfter < input.threshold.points
  ) {
    throw new ModerationValidationError('閾値到達情報が不正です');
  }
  return insertViolationThresholdAction(prisma, input);
}

// 閾値到達記録の INSERT 本体。加算と同一トランザクションからも呼べるよう、
// クライアント（通常／トランザクション）を引数で受ける。入力検証は呼び出し側
// （公開関数、または config の normalize 済み閾値）の責務とする。
async function insertViolationThresholdAction(
  client: ModerationTransactionClient,
  input: {
    guildId: string;
    userId: string;
    threshold: ViolationScoreThreshold;
    scoreEventId: string;
    scoreAfter: number;
  },
): Promise<ModerationViolationThresholdActionRecord | null> {
  const idempotencyKey = createModerationViolationThresholdActionIdempotencyKey({
    scoreEventId: input.scoreEventId,
    thresholdPoints: input.threshold.points,
  });

  const rows = await client.$queryRawUnsafe<ModerationViolationThresholdActionRow[]>(
    `INSERT INTO moderation_violation_threshold_actions (
       guild_id,
       user_id,
       threshold_points,
       action,
       score_event_id,
       score_after,
       idempotency_key
     ) VALUES ($1, $2, $3, $4, $5::uuid, $6, $7)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING *`,
    input.guildId,
    input.userId,
    input.threshold.points,
    input.threshold.action,
    input.scoreEventId,
    input.scoreAfter,
    idempotencyKey,
  );
  const row = rows[0];
  return row ? toThresholdActionRecord(row) : null;
}

export async function getModerationViolationScoreSummary(
  prisma: ModerationPrismaClient,
  guildId: string,
  userId: string,
  now: Date = new Date(),
): Promise<ModerationViolationScoreSummary> {
  assertDiscordId(guildId, 'Guild ID');
  assertDiscordId(userId, 'User ID');
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      current_score: bigint | number | string;
      active_count: bigint | number | string;
      total_count: bigint | number | string;
      last_violation_at: Date | null;
    }>
  >(
    `SELECT
       COALESCE(SUM(points) FILTER (WHERE expires_at > $3), 0) AS current_score,
       COUNT(*) FILTER (WHERE expires_at > $3) AS active_count,
       COUNT(*) AS total_count,
       MAX(occurred_at) AS last_violation_at
     FROM moderation_violation_score_events
     WHERE guild_id = $1
       AND user_id = $2`,
    guildId,
    userId,
    now,
  );
  const row = rows[0];
  return {
    userId,
    currentScore: Number(row?.current_score ?? 0),
    activeEventCount: Number(row?.active_count ?? 0),
    totalEventCount: Number(row?.total_count ?? 0),
    lastViolationAt: row?.last_violation_at ?? null,
  };
}

export async function listModerationViolationOffenders(
  prisma: ModerationPrismaClient,
  guildId: string,
  options: { limit?: number; now?: Date } = {},
): Promise<ModerationViolationOffender[]> {
  assertDiscordId(guildId, 'Guild ID');
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const now = options.now ?? new Date();
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      user_id: string;
      current_score: bigint | number | string;
      active_count: bigint | number | string;
      last_violation_at: Date | null;
    }>
  >(
    `SELECT
       user_id,
       SUM(points) AS current_score,
       COUNT(*) AS active_count,
       MAX(occurred_at) AS last_violation_at
     FROM moderation_violation_score_events
     WHERE guild_id = $1
       AND expires_at > $2
     GROUP BY user_id
     HAVING SUM(points) > 0
     ORDER BY current_score DESC, last_violation_at DESC, user_id ASC
     LIMIT $3`,
    guildId,
    now,
    limit,
  );
  return rows.map((row) => ({
    userId: row.user_id,
    currentScore: Number(row.current_score),
    activeEventCount: Number(row.active_count),
    lastViolationAt: row.last_violation_at,
  }));
}

export async function listModerationViolationScoreEvents(
  prisma: ModerationPrismaClient,
  guildId: string,
  userId: string,
  options: { limit?: number; includeExpired?: boolean; now?: Date } = {},
): Promise<Array<ModerationViolationScoreEventRecord & { expired: boolean }>> {
  assertDiscordId(guildId, 'Guild ID');
  assertDiscordId(userId, 'User ID');
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const now = options.now ?? new Date();
  const rows = await prisma.$queryRawUnsafe<ModerationViolationScoreEventRow[]>(
    `SELECT *
     FROM moderation_violation_score_events
     WHERE guild_id = $1
       AND user_id = $2
       AND ($3::boolean = TRUE OR expires_at > $4)
     ORDER BY occurred_at DESC, id DESC
     LIMIT $5`,
    guildId,
    userId,
    options.includeExpired ?? true,
    now,
    limit,
  );
  return rows.map((row) => ({
    ...toScoreEventRecord(row),
    expired: row.expires_at.getTime() <= now.getTime(),
  }));
}

export async function listModerationViolationThresholdActions(
  prisma: ModerationPrismaClient,
  guildId: string,
  options: { userId?: string; limit?: number } = {},
): Promise<ModerationViolationThresholdActionRecord[]> {
  assertDiscordId(guildId, 'Guild ID');
  if (options.userId) assertDiscordId(options.userId, 'User ID');
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const rows = await prisma.$queryRawUnsafe<ModerationViolationThresholdActionRow[]>(
    `SELECT *
     FROM moderation_violation_threshold_actions
     WHERE guild_id = $1
       AND ($2::text IS NULL OR user_id = $2)
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    guildId,
    options.userId ?? null,
    limit,
  );
  return rows.map(toThresholdActionRecord);
}

async function queryCurrentScore(
  tx: ModerationTransactionClient,
  input: { guildId: string; userId: string; at: Date },
): Promise<number> {
  const rows = await tx.$queryRawUnsafe<Array<{ current_score: bigint | number | string }>>(
    `SELECT COALESCE(SUM(points), 0) AS current_score
     FROM moderation_violation_score_events
     WHERE guild_id = $1
       AND user_id = $2
       AND expires_at > $3`,
    input.guildId,
    input.userId,
    input.at,
  );
  return Number(rows[0]?.current_score ?? 0);
}

async function queryScoreEventByIdempotencyKey(
  tx: ModerationTransactionClient,
  input: { guildId: string; idempotencyKey: string },
): Promise<ModerationViolationScoreEventRecord | null> {
  const rows = await tx.$queryRawUnsafe<ModerationViolationScoreEventRow[]>(
    `SELECT *
     FROM moderation_violation_score_events
     WHERE guild_id = $1
       AND idempotency_key = $2
     LIMIT 1`,
    input.guildId,
    input.idempotencyKey,
  );
  const row = rows[0];
  return row ? toScoreEventRecord(row) : null;
}

function toScoreEventRecord(
  row: ModerationViolationScoreEventRow,
): ModerationViolationScoreEventRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    detectionId: row.detection_id,
    detectionKind: normalizeDetectionKind(row.detection_kind),
    points: row.points,
    idempotencyKey: row.idempotency_key,
    occurredAt: row.occurred_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function toThresholdActionRecord(
  row: ModerationViolationThresholdActionRow,
): ModerationViolationThresholdActionRecord {
  if (!ALLOWED_THRESHOLD_ACTIONS.has(row.action)) {
    throw new ModerationValidationError('閾値処置が不正です');
  }
  return {
    id: row.id,
    guildId: row.guild_id,
    userId: row.user_id,
    thresholdPoints: row.threshold_points,
    action: row.action as ViolationScoreThresholdAction,
    scoreEventId: row.score_event_id,
    scoreAfter: row.score_after,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

function normalizeDetectionKind(value: unknown): ViolationScoreDetectionKind {
  if (typeof value !== 'string' || !ALLOWED_DETECTION_KINDS.has(value)) {
    throw new ModerationValidationError('検知種別が不正です');
  }
  return value as ViolationScoreDetectionKind;
}

function normalizePoints(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 100) {
    throw new ModerationValidationError('加算点数が不正です');
  }
  return value;
}

function normalizeDate(value: unknown, label: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new ModerationValidationError(`${label}が不正です`);
  }
  return value;
}

function assertDiscordId(value: string, label: string): void {
  if (!/^\d+$/.test(value)) throw new ModerationValidationError(`${label}が不正です`);
}

function assertUuid(value: string, label: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new ModerationValidationError(`${label}が不正です`);
  }
}
