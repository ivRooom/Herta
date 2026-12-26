import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { XEmbedConfig } from './config.js';
import { buildDeleteButtonRow } from './embed.js';
import { xEmbedManifest } from './manifest.js';
import {
  handleXEmbedComponent,
  handleXEmbedMessage,
  MAX_FETCH_ATTEMPTS_PER_MESSAGE,
  resetButtonCooldowns,
  resetPendingReminderSelections,
  type XEmbedDiscordClient,
} from './plugin.js';
import type { OEmbedData } from './oembed.js';
import type { LinkEmbedData } from './providers.js';
import type { SaveLinkInput, SaveLinkResult, SavedLinksApiConfig } from './saved-links.js';
import type { XEmbedReminderPrismaClient, XEmbedReminderStore } from './reminders.js';
import type { TweetData } from './service.js';

type Context = PluginRuntimeContext<XEmbedConfig, XEmbedDiscordClient, XEmbedReminderPrismaClient>;

const tweet: TweetData = {
  id: '20',
  url: 'https://x.com/jack/status/20',
  text: 'just setting up my twttr',
  authorName: 'jack',
  authorScreenName: 'jack',
  authorAvatarUrl: null,
  likes: 1,
  reposts: 2,
  replies: 3,
  views: null,
  createdAtEpochSeconds: 1142974214,
  language: 'en',
  media: [],
  quote: null,
  source: 'fxtwitter',
};

const videoTweet: TweetData = {
  ...tweet,
  media: [
    {
      type: 'video',
      imageUrl: 'https://pbs.twimg.com/media/thumb.jpg',
      fileUrl: 'https://video.twimg.com/example.mp4',
      fileSizeBytes: 1000,
      renditions: [],
    },
  ],
};

const quotedTweet: TweetData = {
  ...tweet,
  quote: {
    id: '30',
    text: 'quoted text',
    authorName: 'Some One',
    authorScreenName: 'someone',
    url: 'https://x.com/someone/status/30',
    media: [],
  },
};

/** 引用元ポストそのもの (ボタン押下時の再取得結果) */
const quoteSourceTweet: TweetData = {
  id: '30',
  url: 'https://x.com/someone/status/30',
  text: 'quoted text',
  authorName: 'Some One',
  authorScreenName: 'someone',
  authorAvatarUrl: null,
  likes: 10,
  reposts: 20,
  replies: 30,
  views: null,
  createdAtEpochSeconds: 1142974214,
  language: 'en',
  media: [],
  quote: null,
  source: 'fxtwitter',
};

beforeEach(() => {
  resetButtonCooldowns();
  resetPendingReminderSelections();
});

function createContext(config: Record<string, unknown> = {}): Context {
  return {
    client: undefined,
    prisma: undefined,
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as Context['logger'],
    guildId: '111',
    config: config as unknown as XEmbedConfig,
    manifest: xEmbedManifest,
  } as unknown as Context;
}

interface TestMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId: string | null;
  system: boolean;
  author: { id: string; bot: boolean };
  suppressEmbeds: ReturnType<typeof vi.fn>;
  reply: ReturnType<typeof vi.fn>;
}

