import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { XEmbedProvidersConfig } from './config.js';
import {
  buildApiEmbed,
  extractApiRefs,
  fetchApiData,
  normalizeBoothItem,
  normalizeBoothOpenGraph,
  normalizeGitHubIssue,
  normalizeGitHubPull,
  normalizeGitHubRepo,
  normalizeNicovideoThumb,
  normalizePixivIllust,
  normalizePixivOpenGraph,
  normalizeSteamApp,
  parseApiUrl,
  parseOpenGraphTags,
  stripHtml,
  resetApiProviderCache,
  type ApiFetchLike,
  type ApiFetchResponseLike,
  type ApiRef,
} from './providers.js';

const ALL_PROVIDERS: XEmbedProvidersConfig = {
  youtube: true,
  spotify: true,
  tiktok: true,
  github: true,
  steam: true,
  nicovideo: true,
  booth: true,
  pixiv: true,
};

beforeEach(() => {
  resetApiProviderCache();
});

describe('parseApiUrl / GitHub', () => {
  it('リポジトリ / Issue / PR のURLを検出する', () => {
    expect(parseApiUrl('https://github.com/ivRooom/Herta')).toMatchObject({
      provider: 'github',
      kind: 'repo',
      owner: 'ivRooom',
      repo: 'Herta',
      canonicalUrl: 'https://github.com/ivrooom/herta',
    });
    expect(parseApiUrl('https://github.com/ivRooom/Herta/issues/1187')).toMatchObject({
      provider: 'github',
      kind: 'issue',
      number: 1187,
      canonicalUrl: 'https://github.com/ivrooom/herta/issues/1187',
    });
    expect(parseApiUrl('https://github.com/ivRooom/Herta/pull/1193')).toMatchObject({
      provider: 'github',
      kind: 'pull',
      number: 1193,
    });
    expect(parseApiUrl('https://github.com/ivRooom/Herta.git')).toMatchObject({
      kind: 'repo',
      repo: 'Herta',
    });
    expect(parseApiUrl('https://github.com/ivRooom/Herta/pull/1193/files')).toBeNull();
  });

  it('プロフィール・予約パス・コンテンツ単位でないURLは対象外', () => {
    expect(parseApiUrl('https://github.com/ivRooom')).toBeNull();
    expect(parseApiUrl('https://github.com/settings/profile')).toBeNull();
    expect(parseApiUrl('https://github.com/explore')).toBeNull();
    expect(parseApiUrl('https://github.com/ivRooom/Herta/blob/main/README.md')).toBeNull();
    expect(parseApiUrl('https://github.com/ivRooom/Herta/issues')).toBeNull();
    expect(parseApiUrl('https://gist.github.com/user/0123456789abcdef')).toBeNull();
    expect(parseApiUrl('https://github.example.com/ivRooom/Herta')).toBeNull();
  });

  it('actions 組織のリポジトリは対象にする (予約パスではない)', () => {
    expect(parseApiUrl('https://github.com/actions/checkout')).toMatchObject({
      provider: 'github',
      kind: 'repo',
      owner: 'actions',
      repo: 'checkout',
    });
    expect(parseApiUrl('https://github.com/actions/checkout/issues/12')).toMatchObject({
      kind: 'issue',
      number: 12,
    });
  });

  it('canonicalUrl は小文字化し、owner/repo/url の表記は保持する', () => {
    expect(parseApiUrl('https://github.com/Microsoft/TypeScript')).toMatchObject({
      owner: 'Microsoft',
      repo: 'TypeScript',
      url: 'https://github.com/Microsoft/TypeScript',
      canonicalUrl: 'https://github.com/microsoft/typescript',
    });
  });
});

describe('parseApiUrl / Steam', () => {
  it('app ページのURLを検出する (スラッグ付き・クエリ付き含む)', () => {
    expect(parseApiUrl('https://store.steampowered.com/app/1245620/ELDEN_RING/')).toMatchObject({
      provider: 'steam',
      appId: 1245620,
      canonicalUrl: 'https://store.steampowered.com/app/1245620/',
    });
    expect(parseApiUrl('https://store.steampowered.com/app/730?l=japanese')).toMatchObject({
      provider: 'steam',
      appId: 730,
    });
  });

  it('app 以外のストアURLは対象外', () => {
    expect(parseApiUrl('https://store.steampowered.com/bundle/123/example/')).toBeNull();
    expect(parseApiUrl('https://store.steampowered.com/sub/123/')).toBeNull();
    expect(parseApiUrl('https://store.steampowered.com/app/abc/')).toBeNull();
    expect(parseApiUrl('https://store.steampowered.com/')).toBeNull();
  });
});

