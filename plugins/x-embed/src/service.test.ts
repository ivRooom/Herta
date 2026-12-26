import { describe, expect, it, vi } from 'vitest';
import { buildVideoPlaybackUrl } from './embed.js';
import type { TweetRef } from './extract.js';
import {
  fetchTweet,
  isLikelyVideoFileUrl,
  normalizeFxTweet,
  normalizeVxTweet,
  type FetchLike,
} from './service.js';

const ref: TweetRef = {
  tweetId: '20',
  screenName: 'jack',
  url: 'https://x.com/jack/status/20',
};

// 2026-12-18 に実APIで確認した形式のフィクスチャ
const fxTextPayload = {
  code: 200,
  status: {
    id: '20',
    url: 'https://x.com/jack/status/20',
    text: 'just setting up my twttr',
    author: {
      name: 'jack',
      screen_name: 'jack',
      avatar_url: 'https://pbs.twimg.com/profile_images/1661201415899951105/azNjKOSH_200x200.jpg',
    },
    likes: 324440,
    reposts: 125149,
    replies: 19256,
    views: null,
    created_timestamp: 1142974214,
    media: {},
  },
};

const fxPhotoPayload = {
  code: 200,
  status: {
    id: '2133702699040350586',
    url: 'https://x.com/NASAMoonBase/status/2133702699040350586',
    text: 'A new era of lunar exploration',
    author: {
      name: 'NASA Moon Base',
      screen_name: 'NASAMoonBase',
      avatar_url: 'https://pbs.twimg.com/profile_images/example/avatar.jpg',
    },
    likes: 773,
    reposts: 121,
    replies: 14,
    views: 162378,
    created_timestamp: 1797549340,
    media: {
      all: [
        {
          type: 'photo',
          id: '2133696731615223808',
          url: 'https://pbs.twimg.com/media/HZxp32JWYAA6LNu.jpg?name=orig',
          width: 4093,
          height: 2698,
        },
        {
          type: 'photo',
          id: '2133697369703161856',
          url: 'https://pbs.twimg.com/media/HZxqc_NXoAA_LnI.jpg?name=orig',
          width: 2048,
          height: 1152,
        },
      ],
      photos: [
        { type: 'photo', id: '2133696731615223808', url: 'https://pbs.twimg.com/media/a.jpg' },
      ],
    },
  },
};

const vxPhotoPayload = {
  tweetID: '266031293945503744',
  tweetURL: 'https://twitter.com/BarackObama/status/266031293945503744',
  text: 'Four more years. http://t.co/bAJE6Vom',
  user_name: 'Barack Obama',
  user_screen_name: 'BarackObama',
  user_profile_image_url: 'https://pbs.twimg.com/profile_images/example/obama.jpg',
  likes: 800000,
  retweets: 700000,
  replies: 10000,
  date_epoch: 1352249355,
  mediaURLs: ['https://pbs.twimg.com/media/A7EiDWcCYAAZT1D.jpg'],
  media_extended: [
    {
      type: 'image',
      url: 'https://pbs.twimg.com/media/A7EiDWcCYAAZT1D.jpg',
      thumbnail_url: 'https://pbs.twimg.com/media/A7EiDWcCYAAZT1D.jpg',
    },
  ],
  qrt: null,
};

