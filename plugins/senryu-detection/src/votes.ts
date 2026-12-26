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
export function createSenryuVoteStore(prisma: unknown): SenryuVoteStore | undefined {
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
          return buildResult(voteDelegate, input, input.vote);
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
        return buildResult(voteDelegate, input, null);
      }
      await voteDelegate.update({ where: { id: existing.id }, data: { vote: input.vote } });
      return buildResult(voteDelegate, input, input.vote);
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
