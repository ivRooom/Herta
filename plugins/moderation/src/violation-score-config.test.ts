import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODERATION_VIOLATION_SCORE_CONFIG,
  normalizeModerationViolationScoreConfig,
  selectCrossedViolationScoreThreshold,
  violationScorePointsForKind,
  type ViolationScoreThreshold,
} from './violation-score-config.js';

const THRESHOLDS: ViolationScoreThreshold[] = [
  { points: 5, action: 'warn', timeoutMinutes: 10 },
  { points: 10, action: 'timeout', timeoutMinutes: 10 },
  { points: 20, action: 'kick', timeoutMinutes: 10 },
  { points: 30, action: 'ban', timeoutMinutes: 10 },
];

describe('Moderation violation score config', () => {
  it('空設定では既定 OFF・減衰30日・暫定配点と閾値を適用する', () => {
    const config = normalizeModerationViolationScoreConfig({});
    expect(config).toEqual(DEFAULT_MODERATION_VIOLATION_SCORE_CONFIG);
    expect(config.violationScoreEnabled).toBe(false);
    expect(config.violationScoreDecayDays).toBe(30);
    expect(violationScorePointsForKind(config, 'url_malicious')).toBe(5);
    expect(violationScorePointsForKind(config, 'spam_image')).toBe(5);
    expect(violationScorePointsForKind(config, 'word_contains')).toBe(1);
  });

  it('配点は未知の種別を捨て、既知種別は既定値で補い、数値を clamp する', () => {
    const config = normalizeModerationViolationScoreConfig({
      violationScoreEnabled: true,
      violationScoreDecayDays: 9999,
      violationScorePoints: [
        { kind: 'word_contains', points: 3 },
        { kind: 'unknown_kind', points: 50 },
        { kind: 'invite_link', points: 999 },
        { kind: 'invite_link', points: 2 },
      ],
    });
    expect(config.violationScoreEnabled).toBe(true);
    expect(config.violationScoreDecayDays).toBe(365);
    expect(violationScorePointsForKind(config, 'word_contains')).toBe(3);
    // 後勝ちで 2（999 は clamp 後に上書きされる）
    expect(violationScorePointsForKind(config, 'invite_link')).toBe(2);
    // 未指定の種別は既定値で補われる
    expect(violationScorePointsForKind(config, 'spam_image')).toBe(5);
    expect(config.violationScorePoints.map((entry) => entry.kind)).not.toContain('unknown_kind');
  });

  it('閾値は不正な action を捨て、点数でソートし重複を後勝ちにする', () => {
    const config = normalizeModerationViolationScoreConfig({
      violationScoreThresholds: [
        { points: 20, action: 'kick', timeoutMinutes: 10 },
        { points: 5, action: 'delete', timeoutMinutes: 10 },
        { points: 10, action: 'timeout', timeoutMinutes: 30 },
        { points: 10, action: 'warn', timeoutMinutes: 10 },
        { points: 0, action: 'warn', timeoutMinutes: 10 },
      ],
    });
    expect(config.violationScoreThresholds).toEqual([
      { points: 10, action: 'warn', timeoutMinutes: 10 },
      { points: 20, action: 'kick', timeoutMinutes: 10 },
    ]);
  });

  it('閾値が配列でない場合は既定値、空配列の場合は処置なしにする', () => {
    expect(
      normalizeModerationViolationScoreConfig({ violationScoreThresholds: 'invalid' })
        .violationScoreThresholds,
    ).toEqual(THRESHOLDS);
    expect(
      normalizeModerationViolationScoreConfig({ violationScoreThresholds: [] })
        .violationScoreThresholds,
    ).toEqual([]);
  });
});

describe('selectCrossedViolationScoreThreshold', () => {
  it('新たに跨いだ最も高い閾値だけを返す', () => {
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 0, 5)?.action).toBe('warn');
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 4, 12)?.action).toBe('timeout');
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 0, 35)?.action).toBe('ban');
  });

  it('加算前から到達済みの閾値は再発火しない', () => {
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 5, 9)).toBeNull();
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 10, 19)).toBeNull();
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 30, 45)).toBeNull();
  });

  it('点数が増えていない場合は発火しない', () => {
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 10, 10)).toBeNull();
    expect(selectCrossedViolationScoreThreshold(THRESHOLDS, 10, 3)).toBeNull();
  });
});
