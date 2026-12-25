import { describe, expect, it } from 'vitest';
import {
  DEFAULT_X_EMBED_CONFIG,
  isChannelAllowed,
  isNativeEmbedPreserved,
  normalizeXEmbedConfig,
} from './config.js';

describe('X Embed config', () => {
  it('空設定へ安全な既定値を適用する', () => {
    expect(normalizeXEmbedConfig({})).toEqual(DEFAULT_X_EMBED_CONFIG);
    expect(normalizeXEmbedConfig(undefined)).toEqual(DEFAULT_X_EMBED_CONFIG);
    expect(normalizeXEmbedConfig('invalid')).toEqual(DEFAULT_X_EMBED_CONFIG);
    expect(DEFAULT_X_EMBED_CONFIG.linkVideoWithFixupx).toBe(true);
    expect(DEFAULT_X_EMBED_CONFIG.showQuotedTweet).toBe(true);
    expect(
      normalizeXEmbedConfig({ linkVideoWithFixupx: false, showQuotedTweet: false }),
    ).toMatchObject({ linkVideoWithFixupx: false, showQuotedTweet: false });
    expect(normalizeXEmbedConfig({ linkVideoWithFixupx: 'yes' }).linkVideoWithFixupx).toBe(true);
  });

  it('enableReminders は既定 ON で、明示的な false だけを尊重する', () => {
    expect(DEFAULT_X_EMBED_CONFIG.enableReminders).toBe(true);
    expect(normalizeXEmbedConfig({}).enableReminders).toBe(true);
    expect(normalizeXEmbedConfig({ enableReminders: false }).enableReminders).toBe(false);
    expect(normalizeXEmbedConfig({ enableReminders: 'no' }).enableReminders).toBe(true);
  });

  it('providers は既定で YouTube のみ OFF・他は ON、欠けたキーは既定値で補う', () => {
    expect(normalizeXEmbedConfig({}).providers).toEqual({
      youtube: false,
      spotify: true,
      tiktok: true,
      github: true,
      steam: true,
      nicovideo: true,
      booth: true,
      pixiv: true,
    });
    expect(normalizeXEmbedConfig({ providers: { spotify: false } }).providers).toEqual({
      youtube: false,
      spotify: false,
      tiktok: true,
      github: true,
      steam: true,
      nicovideo: true,
      booth: true,
      pixiv: true,
    });
    expect(normalizeXEmbedConfig({ providers: 'invalid' }).providers).toEqual({
      youtube: false,
      spotify: true,
      tiktok: true,
      github: true,
      steam: true,
      nicovideo: true,
      booth: true,
      pixiv: true,
    });
    // YouTube は明示的な true だけが有効化する (非 boolean は既定 OFF へ倒す)
    expect(normalizeXEmbedConfig({ providers: { youtube: true } }).providers.youtube).toBe(true);
    expect(normalizeXEmbedConfig({ providers: { youtube: 'yes' } }).providers.youtube).toBe(false);
    expect(normalizeXEmbedConfig({ providers: { github: false } }).providers.github).toBe(false);
    expect(normalizeXEmbedConfig({ providers: { steam: 'no' } }).providers.steam).toBe(true);
    expect(normalizeXEmbedConfig({ providers: { nicovideo: false } }).providers.nicovideo).toBe(
      false,
    );
    expect(normalizeXEmbedConfig({ providers: { booth: false } }).providers.booth).toBe(false);
    expect(normalizeXEmbedConfig({ providers: { booth: 'yes' } }).providers.booth).toBe(true);
    expect(normalizeXEmbedConfig({ providers: { pixiv: false } }).providers.pixiv).toBe(false);
    expect(normalizeXEmbedConfig({ providers: { pixiv: 'yes' } }).providers.pixiv).toBe(true);
  });

  it('preserveNativeEmbeds は youtube 既定 ON / tiktok 既定 OFF で、欠けたキーは既定値で補う', () => {
    expect(DEFAULT_X_EMBED_CONFIG.preserveNativeEmbeds).toEqual({ youtube: true, tiktok: false });
    expect(normalizeXEmbedConfig({}).preserveNativeEmbeds).toEqual({
      youtube: true,
      tiktok: false,
    });
    expect(normalizeXEmbedConfig({ preserveNativeEmbeds: 'invalid' }).preserveNativeEmbeds).toEqual(
      { youtube: true, tiktok: false },
    );
    expect(
      normalizeXEmbedConfig({ preserveNativeEmbeds: { youtube: false } }).preserveNativeEmbeds,
    ).toEqual({ youtube: false, tiktok: false });
    expect(
      normalizeXEmbedConfig({ preserveNativeEmbeds: { tiktok: true } }).preserveNativeEmbeds,
    ).toEqual({ youtube: true, tiktok: true });
    expect(
      normalizeXEmbedConfig({ preserveNativeEmbeds: { youtube: 'yes' } }).preserveNativeEmbeds
        .youtube,
    ).toBe(true);
  });

  it('isNativeEmbedPreserved は設定どおりに判定し、Spotify は常に対象外', () => {
    const defaults = normalizeXEmbedConfig({});
    expect(isNativeEmbedPreserved(defaults, 'youtube')).toBe(true);
    expect(isNativeEmbedPreserved(defaults, 'tiktok')).toBe(false);
    expect(isNativeEmbedPreserved(defaults, 'spotify')).toBe(false);
    const custom = normalizeXEmbedConfig({
      preserveNativeEmbeds: { youtube: false, tiktok: true },
    });
    expect(isNativeEmbedPreserved(custom, 'youtube')).toBe(false);
    expect(isNativeEmbedPreserved(custom, 'tiktok')).toBe(true);
  });

  it('最大展開数を1〜3へ丸める', () => {
    expect(normalizeXEmbedConfig({ maxEmbedsPerMessage: 0 }).maxEmbedsPerMessage).toBe(1);
    expect(normalizeXEmbedConfig({ maxEmbedsPerMessage: 99 }).maxEmbedsPerMessage).toBe(3);
    expect(normalizeXEmbedConfig({ maxEmbedsPerMessage: 1.5 }).maxEmbedsPerMessage).toBe(2);
  });

  it('Channel IDを正規化し重複を除く', () => {
    const config = normalizeXEmbedConfig({
      allowedChannelIds: [' 123 ', '123', 'invalid', 456],
      blockedChannelIds: ['999'],
    });
    expect(config.allowedChannelIds).toEqual(['123']);
    expect(config.blockedChannelIds).toEqual(['999']);
  });

  it('除外チャンネルが対象チャンネル指定より優先される', () => {
    const config = normalizeXEmbedConfig({
      allowedChannelIds: ['111', '222'],
      blockedChannelIds: ['222'],
    });
    expect(isChannelAllowed(config, '111')).toBe(true);
    expect(isChannelAllowed(config, '222')).toBe(false);
    expect(isChannelAllowed(config, '333')).toBe(false);
  });

  it('対象チャンネル未指定なら除外以外すべて許可する', () => {
    const config = normalizeXEmbedConfig({ blockedChannelIds: ['222'] });
    expect(isChannelAllowed(config, '111')).toBe(true);
    expect(isChannelAllowed(config, '222')).toBe(false);
  });
});
