import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  handleNewYearPortalRequest,
  isNewYearSummaryPostConfigured,
  isNewYearSummaryTestConfigured,
  loadNewYearSummaryPostConfig,
  resolveNewYearSummaryPostRouteConfig,
  NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_POST_PATH,
  NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_TEST_POST_PATH,
  type NewYearPortalDeps,
  type NewYearSummaryPostInput,
  type NewYearSummaryPostOperations,
  type NewYearSummaryPostOutcome,
} from './new-year-portal-api.js';
import type { ValorantPortalMemberInfo } from './valorant-portal-api.js';

const GUILD_ID = '123456789012345678';
const ACTOR_ID = '234567890123456789';
const OTHER_CHANNEL_ID = '456789012345678901';

const actor: ValorantPortalMemberInfo = {
  userId: ACTOR_ID,
  displayName: 'アクター',
  isAdmin: true,
};

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngBytes(label: string): Buffer {
  return Buffer.concat([PNG_HEADER, Buffer.from(label, 'utf8')]);
}

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

interface WireImage {
  kind: string;
  page: number;
  filename: string;
  pngBase64: string;
  sha256: string;
}

function wireImage(kind: string, page: number, filename: string, label: string): WireImage {
  const data = pngBytes(label);
  return {
    kind,
    page,
    filename,
    pngBase64: data.toString('base64'),
    sha256: sha256Hex(data),
  };
}

function validImages(): WireImage[] {
  return [
    wireImage('cover', 1, 'new-year-2027-cover.png', 'cover'),
    wireImage('board', 1, 'new-year-2027-board-1.png', 'board-1'),
    wireImage('board', 2, 'new-year-2027-board-2.png', 'board-2'),
    wireImage('picks', 1, 'new-year-2027-picks.png', 'picks'),
  ];
}

function keyFor(year: number, images: WireImage[]): string {
  const hash = createHash('sha256')
    .update(images.map((image) => image.sha256).join(''))
    .digest('hex');
  return `new-year-summary:${year}:${hash}`;
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const images = validImages();
  return {
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    year: 2027,
    idempotencyKey: keyFor(2027, images),
    content: 'あけましておめでとうございます！\nhttps://member.ivrm.jp/new-year/2027/board',
    images,
    ...overrides,
  };
}

function createDeps(operations?: NewYearSummaryPostOperations): {
  deps: NewYearPortalDeps;
  calls: NewYearSummaryPostInput[];
} {
  const calls: NewYearSummaryPostInput[] = [];
  const ops: NewYearSummaryPostOperations = operations ?? {
    postSummary: async (_actor, input) => {
      calls.push(input);
      return { status: 'ok', messageId: 'msg-1' } satisfies NewYearSummaryPostOutcome;
    },
  };
  return {
    deps: {
      guildId: GUILD_ID,
      guild: {
        getMember: async (userId) => (userId === ACTOR_ID ? actor : null),
      },
      operations: ops,
    },
    calls,
  };
}