function createMessage(overrides: Partial<TestMessage> = {}): TestMessage {
  return {
    id: '900',
    guildId: '111',
    channelId: '222',
    content: '見て https://x.com/jack/status/20',
    webhookId: null,
    system: false,
    author: { id: '333', bot: false },
    suppressEmbeds: vi.fn(async () => undefined),
    reply: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('handleXEmbedMessage', () => {
  it('URLを検知してEmbed+削除ボタンを返信し、元投稿の埋め込みを抑制する', async () => {
    const message = createMessage();
    const fetchTweet = vi.fn(async () => tweet);
    await handleXEmbedMessage(createContext(), message, { fetchTweet });

    expect(fetchTweet).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      embeds: unknown[];
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.embeds).toHaveLength(1);
    expect(options.components[0]?.components[0]?.custom_id).toBe('x-embed:delete:333');
  });

  it('Bot投稿・URL無し・取得失敗では何もしない', async () => {
    const fetchTweet = vi.fn(async () => tweet);

    const botMessage = createMessage({ author: { id: 'bot-1', bot: true } });
    await handleXEmbedMessage(createContext(), botMessage, { fetchTweet });
    expect(botMessage.reply).not.toHaveBeenCalled();

    const noUrlMessage = createMessage({ content: 'リンクなし' });
    await handleXEmbedMessage(createContext(), noUrlMessage, { fetchTweet });
    expect(noUrlMessage.reply).not.toHaveBeenCalled();

    const failedMessage = createMessage();
    await handleXEmbedMessage(createContext(), failedMessage, {
      fetchTweet: vi.fn(async () => null),
    });
    expect(failedMessage.reply).not.toHaveBeenCalled();
    expect(failedMessage.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('suppressOriginal=false なら抑制しない / enabled=false なら展開しない', async () => {
    const fetchTweet = vi.fn(async () => tweet);

    const noSuppress = createMessage();
    await handleXEmbedMessage(createContext({ suppressOriginal: false }), noSuppress, {
      fetchTweet,
    });
    expect(noSuppress.reply).toHaveBeenCalledTimes(1);
    expect(noSuppress.suppressEmbeds).not.toHaveBeenCalled();

    const disabled = createMessage();
    await handleXEmbedMessage(createContext({ enabled: false }), disabled, { fetchTweet });
    expect(disabled.reply).not.toHaveBeenCalled();
  });

  it('blockedChannelIds のチャンネルでは展開しない', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext({ blockedChannelIds: ['222'] }), message, {
      fetchTweet: vi.fn(async () => tweet),
    });
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('動画ツイートでは o.fixupx リンクを併記し、ボタンは1行目=常時表示系・2行目=後で通知になる', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => videoTweet),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      content?: string;
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.content).toBe('🎬 https://o.fixupx.com/jack/status/20');
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
      'x-embed:media:333:jack:20',
    ]);
    expect(options.components[1]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:remind:333:jack:20:900',
    ]);
  });

  it('enableReminders=false なら後で通知ボタンは付かない', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext({ enableReminders: false }), message, {
      fetchTweet: vi.fn(async () => tweet),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
    ]);
  });

  it('引用ツイートでは引用をインライン表示せず「引用元を見る」ボタンが2行目に付く', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => quotedTweet),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      embeds: Array<{ fields?: unknown[]; description?: string }>;
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    // 引用内容は Embed に混ざらない
    expect(options.embeds[0]?.fields).toBeUndefined();
    expect(options.embeds[0]?.description).toBe('just setting up my twttr');
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
    ]);
    expect(options.components[1]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:quote:333:someone:30',
      'x-embed:remind:333:jack:20:900',
    ]);
  });

  it('showQuotedTweet=false なら引用元を見るボタンは付かない', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext({ showQuotedTweet: false }), message, {
      fetchTweet: vi.fn(async () => quotedTweet),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
    ]);
    expect(options.components[1]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:remind:333:jack:20:900',
    ]);
  });

  it('linkVideoWithFixupx=false なら動画リンクを併記しない', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext({ linkVideoWithFixupx: false }), message, {
      fetchTweet: vi.fn(async () => videoTweet),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as { content?: string };
    expect(options.content).toBeUndefined();
  });

  it('YouTube リンクは oEmbed で展開し、削除ボタンだけが付く (ネイティブ埋め込みは保持する)', async () => {
    const message = createMessage({ content: '見て https://youtu.be/dQw4w9WgXcQ' });
    const oembed: OEmbedData = {
      provider: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: '動画タイトル',
      authorName: 'チャンネル名',
      authorUrl: 'https://www.youtube.com/@example',
      thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
      providerName: 'YouTube',
    };
    const fetchOEmbed = vi.fn(async () => oembed);
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed,
    });
    expect(fetchOEmbed).toHaveBeenCalledTimes(1);
    // YouTube 展開が有効な場合、ネイティブ埋め込み (動画プレイヤー) を保持するため抑制しない
    expect(message.suppressEmbeds).not.toHaveBeenCalled();
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      embeds: Array<{ title?: string; color: number; footer: { text: string } }>;
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.embeds[0]).toMatchObject({
      title: '動画タイトル',
      color: 0xff0000,
      footer: { text: 'YouTube' },
    });
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
    ]);
  });

  it('preserveNativeEmbeds.youtube=false なら YouTube 展開でも元投稿を抑制する', async () => {
    const message = createMessage({ content: '見て https://youtu.be/dQw4w9WgXcQ' });
    await handleXEmbedMessage(
      createContext({ providers: { youtube: true }, preserveNativeEmbeds: { youtube: false } }),
      message,
      {
        fetchTweet: vi.fn(async () => tweet),
        fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
          provider: 'youtube',
          url: 'https://youtu.be/dQw4w9WgXcQ',
          title: '動画',
          authorName: null,
          authorUrl: null,
          thumbnailUrl: null,
          providerName: 'YouTube',
        })),
      },
    );
    expect(message.reply).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
  });

  it('YouTube Shorts は watch 形式URLを併記し、元投稿を抑制しない', async () => {
    const message = createMessage({
      content: '見て https://www.youtube.com/shorts/dQw4w9WgXcQ',
    });
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://www.youtube.com/shorts/dQw4w9WgXcQ',
        title: 'ショート動画',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
    });
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as unknown as { content?: string };
    expect(options.content).toBe('🎬 https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(message.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('YouTube Live も watch 形式URLを併記する', async () => {
    const message = createMessage({ content: 'https://www.youtube.com/live/dQw4w9WgXcQ' });
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://www.youtube.com/live/dQw4w9WgXcQ',
        title: 'ライブ',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as { content?: string };
    expect(options.content).toBe('🎬 https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(message.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('X と YouTube が混在する場合は X の展開成功時に元投稿を抑制する (1回だけ)', async () => {
    const message = createMessage({
      content: 'https://x.com/jack/status/20 https://youtu.be/dQw4w9WgXcQ',
    });
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: '動画',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
    });
    expect(message.reply).toHaveBeenCalledTimes(2);
    expect(message.suppressEmbeds).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
  });

  it('YouTube と GitHub が混在する場合は GitHub の展開成功時に元投稿を抑制する', async () => {
    const message = createMessage({
      content: 'https://youtu.be/dQw4w9WgXcQ https://github.com/ivRooom/Herta',
    });
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: '動画',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
      fetchApiData: vi.fn(async (): Promise<LinkEmbedData> => ({
        provider: 'github',
        url: 'https://github.com/ivRooom/Herta',
        title: 'ivRooom/Herta',
        description: null,
        authorName: null,
        authorUrl: null,
        authorIconUrl: null,
        thumbnailUrl: null,
        fields: [],
        providerName: 'GitHub',
        timestamp: null,
      })),
    });
    expect(message.reply).toHaveBeenCalledTimes(2);
    // YouTube の返信時点では抑制されず、GitHub の返信後に初めて抑制される
    expect(message.reply.mock.invocationCallOrder[1]).toBeLessThan(
      message.suppressEmbeds.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    expect(message.suppressEmbeds).toHaveBeenCalledTimes(1);
  });

  it('TikTok は既定で元投稿を抑制し、preserveNativeEmbeds.tiktok=true で保持する', async () => {
    const tiktokData: OEmbedData = {
      provider: 'tiktok',
      url: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
      title: null,
      authorName: '@scout2015',
      authorUrl: 'https://www.tiktok.com/@scout2015',
      thumbnailUrl: null,
      providerName: 'TikTok',
    };
    const suppressedMessage = createMessage({
      content: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
    });
    await handleXEmbedMessage(createContext(), suppressedMessage, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async () => tiktokData),
    });
    expect(suppressedMessage.suppressEmbeds).toHaveBeenCalledWith(true);

    const preservedMessage = createMessage({
      content: 'https://www.tiktok.com/@scout2015/video/6718335390845095173',
    });
    await handleXEmbedMessage(
      createContext({ preserveNativeEmbeds: { tiktok: true } }),
      preservedMessage,
      {
        fetchTweet: vi.fn(async () => tweet),
        fetchOEmbed: vi.fn(async () => tiktokData),
      },
    );
    expect(preservedMessage.reply).toHaveBeenCalledTimes(1);
    expect(preservedMessage.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('既定設定では YouTube リンクに返信しない (Discord のネイティブ埋め込みに任せる)', async () => {
    for (const content of [
      '見て https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      '見て https://youtu.be/dQw4w9WgXcQ',
      '見て https://www.youtube.com/shorts/dQw4w9WgXcQ',
      '見て https://www.youtube.com/live/dQw4w9WgXcQ',
    ]) {
      const message = createMessage({ content });
      const fetchOEmbed = vi.fn(async () => null);
      await handleXEmbedMessage(createContext(), message, {
        fetchTweet: vi.fn(async () => tweet),
        fetchOEmbed,
      });
      expect(fetchOEmbed).not.toHaveBeenCalled();
      expect(message.reply).not.toHaveBeenCalled();
      expect(message.suppressEmbeds).not.toHaveBeenCalled();
    }
  });

  it('providers で無効化したサービスは展開しない', async () => {
    const message = createMessage({ content: 'https://youtu.be/dQw4w9WgXcQ' });
    const fetchOEmbed = vi.fn(async () => null);
    await handleXEmbedMessage(createContext({ providers: { youtube: false } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed,
    });
    expect(fetchOEmbed).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('GitHub リンクは公開 API で展開し、削除ボタンだけが付く', async () => {
    const message = createMessage({ content: '見て https://github.com/ivRooom/Herta' });
    const apiData: LinkEmbedData = {
      provider: 'github',
      url: 'https://github.com/ivRooom/Herta',
      title: 'ivRooom/Herta',
      description: 'Discord Bot',
      authorName: 'ivRooom',
      authorUrl: 'https://github.com/ivRooom',
      authorIconUrl: null,
      thumbnailUrl: null,
      fields: [{ name: '⭐ スター', value: '1', inline: true }],
      providerName: 'GitHub',
      timestamp: null,
    };
    const fetchApiData = vi.fn(async () => apiData);
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchApiData,
    });
    expect(fetchApiData).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledWith(true);
    expect(message.reply).toHaveBeenCalledTimes(1);
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      embeds: Array<{ title?: string; color: number; footer: { text: string } }>;
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.embeds[0]).toMatchObject({
      title: 'ivRooom/Herta',
      color: 0x24292f,
      footer: { text: 'GitHub' },
    });
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:delete:333',
    ]);
  });

  it('providers で無効化した API サービスは展開しない', async () => {
    const message = createMessage({ content: 'https://github.com/ivRooom/Herta' });
    const fetchApiData = vi.fn(async () => null);
    await handleXEmbedMessage(createContext({ providers: { github: false } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchApiData,
    });
    expect(fetchApiData).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('公開 API の取得失敗では何もしない (fail-soft)', async () => {
    const message = createMessage({
      content: 'https://store.steampowered.com/app/1245620/ELDEN_RING/',
    });
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchApiData: vi.fn(async () => null),
    });
    expect(message.reply).not.toHaveBeenCalled();
    expect(message.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('展開数の上限は oEmbed と公開 API の合算で効く', async () => {
    const message = createMessage({
      content:
        'https://youtu.be/dQw4w9WgXcQ https://github.com/ivRooom/Herta https://www.nicovideo.jp/watch/sm9',
    });
    const fetchApiData = vi.fn(async (): Promise<LinkEmbedData> => ({
      provider: 'github',
      url: 'https://github.com/ivRooom/Herta',
      title: 'ivRooom/Herta',
      description: null,
      authorName: null,
      authorUrl: null,
      authorIconUrl: null,
      thumbnailUrl: null,
      fields: [],
      providerName: 'GitHub',
      timestamp: null,
    }));
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: '動画',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
      fetchApiData,
    });
    // 既定の上限2件: oEmbed 1件 + 公開 API 1件まで (ニコニコは枠不足で取得しない)
    expect(message.reply).toHaveBeenCalledTimes(2);
    expect(fetchApiData).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledTimes(1);
  });

  it('oEmbed の取得失敗では何もしない (fail-soft)', async () => {
    const message = createMessage({
      content: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
    });
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async () => null),
    });
    expect(message.reply).not.toHaveBeenCalled();
    expect(message.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('展開数の上限は X と oEmbed の合算で効く', async () => {
    const message = createMessage({
      content:
        'https://x.com/jack/status/20 https://youtu.be/dQw4w9WgXcQ https://youtu.be/abc123XYZ09',
    });
    const fetchOEmbed = vi.fn(async (): Promise<OEmbedData> => ({
      provider: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: '動画',
      authorName: null,
      authorUrl: null,
      thumbnailUrl: null,
      providerName: 'YouTube',
    }));
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed,
    });
    // 既定の上限2件: X 1件 + oEmbed 1件まで
    expect(message.reply).toHaveBeenCalledTimes(2);
    expect(fetchOEmbed).toHaveBeenCalledTimes(1);
    expect(message.suppressEmbeds).toHaveBeenCalledTimes(1);
  });

  it('取得失敗が続いても試行回数は上限で打ち止めになる', async () => {
    const links = Array.from(
      { length: MAX_FETCH_ATTEMPTS_PER_MESSAGE + 4 },
      (_, index) => `https://x.com/jack/status/${100 + index}`,
    );
    const message = createMessage({ content: links.join(' ') });
    const fetchTweet = vi.fn(async () => null);
    await handleXEmbedMessage(createContext(), message, { fetchTweet });
    expect(fetchTweet).toHaveBeenCalledTimes(MAX_FETCH_ATTEMPTS_PER_MESSAGE);
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('試行回数の上限は X と oEmbed の合算で効く', async () => {
    const xLinks = Array.from(
      { length: MAX_FETCH_ATTEMPTS_PER_MESSAGE },
      (_, index) => `https://x.com/jack/status/${200 + index}`,
    );
    const message = createMessage({
      content: [...xLinks, 'https://youtu.be/dQw4w9WgXcQ'].join(' '),
    });
    const fetchOEmbed = vi.fn(async () => null);
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => null),
      fetchOEmbed,
    });
    // X の失敗で試行枠を使い切るため、後続の oEmbed は取得を試みない
    expect(fetchOEmbed).not.toHaveBeenCalled();
    expect(message.reply).not.toHaveBeenCalled();
  });

  it('reply が失敗した場合は元投稿の埋め込みを抑制しない', async () => {
    const failingReply = vi.fn(async () => {
      throw new Error('reply failed');
    });

    const xMessage = createMessage({ reply: failingReply });
    await handleXEmbedMessage(createContext(), xMessage, {
      fetchTweet: vi.fn(async () => tweet),
    });
    expect(xMessage.suppressEmbeds).not.toHaveBeenCalled();

    const oembedMessage = createMessage({
      content: '見て https://youtu.be/dQw4w9WgXcQ',
      reply: failingReply,
    });
    await handleXEmbedMessage(createContext(), oembedMessage, {
      fetchTweet: vi.fn(async () => tweet),
      fetchOEmbed: vi.fn(async (): Promise<OEmbedData> => ({
        provider: 'youtube',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        title: '動画',
        authorName: null,
        authorUrl: null,
        thumbnailUrl: null,
        providerName: 'YouTube',
      })),
    });
    expect(oembedMessage.suppressEmbeds).not.toHaveBeenCalled();
  });

  it('元投稿の埋め込み抑制は reply の成功後に行う', async () => {
    const message = createMessage();
    await handleXEmbedMessage(createContext(), message, {
      fetchTweet: vi.fn(async () => tweet),
    });
    expect(message.reply.mock.invocationCallOrder[0]).toBeLessThan(
      message.suppressEmbeds.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
  });

  it('1メッセージの展開数は maxEmbedsPerMessage まで', async () => {
    const message = createMessage({
      content: [
        'https://x.com/jack/status/20',
        'https://x.com/jack/status/21',
        'https://x.com/jack/status/22',
      ].join(' '),
    });
    const fetchTweet = vi.fn(async () => tweet);
    await handleXEmbedMessage(createContext(), message, { fetchTweet });
    expect(fetchTweet).toHaveBeenCalledTimes(2);
    expect(message.reply).toHaveBeenCalledTimes(2);
    expect(message.suppressEmbeds).toHaveBeenCalledTimes(1);
  });
});