describe('normalizeFxTweet', () => {
  it('テキストツイートを正規化する', () => {
    const tweet = normalizeFxTweet(fxTextPayload, ref);
    expect(tweet).toMatchObject({
      id: '20',
      text: 'just setting up my twttr',
      authorName: 'jack',
      authorScreenName: 'jack',
      likes: 324440,
      reposts: 125149,
      replies: 19256,
      views: null,
      createdAtEpochSeconds: 1142974214,
      media: [],
      source: 'fxtwitter',
    });
  });

  it('複数写真は media.all を優先して全件取り出す', () => {
    const tweet = normalizeFxTweet(fxPhotoPayload, {
      tweetId: '2133702699040350586',
      screenName: 'NASAMoonBase',
      url: 'https://x.com/NASAMoonBase/status/2133702699040350586',
    });
    expect(tweet?.media).toEqual([
      {
        type: 'photo',
        imageUrl: 'https://pbs.twimg.com/media/HZxp32JWYAA6LNu.jpg?name=orig',
        fileUrl: 'https://pbs.twimg.com/media/HZxp32JWYAA6LNu.jpg?name=orig',
        fileSizeBytes: null,
        renditions: [],
      },
      {
        type: 'photo',
        imageUrl: 'https://pbs.twimg.com/media/HZxqc_NXoAA_LnI.jpg?name=orig',
        fileUrl: 'https://pbs.twimg.com/media/HZxqc_NXoAA_LnI.jpg?name=orig',
        fileSizeBytes: null,
        renditions: [],
      },
    ]);
    expect(tweet?.views).toBe(162378);
  });

  it('動画はサムネイルを画像として使い、実ファイルURLと候補を保持する', () => {
    const payload = {
      code: 200,
      status: {
        ...fxTextPayload.status,
        media: {
          all: [
            {
              type: 'video',
              url: 'https://video.twimg.com/example.mp4',
              thumbnail_url: 'https://pbs.twimg.com/media/thumb.jpg',
              filesize: 30_000_000,
              formats: [
                { container: 'mp4', url: 'https://video.twimg.com/low.mp4', size: 5_000_000 },
                { container: 'm3u8', url: 'https://video.twimg.com/pl.m3u8', size: 100 },
              ],
            },
          ],
        },
      },
    };
    expect(normalizeFxTweet(payload, ref)?.media).toEqual([
      {
        type: 'video',
        imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
        fileUrl: 'https://video.twimg.com/example.mp4',
        fileSizeBytes: 30_000_000,
        renditions: [{ url: 'https://video.twimg.com/low.mp4', sizeBytes: 5_000_000 }],
      },
    ]);
  });

  it('言語コードを取り出す', () => {
    const payload = {
      code: 200,
      status: { ...fxTextPayload.status, lang: 'en' },
    };
    expect(normalizeFxTweet(payload, ref)?.language).toBe('en');
    expect(normalizeFxTweet(fxTextPayload, ref)?.language).toBeNull();
  });

  it('引用ツイートを正規化する (tombstone は null)', () => {
    const payload = {
      code: 200,
      status: {
        ...fxTextPayload.status,
        quote: {
          id: '30',
          url: 'https://x.com/someone/status/30',
          text: 'quoted text',
          author: { name: 'Some One', screen_name: 'someone' },
          media: {},
        },
      },
    };
    expect(normalizeFxTweet(payload, ref)?.quote).toEqual({
      id: '30',
      text: 'quoted text',
      authorName: 'Some One',
      authorScreenName: 'someone',
      url: 'https://x.com/someone/status/30',
      media: [],
    });
    const tombstone = {
      code: 200,
      status: { ...fxTextPayload.status, quote: { type: 'tombstone' } },
    };
    expect(normalizeFxTweet(tombstone, ref)?.quote).toBeNull();
  });

  it('code が 200 でない場合は null', () => {
    expect(normalizeFxTweet({ code: 404, status: null }, ref)).toBeNull();
    expect(normalizeFxTweet(null, ref)).toBeNull();
    expect(normalizeFxTweet({ code: 200 }, ref)).toBeNull();
  });
});

describe('normalizeVxTweet', () => {
  it('Vx形式を正規化する (retweets→reposts, date_epoch→createdAt)', () => {
    const tweet = normalizeVxTweet(vxPhotoPayload, {
      tweetId: '266031293945503744',
      screenName: 'BarackObama',
      url: 'https://x.com/BarackObama/status/266031293945503744',
    });
    expect(tweet).toMatchObject({
      id: '266031293945503744',
      text: 'Four more years. http://t.co/bAJE6Vom',
      authorName: 'Barack Obama',
      authorScreenName: 'BarackObama',
      likes: 800000,
      reposts: 700000,
      replies: 10000,
      views: null,
      createdAtEpochSeconds: 1352249355,
      source: 'vxtwitter',
    });
    expect(tweet?.media).toEqual([
      {
        type: 'photo',
        imageUrl: 'https://pbs.twimg.com/media/A7EiDWcCYAAZT1D.jpg',
        fileUrl: 'https://pbs.twimg.com/media/A7EiDWcCYAAZT1D.jpg',
        fileSizeBytes: null,
        renditions: [],
      },
    ]);
  });

  it('Vxの引用 (qrt) を正規化する', () => {
    const payload = {
      ...vxPhotoPayload,
      qrt: {
        tweetID: '30',
        text: 'quoted via vx',
        user_name: 'Some One',
        user_screen_name: 'someone',
        media_extended: [],
      },
      qrtURL: 'https://x.com/someone/status/30',
    };
    const tweet = normalizeVxTweet(payload, ref);
    expect(tweet?.quote).toEqual({
      id: '30',
      text: 'quoted via vx',
      authorName: 'Some One',
      authorScreenName: 'someone',
      url: 'https://x.com/someone/status/30',
      media: [],
    });
  });

  it('tweetIDが無い場合は null', () => {
    expect(normalizeVxTweet({ text: 'x' }, ref)).toBeNull();
    expect(normalizeVxTweet(null, ref)).toBeNull();
  });
});

