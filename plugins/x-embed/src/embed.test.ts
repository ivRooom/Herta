import { describe, expect, it } from 'vitest';
import {
  MAX_TOTAL_EMBED_TEXT_LENGTH,
  buildDeleteButtonRow,
  buildFooterText,
  buildReminderChoiceRow,
  buildReminderCustomTimeModal,
  buildSaveButtonRow,
  buildTweetEmbeds,
  buildVideoPlaybackContent,
  buildXEmbedButtonRow,
  buildXEmbedSecondaryButtonRow,
  canDeleteExpansion,
  describeMediaTypes,
  formatCount,
  parseDeleteButtonCustomId,
  parseReminderChoiceCustomId,
  parseReminderModalCustomId,
  parseXEmbedButtonCustomId,
  totalEmbedTextLength,
} from './embed.js';
import type { TweetData, TweetMedia } from './service.js';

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
  language: 'en',
  media: [],
  quote: null,
  source: 'fxtwitter',
};

function photoMedia(index: number): TweetMedia {
  const url = `https://pbs.twimg.com/media/${index}.jpg`;
  return { type: 'photo', imageUrl: url, fileUrl: url, fileSizeBytes: null, renditions: [] };
}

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
    const media = Array.from({ length: 6 }, (_, index) => photoMedia(index));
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

  it('メディアがある場合は Media count/type フィールドを先頭Embedだけに付ける', () => {
    const video: TweetMedia = {
      type: 'video',
      imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
      fileUrl: 'https://video.twimg.com/example.mp4',
      fileSizeBytes: 1000,
      renditions: [],
    };
    const embeds = buildTweetEmbeds({ ...baseTweet, media: [photoMedia(0), photoMedia(1), video] });
    expect(embeds[0]?.fields).toEqual([
      { name: 'Media count', value: '3', inline: true },
      { name: 'Media type', value: 'Image x2, Video x1', inline: true },
    ]);
    expect(embeds[1]?.fields).toBeUndefined();
    expect(embeds[2]?.fields).toBeUndefined();
  });

  it('長文・複数画像でも Embed 配列全体で合計6000文字に収まる', () => {
    const media = Array.from({ length: 4 }, (_, index) => photoMedia(index));
    const embeds = buildTweetEmbeds({
      ...baseTweet,
      text: 'a'.repeat(5000),
      media,
    });
    expect(embeds).toHaveLength(4);
    expect(totalEmbedTextLength(embeds)).toBeLessThanOrEqual(MAX_TOTAL_EMBED_TEXT_LENGTH);
    // 本文は先頭 Embed のみに載り、2枚目以降はテキストを持たない
    expect(embeds[0]?.description).toBeDefined();
    expect(embeds[1]?.description).toBeUndefined();
    expect(embeds[1]?.fields).toBeUndefined();
  });

  it('引用ツイートはインライン表示しない (ボタン経由で表示する)', () => {
    const quoted = {
      ...baseTweet,
      quote: {
        id: '30',
        text: 'quoted text',
        authorName: 'Some One',
        authorScreenName: 'someone',
        url: 'https://x.com/someone/status/30',
        media: [],
      },
    };
    const embeds = buildTweetEmbeds(quoted);
    // 引用内容はフィールドにも本文にも混ざらない
    expect(embeds[0]?.fields).toBeUndefined();
    expect(embeds[0]?.description).toBe('just setting up my twttr');
  });
});

describe('describeMediaTypes', () => {
  it('種別ごとに件数を数える', () => {
    expect(describeMediaTypes([photoMedia(0)])).toBe('Image x1');
    expect(describeMediaTypes([])).toBe('');
  });
});