describe('parseApiUrl / ニコニコ動画', () => {
  it('watch URL と nico.ms 短縮URLを検出する', () => {
    expect(parseApiUrl('https://www.nicovideo.jp/watch/sm9')).toMatchObject({
      provider: 'nicovideo',
      videoId: 'sm9',
      canonicalUrl: 'https://www.nicovideo.jp/watch/sm9',
    });
    expect(parseApiUrl('https://nico.ms/sm9')).toMatchObject({
      provider: 'nicovideo',
      videoId: 'sm9',
    });
    expect(parseApiUrl('https://www.nicovideo.jp/watch/12345678')).toMatchObject({
      videoId: '12345678',
    });
    expect(parseApiUrl('https://www.nicovideo.jp/watch/sm9?from=10')).toMatchObject({
      videoId: 'sm9',
    });
  });

  it('生放送やマイリストなど動画以外は対象外', () => {
    expect(parseApiUrl('https://www.nicovideo.jp/watch/lv123456789')).toBeNull();
    expect(parseApiUrl('https://www.nicovideo.jp/mylist/12345')).toBeNull();
    expect(parseApiUrl('https://www.nicovideo.jp/user/4')).toBeNull();
    expect(parseApiUrl('https://nico.ms/')).toBeNull();
  });
});

describe('parseApiUrl / Booth', () => {
  it('ロケール付きURLとショップサブドメインURLを検出する', () => {
    expect(parseApiUrl('https://booth.pm/ja/items/7668331')).toMatchObject({
      provider: 'booth',
      itemId: 7668331,
      canonicalUrl: 'https://booth.pm/ja/items/7668331',
    });
    expect(parseApiUrl('https://booth.pm/en/items/7668331')).toMatchObject({
      provider: 'booth',
      itemId: 7668331,
    });
    expect(parseApiUrl('https://example.booth.pm/items/7668331')).toMatchObject({
      provider: 'booth',
      itemId: 7668331,
      url: 'https://example.booth.pm/items/7668331',
      canonicalUrl: 'https://booth.pm/ja/items/7668331',
    });
    expect(parseApiUrl('https://booth.pm/ja/items/7668331?from=shop')).toMatchObject({
      itemId: 7668331,
    });
  });

  it('商品ページ以外のURLは対象外', () => {
    // ロケール無しの booth.pm/items/<id> は実在しない (2026-12-21 実測で 404)
    expect(parseApiUrl('https://booth.pm/items/7668331')).toBeNull();
    expect(parseApiUrl('https://booth.pm/ja/items/abc')).toBeNull();
    expect(parseApiUrl('https://booth.pm/ja/browse/%E6%BC%AB%E7%94%BB')).toBeNull();
    expect(parseApiUrl('https://example.booth.pm/items/7668331/wish_list')).toBeNull();
    expect(parseApiUrl('https://example.booth.pm/')).toBeNull();
    expect(parseApiUrl('https://booth.example.com/ja/items/7668331')).toBeNull();
  });
});

describe('parseApiUrl / Pixiv', () => {
  it('作品URLを検出する (www 有無・言語パス・クエリ付き含む)', () => {
    expect(parseApiUrl('https://www.pixiv.net/artworks/153498190')).toMatchObject({
      provider: 'pixiv',
      illustId: 153498190,
      canonicalUrl: 'https://www.pixiv.net/artworks/153498190',
    });
    expect(parseApiUrl('https://pixiv.net/artworks/153498190')).toMatchObject({
      provider: 'pixiv',
      illustId: 153498190,
      url: 'https://pixiv.net/artworks/153498190',
      canonicalUrl: 'https://www.pixiv.net/artworks/153498190',
    });
    expect(parseApiUrl('https://www.pixiv.net/en/artworks/153498190')).toMatchObject({
      provider: 'pixiv',
      illustId: 153498190,
      canonicalUrl: 'https://www.pixiv.net/artworks/153498190',
    });
    expect(parseApiUrl('https://www.pixiv.net/artworks/153498190?utm_source=x')).toMatchObject({
      illustId: 153498190,
    });
  });

  it('作品ページ以外のURLは対象外', () => {
    expect(parseApiUrl('https://www.pixiv.net/users/743604')).toBeNull();
    expect(parseApiUrl('https://www.pixiv.net/artworks/abc')).toBeNull();
    expect(parseApiUrl('https://www.pixiv.net/artworks/')).toBeNull();
    expect(
      parseApiUrl('https://www.pixiv.net/tags/%E5%B9%BC%E5%85%90%E5%8C%96/artworks'),
    ).toBeNull();
    expect(parseApiUrl('https://www.pixiv.net/artworks/153498190/extra')).toBeNull();
    expect(parseApiUrl('https://pixiv.example.com/artworks/153498190')).toBeNull();
  });
});

