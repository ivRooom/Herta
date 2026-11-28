import { createHash } from 'node:crypto';

import type { Logger } from '@herta/logger';
import {
  beginVcRecapErasureExecution,
  completeVcRecapErasureCase,
  decideVcRecapErasureCase,
  deleteUserVoiceData,
  failVcRecapErasureCase,
  getPrismaClient,
  linkVcRecapErasureCaseTicket,
  listVcRecapUserStorageObjects,
  releaseVcRecapErasureFence,
  resolveVcRecapErasureCaseForDecision,
  VcRecapErasureCaseConflictError,
  type VcRecapErasureCaseRecord,
} from '@herta/db';
import { Pool } from 'pg';

/**
 * #750 T3: erasure 承認ポーリング (services -> worker)。
 *
 * Web 側で privacy チケットが approved / rejected へ遷移すると、services
 * 0008 が ticket_discord_outbox へ kind='erasure_decided' の行 (契約
 * v1.1 の ticket.erasure.decided envelope) を積む。この executor は
 * 専用 claim (claim_ticket_erasure_outbox_v1) でその行だけを受け取り、
 * Herta DB の erasure ケース (T2) へ決定を反映する:
 * - approved: ケース executing -> 既存 deleteUserVoiceData を実行 ->
 *   検証状態つきで record_ticket_erasure_outcome_v1 へ結果を戻し
 *   (ticket.erasure.completed)、ケースを completed にする。チケットは
 *   検証状態 verified のときだけ resolved になる (services 側で固定)。
 * - rejected: ケース rejected + fence 解除 (同意は復活させない)。
 * Discord 配送用 poller とは claim を分けてあり、erasure 行が Discord
 * 側へ流れることはない。フラグ VC_RECAP_ERASURE_TICKET_LINK_ENABLED が
 * OFF の間は main がこの runtime を起動しないため、erasure 行は一切
 * claim されない。
 */

export const TICKET_ERASURE_MAX_ATTEMPTS = 5;

const TICKET_ID_PATTERN = /^TK-[A-F0-9]{12}$/;
const SNOWFLAKE_PATTERN = /^[0-9]{17,20}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TicketErasureOutboxRow {
  id: string;
  ticketId: string;
  payload: unknown;
  attempts: number;
}

export interface TicketErasureDecisionPayload {
  eventId: string;
  ticketId: string;
  status: 'approved' | 'rejected';
  requesterDiscordUserId: string;
  actorDiscordUserId: string | null;
}

export type TicketErasureOutcomePhase = 'executing' | 'completed' | 'failed' | 'rejected';

export interface TicketErasureOutcomeRecord {
  ticketId: string;
  erasureRequestId: string;
  phase: TicketErasureOutcomePhase;
  publicBody: string | null;
  internalBody: string;
  detail: Record<string, unknown>;
  requestId: string;
}

export interface TicketErasureOutboxStore {
  claim(limit: number, maxAttempts: number): Promise<TicketErasureOutboxRow[]>;
  ackConsumed(id: string): Promise<void>;
  ackFailed(id: string, error: string, permanent: boolean, maxAttempts: number): Promise<void>;
  recordOutcome(record: TicketErasureOutcomeRecord): Promise<{ duplicate: boolean }>;
  close(): Promise<void>;
}

export interface TicketErasureDeletionResult {
  deletedSessions: number;
  redactedSessions: number;
}

export interface TicketErasureExecutorDeps {
  resolveCase(input: {
    ticketId: string;
    requesterDiscordUserId: string;
  }): Promise<VcRecapErasureCaseRecord | null>;
  linkCaseTicket(caseId: string, ticketId: string): Promise<VcRecapErasureCaseRecord>;
  decideCase(
    caseId: string,
    decision: 'approved' | 'rejected',
    decidedBy: string | null,
  ): Promise<VcRecapErasureCaseRecord>;
  beginExecution(caseId: string): Promise<VcRecapErasureCaseRecord>;
  executeDeletion(userId: string): Promise<TicketErasureDeletionResult>;
  countCommittedStorageObjects(userId: string): Promise<number | null>;
  completeCase(caseId: string, verifiedAt: Date | null): Promise<VcRecapErasureCaseRecord>;
  failCase(caseId: string): Promise<void>;
  releaseFence(userId: string): Promise<void>;
}

interface PgQueryResult<Row> {
  rows: Row[];
}