describe('動画リンク併記', () => {
  it('動画/GIFがある場合だけ o.fixupx リンクを返す (#1279)', () => {
    expect(buildVideoPlaybackContent(baseTweet)).toBeNull();
    expect(buildVideoPlaybackContent({ ...baseTweet, media: [photoMedia(0)] })).toBeNull();
    const video: TweetMedia = {
      type: 'video',
      imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
      fileUrl: 'https://video.twimg.com/example.mp4',
      fileSizeBytes: null,
      renditions: [],
    };
    expect(buildVideoPlaybackContent({ ...baseTweet, media: [video] })).toBe(
      '🎬 https://o.fixupx.com/jack/status/20',
    );
    // GIF (animated_gif は正規化で type='gif') も MP4 配信の動画メディアとして対象に含める
    const gif: TweetMedia = {
      type: 'gif',
      imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
      fileUrl: 'https://video.twimg.com/tweet_video/example.mp4',
      fileSizeBytes: null,
      renditions: [],
    };
    expect(buildVideoPlaybackContent({ ...baseTweet, media: [gif] })).toBe(
      '🎬 https://o.fixupx.com/jack/status/20',
    );
  });
});

describe('ボタン行 (S2)', () => {
  it('削除・翻訳に加え、メディアがある場合だけメディア添付ボタンが付く', () => {
    const withoutMedia = buildXEmbedButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
    });
    expect(withoutMedia.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
    ]);
    const withMedia = buildXEmbedButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: true,
    });
    expect(withMedia.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
      'x-embed:media:333:jack:20',
    ]);
    expect(withMedia.components[1]).toMatchObject({ label: '翻訳', style: 1 });
    expect(withMedia.components[2]).toMatchObject({
      label: 'メディア添付',
      style: 2,
    });
  });

  it('引用ボタンは1行目ではなく2行目 (buildXEmbedSecondaryButtonRow) に付く (#1280)', () => {
    const quote = { screenName: 'someone', tweetId: '30' };
    const mainRow = buildXEmbedButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: true,
      quote,
    });
    // 1行目は常時表示系だけ (引用があっても並びは変わらない)
    expect(mainRow.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
      'x-embed:media:333:jack:20',
    ]);

    const secondary = buildXEmbedSecondaryButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
      quote,
    });
    expect(secondary?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:quote:333:someone:30',
    ]);
    expect(secondary?.components[0]).toMatchObject({ label: '引用元を見る', style: 2 });

    // quote が null / 未指定で通知も無効なら2行目自体が無い
    expect(
      buildXEmbedSecondaryButtonRow({
        originalAuthorId: '333',
        screenName: 'jack',
        tweetId: '20',
        hasMedia: false,
        quote: null,
      }),
    ).toBeNull();
  });

  it('customId を解析できる (不正形式は null)', () => {
    expect(parseXEmbedButtonCustomId('x-embed:delete:333')).toEqual({
      action: 'delete',
      originalAuthorId: '333',
      screenName: null,
      tweetId: null,
      sourceMessageId: null,
    });
    expect(parseXEmbedButtonCustomId('x-embed:translate:333:jack:20')).toEqual({
      action: 'translate',
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      sourceMessageId: null,
    });
    expect(parseXEmbedButtonCustomId('x-embed:media:333:jack:20')?.action).toBe('media');
    // quote の screenName / tweetId は引用元のもの
    expect(parseXEmbedButtonCustomId('x-embed:quote:333:someone:30')).toEqual({
      action: 'quote',
      originalAuthorId: '333',
      screenName: 'someone',
      tweetId: '30',
      sourceMessageId: null,
    });
    expect(parseXEmbedButtonCustomId('x-embed:translate:abc:jack:20')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:translate:333:bad name:20')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:translate:333:jack')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:quote:333:someone')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:quote:333:someone:abc')).toBeNull();
    expect(parseXEmbedButtonCustomId('giveaway:entry:1')).toBeNull();
  });
});

