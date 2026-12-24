import { Injectable } from '@nestjs/common';
import { guildNotFoundError, validationError } from './moderation-admin.errors';
import {
  isRecord,
  isSafeAutomaticRegexPattern,
  MAX_AUTOMATIC_PATTERN_LENGTH,
  MAX_AUTOMATIC_REGEX_PATTERNS,
  MAX_AUTOMATIC_WORD_PATTERNS,
  normalizeAutomaticText,
  normalizeModerationConfig,
  type ModerationConfig,
} from './moderation-config';
import {
  MAX_VIOLATION_SCORE_DECAY_DAYS,
  MAX_VIOLATION_SCORE_POINTS_PER_DETECTION,
  MAX_VIOLATION_SCORE_THRESHOLD_POINTS,
  MAX_VIOLATION_SCORE_THRESHOLDS,
  MAX_VIOLATION_SCORE_TIMEOUT_MINUTES,
  normalizeModerationViolationScoreConfig,
  VIOLATION_SCORE_DETECTION_KINDS,
  VIOLATION_SCORE_THRESHOLD_ACTIONS,
  type ModerationViolationScoreConfig,
  type ViolationScoreDetectionKind,
  type ViolationScorePointsEntry,
  type ViolationScoreThreshold,
  type ViolationScoreThresholdAction,
} from './moderation-violation-score-config';

/**
 * moderation プラグインの ModerationPrismaClient と同じ構造的インターフェース。
 * 実体は @herta/db の PrismaClient (apps/api の既存依存) を module 側で注入する。
 */
export interface ModerationAdminPrismaClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  $transaction<T>(callback: (tx: ModerationAdminTransactionClient) => Promise<T>): Promise<T>;
  auditLog: {
    create(args: Record<string, unknown>): Promise<unknown>;
  };
}

export interface ModerationAdminTransactionClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number>;
  auditLog: {
    create(args: Record<string, unknown>): Promise<unknown>;
  };
}

export const MODERATION_ADMIN_PRISMA = 'MODERATION_ADMIN_PRISMA';

const MODERATION_PLUGIN_ID = 'moderation';
const DETECTION_KINDS = [
  'word_exact',
  'word_contains',
  'word_regex',
  'invite_link',
  'url_malicious',
  'mention_burst',
  'message_burst',
  'duplicate_message',
  'spam_image',
] as const;
const REVIEW_STATUSES = ['unreviewed', 'confirmed', 'false_positive', 'ignored'] as const;
const CASE_ACTIONS = [
  'warn',
  'delete',
  'warn_delete',
  'timeout',
  'role',
  'blacklist',
  'kick',
  'ban',
  'flag',
] as const;
const CASE_STATUSES = ['active', 'completed', 'revoked', 'failed'] as const;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export interface DetectionListQuery {
  page?: string;
  pageSize?: string;
  kind?: string;
  reviewStatus?: string;
  userId?: string;
  channelId?: string;
  from?: string;
  to?: string;
}

export interface CaseListQuery {
  page?: string;
  pageSize?: string;
  action?: string;
  status?: string;
  targetUserId?: string;
  from?: string;
  to?: string;
}

export interface UpdateKeywordsInput {
  actorId?: unknown;
  autoExactWords?: unknown;
  autoContainsWords?: unknown;
  autoRegexPatterns?: unknown;
}

export interface SpamImageHashListQuery {
  page?: string;
  pageSize?: string;
  active?: string;
}

export interface ViolatorListQuery {
  page?: string;
  pageSize?: string;
}

export interface UpdateScoreConfigInput {
  actorId?: unknown;
  violationScoreEnabled?: unknown;
  violationScoreDecayDays?: unknown;
  violationScorePoints?: unknown;
  violationScoreThresholds?: unknown;
}

