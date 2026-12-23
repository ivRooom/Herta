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

/**
 * Admin が設定するキーワード正規表現 (word_regex) の検証。
 *
 * この正規表現は「管理者が意図して設定する機能仕様」であり、利用者入力を
 * そのまま汎用マッチングに使うものではない。その前提のうえで、保存前に
 * 次の全てを満たすものだけを通す (プラグイン側 isSafeAutomaticRegexPattern
 * の規則を包含し、構造検査ぶんだけ厳しくしてある):
 * - 長さ上限 (MAX_AUTOMATIC_PATTERN_LENGTH) とコンパイル可否
 * - 後方参照・先読み/後読みの禁止
 * - 壊滅的バックトラッキングを招く構造の禁止 (hasUnsafeRegexStructure):
 *   量化されたグループ内包量化、量化された重なり合う選択肢、
 *   同一アトムの量化の隣接繰り返し
 * 検証を通ったパターンだけが guild_plugins.config に保存され、実行時も
 * normalizeAutomaticRegexPatterns 経由で同じ検証を再適用する。
 */
export function isSafeAutomaticRegexPattern(pattern: string): boolean {
  if (!pattern || pattern.length > MAX_AUTOMATIC_PATTERN_LENGTH) return false;
  if (/\\[1-9]/u.test(pattern)) return false;
  if (/\(\?[=!<]/u.test(pattern)) return false;
  if (hasUnsafeRegexStructure(pattern)) return false;

  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

interface RegexAlternativeState {
  /** この選択肢の中 (入れ子のグループ内を含む) に量化子があるか */
  hasQuantifier: boolean;
  /** 先頭アトムが単一リテラル文字ならその文字、それ以外は null */
  firstLiteral: string | null;
  /** 先頭アトムを既に読んだか */
  hasFirstAtom: boolean;
  /** 直前のアトムのキー (量化の隣接繰り返し検出用)。量化されていなければ null */
  previousQuantifiedAtomKey: string | null;
}

interface RegexGroupFrame {
  alternatives: RegexAlternativeState[];
  /** グループ開始位置 (同一アトム判定のキー導出用)。ルートフレームは -1 */
  startIndex: number;
}

function newAlternativeState(): RegexAlternativeState {
  return {
    hasQuantifier: false,
    firstLiteral: null,
    hasFirstAtom: false,
    previousQuantifiedAtomKey: null,
  };
}

/**
 * 正規表現の構造を線形に走査し、壊滅的バックトラッキングの代表パターンを
 * 検出する。文字列リテラルとしての検証用正規表現は使わず、エスケープと
 * 文字クラスを正しく読み飛ばす手書きスキャナで判定する (判定不能な場合は
 * 安全側 = unsafe に倒す)。
 */
function hasUnsafeRegexStructure(pattern: string): boolean {
  const root: RegexGroupFrame = { alternatives: [newAlternativeState()], startIndex: -1 };
  const stack: RegexGroupFrame[] = [root];
  const current = (): RegexAlternativeState => {
    const frame = stack[stack.length - 1]!;
    return frame.alternatives[frame.alternatives.length - 1]!;
  };

  let index = 0;
  while (index < pattern.length) {
    const char = pattern[index]!;

    if (char === '\\') {
      // エスケープ列は1アトムとして読み飛ばす (\1 等の後方参照は呼び出し側で禁止済み)
      const key = pattern.slice(index, index + 2);
      if (key.length < 2) return true;
      index += 2;
      const quantifier = readQuantifier(pattern, index);
      index = quantifier.next;
      const escapedLiteral = /^[^a-zA-Z0-9]$/u.test(key[1]!) ? key[1]! : null;
      if (registerAtom(current(), key, escapedLiteral, quantifier.present)) return true;
      continue;
    }

    if (char === '[') {
      const classEnd = readCharacterClassEnd(pattern, index);
      if (classEnd === -1) return true;
      const key = pattern.slice(index, classEnd);
      index = classEnd;
      const quantifier = readQuantifier(pattern, index);
      index = quantifier.next;
      if (registerAtom(current(), key, null, quantifier.present)) return true;
      continue;
    }

    if (char === '(') {
      // (?<name>...) の名前部分を読み飛ばす ((?= 等は呼び出し側で禁止済み)
      let groupStart = index + 1;
      if (pattern.startsWith('(?:', index)) {
        groupStart = index + 3;
      } else if (pattern.startsWith('(?<', index)) {
        const nameEnd = pattern.indexOf('>', index + 3);
        if (nameEnd === -1) return true;
        groupStart = nameEnd + 1;
      }
      stack.push({ alternatives: [newAlternativeState()], startIndex: index });
      index = groupStart;
      continue;
    }

    if (char === ')') {
      if (stack.length <= 1) return true;
      const frame = stack.pop()!;
      index += 1;
      const quantifier = readQuantifier(pattern, index);
      index = quantifier.next;
      if (quantifier.present && isUnsafeQuantifiedGroup(frame)) return true;
      const groupHasQuantifier = frame.alternatives.some((alt) => alt.hasQuantifier);
      const parent = current();
      if (groupHasQuantifier) parent.hasQuantifier = true;
      const groupKey = pattern.slice(frame.startIndex, index);
      if (registerAtom(parent, groupKey, null, quantifier.present)) return true;
      continue;
    }

    if (char === '|') {
      const frame = stack[stack.length - 1]!;
      frame.alternatives.push(newAlternativeState());
      index += 1;
      continue;
    }

    if (char === '^' || char === '$') {
      index += 1;
      continue;
    }

    // それ以外の1文字がアトム (ドット含む)
    index += 1;
    const quantifier = readQuantifier(pattern, index);
    index = quantifier.next;
    if (registerAtom(current(), char, char === '.' ? null : char, quantifier.present)) {
      return true;
    }
  }

  return stack.length !== 1;
}

/**
 * アトムを現在の選択肢へ登録し、同一アトムの量化が隣接して繰り返される
 * (例: `.*.*`、`\d+\d+`、`a*a*`) 場合は unsafe として true を返す。
 */
function registerAtom(
  state: RegexAlternativeState,
  atomKey: string,
  firstLiteral: string | null,
  quantified: boolean,
): boolean {
  if (!state.hasFirstAtom) {
    state.hasFirstAtom = true;
    state.firstLiteral = firstLiteral;
  }
  if (!quantified) {
    state.previousQuantifiedAtomKey = null;
    return false;
  }
  state.hasQuantifier = true;
  if (state.previousQuantifiedAtomKey === atomKey) return true;
  state.previousQuantifiedAtomKey = atomKey;
  return false;
}

/**
 * 量化されたグループが壊滅的バックトラッキングを招くかを判定する。
 * - 選択肢のいずれかが空 (例: `(a|)+`)
 * - グループ内に量化子を含む (入れ子量化。例: `(a+)+`、`(\d+)*`)
 * - 複数選択肢があり、先頭リテラルで重なりを排除できない
 *   (例: `(a|aa)+`。`(foo|bar)+` のような先頭文字が相異なるものは可)
 */
function isUnsafeQuantifiedGroup(frame: RegexGroupFrame): boolean {
  if (frame.alternatives.some((alt) => !alt.hasFirstAtom)) return true;
  if (frame.alternatives.some((alt) => alt.hasQuantifier)) return true;
  if (frame.alternatives.length > 1) {
    const firstLiterals = frame.alternatives.map((alt) => alt.firstLiteral);
    if (firstLiterals.some((literal) => literal === null)) return true;
    if (new Set(firstLiterals).size !== firstLiterals.length) return true;
  }
  return false;
}

/** index 位置の量化子 (`+` / `*` / `?` / `{m}` / `{m,}` / `{m,n}`、遅延標識つき) を読む */
function readQuantifier(pattern: string, index: number): { present: boolean; next: number } {
  const char = pattern[index];
  if (char === '+' || char === '*' || char === '?') {
    return { present: true, next: pattern[index + 1] === '?' ? index + 2 : index + 1 };
  }
  if (char === '{') {
    const match = /^\{\d+(?:,\d*)?\}/u.exec(pattern.slice(index));
    if (match) {
      const end = index + match[0].length;
      return { present: true, next: pattern[end] === '?' ? end + 1 : end };
    }
  }
  return { present: false, next: index };
}

/** 文字クラス `[...]` の終端 (閉じ括弧の次) を返す。見つからなければ -1 */
function readCharacterClassEnd(pattern: string, start: number): number {
  let index = start + 1;
  if (pattern[index] === '^') index += 1;
  if (pattern[index] === ']') index += 1;
  while (index < pattern.length) {
    if (pattern[index] === '\\') {
      index += 2;
      continue;
    }
    if (pattern[index] === ']') return index + 1;
    index += 1;
  }
  return -1;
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
