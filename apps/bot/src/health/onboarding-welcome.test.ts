import { PermissionFlagsBits, type Client } from 'discord.js';
import { describe, expect, it } from 'vitest';
import { normalizeOnboardingConfig } from '../plugins/onboarding.js';
import {
  buildOnboardingWelcomeTestContent,
  findOnboardingWelcomeTestSendReplay,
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
  nonce?: string;
  enforceNonce?: boolean;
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

function fakeTextChannel(
  send: (options: FakeSendOptions) => Promise<{ id: string; attachments?: { size: number } }>,
) {
  return {
    id: CHANNEL_ID,
    name: 'welcome',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    // Discord の Message と同様、返却メッセージの添付は実際に
    // 投稿された内容を反映する (テストが明示しない場合は files から導く)
    send: async (options: FakeSendOptions) => {
      const message = await send(options);
      return {
        id: message.id,
        attachments: message.attachments ?? { size: options.files?.length ?? 0 },
      };
    },
  };
}

/**
 * Discord の nonce 冪等化と応答喪失を模すチャンネル。最初の投稿は
 * メッセージを記録したうえで応答喪失として例外にし、同じ nonce の
 * 再送では新規投稿せず記録済みのメッセージを返す。
 */
function fakeNonceReplayChannel() {
  const postedByNonce = new Map<string, { id: string; attachments: { size: number } }>();
  const calls: FakeSendOptions[] = [];
  let loseNextResponse = true;
  const channel = {
    id: CHANNEL_ID,
    name: 'welcome',
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (options: FakeSendOptions) => {
      calls.push(options);
      const existing = options.nonce ? postedByNonce.get(options.nonce) : undefined;
      if (existing) return existing;
      const message = {
        id: `message-original-${postedByNonce.size + 1}`,
        attachments: { size: options.files?.length ?? 0 },
      };
      if (options.nonce) postedByNonce.set(options.nonce, message);
      if (loseNextResponse) {
        loseNextResponse = false;
        throw new Error('socket hang up');
      }
      return message;
    },
  };
  return { channel, calls };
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
        return { id: 'message-3', attachments: { size: 0 } };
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

  it('同じ requestId で別のチャンネルを指定したら channel_conflict を返し再投稿しない', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-bound' };
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const first = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-channel-1',
    });
    expect(first).toMatchObject({ status: 'sent', messageId: 'message-bound' });
    const conflict = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: '444444444444444444',
      config,
      requestId: 'dedupe-key-channel-1',
    });
    expect(conflict).toEqual({ status: 'channel_conflict' });
    expect(sent).toHaveLength(1);
  });

  it('実行中の requestId に別のチャンネルを指定したら channel_conflict を返す', async () => {
    const sent: FakeSendOptions[] = [];
    let releaseSend: ((value: { id: string }) => void) | undefined;
    const channel = fakeTextChannel((options) => {
      sent.push(options);
      return new Promise<{ id: string }>((resolve) => {
        releaseSend = resolve;
      });
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const firstPromise = sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-channel-2',
    });
    const conflict = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: '444444444444444444',
      config,
      requestId: 'dedupe-key-channel-2',
    });
    expect(conflict).toEqual({ status: 'channel_conflict' });
    releaseSend?.({ id: 'message-bound-inflight' });
    await expect(firstPromise).resolves.toMatchObject({
      status: 'sent',
      messageId: 'message-bound-inflight',
    });
    expect(sent).toHaveLength(1);
  });

  it('requestId がある場合は Discord nonce で冪等化し、リトライでも同じ nonce を使う', async () => {
    const sent: FakeSendOptions[] = [];
    let attempts = 0;
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      attempts += 1;
      // 1回目は POST 後の応答喪失を模して例外にする (結果不明)
      if (attempts === 1) throw new Error('socket hang up');
      return { id: 'message-nonce' };
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const input = { channelId: CHANNEL_ID, config, requestId: 'dedupe-key-nonce-1' };
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, input),
    ).rejects.toThrow('socket hang up');
    const retried = await sendOnboardingWelcomeTestMessage(
      fakeClient({ channel }),
      GUILD_ID,
      input,
    );
    expect(retried).toMatchObject({ status: 'sent', messageId: 'message-nonce' });
    expect(sent).toHaveLength(2);
    expect(sent[0]?.enforceNonce).toBe(true);
    expect(sent[0]?.nonce).toBeDefined();
    expect(sent[0]?.nonce?.length).toBeLessThanOrEqual(25);
    // 同じ nonce で再送されるため、Discord 側で既存メッセージに寄せられる
    expect(sent[1]?.nonce).toBe(sent[0]?.nonce);
    expect(sent[1]?.enforceNonce).toBe(true);
  });

  it('投稿開始後の例外で結果不明になったら、別チャンネルへのリトライは channel_conflict にする', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      throw new Error('socket hang up');
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
        requestId: 'dedupe-key-uncertain-1',
      }),
    ).rejects.toThrow('socket hang up');
    // 結果不明の間は別チャンネルへ付け替えられない (保持結果が無くても束縛が効く)
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: '444444444444444444',
        config,
        requestId: 'dedupe-key-uncertain-1',
      }),
    ).resolves.toEqual({ status: 'channel_conflict' });
    await expect(
      findOnboardingWelcomeTestSendReplay(GUILD_ID, 'dedupe-key-uncertain-1', '444444444444444444'),
    ).resolves.toEqual({ status: 'channel_conflict' });
    // 同チャンネルのリプレイ確認は null (新規送信として nonce に委ねる)
    await expect(
      findOnboardingWelcomeTestSendReplay(GUILD_ID, 'dedupe-key-uncertain-1', CHANNEL_ID),
    ).resolves.toBeNull();
    expect(sent).toHaveLength(1);
  });

  it('投稿前の例外は束縛を作らず、別チャンネルでも再試行できる', async () => {
    const sent: FakeSendOptions[] = [];
    let failPermissions = true;
    const channel = {
      id: CHANNEL_ID,
      name: 'welcome',
      isTextBased: () => true,
      permissionsFor: () => {
        if (failPermissions) throw new Error('permission lookup failed');
        return { has: () => true };
      },
      send: async (options: FakeSendOptions) => {
        sent.push(options);
        return { id: 'message-after-prepost-failure', attachments: { size: 0 } };
      },
    };
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config,
        requestId: 'dedupe-key-prepost-1',
      }),
    ).rejects.toThrow('permission lookup failed');
    failPermissions = false;
    const retried = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: '444444444444444444',
      config,
      requestId: 'dedupe-key-prepost-1',
    });
    expect(retried).toMatchObject({ status: 'sent', messageId: 'message-after-prepost-failure' });
    expect(sent).toHaveLength(1);
  });

  it('nonce リプレイでテキストのみの元メッセージが返ったら、カードを生成しても cardAttached は false', async () => {
    const { channel, calls } = fakeNonceReplayChannel();
    const textOnly = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config: textOnly,
        requestId: 'dedupe-key-replay-card-1',
      }),
    ).rejects.toThrow('socket hang up');
    const withCard = normalizeOnboardingConfig({
      welcomeCardEnabled: true,
      welcomeCardBackgroundPreset: 'sky',
      welcomeCardBackgroundUrl: null,
    });
    const retried = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config: withCard,
      requestId: 'dedupe-key-replay-card-1',
    });
    // リトライはカードを用意したが、Discord が返したのは元のテキストのみのメッセージ
    expect(calls[1]?.files).toHaveLength(1);
    expect(retried).toEqual({
      status: 'sent',
      messageId: 'message-original-1',
      channelId: CHANNEL_ID,
      cardAttached: false,
    });
  });

  it('nonce リプレイでカード付きの元メッセージが返ったら、カード無しでも cardAttached は true', async () => {
    const { channel, calls } = fakeNonceReplayChannel();
    const withCard = normalizeOnboardingConfig({
      welcomeCardEnabled: true,
      welcomeCardBackgroundPreset: 'sky',
      welcomeCardBackgroundUrl: null,
    });
    await expect(
      sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
        channelId: CHANNEL_ID,
        config: withCard,
        requestId: 'dedupe-key-replay-card-2',
      }),
    ).rejects.toThrow('socket hang up');
    const textOnly = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    const retried = await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config: textOnly,
      requestId: 'dedupe-key-replay-card-2',
    });
    expect(calls[1]?.files).toBeUndefined();
    expect(retried).toEqual({
      status: 'sent',
      messageId: 'message-original-1',
      channelId: CHANNEL_ID,
      cardAttached: true,
    });
  });

  it('requestId が無い場合は nonce を付けない', async () => {
    const sent: FakeSendOptions[] = [];
    const channel = fakeTextChannel(async (options) => {
      sent.push(options);
      return { id: 'message-no-nonce' };
    });
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
    });
    expect(sent[0]?.nonce).toBeUndefined();
    expect(sent[0]?.enforceNonce).toBeUndefined();
  });
});

