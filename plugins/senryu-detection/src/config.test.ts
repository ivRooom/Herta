import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SENRYU_DETECTION_CONFIG,
  MAX_COOLDOWN_SECONDS,
  isChannelAllowed,
  normalizeSenryuDetectionConfig,
} from './config.js';

describe('normalizeSenryuDetectionConfig', () => {
  it('未設定なら既定値 (enabled は false で既定 OFF)', () => {
    expect(normalizeSenryuDetectionConfig(undefined)).toEqual(DEFAULT_SENRYU_DETECTION_CONFIG);
    expect(normalizeSenryuDetectionConfig(null)).toEqual(DEFAULT_SENRYU_DETECTION_CONFIG);
    expect(normalizeSenryuDetectionConfig({})).toEqual(DEFAULT_SENRYU_DETECTION_CONFIG);
    expect(DEFAULT_SENRYU_DETECTION_CONFIG.enabled).toBe(false);
  });

  it('型が違う値は既定値へフォールバックする', () => {
    const config = normalizeSenryuDetectionConfig({
      enabled: 'yes',
      detectTanka: 1,
      cooldownSeconds: '60',
      allowedChannelIds: '222',
    });
    expect(config).toEqual(DEFAULT_SENRYU_DETECTION_CONFIG);
  });

  it('cooldownSeconds は 0〜600 へ clamp し、小数は既定値へ戻す', () => {
    expect(normalizeSenryuDetectionConfig({ cooldownSeconds: 9999 }).cooldownSeconds).toBe(
      MAX_COOLDOWN_SECONDS,
    );
    expect(normalizeSenryuDetectionConfig({ cooldownSeconds: -5 }).cooldownSeconds).toBe(0);
    expect(normalizeSenryuDetectionConfig({ cooldownSeconds: 1.5 }).cooldownSeconds).toBe(
      DEFAULT_SENRYU_DETECTION_CONFIG.cooldownSeconds,
    );
    expect(normalizeSenryuDetectionConfig({ cooldownSeconds: 0 }).cooldownSeconds).toBe(0);
  });

  it('チャンネルIDは数字のみ・重複除去・前後空白除去で正規化する', () => {
    const config = normalizeSenryuDetectionConfig({
      allowedChannelIds: [' 222 ', '222', 'abc', '', 333, '444'],
      blockedChannelIds: ['555', '555'],
    });
    expect(config.allowedChannelIds).toEqual(['222', '444']);
    expect(config.blockedChannelIds).toEqual(['555']);
  });
});

describe('isChannelAllowed', () => {
  const base = { ...DEFAULT_SENRYU_DETECTION_CONFIG, enabled: true };

  it('allowed が空なら全チャンネル許可', () => {
    expect(isChannelAllowed(base, '222')).toBe(true);
  });

  it('allowed 指定時はその中でのみ許可', () => {
    const config = { ...base, allowedChannelIds: ['222'] };
    expect(isChannelAllowed(config, '222')).toBe(true);
    expect(isChannelAllowed(config, '999')).toBe(false);
  });

  it('blocked が allowed より優先される', () => {
    const config = { ...base, allowedChannelIds: ['222'], blockedChannelIds: ['222'] };
    expect(isChannelAllowed(config, '222')).toBe(false);
  });
});