interface DetectionRow {
  id: string;
  guild_id: string;
  message_id: string;
  channel_id: string;
  user_id: string;
  detection_kind: string;
  mode: string;
  message_length: number;
  observed_count: number | null;
  threshold: number | null;
  rule_index: number | null;
  review_status: string;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  occurred_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface SpamImageHashRow {
  id: string;
  guild_id: string;
  hash_algorithm: string;
  hash_value: string;
  source: string;
  created_by: string;
  note: string | null;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

interface ViolatorRow {
  user_id: string;
  current_score: number;
  active_event_count: number;
  last_violation_at: Date;
}

interface CaseRow {
  id: string;
  guild_id: string;
  case_number: number;
  action: string;
  target_user_id: string;
  moderator_user_id: string;
  reason: string | null;
  status: string;
  duration_seconds: number | null;
  expires_at: Date | null;
  discord_action_id: string | null;
  source: string;
  origin_detection_id: string | null;
  created_at: Date;
  updated_at: Date;
}

@Injectable()
export class ModerationAdminService {
  constructor(private readonly prisma: ModerationAdminPrismaClient) {}

  /** guildId 形式 (400) と Guild 存在 (404) の境界検証。全エンドポイント共通 */
  async assertGuildExists(guildId: string): Promise<void> {
    assertGuildIdFormat(guildId);
    const rows = await this.prisma.$queryRawUnsafe<Array<{ id: string }>>(
      'SELECT id FROM guilds WHERE id = $1',
      guildId,
    );
    if (!rows[0]) throw guildNotFoundError();
  }

  async getOverview(guildId: string) {
    await this.assertGuildExists(guildId);
    const stats = await this.getDetectionStats(guildId);
    const caseRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      'SELECT COUNT(*) AS count FROM moderation_cases WHERE guild_id = $1',
      guildId,
    );
    const blacklistRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      'SELECT COUNT(*) AS count FROM moderation_blacklist_entries WHERE guild_id = $1',
      guildId,
    );
    const plugin = await this.getPluginConfig(guildId);
    const config = plugin.config;
    return {
      guildId,
      pluginEnabled: plugin.enabled,
      detections: stats,
      caseCount: Number(caseRows[0]?.count ?? 0),
      blacklistCount: Number(blacklistRows[0]?.count ?? 0),
      configSummary: {
        automaticMode: config.automaticMode,
        autoInviteFilterEnabled: config.autoInviteFilterEnabled,
        autoMentionLimit: config.autoMentionLimit,
        keywordCounts: {
          autoExactWords: config.autoExactWords.length,
          autoContainsWords: config.autoContainsWords.length,
          autoRegexPatterns: config.autoRegexPatterns.length,
        },
      },
    };
  }

