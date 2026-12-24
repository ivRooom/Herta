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
}

/** 対応プロバイダのサービス別 ON/OFF。欠けたキーは既定値 (全て ON) で補う */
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
    youtube: true,
    spotify: true,
    tiktok: true,
    github: true,
    steam: true,
    nicovideo: true,
    booth: true,
    pixiv: true,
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
  };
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
