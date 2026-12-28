import { Injectable } from '@nestjs/common';
import {
  detectionNotFoundError,
  guildNotFoundError,
  validationError,
  wordConflictError,
  wordNotFoundError,
} from './senryu-admin.errors';
import type { SenryuWordValidator } from './senryu-word-validation';

/**
 * 川柳 Admin 連携サービス (Herta #1285、設計 #1283 §3・§5・§6)。
 * ivrm-web Admin (S7c #3456) への読み取り投影と、分類タグ・季語・
 * 除外語の書き込みを担う。データの正は Herta DB で、Admin 側は
 * 保持しない (read-only projection の原則。書き込みは本モジュールの
 * 3種に限定する)。
 *
 * 契約 (S7c への申し送り。全文は PR #1285 記録と本ファイル末尾):
 * - 全エンドポイント共通: HMAC 署名 (senryu-admin-auth.ts)。
 *   secret 未設定時は guard が全リクエストを 503 で拒否する。
 * - 書き込みリクエストの body には actorId (Admin 利用者の識別子)
 *   が必須で、変更履歴・レビューの reviewer にそのまま残す
 *   (moderation の書き込みと同型)。
 * - 日時は ISO 8601 (UTC) で返す。ページングは
 *   { items, total, page, pageSize, totalPages } (moderation と同型)。
 */

export const SENRYU_ADMIN_PRISMA = 'SENRYU_ADMIN_PRISMA';
export const SENRYU_WORD_VALIDATOR = 'SENRYU_WORD_VALIDATOR';

/** 分類タグ (schema の SenryuDetectionReview.tag の値域) */
export const SENRYU_REVIEW_TAGS = [
  'reading-error',
  'boundary',
  'season-word',
  'kind-mismatch',
  'out-of-place',
  'not-error',
] as const;
export type SenryuReviewTag = (typeof SENRYU_REVIEW_TAGS)[number];

/** 季節 (schema の SenryuSeasonWord.season の値域) */
export const SENRYU_SEASONS = ['spring', 'summer', 'autumn', 'winter', 'new-year'] as const;
export type SenryuSeason = (typeof SENRYU_SEASONS)[number];

export const SENRYU_VERSE_KINDS = ['five-seven-five', 'tanka'] as const;
export type SenryuVerseKind = (typeof SENRYU_VERSE_KINDS)[number];

const DELETION_EVENT_TYPES = ['reply_deleted_button', 'reply_deleted_observed'] as const;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const MAX_REVIEW_NOTE_LENGTH = 2000;
const MAX_ACTOR_ID_LENGTH = 128;
/** 書き込みの競合リトライ上限 (S6 の publishDraftRow と同型の楽観ロック) */
const MAX_WRITE_ATTEMPTS = 3;

/** Prisma の既知エラーコード判定 (external-game-sessions と同型) */
function isPrismaErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === code;
}

/** リトライ上限まで競合が続いた場合。Admin 側の再試行を促す */
function concurrentUpdateError() {
  return validationError('同時に更新されたため保存できませんでした。もう一度お試しください');
}

// ---- Prisma 構造的インターフェース (@herta/db の実クライアントを module で注入) ----

export interface SenryuDetectionRow {
  id: string;
  guildId: string;
  channelId: string;
  sourceMessageId: string;
  replyMessageId: string | null;
  sourceAuthorId: string;
  sourceText: string;
  verseKind: string;
  seasonWords: string[];
  createdAt: Date;
}