describe('extractApiRefs', () => {
  it('無効化されたプロバイダは抽出しない', () => {
    const content =
      'https://github.com/ivRooom/Herta https://store.steampowered.com/app/730/ https://www.nicovideo.jp/watch/sm9';
    const refs = extractApiRefs(content, { ...ALL_PROVIDERS, steam: false });
    expect(refs.map((ref) => ref.provider)).toEqual(['github', 'nicovideo']);
  });

  it('同一コンテンツは正規化URLで重複排除する', () => {
    const content =
      'https://github.com/ivRooom/Herta と https://github.com/ivRooom/Herta?tab=readme 、 https://nico.ms/sm9 と https://www.nicovideo.jp/watch/sm9';
    expect(extractApiRefs(content, ALL_PROVIDERS)).toHaveLength(2);
  });

  it('Booth は providers.booth=false で抽出せず、表記違いは重複排除する', () => {
    const content = 'https://booth.pm/ja/items/7668331 と https://example.booth.pm/items/7668331';
    expect(extractApiRefs(content, ALL_PROVIDERS)).toHaveLength(1);
    expect(extractApiRefs(content, { ...ALL_PROVIDERS, booth: false })).toEqual([]);
  });

  it('Pixiv は providers.pixiv=false で抽出せず、www 有無・言語パス違いは重複排除する', () => {
    const content =
      'https://www.pixiv.net/artworks/153498190 と https://pixiv.net/en/artworks/153498190';
    expect(extractApiRefs(content, ALL_PROVIDERS)).toHaveLength(1);
    expect(extractApiRefs(content, { ...ALL_PROVIDERS, pixiv: false })).toEqual([]);
  });

  it('GitHub は大文字小文字の表記揺れも同一コンテンツとして重複排除する', () => {
    const content =
      'https://github.com/Microsoft/TypeScript と https://github.com/microsoft/typescript';
    const refs = extractApiRefs(content, ALL_PROVIDERS);
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatchObject({
      owner: 'Microsoft',
      repo: 'TypeScript',
      url: 'https://github.com/Microsoft/TypeScript',
    });
  });

  it('<URL> と ||URL|| の内側は対象外', () => {
    expect(extractApiRefs('<https://github.com/ivRooom/Herta>', ALL_PROVIDERS)).toEqual([]);
    expect(extractApiRefs('||https://www.nicovideo.jp/watch/sm9||', ALL_PROVIDERS)).toEqual([]);
  });
});

const githubRepoRef: ApiRef = {
  provider: 'github',
  url: 'https://github.com/ivRooom/Herta',
  canonicalUrl: 'https://github.com/ivRooom/Herta',
  kind: 'repo',
  owner: 'ivRooom',
  repo: 'Herta',
  number: null,
};

describe('normalizeGitHubRepo', () => {
  it('リポジトリ情報を Embed 用に正規化する', () => {
    const data = normalizeGitHubRepo(
      {
        full_name: 'ivRooom/Herta',
        description: 'Discord Bot',
        stargazers_count: 1234,
        forks_count: 56,
        language: 'TypeScript',
        owner: {
          login: 'ivRooom',
          html_url: 'https://github.com/ivRooom',
          avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
        },
      },
      githubRepoRef,
    );
    expect(data).toMatchObject({
      provider: 'github',
      title: 'ivRooom/Herta',
      description: 'Discord Bot',
      authorName: 'ivRooom',
      authorIconUrl: 'https://avatars.githubusercontent.com/u/1?v=4',
      providerName: 'GitHub',
    });
    expect(data?.fields).toEqual([
      { name: '⭐ スター', value: '1,234', inline: true },
      { name: '🍴 フォーク', value: '56', inline: true },
      { name: '言語', value: 'TypeScript', inline: true },
    ]);
  });

  it('不正な応答は null', () => {
    expect(normalizeGitHubRepo(null, githubRepoRef)).toBeNull();
    expect(normalizeGitHubRepo('text', githubRepoRef)).toBeNull();
  });
});

describe('normalizeGitHubIssue / normalizeGitHubPull', () => {
  const issueRef: ApiRef = { ...githubRepoRef, kind: 'issue', number: 1187 };
  const pullRef: ApiRef = { ...githubRepoRef, kind: 'pull', number: 1193 };

  it('Issue はタイトル・状態・著者を正規化し、本文を抜粋する', () => {
    const data = normalizeGitHubIssue(
      {
        title: '不具合の報告',
        body: '再現手順\n\n1. 起動する\n2. 落ちる',
        state: 'open',
        comments: 3,
        created_at: '2026-12-19T08:39:29Z',
        user: {
          login: 'mizzz-ivr',
          html_url: 'https://github.com/mizzz-ivr',
          avatar_url: 'https://avatars.githubusercontent.com/u/2?v=4',
        },
      },
      issueRef,
    );
    expect(data).toMatchObject({
      title: '#1187 不具合の報告',
      description: '再現手順 1. 起動する 2. 落ちる',
      authorName: 'mizzz-ivr',
      timestamp: '2026-12-19T08:39:29Z',
    });
    expect(data?.fields[0]).toEqual({ name: '状態', value: '🟢 Open', inline: true });
  });

  it('PR はマージ状態と変更量を正規化する', () => {
    const data = normalizeGitHubPull(
      {
        title: '機能追加',
        body: null,
        state: 'closed',
        merged_at: '2026-12-20T00:00:00Z',
        draft: false,
        additions: 769,
        deletions: 30,
        changed_files: 12,
        created_at: '2026-12-19T17:00:00Z',
        user: { login: 'mizzz-ivr', html_url: 'https://github.com/mizzz-ivr', avatar_url: null },
      },
      pullRef,
    );
    expect(data).toMatchObject({ title: '#1193 機能追加', description: null });
    expect(data?.fields).toEqual([
      { name: '状態', value: '🟣 Merged', inline: true },
      { name: '変更行', value: '+769 / -30', inline: true },
      { name: '変更ファイル', value: '12', inline: true },
    ]);
  });

  it('タイトルが無い応答は null', () => {
    expect(normalizeGitHubIssue({ state: 'open' }, issueRef)).toBeNull();
    expect(normalizeGitHubPull({}, pullRef)).toBeNull();
  });
});

