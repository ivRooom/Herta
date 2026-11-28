import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { lockVcRecapStorageOwner } from './vc-recap-storage-lock.js';

/**
 * 録音削除申請のケース (#750 方式B)。fence の正本は vc_recap_erasure_requests
 * (行の存在が遮断条件) で、そちらは変更しない。本モジュールは申請単位の
 * 履歴・審査状態・チケット紐付けを担う。Web 側チケットが利用者向け状態の
 * 正本、こちらが実行の正本で、紐付けは ticketId + requestId で双方向に持つ。
 * requestId は契約 v1.1 の erasureRequestId と同一の冪等キー。
 * 理由は Herta 側にのみ保持し、チケット (Web) へは送らない。
 */
export const VC_RECAP_ERASURE_CASE_STATUSES = [
  'requested',
  'on_hold',
  'approved',
  'rejected',
  'executing',
  'completed',
  'failed',
] as const;
export type VcRecapErasureCaseStatus = (typeof VC_RECAP_ERASURE_CASE_STATUSES)[number];

/** 未完了のケース。この状態の間は同一ユーザーの新規申請を受け付けない。 */
export const VC_RECAP_ERASURE_OPEN_CASE_STATUSES: readonly VcRecapErasureCaseStatus[] = [
  'requested',
  'on_hold',
  'approved',
  'executing',
  'failed',
];

/** 初段で実行する唯一の消去範囲 (録音単位は T5 で分離)。 */
export const VC_RECAP_ERASURE_SCOPE_ALL = 'all';

export interface VcRecapErasureCaseRecord {
  id: string;
  requestId: string;
  userId: string;
  guildId: string | null;
  ticketId: string | null;
  scope: string;
  recordingIds: string[];
  reason: string | null;
  status: string;
  requestedAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  executedAt: Date | null;
  verifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateVcRecapErasureCaseInput {
  userId: string;
  guildId?: string | null;
  reason?: string | null;
  /** 冪等キー。省略時は新しい UUID を採番する。 */
  requestId?: string;
}

export interface CreateVcRecapErasureCaseResult {
  erasureCase: VcRecapErasureCaseRecord;
  /** false は未完了の既存ケースを返した (重複申請の抑止) ことを表す。 */
  created: boolean;
}

/**
 * 削除申請のチケット連携 (#750 方式B) の有効化フラグ。既定は OFF で、
 * OFF の間 /herta-privacy delete-voice-data は従来どおり即時削除する。
 * 開発 Guild で検証してから本番で有効化する (設計 E8)。
 */
export function isVcRecapErasureTicketLinkEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['VC_RECAP_ERASURE_TICKET_LINK_ENABLED'] === 'true';
}

/** 未完了のケースがあればそれを返す。無ければ null。 */
export async function findOpenVcRecapErasureCase(
  prisma: PrismaClient,
  userId: string,
): Promise<VcRecapErasureCaseRecord | null> {
  const row = await prisma.vcRecapErasureCase.findFirst({
    where: { userId, status: { in: [...VC_RECAP_ERASURE_OPEN_CASE_STATUSES] } },
    orderBy: { createdAt: 'asc' },
  });
  return row ?? null;
}

// ---------------------------------------------------------------------------
// T3: 承認ポーリング (worker) が使うケースのライフサイクル。
// Web 側チケットの decided (approved / rejected) を services の claim
// 経由で受けた worker が、ケースの状態を進め、承認時は削除を実行し、
// 却下時は fence を解除する。ケースの状態遷移は全てここに閉じ、worker
// 側は Prisma を直接触らない。
// ---------------------------------------------------------------------------

export type VcRecapErasureDecision = 'approved' | 'rejected';

/** ケースの状態が要求された操作と両立しない (運用上の異常系)。 */
export class VcRecapErasureCaseConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VcRecapErasureCaseConflictError';
  }
}

async function findVcRecapErasureCaseById(
  prisma: PrismaClient,
  caseId: string,
): Promise<VcRecapErasureCaseRecord> {
  const row = await prisma.vcRecapErasureCase.findUnique({ where: { id: caseId } });
  if (!row) throw new Error('vc_recap_erasure_case_not_found');
  return row;
}

