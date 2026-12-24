import { describe, expect, it, vi } from 'vitest';
import type { XEmbedProvidersConfig } from './config.js';
import {
  buildOEmbedEmbed,
  buildPlaybackCompanionContent,
  extractOEmbedRefs,
  fetchOEmbed,
  normalizeOEmbed,
  parseOEmbedUrl,
  type FetchLike,
  type OEmbedRef,
} from './oembed.js';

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

describe('parseOEmbedUrl / YouTube', () => {
  it('watch / youtu.be / shorts / music のURLを検出する', () => {
    expect(parseOEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.canonicalUrl).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(parseOEmbedUrl('https://youtu.be/dQw4w9WgXcQ?si=xxxx')?.canonicalUrl).toBe(
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    expect(parseOEmbedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')?.provider).toBe('youtube');
    expect(parseOEmbedUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ')?.provider).toBe(
      'youtube',
    );
    expect(parseOEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s')?.provider).toBe(
      'youtube',
    );
  });

  it('動画以外のYouTube URLや不正なIDは対象外', () => {
    expect(parseOEmbedUrl('https://www.youtube.com/@RickAstleyYT')).toBeNull();
    expect(parseOEmbedUrl('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(parseOEmbedUrl('https://www.youtube.com/playlist?list=PLxxxx')).toBeNull();
    expect(parseOEmbedUrl('https://youtube.example.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it('URL形式 (watch / youtu-be / shorts / live) を判定する', () => {
    expect(parseOEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')?.youtubeUrlForm).toBe(
      'watch',
    );
    expect(parseOEmbedUrl('https://youtu.be/dQw4w9WgXcQ')?.youtubeUrlForm).toBe('youtu-be');
    expect(parseOEmbedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')?.youtubeUrlForm).toBe(
      'shorts',
    );
    expect(parseOEmbedUrl('https://www.youtube.com/live/dQw4w9WgXcQ')?.youtubeUrlForm).toBe('live');
    expect(
      parseOEmbedUrl('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')?.youtubeUrlForm,
    ).toBeNull();
  });
});

describe('buildPlaybackCompanionContent', () => {
  it('shorts / live は watch 形式URLを併記し、watch / youtu.be は併記しない', () => {
    const shorts = parseOEmbedUrl('https://www.youtube.com/shorts/dQw4w9WgXcQ')!;
    expect(buildPlaybackCompanionContent(shorts)).toBe(
      '🎬 https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    const live = parseOEmbedUrl('https://www.youtube.com/live/dQw4w9WgXcQ')!;
    expect(buildPlaybackCompanionContent(live)).toBe(
      '🎬 https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    );
    const watch = parseOEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')!;
    expect(buildPlaybackCompanionContent(watch)).toBeNull();
    const short = parseOEmbedUrl('https://youtu.be/dQw4w9WgXcQ')!;
    expect(buildPlaybackCompanionContent(short)).toBeNull();
    const tiktok = parseOEmbedUrl('https://www.tiktok.com/@scout2015/video/6718335390845095173')!;
    expect(buildPlaybackCompanionContent(tiktok)).toBeNull();
  });
});

describe('parseOEmbedUrl / Spotify', () => {
  it('track / album / playlist / episode / show とロケール接頭辞を検出する', () => {
    const id = '4cOdK2wGLETKBW3PvgPWqT';
    expect(parseOEmbedUrl(`https://open.spotify.com/track/${id}`)?.canonicalUrl).toBe(
      `https://open.spotify.com/track/${id}`,
    );
    expect(parseOEmbedUrl(`https://open.spotify.com/intl-ja/album/${id}?si=xxxx`)).toMatchObject({
      provider: 'spotify',
      canonicalUrl: `https://open.spotify.com/album/${id}`,
    });
    for (const type of ['playlist', 'episode', 'show']) {
      expect(parseOEmbedUrl(`https://open.spotify.com/${type}/${id}`)?.provider).toBe('spotify');
    }
  });

  it('アーティストページや不正なIDは対象外', () => {
    expect(parseOEmbedUrl('https://open.spotify.com/artist/4cOdK2wGLETKBW3PvgPWqT')).toBeNull();
    expect(parseOEmbedUrl('https://open.spotify.com/track/short')).toBeNull();
  });

  it('embed 接頭辞と末尾スラッシュは検出する', () => {
    const id = '4cOdK2wGLETKBW3PvgPWqT';
    expect(parseOEmbedUrl(`https://open.spotify.com/embed/track/${id}`)?.canonicalUrl).toBe(
      `https://open.spotify.com/track/${id}`,
    );
    expect(parseOEmbedUrl(`https://open.spotify.com/track/${id}/`)?.canonicalUrl).toBe(
      `https://open.spotify.com/track/${id}`,
    );
  });

  it('余分なセグメントや種別セグメントの位置違いは対象外', () => {
    const id = '4cOdK2wGLETKBW3PvgPWqT';
    expect(parseOEmbedUrl(`https://open.spotify.com/foo/track/${id}/bar`)).toBeNull();
    expect(parseOEmbedUrl(`https://open.spotify.com/artist/${id}/track/${id}`)).toBeNull();
    expect(parseOEmbedUrl(`https://open.spotify.com/track/${id}/extra`)).toBeNull();
  });
});

describe('parseOEmbedUrl / TikTok', () => {
  it('@user/video/<id> を検出し、著者ヒントを付ける', () => {
    const ref = parseOEmbedUrl('https://www.tiktok.com/@scout2015/video/6718335390845095173');
    expect(ref).toMatchObject({
      provider: 'tiktok',
      canonicalUrl: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
      authorNameHint: '@scout2015',
      authorUrlHint: 'https://www.tiktok.com/@scout2015',
    });
  });

  it('短縮URLや写真投稿は対象外', () => {
    expect(parseOEmbedUrl('https://vm.tiktok.com/ZMeAbCdEf/')).toBeNull();
    expect(
      parseOEmbedUrl('https://www.tiktok.com/@scout2015/photo/6718335390845095173'),
    ).toBeNull();
    expect(parseOEmbedUrl('https://www.tiktok.com/@scout2015')).toBeNull();
  });
});

describe('extractOEmbedRefs', () => {
  it('無効化されたプロバイダは抽出しない', () => {
    const content =
      'https://youtu.be/dQw4w9WgXcQ https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
    const refs = extractOEmbedRefs(content, { ...ALL_PROVIDERS, spotify: false });
    expect(refs.map((ref) => ref.provider)).toEqual(['youtube']);
  });

  it('同一コンテンツは正規化URLで重複排除する', () => {
    const content = 'https://youtu.be/dQw4w9WgXcQ と https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    expect(extractOEmbedRefs(content, ALL_PROVIDERS)).toHaveLength(1);
  });

  it('<URL> と ||URL|| の内側は対象外', () => {
    expect(extractOEmbedRefs('<https://youtu.be/dQw4w9WgXcQ>', ALL_PROVIDERS)).toEqual([]);
    expect(extractOEmbedRefs('||https://youtu.be/dQw4w9WgXcQ||', ALL_PROVIDERS)).toEqual([]);
  });
});

const youtubeRef: OEmbedRef = {
  provider: 'youtube',
  url: 'https://youtu.be/dQw4w9WgXcQ',
  canonicalUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  authorNameHint: null,
  authorUrlHint: null,
  youtubeUrlForm: 'youtu-be',
};

describe('normalizeOEmbed', () => {
  it('YouTube の応答 (全フィールド) を正規化する', () => {
    const data = normalizeOEmbed(
      {
        title: 'Never Gonna Give You Up',
        author_name: 'Rick Astley',
        author_url: 'https://www.youtube.com/@RickAstleyYT',
        thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
        provider_name: 'YouTube',
      },
      youtubeRef,
    );
    expect(data).toMatchObject({
      provider: 'youtube',
      title: 'Never Gonna Give You Up',
      authorName: 'Rick Astley',
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      providerName: 'YouTube',
    });
  });

  it('Spotify の応答 (著者なし) も通す', () => {
    const ref: OEmbedRef = {
      provider: 'spotify',
      url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
      canonicalUrl: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
      authorNameHint: null,
      authorUrlHint: null,
      youtubeUrlForm: null,
    };
    const data = normalizeOEmbed(
      {
        title: 'Never Gonna Give You Up',
        thumbnail_url: 'https://image-cdn-ak.spotifycdn.com/image/example',
        provider_name: 'Spotify',
      },
      ref,
    );
    expect(data).toMatchObject({ title: 'Never Gonna Give You Up', authorName: null });
  });

  it('TikTok の最小応答は著者ヒントで補う', () => {
    const ref = parseOEmbedUrl('https://www.tiktok.com/@scout2015/video/6718335390845095173')!;
    const data = normalizeOEmbed({ provider_name: 'TikTok', type: 'video' }, ref);
    expect(data).toMatchObject({
      title: null,
      authorName: '@scout2015',
      authorUrl: 'https://www.tiktok.com/@scout2015',
      thumbnailUrl: null,
    });
  });

  it('表示できる情報が無ければ null', () => {
    expect(normalizeOEmbed({}, youtubeRef)).toBeNull();
    expect(normalizeOEmbed(null, youtubeRef)).toBeNull();
    expect(normalizeOEmbed('invalid', youtubeRef)).toBeNull();
  });
});

describe('fetchOEmbed', () => {
  it('エンドポイントへ正規化URLを渡して取得する', async () => {
    const fetchFn = vi.fn<FetchLike>(async (url) => {
      expect(url).toContain('https://www.youtube.com/oembed?url=');
      expect(url).toContain(encodeURIComponent('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
      return {
        ok: true,
        status: 200,
        json: async () => ({ title: '動画タイトル', provider_name: 'YouTube' }),
      };
    });
    const data = await fetchOEmbed(youtubeRef, { fetchFn });
    expect(data?.title).toBe('動画タイトル');
  });

  it('HTTPエラー・例外・不正JSONでは null (fail-soft)', async () => {
    const notOk: FetchLike = async () => ({
      ok: false,
      status: 404,
      json: async () => ({}),
    });
    expect(await fetchOEmbed(youtubeRef, { fetchFn: notOk })).toBeNull();

    const throwing: FetchLike = async () => {
      throw new Error('network');
    };
    expect(await fetchOEmbed(youtubeRef, { fetchFn: throwing })).toBeNull();

    const badJson: FetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('invalid json');
      },
    });
    expect(await fetchOEmbed(youtubeRef, { fetchFn: badJson })).toBeNull();
  });

  it('HTTPエラーでは応答本文をキャンセルする', async () => {
    const cancel = vi.fn(async () => {});
    const fetchFn: FetchLike = async () => ({
      ok: false,
      status: 404,
      body: { cancel },
      json: async () => ({}),
    });
    expect(await fetchOEmbed(youtubeRef, { fetchFn })).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});

describe('buildOEmbedEmbed', () => {
  it('プロバイダ色・フッター・サムネイル付きの Embed を組み立てる', () => {
    const embed = buildOEmbedEmbed({
      provider: 'spotify',
      url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
      title: 'Never Gonna Give You Up',
      authorName: null,
      authorUrl: null,
      thumbnailUrl: 'https://image-cdn-ak.spotifycdn.com/image/example',
      providerName: 'Spotify',
    });
    expect(embed).toMatchObject({
      title: 'Never Gonna Give You Up',
      url: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
      color: 0x1db954,
      image: { url: 'https://image-cdn-ak.spotifycdn.com/image/example' },
      footer: { text: 'Spotify' },
    });
    expect(embed.author).toBeUndefined();
  });

  it('著者がある場合は author を付け、色はプロバイダごとに変わる', () => {
    const embed = buildOEmbedEmbed({
      provider: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      title: '動画',
      authorName: 'Rick Astley',
      authorUrl: 'https://www.youtube.com/@RickAstleyYT',
      thumbnailUrl: null,
      providerName: 'YouTube',
    });
    expect(embed.author).toEqual({
      name: 'Rick Astley',
      url: 'https://www.youtube.com/@RickAstleyYT',
    });
    expect(embed.color).toBe(0xff0000);
    expect(embed.image).toBeUndefined();
  });
});
