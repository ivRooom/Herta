import { describe, expect, it } from 'vitest';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Logger } from 'pino';
import { createNewYearSummaryPostOperations } from './new-year-summary-post.js';
import {
  NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
} from './new-year-portal-api.js';
import type {
  NewYearSummaryPostInput,
  NewYearSummaryPostOperations,
} from './new-year-portal-api.js';
import type { ValorantPortalMemberInfo } from './valorant-portal-api.js';

const GUILD_ID = '123456789012345678';
const CHANNEL_ID = NEW_YEAR_SUMMARY_POST_CHANNEL_ID;
const ACTOR_ID = '234567890123456789';
const OTHER_ACTOR_ID = '345678901234567890';

const actor: ValorantPortalMemberInfo = {
  userId: ACTOR_ID,
  displayName: 'アクター',
  isAdmin: true,
};
const otherActor: ValorantPortalMemberInfo = {
  userId: OTHER_ACTOR_ID,
  displayName: '別人',
  isAdmin: true,
};
const logger = { warn: () => undefined } as unknown as Logger;

const ALL_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
];

function postInput(overrides: Partial<NewYearSummaryPostInput> = {}): NewYearSummaryPostInput {
  return {
    channelId: CHANNEL_ID,
    year: 2027,
    idempotencyKey: `new-year-summary:2027:${'a'.repeat(64)}`,
    content: 'あけましておめでとうございます！',
    images: [
      {
        kind: 'cover',
        page: 1,
        filename: 'new-year-2027-cover.png',
        data: Buffer.from('cover-bytes'),
        sha256: 'a'.repeat(64),
      },
      {
        kind: 'board',
        page: 1,
        filename: 'new-year-2027-board-1.png',
        data: Buffer.from('board-bytes'),
        sha256: 'b'.repeat(64),
      },
      {
        kind: 'picks',
        page: 1,
        filename: 'new-year-2027-picks.png',
        data: Buffer.from('picks-bytes'),
        sha256: 'c'.repeat(64),
      },
    ],
    ...overrides,
  };
}

interface SentOptions {
  content: string;
  files: { name?: string }[];
  allowedMentions: { parse: string[] };
}

interface FakeChannel {
  id: string;
  guildId: string;
  type: number;
  isTextBased: () => boolean;
  permissionsFor: () => { has: (permissions?: unknown) => boolean } | null;
  send: (options: SentOptions) => Promise<{ id: string }>;
}

function createFakeChannel(
  overrides: Partial<FakeChannel> = {},
  grantedPermissions: bigint[] = ALL_PERMISSIONS,
): { channel: FakeChannel; sent: SentOptions[] } {
  const sent: SentOptions[] = [];
  const channel: FakeChannel = {
    id: CHANNEL_ID,
    guildId: GUILD_ID,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor: () => ({
      has: (permissions?: unknown) => {
        const required = Array.isArray(permissions) ? permissions : [permissions];
        return required.every((permission) => grantedPermissions.includes(permission as bigint));
      },
    }),
    send: async (options) => {
      sent.push(options);
      return { id: `msg-${sent.length}` };
    },
    ...overrides,
  };
  return { channel, sent };
}

function createFakeClient(channel: FakeChannel | null): {
  guilds: { cache: { get: (guildId: string) => unknown } };
} {
  return {
    guilds: {
      cache: {
        get: (guildId: string) =>
          guildId === GUILD_ID
            ? {
                id: GUILD_ID,
                members: { me: { id: '999999999999999999' } },
                channels: {
                  fetch: async (channelId: string) =>
                    channel && channel.id === channelId ? channel : null,
                },
              }
            : undefined,
      },
    },
  };
}

function createOperations(channel: FakeChannel | null): NewYearSummaryPostOperations {
  return createNewYearSummaryPostOperations({
    client: createFakeClient(channel),
    guildId: GUILD_ID,
    logger,
  });
}

