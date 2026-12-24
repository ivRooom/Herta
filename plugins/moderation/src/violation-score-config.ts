import type { AutomaticModerationFindingKind } from './detection.js';

// S1 (#1235) / S2 (#1236) で追加される検知種別は、main 側の
// AutomaticModerationFindingKind にはまだ含まれないため、配点対象としては
// 先行して許可する（検知自体は各スライスの着地後に発生する）。
export type ViolationScoreDetectionKind =
  AutomaticModerationFindingKind | 'url_malicious' | 'spam_image';

export const VIOLATION_SCORE_DETECTION_KINDS: ViolationScoreDetectionKind[] = [
  'word_exact',
  'word_contains',
  'word_regex',
  'invite_link',
  'mention_burst',
  'message_burst',
  'duplicate_message',
  'url_malicious',
  'spam_image',
];

export const VIOLATION_SCORE_THRESHOLD_ACTIONS = [
  'warn',
  'timeout',
  'kick',
  'ban',
  'blacklist',
] as const;

export type ViolationScoreThresholdAction = (typeof VIOLATION_SCORE_THRESHOLD_ACTIONS)[number];

export interface ViolationScorePointsEntry {
  kind: ViolationScoreDetectionKind;
  points: number;
}

export interface ViolationScoreThreshold {
  points: number;
  action: ViolationScoreThresholdAction;
  timeoutMinutes: number;
}

export interface ModerationViolationScoreConfig {
  violationScoreEnabled: boolean;
  violationScoreDecayDays: number;
  violationScorePoints: ViolationScorePointsEntry[];
  violationScoreThresholds: ViolationScoreThreshold[];
}

// 暫定既定値（Epic #1238 / Issue #1237）。有効化前に Kanata 確認を行う前提で、
// 点数制自体が既定 OFF のため着地しても本番挙動には影響しない。
export const DEFAULT_VIOLATION_SCORE_POINTS: ViolationScorePointsEntry[] = [
  { kind: 'word_exact', points: 1 },
  { kind: 'word_contains', points: 1 },
  { kind: 'word_regex', points: 1 },
  { kind: 'invite_link', points: 1 },
  { kind: 'mention_burst', points: 1 },
  { kind: 'message_burst', points: 1 },
  { kind: 'duplicate_message', points: 1 },
  { kind: 'url_malicious', points: 5 },
  { kind: 'spam_image', points: 5 },
];

export const DEFAULT_VIOLATION_SCORE_THRESHOLDS: ViolationScoreThreshold[] = [
  { points: 5, action: 'warn', timeoutMinutes: 10 },
  { points: 10, action: 'timeout', timeoutMinutes: 10 },
  { points: 20, action: 'kick', timeoutMinutes: 10 },
  { points: 30, action: 'ban', timeoutMinutes: 10 },
];

export const DEFAULT_MODERATION_VIOLATION_SCORE_CONFIG: ModerationViolationScoreConfig = {
  violationScoreEnabled: false,
  violationScoreDecayDays: 30,
  violationScorePoints: DEFAULT_VIOLATION_SCORE_POINTS,
  violationScoreThresholds: DEFAULT_VIOLATION_SCORE_THRESHOLDS,
};

export const MAX_VIOLATION_SCORE_POINTS_PER_DETECTION = 100;
export const MAX_VIOLATION_SCORE_THRESHOLD_POINTS = 1000;
export const MAX_VIOLATION_SCORE_THRESHOLDS = 20;
export const MAX_VIOLATION_SCORE_DECAY_DAYS = 365;
export const MAX_VIOLATION_SCORE_TIMEOUT_MINUTES = 28 * 24 * 60;

const allowedKinds = new Set<string>(VIOLATION_SCORE_DETECTION_KINDS);
const allowedActions = new Set<string>(VIOLATION_SCORE_THRESHOLD_ACTIONS);

export function normalizeModerationViolationScoreConfig(
  value: unknown,
): ModerationViolationScoreConfig {
  const source = isRecord(value) ? value : {};
  return {
    violationScoreEnabled: booleanValue(
      source.violationScoreEnabled,
      DEFAULT_MODERATION_VIOLATION_SCORE_CONFIG.violationScoreEnabled,
    ),
    violationScoreDecayDays: clampInteger(
      source.violationScoreDecayDays,
      DEFAULT_MODERATION_VIOLATION_SCORE_CONFIG.violationScoreDecayDays,
      1,
      MAX_VIOLATION_SCORE_DECAY_DAYS,
    ),
    violationScorePoints: normalizePoints(source.violationScorePoints),
    violationScoreThresholds: normalizeThresholds(source.violationScoreThresholds),
  };
}

export function violationScorePointsForKind(
  config: Pick<ModerationViolationScoreConfig, 'violationScorePoints'>,
  kind: string,
): number {
  return config.violationScorePoints.find((entry) => entry.kind === kind)?.points ?? 0;
}

// 累積到達時のみ発火させるため、「加算前 < 閾値 <= 加算後」を満たす最も高い
// 閾値だけを返す。加算前から到達済みの閾値は二重処罰回避のため対象にしない。
export function selectCrossedViolationScoreThreshold(
  thresholds: ViolationScoreThreshold[],
  scoreBefore: number,
  scoreAfter: number,
): ViolationScoreThreshold | null {
  if (scoreAfter <= scoreBefore) return null;
  let crossed: ViolationScoreThreshold | null = null;
  for (const threshold of thresholds) {
    if (scoreBefore < threshold.points && threshold.points <= scoreAfter) {
      if (!crossed || threshold.points > crossed.points) crossed = threshold;
    }
  }
  return crossed;
}

function normalizePoints(value: unknown): ViolationScorePointsEntry[] {
  const pointsByKind = new Map<ViolationScoreDetectionKind, number>(
    DEFAULT_VIOLATION_SCORE_POINTS.map((entry) => [entry.kind, entry.points]),
  );
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!isRecord(item)) continue;
      const kind = typeof item.kind === 'string' ? item.kind : '';
      if (!allowedKinds.has(kind)) continue;
      pointsByKind.set(
        kind as ViolationScoreDetectionKind,
        clampInteger(
          item.points,
          pointsByKind.get(kind as ViolationScoreDetectionKind) ?? 0,
          0,
          MAX_VIOLATION_SCORE_POINTS_PER_DETECTION,
        ),
      );
    }
  }
  return VIOLATION_SCORE_DETECTION_KINDS.map((kind) => ({
    kind,
    points: pointsByKind.get(kind) ?? 0,
  }));
}

function normalizeThresholds(value: unknown): ViolationScoreThreshold[] {
  if (!Array.isArray(value)) return [...DEFAULT_VIOLATION_SCORE_THRESHOLDS];
  const byPoints = new Map<number, ViolationScoreThreshold>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const action = typeof item.action === 'string' ? item.action : '';
    if (!allowedActions.has(action)) continue;
    if (
      typeof item.points !== 'number' ||
      !Number.isSafeInteger(item.points) ||
      item.points < 1 ||
      item.points > MAX_VIOLATION_SCORE_THRESHOLD_POINTS
    ) {
      continue;
    }
    const points = item.points;
    byPoints.set(points, {
      points,
      action: action as ViolationScoreThresholdAction,
      timeoutMinutes: clampInteger(item.timeoutMinutes, 10, 1, MAX_VIOLATION_SCORE_TIMEOUT_MINUTES),
    });
  }
  return [...byPoints.values()]
    .sort((a, b) => a.points - b.points)
    .slice(0, MAX_VIOLATION_SCORE_THRESHOLDS);
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const normalized = typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback;
  return Math.min(Math.max(normalized, minimum), maximum);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