/** ticketId でケースを引く (worker が claim 行の ticketId で解決する第1経路)。 */
export async function findVcRecapErasureCaseByTicketId(
  prisma: PrismaClient,
  ticketId: string,
): Promise<VcRecapErasureCaseRecord | null> {
  const row = await prisma.vcRecapErasureCase.findFirst({
    where: { ticketId },
    orderBy: { createdAt: 'asc' },
  });
  return row ?? null;
}

/**
 * decided 行 (ticketId + 依頼者) から処理対象のケースを解決する。
 * ticketId が既に紐付いたケースを最優先し、無ければ依頼者の未完了
 * ケースを返す (未完了ケースは T2 の重複抑止で常に最大1件)。どちらも
 * 無ければ null (privacy カテゴリだが削除申請ケースではないチケット)。
 */
export async function resolveVcRecapErasureCaseForDecision(
  prisma: PrismaClient,
  input: { ticketId: string; requesterDiscordUserId: string },
): Promise<VcRecapErasureCaseRecord | null> {
  const byTicket = await findVcRecapErasureCaseByTicketId(prisma, input.ticketId);
  if (byTicket) return byTicket;
  return findOpenVcRecapErasureCase(prisma, input.requesterDiscordUserId);
}

/**
 * ケースへ ticketId を埋める (T2 では起票が非同期で ticketId が未確定
 * だったため、T3 の worker が decided の claim 行から解決して埋める)。
 * 既に同じ ticketId が入っていれば冪等に成功し、別の ticketId が入って
 * いたら競合として例外にする (ケースとチケットの対応は1対1)。
 */
export async function linkVcRecapErasureCaseTicket(
  prisma: PrismaClient,
  caseId: string,
  ticketId: string,
): Promise<VcRecapErasureCaseRecord> {
  const linked = await prisma.vcRecapErasureCase.updateMany({
    where: { id: caseId, ticketId: null },
    data: { ticketId },
  });
  const row = await findVcRecapErasureCaseById(prisma, caseId);
  if (row.ticketId === ticketId) return row;
  if (linked.count === 1) return row;
  throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_ticket_conflict');
}

/**
 * 審査決定をケースへ反映する。同じ決定の再適用は冪等 (decided の再送・
 * 再 claim でも状態は変わらない)。承認は実行中 (executing) のケースに
 * 対しても冪等に受ける (claim のリース切れで同じ決定行が再処理される
 * 場合の再開を妨げない)。完了済みケースへの決定や、承認済みケースの
 * 却下など、決定と両立しない状態は競合として例外にする。
 */
export async function decideVcRecapErasureCase(
  prisma: PrismaClient,
  caseId: string,
  input: { decision: VcRecapErasureDecision; decidedBy?: string | null },
): Promise<VcRecapErasureCaseRecord> {
  const row = await findVcRecapErasureCaseById(prisma, caseId);
  if (row.status === input.decision) return row;
  if (input.decision === 'approved' && row.status === 'executing') return row;
  const decidable =
    input.decision === 'approved'
      ? row.status === 'requested' || row.status === 'on_hold' || row.status === 'failed'
      : row.status === 'requested' || row.status === 'on_hold';
  if (!decidable) {
    throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_decision_conflict');
  }
  return prisma.vcRecapErasureCase.update({
    where: { id: caseId },
    data: {
      status: input.decision,
      decidedAt: new Date(),
      decidedBy: input.decidedBy ?? null,
    },
  });
}

/**
 * 削除実行の開始。承認済み (再試行時は failed) のケースだけが実行中に
 * 入れる。既に実行中・完了済みなら冪等に現状を返す (再 claim での再開)。
 */
export async function beginVcRecapErasureExecution(
  prisma: PrismaClient,
  caseId: string,
): Promise<VcRecapErasureCaseRecord> {
  const row = await findVcRecapErasureCaseById(prisma, caseId);
  if (row.status === 'executing' || row.status === 'completed') return row;
  if (row.status !== 'approved' && row.status !== 'failed') {
    throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_begin_conflict');
  }
  return prisma.vcRecapErasureCase.update({
    where: { id: caseId },
    data: { status: 'executing' },
  });
}

