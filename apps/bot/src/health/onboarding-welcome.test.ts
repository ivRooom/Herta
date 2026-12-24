import { PermissionFlagsBits, type Client } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { normalizeOnboardingConfig } from '../plugins/onboarding.js';
import {
  buildOnboardingWelcomeTestContent,
  parseOnboardingWelcomeTestSendInput,
  sendOnboardingWelcomeTestMessage,
  toOnboardingWelcomeChannelItems,
  WELCOME_TEST_DUMMY_USERNAME,
  type OnboardingWelcomeChannelCandidate,
} from './onboarding-welcome.js';

const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';

describe('parseOnboardingWelcomeTestSendInput', () => {
  it('channelId を受け付ける', () => {
    expect(parseOnboardingWelcomeTestSendInput({ channelId: CHANNEL_ID })).toEqual({
      channelId: CHANNEL_ID,
    });
  });

  it('requestId があれば一緒に受け付ける', () => {
    expect(
      parseOnboardingWelcomeTestSendInput({ channelId: CHANNEL_ID, requestId: 'retry-key-123' }),
    ).toEqual({ channelId: CHANNEL_ID, requestId: 'retry-key-123' });
  });

  it('不正な入力は null', () => {
    expect(parseOnboardingWelcomeTestSendInput(null)).toBeNull();
    expect(parseOnboardingWelcomeTestSendInput({})).toBeNull();
    expect(parseOnboardingWelcomeTestSendInput({ channelId: 123 })).toBeNull();
    expect(parseOnboardingWelcomeTestSendInput({ channelId: 'abc' })).toBeNull();
    expect(parseOnboardingWelcomeTestSendInput({ channelId: '' })).toBeNull();
    expect(
      parseOnboardingWelcomeTestSendInput({ channelId: CHANNEL_ID, requestId: 'bad key!' }),
    ).toBeNull();
    expect(
      parseOnboardingWelcomeTestSendInput({ channelId: CHANNEL_ID, requestId: 42 }),
    ).toBeNull();
  });
});

describe('buildOnboardingWelcomeTestContent', () => {
  it('先頭に【テスト送信】が付き、実メンションを作らずダミー表示名へ置換する', () => {
    const config = normalizeOnboardingConfig({
      welcomeMessage: '{user} ようこそ {server} へ！ {username} さん、{memberCount}人目です',
    });
    const content = buildOnboardingWelcomeTestContent(config, {
      serverName: 'テストサーバー',
      memberCount: 42,
    });
    expect(content.startsWith('【テスト送信】')).toBe(true);
    expect(content).not.toContain('<@');
    expect(content).not.toContain('{user}');
    expect(content).toContain(
      `${WELCOME_TEST_DUMMY_USERNAME} ようこそ テストサーバー へ！ ${WELCOME_TEST_DUMMY_USERNAME} さん、42人目です`,
    );
  });
});

describe('toOnboardingWelcomeChannelItems', () => {
  const base: OnboardingWelcomeChannelCandidate = {
    id: '1',
    name: 'general',
    kind: 'text',
    position: 0,
    viewable: true,
    sendable: true,
  };

  it('閲覧・投稿できるテキスト系だけを位置順に返す', () => {
    const items = toOnboardingWelcomeChannelItems([
      { ...base, id: '3', name: 'voice', kind: 'other', position: 0 },
      { ...base, id: '2', name: 'news', kind: 'announcement', position: 2 },
      { ...base, id: '1', name: 'general', kind: 'text', position: 1 },
      { ...base, id: '4', name: 'hidden', viewable: false, position: 0 },
      { ...base, id: '5', name: 'readonly', sendable: false, position: 0 },
    ]);
    expect(items).toEqual([
      { id: '1', name: 'general' },
      { id: '2', name: 'news' },
    ]);
  });
});

interface FakeSendOptions {
  content: string;
  allowedMentions: { parse: [] };
  files?: { attachment: Buffer; name: string }[];
}

function fakeClient(options: { channel: unknown | null; guildless?: boolean }): Client {
  const guild = {
    id: GUILD_ID,
    name: 'テストサーバー',
    memberCount: 42,
    members: { me: { id: 'bot-user' }, fetchMe: async () => ({ id: 'bot-user' }) },
    channels: {
      fetch: async (channelId?: string) => {
        if (channelId === undefined) return new Map();
        return options.channel;
      },
    },
  };
  return {
    guilds: {
      cache: { get: (_guildId: string) => (options.guildless ? undefined : guild) },
    },
  } as unknown as Client;
}

function fakeTextChannel(send: (options: FakeSendOptions) => Promise<{ id: string }>) {
  return {
    id: CHANNEL_ID,
    name: 'welcome',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send,
  };
}

