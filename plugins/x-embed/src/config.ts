export interface XEmbedConfig {
  enabled: boolean;
  suppressOriginal: boolean;
  allowedChannelIds: string[];
  blockedChannelIds: string[];
  maxEmbedsPerMessage: number;
  /** 動画/GIF がある場合に fixupx リンクを併記してインライン再生できるようにする */
  linkVideoWithFixupx: boolean;
  /** 引用ツイートの「引用元ポストを見る」ボタンを表示する (引用元表示機能の ON/OFF) */
  showQuotedTweet: boolean;
  /** 「後で通知」ボタンと DM リマインダーを有効にする (S7) */
  enableReminders: boolean;
  /** プロバイダ (S3: oEmbed / S4・S5a・S5b: 公開 API 等) のサービス別 ON/OFF */
  providers: XEmbedProvidersConfig;
  /**
   * 元投稿のネイティブ埋め込み (Discord 公式の動画プレイヤー) を保持するプロバイダ。
   * Bot の自前 Embed には動画プレイヤーを付けられないため、再生可能なサービスは
   * 元投稿の埋め込みを抑制せず残し、自前 Embed と併せて出す (「両方出す」方式)
   */
  preserveNativeEmbeds: XEmbedPreserveNativeEmbedsConfig;
}

/**
 * ネイティブ埋め込みを保持するプロバイダの ON/OFF。欠けたキーは既定値で補う。
 * - youtube: ネイティブ埋め込みにプレイヤーが付くため既定 ON (保持する)。
 *   ただし YouTube 展開自体が既定 OFF (providers.youtube) のため、この設定は
 *   YouTube 展開を明示的に ON にした場合にのみ効く (再有効化用にキーは残す)
 * - tiktok: ネイティブ埋め込みで再生できるかが実測で割れているため既定 OFF
 *   (従来どおり抑制し、自前 Embed のみ出す)。キーだけ用意し、実機確認後に切り替える
 */
export interface XEmbedPreserveNativeEmbedsConfig {
  youtube: boolean;
  tiktok: boolean;
}

/**
 * 対応プロバイダのサービス別 ON/OFF。欠けたキーは既定値で補う。
 * youtube のみ既定 OFF: Discord のネイティブ埋め込みでタイトル・サムネイル・
 * 動画再生が揃うため、Herta は返信しない (2026-12-25 Kanata 決定)。
 * Guild 設定で明示的に ON にすれば従来どおり oEmbed 展開する。
 * 他のプロバイダは既定 ON。
 */
export interface XEmbedProvidersConfig {
  youtube: boolean;
  spotify: boolean;
  tiktok: boolean;
  github: boolean;
  steam: boolean;
  nicovideo: boolean;
  booth: boolean;
  pixiv: boolean;
}

export const DEFAULT_X_EMBED_CONFIG: XEmbedConfig = {
  enabled: true,
  suppressOriginal: true,
  allowedChannelIds: [],
  blockedChannelIds: [],
  maxEmbedsPerMessage: 2,
  linkVideoWithFixupx: true,
  showQuotedTweet: true,
  enableReminders: true,
  providers: {
    youtube: false,
    spotify: true,
    tiktok: true,
    github: true,
    steam: true,
    nicovideo: true,
    booth: true,
    pixiv: true,
  },
  preserveNativeEmbeds: {
    youtube: true,
    tiktok: false,
  },
};

export const MIN_EMBEDS_PER_MESSAGE = 1;
export const MAX_EMBEDS_PER_MESSAGE = 3;

export function normalizeXEmbedConfig(value: unknown): XEmbedConfig {
  const source = isRecord(value) ? value : {};
  return {
    enabled: toBoolean(source.enabled, DEFAULT_X_EMBED_CONFIG.enabled),
    suppressOriginal: toBoolean(source.suppressOriginal, DEFAULT_X_EMBED_CONFIG.suppressOriginal),
    allowedChannelIds: normalizeChannelIds(source.allowedChannelIds),
    blockedChannelIds: normalizeChannelIds(source.blockedChannelIds),
    maxEmbedsPerMessage: clamp(
      toSafeInteger(source.maxEmbedsPerMessage, DEFAULT_X_EMBED_CONFIG.maxEmbedsPerMessage),
      MIN_EMBEDS_PER_MESSAGE,
      MAX_EMBEDS_PER_MESSAGE,
    ),
    linkVideoWithFixupx: toBoolean(
      source.linkVideoWithFixupx,
      DEFAULT_X_EMBED_CONFIG.linkVideoWithFixupx,
    ),
    showQuotedTweet: toBoolean(source.showQuotedTweet, DEFAULT_X_EMBED_CONFIG.showQuotedTweet),
    enableReminders: toBoolean(source.enableReminders, DEFAULT_X_EMBED_CONFIG.enableReminders),
    providers: normalizeProviders(source.providers),
    preserveNativeEmbeds: normalizePreserveNativeEmbeds(source.preserveNativeEmbeds),
  };
}

function normalizePreserveNativeEmbeds(value: unknown): XEmbedPreserveNativeEmbedsConfig {
  const source = isRecord(value) ? value : {};
  const defaults = DEFAULT_X_EMBED_CONFIG.preserveNativeEmbeds;
  return {
    youtube: toBoolean(source.youtube, defaults.youtube),
    tiktok: toBoolean(source.tiktok, defaults.tiktok),
  };
}

/**
 * そのプロバイダの展開時に元投稿のネイティブ埋め込みを保持するか。
 * 保持するプロバイダの展開だけでは元投稿の埋め込みを抑制しない
 * (抑制はメッセージ単位でしかできないため、保持対象と抑制対象が混在する
 * メッセージでは抑制対象の展開が成功した時点でまとめて抑制される)。
 */
export function isNativeEmbedPreserved(
  config: XEmbedConfig,
  provider: 'youtube' | 'spotify' | 'tiktok',
): boolean {
  if (provider === 'youtube') return config.preserveNativeEmbeds.youtube;
  if (provider === 'tiktok') return config.preserveNativeEmbeds.tiktok;
  return false;
}

function normalizeProviders(value: unknown): XEmbedProvidersConfig {
  const source = isRecord(value) ? value : {};
  const defaults = DEFAULT_X_EMBED_CONFIG.providers;
  return {
    youtube: toBoolean(source.youtube, defaults.youtube),
    spotify: toBoolean(source.spotify, defaults.spotify),
    tiktok: toBoolean(source.tiktok, defaults.tiktok),
    github: toBoolean(source.github, defaults.github),
    steam: toBoolean(source.steam, defaults.steam),
    nicovideo: toBoolean(source.nicovideo, defaults.nicovideo),
    booth: toBoolean(source.booth, defaults.booth),
    pixiv: toBoolean(source.pixiv, defaults.pixiv),
  };
}

/** 除外チャンネルが最優先。対象チャンネルが指定されている場合はその中でのみ展開する。 */
export function isChannelAllowed(config: XEmbedConfig, channelId: string): boolean {
  if (config.blockedChannelIds.includes(channelId)) return false;
  if (config.allowedChannelIds.length > 0 && !config.allowedChannelIds.includes(channelId)) {
    return false;
  }
  return true;
}

function normalizeChannelIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const normalized = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => /^\d+$/.test(item));
  return [...new Set(normalized)];
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function toSafeInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
