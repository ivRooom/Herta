import { describe, expect, it, vi } from 'vitest';
import {
  createHertaDailyBonusCardConfigProvider,
  getHertaDailyBonusCardConfigProvider,
  parseDailyBonusCardConfig,
  type DailyBonusCardServiceFetch,
} from './daily-bonus-card-config.js';

/**
 * Phase 3 contract fixture: the exact shape buildHertaBonusCardConfig
 * (ivrm-web, participation-bonus-cards.ts) returns for a published revision.
 */
const phase3Config = {
  contractVersion: 1,
  purpose: 'login_bonus',
  revision: 7,
  publishedAt: '2026-12-26T00:00:00.000Z',
  mode: 'random',
  themes: ['herta', 'cyrene'],
  fixedDesignId: null,
  designs: [
    {
      designId: 'design-h1',
      name: 'Herta main',
      theme: 'herta',
      background: {
        assetId: 'asset-bg-h',
        mediaId: 'bgmedia1',
        alt: 'bg',
        mimeType: 'image/png',
        byteSize: 100,
      },
      character: {
        assetId: 'asset-ch-h',
        mediaId: 'charmedia1',
        alt: 'ch',
        mimeType: 'image/png',
        byteSize: 4,
      },
      layout: {
        backgroundX: 50,
        backgroundY: 50,
        backgroundScale: 100,
        characterX: 25,
        characterY: 75,
        characterSize: 46,
        scrimOpacity: 0.45,
        colorPreset: 'herta',
      },
    },
    {
      designId: 'design-c1',
      name: 'Cyrene main',
      theme: 'cyrene',
      background: {
        assetId: 'asset-bg-c',
        mediaId: 'bgmedia2',
        alt: 'bg',
        mimeType: 'image/webp',
        byteSize: 100,
      },
      character: null,
      layout: {
        backgroundX: 50,
        backgroundY: 50,
        backgroundScale: 100,
        characterX: 82,
        characterY: 88,
        characterSize: 46,
        scrimOpacity: 0.45,
        colorPreset: 'cyrene',
      },
    },
  ],
  fallback: 'standard_card',
};

describe('parseDailyBonusCardConfig: Phase 3 shape', () => {
  it('maps designs to candidates with media ids, meta and focal points', () => {
    const config = parseDailyBonusCardConfig(phase3Config);
    expect(config).not.toBeNull();
    expect(config!.revision).toBe('7');
    expect(config!.resultCardEnabled).toBe(true);
    expect(config!.fixedCandidateId).toBeNull();
    expect(config!.candidates).toHaveLength(2);
    const h = config!.candidates.find((c) => c.id === 'design-h1')!;
    expect(h).toMatchObject({
      theme: 'herta',
      designId: 'design-h1',
      enabled: true,
      published: true,
      characterMediaId: 'charmedia1',
      backgroundMediaId: 'bgmedia1',
      characterMimeType: 'image/png',
      characterByteSize: 4,
      backgroundMimeType: 'image/png',
      backgroundByteSize: 100,
      focalX: 0.25,
      focalY: 0.75,
    });
    const c = config!.candidates.find((x) => x.id === 'design-c1')!;
    expect(c.characterMediaId).toBeNull();
    expect(c.backgroundMediaId).toBe('bgmedia2');
  });

  it('mode fixed maps fixedDesignId onto fixedCandidateId', () => {
    const config = parseDailyBonusCardConfig({
      ...phase3Config,
      mode: 'fixed',
      fixedDesignId: 'design-c1',
    });
    expect(config!.fixedCandidateId).toBe('design-c1');
    expect(config!.candidates).toHaveLength(2);
  });

  it('mode standard yields no candidates (standard card fallback)', () => {
    const config = parseDailyBonusCardConfig({ ...phase3Config, mode: 'standard' });
    expect(config).not.toBeNull();
    expect(config!.candidates).toEqual([]);
    expect(config!.fixedCandidateId).toBeNull();
  });

  it('rejects a wrong contract version and non-numeric revision', () => {
    expect(parseDailyBonusCardConfig({ ...phase3Config, contractVersion: 2 })).toBeNull();
    expect(parseDailyBonusCardConfig({ ...phase3Config, revision: '7' })).toBeNull();
    expect(parseDailyBonusCardConfig({ ...phase3Config, mode: 'weird' })).toBeNull();
  });

  it('drops designs outside the published theme list', () => {
    const config = parseDailyBonusCardConfig({ ...phase3Config, themes: ['cyrene'] });
    expect(config!.candidates.map((c) => c.id)).toEqual(['design-c1']);
  });
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const mediaResponse = (bytes: Buffer, mimeType: string): Response =>
  new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': mimeType,
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'private, no-store',
    },
  });

