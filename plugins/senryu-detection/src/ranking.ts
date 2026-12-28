/**
 * いいね集計ランキングのスナップショット生成 (S6、Issue #1282)。
 *
 * S5 の投票 (senryu_detection_votes の現在票) を期間集計し、確定時点で
 * senryu_ranking_snapshots へ凍結保存する。公開は月次ハイライト
 * (ivrm-web Epic #2727) の1要素として行われ、Herta 側の範囲は
 * 「集計・スナップショット生成・published の署名付き読み取り提供」
 * まで (Discord への直接投稿はしない)。設計・決定事項の正は
 * Issue #1282 と設計書 §11。
 *
 * 仕様 (決定反映済み):
 * - ランキングは総合 TOP5 ＋ 種別 (俳句っぽい／川柳っぽい／短歌っぽい)
 *   ごとの1位併記。足切りはいいね1以上、微妙数も併記する。
 * - 順位はいいね数降順 → 微妙の少ない順 → 検出日時の早い順。
 *   3条件とも同点なら同順位で併記する (TOP5 は順位5位以内を全て含む
 *   ため、同点併記で6件以上になることがある)。種別1位も同じ契約で、
 *   同順位タイは全員を併記する。
 * - 削除済みの検出 (S7a の削除イベントがあるもの) は除外する。
 *   過去の確定済みスナップショットは書き換えない。
 * - 期間は JST 基準。月間は当月1日 00:00 〜 翌月1日 00:00 (排他)、
 *   年間は1月1日 00:00 〜 翌年1月1日 00:00 (排他) を detections の
 *   created_at で絞る。
 * - 生成フロー: 月末最終日に draft を生成 (プレビューの元)、翌月
 *   1日 9:00 JST に確定 (published 化) する。確定時は公開時点の票で
 *   再集計してから凍結する (プレビューは暫定値)。12月は monthly の
 *   確定と同時に yearly も生成・確定する。
 * - 冪等性: (guild_id, period_type, period_start) の一意制約を正とし、
 *   draft 生成は既存行 (draft／published) を上書きしない。published
 *   化は status='draft' の条件付き更新でのみ行い、published 行の
 *   payload は以後一切書き換えない (凍結)。
 * - 候補0件の期間も payload.hasCandidates=false のスナップショットを
 *   生成・確定する。月次ハイライト側は hasCandidates=false を見て
 *   川柳の節自体を出さない (「スナップショット無し=404」と区別できる)。
 *
 * スケジュール実行について: SDK の PluginContext には schedule(cron)
 * が宣言されているが、現行ホスト (apps/bot の registry) は onLoad を
 * 呼ばず、definePlugin の実行コンテキスト (PluginRuntimeContext) にも
 * schedule は無い。そのため定期実行は Bot 内蔵プラグイン
 * (daily-bonus 等) と同じ setInterval の定期 tick で行い、本モジュールの
 * runSenryuRankingTick に判定を閉じ込める。ホスト側に cron 基盤が
 * 配線されたら tick の呼び出し口だけを差し替えれば移設できる。
 */

import { DEFAULT_PATTERNS, TANKA_PATTERN, detectVerse } from './detect.js';
import { defaultSeasonWordDetector } from './season-words.js';

export type SenryuRankingPeriodType = 'monthly' | 'yearly';

export type SenryuRankingStatus = 'draft' | 'published';

/** 表示上の種別。保存値 (verseKind + seasonWords) から復元する */
export type SenryuRankingCategory = 'haiku' | 'senryu' | 'tanka';

export const SENRYU_RANKING_CATEGORY_LABELS: Record<SenryuRankingCategory, string> = {
  haiku: '俳句っぽい',
  senryu: '川柳っぽい',
  tanka: '短歌っぽい',
};

/** 種別1位の併記順 (俳句っぽい → 川柳っぽい → 短歌っぽい) */
export const SENRYU_RANKING_CATEGORY_ORDER: readonly SenryuRankingCategory[] = [
  'haiku',
  'senryu',
  'tanka',
];

/** 総合ランキングの掲載順位上限 (同順位併記で件数が超えることはある) */
export const SENRYU_RANKING_TOP_RANK = 5;

/** 削除イベントの冪等化キー (events.ts の DELETION_DEDUP_KEY と同じ値) */
const DELETION_DEDUP_KEY = 'deleted';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// 期間 (JST) の計算
// ---------------------------------------------------------------------------