export interface SenryuDetectionVoteRow {
  id: string;
  guildId: string;
  sourceMessageId: string;
  voterId: string;
  vote: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SenryuDetectionEventRow {
  id: string;
  guildId: string;
  sourceMessageId: string;
  eventType: string;
  actorId: string | null;
  vote: string | null;
  previousVote: string | null;
  deletionKey: string | null;
  createdAt: Date;
}

export interface SenryuDetectionReviewRow {
  id: string;
  guildId: string;
  sourceMessageId: string;
  tag: string;
  note: string | null;
  reviewer: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SenryuSeasonWordRow {
  word: string;
  season: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
  updatedBy: string | null;
}

export interface SenryuExclusionWordRow {
  word: string;
  createdAt: Date;
  createdBy: string | null;
}

export interface SenryuRuleChangeRow {
  id: string;
  target: string;
  word: string;
  action: string;
  previousValue: string | null;
  newValue: string | null;
  changedBy: string;
  createdAt: Date;
}

interface Delegate<T> {
  findMany(args?: Record<string, unknown>): Promise<T[]>;
  findFirst(args?: Record<string, unknown>): Promise<T | null>;
  findUnique(args?: Record<string, unknown>): Promise<T | null>;
  count(args?: Record<string, unknown>): Promise<number>;
  create(args?: Record<string, unknown>): Promise<T>;
  update(args?: Record<string, unknown>): Promise<T>;
  upsert(args?: Record<string, unknown>): Promise<T>;
  delete(args?: Record<string, unknown>): Promise<T>;
  /** 条件付き書き込み (楽観ロック相当。P2025 を投げず { count } を返す) */
  updateMany(args?: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args?: Record<string, unknown>): Promise<{ count: number }>;
  groupBy(args?: Record<string, unknown>): Promise<unknown[]>;
}

export interface SenryuAdminPrismaClient {
  guild: { findUnique(args: Record<string, unknown>): Promise<{ id: string } | null> };
  senryuDetection: Delegate<SenryuDetectionRow>;
  senryuDetectionVote: Delegate<SenryuDetectionVoteRow>;
  senryuDetectionEvent: Delegate<SenryuDetectionEventRow>;
  senryuDetectionReview: Delegate<SenryuDetectionReviewRow>;
  senryuSeasonWord: Delegate<SenryuSeasonWordRow>;
  senryuExclusionWord: Delegate<SenryuExclusionWordRow>;
  senryuRuleChange: Delegate<SenryuRuleChangeRow>;
  $transaction<T>(callback: (tx: SenryuAdminPrismaClient) => Promise<T>): Promise<T>;
}

// ---- 入力型 ----

export interface DetectionListQuery {
  page?: string;
  pageSize?: string;
  from?: string;
  to?: string;
  verseKind?: string;
  channelId?: string;
  /** 'true' のとき削除済みのみ */
  deletedOnly?: string;
  /** 微妙が◯件以上 (0以上の整数) */
  mehMin?: string;
  /** 'true' のとき微妙がいいねを上回るもののみ */
  mehExceedsLikes?: string;
  /** 分類タグ、または未分類を表す 'unreviewed' */
  reviewTag?: string;
}

export interface RuleChangeListQuery {
  page?: string;
  pageSize?: string;
  target?: string;
}

export interface UpdateReviewInput {
  actorId?: unknown;
  tag?: unknown;
  note?: unknown;
}

export interface AddSeasonWordInput {
  actorId?: unknown;
  word?: unknown;
  season?: unknown;
}

export interface ChangeSeasonInput {
  actorId?: unknown;
  season?: unknown;
}

export interface ActorInput {
  actorId?: unknown;
}

export interface AddExclusionWordInput {
  actorId?: unknown;
  word?: unknown;
}

@Injectable()
export class SenryuAdminService {
  constructor(
    private readonly prisma: SenryuAdminPrismaClient,
    private readonly wordValidator: SenryuWordValidator,
  ) {}

  /** guildId 形式 (400) と Guild 存在 (404) の境界検証 (moderation と同型) */
  async assertGuildExists(guildId: string): Promise<void> {
    assertGuildIdFormat(guildId);
    const guild = await this.prisma.guild.findUnique({ where: { id: guildId } });
    if (!guild) throw guildNotFoundError();
  }

  // ---- 読み取り: 検出履歴 ----