describe('createHertaDailyBonusCardConfigProvider', () => {
  it('fetches config through the signed service fetch with ids only in the body', async () => {
    const serviceFetch = vi.fn<DailyBonusCardServiceFetch>(async () => jsonResponse(phase3Config));
    const provider = createHertaDailyBonusCardConfigProvider({
      guildId: 'guild-1',
      userId: 'user-1',
      serviceFetch,
    });
    const config = await provider.fetchConfig();
    expect(config?.revision).toBe('7');
    expect(serviceFetch).toHaveBeenCalledTimes(1);
    const [guildId, userId, path, extra] = serviceFetch.mock.calls[0]!;
    expect(guildId).toBe('guild-1');
    expect(userId).toBe('user-1');
    expect(path).toBe('/v2/participation/herta/bonus-card-config');
    expect(extra).toEqual({});
    // The path (the only URL-bound part) must never carry the identifiers.
    expect(path).not.toContain('user-1');
    expect(path).not.toContain('guild-1');
  });

  it('caches within the TTL and sends knownRevision after expiry', async () => {
    let now = 1_000_000;
    const serviceFetch = vi.fn<DailyBonusCardServiceFetch>(async (_g, _u, _p, extra) =>
      extra && 'knownRevision' in extra
        ? jsonResponse({
            contractVersion: 1,
            purpose: 'login_bonus',
            revision: 7,
            unchanged: true,
            fallback: 'standard_card',
          })
        : jsonResponse(phase3Config),
    );
    const provider = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch,
      now: () => now,
    });
    await provider.fetchConfig();
    await provider.fetchConfig();
    expect(serviceFetch).toHaveBeenCalledTimes(1);
    now += 61_000;
    const again = await provider.fetchConfig();
    expect(serviceFetch).toHaveBeenCalledTimes(2);
    expect(serviceFetch.mock.calls[1]![3]).toEqual({ knownRevision: 7 });
    expect(again?.revision).toBe('7');
    expect(again?.candidates).toHaveLength(2);
  });

  it('returns null on 404 (older API without the routes) and on network failure', async () => {
    const notFound = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch: async () => jsonResponse({ error: 'not_found' }, 404),
    });
    expect(await notFound.fetchConfig()).toBeNull();
    const down = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch: async () => {
        throw new Error('network down');
      },
    });
    expect(await down.fetchConfig()).toBeNull();
    const unconfigured = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch: async () => null,
    });
    expect(await unconfigured.fetchConfig()).toBeNull();
  });

  it('fetchCharacterImage posts the mediaId and validates the response metadata', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const serviceFetch = vi.fn<DailyBonusCardServiceFetch>(async (_g, _u, path) =>
      path.endsWith('bonus-card-media')
        ? mediaResponse(png, 'image/png')
        : jsonResponse(phase3Config),
    );
    const provider = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch,
    });
    const config = await provider.fetchConfig();
    const candidate = config!.candidates.find((c) => c.id === 'design-h1')!;
    const image = await provider.fetchCharacterImage(candidate);
    expect(image?.equals(png)).toBe(true);
    const mediaCall = serviceFetch.mock.calls.find((c) =>
      String(c[2]).endsWith('bonus-card-media'),
    )!;
    expect(mediaCall[2]).toBe('/v2/participation/herta/bonus-card-media');
    expect(mediaCall[3]).toEqual({ mediaId: 'charmedia1' });
    // Second fetch is served from the media cache.
    await provider.fetchCharacterImage(candidate);
    expect(
      serviceFetch.mock.calls.filter((c) => String(c[2]).endsWith('bonus-card-media')),
    ).toHaveLength(1);
    // A candidate without a character never triggers a media call.
    const noChar = config!.candidates.find((c) => c.id === 'design-c1')!;
    expect(await provider.fetchCharacterImage(noChar)).toBeNull();
  });

  it('shared provider is reused per guild+user so caches survive across replies', () => {
    const a1 = getHertaDailyBonusCardConfigProvider({ guildId: 'g-shared', userId: 'u-a' });
    const a2 = getHertaDailyBonusCardConfigProvider({ guildId: 'g-shared', userId: 'u-a' });
    const b = getHertaDailyBonusCardConfigProvider({ guildId: 'g-shared', userId: 'u-b' });
    const otherGuild = getHertaDailyBonusCardConfigProvider({
      guildId: 'g-other',
      userId: 'u-a',
    });
    // Same pair: the identical instance (and therefore its config/media
    // caches) is returned on the next reply instead of a fresh provider.
    expect(a2).toBe(a1);
    // Isolation: a different user or guild never shares a provider.
    expect(b).not.toBe(a1);
    expect(otherGuild).not.toBe(a1);
  });

  it('fetchCharacterImage rejects a response whose byte size disagrees with the config', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]);
    const provider = createHertaDailyBonusCardConfigProvider({
      guildId: 'g',
      userId: 'u',
      serviceFetch: async (_g, _u, path) =>
        path.endsWith('bonus-card-media')
          ? mediaResponse(png, 'image/png')
          : jsonResponse(phase3Config),
    });
    const config = await provider.fetchConfig();
    const candidate = config!.candidates.find((c) => c.id === 'design-h1')!;
    expect(await provider.fetchCharacterImage(candidate)).toBeNull();
  });
});