interface TestInteraction {
  guildId: string | null;
  channelId: string;
  customId: string;
  user: { id: string };
  memberPermissions: { has(permission: bigint): boolean };
  message: {
    channelId: string;
    embeds?: Array<{ url?: string | null; title?: string | null }>;
    delete: ReturnType<typeof vi.fn>;
  };
  deferred?: boolean;
  isButton(): boolean;
  isModalSubmit(): boolean;
  showModal: ReturnType<typeof vi.fn>;
  fields?: { getTextInputValue(id: string): string };
  reply: ReturnType<typeof vi.fn>;
  deferReply: ReturnType<typeof vi.fn>;
  followUp: ReturnType<typeof vi.fn>;
}

function createInteraction(overrides: Partial<TestInteraction> = {}): TestInteraction {
  return {
    guildId: '111',
    channelId: '222',
    customId: 'x-embed:delete:333',
    user: { id: '333' },
    memberPermissions: { has: () => false },
    message: { channelId: '222', delete: vi.fn(async () => undefined) },
    isButton: () => true,
    isModalSubmit: () => false,
    showModal: vi.fn(async () => undefined),
    reply: vi.fn(async () => undefined),
    deferReply: vi.fn(async () => undefined),
    followUp: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('handleXEmbedComponent', () => {
  it('投稿者本人は展開を削除できる', async () => {
    const interaction = createInteraction();
    await handleXEmbedComponent(createContext(), interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('メッセージ管理権限者も削除できる', async () => {
    const interaction = createInteraction({
      user: { id: '444' },
      memberPermissions: { has: (permission: bigint) => permission === 8192n },
    });
    await handleXEmbedComponent(createContext(), interaction);
    expect(interaction.message.delete).toHaveBeenCalledTimes(1);
  });

  it('第三者は削除できず ephemeral で拒否される', async () => {
    const interaction = createInteraction({ user: { id: '555' } });
    await handleXEmbedComponent(createContext(), interaction);
    expect(interaction.message.delete).not.toHaveBeenCalled();
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { flags?: number };
    expect(options.flags).toBe(64);
  });

  it('他Pluginのボタンには反応しない', async () => {
    const interaction = createInteraction({ customId: 'giveaway:entry:123' });
    await handleXEmbedComponent(createContext(), interaction);
    expect(interaction.message.delete).not.toHaveBeenCalled();
    expect(interaction.reply).not.toHaveBeenCalled();
  });

  it('翻訳ボタンは第三者でも押せて、訳文が ephemeral で返る', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:translate:333:jack:20',
      user: { id: '999' },
    });
    const translateText = vi.fn(async () => ({
      translatedText: 'ちょうど twttr を設定したところ',
      detectedLanguage: 'en',
    }));
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => tweet),
      translateText,
    });
    expect(translateText).toHaveBeenCalledWith('just setting up my twttr');
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('ちょうど twttr を設定したところ');
  });

  it('翻訳ボタンはネットワーク処理の前に defer し、defer 済みなら followUp で返す', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:translate:333:jack:20',
      user: { id: '999' },
    });
    interaction.deferReply = vi.fn(async () => {
      interaction.deferred = true;
    });
    const fetchTweet = vi.fn(async () => tweet);
    const translateText = vi.fn(async () => ({
      translatedText: '訳文',
      detectedLanguage: 'en',
    }));
    await handleXEmbedComponent(createContext(), interaction, { fetchTweet, translateText });
    // defer が再取得より先に呼ばれていること
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: 64 });
    expect(interaction.deferReply.mock.invocationCallOrder[0]).toBeLessThan(
      fetchTweet.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER,
    );
    // defer 済みのインタラクションでは reply ではなく followUp で届ける
    expect(interaction.reply).not.toHaveBeenCalled();
    const options = interaction.followUp.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('訳文');
  });

  it('日本語ツイートの翻訳ボタンは翻訳APIを呼ばず、その旨を返す', async () => {
    const interaction = createInteraction({ customId: 'x-embed:translate:333:jack:20' });
    const translateText = vi.fn(async () => ({ translatedText: 'x', detectedLanguage: 'en' }));
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => ({ ...tweet, language: 'ja' })),
      translateText,
    });
    expect(translateText).not.toHaveBeenCalled();
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('日本語です');
  });

  it('翻訳ボタンの連打はクールダウンで抑止される', async () => {
    const translateText = vi.fn(async () => ({
      translatedText: '訳文',
      detectedLanguage: 'en',
    }));
    const dependencies = {
      fetchTweet: vi.fn(async () => tweet),
      translateText,
      now: () => 1_000_000,
    };
    await handleXEmbedComponent(
      createContext(),
      createInteraction({ customId: 'x-embed:translate:333:jack:20' }),
      dependencies,
    );
    const second = createInteraction({ customId: 'x-embed:translate:333:jack:20' });
    await handleXEmbedComponent(createContext(), second, dependencies);
    expect(translateText).toHaveBeenCalledTimes(1);
    const options = second.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('少し時間を空けて');
  });

  it('引用元を見るボタンは第三者でも押せて、引用元が ephemeral で返る', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:quote:333:someone:30',
      user: { id: '999' },
    });
    const fetchTweet = vi.fn(async () => quoteSourceTweet);
    await handleXEmbedComponent(createContext(), interaction, { fetchTweet });
    // customId の引用元参照で再取得する
    expect(fetchTweet).toHaveBeenCalledWith({
      tweetId: '30',
      screenName: 'someone',
      url: 'https://x.com/someone/status/30',
    });
    // ネットワーク処理の前に ephemeral で defer する
    expect(interaction.deferReply).toHaveBeenCalledWith({ flags: 64 });
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as {
      embeds: Array<{ description?: string; author?: { name: string }; footer: { text: string } }>;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.embeds).toHaveLength(1);
    expect(options.embeds[0]).toMatchObject({
      description: 'quoted text',
      author: { name: 'Some One (@someone)' },
    });
    expect(options.embeds[0]?.footer.text).toContain('❤️ 10');
  });

  it('引用元を見るボタンは defer 済みなら followUp で返す', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:quote:333:someone:30',
      user: { id: '999' },
    });
    interaction.deferReply = vi.fn(async () => {
      interaction.deferred = true;
    });
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => quoteSourceTweet),
    });
    expect(interaction.reply).not.toHaveBeenCalled();
    const options = interaction.followUp.mock.calls[0]?.[0] as unknown as {
      embeds: unknown[];
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.embeds).toHaveLength(1);
  });

  it('引用元の取得に失敗したら ephemeral でエラーを返す (fail-soft)', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:quote:333:someone:30',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => null),
    });
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('引用元ポストを取得できませんでした');
  });

  it('引用元を見るボタンの連打はクールダウンで抑止される', async () => {
    const fetchTweet = vi.fn(async () => quoteSourceTweet);
    const dependencies = { fetchTweet, now: () => 1_000_000 };
    await handleXEmbedComponent(
      createContext(),
      createInteraction({ customId: 'x-embed:quote:333:someone:30', user: { id: '999' } }),
      dependencies,
    );
    const second = createInteraction({
      customId: 'x-embed:quote:333:someone:30',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), second, dependencies);
    expect(fetchTweet).toHaveBeenCalledTimes(1);
    const options = second.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('少し時間を空けて');
  });

  it('メディア添付ボタンは投稿者本人が押すとファイルを followUp で投稿する', async () => {
    const interaction = createInteraction({ customId: 'x-embed:media:333:jack:20' });
    const downloadMedia = vi.fn(async () => ({
      status: 'ok' as const,
      file: { attachment: new Uint8Array([1, 2, 3]), name: 'example.mp4', sizeBytes: 3 },
    }));
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => videoTweet),
      downloadMedia,
    });
    expect(interaction.deferReply).toHaveBeenCalledTimes(1);
    const followUpOptions = interaction.followUp.mock.calls[0]?.[0] as unknown as {
      files: Array<{ name: string; attachment: unknown }>;
    };
    expect(followUpOptions.files).toHaveLength(1);
    expect(followUpOptions.files[0]?.name).toBe('example.mp4');
    // discord.js のファイル解決に合わせて Buffer で渡すこと
    expect(Buffer.isBuffer(followUpOptions.files[0]?.attachment)).toBe(true);
  });

  it('defer 済みのメディア添付ボタンで失敗したら followUp で案内する', async () => {
    const interaction = createInteraction({ customId: 'x-embed:media:333:jack:20' });
    interaction.deferReply = vi.fn(async () => {
      interaction.deferred = true;
    });
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => videoTweet),
      downloadMedia: vi.fn(async () => ({ status: 'too-large' as const })),
    });
    expect(interaction.reply).not.toHaveBeenCalled();
    const options = interaction.followUp.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('25MB');
  });

  it('メディア添付ボタンは第三者には許可されない', async () => {
    const interaction = createInteraction({
      customId: 'x-embed:media:333:jack:20',
      user: { id: '999' },
    });
    const downloadMedia = vi.fn(async () => ({ status: 'unavailable' as const }));
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => videoTweet),
      downloadMedia,
    });
    expect(downloadMedia).not.toHaveBeenCalled();
    expect(interaction.followUp).not.toHaveBeenCalled();
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { flags?: number };
    expect(options.flags).toBe(64);
  });

  it('メディアが添付上限超なら ephemeral で案内する', async () => {
    const interaction = createInteraction({ customId: 'x-embed:media:333:jack:20' });
    await handleXEmbedComponent(createContext(), interaction, {
      fetchTweet: vi.fn(async () => videoTweet),
      downloadMedia: vi.fn(async () => ({ status: 'too-large' as const })),
    });
    expect(interaction.followUp).not.toHaveBeenCalled();
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('25MB');
  });
});