  /**
   * 検出履歴一覧。票数・削除状態・レビューは別テーブルのため、
   * 対象 Guild の検出を単純条件で引いてからメモリ上で集計・絞り込み・
   * ページングする。検出は「偶然17/31音になった投稿」だけが記録される
   * ため件数は小さく、この方式で足りる (件数が桁で増えたら SQL 集計へ
   * 移すこと)。
   */
  async listDetections(guildId: string, query: DetectionListQuery) {
    await this.assertGuildExists(guildId);
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    const where: Record<string, unknown> = { guildId };
    if (query.verseKind) {
      where.verseKind = requireEnum(query.verseKind, SENRYU_VERSE_KINDS, '種別');
    }
    if (query.channelId) {
      where.channelId = requireDiscordId(query.channelId, 'channelId');
    }
    const from = parseDate(query.from, 'from');
    const to = parseDate(query.to, 'to');
    if (from || to) {
      const createdAt: Record<string, unknown> = {};
      if (from) createdAt.gte = from;
      if (to) createdAt.lt = to;
      where.createdAt = createdAt;
    }
    const mehMin = query.mehMin === undefined ? null : parseNonNegativeInt(query.mehMin, 'mehMin');
    const deletedOnly = parseBooleanFlag(query.deletedOnly, 'deletedOnly');
    const mehExceedsLikes = parseBooleanFlag(query.mehExceedsLikes, 'mehExceedsLikes');
    const reviewTag =
      query.reviewTag === undefined
        ? null
        : query.reviewTag === 'unreviewed'
          ? ('unreviewed' as const)
          : requireEnum(query.reviewTag, SENRYU_REVIEW_TAGS, '分類タグ');

    const detections = await this.prisma.senryuDetection.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    const enriched = await this.enrichDetections(guildId, detections);

    const filtered = enriched.filter((item) => {
      if (deletedOnly && !item.deleted) return false;
      if (mehMin !== null && item.mehCount < mehMin) return false;
      if (mehExceedsLikes && !(item.mehCount > item.likeCount)) return false;
      if (reviewTag === 'unreviewed' && item.review !== null) return false;
      if (reviewTag !== null && reviewTag !== 'unreviewed' && item.review?.tag !== reviewTag) {
        return false;
      }
      return true;
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const items = filtered.slice((resolvedPage - 1) * pageSize, resolvedPage * pageSize);
    return { items, total, page: resolvedPage, pageSize, totalPages };
  }

  /** 検出詳細 (票数・削除状態・レビュー + イベント履歴の時系列) */
  async getDetection(guildId: string, sourceMessageId: string) {
    await this.assertGuildExists(guildId);
    assertMessageIdFormat(sourceMessageId);
    const detection = await this.prisma.senryuDetection.findFirst({
      where: { guildId, sourceMessageId },
    });
    if (!detection) throw detectionNotFoundError();
    const [enriched] = await this.enrichDetections(guildId, [detection]);
    const events = await this.prisma.senryuDetectionEvent.findMany({
      where: { guildId, sourceMessageId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return {
      detection: enriched,
      events: events.map(toEventDto),
    };
  }

  /** 分類別件数 (タグごとのレビュー件数 + 未分類の検出件数) */
  async getReviewSummary(guildId: string) {
    await this.assertGuildExists(guildId);
    const grouped = (await this.prisma.senryuDetectionReview.groupBy({
      by: ['tag'],
      where: { guildId },
      _count: { _all: true },
    })) as Array<{ tag: string; _count: { _all: number } }>;
    const byTag: Record<string, number> = {};
    for (const tag of SENRYU_REVIEW_TAGS) byTag[tag] = 0;
    let reviewed = 0;
    for (const row of grouped) {
      byTag[row.tag] = row._count._all;
      reviewed += row._count._all;
    }
    const totalDetections = await this.prisma.senryuDetection.count({ where: { guildId } });
    return {
      guildId,
      totalDetections,
      reviewed,
      unreviewed: Math.max(0, totalDetections - reviewed),
      byTag,
    };
  }

  // ---- 書き込み: 分類タグ ----

  /**
   * 分類タグの付与・更新。レビュー行自体が reviewer と作成・更新時刻を
   * 持つことに加え、変更前後のタグを senryu_rule_changes
   * (target='review') にも残し、「誰が・いつ・何を変えたか」を他の
   * 書き込みと一元的に辿れるようにする。
   *
   * 直前タグはトランザクション内で読み直し、更新の where 条件に含めて
   * その値に束縛する (楽観ロック相当、S6 の publishDraftRow と同型)。
   * 並行更新が先に直前値を変えた場合は条件に合わず count 0 になるので、
   * 履歴を書かずに読み直してリトライする (上限3回)。これにより履歴の
   * previousValue は、実際に置き換えた値と必ず一致する。
   */
  async updateReview(guildId: string, sourceMessageId: string, input: UpdateReviewInput) {
    await this.assertGuildExists(guildId);
    assertMessageIdFormat(sourceMessageId);
    const actorId = requireActorId(input.actorId);
    const tag = requireEnumValue(input.tag, SENRYU_REVIEW_TAGS, '分類タグ');
    const note = normalizeNote(input.note);

    const detection = await this.prisma.senryuDetection.findFirst({
      where: { guildId, sourceMessageId },
    });
    if (!detection) throw detectionNotFoundError();

    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const saved = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.senryuDetectionReview.findFirst({
          where: { guildId, sourceMessageId },
        });
        const previousTag = existing?.tag ?? null;
        let updated: SenryuDetectionReviewRow | null;
        if (existing) {
          const { count } = await tx.senryuDetectionReview.updateMany({
            where: { guildId, sourceMessageId, tag: previousTag },
            data: { tag, note, reviewer: actorId },
          });
          if (count === 0) return null;
          updated = await tx.senryuDetectionReview.findFirst({
            where: { guildId, sourceMessageId },
          });
        } else {
          try {
            updated = await tx.senryuDetectionReview.create({
              data: { guildId, sourceMessageId, tag, note, reviewer: actorId },
            });
          } catch (error) {
            // 並行してレビュー行が作られた (P2002)。読み直して更新経路へ。
            if (isPrismaErrorCode(error, 'P2002')) return null;
            throw error;
          }
        }
        if (!updated) return null;
        await tx.senryuRuleChange.create({
          data: {
            target: 'review',
            word: sourceMessageId,
            action: 'tag',
            previousValue: previousTag,
            newValue: tag,
            changedBy: actorId,
          },
        });
        return updated;
      });
      if (saved) return { review: toReviewDto(saved) };
    }
    throw concurrentUpdateError();
  }

  // ---- 読み取り: 季語・除外語・変更履歴 ----

  async listSeasonWords() {
    const rows = await this.prisma.senryuSeasonWord.findMany({
      orderBy: [{ season: 'asc' }, { word: 'asc' }],
    });
    return { items: rows.map(toSeasonWordDto), total: rows.length };
  }

  async listExclusionWords() {
    const rows = await this.prisma.senryuExclusionWord.findMany({
      orderBy: [{ word: 'asc' }],
    });
    return { items: rows.map(toExclusionWordDto), total: rows.length };
  }

  async listRuleChanges(query: RuleChangeListQuery) {
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    const where: Record<string, unknown> = {};
    if (query.target) {
      where.target = requireEnum(query.target, ['season', 'exclusion', 'review'], '対象');
    }
    const total = await this.prisma.senryuRuleChange.count({ where });
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const rows = await this.prisma.senryuRuleChange.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (resolvedPage - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map(toRuleChangeDto),
      total,
      page: resolvedPage,
      pageSize,
      totalPages,
    };
  }

  // ---- 書き込み: 季語 ----

  /**
   * 季語の追加。保存時検証 (基本形一致・重複なし・季節は5種) を
   * 通らない語は保存しない (400)。検証器が使えない場合は 503 で
   * fail-closed とし、無検証の保存はしない。
   *
   * 存在チェックと create の間に並行リクエストが先に作った場合は
   * 主キー制約 P2002 になるため、409 (word_conflict) へ変換する。
   */
  async addSeasonWord(input: AddSeasonWordInput) {
    const actorId = requireActorId(input.actorId);
    const season = requireEnumValue(input.season, SENRYU_SEASONS, '季節');
    const validated = await this.wordValidator.validate(input.word);
    if (!validated.ok) throw validationError(validated.reason);
    const word = validated.word;

    const existing = await this.prisma.senryuSeasonWord.findUnique({ where: { word } });
    if (existing) throw wordConflictError(word);

    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const created = await tx.senryuSeasonWord.create({
          data: { word, season, enabled: true, updatedBy: actorId },
        });
        await tx.senryuRuleChange.create({
          data: {
            target: 'season',
            word,
            action: 'add',
            previousValue: null,
            newValue: season,
            changedBy: actorId,
          },
        });
        return created;
      });
      return { seasonWord: toSeasonWordDto(saved) };
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) throw wordConflictError(word);
      throw error;
    }
  }