export interface SenryuRankingPeriod {
  periodType: SenryuRankingPeriodType;
  /** monthly は 'YYYY-MM'、yearly は 'YYYY' */
  key: string;
  /** 期間開始 (JST 00:00) の瞬間 */
  start: Date;
  /** 期間終了 (次期間の JST 00:00、排他) の瞬間 */
  end: Date;
}

/** JST の年月日・時刻を UTC 換算で取り出す (日本は DST 無し、+09:00 固定) */
export function jstParts(now: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/** JST の年月日 00:00 に対応する瞬間 */
function jstStartOfDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day) - JST_OFFSET_MS);
}

export function monthlyPeriod(year: number, month: number): SenryuRankingPeriod {
  const start = jstStartOfDay(year, month, 1);
  const end = month === 12 ? jstStartOfDay(year + 1, 1, 1) : jstStartOfDay(year, month + 1, 1);
  return {
    periodType: 'monthly',
    key: `${year}-${String(month).padStart(2, '0')}`,
    start,
    end,
  };
}

export function yearlyPeriod(year: number): SenryuRankingPeriod {
  return {
    periodType: 'yearly',
    key: `${year}`,
    start: jstStartOfDay(year, 1, 1),
    end: jstStartOfDay(year + 1, 1, 1),
  };
}

/** now (JST) が属する月の月間期間 */
export function currentMonthlyPeriod(now: Date): SenryuRankingPeriod {
  const parts = jstParts(now);
  return monthlyPeriod(parts.year, parts.month);
}

/** now (JST) から見た前月の月間期間 */
export function previousMonthlyPeriod(now: Date): SenryuRankingPeriod {
  const parts = jstParts(now);
  return parts.month === 1
    ? monthlyPeriod(parts.year - 1, 12)
    : monthlyPeriod(parts.year, parts.month - 1);
}

/** now (JST) の月から deltaMonths か月ずらした月間期間 */
export function monthlyPeriodShifted(now: Date, deltaMonths: number): SenryuRankingPeriod {
  const parts = jstParts(now);
  const total = parts.year * 12 + (parts.month - 1) + deltaMonths;
  return monthlyPeriod(Math.floor(total / 12), (total % 12) + 1);
}

/** now (JST) がその月の最終日かどうか */
export function isLastDayOfMonthJst(now: Date): boolean {
  const parts = jstParts(now);
  const nextDay = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return jstParts(nextDay).month !== parts.month;
}

/** Date を JST の ISO 8601 (+09:00) 表記にする */
export function formatJstIso(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().replace('Z', '+09:00');
}

// ---------------------------------------------------------------------------
// 集計 (純粋関数)
// ---------------------------------------------------------------------------

/** 保存値から表示種別を復元する (Issue #1282 の前提調査どおり) */
export function categorizeSenryuDetection(input: {
  verseKind: string;
  seasonWords: string[];
}): SenryuRankingCategory {
  if (input.verseKind === 'tanka') return 'tanka';
  return input.seasonWords.length > 0 ? 'haiku' : 'senryu';
}

export interface SenryuRankingCandidate {
  sourceMessageId: string;
  channelId: string;
  sourceAuthorId: string;
  /** 原文 */
  sourceText: string;
  /** 原文を形態素境界で区切った句の列 */
  phrases: string[];
  verseKind: string;
  seasonWords: string[];
  likeCount: number;
  mehCount: number;
  detectedAt: Date;
}

export interface SenryuRankingEntry {
  rank: number;
  sourceMessageId: string;
  channelId: string;
  sourceAuthorId: string;
  /** 原文 */
  text: string;
  /** 区切り表示 (句を「／」でつないだもの) */
  segmentedText: string;
  /** 句の列 */
  phrases: string[];
  category: SenryuRankingCategory;
  categoryLabel: string;
  seasonWords: string[];
  likeCount: number;
  mehCount: number;
  /** 検出日時 (JST の ISO 8601) */
  detectedAt: string;
  /** 元メッセージへのリンク */
  messageUrl: string;
}

export interface SenryuRankingCategoryBest {
  category: SenryuRankingCategory;
  categoryLabel: string;
  entry: SenryuRankingEntry;
}

