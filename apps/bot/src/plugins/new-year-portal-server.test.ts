import { createHash } from 'node:crypto';
import { createLogger } from '@herta/logger';
import { ChannelType } from 'discord.js';
import type { Logger } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeValorantPortalSignature,
  VALORANT_PORTAL_API_PREFIX,
  type ValorantPortalDeps,
} from './valorant-portal-api.js';
import {
  NEW_YEAR_PORTAL_MAX_BODY_BYTES,
  NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_POST_PATH,
  NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_TEST_POST_PATH,
  type NewYearPortalDeps,
} from './new-year-portal-api.js';
import { createNewYearSummaryPostOperations } from './new-year-summary-post.js';
import { ValorantPortalApiServer } from './valorant-portal-server.js';

const logger = createLogger({ name: 'new-year-portal-test', level: 'silent' });
const pinoLogger = { warn: () => undefined } as unknown as Logger;
const VALORANT_SECRET = 'valorant-portal-test-secret-0123456';
const NEW_YEAR_SECRET = 'new-year-post-test-secret-0123456789';
const ACTOR_ID = '234567890123456789';
const GUILD_ID = '123456789012345678';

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
    listPostableTextChannels: async () => [{ id: '456789012345678901', name: 'valorant' }],
    listVoiceChannels: async () => [],
    listVoiceChannelMembers: async () => [],
    resolveDisplayNames: async () => new Map(),
  },
};

interface SentOptions {
  content: string;
  files: { name?: string }[];
}