  async listDetections(guildId: string, query: DetectionListQuery) {
    await this.assertGuildExists(guildId);
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    const values: unknown[] = [guildId];
    const filters = ['guild_id = $1'];
    const addFilter = (sql: string, value: unknown) => {
      values.push(value);
      filters.push(sql.replace('?', `$${values.length}`));
    };
    if (query.kind)
      addFilter('detection_kind = ?', requireEnum(query.kind, DETECTION_KINDS, '検知種別'));
    if (query.reviewStatus) {
      addFilter(
        'review_status = ?',
        requireEnum(query.reviewStatus, REVIEW_STATUSES, 'レビュー状態'),
      );
    }
    if (query.userId) addFilter('user_id = ?', requireDiscordId(query.userId, 'userId'));
    if (query.channelId)
      addFilter('channel_id = ?', requireDiscordId(query.channelId, 'channelId'));
    const from = parseDate(query.from, 'from');
    if (from) addFilter('occurred_at >= ?', from);
    const to = parseDate(query.to, 'to');
    if (to) addFilter('occurred_at < ?', to);

    const where = filters.join(' AND ');
    const countRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      `SELECT COUNT(*) AS count FROM moderation_detection_events WHERE ${where}`,
      ...values,
    );
    const total = Number(countRows[0]?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const queryValues = [...values, pageSize, (resolvedPage - 1) * pageSize];
    const rows = await this.prisma.$queryRawUnsafe<DetectionRow[]>(
      `SELECT * FROM moderation_detection_events WHERE ${where}
       ORDER BY occurred_at DESC, id DESC
       LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
      ...queryValues,
    );
    return {
      items: rows.map(toDetectionDto),
      total,
      page: resolvedPage,
      pageSize,
      totalPages,
    };
  }

  async listCases(guildId: string, query: CaseListQuery) {
    await this.assertGuildExists(guildId);
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    const values: unknown[] = [guildId];
    const filters = ['guild_id = $1'];
    const addFilter = (sql: string, value: unknown) => {
      values.push(value);
      filters.push(sql.replace('?', `$${values.length}`));
    };
    if (query.action)
      addFilter('action = ?', requireEnum(query.action, CASE_ACTIONS, 'ケース種別'));
    if (query.status)
      addFilter('status = ?', requireEnum(query.status, CASE_STATUSES, 'ケース状態'));
    if (query.targetUserId) {
      addFilter('target_user_id = ?', requireDiscordId(query.targetUserId, 'targetUserId'));
    }
    const from = parseDate(query.from, 'from');
    if (from) addFilter('created_at >= ?', from);
    const to = parseDate(query.to, 'to');
    if (to) addFilter('created_at < ?', to);

    const where = filters.join(' AND ');
    const countRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      `SELECT COUNT(*) AS count FROM moderation_cases WHERE ${where}`,
      ...values,
    );
    const total = Number(countRows[0]?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const queryValues = [...values, pageSize, (resolvedPage - 1) * pageSize];
    const rows = await this.prisma.$queryRawUnsafe<CaseRow[]>(
      `SELECT * FROM moderation_cases WHERE ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
      ...queryValues,
    );
    return {
      items: rows.map(toCaseDto),
      total,
      page: resolvedPage,
      pageSize,
      totalPages,
    };
  }

  async getConfig(guildId: string) {
    await this.assertGuildExists(guildId);
    const plugin = await this.getPluginConfig(guildId);
    return {
      guildId,
      enabled: plugin.enabled,
      config: plugin.config,
      violationScore: normalizeModerationViolationScoreConfig(plugin.rawConfig),
    };
  }