describe('後で通知ボタン (S7)', () => {
  // 2026-12-21T00:00:00Z = JST 2026/12/21 09:00
  const NOW = Date.UTC(2026, 11, 21, 0, 0, 0);

  function createReminderStoreFake(created = true) {
    const schedule = vi.fn(async (input: Parameters<XEmbedReminderStore['schedule']>[0]) => ({
      record: {
        id: 'reminder-1',
        guildId: input.guildId,
        userId: input.userId,
        tweetUrl: input.tweetUrl,
        sourceMessageUrl: input.sourceMessageUrl,
        remindAt: input.remindAt,
        status: 'pending',
        notifiedAt: null,
        createdAt: new Date(NOW),
        updatedAt: new Date(NOW),
      },
      created,
    }));
    const store: XEmbedReminderStore = {
      schedule,
      listDue: vi.fn(async () => []),
      claim: vi.fn(async () => true),
      complete: vi.fn(async () => undefined),
    };
    return { store, schedule };
  }

  function baseDependencies(store: XEmbedReminderStore) {
    return {
      reminderStore: store,
      createReminderToken: () => 'token-1',
      now: () => NOW,
    };
  }

  async function pressRemindButton(store: XEmbedReminderStore) {
    const interaction = createInteraction({
      customId: 'x-embed:remind:333:jack:20:900',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), interaction, baseDependencies(store));
    return interaction;
  }

  it('後で通知ボタンで時刻選択が ephemeral で提示される', async () => {
    const { store } = createReminderStoreFake();
    const interaction = await pressRemindButton(store);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
      components: Array<{ components: Array<{ custom_id: string; label: string }> }>;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('DMに届きます');
    expect(options.components[0]?.components.map((component) => component.custom_id)).toEqual([
      'x-embed:remind-at:1h:token-1',
      'x-embed:remind-at:21:token-1',
      'x-embed:remind-at:custom:token-1',
    ]);
    expect(options.components[0]?.components.map((component) => component.label)).toEqual([
      '1時間後',
      '今日21時',
      '日時を指定',
    ]);
  });

  it('「1時間後」を選ぶと now+1時間で登録される', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:1h:token-1',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), choice, baseDependencies(store));
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule.mock.calls[0]?.[0]).toMatchObject({
      guildId: '111',
      userId: '999',
      tweetUrl: 'https://x.com/jack/status/20',
      sourceMessageUrl: 'https://discord.com/channels/111/222/900',
    });
    expect(schedule.mock.calls[0]?.[0].remindAt).toEqual(new Date(NOW + 60 * 60 * 1000));
    const options = choice.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('2026/12/21 10:00');
  });

  it('「今日21時」を選ぶと JST の今日21時で登録される', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:21:token-1',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), choice, baseDependencies(store));
    // JST 2026/12/21 21:00 = 2026-12-21T12:00:00Z
    expect(schedule.mock.calls[0]?.[0].remindAt).toEqual(
      new Date(Date.UTC(2026, 11, 21, 12, 0, 0)),
    );
  });

  it('既存リマインダーがある場合は更新として案内される', async () => {
    const { store } = createReminderStoreFake(false);
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:1h:token-1',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), choice, baseDependencies(store));
    const options = choice.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('更新しました');
  });

  it('「日時を指定」を選ぶとモーダルが開く', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:custom:token-1',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), choice, baseDependencies(store));
    expect(schedule).not.toHaveBeenCalled();
    expect(choice.showModal).toHaveBeenCalledTimes(1);
    const modal = choice.showModal.mock.calls[0]?.[0] as unknown as { custom_id: string };
    expect(modal.custom_id).toBe('x-embed:remind-modal:token-1');
  });

  it('モーダル送信で指定日時が登録される', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const submit = createInteraction({
      customId: 'x-embed:remind-modal:token-1',
      user: { id: '999' },
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => '2026/12/25 21:00' },
    });
    await handleXEmbedComponent(createContext(), submit, baseDependencies(store));
    expect(schedule).toHaveBeenCalledTimes(1);
    // JST 2026/12/25 21:00 = 2026-12-25T12:00:00Z
    expect(schedule.mock.calls[0]?.[0].remindAt).toEqual(
      new Date(Date.UTC(2026, 11, 25, 12, 0, 0)),
    );
  });

  it('モーダルの日時が読み取れない場合はエラーになり登録されない', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const submit = createInteraction({
      customId: 'x-embed:remind-modal:token-1',
      user: { id: '999' },
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => 'あしたのよる' },
    });
    await handleXEmbedComponent(createContext(), submit, baseDependencies(store));
    expect(schedule).not.toHaveBeenCalled();
    const options = submit.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('読み取れませんでした');
  });

  it('期限切れの選択は案内され登録されない', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:1h:token-1',
      user: { id: '999' },
    });
    await handleXEmbedComponent(createContext(), choice, {
      ...baseDependencies(store),
      now: () => NOW + 11 * 60 * 1000,
    });
    expect(schedule).not.toHaveBeenCalled();
    const options = choice.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('期限切れ');
  });

  it('他人の選択は操作できない', async () => {
    const { store, schedule } = createReminderStoreFake();
    await pressRemindButton(store);
    const choice = createInteraction({
      customId: 'x-embed:remind-at:1h:token-1',
      user: { id: '555' },
    });
    await handleXEmbedComponent(createContext(), choice, baseDependencies(store));
    expect(schedule).not.toHaveBeenCalled();
    const options = choice.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('他のユーザー');
  });

  it('enableReminders=false では後で通知ボタンが無効になる', async () => {
    const { store } = createReminderStoreFake();
    const interaction = createInteraction({
      customId: 'x-embed:remind:333:jack:20:900',
      user: { id: '999' },
    });
    await handleXEmbedComponent(
      createContext({ enableReminders: false }),
      interaction,
      baseDependencies(store),
    );
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('現在無効です');
  });
});

