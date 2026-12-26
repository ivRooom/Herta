/**
 * 検出へのフィードバック投票 (いいね／微妙) の永続化層 (S5、Issue #1275)。
 *
 * 既存プラグイン (Quote / LFG / X-Embed) と同じ流儀で、プラグイン専用の
 * Prisma モデル (senryu_detections / senryu_detection_votes) に対して
 * 構造的な delegate interface だけを要求する。実 Prisma クライアントは
 * Bot ホストが context.prisma 経由で渡す。
 *
 * migration 適用＋Prisma クライアント再生成が済むまでは delegate が
 * 存在しないため、createSenryuVoteStore は undefined を返し、呼び出し側は
 * 投票機能だけを fail-soft で無効化する (検出・削除は従来どおり動く)。
 */

export type SenryuVoteKind = 'like' | 'meh';

export interface SenryuVoteCounts {
  like: number;
  meh: number;
}

export interface SenryuDetectionRecordInput {
  guildId: string;
  channelId: string;
  sourceMessageId: string;
  replyMessageId: string | null;
  sourceAuthorId: string;
  sourceText: string;
  /** VerseDetection.kind ('five-seven-five' | 'tanka') をそのまま保持する */
  verseKind: string;
  seasonWords: string[];
}

export interface ToggleSenryuVoteInput {
  guildId: string;
  sourceMessageId: string;
  voterId: string;
  vote: SenryuVoteKind;
}

export interface ToggleSenryuVoteResult {
  counts: SenryuVoteCounts;
  /** 押下後の自分の投票。同じ種別を再押下して取り消した場合は null */
  userVote: SenryuVoteKind | null;
}

/**
 * 投票のライフサイクル通知 (S7a、Issue #1284)。toggleVote の結果として
 * 「作成・変更・取り消し」のどれが起きたかを、イベント台帳への記録
 * (events.ts) のために伝える。現在票の正はあくまで votes テーブルで、
 * 本通知は履歴記録専用。
 */
export interface SenryuVoteEventNotification {
  type: 'vote_created' | 'vote_changed' | 'vote_removed';
  guildId: string;
  sourceMessageId: string;
  voterId: string;
  /** 作成・変更では新しい種別、取り消しでは取り消された種別 */
  vote: SenryuVoteKind;
  /** vote_changed の変更前種別。それ以外は null */
  previousVote: SenryuVoteKind | null;
}

export interface CreateSenryuVoteStoreOptions {
  /**
   * 投票イベントの通知先。通知の失敗 (例外) は toggleVote 側で
   * 握りつぶされ、投票の成否には影響しない (fail-soft)。
   */
  onVoteEvent?: (event: SenryuVoteEventNotification) => Promise<void>;
}

export interface SenryuVoteStore {
  /** 検出1件を記録する (同一メッセージの再検出では返信IDだけ更新する) */
  recordDetection(input: SenryuDetectionRecordInput): Promise<void>;
  /**
   * 投票をトグルする。未投票→投票、別種別→変更、同じ種別→取り消し。
   * 1人1票は (guildId, sourceMessageId, voterId) のユニーク制約と
   * 本処理の読み替えで担保する。
   */
  toggleVote(input: ToggleSenryuVoteInput): Promise<ToggleSenryuVoteResult>;
}

export interface SenryuDetectionVoteRecord {
  id: string;
  guildId: string;
  sourceMessageId: string;
  voterId: string;
  vote: string;
  createdAt: Date;
  updatedAt: Date;
}

interface SenryuDetectionDelegate {
  upsert(args: Record<string, unknown>): Promise<unknown>;
}

interface SenryuDetectionVoteDelegate {
  findUnique(args: Record<string, unknown>): Promise<SenryuDetectionVoteRecord | null>;
  create(args: Record<string, unknown>): Promise<SenryuDetectionVoteRecord>;
  update(args: Record<string, unknown>): Promise<SenryuDetectionVoteRecord>;
  delete(args: Record<string, unknown>): Promise<SenryuDetectionVoteRecord>;
  count(args: Record<string, unknown>): Promise<number>;
}

export interface SenryuFeedbackPrismaClient {
  senryuDetection: SenryuDetectionDelegate;
  senryuDetectionVote: SenryuDetectionVoteDelegate;
}

/**
 * context.prisma から投票ストアを組み立てる。delegate が揃っていない
 * 環境 (migration 未適用・テスト等) では undefined を返す。
 */