const steamRef: ApiRef = {
  provider: 'steam',
  url: 'https://store.steampowered.com/app/1245620/ELDEN_RING/',
  canonicalUrl: 'https://store.steampowered.com/app/1245620/',
  appId: 1245620,
};

describe('normalizeSteamApp', () => {
  it('ゲーム情報を正規化する (割引価格・ジャンル・開発元)', () => {
    const data = normalizeSteamApp(
      {
        '1245620': {
          success: true,
          data: {
            name: 'ELDEN RING',
            short_description: 'アクションRPG',
            header_image: 'https://shared.akamai.steamstatic.com/header.jpg',
            is_free: false,
            price_overview: {
              currency: 'JPY',
              final_formatted: '¥ 7,040',
              discount_percent: 20,
            },
            release_date: { coming_soon: false, date: '2022年2月25日' },
            genres: [{ id: '1', description: 'アクション' }],
            developers: ['FromSoftware Inc.'],
          },
        },
      },
      steamRef,
    );
    expect(data).toMatchObject({
      provider: 'steam',
      title: 'ELDEN RING',
      description: 'アクションRPG',
      thumbnailUrl: 'https://shared.akamai.steamstatic.com/header.jpg',
      providerName: 'Steam',
    });
    expect(data?.fields).toEqual([
      { name: '価格', value: '¥ 7,040 (20% OFF)', inline: true },
      { name: '発売日', value: '2022年2月25日', inline: true },
      { name: 'ジャンル', value: 'アクション', inline: true },
      { name: '開発元', value: 'FromSoftware Inc.', inline: true },
    ]);
  });

  it('無料ゲームは価格が「無料」になる', () => {
    const data = normalizeSteamApp(
      { '1245620': { success: true, data: { name: 'Free Game', is_free: true } } },
      steamRef,
    );
    expect(data?.fields).toEqual([{ name: '価格', value: '無料', inline: true }]);
  });

  it('success=false や該当アプリ無しは null', () => {
    expect(normalizeSteamApp({ '1245620': { success: false } }, steamRef)).toBeNull();
    expect(normalizeSteamApp({}, steamRef)).toBeNull();
    expect(normalizeSteamApp(null, steamRef)).toBeNull();
  });
});

const nicoRef: ApiRef = {
  provider: 'nicovideo',
  url: 'https://www.nicovideo.jp/watch/sm9',
  canonicalUrl: 'https://www.nicovideo.jp/watch/sm9',
  videoId: 'sm9',
};

const THUMB_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nicovideo_thumb_response status="ok"><thumb><video_id>sm9</video_id><title>テスト動画 &amp; 本編</title><description>説明&lt;テスト&gt;</description><thumbnail_url>https://nicovideo.cdn.nimg.jp/thumbnails/9/9</thumbnail_url><first_retrieve>2007-03-06T00:33:00+09:00</first_retrieve><length>5:20</length><view_counter>23168170</view_counter><comment_num>5713362</comment_num><mylist_counter>183332</mylist_counter><watch_url>https://www.nicovideo.jp/watch/sm9</watch_url><user_id>4</user_id><user_nickname>中の</user_nickname><user_icon_url>https://img.nicoprofile.nimg.jp/icon.jpg</user_icon_url></thumb></nicovideo_thumb_response>`;

describe('normalizeNicovideoThumb', () => {
  it('getthumbinfo の XML を正規化する (エンティティ復号を含む)', () => {
    const data = normalizeNicovideoThumb(THUMB_XML, nicoRef);
    expect(data).toMatchObject({
      provider: 'nicovideo',
      title: 'テスト動画 & 本編',
      description: '説明<テスト>',
      thumbnailUrl: 'https://nicovideo.cdn.nimg.jp/thumbnails/9/9',
      authorName: '中の',
      authorUrl: 'https://www.nicovideo.jp/user/4',
      authorIconUrl: 'https://img.nicoprofile.nimg.jp/icon.jpg',
      providerName: 'ニコニコ動画',
      timestamp: '2007-03-06T00:33:00+09:00',
    });
    expect(data?.fields).toEqual([
      { name: '▶ 再生数', value: '23,168,170', inline: true },
      { name: '💬 コメント', value: '5,713,362', inline: true },
      { name: '長さ', value: '5:20', inline: true },
    ]);
  });

  it('status=fail の XML は null', () => {
    const failXml =
      '<nicovideo_thumb_response status="fail"><error><code>NOT_FOUND</code></error></nicovideo_thumb_response>';
    expect(normalizeNicovideoThumb(failXml, nicoRef)).toBeNull();
    expect(normalizeNicovideoThumb('', nicoRef)).toBeNull();
  });
});

