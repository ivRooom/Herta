import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildValorantNightMarketEmbeds,
  buildValorantStoreAccessoryEmbeds,
  buildValorantStoreApiRequest,
  buildValorantStoreBundleListEmbeds,
  buildValorantStoreDailyComponents,
  buildValorantStoreDailyEmbeds,
  buildValorantStorePortalComponents,
  buildValorantWalletEmbed,
  fetchValorantStoreToday,
  formatValorantRemaining,
  formatValorantVp,
  parseValorantStoreButton,
  parseValorantStoreTodayResponse,
  valorantChromaColorLabel,
  valorantTierEmbedColor,
  VALORANT_STORE_BUTTON_PREFIX,
  VALORANT_STORE_PORTAL_URL,
  VALORANT_STORE_TODAY_PATH,
  type ValorantStoreTodayView,
} from './valorant-store-api.js';

const config = {
  apiBaseUrl: 'https://api.example.test',
  secret: 'test-secret',
};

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
          videos: {
            levels: [
              {
                name: 'プライム ガーディアン',
                videoUrl: 'https://cdn.example.test/lv1.mp4',
              },
              {
                name: 'プライム ガーディアン',
                videoUrl: 'https://cdn.example.test/lv2.mp4',
              },
            ],
            chromas: [
              {
                name: 'ブルー',
                videoUrl: 'https://cdn.example.test/chroma-blue.mp4',
              },
            ],
          },
        },
        {
          itemLevelUuid: 'level-2',
          costVp: null,
          name: null,
          nameEn: null,
          iconUrl: null,
          tier: null,
          videos: null,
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
          videos: null,
        },
      ],
    },
    accessory: {
      remainingSeconds: 2 * 24 * 3600,
      offers: [
        {
          itemUuid: 'buddy-1',
          itemKind: 'buddy',
          costKc: 2500,
          name: 'プライム バディー',
          nameEn: 'Prime Buddy',
          iconUrl: 'https://img.example.test/prime-buddy.png',
        },
        {
          itemUuid: 'card-1',
          itemKind: 'card',
          costKc: null,
          name: null,
          nameEn: null,
          iconUrl: null,
        },
      ],
    },
    wallet: {
      valorantPoints: 7100,
      kingdomCredits: 10000,
      radianitePoints: 40,
    },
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
    const body = JSON.stringify({
      discordUserId: 'user-1',
      guildId: 'guild-1',
    });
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
    // S10-19: videos and accessory ride along
    expect(result.view.daily.offers[0]?.videos?.levels).toHaveLength(2);
    expect(result.view.daily.offers[0]?.videos?.chromas[0]?.name).toBe('ブルー');
    expect(result.view.daily.offers[1]?.videos).toBeNull();
    expect(result.view.accessory?.offers).toHaveLength(2);
    expect(result.view.accessory?.offers[0]?.itemKind).toBe('buddy');
  });

  it('parses an older answer without videos or accessory', () => {
    const body = okBody(sampleView());
    const daily = body['daily'] as { offers: Record<string, unknown>[] };
    for (const offer of daily.offers) delete offer['videos'];
    delete body['accessory'];
    const result = parseValorantStoreTodayResponse(body);
    expect(result?.status).toBe('ok');
    if (result?.status !== 'ok') throw new Error('expected ok');
    expect(result.view.daily.offers[0]?.videos).toBeNull();
    expect(result.view.accessory).toBeNull();
  });

  it('degrades malformed videos to none and rejects a malformed accessory section', () => {
    // videos はオファーの付加情報なので、不正なら「動画なし」に
    // 落として表示自体は生かす (fail-soft)
    const badVideos = okBody(sampleView());
    (badVideos['daily'] as { offers: Record<string, unknown>[] }).offers[0]!['videos'] = {
      levels: [{ name: 'x' }],
      chromas: [],
    };
    const degraded = parseValorantStoreTodayResponse(badVideos);
    expect(degraded?.status).toBe('ok');
    if (degraded?.status !== 'ok') throw new Error('expected ok');
    expect(degraded.view.daily.offers[0]?.videos).toBeNull();
    // accessory はビューの一区分なので、不正なら応答ごと不正として扱う
    const badAccessory = okBody(sampleView());
    badAccessory['accessory'] = { offers: [{ costKc: 100 }] };
    expect(parseValorantStoreTodayResponse(badAccessory)).toBeNull();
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
    ).toEqual({
      status: 'auth_expired',
      riotIdName: 'Player',
      riotIdTag: 'JP1',
    });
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
        {
          status: 'error',
          error: 'valorant_store_disabled',
          code: 'valorant_store_disabled',
        },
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
      jsonResponse(
        {
          status: 'error',
          error: 'member_not_found',
          code: 'member_not_found',
        },
        404,
      ),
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
    ).resolves.toEqual({
      status: 'unavailable',
      httpStatus: 200,
      code: 'invalid_response',
    });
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

  it('builds the wallet embed with the account line and the three labeled balances', () => {
    const embed = buildValorantWalletEmbed(sampleView()).data;
    expect(embed.title).toBe('ウォレット残高');
    expect(embed.description).toBe(
      [
        'アカウント： `Player#JP1`',
        'VP： 7,100',
        'RP： 40',
        'KC： 10,000 （キングダムクレジット）',
      ].join('\n'),
    );
  });

  it('shows dashes in the wallet embed when balances are missing', () => {
    const view = sampleView();
    view.wallet = null;
    const embed = buildValorantWalletEmbed(view).data;
    expect(embed.description).toContain('VP： ―');
    expect(embed.description).toContain('KC： ― （キングダムクレジット）');
  });
});

