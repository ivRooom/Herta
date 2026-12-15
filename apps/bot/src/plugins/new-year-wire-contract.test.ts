import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  handleNewYearPortalRequest,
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

/**
 * Wire-contract golden fixture for the New Year summary
 * send (S5e, ivrm-web #2829). The 2026-12-15 S5c
 * rehearsal found the landed ivrm-web client and this
 * listener disagreeing on two wire details — the image
 * `page` base (client 0-based, listener 1-based) and
 * the idempotency digest (client joined the image
 * hashes with ".", this listener recomputes with no
 * separator) — so the real send was rejected with 400
 * even though each side's own tests were green. This
 * file pins the contract from the listener side: the
 * IDENTICAL golden fixture (same labels, same sha256
 * values, same digest, same keys, same page assignment)
 * lives in the ivrm-web repo at
 * apps/api/test/new-year-summary-wire-contract.test.ts,
 * whose tests assert the client emits exactly this
 * payload shape. If either side drifts, one of the two
 * suites goes red.
 *
 * The golden images are tiny synthetic PNGs (the PNG
 * signature followed by an ASCII label); their sha256
 * values are frozen below as literals so the fixture
 * cannot silently re-derive itself.
 */

const GOLDEN_YEAR = 2027;
const GOLDEN_PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const GOLDEN_IMAGES = [
  {
    kind: 'cover',
    page: 1,
    filename: 'new-year-2027-cover.png',
    label: 'golden-cover',
    sha256: '7f7e8020cd631ce3e04d963862a98ebb74225162b4d4b40209cc4fd44d26470e',
  },
  {
    kind: 'board',
    page: 1,
    filename: 'new-year-2027-board-1.png',
    label: 'golden-board-1',
    sha256: '56903327a04fb013a367ffdac9e72995d77815a0fbd0847c5cf7001a7257fcd3',
  },
  {
    kind: 'board',
    page: 2,
    filename: 'new-year-2027-board-2.png',
    label: 'golden-board-2',
    sha256: 'b9555703b3b50562c415c0e57cafd2a16495855653cc437c86504e31e558abf7',
  },
  {
    kind: 'picks',
    page: 1,
    filename: 'new-year-2027-picks.png',
    label: 'golden-picks',
    sha256: 'fcb328fd99ea838767dd2045aa028ac823c90b157cf26a66199e2034f8390c01',
  },
] as const;

/** sha256 of the golden image hashes concatenated with
 * NO separator — this listener's recomputation. */
const GOLDEN_DIGEST = 'd9aadd4b4d4dc04cb9cc6ff60cac38f00c1e64f5798282bd3575d65ec0fd6fcd';
const GOLDEN_PRODUCTION_KEY = `new-year-summary:${GOLDEN_YEAR}:${GOLDEN_DIGEST}`;
const GOLDEN_TEST_KEY = `new-year-summary-test:${GOLDEN_YEAR}:${GOLDEN_DIGEST}`;
/** The pre-fix client's digest (hashes joined with
 * "."). A payload carrying a key built on it must be
 * rejected — this is the exact failure the rehearsal
 * hit. */
const PREFIX_DOT_DIGEST = 'fbfd53d9707c35990e70bad40185278e1ce8a5b24c4e8a1c127f2b64d593bde7';

const GUILD_ID = '123456789012345678';
const ACTOR_ID = '234567890123456789';

const actor: ValorantPortalMemberInfo = {
  userId: ACTOR_ID,
  displayName: 'アクター',
  isAdmin: true,
};

function goldenBytes(label: string): Buffer {
  return Buffer.concat([GOLDEN_PNG_SIGNATURE, Buffer.from(label, 'utf8')]);
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

interface WireImage {
  kind: string;
  page: number;
  filename: string;
  pngBase64: string;
  sha256: string;
}

function goldenWireImages(): WireImage[] {
  return GOLDEN_IMAGES.map((image) => ({
    kind: image.kind,
    page: image.page,
    filename: image.filename,
    pngBase64: goldenBytes(image.label).toString('base64'),
    sha256: image.sha256,
  }));
}

function goldenBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    year: GOLDEN_YEAR,
    idempotencyKey: GOLDEN_PRODUCTION_KEY,
    content: 'あけましておめでとうございます！\nhttps://member.ivrm.jp/new-year/2027/board',
    images: goldenWireImages(),
    ...overrides,
  };
}

function goldenTestBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
    year: GOLDEN_YEAR,
    idempotencyKey: GOLDEN_TEST_KEY,
    content: '新春ストーリーまとめのリハーサルです',
    images: goldenWireImages(),
    ...overrides,
  };
}

function createDeps(): { deps: NewYearPortalDeps; calls: NewYearSummaryPostInput[] } {
  const calls: NewYearSummaryPostInput[] = [];
  const operations: NewYearSummaryPostOperations = {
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
      operations,
    },
    calls,
  };
}

describe('new-year summary wire contract (golden fixture, S5e)', () => {
  it('golden fixture is self-consistent: labels hash to the frozen sha256 values', () => {
    for (const image of GOLDEN_IMAGES) {
      expect(sha256Hex(goldenBytes(image.label))).toBe(image.sha256);
    }
    const hashes = GOLDEN_IMAGES.map((image) => image.sha256);
    expect(sha256Hex(hashes.join(''))).toBe(GOLDEN_DIGEST);
    // The pre-fix client's "." join produces the other
    // frozen digest — the two must never be equal.
    expect(sha256Hex(hashes.join('.'))).toBe(PREFIX_DOT_DIGEST);
    expect(PREFIX_DOT_DIGEST).not.toBe(GOLDEN_DIGEST);
  });

  it('accepts the golden payload on the production route with the golden key', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_POST_PATH,
      goldenBody(),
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
    expect(input.idempotencyKey).toBe(GOLDEN_PRODUCTION_KEY);
    expect(
      input.images.map((image) => ({
        kind: image.kind,
        page: image.page,
        filename: image.filename,
      })),
    ).toEqual(
      GOLDEN_IMAGES.map((image) => ({
        kind: image.kind,
        page: image.page,
        filename: image.filename,
      })),
    );
  });

  it('accepts the golden payload on the test route with the golden test key', async () => {
    const { deps, calls } = createDeps();
    deps.testEnabled = true;
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_SUMMARY_TEST_POST_PATH,
      goldenTestBody(),
    );
    expect(response.httpStatus).toBe(200);
    expect(calls).toHaveLength(1);
    const input = calls[0];
    if (!input) throw new Error('operations was not called');
    expect(input.idempotencyKey).toBe(GOLDEN_TEST_KEY);
    expect(input.images.map((image) => image.page)).toEqual([1, 1, 2, 1]);
  });

  it('rejects a key built on the pre-fix dot-joined digest', async () => {
    const { deps, calls } = createDeps();
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...goldenBody(),
      idempotencyKey: `new-year-summary:${GOLDEN_YEAR}:${PREFIX_DOT_DIGEST}`,
    });
    expect(response.httpStatus).toBe(400);
    expect(calls).toHaveLength(0);

    const testDeps = createDeps();
    testDeps.deps.testEnabled = true;
    const testResponse = await handleNewYearPortalRequest(
      testDeps.deps,
      NEW_YEAR_SUMMARY_TEST_POST_PATH,
      {
        ...goldenTestBody(),
        idempotencyKey: `new-year-summary-test:${GOLDEN_YEAR}:${PREFIX_DOT_DIGEST}`,
      },
    );
    expect(testResponse.httpStatus).toBe(400);
    expect(testDeps.calls).toHaveLength(0);
  });

  it('rejects the golden payload with 0-based pages (the pre-fix client shape)', async () => {
    const { deps, calls } = createDeps();
    // Exactly what the pre-fix client sent: cover and
    // picks at page 0, board pages at 0 and 1 — while
    // the filenames were already 1-based.
    const zeroBased = [
      { kind: 'cover', page: 0, filename: 'new-year-2027-cover.png', label: 'golden-cover' },
      { kind: 'board', page: 0, filename: 'new-year-2027-board-1.png', label: 'golden-board-1' },
      { kind: 'board', page: 1, filename: 'new-year-2027-board-2.png', label: 'golden-board-2' },
      { kind: 'picks', page: 0, filename: 'new-year-2027-picks.png', label: 'golden-picks' },
    ].map((image, index) => ({
      kind: image.kind,
      page: image.page,
      filename: image.filename,
      pngBase64: goldenBytes(image.label).toString('base64'),
      sha256: GOLDEN_IMAGES[index]?.sha256 ?? '',
    }));
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_SUMMARY_POST_PATH, {
      ...goldenBody(),
      images: zeroBased,
    });
    expect(response.httpStatus).toBe(400);
    expect(response.payload).toEqual({ status: 'error', error: 'invalid_request' });
    expect(calls).toHaveLength(0);
  });
});