const boothRef: ApiRef = {
  provider: 'booth',
  url: 'https://booth.pm/ja/items/7668331',
  canonicalUrl: 'https://booth.pm/ja/items/7668331',
  itemId: 7668331,
};

// 2026-12-21 実測の Booth 商品 JSON (商品 7668331) を模した形
const BOOTH_ITEM_JSON = {
  id: 7668331,
  name: 'テスト商品',
  description: '説明文です。\n2行目。',
  price: '¥ 1,200',
  is_sold_out: false,
  is_end_of_sale: false,
  published_at: '2026-11-27T22:09:46.000+09:00',
  wish_lists_count: 117,
  category: { id: 56, name: '漫画・マンガ' },
  images: [
    {
      original: 'https://booth.pximg.net/example/i/7668331/first.jpg',
      resized: 'https://booth.pximg.net/example/72x72.jpg',
    },
    { original: 'https://booth.pximg.net/example/i/7668331/second.jpg', resized: null },
  ],
  shop: {
    name: 'テストショップ',
    url: 'https://example.booth.pm/',
    thumbnail_url: 'https://booth.pximg.net/example/icon.jpg',
  },
};

describe('normalizeBoothItem', () => {
  it('商品 JSON を正規化する', () => {
    const data = normalizeBoothItem(BOOTH_ITEM_JSON, boothRef);
    expect(data).toMatchObject({
      provider: 'booth',
      title: 'テスト商品',
      description: '説明文です。 2行目。',
      authorName: 'テストショップ',
      authorUrl: 'https://example.booth.pm/',
      authorIconUrl: 'https://booth.pximg.net/example/icon.jpg',
      thumbnailUrl: 'https://booth.pximg.net/example/i/7668331/first.jpg',
      providerName: 'BOOTH',
      timestamp: '2026-11-27T22:09:46.000+09:00',
    });
    expect(data?.fields).toEqual([
      { name: '価格', value: '¥ 1,200', inline: true },
      { name: 'カテゴリ', value: '漫画・マンガ', inline: true },
      { name: '♥ ほしいもの', value: '117', inline: true },
    ]);
  });

  it('売り切れと販売終了を状態フィールドで表す', () => {
    const soldOut = normalizeBoothItem({ ...BOOTH_ITEM_JSON, is_sold_out: true }, boothRef);
    expect(soldOut?.fields).toContainEqual({ name: '状態', value: '売り切れ', inline: true });
    const ended = normalizeBoothItem({ ...BOOTH_ITEM_JSON, is_end_of_sale: true }, boothRef);
    expect(ended?.fields).toContainEqual({ name: '状態', value: '販売終了', inline: true });
  });

  it('商品名が無い・形式が違う場合は null', () => {
    expect(normalizeBoothItem({ id: 7668331 }, boothRef)).toBeNull();
    expect(normalizeBoothItem(null, boothRef)).toBeNull();
    expect(normalizeBoothItem('invalid', boothRef)).toBeNull();
  });
});

const BOOTH_OGP_HTML = `<html><head>
<meta charset="utf-8">
<meta property="og:type" content="product">
<meta property="og:title" content="テスト商品 - テストショップ - BOOTH">
<meta content="説明 &amp; 補足" property="og:description">
<meta property="og:image" content="https://booth.pximg.net/example/og.jpg">
<meta name="twitter:card" content="summary_large_image">
</head><body></body></html>`;

describe('parseOpenGraphTags / normalizeBoothOpenGraph', () => {
  it('og:* の meta タグを取り出す (属性順に依存しない・エンティティ復号を含む)', () => {
    const og = parseOpenGraphTags(BOOTH_OGP_HTML);
    expect(og.get('og:title')).toBe('テスト商品 - テストショップ - BOOTH');
    expect(og.get('og:description')).toBe('説明 & 補足');
    expect(og.get('og:image')).toBe('https://booth.pximg.net/example/og.jpg');
    expect(og.has('twitter:card')).toBe(false);
  });

  it('OGP から最小限の表示を作る (末尾の " - BOOTH" を取り除く)', () => {
    const data = normalizeBoothOpenGraph(BOOTH_OGP_HTML, boothRef);
    expect(data).toMatchObject({
      provider: 'booth',
      title: 'テスト商品 - テストショップ',
      description: '説明 & 補足',
      thumbnailUrl: 'https://booth.pximg.net/example/og.jpg',
      providerName: 'BOOTH',
    });
    expect(data?.fields).toEqual([]);
    expect(data?.authorName).toBeNull();
  });

  it('タイトルも画像も無い HTML は null', () => {
    expect(normalizeBoothOpenGraph('<html><head></head></html>', boothRef)).toBeNull();
  });
});

