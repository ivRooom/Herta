/**
 * 検出ライフサイクルのイベント記録 (S7a、Issue #1284)。
 *
 * 削除 (ボタン経由／messageDelete 観測) と投票 (作成・変更・取り消し)
 * を追記専用テーブル senryu_detection_events へ記録する。Admin での
 * 履歴閲覧と、否定フィードバックの傾向分析 (品質改善ループ) の材料に
 * なる。設計・決定事項の正は Issue #1283 §1・§2。
 *
 * - 現在票の正は senryu_detection_votes のまま (votes.ts)。本モジュール
 *   は履歴専用で、現在票を events から導出はしない。
 * - 記録はベストエフォート (fail-soft):
 *   - delegate が無い環境では createSenryuEventRecorder が undefined を
 *     返し、記録だけが無効化される。
 *   - delegate はあるがテーブルが無い環境 (Prisma クライアント生成済み・
 *     migration 未適用) では、最初の記録失敗でサーキットブレーカーが
 *     作動し、以後はその Prisma クライアントに対する記録を全て無効化
 *     する (投票・削除のたびに失敗クエリと warn が出続けないように)。
 *     無効化は onRecordingDisabled で1回だけ通知される。再有効化は
 *     Bot 再起動 (記録器の再生成) まで行わない。
 * - 削除イベントの冪等化は DB の一意制約で担保する: 削除イベントには
 *   deletion_key = 'deleted' を入れ、(guild_id, source_message_id,
 *   deletion_key) の一意インデックスで「同一検出の削除イベントは
 *   最初の1件だけ」を原子的 (atomic) に保つ。投票イベントは
 *   deletion_key が NULL で、PostgreSQL の一意インデックスでは
 *   NULL 同士が競合しないため無制限に追記できる。
 * - votes.ts と同じ流儀で、Prisma delegate の構造的な interface だけを
 *   要求する。
 */

import type { SenryuVoteKind } from './votes.js';

export type SenryuVoteEventType = 'vote_created' | 'vote_changed' | 'vote_removed';

export type SenryuDeletionEventType = 'reply_deleted_button' | 'reply_deleted_observed';

export type SenryuDetectionEventType = SenryuVoteEventType | SenryuDeletionEventType;

const DELETION_EVENT_TYPES: readonly SenryuDeletionEventType[] = [
  'reply_deleted_button',
  'reply_deleted_observed',
];

export interface SenryuVoteEventInput {
  guildId: string;
  sourceMessageId: string;
  /** 投票したユーザー */
  actorId: string;
  /** 作成・変更では新しい種別、取り消しでは取り消された種別 */
  vote: SenryuVoteKind;
  /** vote_changed の変更前種別。それ以外は null */
  previousVote: SenryuVoteKind | null;
}

export interface SenryuDeletionEventInput {
  guildId: string;
  sourceMessageId: string;
  /** 削除したユーザー。観測 (reply_deleted_observed) では特定できないため null */
  actorId: string | null;
}

export interface SenryuEventRecorder {
  /** 投票イベントを1件追記する */
  recordVoteEvent(type: SenryuVoteEventType, input: SenryuVoteEventInput): Promise<void>;
  /**
   * 削除イベントを記録する。同一検出に削除イベントが既にある場合は
   * 記録せず false を返す (冪等化: ボタン経由と観測の二重記録を防ぐ)。
   * 記録したら true。
   */
  recordDeletionEvent(
    type: SenryuDeletionEventType,
    input: SenryuDeletionEventInput,
  ): Promise<boolean>;
  /**
   * 検出返信のメッセージIDから対象検出を引く (messageDelete の
   * 突き合わせ用)。該当が無ければ null。
   */
  findDetectionByReplyMessageId(
    guildId: string,
    replyMessageId: string,
  ): Promise<{ sourceMessageId: string } | null>;
}

interface SenryuDetectionLookupDelegate {
  findFirst(args: Record<string, unknown>): Promise<{ sourceMessageId: string } | null>;
}

interface SenryuDetectionEventDelegate {
  create(args: Record<string, unknown>): Promise<unknown>;
  findFirst(args: Record<string, unknown>): Promise<unknown>;
}

export interface SenryuEventsPrismaClient {
  senryuDetection: SenryuDetectionLookupDelegate;
  senryuDetectionEvent: SenryuDetectionEventDelegate;
}

export interface CreateSenryuEventRecorderOptions {
  /**
   * サーキットブレーカーが作動して記録が無効化されたときに1回だけ
   * 呼ばれる (呼び出し側の warn 用)。記録器のインスタンスは対話ごとに
   * 作り直されるため、無効化の状態は Prisma クライアント単位で共有し、
   * 本コールバックもクライアントにつき1回だけ発火する。
   */
  onRecordingDisabled?: (error: unknown) => void;
}