export function createSenryuVoteStore(
  prisma: unknown,
  options: CreateSenryuVoteStoreOptions = {},
): SenryuVoteStore | undefined {
  if (!isSenryuFeedbackPrismaClient(prisma)) return undefined;
  const detectionDelegate = prisma.senryuDetection;
  const voteDelegate = prisma.senryuDetectionVote;

  return {
    async recordDetection(input) {
      await detectionDelegate.upsert({
        where: {
          guildId_sourceMessageId: {
            guildId: input.guildId,
            sourceMessageId: input.sourceMessageId,
          },
        },
        create: {
          guildId: input.guildId,
          channelId: input.channelId,
          sourceMessageId: input.sourceMessageId,
          replyMessageId: input.replyMessageId,
          sourceAuthorId: input.sourceAuthorId,
          sourceText: input.sourceText,
          verseKind: input.verseKind,
          seasonWords: input.seasonWords,
        },
        // 再検出 (Bot 再起動後の再配信など) では返信先だけ新しいものへ寄せる。
        // undefined は Prisma 側で「変更しない」として扱われる。
        update: { replyMessageId: input.replyMessageId ?? undefined },
      });
    },

    async toggleVote(input) {
      const where = {
        guildId_sourceMessageId_voterId: {
          guildId: input.guildId,
          sourceMessageId: input.sourceMessageId,
          voterId: input.voterId,
        },
      };
      let existing = await voteDelegate.findUnique({ where });
      if (!existing) {
        try {
          await voteDelegate.create({
            data: {
              guildId: input.guildId,
              sourceMessageId: input.sourceMessageId,
              voterId: input.voterId,
              vote: input.vote,
            },
          });
          const result = await buildResult(voteDelegate, input, input.vote);
          // notifyVoteEvent は例外を外へ出さないため、この try の
          // エラー判定 (ユニーク制約違反の合流) には影響しない。
          await notifyVoteEvent(options.onVoteEvent, {
            type: 'vote_created',
            guildId: input.guildId,
            sourceMessageId: input.sourceMessageId,
            voterId: input.voterId,
            vote: input.vote,
            previousVote: null,
          });
          return result;
        } catch (error) {
          // 並行押下で先行側が先に作っていた場合はユニーク制約違反になる。
          // その場合は既存票として読み直し、変更／取り消しの判定へ合流する。
          if (!isUniqueConstraintViolation(error)) throw error;
          existing = await voteDelegate.findUnique({ where });
          if (!existing) throw error;
        }
      }
      if (existing.vote === input.vote) {
        await voteDelegate.delete({ where: { id: existing.id } });
        const result = await buildResult(voteDelegate, input, null);
        await notifyVoteEvent(options.onVoteEvent, {
          type: 'vote_removed',
          guildId: input.guildId,
          sourceMessageId: input.sourceMessageId,
          voterId: input.voterId,
          vote: toSenryuVoteKind(existing.vote),
          previousVote: null,
        });
        return result;
      }
      const previousVote = toSenryuVoteKind(existing.vote);
      await voteDelegate.update({ where: { id: existing.id }, data: { vote: input.vote } });
      const result = await buildResult(voteDelegate, input, input.vote);
      await notifyVoteEvent(options.onVoteEvent, {
        type: 'vote_changed',
        guildId: input.guildId,
        sourceMessageId: input.sourceMessageId,
        voterId: input.voterId,
        vote: input.vote,
        previousVote,
      });
      return result;
    },
  };
}

async function buildResult(
  voteDelegate: SenryuDetectionVoteDelegate,
  input: ToggleSenryuVoteInput,
  userVote: SenryuVoteKind | null,
): Promise<ToggleSenryuVoteResult> {
  const [like, meh] = await Promise.all([
    voteDelegate.count({
      where: { guildId: input.guildId, sourceMessageId: input.sourceMessageId, vote: 'like' },
    }),
    voteDelegate.count({
      where: { guildId: input.guildId, sourceMessageId: input.sourceMessageId, vote: 'meh' },
    }),
  ]);
  return { counts: { like, meh }, userVote };
}

/**
 * 投票イベントの通知。履歴記録はベストエフォートであり、通知先の
 * 失敗で投票そのものを失敗させないため、例外はここで握りつぶす
 * (warn は通知先の実装が残す)。
 */
async function notifyVoteEvent(
  listener: CreateSenryuVoteStoreOptions['onVoteEvent'],
  event: SenryuVoteEventNotification,
): Promise<void> {
  if (!listener) return;
  try {
    await listener(event);
  } catch {
    // 握りつぶす (上記コメント参照)
  }
}

/** DB の vote 文字列を種別へ寄せる (保存されるのは 'like' / 'meh' のみ) */
function toSenryuVoteKind(vote: string): SenryuVoteKind {
  return vote === 'meh' ? 'meh' : 'like';
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function isSenryuFeedbackPrismaClient(value: unknown): value is SenryuFeedbackPrismaClient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    senryuDetection?: unknown;
    senryuDetectionVote?: unknown;
  };
  return (
    hasMethods(candidate.senryuDetection, ['upsert']) &&
    hasMethods(candidate.senryuDetectionVote, ['findUnique', 'create', 'update', 'delete', 'count'])
  );
}

function hasMethods(value: unknown, methods: string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return methods.every((method) => typeof record[method] === 'function');
}
