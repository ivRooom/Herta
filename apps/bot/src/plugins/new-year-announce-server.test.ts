import { createHash } from 'node:crypto';
import { createLogger } from '@herta/logger';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { computeValorantPortalSignature, type ValorantPortalDeps } from './valorant-portal-api.js';
import {
  NEW_YEAR_ANNOUNCE_POST_PATH,
  NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_POST_PATH,
  type NewYearPortalDeps,
} from './new-year-portal-api.js';
import { createNewYearSummaryPostOperations } from './new-year-summary-post.js';
import { ValorantPortalApiServer } from './valorant-portal-server.js';

const logger = createLogger({ name: 'new-year-announce-test', level: 'silent' });
const pinoLogger = { warn: () => undefined } as unknown as Logger;
const VALORANT_SECRET = 'valorant-portal-test-secret-0123456';
const NEW_YEAR_SECRET = 'new-year-post-test-secret-0123456789';
const ACTOR_ID = '234567890123456789';
const OTHER_ACTOR_ID = '345678901234567890';
const OTHER_CHANNEL_ID = '456789012345678901';
const GUILD_ID = '123456789012345678';

const GOLDEN_YEAR = 2027;
const GOLDEN_CONTENT = [
  'あけましておめでとうございます🎍',
  '2027年新春ストーリー「ヘルタ神社 初詣ストーリー」が始まりました！',
  '',
  '⛩️ 新春おみくじ（1人1回・引き直しなし）',
  '✍️ 今年の一文字を手書きで',
  '🎯 抱負とサブ目標の記入（任意）',
  '',
  '📅 1月1日 00:00 〜 1月7日 23:59',
  '👉 https://member.ivrm.jp/new-year/2027',
  '',
  'クリアするとクエストも達成できます。',
  '提出した抱負は後日にこのチャンネルで名前付きで紹介予定。',
].join('\n');

const valorantDeps: ValorantPortalDeps = {
  guildId: GUILD_ID,
  prisma: {
    valorantPickSession: {
      findMany: async () => [],
      findFirst: async () => null,
    },
  },
  guild: {
    getMember: async (userId) =>
      userId === ACTOR_ID ? { userId, displayName: 'アクター', isAdmin: true } : null,
    listPostableTextChannels: async () => [{ id: OTHER_CHANNEL_ID, name: 'valorant' }],
    listVoiceChannels: async () => [],
    listVoiceChannelMembers: async () => [],
    resolveDisplayNames: async () => new Map(),
  },
};

