export interface SenryuDetectionConfig {
  enabled: boolean;
  allowedChannelIds: string[];
  blockedChannelIds: string[];
  /** 短歌 (31 音) も検出対象にするか。S2 では設定だけ用意し、実効化は S3 で行う */
  detectTanka: boolean;
  cooldownSeconds: number;
}

export const DEFAULT_SENRYU_DETECTION_CONFIG: SenryuDetectionConfig = {
  // 偶然の一致に割り込む機能のため、Guild が Studio で明示的に有効化するまで
  // 動かさない (既定 OFF)。Guild プラグイン記録の enabled (既定 false) と合わせて
  // 二重に OFF を担保する (設計書 §5・§9 未決1)。
  enabled: false,
  allowedChannelIds: [],
  blockedChannelIds: [],
  detectTanka: true,
  cooldownSeconds: 60,
};

export const MIN_COOLDOWN_SECONDS = 0;
export const MAX_COOLDOWN_SECONDS = 600;

export function normalizeSenryuDetectionConfig(value: unknown): SenryuDetectionConfig {
  const source = isRecord(value) ? value : {};
  return {
    enabled: toBoolean(source.enabled, DEFAULT_SENRYU_DETECTION_CONFIG.enabled),
    allowedChannelIds: normalizeChannelIds(source.allowedChannelIds),
    blockedChannelIds: normalizeChannelIds(source.blockedChannelIds),
    detectTanka: toBoolean(source.detectTanka, DEFAULT_SENRYU_DETECTION_CONFIG.detectTanka),
    cooldownSeconds: clamp(
      toSafeInteger(source.cooldownSeconds, DEFAULT_SENRYU_DETECTION_CONFIG.cooldownSeconds),
      MIN_COOLDOWN_SECONDS,
      MAX_COOLDOWN_SECONDS,
    ),
  };
}

/** 除外チャンネルが最優先。対象チャンネルが指定されている場合はその中でのみ検出する。 */
export function isChannelAllowed(config: SenryuDetectionConfig, channelId: string): boolean {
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