describe('createNewYearSummaryPostOperations', () => {
  it('posts content with all images attached in order, without mentions', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createOperations(channel);
    const outcome = await operations.postSummary(actor, postInput());
    expect(outcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(sent).toHaveLength(1);
    const message = sent[0];
    if (!message) throw new Error('nothing was sent');
    expect(message.content).toBe('あけましておめでとうございます！');
    expect(message.files.map((file) => file.name)).toEqual([
      'new-year-2027-cover.png',
      'new-year-2027-board-1.png',
      'new-year-2027-picks.png',
    ]);
    expect(message.allowedMentions).toEqual({ parse: [] });
  });

  it('does not post twice for the same actor and idempotency key', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createOperations(channel);
    const first = await operations.postSummary(actor, postInput());
    const second = await operations.postSummary(actor, postInput());
    expect(first).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(second).toEqual({ status: 'ok', messageId: 'msg-1', alreadyPosted: true });
    expect(sent).toHaveLength(1);
  });

  it('sends only once when two calls with the same key overlap', async () => {
    const { channel, sent } = createFakeChannel();
    // チャンネル解決をゲートで止め、2件目の呼び出しが1件目の解決前に重なる状況を作る
    let releaseFetch: () => void = () => undefined;
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });
    let fetchCalls = 0;
    const client = {
      guilds: {
        cache: {
          get: (guildId: string) =>
            guildId === GUILD_ID
              ? {
                  id: GUILD_ID,
                  members: { me: { id: '999999999999999999' } },
                  channels: {
                    fetch: async (channelId: string) => {
                      fetchCalls += 1;
                      await fetchGate;
                      return channel.id === channelId ? channel : null;
                    },
                  },
                }
              : undefined,
        },
      },
    };
    const operations = createNewYearSummaryPostOperations({ client, guildId: GUILD_ID, logger });
    const first = operations.postSummary(actor, postInput());
    const second = operations.postSummary(actor, postInput());
    releaseFetch();
    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);
    expect(firstOutcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(secondOutcome).toEqual({ status: 'ok', messageId: 'msg-1' });
    expect(fetchCalls).toBe(1);
    expect(sent).toHaveLength(1);
    // 決着後は posted に残るため、逐次リトライは alreadyPosted で返る
    const third = await operations.postSummary(actor, postInput());
    expect(third).toEqual({ status: 'ok', messageId: 'msg-1', alreadyPosted: true });
    expect(sent).toHaveLength(1);
  });

  it('keeps an overlapped failed send retryable', async () => {
    let attempts = 0;
    const { channel, sent } = createFakeChannel({
      send: async (options) => {
        attempts += 1;
        if (attempts === 1) throw new Error('discord unavailable');
        sent.push(options);
        return { id: 'msg-after-retry' };
      },
    });
    const operations = createOperations(channel);
    const [firstOutcome, secondOutcome] = await Promise.all([
      operations.postSummary(actor, postInput()),
      operations.postSummary(actor, postInput()),
    ]);
    // 重なった2件は同じ試行を共有するため、送信試行は1回だけで両方とも失敗が返る
    expect(firstOutcome).toEqual({ status: 'unavailable' });
    expect(secondOutcome).toEqual({ status: 'unavailable' });
    expect(attempts).toBe(1);
    // 失敗は posted に残らず予約も外れるため、同じキーで再試行できる
    const retry = await operations.postSummary(actor, postInput());
    expect(retry).toEqual({ status: 'ok', messageId: 'msg-after-retry' });
    expect(attempts).toBe(2);
  });

  it('namespaces idempotency by actor', async () => {
    const { channel, sent } = createFakeChannel();
    const operations = createOperations(channel);
    await operations.postSummary(actor, postInput());
    const other = await operations.postSummary(otherActor, postInput());
    expect(other).toEqual({ status: 'ok', messageId: 'msg-2' });
    expect(sent).toHaveLength(2);
  });

  it('fails closed when AttachFiles is missing (no image-less fallback)', async () => {
    const { channel, sent } = createFakeChannel(
      {},
      ALL_PERMISSIONS.filter((permission) => permission !== PermissionFlagsBits.AttachFiles),
    );
    const operations = createOperations(channel);
    const outcome = await operations.postSummary(actor, postInput());
    expect(outcome).toEqual({ status: 'channel_not_postable' });
    expect(sent).toHaveLength(0);
  });

  it('rejects channels outside the guild', async () => {
    const { channel, sent } = createFakeChannel({ guildId: '999999999999999999' });
    const operations = createOperations(channel);
    const outcome = await operations.postSummary(actor, postInput());
    expect(outcome).toEqual({ status: 'channel_not_found' });
    expect(sent).toHaveLength(0);
  });

  it('does not record the idempotency key when sending fails, so a retry can succeed', async () => {
    let attempts = 0;
    const { channel, sent } = createFakeChannel({
      send: async (options) => {
        attempts += 1;
        if (attempts === 1) throw new Error('discord unavailable');
        sent.push(options);
        return { id: 'msg-retry' };
      },
    });
    const operations = createOperations(channel);
    const first = await operations.postSummary(actor, postInput());
    expect(first).toEqual({ status: 'unavailable' });
    const retry = await operations.postSummary(actor, postInput());
    expect(retry).toEqual({ status: 'ok', messageId: 'msg-retry' });
    expect(attempts).toBe(2);
  });

  it('returns unavailable when the guild is not in the client cache', async () => {
    const operations = createNewYearSummaryPostOperations({
      client: createFakeClient(null),
      guildId: '111111111111111111',
      logger,
    });
    const outcome = await operations.postSummary(actor, postInput());
    expect(outcome).toEqual({ status: 'unavailable' });
  });

  it('keeps test and production idempotency namespaces separate (S5c)', async () => {
    const TEST_CHANNEL_ID = NEW_YEAR_SUMMARY_TEST_CHANNEL_ID;
    const prod = createFakeChannel();
    const testChannel = createFakeChannel({ id: TEST_CHANNEL_ID });
    const channels = new Map([
      [prod.channel.id, prod.channel],
      [testChannel.channel.id, testChannel.channel],
    ]);
    const client = {
      guilds: {
        cache: {
          get: (guildId: string) =>
            guildId === GUILD_ID
              ? {
                  id: GUILD_ID,
                  members: { me: { id: '999999999999999999' } },
                  channels: {
                    fetch: async (channelId: string) => channels.get(channelId) ?? null,
                  },
                }
              : undefined,
        },
      },
    };
    const operations = createNewYearSummaryPostOperations({ client, guildId: GUILD_ID, logger });
    // Same image digest under both namespaces: neither send
    // satisfies the other, each posts exactly once.
    const digest = 'd'.repeat(64);
    const prodInput = postInput({ idempotencyKey: `new-year-summary:2027:${digest}` });
    const testInput = postInput({
      channelId: TEST_CHANNEL_ID,
      idempotencyKey: `new-year-summary-test:2027:${digest}`,
    });
    const prodFirst = await operations.postSummary(actor, prodInput);
    const testFirst = await operations.postSummary(actor, testInput);
    expect(prodFirst.status).toBe('ok');
    expect(testFirst.status).toBe('ok');
    expect(prod.sent).toHaveLength(1);
    expect(testChannel.sent).toHaveLength(1);
    // Repeats within each namespace answer alreadyPosted.
    const prodAgain = await operations.postSummary(actor, prodInput);
    const testAgain = await operations.postSummary(actor, testInput);
    expect(prodAgain).toEqual({
      status: 'ok',
      messageId: prodFirst.status === 'ok' ? prodFirst.messageId : '',
      alreadyPosted: true,
    });
    expect(testAgain).toEqual({
      status: 'ok',
      messageId: testFirst.status === 'ok' ? testFirst.messageId : '',
      alreadyPosted: true,
    });
    expect(prod.sent).toHaveLength(1);
    expect(testChannel.sent).toHaveLength(1);
  });
});