interface SentOptions {
  content: string;
  files?: unknown[];
  allowedMentions?: { parse: string[] };
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function announceBody(overrides: Record<string, unknown> = {}): string {
  const content = typeof overrides['content'] === 'string' ? overrides['content'] : GOLDEN_CONTENT;
  const year = typeof overrides['year'] === 'number' ? overrides['year'] : GOLDEN_YEAR;
  return JSON.stringify({
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    year,
    content,
    idempotencyKey: `new-year-announce:${year}:${sha256Hex(content)}`,
    ...overrides,
  });
}

function createFakeDiscordClient(
  sent: SentOptions[],
  options: {
    channelType?: ChannelType;
    grantedPermissions?: bigint[];
  } = {},
): unknown {
  const channelType = options.channelType ?? ChannelType.GuildText;
  const grantedPermissions = options.grantedPermissions ?? [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
  ];
  const channel = {
    id: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    guildId: GUILD_ID,
    type: channelType,
    isTextBased: () => true,
    permissionsFor: () => ({
      has: (permissions?: unknown) => {
        const required = Array.isArray(permissions) ? permissions : [permissions];
        return required.every((permission) => grantedPermissions.includes(permission as bigint));
      },
    }),
    send: async (sendOptions: SentOptions) => {
      sent.push(sendOptions);
      return { id: `msg-${sent.length}` };
    },
  };
  return {
    guilds: {
      cache: {
        get: (guildId: string) =>
          guildId === GUILD_ID
            ? {
                id: GUILD_ID,
                members: { me: { id: '999999999999999999' } },
                channels: {
                  fetch: async (channelId: string) => (channel.id === channelId ? channel : null),
                },
              }
            : undefined,
      },
    },
  };
}

const servers: ValorantPortalApiServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

async function startServer(
  options: {
    wired?: boolean;
    announceEnabled?: boolean;
    productionEnabled?: boolean;
    channelType?: ChannelType;
    grantedPermissions?: bigint[];
  } = {},
): Promise<{ base: string; sent: SentOptions[] }> {
  const sent: SentOptions[] = [];
  const newYearDeps: NewYearPortalDeps = {
    guildId: GUILD_ID,
    guild: {
      getMember: async (userId) =>
        userId === ACTOR_ID ? { userId, displayName: 'アクター', isAdmin: true } : null,
    },
    operations: createNewYearSummaryPostOperations({
      client: createFakeDiscordClient(sent, {
        channelType: options.channelType,
        grantedPermissions: options.grantedPermissions,
      }),
      guildId: GUILD_ID,
      logger: pinoLogger,
    }),
    productionEnabled: options.productionEnabled ?? false,
    testEnabled: false,
    announceEnabled: options.announceEnabled ?? true,
  };
  const server = new ValorantPortalApiServer({
    config: { host: '127.0.0.1', port: 0 },
    secret: VALORANT_SECRET,
    logger,
    deps: valorantDeps,
    newYearSummaryPost:
      options.wired === false ? null : { secret: NEW_YEAR_SECRET, deps: newYearDeps },
  });
  servers.push(server);
  await server.start();
  const address = server.getAddress();
  if (!address) throw new Error('server did not bind');
  return { base: `http://127.0.0.1:${address.port}`, sent };
}

function signedHeaders(pathname: string, body: string, secret: string): Record<string, string> {
  const timestamp = String(Date.now());
  return {
    'Content-Type': 'application/json',
    'X-IVRM-Timestamp': timestamp,
    'X-IVRM-Event-Id': 'evt-new-year-announce-1',
    'X-IVRM-Signature': computeValorantPortalSignature({
      secret,
      timestamp,
      eventId: 'evt-new-year-announce-1',
      method: 'POST',
      pathname,
      body,
    }),
  };
}

describe('new year announce route on the portal listener (S10)', () => {
  it('is fail-closed (404) when the listener route is not wired, even with a valid signature', async () => {
    const { base, sent } = await startServer({ wired: false });
    const body = announceBody();
    const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('is fail-closed (404) when announceEnabled is false even if the summary listener is wired', async () => {
    const { base, sent } = await startServer({
      wired: true,
      announceEnabled: false,
      productionEnabled: true,
    });
    const body = announceBody();
    const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('rejects requests signed with the valorant secret and unsigned requests with 401', async () => {
    const { base, sent } = await startServer();
    const body = announceBody();
    const wrongSecret = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, VALORANT_SECRET),
      body,
    });
    expect(wrongSecret.status).toBe(401);

    const unsigned = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    expect(unsigned.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it('posts plain text once without attachments and returns alreadyPosted with the same messageId on duplicate key', async () => {
    const { base, sent } = await startServer();
    const body = announceBody();

    const first = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
      messageId: 'msg-1',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      content: GOLDEN_CONTENT,
      allowedMentions: { parse: [] },
    });
    expect(sent[0]?.files).toBeUndefined();

    const second = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
      messageId: 'msg-1',
      alreadyPosted: true,
    });
    expect(sent).toHaveLength(1);

    // Summary route stays closed when only announceEnabled is true
    const summaryAttempt = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(summaryAttempt.status).toBe(404);
  });

  it('posts to GuildAnnouncement channels with only ViewChannel and SendMessages', async () => {
    const { base, sent } = await startServer({
      channelType: ChannelType.GuildAnnouncement,
      grantedPermissions: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
    });
    const body = announceBody();
    const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it('returns 403 when SendMessages permission is missing', async () => {
    const { base, sent } = await startServer({
      grantedPermissions: [PermissionFlagsBits.ViewChannel],
    });
    const body = announceBody();
    const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ status: 'error', error: 'channel_not_postable' });
    expect(sent).toHaveLength(0);
  });

  it('rejects actors outside the guild with 403', async () => {
    const { base, sent } = await startServer();
    const body = announceBody({ actorDiscordUserId: OTHER_ACTOR_ID });
    const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ status: 'error', error: 'actor_not_in_guild' });
    expect(sent).toHaveLength(0);
  });

  it('rejects channel mismatch, empty/overlong content, and year/hash mismatch with 400', async () => {
    const { base, sent } = await startServer();
    const invalidBodies = [
      announceBody({ channelId: OTHER_CHANNEL_ID }),
      announceBody({ content: '' }),
      announceBody({ content: 'あ'.repeat(2_001) }),
      announceBody({
        idempotencyKey: `new-year-announce:2028:${sha256Hex(GOLDEN_CONTENT)}`,
      }),
      announceBody({
        idempotencyKey: `new-year-announce:${GOLDEN_YEAR}:${'0'.repeat(64)}`,
      }),
    ];
    for (const body of invalidBodies) {
      const response = await fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
        method: 'POST',
        headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
        body,
      });
      expect(response.status).toBe(400);
    }
    expect(sent).toHaveLength(0);
  });

  it('sends only once when two requests with the same key overlap', async () => {
    const { base, sent } = await startServer();
    const body = announceBody();
    const [first, second] = await Promise.all([
      fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
        method: 'POST',
        headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
        body,
      }),
      fetch(`${base}${NEW_YEAR_ANNOUNCE_POST_PATH}`, {
        method: 'POST',
        headers: signedHeaders(NEW_YEAR_ANNOUNCE_POST_PATH, body, NEW_YEAR_SECRET),
        body,
      }),
    ]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const firstJson = (await first.json()) as { messageId: string };
    const secondJson = (await second.json()) as { messageId: string };
    expect(firstJson.messageId).toBe(secondJson.messageId);
    expect(sent).toHaveLength(1);
  });
});
