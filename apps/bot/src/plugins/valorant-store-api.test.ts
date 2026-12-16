import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildValorantNightMarketEmbeds,
  buildValorantStoreApiRequest,
  buildValorantStoreDailyEmbeds,
  buildValorantWalletEmbed,
  fetchValorantStoreToday,
  formatValorantRemaining,
  formatValorantVp,
  parseValorantStoreTodayResponse,
  VALORANT_STORE_TODAY_PATH,
  type ValorantStoreTodayView,
} from './valorant-store-api.js';

const config = { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' };

function sampleView(): ValorantStoreTodayView {
  return {
    riotIdName: 'Player',
    riotIdTag: 'JP1',
    fetchedAt: '2026-12-17T00:00:00.000Z',
    source: 'live',
    daily: {
      remainingSeconds: 5 * 3600 + 12 * 60,
      offers: [
        {
          itemLevelUuid: 'level-1',
          costVp: 1775,
          name: 'プライム ガーディアン',
          nameEn: 'Prime Guardian',
          iconUrl: 'https://img.example.test/prime-guardian.png',
          tier: { name: 'プレミアム', iconUrl: null, highlightColor: null },
        },
        {
          itemLevelUuid: 'level-2',
          costVp: null,
          name: null,
          nameEn: null,
          iconUrl: null,
          tier: null,
        },
      ],
    },
    featuredBundle: {
      bundleUuid: 'bundle-1',
      name: 'プライム バンドル',
      nameEn: 'Prime Bundle',
      iconUrl: 'https://img.example.test/prime-bundle.png',
      totalBaseCostVp: 12625,
      totalDiscountedCostVp: 7100,
      discountPercent: 44,
      durationRemainingSeconds: 20 * 24 * 3600 + 21 * 3600,
      items: [
        {
          itemLevelUuid: 'level-1',
          baseCostVp: 1775,
          discountedCostVp: 1775,
          name: 'プライム ガーディアン',
          nameEn: 'Prime Guardian',
          iconUrl: null,
        },
      ],
    },
    nightMarket: {
      remainingSeconds: 3 * 24 * 3600,
      offers: [
        {
          itemLevelUuid: 'level-3',
          discountPercent: 52,
          baseCostVp: 2175,
          discountedCostVp: 1044,
          name: 'シンギュラリティー ファントム',
          nameEn: 'Singularity Phantom',
          iconUrl: 'https://img.example.test/singularity.png',
          tier: null,
        },
      ],
    },
    wallet: { valorantPoints: 7100, kingdomCredits: 10000, radianitePoints: 40 },
  };
}

function okBody(view: ValorantStoreTodayView): Record<string, unknown> {
  return { status: 'ok', linked: true, state: 'active', ...view };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('buildValorantStoreApiRequest', () => {
  it('signs the request in the troll Bot API format', () => {
    const request = buildValorantStoreApiRequest(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      { timestamp: '1700000000000', eventId: 'vs-fixed' },
    );
    expect(request.url).toBe(`https://api.example.test${VALORANT_STORE_TODAY_PATH}`);
    expect(request.init.method).toBe('POST');
    const body = JSON.stringify({ discordUserId: 'user-1', guildId: 'guild-1' });
    expect(request.init.body).toBe(body);
    const expected = createHmac('sha256', 'test-secret')
      .update(`1700000000000.vs-fixed.POST.${VALORANT_STORE_TODAY_PATH}.${body}`)
      .digest('hex');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
    expect(request.init.headers['X-IVRM-Timestamp']).toBe('1700000000000');
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('vs-fixed');
  });
});

describe('parseValorantStoreTodayResponse', () => {
  it('parses the full ok view', () => {
    const result = parseValorantStoreTodayResponse(okBody(sampleView()));
    expect(result?.status).toBe('ok');
    if (result?.status !== 'ok') throw new Error('expected ok');
    expect(result.view.daily.offers).toHaveLength(2);
    expect(result.view.featuredBundle?.discountPercent).toBe(44);
    expect(result.view.nightMarket?.offers[0]?.discountedCostVp).toBe(1044);
    expect(result.view.wallet?.valorantPoints).toBe(7100);
    expect(result.view.source).toBe('live');
  });

  it('parses the unlinked answer', () => {
    expect(parseValorantStoreTodayResponse({ status: 'ok', linked: false })).toEqual({
      status: 'not_linked',
    });
  });

  it('parses the auth_expired answer with the Riot ID', () => {
    expect(
      parseValorantStoreTodayResponse({
        status: 'ok',
        linked: true,
        state: 'auth_expired',
        riotIdName: 'Player',
        riotIdTag: 'JP1',
      }),
    ).toEqual({ status: 'auth_expired', riotIdName: 'Player', riotIdTag: 'JP1' });
  });

  it('rejects malformed answers', () => {
    expect(parseValorantStoreTodayResponse(null)).toBeNull();
    expect(parseValorantStoreTodayResponse({ status: 'error' })).toBeNull();
    expect(parseValorantStoreTodayResponse({ status: 'ok', linked: true })).toBeNull();
    const noDaily = okBody(sampleView());
    delete noDaily['daily'];
    expect(parseValorantStoreTodayResponse(noDaily)).toBeNull();
    const badOffer = okBody(sampleView());
    (badOffer['daily'] as { offers: unknown[] }).offers = [{ costVp: 100 }];
    expect(parseValorantStoreTodayResponse(badOffer)).toBeNull();
    const badBundle = okBody(sampleView());
    badBundle['featuredBundle'] = { items: 'nope' };
    expect(parseValorantStoreTodayResponse(badBundle)).toBeNull();
  });
});

describe('fetchValorantStoreToday', () => {
  it('returns the view on 200', async () => {
    const fetcher = vi.fn(async () => jsonResponse(okBody(sampleView())));
    const result = await fetchValorantStoreToday(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher as unknown as typeof fetch,
    );
    expect(result.status).toBe('ok');
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it('maps the disabled flag answer', async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse(
        { status: 'error', error: 'valorant_store_disabled', code: 'valorant_store_disabled' },
        404,
      ),
    );
    const result = await fetchValorantStoreToday(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher as unknown as typeof fetch,
    );
    expect(result).toEqual({ status: 'disabled' });
  });

  it('maps the member_not_found answer', async () => {
    const fetcher = vi.fn(async () =>
      jsonResponse({ status: 'error', error: 'member_not_found', code: 'member_not_found' }, 404),
    );
    const result = await fetchValorantStoreToday(
      config,
      { discordUserId: 'user-1', guildId: 'guild-1' },
      fetcher as unknown as typeof fetch,
    );
    expect(result).toEqual({ status: 'member_not_found' });
  });

  it('fails soft on HTTP errors, network failures and invalid bodies', async () => {
    const failing = vi.fn(async () => jsonResponse({ status: 'error' }, 503));
    await expect(
      fetchValorantStoreToday(
        config,
        { discordUserId: 'user-1', guildId: 'guild-1' },
        failing as unknown as typeof fetch,
      ),
    ).resolves.toEqual({ status: 'unavailable', httpStatus: 503, code: null });

    const throwing = vi.fn(async () => {
      throw new Error('timeout');
    });
    await expect(
      fetchValorantStoreToday(
        config,
        { discordUserId: 'user-1', guildId: 'guild-1' },
        throwing as unknown as typeof fetch,
      ),
    ).resolves.toEqual({ status: 'unavailable', httpStatus: 0, code: null });

    const garbage = vi.fn(async () => jsonResponse({ hello: 'world' }));
    await expect(
      fetchValorantStoreToday(
        config,
        { discordUserId: 'user-1', guildId: 'guild-1' },
        garbage as unknown as typeof fetch,
      ),
    ).resolves.toEqual({ status: 'unavailable', httpStatus: 200, code: 'invalid_response' });
  });
});

describe('formatting helpers', () => {
  it('formats VP amounts with thousands separators', () => {
    expect(formatValorantVp(12625)).toBe('12,625 VP');
    expect(formatValorantVp(0)).toBe('0 VP');
    expect(formatValorantVp(null)).toBe('―');
  });

  it('formats remaining seconds', () => {
    expect(formatValorantRemaining(20 * 24 * 3600 + 21 * 3600)).toBe('あと20日21時間');
    expect(formatValorantRemaining(5 * 3600 + 12 * 60)).toBe('あと5時間12分');
    expect(formatValorantRemaining(34 * 60)).toBe('あと34分');
    expect(formatValorantRemaining(null)).toBeNull();
    expect(formatValorantRemaining(-5)).toBeNull();
  });
});

describe('embed builders', () => {
  it('builds header + bundle + offer embeds for the daily store', () => {
    const embeds = buildValorantStoreDailyEmbeds(sampleView()).map((embed) => embed.data);
    expect(embeds).toHaveLength(4);
    expect(embeds[0]?.title).toBe('今日のストア');
    expect(embeds[0]?.description).toContain('Player#JP1');
    expect(embeds[0]?.description).toContain('あと5時間12分');
    expect(embeds[0]?.color).toBe(0xff4655);
    expect(embeds[1]?.title).toBe('プライム バンドル');
    expect(embeds[1]?.image?.url).toBe('https://img.example.test/prime-bundle.png');
    expect(embeds[1]?.description).toContain('7,100 VP');
    expect(embeds[1]?.description).toContain('12,625 VP');
    expect(embeds[1]?.description).toContain('-44%');
    expect(embeds[1]?.description).toContain('プライム ガーディアン');
    expect(embeds[2]?.title).toBe('プライム ガーディアン');
    expect(embeds[2]?.image?.url).toBe('https://img.example.test/prime-guardian.png');
    expect(embeds[2]?.description).toContain('1,775 VP');
    expect(embeds[3]?.title).toBe('名称未取得のアイテム');
  });

  it('builds night market embeds with the discount up front', () => {
    const embeds = buildValorantNightMarketEmbeds(sampleView()).map((embed) => embed.data);
    expect(embeds).toHaveLength(2);
    expect(embeds[0]?.title).toBe('ナイトマーケット');
    expect(embeds[0]?.description).toContain('あと3日0時間');
    expect(embeds[1]?.title).toBe('シンギュラリティー ファントム');
    expect(embeds[1]?.description).toContain('-52%');
    expect(embeds[1]?.description).toContain('1,044 VP');
    expect(embeds[1]?.description).toContain('2,175 VP');
  });

  it('answers with a single notice embed while no night market runs', () => {
    const view = sampleView();
    view.nightMarket = null;
    const embeds = buildValorantNightMarketEmbeds(view).map((embed) => embed.data);
    expect(embeds).toHaveLength(1);
    expect(embeds[0]?.description).toContain('開催されていません');
  });

  it('builds the wallet embed with the three balances', () => {
    const embed = buildValorantWalletEmbed(sampleView()).data;
    expect(embed.title).toBe('ウォレット残高');
    const fields = Object.fromEntries(
      (embed.fields ?? []).map((field) => [field.name, field.value]),
    );
    expect(fields['VALORANTポイント']).toBe('7,100 VP');
    expect(fields['キングダムクレジット']).toBe('10,000 KC');
    expect(fields['ラジアナイト']).toBe('40 RP');
  });
});
