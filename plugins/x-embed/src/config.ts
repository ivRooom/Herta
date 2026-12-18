export interface XEmbedConfig {
  enabled: boolean;
  suppressOriginal: boolean;
  allowedChannelIds: string[];
  blockedChannelIds: string[];
  maxEmbedsPerMessage: number;
}

export const DEFAULT_X_EMBED_CONFIG: XEmbedConfig = {
  enabled: true,
  suppressOriginal: true,
  allowedChannelIds: [],
  blockedChannelIds: [],
  maxEmbedsPerMessage: 2,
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