const pixivRef: ApiRef = {
  provider: 'pixiv',
  url: 'https://www.pixiv.net/artworks/153498190',
  canonicalUrl: 'https://www.pixiv.net/artworks/153498190',
  illustId: 153498190,
};

// 2026-12-24 に本番 egress から取得した実応答の形 (抜粋)
const PIXIV_ILLUST_JSON = {
  error: false,
  message: '',
  body: {
    illustId: '153498190',
    illustTitle: '散歩が日課',
    illustComment: '歩いて<b>話してる</b>だけ',
    description: '歩いて話してるだけ',
    illustType: 0,
    createDate: '2026-12-20T20:18:00+00:00',
    xRestrict: 0,
    userId: '743604',
    userName: '幸永',
    pageCount: 2,
    bookmarkCount: 3520,
    likeCount: 3214,
    viewCount: 60576,
    tags: {
      tags: [{ tag: '幼児化' }, { tag: 'カーマ(Fate)' }, { tag: 'Fate/GrandOrder' }],
    },
    urls: {
      thumb: 'https://i.pximg.net/c/250x250_80_a2/img-master/img/example_p0_square1200.jpg',
      regular: 'https://i.pximg.net/img-master/img/example_p0_master1200.jpg',
    },
  },
};

describe('normalizePixivIllust', () => {
  it('ajax 応答を Embed 用に正規化する (サムネイルは埋め込み用画像を使う)', () => {
    const data = normalizePixivIllust(PIXIV_ILLUST_JSON, pixivRef);
    expect(data).toMatchObject({
      provider: 'pixiv',
      title: '散歩が日課',
      description: '歩いて 話してる だけ',
      authorName: '幸永',
      authorUrl: 'https://www.pixiv.net/users/743604',
      authorIconUrl: null,
      thumbnailUrl: 'https://embed.pixiv.net/artwork.php?illust_id=153498190',
      providerName: 'pixiv',
      timestamp: '2026-12-20T20:18:00+00:00',
    });
    expect(data?.fields).toEqual([
      { name: '♥ ブックマーク', value: '3,520', inline: true },
      { name: '👁 閲覧数', value: '60,576', inline: true },
      { name: 'ページ数', value: '2ページ', inline: true },
      { name: 'タグ', value: '幼児化 / カーマ(Fate) / Fate/GrandOrder', inline: false },
    ]);
  });

  it('単一ページ作品ではページ数フィールドを付けない', () => {
    const data = normalizePixivIllust(
      { ...PIXIV_ILLUST_JSON, body: { ...PIXIV_ILLUST_JSON.body, pageCount: 1 } },
      pixivRef,
    );
    expect(data?.fields.map((field) => field.name)).toEqual(['♥ ブックマーク', '👁 閲覧数', 'タグ']);
  });

  it('エラー応答・タイトル欠落・形式違いは null', () => {
    expect(normalizePixivIllust({ error: true, message: '', body: {} }, pixivRef)).toBeNull();
    expect(normalizePixivIllust({ error: false, body: { userName: '誰か' } }, pixivRef)).toBeNull();
    expect(normalizePixivIllust(null, pixivRef)).toBeNull();
    expect(normalizePixivIllust('invalid', pixivRef)).toBeNull();
  });
});

const PIXIV_OGP_HTML = `<html><head>
<meta charset="utf-8">
<meta property="og:type" content="article">
<meta property="og:title" content="#幼児化 散歩が日課 - 幸永のイラスト - pixiv">
<meta property="og:description" content="歩いて話してるだけ">
<meta property="og:image" content="https://embed.pixiv.net/artwork.php?illust_id=153498190&amp;mdate=1797797897">
</head><body></body></html>`;

describe('normalizePixivOpenGraph', () => {
  it('OGP から最小限の表示を作る (末尾の " - pixiv" を取り除く)', () => {
    const data = normalizePixivOpenGraph(PIXIV_OGP_HTML, pixivRef);
    expect(data).toMatchObject({
      provider: 'pixiv',
      title: '#幼児化 散歩が日課 - 幸永のイラスト',
      description: '歩いて話してるだけ',
      thumbnailUrl: 'https://embed.pixiv.net/artwork.php?illust_id=153498190&mdate=1797797897',
      providerName: 'pixiv',
    });
    expect(data?.fields).toEqual([]);
    expect(data?.authorName).toBeNull();
  });

  it('タイトルも画像も無い HTML は null', () => {
    expect(normalizePixivOpenGraph('<html><head></head></html>', pixivRef)).toBeNull();
  });
});