describe('fetchTweet', () => {
  it('Fx成功時はVxを呼ばない', async () => {
    const fetchFn = vi.fn<FetchLike>(async () => ({
      ok: true,
      status: 200,
      json: async () => fxTextPayload,
    }));
    const tweet = await fetchTweet(ref, { fetchFn });
    expect(tweet?.source).toBe('fxtwitter');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('https://api.fxtwitter.com/2/status/20');
  });

  it('Fx失敗時はVxへフォールバックする', async () => {
    const fetchFn = vi.fn<FetchLike>(async (url: string) => {
      if (url.includes('fxtwitter')) {
        return { ok: false, status: 404, json: async () => ({ code: 404 }) };
      }
      return { ok: true, status: 200, json: async () => vxPhotoPayload };
    });
    const tweet = await fetchTweet(
      {
        tweetId: '266031293945503744',
        screenName: 'BarackObama',
        url: 'https://x.com/BarackObama/status/266031293945503744',
      },
      { fetchFn },
    );
    expect(tweet?.source).toBe('vxtwitter');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[1]?.[0]).toBe(
      'https://api.vxtwitter.com/BarackObama/status/266031293945503744',
    );
  });

  it('FxのHTTPエラーでは応答本文をキャンセルしてからVxへフォールバックする', async () => {
    const cancel = vi.fn(async () => {});
    const fetchFn = vi.fn<FetchLike>(async (url: string) => {
      if (url.includes('fxtwitter')) {
        return { ok: false, status: 404, body: { cancel }, json: async () => ({ code: 404 }) };
      }
      return { ok: true, status: 200, json: async () => vxPhotoPayload };
    });
    const tweet = await fetchTweet(ref, { fetchFn });
    expect(tweet?.source).toBe('vxtwitter');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('両方失敗したら null (例外を投げない)', async () => {
    const fetchFn = vi.fn<FetchLike>(async () => {
      throw new Error('network down');
    });
    await expect(fetchTweet(ref, { fetchFn })).resolves.toBeNull();
  });
});

describe('isLikelyVideoFileUrl', () => {
  it('video.twimg.com のURLを通す', () => {
    expect(
      isLikelyVideoFileUrl('https://video.twimg.com/ext_tw_video/123/pu/vid/1280x720/example.mp4'),
    ).toBe(true);
  });

  it('video.twimg.com のサブドメインを通す', () => {
    expect(isLikelyVideoFileUrl('https://cdn.video.twimg.com/example.mp4')).toBe(true);
  });

  it('video.twimg.com を接尾辞に持つ別ホストを弾く', () => {
    expect(isLikelyVideoFileUrl('https://video.twimg.com.evil.example/x.mp4')).toBe(false);
  });

  it('パスに video.twimg.com を含む別ホストを弾く', () => {
    expect(isLikelyVideoFileUrl('https://evil.example/video.twimg.com/x.mp4')).toBe(false);
  });

  it('クエリに video.twimg.com を含む別ホストを弾く', () => {
    expect(isLikelyVideoFileUrl('https://evil.example/?video.twimg.com')).toBe(false);
  });

  it('twimg.com でも video 以外のホストは弾く', () => {
    expect(isLikelyVideoFileUrl('https://pbs.twimg.com/media/example.jpg')).toBe(false);
  });

  it('URLとして解釈できない文字列は弾く (fail-closed)', () => {
    expect(isLikelyVideoFileUrl('video.twimg.com/x.mp4')).toBe(false);
    expect(isLikelyVideoFileUrl('')).toBe(false);
  });

  it('Vx正規化でも悪性ホストの動画URLは fileUrl に採用しない', () => {
    const payload = {
      ...vxPhotoPayload,
      media_extended: [
        {
          type: 'video',
          url: 'https://video.twimg.com.evil.example/x.mp4',
          thumbnail_url: 'https://pbs.twimg.com/media/thumb.jpg',
        },
      ],
    };
    const tweet = normalizeVxTweet(payload, {
      tweetId: '266031293945503744',
      screenName: 'BarackObama',
      url: 'https://x.com/BarackObama/status/266031293945503744',
    });
    expect(tweet?.media[0]?.type).toBe('video');
    expect(tweet?.media[0]?.fileUrl).toBeNull();
  });

  it("Vx の type:'gif' も GIF として正規化し、再生URLが組み立てられる", () => {
    const payload = {
      ...vxPhotoPayload,
      media_extended: [
        {
          type: 'gif',
          url: 'https://video.twimg.com/tweet_video/example.mp4',
          thumbnail_url: 'https://pbs.twimg.com/media/thumb.jpg',
        },
      ],
    };
    const tweet = normalizeVxTweet(payload, {
      tweetId: '266031293945503744',
      screenName: 'BarackObama',
      url: 'https://x.com/BarackObama/status/266031293945503744',
    });
    expect(tweet?.media[0]?.type).toBe('gif');
    expect(tweet?.media[0]?.fileUrl).toBe('https://video.twimg.com/tweet_video/example.mp4');
    expect(tweet && buildVideoPlaybackUrl(tweet)).toBe(
      'https://o.fixupx.com/BarackObama/status/266031293945503744',
    );
  });
});
