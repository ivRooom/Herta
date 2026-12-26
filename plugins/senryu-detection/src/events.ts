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
 * - 記録はベストエフォート: delegate が無い環境 (migration 未適用) では
 *   createSenryuEventRecorder が undefined を返して記録だけが無効化
 *   され、書き込み失敗時は呼び出し側が warn に留める (fail-soft)。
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

/**
 * context.prisma からイベント記録器を組み立てる。delegate が揃って
 * いない環境 (migration 未適用・テスト等) では undefined を返す。
 */
export function createSenryuEventRecorder(prisma: unknown): SenryuEventRecorder | undefined {
  if (!isSenryuEventsPrismaClient(prisma)) return undefined;
  const detectionDelegate = prisma.senryuDetection;
  const eventDelegate = prisma.senryuDetectionEvent;

  return {
    async recordVoteEvent(type, input) {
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
    },

    async recordDeletionEvent(type, input) {
      // 冪等化 (Issue #1283 §1): 同一検出に対する削除イベントは最初の
      // 1件だけを有効とし、後続は重複として記録しない。ボタン経由の
      // 削除でも messageDelete は発火するため、観測側はここで止まる。
      // 逆に観測側が先に記録した場合は reply_deleted_observed として
      // 残り、ボタン経由の actor は残らない場合がある (設計で許容)。
      // 確認と追記の間に競合した場合は二重に残り得るが、どちらも同じ
      // 削除を指す記録であり、Admin 側は最初の1件を正として扱う。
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
        },
      });
      return true;
    },

    async findDetectionByReplyMessageId(guildId, replyMessageId) {
      const detection = await detectionDelegate.findFirst({
        where: { guildId, replyMessageId },
      });
      return detection ? { sourceMessageId: detection.sourceMessageId } : null;
    },
  };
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