describe('sendOnboardingWelcomeTestMessage', () => {
  it('Guild がキャッシュに無ければ guild_not_found', async () => {
    const config = normalizeOnboardingConfig({});
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel: null, guildless: true }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
      }),
    ).resolves.toEqual({ status: 'guild_not_found' });
  });

  it('チャンネルが取得できなければ channel_not_sendable', async () => {
    const config = normalizeOnboardingConfig({});
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel: null }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
      }),
    ).resolves.toEqual({ status: 'channel_not_sendable' });
  });

  it('プラグインが無効なら plugin_not_enabled', async () => {
    const config = normalizeOnboardingConfig({ enabled: false });
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel: null }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
      }),
    ).resolves.toEqual({ status: 'plugin_not_enabled' });
  });

  it('カード無効時はテキストのみで投稿し、メンションを許可しない', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-1' };
    });
    const config = normalizeOnboardingConfig({
      welcomeMessage: '{user} ようこそ！',
      welcomeCardEnabled: false,
    });
    const result = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
    });
    expect(result).toEqual({
      status: 'sent',
      messageId: 'message-1',
      channelId: CHANNEL_ID,
      cardAttached: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.content.startsWith('【テスト送信】')).toBe(true);
    expect(sent[0]?.content).not.toContain('<@');
    expect(sent[0]?.allowedMentions).toEqual({ parse: [] });
    expect(sent[0]?.files).toBeUndefined();
  });

  it('カード有効時はカード画像を添付して投稿する', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-2' };
    });
    const config = normalizeOnboardingConfig({
      welcomeMessage: '{username} さん、ようこそ！',
      welcomeCardEnabled: true,
      welcomeCardBackgroundPreset: 'sky',
      welcomeCardBackgroundUrl: null,
    });
    const result = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
    });
    expect(result).toMatchObject({ status: 'sent', messageId: 'message-2', cardAttached: true });
    expect(sent[0]?.files).toHaveLength(1);
    expect(sent[0]?.files?.[0]?.name).toBe('welcome-card.png');
    expect(sent[0]?.files?.[0]?.attachment.length).toBeGreaterThan(0);
  });

  it('AttachFiles 権限が無いチャンネルではカードを付けずテキストのみで投稿する', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = {
      id: CHANNEL_ID,
      name: 'welcome',
      isTextBased: () => true,
      permissionsFor: () => ({
        has: (permission: unknown) => {
          const flags = Array.isArray(permission) ? permission : [permission];
          return !flags.includes(PermissionFlagsBits.AttachFiles);
        },
      }),
      send: async (options: FakeSendOptions) => {
        sent.push(options);
        return { id: 'message-3' };
      },
    };
    const config = normalizeOnboardingConfig({
      welcomeMessage: '{username} さん、ようこそ！',
      welcomeCardEnabled: true,
      welcomeCardBackgroundPreset: 'sky',
      welcomeCardBackgroundUrl: null,
    });
    const result = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
    });
    expect(result).toEqual({
      status: 'sent',
      messageId: 'message-3',
      channelId: CHANNEL_ID,
      cardAttached: false,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.files).toBeUndefined();
  });

  it('送信期限を過ぎていたら投稿せず deadline_exceeded を返す', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-4' };
    });
    const config = normalizeOnboardingConfig({});
    const result = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      deadlineAt: Date.now() - 1,
    });
    expect(result).toEqual({ status: 'deadline_exceeded' });
    expect(sent).toHaveLength(0);
  });

  it('同じ requestId の再送は投稿せず、保持した結果を返す', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-dedup' };
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const input = { channelId: CHANNEL_ID, config, requestId: 'dedupe-key-1' };
    const first = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, input);
    const second = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, input);
    expect(first).toEqual({
      status: 'sent',
      messageId: 'message-dedup',
      channelId: CHANNEL_ID,
      cardAttached: false,
    });
    expect(second).toEqual(first);
    expect(sent).toHaveLength(1);
  });

  it('異なる requestId はそれぞれ送信する', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: `message-${sent.length}` };
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-2a',
    });
    await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-2b',
    });
    expect(sent).toHaveLength(2);
  });

  it('実行中の同じ requestId は同じ送信へ合流する', async () => {
    const sent: FakeSendOptions[] = [];
    let releaseSend: ((value: { id: string }) => void) | undefined;
    const channel = fakeTextChannel((options) => {
      sent.push(options);
      return new Promise<{ id: string }>((resolve) => {
        releaseSend = resolve;
      });
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const input = { channelId: CHANNEL_ID, config, requestId: 'dedupe-key-3' };
    const firstPromise = sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, input);
    const secondPromise = sendOnboardingWelcomeTestMessage(
      fakeClient({ channel }),
      GUILD_ID,
      input,
    );
    // 2件目が合流した時点で送信はまだ1回だけ
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toHaveLength(1);
    releaseSend?.({ id: 'message-inflight' });
    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ status: 'sent', messageId: 'message-inflight' });
    expect(sent).toHaveLength(1);
  });

  it('送信関数が例外を投げたら伝播する (server 側で 503 に倒す)', async () => {
    const channel = fakeTextChannel(async () => {
      throw new Error('discord down');
    });
    const config = normalizeOnboardingConfig({});
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
      }),
    ).rejects.toThrow('discord down');
  });
});
