/**
 * moderation プラグイン (plugins/moderation/src/config.ts) の
 * normalizeModerationConfig と同じ正規化規則の複製。
 *
 * 本来はプラグインのサービス層を再利用したいが、@herta/plugin-moderation は
 * ESM 専用パッケージで apps/api (NestJS / CommonJS) から実行時に import できず、
 * workspace 依存にも入っていない。そのため apps/api 側では @herta/db 経由の
 * 同等実装とし、正規化規則はプラグイン側と一致させる (契約テストで固定する)。
 * プラグイン側の規則を変えた場合はこちらも追随すること。
 */

export type AutomaticModerationMode = 'disabled' | 'observe';
export type AutomaticModerationScope = 'guild' | 'channel';

export interface ModerationConfig {
  requireReason: boolean;
  dmTarget: boolean;
  logChannelId: string | null;
  defaultResponseEphemeral: boolean;
  maxReasonLength: number;
  caseRetentionDays: number;
  allowedModeratorRoleIds: string[];
  automaticMode: AutomaticModerationMode;
  autoExactWords: string[];
  autoContainsWords: string[];
  autoRegexPatterns: string[];
  autoInviteFilterEnabled: boolean;
  autoInviteAllowlist: string[];
  autoMentionLimit: number;
  autoBurstMessageLimit: number;
  autoBurstWindowSeconds: number;
  autoBurstScope: AutomaticModerationScope;
  autoDuplicateMessageLimit: number;
  autoDuplicateWindowSeconds: number;
  autoDuplicateScope: AutomaticModerationScope;
  autoDuplicateMinimumLength: number;
  autoCaseOnConfirmedEnabled: boolean;
  autoCaseOnConfirmedRules: string[];
  autoMaxMessageLength: number;
  autoExemptChannelIds: string[];
  autoExemptRoleIds: string[];
  autoExemptUserIds: string[];
}

export const DEFAULT_MODERATION_CONFIG: ModerationConfig = {
  requireReason: true,
  dmTarget: true,
  logChannelId: null,
  defaultResponseEphemeral: true,
  maxReasonLength: 500,
  caseRetentionDays: 365,
  allowedModeratorRoleIds: [],
  automaticMode: 'disabled',
  autoExactWords: [],
  autoContainsWords: [],
  autoRegexPatterns: [],
  autoInviteFilterEnabled: false,
  autoInviteAllowlist: [],
  autoMentionLimit: 0,
  autoBurstMessageLimit: 0,
  autoBurstWindowSeconds: 10,
  autoBurstScope: 'guild',
  autoDuplicateMessageLimit: 0,
  autoDuplicateWindowSeconds: 30,
  autoDuplicateScope: 'guild',
  autoDuplicateMinimumLength: 1,
  autoCaseOnConfirmedEnabled: false,
  autoCaseOnConfirmedRules: [],
  autoMaxMessageLength: 2000,
  autoExemptChannelIds: [],
  autoExemptRoleIds: [],
  autoExemptUserIds: [],
};

export const MAX_AUTOMATIC_WORD_PATTERNS = 100;
export const MAX_AUTOMATIC_REGEX_PATTERNS = 20;
export const MAX_AUTOMATIC_PATTERN_LENGTH = 120;
const MAX_MODERATION_REASON_LENGTH = 1000;
const MAX_AUTOMATIC_MESSAGE_LENGTH = 4000;
const MAX_AUTOMATIC_DUPLICATE_MINIMUM_LENGTH = 200;
// plugins/moderation/src/auto-case.ts の AUTOMATIC_CASE_RULE_SELECTOR_PATTERN と同一
const AUTOMATIC_CASE_RULE_SELECTOR_PATTERN =
  '^(?:(?:word_exact|word_contains|word_regex):(?:0|[1-9]\\d*)|invite_link|mention_burst|message_burst|duplicate_message)$';