export interface SenryuRankingPayload {
  version: 1;
  guildId: string;
  periodType: SenryuRankingPeriodType;
  periodKey: string;
  /** JST の ISO 8601 */
  periodStart: string;
  /** JST の ISO 8601 (排他境界 = 次期間の開始) */
  periodEnd: string;
  /** payload を生成した日時 (JST の ISO 8601) */
  generatedAt: string;
  /** 候補 (いいね1以上・削除済みでない検出) が1件以上あるか */
  hasCandidates: boolean;
  /** 総合ランキング (順位5位以内、同順位は併記) */
  top: SenryuRankingEntry[];
  /** 種別ごとの1位 (候補がある種別のみ、同順位タイは全員を併記) */
  categoryBest: SenryuRankingCategoryBest[];
}

/**
 * 候補 (足切り・削除除外は呼び出し側で適用済みのもの) から payload を
 * 組み立てる純粋関数。並べ替えと順位付けはここが正。
 */
export function buildSenryuRankingPayload(input: {
  guildId: string;
  period: SenryuRankingPeriod;
  candidates: readonly SenryuRankingCandidate[];
  generatedAt: Date;
}): SenryuRankingPayload {
  const sorted = [...input.candidates].sort(compareCandidates);
  const entries: SenryuRankingEntry[] = [];
  let previousRank = 0;
  sorted.forEach((candidate, index) => {
    const previous = sorted[index - 1];
    const tied =
      previous !== undefined &&
      previous.likeCount === candidate.likeCount &&
      previous.mehCount === candidate.mehCount &&
      previous.detectedAt.getTime() === candidate.detectedAt.getTime();
    const rank = tied ? previousRank : index + 1;
    previousRank = rank;
    entries.push(toEntry(input.guildId, candidate, rank));
  });

  const top = entries.filter((entry) => entry.rank <= SENRYU_RANKING_TOP_RANK);
  const categoryBest: SenryuRankingCategoryBest[] = [];
  for (const category of SENRYU_RANKING_CATEGORY_ORDER) {
    const best = entries.find((entry) => entry.category === category);
    if (!best) continue;
    // 種別1位が同順位タイ (いいね・微妙・検出日時が全て同じ) の場合は、
    // 総合ランキングと同じ併記契約で同順位の全員を載せる。
    for (const entry of entries) {
      if (entry.category === category && entry.rank === best.rank) {
        categoryBest.push({
          category,
          categoryLabel: SENRYU_RANKING_CATEGORY_LABELS[category],
          entry,
        });
      }
    }
  }

  return {
    version: 1,
    guildId: input.guildId,
    periodType: input.period.periodType,
    periodKey: input.period.key,
    periodStart: formatJstIso(input.period.start),
    periodEnd: formatJstIso(input.period.end),
    generatedAt: formatJstIso(input.generatedAt),
    hasCandidates: entries.length > 0,
    top,
    categoryBest,
  };
}

/** いいね降順 → 微妙の少ない順 → 検出の早い順 → メッセージID順 (決定的にする) */
function compareCandidates(a: SenryuRankingCandidate, b: SenryuRankingCandidate): number {
  if (a.likeCount !== b.likeCount) return b.likeCount - a.likeCount;
  if (a.mehCount !== b.mehCount) return a.mehCount - b.mehCount;
  const byTime = a.detectedAt.getTime() - b.detectedAt.getTime();
  if (byTime !== 0) return byTime;
  return a.sourceMessageId < b.sourceMessageId ? -1 : a.sourceMessageId > b.sourceMessageId ? 1 : 0;
}

function toEntry(
  guildId: string,
  candidate: SenryuRankingCandidate,
  rank: number,
): SenryuRankingEntry {
  const category = categorizeSenryuDetection(candidate);
  return {
    rank,
    sourceMessageId: candidate.sourceMessageId,
    channelId: candidate.channelId,
    sourceAuthorId: candidate.sourceAuthorId,
    text: candidate.sourceText,
    segmentedText: candidate.phrases.join('／'),
    phrases: [...candidate.phrases],
    category,
    categoryLabel: SENRYU_RANKING_CATEGORY_LABELS[category],
    seasonWords: [...candidate.seasonWords],
    likeCount: candidate.likeCount,
    mehCount: candidate.mehCount,
    detectedAt: formatJstIso(candidate.detectedAt),
    messageUrl: `https://discord.com/channels/${guildId}/${candidate.channelId}/${candidate.sourceMessageId}`,
  };
}