function createFakeDiscordClient(sent: SentOptions[]): unknown {
  const channel = {
    id: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    guildId: GUILD_ID,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (options: SentOptions) => {
      sent.push(options);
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

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngBytes(label: string): Buffer {
  return Buffer.concat([PNG_HEADER, Buffer.from(label, 'utf8')]);
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

function summaryBody(): string {
  const images = (['cover', 'board', 'picks'] as const).map((kind) => {
    const data = pngBytes(kind);
    return {
      kind,
      page: 1,
      filename: `new-year-2027-${kind}.png`,
      pngBase64: data.toString('base64'),
      sha256: sha256Hex(data),
    };
  });
  const keyHash = createHash('sha256')
    .update(images.map((image) => image.sha256).join(''))
    .digest('hex');
  return JSON.stringify({
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    year: 2027,
    idempotencyKey: `new-year-summary:2027:${keyHash}`,
    content: 'あけましておめでとうございます！',
    images,
  });
}

function testSummaryBody(): string {
  const images = (['cover', 'board', 'picks'] as const).map((kind) => {
    const data = pngBytes(kind);
    return {
      kind,
      page: 1,
      filename: `new-year-2027-${kind}.png`,
      pngBase64: data.toString('base64'),
      sha256: sha256Hex(data),
    };
  });
  const keyHash = createHash('sha256')
    .update(images.map((image) => image.sha256).join(''))
    .digest('hex');
  return JSON.stringify({
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
    year: 2027,
    idempotencyKey: `new-year-summary-test:2027:${keyHash}`,
    content: '【テスト投稿】リハーサルです',
    images,
  });
}

function createFakeTestDiscordClient(sent: SentOptions[]): unknown {
  const channel = {
    id: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
    guildId: GUILD_ID,
    type: ChannelType.GuildText,
    isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (options: SentOptions) => {
      sent.push(options);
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

async function startTestModeServer(): Promise<{ base: string; sent: SentOptions[] }> {
  const sent: SentOptions[] = [];
  const newYearDeps: NewYearPortalDeps = {
    guildId: GUILD_ID,
    guild: {
      getMember: async (userId) =>
        userId === ACTOR_ID ? { userId, displayName: 'アクター', isAdmin: true } : null,
    },
    operations: createNewYearSummaryPostOperations({
      client: createFakeTestDiscordClient(sent),
      guildId: GUILD_ID,
      logger: pinoLogger,
    }),
    productionEnabled: false,
    testEnabled: true,
  };
  const server = new ValorantPortalApiServer({
    config: { host: '127.0.0.1', port: 0 },
    secret: VALORANT_SECRET,
    logger,
    deps: valorantDeps,
    newYearSummaryPost: { secret: NEW_YEAR_SECRET, deps: newYearDeps },
  });
  servers.push(server);
  await server.start();
  const address = server.getAddress();
  if (!address) throw new Error('server did not bind');
  return { base: `http://127.0.0.1:${address.port}`, sent };
}

const servers: ValorantPortalApiServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
});

async function startTestServer(
  withNewYear: boolean,
): Promise<{ base: string; sent: SentOptions[] }> {
  const sent: SentOptions[] = [];
  const newYearDeps: NewYearPortalDeps = {
    guildId: GUILD_ID,
    guild: {
      getMember: async (userId) =>
        userId === ACTOR_ID ? { userId, displayName: 'アクター', isAdmin: true } : null,
    },
    operations: createNewYearSummaryPostOperations({
      client: createFakeDiscordClient(sent),
      guildId: GUILD_ID,
      logger: pinoLogger,
    }),
  };
  const server = new ValorantPortalApiServer({
    config: { host: '127.0.0.1', port: 0 },
    secret: VALORANT_SECRET,
    logger,
    deps: valorantDeps,
    newYearSummaryPost: withNewYear ? { secret: NEW_YEAR_SECRET, deps: newYearDeps } : null,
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
    'X-IVRM-Event-Id': 'evt-new-year-1',
    'X-IVRM-Signature': computeValorantPortalSignature({
      secret,
      timestamp,
      eventId: 'evt-new-year-1',
      method: 'POST',
      pathname,
      body,
    }),
  };
}

describe('new year summary post route on the portal listener', () => {
  it('is fail-closed (404) when the route is not wired, even with a valid signature', async () => {
    const { base, sent } = await startTestServer(false);
    const body = summaryBody();
    const response = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('rejects requests signed with the valorant secret instead of the dedicated secret', async () => {
    const { base, sent } = await startTestServer(true);
    const body = summaryBody();
    const response = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, VALORANT_SECRET),
      body,
    });
    expect(response.status).toBe(401);
    expect(sent).toHaveLength(0);
  });

  it('rejects unsigned requests', async () => {
    const { base } = await startTestServer(true);
    const response = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: summaryBody(),
    });
    expect(response.status).toBe(401);
  });

  it('posts once and returns alreadyPosted for an identical resend', async () => {
    const { base, sent } = await startTestServer(true);
    const body = summaryBody();
    const first = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
      messageId: 'msg-1',
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.files.map((file) => file.name)).toEqual([
      'new-year-2027-cover.png',
      'new-year-2027-board.png',
      'new-year-2027-picks.png',
    ]);

    const second = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, NEW_YEAR_SECRET),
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
  });

  it('rejects bodies over the route-specific 8MB limit with 413', async () => {
    const { base, sent } = await startTestServer(true);
    const body = `{"padding":"${'x'.repeat(NEW_YEAR_PORTAL_MAX_BODY_BYTES)}"}`;
    const response = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(413);
    expect(sent).toHaveLength(0);
  });

  it('is fail-closed (404) on the test route while the test branch is closed (S5c)', async () => {
    const { base, sent } = await startTestServer(true);
    const body = testSummaryBody();
    const response = await fetch(`${base}${NEW_YEAR_SUMMARY_TEST_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_TEST_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(response.status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it('posts to the test channel over the test route when the test branch is open (S5c)', async () => {
    const { base, sent } = await startTestModeServer();
    const body = testSummaryBody();
    const first = await fetch(`${base}${NEW_YEAR_SUMMARY_TEST_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_TEST_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
      messageId: 'msg-1',
    });
    expect(sent).toHaveLength(1);

    const second = await fetch(`${base}${NEW_YEAR_SUMMARY_TEST_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_TEST_POST_PATH, body, NEW_YEAR_SECRET),
      body,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ status: 'ok', alreadyPosted: true });
    expect(sent).toHaveLength(1);

    // The production route stays closed on this wiring
    // (productionEnabled=false): even a well-formed
    // production request is a 404, not a post.
    const prodBody = summaryBody();
    const prodResponse = await fetch(`${base}${NEW_YEAR_SUMMARY_POST_PATH}`, {
      method: 'POST',
      headers: signedHeaders(NEW_YEAR_SUMMARY_POST_PATH, prodBody, NEW_YEAR_SECRET),
      body: prodBody,
    });
    expect(prodResponse.status).toBe(404);
    expect(sent).toHaveLength(1);
  });

  it('keeps serving valorant routes on the same listener', async () => {
    const { base } = await startTestServer(true);
    const pathname = `${VALORANT_PORTAL_API_PREFIX}/channels`;
    const body = JSON.stringify({ actorDiscordUserId: ACTOR_ID });
    const response = await fetch(`${base}${pathname}`, {
      method: 'POST',
      headers: signedHeaders(pathname, body, VALORANT_SECRET),
      body,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok' });
  });
});
