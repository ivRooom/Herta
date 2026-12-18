import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import { describe, expect, it, vi } from 'vitest';
import type { XEmbedConfig } from './config.js';
import { buildDeleteButtonRow } from './embed.js';
import { xEmbedManifest } from './manifest.js';
import { handleXEmbedComponent, handleXEmbedMessage } from './plugin.js';
import type { TweetData } from './service.js';

type Context = PluginRuntimeContext<XEmbedConfig, unknown, unknown>;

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
  media: [],
  source: 'fxtwitter',
};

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
  };
}

interface TestMessage {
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
  customId: string;
  user: { id: string };
  memberPermissions: { has(permission: bigint): boolean };
  message: { delete: ReturnType<typeof vi.fn> };
  isButton(): boolean;
  reply: ReturnType<typeof vi.fn>;
}

function createInteraction(overrides: Partial<TestInteraction> = {}): TestInteraction {
  return {
    guildId: '111',
    customId: 'x-embed:delete:333',
    user: { id: '333' },
    memberPermissions: { has: () => false },
    message: { delete: vi.fn(async () => undefined) },
    isButton: () => true,
    reply: vi.fn(async () => undefined),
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
});