function jsonFetch(payload: unknown, ok = true): ApiFetchLike {
  return vi.fn(async () => ({
    ok,
    status: ok ? 200 : 500,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }));
}

describe('fetchApiData', () => {
  it('GitHub は REST API を叩き、成功結果をキャッシュして再取得しない', async () => {
    const fetchFn = jsonFetch({
      full_name: 'ivRooom/Herta',
      description: null,
      stargazers_count: 1,
      forks_count: 2,
      language: 'TypeScript',
      owner: { login: 'ivRooom', html_url: 'https://github.com/ivRooom', avatar_url: null },
    });
    const first = await fetchApiData(githubRepoRef, { fetchFn, now: () => 1000 });
    expect(first?.title).toBe('ivRooom/Herta');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      'https://api.github.com/repos/ivRooom/Herta',
      expect.objectContaining({
        headers: expect.objectContaining({ Accept: 'application/vnd.github+json' }),
      }),
    );

    const second = await fetchApiData(githubRepoRef, { fetchFn, now: () => 2000 });
    expect(second?.title).toBe('ivRooom/Herta');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('GitHub のキャッシュは TTL を過ぎたら再取得する', async () => {
    const fetchFn = jsonFetch({ full_name: 'ivRooom/Herta', owner: { login: 'ivRooom' } });
    await fetchApiData(githubRepoRef, { fetchFn, now: () => 0 });
    await fetchApiData(githubRepoRef, { fetchFn, now: () => 11 * 60 * 1000 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('失敗はキャッシュせず null を返す (fail-soft)', async () => {
    const fetchFn = jsonFetch({ message: 'API rate limit exceeded' }, false);
    await expect(fetchApiData(githubRepoRef, { fetchFn })).resolves.toBeNull();
    await expect(fetchApiData(githubRepoRef, { fetchFn })).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('非2xx では応答本文をキャンセルしてから null を返す', async () => {
    const cancel = vi.fn(async () => {});
    const fetchFn: ApiFetchLike = vi.fn(async () => ({
      ok: false,
      status: 500,
      body: { cancel },
      json: async () => ({}),
      text: async () => '',
    }));
    await expect(fetchApiData(githubRepoRef, { fetchFn })).resolves.toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('本文キャンセルが失敗しても null を返す (fail-soft)', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async () => ({
      ok: false,
      status: 503,
      body: {
        cancel: async () => {
          throw new Error('cancel failed');
        },
      },
      json: async () => ({}),
      text: async () => '',
    }));
    await expect(fetchApiData(steamRef, { fetchFn })).resolves.toBeNull();
  });

  it('Steam は appdetails を叩く', async () => {
    const fetchFn = jsonFetch({
      '1245620': { success: true, data: { name: 'ELDEN RING', is_free: false } },
    });
    const data = await fetchApiData(steamRef, { fetchFn });
    expect(data?.title).toBe('ELDEN RING');
    expect(fetchFn).toHaveBeenCalledWith(
      'https://store.steampowered.com/api/appdetails?appids=1245620&cc=jp&l=japanese',
      expect.anything(),
    );
  });

  it('ニコニコ動画は getthumbinfo を叩き XML を読む', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => null,
      text: async () => THUMB_XML,
    }));
    const data = await fetchApiData(nicoRef, { fetchFn });
    expect(data?.title).toBe('テスト動画 & 本編');
    expect(fetchFn).toHaveBeenCalledWith(
      'https://ext.nicovideo.jp/api/getthumbinfo/sm9',
      expect.anything(),
    );
  });

  it('Booth は商品 JSON を主系で叩く', async () => {
    const fetchFn = jsonFetch(BOOTH_ITEM_JSON);
    const data = await fetchApiData(boothRef, { fetchFn });
    expect(data?.title).toBe('テスト商品');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      'https://booth.pm/ja/items/7668331.json',
      expect.anything(),
    );
  });

  it('Booth は JSON が失敗したら商品ページの OGP へフォールバックする', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async (url: string): Promise<ApiFetchResponseLike> => {
      if (url.endsWith('.json')) {
        return {
          ok: false,
          status: 404,
          body: { cancel: async () => {} },
          json: async () => ({}),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => BOOTH_OGP_HTML,
      };
    });
    const data = await fetchApiData(boothRef, { fetchFn });
    expect(data?.title).toBe('テスト商品 - テストショップ');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      'https://booth.pm/ja/items/7668331',
      expect.anything(),
    );
  });

  it('Booth は JSON も OGP も失敗したら null (fail-soft)', async () => {
    const fetchFn = jsonFetch({}, false);
    await expect(fetchApiData(boothRef, { fetchFn })).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('Pixiv は ajax API を主系で叩く (User-Agent と Referer を付ける)', async () => {
    const fetchFn = jsonFetch(PIXIV_ILLUST_JSON);
    const data = await fetchApiData(pixivRef, { fetchFn });
    expect(data?.title).toBe('散歩が日課');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith(
      'https://www.pixiv.net/ajax/illust/153498190',
      expect.objectContaining({
        headers: expect.objectContaining({
          Referer: 'https://www.pixiv.net/artworks/153498190',
          'User-Agent': expect.stringContaining('Mozilla/5.0'),
        }),
      }),
    );
  });

  it('Pixiv は ajax が失敗したら作品ページの OGP へフォールバックする', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async (url: string): Promise<ApiFetchResponseLike> => {
      if (url.includes('/ajax/illust/')) {
        return {
          ok: false,
          status: 403,
          body: { cancel: async () => {} },
          json: async () => ({}),
          text: async () => '',
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => PIXIV_OGP_HTML,
      };
    });
    const data = await fetchApiData(pixivRef, { fetchFn });
    expect(data?.title).toBe('#幼児化 散歩が日課 - 幸永のイラスト');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      'https://www.pixiv.net/artworks/153498190',
      expect.objectContaining({
        headers: expect.objectContaining({
          Referer: 'https://www.pixiv.net/artworks/153498190',
        }),
      }),
    );
  });

  it('Pixiv は ajax も OGP も失敗したら null (fail-soft)', async () => {
    const fetchFn = jsonFetch({}, false);
    await expect(fetchApiData(pixivRef, { fetchFn })).resolves.toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('キャッシュヒット時は現在の投稿URLを保持する (#issuecomment 違いの取り違え防止)', async () => {
    const fetchFn = jsonFetch({
      title: 'タイトル',
      state: 'open',
      comments: 3,
      body: null,
      user: { login: 'ivRooom' },
    });
    const firstRef = parseApiUrl('https://github.com/ivRooom/Herta/issues/1187#issuecomment-10');
    const secondRef = parseApiUrl('https://github.com/ivRooom/Herta/issues/1187#issuecomment-20');
    expect(firstRef?.canonicalUrl).toBe(secondRef?.canonicalUrl);
    const first = await fetchApiData(firstRef!, { fetchFn, now: () => 1000 });
    expect(first?.url).toBe('https://github.com/ivRooom/Herta/issues/1187#issuecomment-10');
    const second = await fetchApiData(secondRef!, { fetchFn, now: () => 2000 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(second?.url).toBe('https://github.com/ivRooom/Herta/issues/1187#issuecomment-20');
  });

  it('本文の読み取りが止まってもタイムアウトで打ち切る', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async (_url, init) => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => resolve({}), 2000);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          });
        }),
      text: async () => '',
    }));
    const startedAt = Date.now();
    await expect(fetchApiData(steamRef, { fetchFn, timeoutMs: 30 })).resolves.toBeNull();
    expect(Date.now() - startedAt).toBeLessThan(1000);
  });

  it('fetch が例外を投げても null (fail-soft)', async () => {
    const fetchFn: ApiFetchLike = vi.fn(async () => {
      throw new Error('network');
    });
    await expect(fetchApiData(steamRef, { fetchFn })).resolves.toBeNull();
  });
});