describe('あとで見る保存ボタン (S3)', () => {
  const apiConfig: SavedLinksApiConfig = {
    apiBaseUrl: 'https://api.ivrm.jp',
    secret: 'test-secret',
  };

  function saveLinkReturning(result: SaveLinkResult) {
    return vi.fn<(config: SavedLinksApiConfig, input: SaveLinkInput) => Promise<SaveLinkResult>>(
      async () => result,
    );
  }

  it('Bot API の設定がある場合だけ、X 展開の1行目に保存ボタンが付く', async () => {
    const withConfig = createMessage();
    await handleXEmbedMessage(createContext(), withConfig, {
      fetchTweet: vi.fn(async () => tweet),
      savedLinksApiConfig: apiConfig,
    });
    const enabledOptions = withConfig.reply.mock.calls[0]?.[0] as unknown as {
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(enabledOptions.components).toHaveLength(2);
    expect(enabledOptions.components[0]?.components.map((c) => c.custom_id)).toEqual([
      'x-embed:delete:333',
      'x-embed:translate:333:jack:20',
      'x-embed:save:333:900',
    ]);
    expect(
      enabledOptions.components[0]?.components.find((c) => c.custom_id === 'x-embed:save:333:900')
        ?.label,
    ).toBe('あとで見る');
    // 2行目は後で通知だけ
    expect(enabledOptions.components[1]?.components.map((c) => c.custom_id)).toEqual([
      'x-embed:remind:333:jack:20:900',
    ]);

    const withoutConfig = createMessage();
    await handleXEmbedMessage(createContext(), withoutConfig, {
      fetchTweet: vi.fn(async () => tweet),
      savedLinksApiConfig: null,
    });
    const disabledOptions = withoutConfig.reply.mock.calls[0]?.[0] as unknown as {
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(
      disabledOptions.components.flatMap((row) => row.components.map((c) => c.custom_id)),
    ).not.toContain('x-embed:save:333:900');
  });

  it('oEmbed 展開にも保存ボタンが付く', async () => {
    const message = createMessage({ content: '見て https://youtu.be/dQw4w9WgXcQ' });
    const oembed: OEmbedData = {
      provider: 'youtube',
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: '動画タイトル',
      authorName: 'チャンネル名',
      authorUrl: 'https://www.youtube.com/@example',
      thumbnailUrl: null,
      providerName: 'YouTube',
    };
    await handleXEmbedMessage(createContext({ providers: { youtube: true } }), message, {
      fetchOEmbed: vi.fn(async () => oembed),
      savedLinksApiConfig: apiConfig,
    });
    const options = message.reply.mock.calls[0]?.[0] as unknown as {
      components: ReturnType<typeof buildDeleteButtonRow>[];
    };
    expect(options.components).toHaveLength(2);
    expect(options.components[0]?.components.map((c) => c.custom_id)).toEqual([
      'x-embed:delete:333',
    ]);
    expect(options.components[1]?.components.map((c) => c.custom_id)).toEqual([
      'x-embed:save:333:900',
    ]);
  });

  function createSaveInteraction(overrides: Partial<TestInteraction> = {}): TestInteraction {
    return createInteraction({
      customId: 'x-embed:save:333:900',
      user: { id: '999' },
      message: {
        channelId: '222',
        embeds: [{ url: 'https://x.com/jack/status/20', title: null }],
        delete: vi.fn(async () => undefined),
      },
      ...overrides,
    });
  }

  it('第三者が押しても押した本人の ID で保存され、結果が ephemeral で返る', async () => {
    const interaction = createSaveInteraction();
    const saveLink = saveLinkReturning({ status: 'created' });
    await handleXEmbedComponent(createContext(), interaction, {
      savedLinksApiConfig: apiConfig,
      saveLink,
    });
    expect(saveLink).toHaveBeenCalledTimes(1);
    expect(saveLink.mock.calls[0]?.[1]).toEqual({
      discordUserId: '999',
      guildId: '111',
      url: 'https://x.com/jack/status/20',
      title: null,
      channelId: '222',
      messageId: '900',
    });
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as {
      content: string;
      flags?: number;
    };
    expect(options.flags).toBe(64);
    expect(options.content).toContain('あとで見るに保存しました');
  });

  it('Embed にタイトルがあればタイトル付きで保存する (oEmbed 展開)', async () => {
    const interaction = createSaveInteraction({
      message: {
        channelId: '222',
        embeds: [{ url: 'https://youtu.be/dQw4w9WgXcQ', title: '動画タイトル' }],
        delete: vi.fn(async () => undefined),
      },
    });
    const saveLink = saveLinkReturning({ status: 'already_saved' });
    await handleXEmbedComponent(createContext(), interaction, {
      savedLinksApiConfig: apiConfig,
      saveLink,
    });
    expect(saveLink.mock.calls[0]?.[1]).toMatchObject({
      url: 'https://youtu.be/dQw4w9WgXcQ',
      title: '動画タイトル',
    });
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('すでに');
  });

  it('未登録メンバーにはポータル登録の案内が返る', async () => {
    const interaction = createSaveInteraction();
    const saveLink = saveLinkReturning({ status: 'not_registered' });
    await handleXEmbedComponent(createContext(), interaction, {
      savedLinksApiConfig: apiConfig,
      saveLink,
    });
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('アカウントが見つかりませんでした');
  });

  it('Bot API 未設定ではボタン押下時に設定待ちの案内を返し、API は叩かない', async () => {
    const interaction = createSaveInteraction();
    const saveLink = saveLinkReturning({ status: 'created' });
    await handleXEmbedComponent(createContext(), interaction, {
      savedLinksApiConfig: null,
      saveLink,
    });
    expect(saveLink).not.toHaveBeenCalled();
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('現在利用できません');
  });

  it('展開 Embed から URL を読めない場合は保存せず案内する', async () => {
    const interaction = createSaveInteraction({
      message: { channelId: '222', embeds: [], delete: vi.fn(async () => undefined) },
    });
    const saveLink = saveLinkReturning({ status: 'created' });
    await handleXEmbedComponent(createContext(), interaction, {
      savedLinksApiConfig: apiConfig,
      saveLink,
    });
    expect(saveLink).not.toHaveBeenCalled();
    const options = interaction.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('取得できませんでした');
  });

  it('保存ボタンの連打はクールダウンで抑止される', async () => {
    const saveLink = saveLinkReturning({ status: 'created' });
    const dependencies = { savedLinksApiConfig: apiConfig, saveLink };
    await handleXEmbedComponent(createContext(), createSaveInteraction(), dependencies);
    const second = createSaveInteraction();
    await handleXEmbedComponent(createContext(), second, dependencies);
    expect(saveLink).toHaveBeenCalledTimes(1);
    const options = second.reply.mock.calls[0]?.[0] as unknown as { content: string };
    expect(options.content).toContain('少し時間を空けて');
  });
});
