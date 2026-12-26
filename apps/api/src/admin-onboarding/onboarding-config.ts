/**
 * Onboarding プラグイン config のうち Admin API が扱う対象キーの
 * 正規化。検証規則はプラグイン側 normalizeOnboardingConfig
 * (apps/bot/src/plugins/onboarding.ts) と一致させる。apps/api から
 * bot のコードは import できないため、moderation S4 と同じく
 * API 側に同規則を複製する (正本は guild_plugins.config)。
 */

export const WELCOME_CARD_BACKGROUND_PRESETS = ['sky', 'sunset', 'night'] as const;
export type WelcomeCardBackgroundPreset = (typeof WELCOME_CARD_BACKGROUND_PRESETS)[number];

export const MAX_WELCOME_MESSAGE_LENGTH = 1500;
export const MAX_WELCOME_BACKGROUND_URL_LENGTH = 2048;
export const MAX_WELCOME_CARD_TAGLINE_LENGTH = 60;
export const DEFAULT_WELCOME_CARD_TAGLINE = 'ゲーム好きがゆるく集まるコミュニティへようこそ！';
export const DEFAULT_WELCOME_MESSAGE =
  '👋 {user}、{server}へようこそ！現在のメンバー数は{memberCount}人です。';

const DISCORD_ID_PATTERN = /^\d+$/;

/** Admin API が取得・更新する対象キーだけの正規化済み config */
export interface OnboardingWelcomeConfig {
  welcomeEnabled: boolean;
  welcomeChannelId: string | null;
  welcomeMessage: string;
  welcomeCardEnabled: boolean;
  welcomeCardTagline: string;
  welcomeCardBackgroundPreset: WelcomeCardBackgroundPreset;
  welcomeCardBackgroundUrl: string | null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isDiscordId(value: unknown): value is string {
  return typeof value === 'string' && DISCORD_ID_PATTERN.test(value);
}

export function normalizeOnboardingWelcomeConfig(value: unknown): OnboardingWelcomeConfig {
  const source = isRecord(value) ? value : {};
  return {
    welcomeEnabled: source.welcomeEnabled === undefined ? true : source.welcomeEnabled === true,
    welcomeChannelId: isDiscordId(source.welcomeChannelId) ? source.welcomeChannelId : null,
    welcomeMessage: normalizedMessage(source.welcomeMessage),
    welcomeCardEnabled: source.welcomeCardEnabled === true,
    welcomeCardTagline: normalizedTagline(source.welcomeCardTagline),
    welcomeCardBackgroundPreset: normalizedBackgroundPreset(source.welcomeCardBackgroundPreset),
    welcomeCardBackgroundUrl: normalizedBackgroundUrl(source.welcomeCardBackgroundUrl),
  };
}

/**
 * タグラインの正規化 (bot 側 normalizedTagline と同規則)。未設定・
 * 非文字列は既定文案、文字列は trim して上限で切り詰める。空文字は
 * 「カードのタグライン行を出さない」指定として保持する。上限は
 * Unicode code points で数える (絵文字等のサロゲートペアを途中で
 * 切断しないため)。
 */
function normalizedTagline(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_WELCOME_CARD_TAGLINE;
  return Array.from(value.trim()).slice(0, MAX_WELCOME_CARD_TAGLINE_LENGTH).join('');
}

function normalizedMessage(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_WELCOME_MESSAGE;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_WELCOME_MESSAGE_LENGTH) : DEFAULT_WELCOME_MESSAGE;
}

function normalizedBackgroundPreset(value: unknown): WelcomeCardBackgroundPreset {
  return typeof value === 'string' &&
    (WELCOME_CARD_BACKGROUND_PRESETS as readonly string[]).includes(value)
    ? (value as WelcomeCardBackgroundPreset)
    : 'sky';
}

function normalizedBackgroundUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_WELCOME_BACKGROUND_URL_LENGTH) return null;
  try {
    return new URL(trimmed).protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

/** PUT 用: 背景 URL として有効な値か (null は呼び出し側で別扱い) */
export function isValidWelcomeBackgroundUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_WELCOME_BACKGROUND_URL_LENGTH) return false;
  try {
    return new URL(trimmed).protocol === 'https:';
  } catch {
    return false;
  }
}