interface PgQueryable {
  query<Row>(text: string, values?: unknown[]): Promise<PgQueryResult<Row>>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/** services 0008 が積む ticket.erasure.decided envelope を検証する。 */
export function parseTicketErasureDecisionPayload(
  payload: unknown,
): TicketErasureDecisionPayload | null {
  const record = asRecord(payload);
  if (!record) return null;
  if (record.eventType !== 'ticket.erasure.decided') return null;
  if (typeof record.eventId !== 'string' || !UUID_PATTERN.test(record.eventId)) {
    return null;
  }
  if (typeof record.ticketId !== 'string' || !TICKET_ID_PATTERN.test(record.ticketId)) {
    return null;
  }
  if (record.status !== 'approved' && record.status !== 'rejected') return null;
  if (
    typeof record.requesterDiscordUserId !== 'string' ||
    !SNOWFLAKE_PATTERN.test(record.requesterDiscordUserId)
  ) {
    return null;
  }
  const actor = record.actorDiscordUserId;
  if (actor !== undefined && actor !== null) {
    if (typeof actor !== 'string' || !SNOWFLAKE_PATTERN.test(actor)) return null;
  }
  return {
    eventId: record.eventId,
    ticketId: record.ticketId,
    status: record.status,
    requesterDiscordUserId: record.requesterDiscordUserId,
    actorDiscordUserId: typeof actor === 'string' ? actor : null,
  };
}

/**
 * Discord poller の deriveTicketEventIdV5 と同じ導出 (RFC 4122 v5 風)。
 * outcome 記録の冪等キーに使う: 同じケース・同じフェーズの再記録は
 * services 側の mutation 台帳で duplicate になり、二重記録にならない。
 */
export function deriveTicketErasureOutcomeRequestId(sourceKey: string): string {
  const digest = createHash('sha256').update(`herta-ticket-event:${sourceKey}`).digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function outcomeRequestId(
  erasureCase: VcRecapErasureCaseRecord,
  phase: TicketErasureOutcomePhase,
  decisionRowId?: string,
): string {
  // ライフサイクル系 (executing / completed / rejected) はケース単位で
  // 1回だけ記録する。failed は決定行ごとの試行を監査に残すため行単位。
  const key =
    phase === 'failed'
      ? `ticket-erasure-outcome:${erasureCase.requestId}:failed:${decisionRowId ?? 'unknown'}`
      : `ticket-erasure-outcome:${erasureCase.requestId}:${phase}`;
  return deriveTicketErasureOutcomeRequestId(key);
}

export function buildErasureExecutingInternalBody(erasureCase: VcRecapErasureCaseRecord): string {
  return [
    '録音削除の実行を開始しました（自動記録）。',
    `- 申請ID: ${erasureCase.requestId}`,
    '- 状態: 承認済み → 削除実行中',
  ].join('\n');
}

export interface ErasureVerificationView {
  status: 'verified' | 'pending';
  storageObjectsRemaining: number | null;
}

export function buildErasureCompletedInternalBody(
  erasureCase: VcRecapErasureCaseRecord,
  result: TicketErasureDeletionResult,
  verification: ErasureVerificationView,
): string {
  return [
    '録音削除の実行が完了しました（自動記録）。',
    `- 申請ID: ${erasureCase.requestId}`,
    `- 削除したセッション: ${result.deletedSessions}件`,
    `- 参加記録を除去したセッション: ${result.redactedSessions}件`,
    verification.status === 'verified'
      ? '- 保存データの消去確認: 完了（verified）'
      : '- 保存データの消去確認: 未完了（pending）。確認が取れるまでチケットは解決済みにしません。',
  ].join('\n');
}

export function buildErasureCompletedPublicBody(
  result: TicketErasureDeletionResult,
  verification: ErasureVerificationView,
): string {
  const lines = [
    '録音データの削除が完了しました。',
    `- あなた単独のセッション: ${result.deletedSessions}件 削除`,
    `- 他の参加者もいたセッション: ${result.redactedSessions}件からあなたの参加記録を除去（要約も削除しました）`,
    '⚠️ バックアップ・復元コピーについては、保持期間の経過で消去されます。',
  ];
  if (verification.status !== 'verified') {
    lines.push('保存データの最終確認が完了するまで、このチケットは対応中のままとなります。');
  }
  return lines.join('\n');
}

export function buildErasureFailedInternalBody(
  erasureCase: VcRecapErasureCaseRecord,
  errorName: string,
): string {
  return [
    '録音削除の実行に失敗しました（自動記録）。',
    `- 申請ID: ${erasureCase.requestId}`,
    `- エラー: ${errorName}`,
    '- ケースは failed として記録され、再実行できます。',
  ].join('\n');
}

export function buildErasureRejectedInternalBody(erasureCase: VcRecapErasureCaseRecord): string {
  return [
    '録音削除申請は却下されました（自動記録）。',
    `- 申請ID: ${erasureCase.requestId}`,
    '- 録音の停止措置（fence）は解除しました。削除は実行していません。',
    '- 文字起こし等の同意は復活させていません。再開には本人の再同意が必要です。',
  ].join('\n');
}

export function createTicketErasureOutboxStore(connectionString: string): TicketErasureOutboxStore {
  const pool = new Pool({ connectionString, max: 2 });
  const queryable: PgQueryable = pool;
  return {
    async claim(limit, maxAttempts) {
      // claim は Discord poller と同じく jsonb 配列を返す (items 形式)。
      const result = await queryable.query<{ items: unknown }>(
        'select public.claim_ticket_erasure_outbox_v1($1::integer, $2::integer) as items',
        [limit, maxAttempts],
      );
      const items = result.rows[0]?.items;
      if (!Array.isArray(items)) return [];
      const rows: TicketErasureOutboxRow[] = [];
      for (const item of items) {
        const record = asRecord(item);
        if (!record) continue;
        const outboxId = record['outboxId'];
        const ticketId = record['ticketId'];
        if (typeof outboxId !== 'number' && typeof outboxId !== 'string') continue;
        if (typeof ticketId !== 'string') continue;
        if (record['kind'] !== 'erasure_decided') continue;
        rows.push({
          id: String(outboxId),
          ticketId,
          payload: record['payload'],
          attempts: typeof record['attempts'] === 'number' ? record['attempts'] : 0,
        });
      }
      return rows;
    },
    async ackConsumed(id) {
      await queryable.query('select public.ack_ticket_erasure_outbox_v1($1)', [id]);
    },
    async ackFailed(id, error, permanent, maxAttempts) {
      await queryable.query('select public.ack_ticket_discord_outbox_failed_v1($1, $2, $3, $4)', [
        id,
        error.slice(0, 500),
        permanent,
        maxAttempts,
      ]);
    },
    async recordOutcome(record) {
      const result = await queryable.query<{ outcome: unknown }>(
        'select public.record_ticket_erasure_outcome_v1($1, $2, $3, $4, $5, $6, $7) as outcome',
        [
          record.ticketId,
          record.erasureRequestId,
          record.phase,
          record.publicBody,
          record.internalBody,
          JSON.stringify(record.detail),
          record.requestId,
        ],
      );
      const outcome = asRecord(result.rows[0]?.outcome);
      return { duplicate: outcome?.['duplicate'] === true };
    },
    async close() {
      await pool.end();
    },
  };
}

/** 本番用の依存実装 (@herta/db のケース関数と既存の削除処理に接続)。 */
export function createTicketErasureExecutorDeps(): TicketErasureExecutorDeps {
  const prisma = getPrismaClient();
  return {
    resolveCase: (input) => resolveVcRecapErasureCaseForDecision(prisma, input),
    linkCaseTicket: (caseId, ticketId) => linkVcRecapErasureCaseTicket(prisma, caseId, ticketId),
    decideCase: (caseId, decision, decidedBy) =>
      decideVcRecapErasureCase(prisma, caseId, { decision, decidedBy }),
    beginExecution: (caseId) => beginVcRecapErasureExecution(prisma, caseId),
    executeDeletion: (userId) => deleteUserVoiceData(prisma, userId),
    countCommittedStorageObjects: async (userId) => {
      try {
        const objects = await listVcRecapUserStorageObjects(prisma, userId);
        return objects.filter((object) => object.state === 'committed').length;
      } catch {
        // 台帳の読取やバケット設定の問題で数えられない場合は「未確認」
        // として pending に倒す (verified と誤認しない)。
        return null;
      }
    },
    completeCase: (caseId, verifiedAt) =>
      completeVcRecapErasureCase(prisma, caseId, { verifiedAt }),
    failCase: async (caseId) => {
      await failVcRecapErasureCase(prisma, caseId);
    },
    releaseFence: (userId) => releaseVcRecapErasureFence(prisma, userId),
  };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'UnknownError';
}

function isPermanentError(error: unknown): boolean {
  return error instanceof VcRecapErasureCaseConflictError;
}

export interface TicketErasureExecutor {
  processRow(row: TicketErasureOutboxRow): Promise<void>;
}

/**
 * decided 行1件の処理。例外は呼び出し側 (cycle) が行単位で処理する
 * 前提で、ここでは ack まで含めて完結させる。
 */
export function createTicketErasureExecutor(input: {
  store: TicketErasureOutboxStore;
  deps: TicketErasureExecutorDeps;
  logger: Logger;
  maxAttempts?: number;
}): TicketErasureExecutor {
  const { store, deps, logger } = input;
  const maxAttempts = input.maxAttempts ?? TICKET_ERASURE_MAX_ATTEMPTS;

  async function failRow(
    row: TicketErasureOutboxRow,
    error: unknown,
    erasureCase: VcRecapErasureCaseRecord | null,
  ): Promise<void> {
    const permanent = isPermanentError(error);
    if (erasureCase && !permanent) {
      try {
        await deps.failCase(erasureCase.id);
      } catch (failError) {
        logger.warn(
          { caseId: erasureCase.id, errorName: errorName(failError) },
          'erasure ケースの failed 記録に失敗しました',
        );
      }
      try {
        await store.recordOutcome({
          ticketId: row.ticketId,
          erasureRequestId: erasureCase.requestId,
          phase: 'failed',
          publicBody: null,
          internalBody: buildErasureFailedInternalBody(erasureCase, errorName(error)),
          detail: {
            erasureRequestId: erasureCase.requestId,
            error: errorName(error),
          },
          requestId: outcomeRequestId(erasureCase, 'failed', row.id),
        });
      } catch (recordError) {
        logger.warn(
          { caseId: erasureCase.id, errorName: errorName(recordError) },
          'erasure 失敗結果の記録に失敗しました',
        );
      }
    }
    await store.ackFailed(row.id, errorName(error), permanent, maxAttempts);
  }

  async function processApproved(
    row: TicketErasureOutboxRow,
    payload: TicketErasureDecisionPayload,
    erasureCase: VcRecapErasureCaseRecord,
  ): Promise<void> {
    if (erasureCase.scope !== 'all') {
      // T2 のコマンドは scope='all' のケースしか作らない。録音単位の
      // 削除 (T5) が入るまでは、未知の scope を実行せず恒久失敗にする。
      throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_scope_not_supported');
    }
    if (erasureCase.status === 'completed') {
      // 前回サイクルで完了済み。結果記録だけ冪等に収束させて消費する。
      const remaining = await deps.countCommittedStorageObjects(erasureCase.userId);
      const verification: ErasureVerificationView = {
        status: erasureCase.verifiedAt ? 'verified' : 'pending',
        storageObjectsRemaining: remaining,
      };
      await store.recordOutcome({
        ticketId: row.ticketId,
        erasureRequestId: erasureCase.requestId,
        phase: 'completed',
        publicBody: buildErasureCompletedPublicBody(
          { deletedSessions: 0, redactedSessions: 0 },
          verification,
        ),
        internalBody: buildErasureCompletedInternalBody(
          erasureCase,
          { deletedSessions: 0, redactedSessions: 0 },
          verification,
        ),
        detail: {
          erasureRequestId: erasureCase.requestId,
          converged: true,
          erasureVerification: {
            status: verification.status,
            ...(erasureCase.verifiedAt ? { verifiedAt: erasureCase.verifiedAt.toISOString() } : {}),
          },
        },
        requestId: outcomeRequestId(erasureCase, 'completed'),
      });
      await store.ackConsumed(row.id);
      return;
    }

    let current = await deps.decideCase(erasureCase.id, 'approved', payload.actorDiscordUserId);
    await store.recordOutcome({
      ticketId: row.ticketId,
      erasureRequestId: current.requestId,
      phase: 'executing',
      publicBody: null,
      internalBody: buildErasureExecutingInternalBody(current),
      detail: { erasureRequestId: current.requestId },
      requestId: outcomeRequestId(current, 'executing'),
    });
    current = await deps.beginExecution(current.id);
    if (current.status === 'completed') {
      // begin の冪等収束 (並行再開)。完了記録は次サイクルに委ねず消費する。
      await store.ackConsumed(row.id);
      return;
    }
    const result = await deps.executeDeletion(current.userId);
    const remaining = await deps.countCommittedStorageObjects(current.userId);
    const verifiedAt = remaining === 0 ? new Date() : null;
    const verification: ErasureVerificationView = {
      status: verifiedAt ? 'verified' : 'pending',
      storageObjectsRemaining: remaining,
    };
    const completedAt = new Date();
    await store.recordOutcome({
      ticketId: row.ticketId,
      erasureRequestId: current.requestId,
      phase: 'completed',
      publicBody: buildErasureCompletedPublicBody(result, verification),
      internalBody: buildErasureCompletedInternalBody(current, result, verification),
      detail: {
        erasureRequestId: current.requestId,
        deletedSessions: result.deletedSessions,
        redactedSessions: result.redactedSessions,
        erasureVerification: {
          status: verification.status,
          pgDeletionCompletedAt: completedAt.toISOString(),
          ...(verification.storageObjectsRemaining !== null
            ? { storageObjectsRemaining: verification.storageObjectsRemaining }
            : {}),
          ...(verifiedAt ? { verifiedAt: verifiedAt.toISOString() } : {}),
        },
      },
      requestId: outcomeRequestId(current, 'completed'),
    });
    await deps.completeCase(current.id, verifiedAt);
    await store.ackConsumed(row.id);
  }

  async function processRejected(
    row: TicketErasureOutboxRow,
    payload: TicketErasureDecisionPayload,
    erasureCase: VcRecapErasureCaseRecord,
  ): Promise<void> {
    const decided = await deps.decideCase(erasureCase.id, 'rejected', payload.actorDiscordUserId);
    await deps.releaseFence(decided.userId);
    await store.recordOutcome({
      ticketId: row.ticketId,
      erasureRequestId: decided.requestId,
      phase: 'rejected',
      publicBody: null,
      internalBody: buildErasureRejectedInternalBody(decided),
      detail: { erasureRequestId: decided.requestId },
      requestId: outcomeRequestId(decided, 'rejected'),
    });
    await store.ackConsumed(row.id);
  }

  return {
    async processRow(row) {
      const payload = parseTicketErasureDecisionPayload(row.payload);
      if (!payload) {
        await store.ackFailed(row.id, 'ticket_erasure_payload_invalid', true, maxAttempts);
        return;
      }
      let erasureCase: VcRecapErasureCaseRecord | null = null;
      try {
        erasureCase = await deps.resolveCase({
          ticketId: payload.ticketId,
          requesterDiscordUserId: payload.requesterDiscordUserId,
        });
        if (!erasureCase) {
          // privacy カテゴリだが erasure ケースではないチケットの決定。
          // 実行対象が無いので決定行は消費して終わる。
          logger.info(
            { ticketId: payload.ticketId, status: payload.status },
            '対応する erasure ケースが無いため decided 行を消費しました',
          );
          await store.ackConsumed(row.id);
          return;
        }
        if (erasureCase.ticketId !== payload.ticketId) {
          erasureCase = await deps.linkCaseTicket(erasureCase.id, payload.ticketId);
        }
        if (payload.status === 'approved') {
          await processApproved(row, payload, erasureCase);
        } else {
          await processRejected(row, payload, erasureCase);
        }
      } catch (error) {
        logger.error(
          { outboxId: row.id, ticketId: payload.ticketId, errorName: errorName(error) },
          'erasure decided 行の処理に失敗しました',
        );
        await failRow(row, error, erasureCase);
      }
    },
  };
}

export interface TicketErasurePollerRuntime {
  scanNow(): Promise<void>;
  close(): Promise<void>;
}

/** main.ts から起動するポーリング runtime (Discord poller と同じ形)。 */
export function startTicketErasurePollerRuntime(input: {
  logger: Logger;
  store: TicketErasureOutboxStore;
  deps: TicketErasureExecutorDeps;
  scanIntervalSeconds: number;
  batchSize?: number;
  maxAttempts?: number;
}): TicketErasurePollerRuntime {
  const { logger, store } = input;
  const executor = createTicketErasureExecutor({
    store,
    deps: input.deps,
    logger,
    ...(input.maxAttempts !== undefined ? { maxAttempts: input.maxAttempts } : {}),
  });
  const batchSize = input.batchSize ?? 10;
  const maxAttempts = input.maxAttempts ?? TICKET_ERASURE_MAX_ATTEMPTS;
  let closed = false;
  let scanning = false;

  async function scanNow(): Promise<void> {
    if (closed || scanning) return;
    scanning = true;
    try {
      const rows = await store.claim(batchSize, maxAttempts);
      for (const row of rows) {
        if (closed) break;
        await executor.processRow(row);
      }
    } catch (error) {
      logger.error({ errorName: errorName(error) }, 'erasure outbox のスキャンに失敗しました');
    } finally {
      scanning = false;
    }
  }

  const timer = setInterval(
    () => {
      void scanNow();
    },
    Math.max(1, input.scanIntervalSeconds) * 1000,
  );
  timer.unref();
  void scanNow();

  return {
    scanNow,
    async close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      await store.close();
    },
  };
}