/** 削除イベントに立てる冪等化キー (一意制約の対象列) */
const DELETION_DEDUP_KEY = 'deleted';

interface SenryuEventRecorderState {
  disabled: boolean;
  disableNotified: boolean;
}

/**
 * Prisma クライアント単位の記録状態 (サーキットブレーカー)。
 * 記録器は対話のたびに作り直されるため、インスタンス変数では
 * 無効化が持続しない。WeakMap でクライアントに紐付け、クライアントが
 * GC されれば状態も消える。
 */
const recorderStates = new WeakMap<object, SenryuEventRecorderState>();

function recorderStateFor(prisma: object): SenryuEventRecorderState {
  const existing = recorderStates.get(prisma);
  if (existing) return existing;
  const created: SenryuEventRecorderState = { disabled: false, disableNotified: false };
  recorderStates.set(prisma, created);
  return created;
}

/**
 * context.prisma からイベント記録器を組み立てる。delegate が揃って
 * いない環境 (migration 未適用・テスト等) では undefined を返す。
 * delegate があってもテーブルが無い環境では、最初の記録失敗で
 * サーキットブレーカーが作動し、以後は記録だけが無効化される。
 */
export function createSenryuEventRecorder(
  prisma: unknown,
  options: CreateSenryuEventRecorderOptions = {},
): SenryuEventRecorder | undefined {
  if (!isSenryuEventsPrismaClient(prisma)) return undefined;
  const detectionDelegate = prisma.senryuDetection;
  const eventDelegate = prisma.senryuDetectionEvent;
  const state = recorderStateFor(prisma);

  const disable = (error: unknown): void => {
    state.disabled = true;
    if (!state.disableNotified) {
      state.disableNotified = true;
      try {
        options.onRecordingDisabled?.(error);
      } catch {
        // 通知側の失敗で記録フローを落とさない
      }
    }
  };

  return {
    async recordVoteEvent(type, input) {
      if (state.disabled) return;
      try {
        await eventDelegate.create({
          data: {
            guildId: input.guildId,
            sourceMessageId: input.sourceMessageId,
            eventType: type,
            actorId: input.actorId,
            vote: input.vote,
            previousVote: input.previousVote,
          },
        });
      } catch (error) {
        // 記録はベストエフォート: 失敗を呼び出し側へ伝播させず、
        // サーキットブレーカーで以後を無効化する (fail-soft)。
        disable(error);
      }
    },

    async recordDeletionEvent(type, input) {
      if (state.disabled) return false;
      // 冪等化 (Issue #1283 §1): 同一検出に対する削除イベントは最初の
      // 1件だけを有効とし、後続は重複として記録しない。ボタン経由の
      // 削除でも messageDelete は発火するため、観測側はここで止まる。
      // 逆に観測側が先に記録した場合は reply_deleted_observed として
      // 残り、ボタン経由の actor は残らない場合がある (設計で許容)。
      // 通常経路は事前確認で止めるが、確認と追記の間に競合した場合は
      // deletion_key の一意制約が二重記録を弾き (P2002)、後発側は
      // 重複として false を返す。原子性は DB が担保する。
      try {
        const existing = await eventDelegate.findFirst({
          where: {
            guildId: input.guildId,
            sourceMessageId: input.sourceMessageId,
            eventType: { in: [...DELETION_EVENT_TYPES] },
          },
        });
        if (existing) return false;
        await eventDelegate.create({
          data: {
            guildId: input.guildId,
            sourceMessageId: input.sourceMessageId,
            eventType: type,
            actorId: input.actorId,
            vote: null,
            previousVote: null,
            deletionKey: DELETION_DEDUP_KEY,
          },
        });
        return true;
      } catch (error) {
        if (isUniqueConstraintViolation(error)) return false;
        disable(error);
        return false;
      }
    },

    async findDetectionByReplyMessageId(guildId, replyMessageId) {
      if (state.disabled) return null;
      try {
        const detection = await detectionDelegate.findFirst({
          where: { guildId, replyMessageId },
        });
        return detection ? { sourceMessageId: detection.sourceMessageId } : null;
      } catch (error) {
        disable(error);
        return null;
      }
    },
  };
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function isSenryuEventsPrismaClient(value: unknown): value is SenryuEventsPrismaClient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    senryuDetection?: unknown;
    senryuDetectionEvent?: unknown;
  };
  return (
    hasMethods(candidate.senryuDetection, ['findFirst']) &&
    hasMethods(candidate.senryuDetectionEvent, ['create', 'findFirst'])
  );
}

function hasMethods(value: unknown, methods: string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return methods.every((method) => typeof record[method] === 'function');
}