describe('S10-19 display enhancements', () => {
  it('converts tier highlight colors and falls back for unusable values', () => {
    expect(
      valorantTierEmbedColor({
        name: null,
        iconUrl: null,
        highlightColor: 'f59552ff',
      }),
    ).toBe(0xf59552);
    expect(
      valorantTierEmbedColor({
        name: null,
        iconUrl: null,
        highlightColor: '#0f1923',
      }),
    ).toBe(0x0f1923);
    expect(
      valorantTierEmbedColor({
        name: null,
        iconUrl: null,
        highlightColor: null,
      }),
    ).toBe(0xff4655);
    expect(
      valorantTierEmbedColor({
        name: null,
        iconUrl: null,
        highlightColor: 'red',
      }),
    ).toBe(0xff4655);
    expect(valorantTierEmbedColor(null)).toBe(0xff4655);
  });

  it('puts the wallet line into the daily header', () => {
    const embeds = buildValorantStoreDailyEmbeds(sampleView()).map((embed) => embed.data);
    expect(embeds[0]?.description).toContain('ウォレット: VP 7,100・RP 40・KC 10,000');
  });

  it('adds video link fields to offers that carry videos', () => {
    const embeds = buildValorantStoreDailyEmbeds(sampleView()).map((embed) => embed.data);
    const withVideos = embeds[2];
    const fields = Object.fromEntries(
      (withVideos?.fields ?? []).map((field) => [field.name, field.value]),
    );
    expect(fields['各レベルの動画']).toBe(
      '[レベル2](https://cdn.example.test/lv2.mp4) [レベル1](https://cdn.example.test/lv1.mp4)',
    );
    expect(fields['各ヴァリアントの動画']).toBe(
      '[ブルー](https://cdn.example.test/chroma-blue.mp4)',
    );
    const withoutVideos = embeds[3];
    expect(withoutVideos?.fields ?? []).toHaveLength(0);
  });

  it('colors offer cards by tier and uses the tier icon as thumbnail', () => {
    const view = sampleView();
    view.daily.offers[0]!.tier = {
      name: 'プレミアム',
      iconUrl: 'https://img.example.test/tier.png',
      highlightColor: 'f59552ff',
    };
    const embeds = buildValorantStoreDailyEmbeds(view).map((embed) => embed.data);
    expect(embeds[2]?.color).toBe(0xf59552);
    expect(embeds[2]?.thumbnail?.url).toBe('https://img.example.test/tier.png');
  });

  it('builds the accessory store embeds behind the button', () => {
    const embeds = buildValorantStoreAccessoryEmbeds(sampleView()).map((embed) => embed.data);
    expect(embeds).toHaveLength(3);
    expect(embeds[0]?.title).toBe('アクセサリーストア');
    expect(embeds[1]?.title).toBe('プライム バディー');
    expect(embeds[1]?.description).toContain('ガンバディ');
    expect(embeds[1]?.description).toContain('2,500 KC');
    // 名前が解決できないアイテムは種別と ID で出す
    expect(embeds[2]?.description).toContain('プレイヤーカード');
    expect(embeds[2]?.description).toContain('card-1');
  });

  it('answers with a notice when the accessory store is unavailable', () => {
    const view = sampleView();
    view.accessory = null;
    const embeds = buildValorantStoreAccessoryEmbeds(view).map((embed) => embed.data);
    expect(embeds).toHaveLength(1);
    expect(embeds[0]?.description).toContain('取得できませんでした');
  });

  it('builds per-item bundle cards behind the button', () => {
    const embeds = buildValorantStoreBundleListEmbeds(sampleView()).map((embed) => embed.data);
    expect(embeds).toHaveLength(2);
    expect(embeds[0]?.title).toBe('プライム バンドル');
    expect(embeds[0]?.description).toContain('7,100 VP');
    expect(embeds[1]?.title).toBe('プライム ガーディアン');
    expect(embeds[1]?.description).toContain('1,775 VP');
  });

  it('answers with a notice when there is no featured bundle', () => {
    const view = sampleView();
    view.featuredBundle = null;
    const embeds = buildValorantStoreBundleListEmbeds(view).map((embed) => embed.data);
    expect(embeds).toHaveLength(1);
    expect(embeds[0]?.description).toContain('フィーチャードバンドルはありません');
  });

  it('builds both buttons only when their targets exist, plus the portal link', () => {
    const rows = buildValorantStoreDailyComponents(sampleView(), 'owner-1');
    expect(rows).toHaveLength(1);
    const buttons = rows[0]!.components.map(
      (button) => button.toJSON() as { custom_id?: string; label?: string; url?: string },
    );
    expect(buttons.map((button) => button.custom_id)).toEqual([
      `${VALORANT_STORE_BUTTON_PREFIX}accessory:owner-1`,
      `${VALORANT_STORE_BUTTON_PREFIX}bundles:owner-1`,
      undefined,
    ]);
    expect(buttons.map((button) => button.label)).toEqual([
      'アクセサリーストアを表示',
      'バンドル一覧を表示',
      'メンバーポータルで確認する',
    ]);
    expect(buttons[2]?.url).toBe(VALORANT_STORE_PORTAL_URL);
    expect(VALORANT_STORE_PORTAL_URL).toBe('https://member.ivrm.jp/games/valorant#store');

    const view = sampleView();
    view.accessory = null;
    view.featuredBundle = null;
    const portalOnly = buildValorantStoreDailyComponents(view, 'owner-1');
    expect(portalOnly).toHaveLength(1);
    const portalButtons = portalOnly[0]!.components.map(
      (button) => button.toJSON() as { label?: string; url?: string },
    );
    expect(portalButtons.map((button) => [button.label, button.url])).toEqual([
      ['メンバーポータルで確認する', VALORANT_STORE_PORTAL_URL],
    ]);
  });

  it('builds the portal-only row for the nightmarket and wallet replies', () => {
    const rows = buildValorantStorePortalComponents();
    expect(rows).toHaveLength(1);
    const buttons = rows[0]!.components.map(
      (button) => button.toJSON() as { label?: string; url?: string },
    );
    expect(buttons.map((button) => [button.label, button.url])).toEqual([
      ['メンバーポータルで確認する', VALORANT_STORE_PORTAL_URL],
    ]);
  });

  it('extracts chroma color labels from both upstream naming styles', () => {
    // 正式名スタイル: 末尾の括弧内から色名だけを取り出す
    expect(
      valorantChromaColorLabel('ノクターナム ブルドッグ Lv.4 （ヴァリアント1 ブラック）'),
    ).toBe('ブラック');
    expect(valorantChromaColorLabel('ソヴリン フレンジー （ヴァリアント3 グリーン）')).toBe(
      'グリーン',
    );
    // 色名のみのスタイル: そのまま使う
    expect(valorantChromaColorLabel('ブルー')).toBe('ブルー');
    expect(valorantChromaColorLabel('レッド')).toBe('レッド');
    // 取り出せないものは null (位置ラベルにフォールバック)
    expect(valorantChromaColorLabel('ノクターナム ブルドッグ （ヴァリアント2）')).toBeNull();
    expect(valorantChromaColorLabel('ノクターナム ブルドッグ Lv.4')).toBeNull();
    expect(valorantChromaColorLabel(null)).toBeNull();
    expect(valorantChromaColorLabel('')).toBeNull();
  });

  it('labels variant video links with color names only', () => {
    const view = sampleView();
    view.daily.offers[0]!.videos = {
      levels: [
        {
          name: 'プライム ガーディアン',
          videoUrl: 'https://cdn.example.test/lv1.mp4',
        },
      ],
      chromas: [
        {
          name: 'プライム ガーディアン （ヴァリアント1 レッド）',
          videoUrl: 'https://cdn.example.test/chroma-red.mp4',
        },
        { name: null, videoUrl: 'https://cdn.example.test/chroma-none.mp4' },
      ],
    };
    const embeds = buildValorantStoreDailyEmbeds(view).map((embed) => embed.data);
    const fields = Object.fromEntries(
      (embeds[2]?.fields ?? []).map((field) => [field.name, field.value]),
    );
    expect(fields['各ヴァリアントの動画']).toBe(
      '[レッド](https://cdn.example.test/chroma-red.mp4) [ヴァリアント2](https://cdn.example.test/chroma-none.mp4)',
    );
  });

  it('parses store button customIds and rejects others', () => {
    expect(parseValorantStoreButton(`${VALORANT_STORE_BUTTON_PREFIX}accessory:owner-1`)).toEqual({
      action: 'accessory',
      ownerId: 'owner-1',
    });
    expect(parseValorantStoreButton(`${VALORANT_STORE_BUTTON_PREFIX}bundles:owner-1`)).toEqual({
      action: 'bundles',
      ownerId: 'owner-1',
    });
    expect(parseValorantStoreButton('herta:valorant:pick:v1:join:session-1')).toBeNull();
    expect(parseValorantStoreButton(`${VALORANT_STORE_BUTTON_PREFIX}unknown:owner-1`)).toBeNull();
    expect(parseValorantStoreButton(`${VALORANT_STORE_BUTTON_PREFIX}accessory:`)).toBeNull();
  });
});