describe('findOnboardingWelcomeTestSendReplay', () => {
  it('送信済みの同一キーは保持した結果を返し、未知のキーは null', async () => {
    const channel = fakeTextChannel(async () => ({ id: 'message-replay' }));
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-replay-1',
    });
    await expect(
      findOnboardingWelcomeTestSendReplay(GUILD_ID, 'dedupe-key-replay-1', CHANNEL_ID),
    ).resolves.toEqual({
      status: 'sent',
      messageId: 'message-replay',
      channelId: CHANNEL_ID,
      cardAttached: false,
    });
    await expect(
      findOnboardingWelcomeTestSendReplay(GUILD_ID, 'dedupe-key-unknown', CHANNEL_ID),
    ).resolves.toBeNull();
  });

  it('保持結果と別のチャンネルなら channel_conflict を返す', async () => {
    const channel = fakeTextChannel(async () => ({ id: 'message-replay-2' }));
    const config = normalizeOnboardingConfig({ welcomeCardEnabled: false });
    await sendOnboardingWelcomeTestMessage(fakeClient({ channel }), GUILD_ID, {
      channelId: CHANNEL_ID,
      config,
      requestId: 'dedupe-key-replay-2',
    });
    await expect(
      findOnboardingWelcomeTestSendReplay(GUILD_ID, 'dedupe-key-replay-2', '444444444444444444'),
    ).resolves.toEqual({ status: 'channel_conflict' });
  });
});