  /**
   * 季語の季節変更。変更前後の季節を変更履歴に残す。
   *
   * 直前の季節はトランザクション内で読み直し、更新の where 条件に含めて
   * その値に束縛する (updateReview と同型の楽観ロック)。並行変更が先に
   * 季節を変えた場合は count 0 になるので、読み直してリトライする
   * (上限3回)。並行して行が消えた場合は読み直しで 404 になる。
   * 有効な語の移動では、移行元季節のカバーも更新後に数えて確認する
   * (最後の1語の移動は 400 で拒否し、例外でロールバックする)。
   */
  async changeSeasonWordSeason(wordParam: string, input: ChangeSeasonInput) {
    const actorId = requireActorId(input.actorId);
    const season = requireEnumValue(input.season, SENRYU_SEASONS, '季節');
    const word = decodeWordParam(wordParam);
    const existing = await this.prisma.senryuSeasonWord.findUnique({ where: { word } });
    if (!existing) throw wordNotFoundError(word);
    if (existing.season === season) {
      throw validationError('既に同じ季節に設定されています');
    }

    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const saved = await this.prisma.$transaction(async (tx) => {
        const current = await tx.senryuSeasonWord.findUnique({ where: { word } });
        if (!current) throw wordNotFoundError(word);
        if (current.season === season) {
          throw validationError('既に同じ季節に設定されています');
        }
        const previousSeason = current.season;
        const { count } = await tx.senryuSeasonWord.updateMany({
          where: { word, season: previousSeason },
          data: { season, updatedBy: actorId },
        });
        if (count === 0) return null;
        if (current.enabled) {
          // 更新後に移行元の残数を数える。並行する変更・削除と合わさって
          // 無カバーになる場合は、最後に 0 を見た方が例外でロールバックする。
          const remaining = await tx.senryuSeasonWord.count({
            where: { season: previousSeason, enabled: true },
          });
          if (remaining === 0) {
            throw validationError(
              'その季節の有効な季語がこの語だけのため移動できません (季節カバーの維持)',
            );
          }
        }
        await tx.senryuRuleChange.create({
          data: {
            target: 'season',
            word,
            action: 'season_change',
            previousValue: previousSeason,
            newValue: season,
            changedBy: actorId,
          },
        });
        return (await tx.senryuSeasonWord.findUnique({ where: { word } }))!;
      });
      if (saved) return { seasonWord: toSeasonWordDto(saved) };
    }
    throw concurrentUpdateError();
  }

  /**
   * 季語の削除。その季節の有効な季語がこの1語だけの場合は、季節
   * カバーを壊すため削除できない (400)。内蔵リストの健全性テストが
   * 課す「全季節カバー」を Admin 経路でも落とさないための担保。
   *
   * 削除はトランザクション内で行い、残数は削除後に数える。並行削除が
   * 重なっても、最後の1語を消したトランザクションだけが 0 を見て
   * 例外でロールバックするため、カバーは壊れない (write skew の防止)。
   * 直前の季節はトランザクション内で読み直し、削除の where 条件に
   * 含めてその値に束縛する (条件に合わない = 並行変更があったので
   * 読み直してリトライする。上限3回)。
   */
  async removeSeasonWord(wordParam: string, input: ActorInput) {
    const actorId = requireActorId(input.actorId);
    const word = decodeWordParam(wordParam);
    const existing = await this.prisma.senryuSeasonWord.findUnique({ where: { word } });
    if (!existing) throw wordNotFoundError(word);

    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const removed = await this.prisma.$transaction(async (tx) => {
        const current = await tx.senryuSeasonWord.findUnique({ where: { word } });
        if (!current) throw wordNotFoundError(word);
        const previousSeason = current.season;
        const { count } = await tx.senryuSeasonWord.deleteMany({
          where: { word, season: previousSeason },
        });
        if (count === 0) return false;
        if (current.enabled) {
          const remaining = await tx.senryuSeasonWord.count({
            where: { season: previousSeason, enabled: true },
          });
          if (remaining === 0) {
            throw validationError(
              'その季節の有効な季語がこの語だけのため削除できません (季節カバーの維持)',
            );
          }
        }
        await tx.senryuRuleChange.create({
          data: {
            target: 'season',
            word,
            action: 'remove',
            previousValue: previousSeason,
            newValue: null,
            changedBy: actorId,
          },
        });
        return true;
      });
      if (removed) return { removed: true, word };
    }
    throw concurrentUpdateError();
  }

  // ---- 書き込み: 除外語 ----

  /**
   * 除外語の追加。季語と同じ保存時検証 (基本形一致・重複なし) を必須とする。
   * 存在チェックと create の間に並行リクエストが先に作った場合は
   * 主キー制約 P2002 になるため、409 (word_conflict) へ変換する。
   */
  async addExclusionWord(input: AddExclusionWordInput) {
    const actorId = requireActorId(input.actorId);
    const validated = await this.wordValidator.validate(input.word);
    if (!validated.ok) throw validationError(validated.reason);
    const word = validated.word;

    const existing = await this.prisma.senryuExclusionWord.findUnique({ where: { word } });
    if (existing) throw wordConflictError(word);

    try {
      const saved = await this.prisma.$transaction(async (tx) => {
        const created = await tx.senryuExclusionWord.create({
          data: { word, createdBy: actorId },
        });
        await tx.senryuRuleChange.create({
          data: {
            target: 'exclusion',
            word,
            action: 'add',
            previousValue: null,
            newValue: null,
            changedBy: actorId,
          },
        });
        return created;
      });
      return { exclusionWord: toExclusionWordDto(saved) };
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) throw wordConflictError(word);
      throw error;
    }
  }

  /**
   * 除外語の削除。存在チェック後に並行して消された場合は deleteMany
   * の count 0 で検知して 404 にする (updateMany / deleteMany は
   * P2025 を投げないため、件数で判定する)。
   */
  async removeExclusionWord(wordParam: string, input: ActorInput) {
    const actorId = requireActorId(input.actorId);
    const word = decodeWordParam(wordParam);
    const existing = await this.prisma.senryuExclusionWord.findUnique({ where: { word } });
    if (!existing) throw wordNotFoundError(word);

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.senryuExclusionWord.deleteMany({ where: { word } });
      if (count === 0) throw wordNotFoundError(word);
      await tx.senryuRuleChange.create({
        data: {
          target: 'exclusion',
          word,
          action: 'remove',
          previousValue: null,
          newValue: null,
          changedBy: actorId,
        },
      });
    });
    return { removed: true, word };
  }

  // ---- 集計ヘルパー ----

  /** 検出レコードへ現在票の集計・削除状態・レビューを付けた DTO を作る */
  private async enrichDetections(guildId: string, detections: SenryuDetectionRow[]) {
    if (detections.length === 0) return [];
    const messageIds = detections.map((d) => d.sourceMessageId);
    const [votes, events, reviews] = await Promise.all([
      this.prisma.senryuDetectionVote.findMany({
        where: { guildId, sourceMessageId: { in: messageIds } },
      }),
      this.prisma.senryuDetectionEvent.findMany({
        where: {
          guildId,
          sourceMessageId: { in: messageIds },
          eventType: { in: [...DELETION_EVENT_TYPES] },
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.senryuDetectionReview.findMany({
        where: { guildId, sourceMessageId: { in: messageIds } },
      }),
    ]);

    const voteCounts = new Map<string, { likeCount: number; mehCount: number }>();
    for (const vote of votes) {
      const entry = voteCounts.get(vote.sourceMessageId) ?? { likeCount: 0, mehCount: 0 };
      if (vote.vote === 'like') entry.likeCount += 1;
      if (vote.vote === 'meh') entry.mehCount += 1;
      voteCounts.set(vote.sourceMessageId, entry);
    }
    // 削除イベントは同一検出につき最初の1件だけが有効 (S7a の冪等化)
    const deletionByMessage = new Map<string, SenryuDetectionEventRow>();
    for (const event of events) {
      if (!deletionByMessage.has(event.sourceMessageId)) {
        deletionByMessage.set(event.sourceMessageId, event);
      }
    }
    const reviewByMessage = new Map(reviews.map((r) => [r.sourceMessageId, r]));

    return detections.map((detection) => {
      const counts = voteCounts.get(detection.sourceMessageId) ?? { likeCount: 0, mehCount: 0 };
      const deletion = deletionByMessage.get(detection.sourceMessageId) ?? null;
      const review = reviewByMessage.get(detection.sourceMessageId) ?? null;
      return {
        ...toDetectionDto(detection),
        likeCount: counts.likeCount,
        mehCount: counts.mehCount,
        deleted: deletion !== null,
        deletion: deletion
          ? {
              eventType: deletion.eventType,
              actorId: deletion.actorId,
              deletedAt: deletion.createdAt.toISOString(),
            }
          : null,
        review: review ? toReviewDto(review) : null,
      };
    });
  }
}

// ---- DTO ----

function toDetectionDto(row: SenryuDetectionRow) {
  return {
    id: row.id,
    guildId: row.guildId,
    channelId: row.channelId,
    sourceMessageId: row.sourceMessageId,
    replyMessageId: row.replyMessageId,
    sourceAuthorId: row.sourceAuthorId,
    sourceText: row.sourceText,
    verseKind: row.verseKind,
    seasonWords: row.seasonWords,
    createdAt: row.createdAt.toISOString(),
  };
}

function toReviewDto(row: SenryuDetectionReviewRow) {
  return {
    id: row.id,
    guildId: row.guildId,
    sourceMessageId: row.sourceMessageId,
    tag: row.tag,
    note: row.note,
    reviewer: row.reviewer,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toEventDto(row: SenryuDetectionEventRow) {
  return {
    id: row.id,
    eventType: row.eventType,
    actorId: row.actorId,
    vote: row.vote,
    previousVote: row.previousVote,
    createdAt: row.createdAt.toISOString(),
  };
}

function toSeasonWordDto(row: SenryuSeasonWordRow) {
  return {
    word: row.word,
    season: row.season,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}

function toExclusionWordDto(row: SenryuExclusionWordRow) {
  return {
    word: row.word,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

function toRuleChangeDto(row: SenryuRuleChangeRow) {
  return {
    id: row.id,
    target: row.target,
    word: row.word,
    action: row.action,
    previousValue: row.previousValue,
    newValue: row.newValue,
    changedBy: row.changedBy,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---- バリデーション ----

export function assertGuildIdFormat(guildId: string): void {
  if (!/^\d+$/.test(guildId)) {
    throw validationError('guildId は数字文字列で指定してください');
  }
}

function assertMessageIdFormat(sourceMessageId: string): void {
  if (!/^\d+$/.test(sourceMessageId)) {
    throw validationError('sourceMessageId は数字文字列で指定してください');
  }
}

function requireActorId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw validationError('actorId が必要です');
  }
  const actorId = value.trim();
  if (actorId.length > MAX_ACTOR_ID_LENGTH) {
    throw validationError('actorId が長すぎます');
  }
  return actorId;
}

function normalizeNote(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw validationError('note は文字列で指定してください');
  const note = value.trim();
  if (note.length === 0) return null;
  if (note.length > MAX_REVIEW_NOTE_LENGTH) {
    throw validationError(`note は ${MAX_REVIEW_NOTE_LENGTH} 文字以内で指定してください`);
  }
  return note;
}

function decodeWordParam(value: string): string {
  const word = value.trim();
  if (word.length === 0) throw validationError('語が空です');
  return word;
}

function parsePositiveInt(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw validationError(`${label} が不正です`);
  }
  return parsed;
}

function parseNonNegativeInt(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw validationError(`${label} が不正です`);
  }
  return parsed;
}

function parseBooleanFlag(value: string | undefined, label: string): boolean {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw validationError(`${label} が不正です`);
}

function parseDate(value: string | undefined, label: string): Date | null {
  if (value === undefined) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw validationError(`${label} が不正です`);
  return date;
}

function requireEnum<T extends string>(value: string, allowed: readonly T[], label: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw validationError(`${label}が不正です`);
  }
  return value as T;
}

function requireEnumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw validationError(`${label}が不正です`);
  }
  return value as T;
}

function requireDiscordId(value: string, label: string): string {
  if (!/^\d+$/.test(value)) throw validationError(`${label} が不正です`);
  return value;
}