  async updateKeywords(guildId: string, input: UpdateKeywordsInput) {
    await this.assertGuildExists(guildId);
    if (typeof input.actorId !== 'string' || input.actorId.trim().length === 0) {
      throw validationError('actorId が必要です');
    }
    const actorId = input.actorId.trim();
    const updates: Partial<
      Pick<ModerationConfig, 'autoExactWords' | 'autoContainsWords' | 'autoRegexPatterns'>
    > = {};
    if (input.autoExactWords !== undefined) {
      updates.autoExactWords = validateWordPatterns(input.autoExactWords, 'autoExactWords');
    }
    if (input.autoContainsWords !== undefined) {
      updates.autoContainsWords = validateWordPatterns(
        input.autoContainsWords,
        'autoContainsWords',
      );
    }
    if (input.autoRegexPatterns !== undefined) {
      updates.autoRegexPatterns = validateRegexPatterns(input.autoRegexPatterns);
    }
    if (Object.keys(updates).length === 0) {
      throw validationError('更新するキーワードフィールドがありません');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<Array<{ enabled: boolean; config: unknown }>>(
        'SELECT enabled, config FROM guild_plugins WHERE guild_id = $1 AND plugin_id = $2 FOR UPDATE',
        guildId,
        MODERATION_PLUGIN_ID,
      );
      const current = rows[0];
      const enabled = current?.enabled ?? false;
      const rawConfig = isRecord(current?.config) ? current.config : {};
      const before = normalizeModerationConfig(rawConfig);
      // 既存 config の他キーは保持し、対象キーだけ差し替える
      const mergedRaw: Record<string, unknown> = { ...rawConfig, ...updates };
      const after = normalizeModerationConfig(mergedRaw);

      await tx.$executeRawUnsafe(
        `INSERT INTO guild_plugins (guild_id, plugin_id, enabled, config, config_version, installed_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, 1, NOW(), NOW())
         ON CONFLICT (guild_id, plugin_id) DO UPDATE
           SET config = EXCLUDED.config,
               config_version = guild_plugins.config_version + 1,
               updated_at = NOW()`,
        guildId,
        MODERATION_PLUGIN_ID,
        enabled,
        JSON.stringify(mergedRaw),
      );

      await tx.auditLog.create({
        data: {
          guildId,
          actorId,
          event: 'moderation.config.keywords_update',
          targetType: 'guild_plugin_config',
          targetId: guildId,
          changes: {
            before: {
              autoExactWords: before.autoExactWords,
              autoContainsWords: before.autoContainsWords,
              autoRegexPatterns: before.autoRegexPatterns,
            },
            after: {
              autoExactWords: after.autoExactWords,
              autoContainsWords: after.autoContainsWords,
              autoRegexPatterns: after.autoRegexPatterns,
            },
          },
          metadata: { source: 'dashboard', pluginId: MODERATION_PLUGIN_ID },
          severity: 'info',
        },
      });

      return { guildId, enabled, config: after };
    });
    return result;
  }

  async listSpamImageHashes(guildId: string, query: SpamImageHashListQuery) {
    await this.assertGuildExists(guildId);
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    const values: unknown[] = [guildId];
    const filters = ['guild_id = $1'];
    if (query.active !== undefined) {
      if (query.active !== 'true' && query.active !== 'false') {
        throw validationError('active が不正です');
      }
      values.push(query.active === 'true');
      filters.push(`active = $${values.length}`);
    }
    const where = filters.join(' AND ');
    const countRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      `SELECT COUNT(*) AS count FROM moderation_spam_image_hashes WHERE ${where}`,
      ...values,
    );
    const total = Number(countRows[0]?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const queryValues = [...values, pageSize, (resolvedPage - 1) * pageSize];
    const rows = await this.prisma.$queryRawUnsafe<SpamImageHashRow[]>(
      `SELECT * FROM moderation_spam_image_hashes WHERE ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${queryValues.length - 1} OFFSET $${queryValues.length}`,
      ...queryValues,
    );
    return {
      items: rows.map(toSpamImageHashDto),
      total,
      page: resolvedPage,
      pageSize,
      totalPages,
    };
  }

  async listViolators(guildId: string, query: ViolatorListQuery) {
    await this.assertGuildExists(guildId);
    const page = parsePositiveInt(query.page, 1, 'page');
    const pageSize = Math.min(
      parsePositiveInt(query.pageSize, DEFAULT_PAGE_SIZE, 'pageSize'),
      MAX_PAGE_SIZE,
    );
    // プラグイン側 listModerationViolationOffenders と同じ集計 (有効期間内の
    // 台帳を合算し、現在値 > 0 のユーザーを現在値降順に並べる)
    const countRows = await this.prisma.$queryRawUnsafe<Array<{ count: bigint | number }>>(
      `SELECT COUNT(*) AS count FROM (
         SELECT user_id FROM moderation_violation_score_events
         WHERE guild_id = $1 AND expires_at > NOW()
         GROUP BY user_id HAVING SUM(points) > 0
       ) AS offenders`,
      guildId,
    );
    const total = Number(countRows[0]?.count ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const resolvedPage = Math.min(page, totalPages);
    const rows = await this.prisma.$queryRawUnsafe<ViolatorRow[]>(
      `SELECT user_id, SUM(points)::int AS current_score,
              COUNT(*)::int AS active_event_count, MAX(occurred_at) AS last_violation_at
       FROM moderation_violation_score_events
       WHERE guild_id = $1 AND expires_at > NOW()
       GROUP BY user_id
       HAVING SUM(points) > 0
       ORDER BY current_score DESC, user_id ASC
       LIMIT $2 OFFSET $3`,
      guildId,
      pageSize,
      (resolvedPage - 1) * pageSize,
    );
    return {
      items: rows.map(toViolatorDto),
      total,
      page: resolvedPage,
      pageSize,
      totalPages,
    };
  }

  async updateScoreConfig(guildId: string, input: UpdateScoreConfigInput) {
    await this.assertGuildExists(guildId);
    if (typeof input.actorId !== 'string' || input.actorId.trim().length === 0) {
      throw validationError('actorId が必要です');
    }
    const actorId = input.actorId.trim();
    const updates: Partial<ModerationViolationScoreConfig> = {};
    if (input.violationScoreEnabled !== undefined) {
      if (typeof input.violationScoreEnabled !== 'boolean') {
        throw validationError('violationScoreEnabled は真偽値で指定してください');
      }
      updates.violationScoreEnabled = input.violationScoreEnabled;
    }
    if (input.violationScoreDecayDays !== undefined) {
      updates.violationScoreDecayDays = requireScoreInteger(
        input.violationScoreDecayDays,
        1,
        MAX_VIOLATION_SCORE_DECAY_DAYS,
        'violationScoreDecayDays',
      );
    }
    if (input.violationScorePoints !== undefined) {
      updates.violationScorePoints = validateScorePoints(input.violationScorePoints);
    }
    if (input.violationScoreThresholds !== undefined) {
      updates.violationScoreThresholds = validateScoreThresholds(input.violationScoreThresholds);
    }
    if (Object.keys(updates).length === 0) {
      throw validationError('更新する違反点数フィールドがありません');
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<Array<{ enabled: boolean; config: unknown }>>(
        'SELECT enabled, config FROM guild_plugins WHERE guild_id = $1 AND plugin_id = $2 FOR UPDATE',
        guildId,
        MODERATION_PLUGIN_ID,
      );
      const current = rows[0];
      const enabled = current?.enabled ?? false;
      const rawConfig = isRecord(current?.config) ? current.config : {};
      const before = normalizeModerationViolationScoreConfig(rawConfig);
      // 既存 config の他キーは保持し、対象キーだけ差し替える
      const mergedRaw: Record<string, unknown> = { ...rawConfig, ...updates };
      const after = normalizeModerationViolationScoreConfig(mergedRaw);

      await tx.$executeRawUnsafe(
        `INSERT INTO guild_plugins (guild_id, plugin_id, enabled, config, config_version, installed_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, 1, NOW(), NOW())
         ON CONFLICT (guild_id, plugin_id) DO UPDATE
           SET config = EXCLUDED.config,
               config_version = guild_plugins.config_version + 1,
               updated_at = NOW()`,
        guildId,
        MODERATION_PLUGIN_ID,
        enabled,
        JSON.stringify(mergedRaw),
      );

      await tx.auditLog.create({
        data: {
          guildId,
          actorId,
          event: 'moderation.config.violation_score_update',
          targetType: 'guild_plugin_config',
          targetId: guildId,
          changes: { before, after },
          metadata: { source: 'dashboard', pluginId: MODERATION_PLUGIN_ID },
          severity: 'info',
        },
      });

      return { guildId, enabled, violationScore: after };
    });
    return result;
  }

  private async getDetectionStats(guildId: string) {
    const summaryRows = await this.prisma.$queryRawUnsafe<
      Array<{
        total: bigint | number;
        unreviewed: bigint | number;
        confirmed: bigint | number;
        false_positive: bigint | number;
        ignored: bigint | number;
      }>
    >(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE review_status = 'unreviewed') AS unreviewed,
         COUNT(*) FILTER (WHERE review_status = 'confirmed') AS confirmed,
         COUNT(*) FILTER (WHERE review_status = 'false_positive') AS false_positive,
         COUNT(*) FILTER (WHERE review_status = 'ignored') AS ignored
       FROM moderation_detection_events WHERE guild_id = $1`,
      guildId,
    );
    const kindRows = await this.prisma.$queryRawUnsafe<
      Array<{ detection_kind: string; count: bigint | number }>
    >(
      `SELECT detection_kind, COUNT(*) AS count FROM moderation_detection_events
       WHERE guild_id = $1 GROUP BY detection_kind`,
      guildId,
    );
    const summary = summaryRows[0];
    const confirmed = Number(summary?.confirmed ?? 0);
    const falsePositive = Number(summary?.false_positive ?? 0);
    const ignored = Number(summary?.ignored ?? 0);
    const reviewed = confirmed + falsePositive + ignored;
    const kindCounts: Record<string, number> = Object.fromEntries(
      DETECTION_KINDS.map((kind) => [kind, 0]),
    );
    for (const row of kindRows) {
      if ((DETECTION_KINDS as readonly string[]).includes(row.detection_kind)) {
        kindCounts[row.detection_kind] = Number(row.count);
      }
    }
    return {
      total: Number(summary?.total ?? 0),
      unreviewed: Number(summary?.unreviewed ?? 0),
      confirmed,
      falsePositive,
      ignored,
      reviewed,
      falsePositiveRate: reviewed === 0 ? 0 : falsePositive / reviewed,
      kindCounts,
    };
  }

  private async getPluginConfig(
    guildId: string,
  ): Promise<{ enabled: boolean; config: ModerationConfig; rawConfig: Record<string, unknown> }> {
    const rows = await this.prisma.$queryRawUnsafe<Array<{ enabled: boolean; config: unknown }>>(
      'SELECT enabled, config FROM guild_plugins WHERE guild_id = $1 AND plugin_id = $2',
      guildId,
      MODERATION_PLUGIN_ID,
    );
    const row = rows[0];
    return {
      enabled: row?.enabled ?? false,
      config: normalizeModerationConfig(row?.config),
      rawConfig: isRecord(row?.config) ? row.config : {},
    };
  }
}

export function assertGuildIdFormat(guildId: string): void {
  if (!/^\d+$/.test(guildId)) {
    throw validationError('guildId は数字文字列で指定してください');
  }
}

function toDetectionDto(row: DetectionRow) {
  return {
    id: row.id,
    guildId: row.guild_id,
    messageId: row.message_id,
    channelId: row.channel_id,
    userId: row.user_id,
    detectionKind: row.detection_kind,
    mode: row.mode,
    messageLength: row.message_length,
    observedCount: row.observed_count,
    threshold: row.threshold,
    ruleIndex: row.rule_index,
    reviewStatus: row.review_status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    reviewNote: row.review_note,
    occurredAt: row.occurred_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toCaseDto(row: CaseRow) {
  return {
    id: row.id,
    guildId: row.guild_id,
    caseNumber: row.case_number,
    action: row.action,
    targetUserId: row.target_user_id,
    moderatorUserId: row.moderator_user_id,
    reason: row.reason,
    status: row.status,
    durationSeconds: row.duration_seconds,
    expiresAt: row.expires_at?.toISOString() ?? null,
    discordActionId: row.discord_action_id,
    source: row.source,
    originDetectionId: row.origin_detection_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function parsePositiveInt(value: string | undefined, fallback: number, label: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw validationError(`${label} が不正です`);
  }
  return parsed;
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

function requireDiscordId(value: string, label: string): string {
  if (!/^\d+$/.test(value)) throw validationError(`${label} が不正です`);
  return value;
}

function validateWordPatterns(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw validationError(`${label} は配列で指定してください`);
  if (value.length > MAX_AUTOMATIC_WORD_PATTERNS) {
    throw validationError(`${label} は${MAX_AUTOMATIC_WORD_PATTERNS}件以内で指定してください`);
  }
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string')
      throw validationError(`${label} の要素は文字列で指定してください`);
    const text = normalizeAutomaticText(item);
    if (text.length > MAX_AUTOMATIC_PATTERN_LENGTH) {
      throw validationError(
        `${label} の各要素は${MAX_AUTOMATIC_PATTERN_LENGTH}文字以内で指定してください`,
      );
    }
    if (text.length > 0) normalized.push(text);
  }
  return [...new Set(normalized)];
}

function validateRegexPatterns(value: unknown): string[] {
  if (!Array.isArray(value)) throw validationError('autoRegexPatterns は配列で指定してください');
  if (value.length > MAX_AUTOMATIC_REGEX_PATTERNS) {
    throw validationError(
      `autoRegexPatterns は${MAX_AUTOMATIC_REGEX_PATTERNS}件以内で指定してください`,
    );
  }
  const normalized: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      throw validationError('autoRegexPatterns の要素は文字列で指定してください');
    }
    const pattern = item.trim();
    if (!isSafeAutomaticRegexPattern(pattern)) {
      throw validationError('autoRegexPatterns に不正な正規表現が含まれています');
    }
    normalized.push(pattern);
  }
  return [...new Set(normalized)];
}

function toSpamImageHashDto(row: SpamImageHashRow) {
  return {
    id: row.id,
    guildId: row.guild_id,
    hashAlgorithm: row.hash_algorithm,
    hashValue: row.hash_value,
    source: row.source,
    createdBy: row.created_by,
    note: row.note,
    active: row.active,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toViolatorDto(row: ViolatorRow) {
  return {
    userId: row.user_id,
    currentScore: Number(row.current_score),
    activeEventCount: Number(row.active_event_count),
    lastViolationAt: row.last_violation_at.toISOString(),
  };
}

function requireScoreInteger(
  value: unknown,
  minimum: number,
  maximum: number,
  label: string,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw validationError(`${label} は${minimum}以上${maximum}以下の整数で指定してください`);
  }
  return value;
}

function validateScorePoints(value: unknown): ViolationScorePointsEntry[] {
  if (!Array.isArray(value)) throw validationError('violationScorePoints は配列で指定してください');
  const seen = new Set<string>();
  const entries: ViolationScorePointsEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      throw validationError('violationScorePoints の要素はオブジェクトで指定してください');
    }
    if (
      typeof item.kind !== 'string' ||
      !(VIOLATION_SCORE_DETECTION_KINDS as readonly string[]).includes(item.kind)
    ) {
      throw validationError('violationScorePoints の検知種別が不正です');
    }
    if (seen.has(item.kind)) {
      throw validationError('violationScorePoints の検知種別が重複しています');
    }
    seen.add(item.kind);
    entries.push({
      kind: item.kind as ViolationScoreDetectionKind,
      points: requireScoreInteger(
        item.points,
        0,
        MAX_VIOLATION_SCORE_POINTS_PER_DETECTION,
        'violationScorePoints.points',
      ),
    });
  }
  return entries;
}

function validateScoreThresholds(value: unknown): ViolationScoreThreshold[] {
  if (!Array.isArray(value)) {
    throw validationError('violationScoreThresholds は配列で指定してください');
  }
  if (value.length > MAX_VIOLATION_SCORE_THRESHOLDS) {
    throw validationError(
      `violationScoreThresholds は${MAX_VIOLATION_SCORE_THRESHOLDS}件以内で指定してください`,
    );
  }
  const seen = new Set<number>();
  const thresholds: ViolationScoreThreshold[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      throw validationError('violationScoreThresholds の要素はオブジェクトで指定してください');
    }
    if (
      typeof item.action !== 'string' ||
      !(VIOLATION_SCORE_THRESHOLD_ACTIONS as readonly string[]).includes(item.action)
    ) {
      throw validationError('violationScoreThresholds の処置種別が不正です');
    }
    const points = requireScoreInteger(
      item.points,
      1,
      MAX_VIOLATION_SCORE_THRESHOLD_POINTS,
      'violationScoreThresholds.points',
    );
    if (seen.has(points)) {
      throw validationError('violationScoreThresholds のポイントが重複しています');
    }
    seen.add(points);
    thresholds.push({
      points,
      action: item.action as ViolationScoreThresholdAction,
      timeoutMinutes:
        item.timeoutMinutes === undefined
          ? 10
          : requireScoreInteger(
              item.timeoutMinutes,
              1,
              MAX_VIOLATION_SCORE_TIMEOUT_MINUTES,
              'violationScoreThresholds.timeoutMinutes',
            ),
    });
  }
  return thresholds.sort((a, b) => a.points - b.points);
}