describe('loadNewYearSummaryPostConfig', () => {
  it('defaults to disabled with no secret (fail-closed)', () => {
    const config = loadNewYearSummaryPostConfig({});
    expect(config).toEqual({ enabled: false, testEnabled: false, secret: null, guildId: null });
    expect(isNewYearSummaryPostConfigured(config)).toBe(false);
    expect(isNewYearSummaryTestConfigured(config)).toBe(false);
    expect(resolveNewYearSummaryPostRouteConfig(config)).toBeNull();
  });

  it('test mode is configured independently of the production flag (S5c)', () => {
    const config = loadNewYearSummaryPostConfig({
      NEW_YEAR_SUMMARY_TEST_ENABLED: 'true',
      HERTA_NEW_YEAR_POST_SECRET: 'new-year-test-secret',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(config.enabled).toBe(false);
    expect(config.testEnabled).toBe(true);
    expect(isNewYearSummaryPostConfigured(config)).toBe(false);
    expect(isNewYearSummaryTestConfigured(config)).toBe(true);
    // Either mode alone is enough to wire the listener route.
    expect(resolveNewYearSummaryPostRouteConfig(config)).toEqual({
      secret: 'new-year-test-secret',
      guildId: GUILD_ID,
    });
  });

  it('test mode without the secret wires nothing', () => {
    const config = loadNewYearSummaryPostConfig({
      NEW_YEAR_SUMMARY_TEST_ENABLED: 'true',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(isNewYearSummaryTestConfigured(config)).toBe(false);
    expect(resolveNewYearSummaryPostRouteConfig(config)).toBeNull();
  });

  it('is not configured when the secret is missing even if enabled', () => {
    const config = loadNewYearSummaryPostConfig({
      NEW_YEAR_SUMMARY_POST_ENABLED: 'true',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(config.enabled).toBe(true);
    expect(config.secret).toBeNull();
    expect(isNewYearSummaryPostConfigured(config)).toBe(false);
  });

  it('is configured when enabled with secret and guild', () => {
    const config = loadNewYearSummaryPostConfig({
      NEW_YEAR_SUMMARY_POST_ENABLED: 'true',
      HERTA_NEW_YEAR_POST_SECRET: 'new-year-test-secret',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(isNewYearSummaryPostConfigured(config)).toBe(true);
  });
});

describe('handleNewYearPortalRequest', () => {
  it('posts a valid summary request with decoded PNG buffers', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_POST_PATH,
      validBody(),
    );
    expect(response.httpStatus).toBe(200);
    expect(response.payload).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
      messageId: 'msg-1',
    });
    expect(calls).toHaveLength(1);
    const input = calls[0];
    if (!input) throw new Error('operations was not called');
    expect(input.year).toBe(2027);
    expect(input.images.map((image) => image.kind)).toEqual(['cover', 'board', 'board', 'picks']);
    expect(input.images.map((image) => image.filename)).toEqual([
      'new-year-2027-cover.png',
      'new-year-2027-board-1.png',
      'new-year-2027-board-2.png',
      'new-year-2027-picks.png',
    ]);
    expect(input.images[0]?.data.equals(pngBytes('cover'))).toBe(true);
  });

  it('returns 404 for unknown paths under the prefix', async () => {
    const { deps } = createDeps();
    const response = await handleNewYearPortalRequest(deps, '/portal/new-year/other', validBody());
    expect(response.httpStatus).toBe(404);
  });

  it('rejects actors outside the guild', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      actorDiscordUserId: '345678901234567890',
    });
    expect(response.httpStatus).toBe(403);
    expect(response.payload).toEqual({ status: 'error', error: 'actor_not_in_guild' });
    expect(calls).toHaveLength(0);
  });

  it('returns 503 when operations are not wired', async () => {
    const { deps } = createDeps();
    delete deps.operations;
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_POST_PATH,
      validBody(),
    );
    expect(response.httpStatus).toBe(503);
  });

  it('rejects a channel id other than the fixed target channel', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      channelId: OTHER_CHANNEL_ID,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects an image whose sha256 does not match its bytes', async () => {
    const { deps, calls } = createDeps();
    const images = validImages();
    const first = images[0];
    if (!first) throw new Error('fixture broken');
    first.sha256 = sha256Hex(pngBytes('tampered'));
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      images,
      idempotencyKey: keyFor(2027, images),
    });
    expect(response.httpStatus).toBe(400);
    expect(response.payload).toEqual({ status: 'error', error: 'image_checksum_mismatch' });
    expect(calls).toHaveLength(0);
  });

  it('rejects an idempotency key that does not match the image set', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      idempotencyKey: `new-year-summary:2027:${'0'.repeat(64)}`,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects an idempotency key for a different year', async () => {
    const { deps } = createDeps();
    const images = validImages();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      images,
      idempotencyKey: keyFor(2028, images),
    });
    expect(response.httpStatus).toBe(400);
  });

  it('rejects a board page gap in the image sequence', async () => {
    const { deps } = createDeps();
    const images = [
      wireImage('cover', 1, 'new-year-2027-cover.png', 'cover'),
      wireImage('board', 2, 'new-year-2027-board-2.png', 'board-2'),
      wireImage('picks', 1, 'new-year-2027-picks.png', 'picks'),
    ];
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      images,
      idempotencyKey: keyFor(2027, images),
    });
    expect(response.httpStatus).toBe(400);
  });

  it('rejects over-long content and non-PNG payloads', async () => {
    const { deps } = createDeps();
    const longContent = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      content: 'あ'.repeat(2_001),
    });
    expect(longContent.httpStatus).toBe(400);

    const notPng = validImages();
    const cover = notPng[0];
    if (!cover) throw new Error('fixture broken');
    const raw = Buffer.from('not a png');
    cover.pngBase64 = raw.toString('base64');
    cover.sha256 = sha256Hex(raw);
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      images: notPng,
      idempotencyKey: keyFor(2027, notPng),
    });
    expect(response.httpStatus).toBe(400);
  });

  it('maps operation outcomes to HTTP statuses', async () => {
    const { deps } = createDeps({
      postSummary: async () => ({ status: 'channel_not_postable' }),
    });
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_POST_PATH,
      validBody(),
    );
    expect(response.httpStatus).toBe(403);
    expect(response.payload).toEqual({ status: 'error', error: 'channel_not_postable' });
  });

  it('returns 404 on the production route when production is disabled in deps', async () => {
    const { deps, calls } = createDeps();
    deps.productionEnabled = false;
    deps.testEnabled = true;
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_POST_PATH,
      validBody(),
    );
    expect(response.httpStatus).toBe(404);
    expect(calls).toHaveLength(0);
  });
});