describe('後で通知ボタン (S7)', () => {
  it('有効な場合だけ2行目の末尾に後で通知ボタンが付く (#1280)', () => {
    const enabled = buildXEmbedSecondaryButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
      sourceMessageId: '900',
      enableReminders: true,
    });
    expect(enabled?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:remind:333:jack:20:900',
    ]);
    expect(enabled?.components[0]).toMatchObject({ label: '後で通知', style: 2 });

    // 引用がある場合は引用元を見るの後ろに付く
    const withQuote = buildXEmbedSecondaryButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
      quote: { screenName: 'someone', tweetId: '30' },
      sourceMessageId: '900',
      enableReminders: true,
    });
    expect(withQuote?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:quote:333:someone:30',
      'x-embed:remind:333:jack:20:900',
    ]);

    const disabled = buildXEmbedSecondaryButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
      sourceMessageId: '900',
      enableReminders: false,
    });
    expect(disabled).toBeNull();
  });

  it('後で通知ボタンの customId を解析できる', () => {
    expect(parseXEmbedButtonCustomId('x-embed:remind:333:jack:20:900')).toEqual({
      action: 'remind',
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      sourceMessageId: '900',
    });
    expect(parseXEmbedButtonCustomId('x-embed:remind:333:jack:20')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:remind:333:jack:20:abc')).toBeNull();
  });

  it('時刻選択行とモーダルの customId を解析できる', () => {
    const row = buildReminderChoiceRow('token-1');
    expect(row.components.map((component) => component.custom_id)).toEqual([
      'x-embed:remind-at:1h:token-1',
      'x-embed:remind-at:21:token-1',
      'x-embed:remind-at:custom:token-1',
    ]);
    expect(parseReminderChoiceCustomId('x-embed:remind-at:1h:token-1')).toEqual({
      choice: '1h',
      token: 'token-1',
    });
    expect(parseReminderChoiceCustomId('x-embed:remind-at:21:token-1')?.choice).toBe('21');
    expect(parseReminderChoiceCustomId('x-embed:remind-at:custom:token-1')?.choice).toBe('custom');
    expect(parseReminderChoiceCustomId('x-embed:remind-at:3h:token-1')).toBeNull();
    expect(parseReminderChoiceCustomId('x-embed:remind:333:jack:20:900')).toBeNull();

    const modal = buildReminderCustomTimeModal('token-1');
    expect(modal.custom_id).toBe('x-embed:remind-modal:token-1');
    expect(parseReminderModalCustomId('x-embed:remind-modal:token-1')).toBe('token-1');
    expect(parseReminderModalCustomId('x-embed:remind-at:1h:token-1')).toBeNull();
  });
});

describe('あとで見る保存ボタン (S3)', () => {
  it('保存ボタンだけの行を組み立てる (oEmbed / API 展開用)', () => {
    const row = buildSaveButtonRow({ originalAuthorId: '333', sourceMessageId: '900' });
    expect(row.components).toEqual([
      { type: 2, style: 2, label: 'あとで見る', custom_id: 'x-embed:save:333:900' },
    ]);
  });

  it('X 展開では保存ボタンが1行目の末尾に付く (#1280)', () => {
    const row = buildXEmbedButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: true,
      sourceMessageId: '900',
      showSaveButton: true,
    });
    expect(row.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
      'x-embed:media:333:jack:20',
      'x-embed:save:333:900',
    ]);
    expect(row.components[3]).toMatchObject({ label: 'あとで見る', style: 2 });

    const disabled = buildXEmbedButtonRow({
      originalAuthorId: '333',
      screenName: 'jack',
      tweetId: '20',
      hasMedia: false,
      sourceMessageId: '900',
      showSaveButton: false,
    });
    expect(disabled.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
    ]);
  });

  it('保存ボタンの customId を解析できる', () => {
    expect(parseXEmbedButtonCustomId('x-embed:save:333:900')).toEqual({
      action: 'save',
      originalAuthorId: '333',
      screenName: null,
      tweetId: null,
      sourceMessageId: '900',
    });
    expect(parseXEmbedButtonCustomId('x-embed:save:333')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:save:333:abc')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:save:abc:900')).toBeNull();
    expect(parseXEmbedButtonCustomId('x-embed:save:333:900:extra')).toBeNull();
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