export function normalizeModerationConfig(value: unknown): ModerationConfig {
  const config = isRecord(value) ? value : {};
  const maxReasonLength = clampInteger(
    config.maxReasonLength,
    DEFAULT_MODERATION_CONFIG.maxReasonLength,
    1,
    MAX_MODERATION_REASON_LENGTH,
  );
  const caseRetentionDays = clampInteger(
    config.caseRetentionDays,
    DEFAULT_MODERATION_CONFIG.caseRetentionDays,
    30,
    3650,
  );

  return {
    requireReason: booleanValue(config.requireReason, DEFAULT_MODERATION_CONFIG.requireReason),
    dmTarget: booleanValue(config.dmTarget, DEFAULT_MODERATION_CONFIG.dmTarget),
    logChannelId: normalizeDiscordId(config.logChannelId),
    defaultResponseEphemeral: booleanValue(
      config.defaultResponseEphemeral,
      DEFAULT_MODERATION_CONFIG.defaultResponseEphemeral,
    ),
    maxReasonLength,
    caseRetentionDays,
    allowedModeratorRoleIds: normalizeDiscordIds(config.allowedModeratorRoleIds),
    automaticMode: normalizeAutomaticModerationMode(config.automaticMode),
    autoExactWords: normalizeAutomaticWordPatterns(config.autoExactWords),
    autoContainsWords: normalizeAutomaticWordPatterns(config.autoContainsWords),
    autoRegexPatterns: normalizeAutomaticRegexPatterns(config.autoRegexPatterns),
    autoInviteFilterEnabled: booleanValue(
      config.autoInviteFilterEnabled,
      DEFAULT_MODERATION_CONFIG.autoInviteFilterEnabled,
    ),
    autoInviteAllowlist: normalizeInviteCodes(config.autoInviteAllowlist),
    autoMentionLimit: clampInteger(
      config.autoMentionLimit,
      DEFAULT_MODERATION_CONFIG.autoMentionLimit,
      0,
      100,
    ),
    autoBurstMessageLimit: clampInteger(
      config.autoBurstMessageLimit,
      DEFAULT_MODERATION_CONFIG.autoBurstMessageLimit,
      0,
      50,
    ),
    autoBurstWindowSeconds: clampInteger(
      config.autoBurstWindowSeconds,
      DEFAULT_MODERATION_CONFIG.autoBurstWindowSeconds,
      1,
      300,
    ),
    autoBurstScope: normalizeAutomaticModerationScope(config.autoBurstScope),
    autoDuplicateMessageLimit: clampInteger(
      config.autoDuplicateMessageLimit,
      DEFAULT_MODERATION_CONFIG.autoDuplicateMessageLimit,
      0,
      20,
    ),
    autoDuplicateWindowSeconds: clampInteger(
      config.autoDuplicateWindowSeconds,
      DEFAULT_MODERATION_CONFIG.autoDuplicateWindowSeconds,
      1,
      600,
    ),
    autoDuplicateScope: normalizeAutomaticModerationScope(config.autoDuplicateScope),
    autoDuplicateMinimumLength: clampInteger(
      config.autoDuplicateMinimumLength,
      DEFAULT_MODERATION_CONFIG.autoDuplicateMinimumLength,
      1,
      MAX_AUTOMATIC_DUPLICATE_MINIMUM_LENGTH,
    ),
    autoCaseOnConfirmedEnabled: booleanValue(
      config.autoCaseOnConfirmedEnabled,
      DEFAULT_MODERATION_CONFIG.autoCaseOnConfirmedEnabled,
    ),
    autoCaseOnConfirmedRules: normalizeAutomaticCaseRules(config.autoCaseOnConfirmedRules),
    autoMaxMessageLength: clampInteger(
      config.autoMaxMessageLength,
      DEFAULT_MODERATION_CONFIG.autoMaxMessageLength,
      100,
      MAX_AUTOMATIC_MESSAGE_LENGTH,
    ),
    autoExemptChannelIds: normalizeDiscordIds(config.autoExemptChannelIds),
    autoExemptRoleIds: normalizeDiscordIds(config.autoExemptRoleIds),
    autoExemptUserIds: normalizeDiscordIds(config.autoExemptUserIds),
  };
}

export function normalizeAutomaticText(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ja-JP');
}

export function isSafeAutomaticRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_AUTOMATIC_PATTERN_LENGTH) return false;
  if (/\\[1-9]/u.test(pattern)) return false;
  if (/\(\?[=!<]/u.test(pattern)) return false;
  if (/\([^)]*(?:\+|\*|\{\d+,?\d*\})[^)]*\)(?:\+|\*|\{\d+,?\d*\})/u.test(pattern)) {
    return false;
  }

  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

function normalizeAutomaticModerationMode(value: unknown): AutomaticModerationMode {
  return value === 'observe' ? 'observe' : 'disabled';
}

function normalizeAutomaticModerationScope(value: unknown): AutomaticModerationScope {
  return value === 'channel' ? 'channel' : 'guild';
}

function normalizeAutomaticWordPatterns(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map(normalizeAutomaticText)
    .filter((item) => item.length > 0 && item.length <= MAX_AUTOMATIC_PATTERN_LENGTH);
  return [...new Set(normalized)].slice(0, MAX_AUTOMATIC_WORD_PATTERNS);
}

function normalizeAutomaticRegexPatterns(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(isSafeAutomaticRegexPattern);
  return [...new Set(normalized)].slice(0, MAX_AUTOMATIC_REGEX_PATTERNS);
}

function normalizeAutomaticCaseRules(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const selectorPattern = new RegExp(AUTOMATIC_CASE_RULE_SELECTOR_PATTERN, 'u');
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => selectorPattern.test(item));
  return [...new Set(normalized)].slice(0, MAX_AUTOMATIC_WORD_PATTERNS);
}

function normalizeInviteCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().toLocaleLowerCase('en-US'))
    .filter((item) => /^[a-z0-9-]{2,64}$/u.test(item));
  return [...new Set(normalized)].slice(0, MAX_AUTOMATIC_WORD_PATTERNS);
}

function normalizeDiscordId(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return typeof value === 'string' && /^\d+$/.test(value.trim()) ? value.trim() : null;
}

function normalizeDiscordIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => /^\d+$/.test(item)),
    ),
  ];
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const normalized = typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
  return Math.min(Math.max(normalized, minimum), maximum);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