function testKeyFor(year: number, images: WireImage[]): string {
  const hash = createHash('sha256')
    .update(images.map((image) => image.sha256).join(''))
    .digest('hex');
  return `new-year-summary-test:${year}:${hash}`;
}

function validTestBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const images = validImages();
  return {
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
    year: 2027,
    idempotencyKey: testKeyFor(2027, images),
    content: '【テスト投稿】新春ストーリーまとめのリハーサルです',
    images,
    ...overrides,
  };
}

function createTestDeps(): ReturnType<typeof createDeps> {
  const created = createDeps();
  created.deps.testEnabled = true;
  return created;
}

describe('handleNewYearPortalRequest (test mode, S5c)', () => {
  it('posts a valid test request to the test channel', async () => {
    const { deps, calls } = createTestDeps();
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_TEST_POST_PATH,
      validTestBody(),
    );
    expect(response.httpStatus).toBe(200);
    expect(response.payload).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
      messageId: 'msg-1',
    });
    expect(calls).toHaveLength(1);
    const input = calls[0];
    if (!input) throw new Error('operations was not called');
    expect(input.channelId).toBe(NEW_YEAR_SUMMARY_TEST_CHANNEL_ID);
    expect(input.idempotencyKey).toMatch(/^new-year-summary-test:2027:/);
  });

  it('returns 404 while the test branch is closed (fail-closed)', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_TEST_POST_PATH,
      validTestBody(),
    );
    expect(response.httpStatus).toBe(404);
    expect(response.payload).toEqual({ status: 'error', error: 'not_found' });
    expect(calls).toHaveLength(0);
  });

  it('rejects the production channel on the test route', async () => {
    const { deps, calls } = createTestDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_TEST_POST_PATH, {
      ...validTestBody(),
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects the test channel on the production route', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects a production-namespace key on the test route', async () => {
    const { deps, calls } = createTestDeps();
    const images = validImages();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_TEST_POST_PATH, {
      ...validTestBody(),
      images,
      idempotencyKey: keyFor(2027, images),
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects a test-namespace key on the production route', async () => {
    const { deps, calls } = createDeps();
    const images = validImages();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...validBody(),
      images,
      idempotencyKey: testKeyFor(2027, images),
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects a test key whose hash does not match the image set', async () => {
    const { deps, calls } = createTestDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_TEST_POST_PATH, {
      ...validTestBody(),
      idempotencyKey: `new-year-summary-test:2027:${'0'.repeat(64)}`,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('rejects an image checksum mismatch on the test route too', async () => {
    const { deps, calls } = createTestDeps();
    const images = validImages();
    const first = images[0];
    if (!first) throw new Error('fixture broken');
    first.sha256 = sha256Hex(pngBytes('tampered'));
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_TEST_POST_PATH, {
      ...validTestBody(),
      images,
      idempotencyKey: testKeyFor(2027, images),
    });
    expect(response.httpStatus).toBe(400);
    expect(response.payload).toEqual({ status: 'error', error: 'image_checksum_mismatch' });
    expect(calls).toHaveLength(0);
  });
});