describe('buildApiEmbed', () => {
  it('ある要素だけを Embed に載せる', () => {
    const embed = buildApiEmbed({
      provider: 'steam',
      url: 'https://store.steampowered.com/app/1245620/',
      title: 'ELDEN RING',
      description: null,
      authorName: null,
      authorUrl: null,
      authorIconUrl: null,
      thumbnailUrl: 'https://example.com/header.jpg',
      fields: [{ name: '価格', value: '無料', inline: true }],
      providerName: 'Steam',
      timestamp: null,
    });
    expect(embed).toMatchObject({
      title: 'ELDEN RING',
      color: 0x1b2838,
      image: { url: 'https://example.com/header.jpg' },
      footer: { text: 'Steam' },
    });
    expect(embed.author).toBeUndefined();
    expect(embed.description).toBeUndefined();
  });
});

describe('stripHtml', () => {
  it('タグを半角スペースに置き換える', () => {
    expect(stripHtml('<b>abc</b>def')).toBe(' abc def');
    expect(stripHtml('<p class="x">本文</p>')).toBe(' 本文 ');
    expect(stripHtml('タグ無し')).toBe('タグ無し');
  });

  it('閉じ括弧の無い "<" はそのまま残す', () => {
    expect(stripHtml('a < b')).toBe('a < b');
    expect(stripHtml('a <b')).toBe('a <b');
    expect(stripHtml('<<>')).toBe(' ');
  });

  it('長大・悪性入力でも完了し結果が妥当である', () => {
    const unclosed = '<'.repeat(100_000);
    expect(stripHtml(unclosed)).toBe(unclosed);
    const repeated = '<a'.repeat(50_000);
    expect(stripHtml(repeated)).toBe(repeated);
    const mixed = `<div>${'x'.repeat(50_000)}</div>`;
    expect(stripHtml(mixed)).toBe(` ${'x'.repeat(50_000)} `);
  });
});