/**
 * 削除実行の完了を記録する。検証が済んだ場合 (verifiedAt あり) は、
 * 契約 v1.1 の erasureVerification.verifiedAt を fence 側
 * (storage_deletion_verified_at) へもミラーする (所有者ロックの下で
 * 原子的に行う)。検証が未了の場合、ケースは executedAt のみで完了し、
 * fence の verified は立てない (チケットは in_progress のまま残る)。
 */
export async function completeVcRecapErasureCase(
  prisma: PrismaClient,
  caseId: string,
  input: { verifiedAt: Date | null },
): Promise<VcRecapErasureCaseRecord> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.vcRecapErasureCase.findUnique({ where: { id: caseId } });
    if (!row) throw new Error('vc_recap_erasure_case_not_found');
    if (row.status === 'completed') return row;
    if (row.status !== 'executing' && row.status !== 'approved' && row.status !== 'failed') {
      throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_complete_conflict');
    }
    const updated = await tx.vcRecapErasureCase.update({
      where: { id: caseId },
      data: {
        status: 'completed',
        executedAt: row.executedAt ?? new Date(),
        verifiedAt: input.verifiedAt ?? row.verifiedAt,
      },
    });
    if (input.verifiedAt) {
      await lockVcRecapStorageOwner(tx, row.userId);
      await tx.vcRecapErasureRequest.updateMany({
        where: { userId: row.userId },
        data: { storageDeletionVerifiedAt: input.verifiedAt },
      });
    }
    return updated;
  });
}

/**
 * 実行失敗を記録する。再実行可能な形 (failed は未完了ケースとして
 * 残り、同じ decided 行の再 claim で begin から再開できる)。完了・
 * 却下済みのケースは失敗に倒さない (終端状態を守る)。
 */
export async function failVcRecapErasureCase(
  prisma: PrismaClient,
  caseId: string,
): Promise<VcRecapErasureCaseRecord> {
  const row = await findVcRecapErasureCaseById(prisma, caseId);
  if (row.status === 'completed' || row.status === 'rejected' || row.status === 'failed') {
    return row;
  }
  if (row.status !== 'executing' && row.status !== 'approved') {
    throw new VcRecapErasureCaseConflictError('vc_recap_erasure_case_fail_conflict');
  }
  return prisma.vcRecapErasureCase.update({
    where: { id: caseId },
    data: { status: 'failed' },
  });
}

/**
 * 却下時の fence 解除 (E4): erasure 行を除去し、以後の録音・保存の
 * 遮断を止める。同意は復活させない (requestVcRecapErasure が失効させた
 * explicit consent には触らないため、再開は本人の再同意が必要)。
 * fence 行が無い場合は冪等に成功する。
 */
export async function releaseVcRecapErasureFence(
  prisma: PrismaClient,
  userId: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockVcRecapStorageOwner(tx, userId);
    await tx.vcRecapErasureRequest.deleteMany({ where: { userId } });
  });
}

/**
 * ケースを登録する。未完了のケースがある間は新規ケースを作らず既存を返す
 * (fence の upsert が冪等なのと対になる重複排除)。fence・同意失効と同じ
 * ユーザー単位 advisory lock の下で判定するため、同時実行された申請でも
 * ケースは1件だけが作られる。呼び出し側は fence (requestVcRecapErasure) を
 * 先に適用しておくこと。本関数は fence を変更しない。
 */
export async function createVcRecapErasureCase(
  prisma: PrismaClient,
  input: CreateVcRecapErasureCaseInput,
): Promise<CreateVcRecapErasureCaseResult> {
  return prisma.$transaction(async (tx) => {
    await lockVcRecapStorageOwner(tx, input.userId);
    const existing = await tx.vcRecapErasureCase.findFirst({
      where: {
        userId: input.userId,
        status: { in: [...VC_RECAP_ERASURE_OPEN_CASE_STATUSES] },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) {
      return { erasureCase: existing, created: false };
    }
    const created = await tx.vcRecapErasureCase.create({
      data: {
        requestId: input.requestId ?? randomUUID(),
        userId: input.userId,
        guildId: input.guildId ?? null,
        scope: VC_RECAP_ERASURE_SCOPE_ALL,
        recordingIds: [],
        reason: input.reason ?? null,
        status: 'requested',
      },
    });
    return { erasureCase: created, created: true };
  });
}