// ---------------------------------------------------------------------------
// スナップショットストア (Prisma delegate の構造的 interface)
// ---------------------------------------------------------------------------

export interface SenryuRankingSnapshotRecord {
  id: string;
  guildId: string;
  periodType: string;
  periodStart: Date;
  periodEnd: Date;
  status: string;
  payload: unknown;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface SenryuDetectionRankingDelegate {
  findMany(args: Record<string, unknown>): Promise<
    {
      sourceMessageId: string;
      channelId: string;
      sourceAuthorId: string;
      sourceText: string;
      verseKind: string;
      seasonWords: string[];
      createdAt: Date;
    }[]
  >;
}

interface SenryuDetectionVoteRankingDelegate {
  findMany(args: Record<string, unknown>): Promise<{ sourceMessageId: string; vote: string }[]>;
}

interface SenryuDetectionEventRankingDelegate {
  findMany(args: Record<string, unknown>): Promise<{ sourceMessageId: string }[]>;
}

interface SenryuRankingSnapshotDelegate {
  findUnique(args: Record<string, unknown>): Promise<SenryuRankingSnapshotRecord | null>;
  create(args: Record<string, unknown>): Promise<SenryuRankingSnapshotRecord>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
}

export interface SenryuRankingPrismaClient {
  senryuDetection: SenryuDetectionRankingDelegate;
  senryuDetectionVote: SenryuDetectionVoteRankingDelegate;
  senryuDetectionEvent: SenryuDetectionEventRankingDelegate;
  senryuRankingSnapshot: SenryuRankingSnapshotDelegate;
}

/**
 * 原文から区切り (句の列) を復元する処理。検出レコードは句を保存して
 * いないため、集計時に検出コアで再分割する。再分割できない場合
 * (辞書ロード失敗等) は null を返し、呼び出し側が原文そのものを
 * 1句として扱う (fail-soft)。
 */
export type SenryuRankingSegmenter = (text: string) => Promise<string[] | null>;

export const defaultSenryuRankingSegmenter: SenryuRankingSegmenter = async (text) => {
  const result = await detectVerse(text, {
    patterns: [...DEFAULT_PATTERNS, TANKA_PATTERN],
    seasonWordDetector: defaultSeasonWordDetector,
  });
  return result.matched ? result.detection.phrases.map((phrase) => phrase.text) : null;
};

export interface CreateSenryuRankingStoreOptions {
  segmentText?: SenryuRankingSegmenter;
}

export interface SenryuRankingStore {
  /**
   * draft スナップショットを生成する。既存行 (draft／published) が
   * あればそれを返し、上書きしない (created=false)。
   */
  generateDraft(
    guildId: string,
    period: SenryuRankingPeriod,
    generatedAt: Date,
  ): Promise<{ snapshot: SenryuRankingSnapshotRecord; created: boolean }>;
  /**
   * スナップショットを確定 (published 化) する。確定時は公開時点の
   * 票で再集計した payload へ差し替えてから凍結する。draft が無ければ
   * 生成してそのまま確定する。既に published なら何もしない
   * (published=false)。
   */
  publish(
    guildId: string,
    period: SenryuRankingPeriod,
    publishedAt: Date,
  ): Promise<{ snapshot: SenryuRankingSnapshotRecord; published: boolean }>;
  /** published スナップショットを引く (投影 API 用の読み取り確認にも使う) */
  findPublished(
    guildId: string,
    period: SenryuRankingPeriod,
  ): Promise<SenryuRankingSnapshotRecord | null>;
  /** status を問わずスナップショットを引く (tick の未確定遡及の判定用) */
  findSnapshot(
    guildId: string,
    period: SenryuRankingPeriod,
  ): Promise<SenryuRankingSnapshotRecord | null>;
}

/**
 * context.prisma からランキングストアを組み立てる。delegate が揃って
 * いない環境 (migration 未適用・テスト等) では undefined を返し、
 * 呼び出し側はランキング生成だけを fail-soft で無効化する
 * (検出・投票・削除は従来どおり動く)。
 */
export function createSenryuRankingStore(
  prisma: unknown,
  options: CreateSenryuRankingStoreOptions = {},
): SenryuRankingStore | undefined {
  if (!isSenryuRankingPrismaClient(prisma)) return undefined;
  const detectionDelegate = prisma.senryuDetection;
  const voteDelegate = prisma.senryuDetectionVote;
  const eventDelegate = prisma.senryuDetectionEvent;
  const snapshotDelegate = prisma.senryuRankingSnapshot;
  const segmentText = options.segmentText ?? defaultSenryuRankingSegmenter;

  const findExisting = (guildId: string, period: SenryuRankingPeriod) =>
    snapshotDelegate.findUnique({
      where: {
        guildId_periodType_periodStart: {
          guildId,
          periodType: period.periodType,
          periodStart: period.start,
        },
      },
    });

  const aggregate = async (
    guildId: string,
    period: SenryuRankingPeriod,
    generatedAt: Date,
  ): Promise<SenryuRankingPayload> => {
    const detections = await detectionDelegate.findMany({
      where: {
        guildId,
        createdAt: { gte: period.start, lt: period.end },
      },
      orderBy: { createdAt: 'asc' },
    });
    if (detections.length === 0) {
      return buildSenryuRankingPayload({ guildId, period, candidates: [], generatedAt });
    }
    const sourceMessageIds = detections.map((detection) => detection.sourceMessageId);
    const [votes, deletionEvents] = await Promise.all([
      voteDelegate.findMany({
        where: { guildId, sourceMessageId: { in: sourceMessageIds } },
      }),
      eventDelegate.findMany({
        where: {
          guildId,
          sourceMessageId: { in: sourceMessageIds },
          deletionKey: DELETION_DEDUP_KEY,
        },
      }),
    ]);
    const deletedIds = new Set(deletionEvents.map((event) => event.sourceMessageId));
    const counts = new Map<string, { like: number; meh: number }>();
    for (const vote of votes) {
      const entry = counts.get(vote.sourceMessageId) ?? { like: 0, meh: 0 };
      if (vote.vote === 'like') entry.like += 1;
      else if (vote.vote === 'meh') entry.meh += 1;
      counts.set(vote.sourceMessageId, entry);
    }

    const candidates: SenryuRankingCandidate[] = [];
    for (const detection of detections) {
      // 削除済みの検出はランキングから除外する (S7a の削除イベント)
      if (deletedIds.has(detection.sourceMessageId)) continue;
      const count = counts.get(detection.sourceMessageId) ?? { like: 0, meh: 0 };
      // 足切り: いいね1以上 (決定5)
      if (count.like < 1) continue;
      const phrases = await segmentText(detection.sourceText).catch(() => null);
      candidates.push({
        sourceMessageId: detection.sourceMessageId,
        channelId: detection.channelId,
        sourceAuthorId: detection.sourceAuthorId,
        sourceText: detection.sourceText,
        phrases: phrases ?? [detection.sourceText],
        verseKind: detection.verseKind,
        seasonWords: detection.seasonWords,
        likeCount: count.like,
        mehCount: count.meh,
        detectedAt: detection.createdAt,
      });
    }
    return buildSenryuRankingPayload({ guildId, period, candidates, generatedAt });
  };

  return {
    async generateDraft(guildId, period, generatedAt) {
      const existing = await findExisting(guildId, period);
      if (existing) return { snapshot: existing, created: false };
      const payload = await aggregate(guildId, period, generatedAt);
      try {
        const snapshot = await snapshotDelegate.create({
          data: {
            guildId,
            periodType: period.periodType,
            periodStart: period.start,
            periodEnd: period.end,
            status: 'draft',
            payload: payload as unknown as Record<string, unknown>,
          },
        });
        return { snapshot, created: true };
      } catch (error) {
        // 並行 tick が先に作っていた場合は一意制約違反になる。
        // 既存行を正として返す (上書きしない)。
        if (!isUniqueConstraintViolation(error)) throw error;
        const raced = await findExisting(guildId, period);
        if (!raced) throw error;
        return { snapshot: raced, created: false };
      }
    },

    async publish(guildId, period, publishedAt) {
      const existing = await findExisting(guildId, period);
      if (existing?.status === 'published') return { snapshot: existing, published: false };
      // 確定は公開時点の集計で凍結する (Issue #1282 集計仕様)。
      // draft の payload (月末時点) はプレビュー用に過ぎないため、
      // ここで再集計して差し替える。
      const payload = await aggregate(guildId, period, publishedAt);
      if (!existing) {
        try {
          const snapshot = await snapshotDelegate.create({
            data: {
              guildId,
              periodType: period.periodType,
              periodStart: period.start,
              periodEnd: period.end,
              status: 'published',
              payload: payload as unknown as Record<string, unknown>,
              publishedAt,
            },
          });
          return { snapshot, published: true };
        } catch (error) {
          if (!isUniqueConstraintViolation(error)) throw error;
          const raced = await findExisting(guildId, period);
          if (!raced) throw error;
          if (raced.status === 'published') return { snapshot: raced, published: false };
          // draft が割り込んで作られた場合は下の条件付き更新へ合流する
          return publishDraftRow(snapshotDelegate, raced, payload, publishedAt);
        }
      }
      return publishDraftRow(snapshotDelegate, existing, payload, publishedAt);
    },

    async findPublished(guildId, period) {
      const existing = await findExisting(guildId, period);
      return existing?.status === 'published' ? existing : null;
    },

    async findSnapshot(guildId, period) {
      return findExisting(guildId, period);
    },
  };
}

/** draft 行を条件付き更新で published 化する。published 行は絶対に書き換えない */
async function publishDraftRow(
  snapshotDelegate: SenryuRankingSnapshotDelegate,
  draft: SenryuRankingSnapshotRecord,
  payload: SenryuRankingPayload,
  publishedAt: Date,
): Promise<{ snapshot: SenryuRankingSnapshotRecord; published: boolean }> {
  const { count } = await snapshotDelegate.updateMany({
    where: { id: draft.id, status: 'draft' },
    data: {
      status: 'published',
      payload: payload as unknown as Record<string, unknown>,
      publishedAt,
    },
  });
  if (count === 0) {
    // 並行 tick が先に確定させた。手元の draft は古い写しなので、
    // 凍結済みの published 行を読み直して正として返す。
    const winner = await snapshotDelegate.findUnique({
      where: {
        guildId_periodType_periodStart: {
          guildId: draft.guildId,
          periodType: draft.periodType,
          periodStart: draft.periodStart,
        },
      },
    });
    return { snapshot: winner ?? draft, published: false };
  }
  return {
    snapshot: { ...draft, status: 'published', payload, publishedAt },
    published: true,
  };
}

// ---------------------------------------------------------------------------
// スケジュール tick (月末 draft 生成 → 翌月1日 9:00 JST 確定)
// ---------------------------------------------------------------------------

export interface SenryuRankingTickLogger {
  info(meta: Record<string, unknown>, message: string): void;
}

export interface SenryuRankingTickResult {
  /** draft を生成 (または存在確認) した期間キー */
  draftsEnsured: string[];
  /** published 化した (または published 済みだった) 期間キー */
  publishedConfirmed: string[];
}

/**
 * 定期 tick の本体。JST の現在時刻から「いま行うべき生成・確定」を
 * 判定して冪等に実行する。Bot 再起動や tick の取りこぼしがあっても、
 * 次の tick で同じ状態へ収束する (過去の published は書き換えない)。
 *
 * - 確定 (毎 tick・先行): 確定時刻 (翌月1日 9:00 JST) を過ぎた期間を
 *   新しい順に遡って確定する。前月は行が無くても生成して確定する
 *   (月末に Bot が止まっていた場合の保険)。それより過去は draft 行が
 *   ある期間だけを対象にし、published 済みの期間に当たったら打ち切る
 *   (遡及は最大13か月分)。これにより、月末の tick しか成功しない
 *   場合でも前月分が未確定のまま残らず、長期間止まっていた場合も
 *   未確定分が順次 published 化へ収束する。1日 9:00 より前は前月の
 *   確定時刻がまだ先のため、遡及の起点は前々月になる。
 * - 月末最終日: 当月の monthly draft を生成 (12月は yearly も)。
 *   プレビュー (月次ハイライト側) の元になる。
 * - 翌月1日 9:00 JST 以前 (0:00〜8:59): 前月の draft が無ければ生成
 *   しておく (月末に Bot が止まっていた場合の保険)。
 */
export async function runSenryuRankingTick(
  store: SenryuRankingStore,
  guildId: string,
  now: Date,
  logger?: SenryuRankingTickLogger,
): Promise<SenryuRankingTickResult> {
  const parts = jstParts(now);
  const result: SenryuRankingTickResult = { draftsEnsured: [], publishedConfirmed: [] };

  const ensureDraft = async (period: SenryuRankingPeriod): Promise<void> => {
    const { snapshot, created } = await store.generateDraft(guildId, period, now);
    result.draftsEnsured.push(period.key);
    if (created) {
      const payload = snapshot.payload as SenryuRankingPayload;
      logger?.info(
        { guildId, periodType: period.periodType, periodKey: period.key },
        payload.hasCandidates
          ? '川柳ランキングの draft スナップショットを生成しました'
          : '川柳ランキングの draft スナップショットを生成しました (候補0件のため川柳の節は出ません)',
      );
    }
  };

  const confirmPublished = async (period: SenryuRankingPeriod): Promise<void> => {
    const { snapshot, published } = await store.publish(guildId, period, now);
    result.publishedConfirmed.push(period.key);
    if (published) {
      const payload = snapshot.payload as SenryuRankingPayload;
      logger?.info(
        { guildId, periodType: period.periodType, periodKey: period.key },
        payload.hasCandidates
          ? '川柳ランキングのスナップショットを確定しました'
          : '川柳ランキングのスナップショットを確定しました (候補0件のため川柳の節は出ません)',
      );
    }
  };

  // ---- 確定フェーズ (毎 tick・先行) ----
  // 確定時刻を過ぎた期間を新しい順に遡って確定する。月末最終日の
  // tick でも先にここを通すため、前月分が未確定のまま月を跨ぐことは
  // ない。1日 9:00 より前は前月の確定時刻がまだ先なので起点は前々月。
  const beforePublishTime = parts.day === 1 && parts.hour < 9;
  const firstOffset = beforePublishTime ? 2 : 1;
  const maxOffset = firstOffset + 13;
  for (let offset = firstOffset; offset <= maxOffset; offset += 1) {
    const period = monthlyPeriodShifted(now, -offset);
    if (offset > 1) {
      // 前月より過去は、行が存在する期間だけを対象にする。
      // published 済みに当たったら、それより過去は過去の tick で
      // 確定済みとして打ち切る。行が無い期間は飛ばして遡り続ける。
      const existing = await store.findSnapshot(guildId, period);
      if (existing?.status === 'published') break;
      if (!existing) continue;
    }
    await confirmPublished(period);
    if (period.key.endsWith('-12')) {
      const year = Number(period.key.slice(0, 4));
      if (offset === 1) {
        // 前月が12月のときは yearly も同時に確定する (行が無ければ生成)
        await confirmPublished(yearlyPeriod(year));
      } else {
        // 遡及時は yearly の draft 行がある場合だけ確定する
        const existingYearly = await store.findSnapshot(guildId, yearlyPeriod(year));
        if (existingYearly && existingYearly.status !== 'published') {
          await confirmPublished(yearlyPeriod(year));
        }
      }
    }
  }

  // ---- draft 生成フェーズ ----
  if (isLastDayOfMonthJst(now)) {
    await ensureDraft(currentMonthlyPeriod(now));
    if (parts.month === 12) {
      await ensureDraft(yearlyPeriod(parts.year));
    }
    return result;
  }

  if (beforePublishTime) {
    const previousMonth = previousMonthlyPeriod(now);
    await ensureDraft(previousMonth);
    if (previousMonth.key.endsWith('-12')) {
      await ensureDraft(yearlyPeriod(parts.year - 1));
    }
  }
  return result;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

function isSenryuRankingPrismaClient(value: unknown): value is SenryuRankingPrismaClient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as {
    senryuDetection?: unknown;
    senryuDetectionVote?: unknown;
    senryuDetectionEvent?: unknown;
    senryuRankingSnapshot?: unknown;
  };
  return (
    hasMethods(candidate.senryuDetection, ['findMany']) &&
    hasMethods(candidate.senryuDetectionVote, ['findMany']) &&
    hasMethods(candidate.senryuDetectionEvent, ['findMany']) &&
    hasMethods(candidate.senryuRankingSnapshot, ['findUnique', 'create', 'updateMany'])
  );
}

function hasMethods(value: unknown, methods: string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return methods.every((method) => typeof record[method] === 'function');
}
