import { describe, expect, it } from 'vitest';
import {
  buildDeleteButtonRow,
  buildFooterText,
  buildTweetEmbeds,
  canDeleteExpansion,
  formatCount,
  parseDeleteButtonCustomId,
} from './embed.js';
import type { TweetData } from './service.js';

const baseTweet: TweetData = {
  id: '20',
  url: 'https://x.com/jack/status/20',
  text: 'just setting up my twttr',
  authorName: 'jack',
  authorScreenName: 'jack',
  authorAvatarUrl: 'https://pbs.twimg.com/avatar.jpg',
  likes: 324440,
  reposts: 125149,
  replies: 19256,
  views: null,
  createdAtEpochSeconds: 1142974214,
  media: [],
  source: 'fxtwitter',
};

describe('formatCount', () => {
  it('1000未満はそのまま、以上はK/Mへ丸める', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1000)).toBe('1K');
    expect(formatCount(1234)).toBe('1.2K');
    expect(formatCount(324440)).toBe('324.4K');
    expect(formatCount(1_500_000)).toBe('1.5M');
    expect(formatCount(-5)).toBe('0');
  });
});

describe('buildTweetEmbeds', () => {
  it('メディア無しはEmbed1件で著者・本文・フッター・時刻を持つ', () => {
    const embeds = buildTweetEmbeds(baseTweet);
    expect(embeds).toHaveLength(1);
    expect(embeds[0]).toMatchObject({
      author: { name: 'jack (@jack)', url: baseTweet.url, icon_url: baseTweet.authorAvatarUrl },
      description: 'just setting up my twttr',
      url: baseTweet.url,
      color: 0x000000,
      timestamp: '2006-03-21T20:50:14.000Z',
    });
    expect(embeds[0]?.footer.text).toBe('❤️ 324.4K · 🔁 125.1K · 💬 19.3K');
  });

  it('viewsがある場合だけ閲覧数をフッターへ加える', () => {
    expect(buildFooterText(baseTweet)).not.toContain('👁');
    expect(buildFooterText({ ...baseTweet, views: 162378 })).toContain('👁 162.4K');
  });

  it('複数画像は同一URLの複数Embedに分け、最大4枚まで', () => {
    const media = Array.from({ length: 6 }, (_, index) => ({
      type: 'photo' as const,
      imageUrl: `https://pbs.twimg.com/media/${index}.jpg`,
    }));
    const embeds = buildTweetEmbeds({ ...baseTweet, media });
    expect(embeds).toHaveLength(4);
    expect(embeds.every((embed) => embed.url === baseTweet.url)).toBe(true);
    expect(embeds.map((embed) => embed.image?.url)).toEqual([
      'https://pbs.twimg.com/media/0.jpg',
      'https://pbs.twimg.com/media/1.jpg',
      'https://pbs.twimg.com/media/2.jpg',
      'https://pbs.twimg.com/media/3.jpg',
    ]);
  });

  it('長文は4096文字へ切り詰める', () => {
    const embeds = buildTweetEmbeds({ ...baseTweet, text: 'a'.repeat(5000) });
    expect(embeds[0]?.description).toHaveLength(4096);
    expect(embeds[0]?.description?.endsWith('…')).toBe(true);
  });
});

describe('削除ボタン', () => {
  it('customIdに元投稿者IDを埋め込む', () => {
    const row = buildDeleteButtonRow('123456789');
    expect(row.components[0]).toMatchObject({
      type: 2,
      style: 4,
      label: '削除',
      custom_id: 'x-embed:delete:123456789',
    });
    expect(parseDeleteButtonCustomId('x-embed:delete:123456789')).toBe('123456789');
    expect(parseDeleteButtonCustomId('x-embed:delete:abc')).toBeNull();
    expect(parseDeleteButtonCustomId('giveaway:entry:1')).toBeNull();
  });

  it('削除できるのは投稿者本人かメッセージ管理権限者だけ', () => {
    expect(
      canDeleteExpansion({ requesterId: '1', originalAuthorId: '1', canManageMessages: false }),
    ).toBe(true);
    expect(
      canDeleteExpansion({ requesterId: '2', originalAuthorId: '1', canManageMessages: true }),
    ).toBe(true);
    expect(
      canDeleteExpansion({ requesterId: '2', originalAuthorId: '1', canManageMessages: false }),
    ).toBe(false);
  });
});
