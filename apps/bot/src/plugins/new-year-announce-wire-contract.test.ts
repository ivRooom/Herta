import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  handleNewYearPortalRequest,
  isNewYearAnnouncePostConfigured,
  loadNewYearAnnouncePostConfig,
  NEW_YEAR_ANNOUNCE_POST_PATH,
  NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
  NEW_YEAR_SUMMARY_POST_CONTENT_MAX_LENGTH,
  NEW_YEAR_SUMMARY_TEST_CHANNEL_ID,
  type NewYearAnnouncePostInput,
  type NewYearPortalDeps,
  type NewYearSummaryPostOperations,
  type NewYearSummaryPostOutcome,
} from './new-year-portal-api.js';
import type { ValorantPortalMemberInfo } from './valorant-portal-api.js';

/**
 * Wire-contract golden fixture for the New Year opening announcement
 * plain-text send (S10, ivRooom/Herta #1326 / Epic ivrm-web #2622).
 *
 * The content below is Kanata's finalized message verbatim
 * (without a trailing newline): the 2026-12-31 original plus the
 * Year Recap 2026 line added on 2027-01-01 (Kanata's confirmed
 * revised version). Its sha256 digest is frozen as a literal so
 * accidental edits fail the self-consistency test.
 */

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
  '📊 2026年の振り返り（Year Recap）のデータが確定しました',
  '👉 https://member.ivrm.jp/recap/2026',
  '',
  'クリアするとクエストも達成できます。',
  '提出した抱負は後日にこのチャンネルで名前付きで紹介予定。',
].join('\n');
const GOLDEN_CONTENT_DIGEST = 'f4a7ec11e4e69341ef84af38aea304b6ff54d8aaba2bdb2887eb85902989eb39';
const GOLDEN_IDEMPOTENCY_KEY = `new-year-announce:${GOLDEN_YEAR}:${GOLDEN_CONTENT_DIGEST}`;

const GUILD_ID = '123456789012345678';
const ACTOR_ID = '234567890123456789';
const OTHER_ACTOR_ID = '345678901234567890';
const OTHER_CHANNEL_ID = '456789012345678901';

const actor: ValorantPortalMemberInfo = {
  userId: ACTOR_ID,
  displayName: 'アクター',
  isAdmin: true,
};

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function goldenBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    actorDiscordUserId: ACTOR_ID,
    channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
    year: GOLDEN_YEAR,
    content: GOLDEN_CONTENT,
    idempotencyKey: GOLDEN_IDEMPOTENCY_KEY,
    ...overrides,
  };
}

function createDeps(announceEnabled = true): {
  deps: NewYearPortalDeps;
  calls: NewYearAnnouncePostInput[];
} {
  const calls: NewYearAnnouncePostInput[] = [];
  const operations: NewYearSummaryPostOperations = {
    postSummary: async () => ({ status: 'unavailable' }),
    postAnnounce: async (_actor, input) => {
      calls.push(input);
      return { status: 'ok', messageId: 'msg-announce-1' } satisfies NewYearSummaryPostOutcome;
    },
  };
  return {
    deps: {
      guildId: GUILD_ID,
      guild: {
        getMember: async (userId) => (userId === ACTOR_ID ? actor : null),
      },
      operations,
      announceEnabled,
    },
    calls,
  };
}

describe('loadNewYearAnnouncePostConfig', () => {
  it('defaults to disabled with no secret or guild (fail-closed)', () => {
    const config = loadNewYearAnnouncePostConfig({});
    expect(config).toEqual({ enabled: false, secret: null, guildId: null });
    expect(isNewYearAnnouncePostConfigured(config)).toBe(false);
  });

  it('is not configured when secret or guild is missing even if enabled', () => {
    const missingSecret = loadNewYearAnnouncePostConfig({
      NEW_YEAR_ANNOUNCE_POST_ENABLED: 'true',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(missingSecret.enabled).toBe(true);
    expect(missingSecret.secret).toBeNull();
    expect(isNewYearAnnouncePostConfigured(missingSecret)).toBe(false);

    const missingGuild = loadNewYearAnnouncePostConfig({
      NEW_YEAR_ANNOUNCE_POST_ENABLED: 'true',
      HERTA_NEW_YEAR_POST_SECRET: 'new-year-test-secret',
    });
    expect(missingGuild.enabled).toBe(true);
    expect(missingGuild.guildId).toBeNull();
    expect(isNewYearAnnouncePostConfigured(missingGuild)).toBe(false);
  });

  it('is configured independently of NEW_YEAR_SUMMARY_POST_ENABLED', () => {
    const config = loadNewYearAnnouncePostConfig({
      NEW_YEAR_ANNOUNCE_POST_ENABLED: 'true',
      HERTA_NEW_YEAR_POST_SECRET: 'new-year-test-secret',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(isNewYearAnnouncePostConfigured(config)).toBe(true);

    const summaryOnly = loadNewYearAnnouncePostConfig({
      NEW_YEAR_SUMMARY_POST_ENABLED: 'true',
      HERTA_NEW_YEAR_POST_SECRET: 'new-year-test-secret',
      IVRM_INTEGRATION_GUILD_ID: GUILD_ID,
    });
    expect(summaryOnly.enabled).toBe(false);
    expect(isNewYearAnnouncePostConfigured(summaryOnly)).toBe(false);
  });
});

describe('new-year announce wire contract (golden fixture, S10)', () => {
  it('golden fixture is self-consistent: content hashes to the frozen sha256 digest', () => {
    expect(GOLDEN_CONTENT.length).toBeLessThanOrEqual(NEW_YEAR_SUMMARY_POST_CONTENT_MAX_LENGTH);
    expect(sha256Hex(GOLDEN_CONTENT)).toBe(GOLDEN_CONTENT_DIGEST);
  });

  it('accepts the golden payload on /portal/new-year/announce when enabled', async () => {
    const { deps, calls } = createDeps(true);
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_ANNOUNCE_POST_PATH,
      goldenBody(),
    );
    expect(response.httpStatus).toBe(200);
    expect(response.payload).toEqual({
      status: 'ok',
      channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
      messageId: 'msg-announce-1',
    });
    expect(calls).toEqual([
      {
        channelId: NEW_YEAR_SUMMARY_POST_CHANNEL_ID,
        year: GOLDEN_YEAR,
        idempotencyKey: GOLDEN_IDEMPOTENCY_KEY,
        content: GOLDEN_CONTENT,
      },
    ]);
  });

  it('returns 404 when the announce flag is disabled or omitted (fail-closed)', async () => {
    const disabled = createDeps(false);
    const disabledResponse = await handleNewYearPortalRequest(
      disabled.deps,
      NEW_YEAR_ANNOUNCE_POST_PATH,
      goldenBody(),
    );
    expect(disabledResponse.httpStatus).toBe(404);
    expect(disabledResponse.payload).toEqual({ status: 'error', error: 'not_found' });
    expect(disabled.calls).toHaveLength(0);

    const omitted = createDeps(true);
    delete omitted.deps.announceEnabled;
    const omittedResponse = await handleNewYearPortalRequest(
      omitted.deps,
      NEW_YEAR_ANNOUNCE_POST_PATH,
      goldenBody(),
    );
    expect(omittedResponse.httpStatus).toBe(404);
    expect(omittedResponse.payload).toEqual({ status: 'error', error: 'not_found' });
    expect(omitted.calls).toHaveLength(0);
  });

  it('rejects any channel id other than the fixed target channel with 400', async () => {
    const { deps, calls } = createDeps(true);
    for (const channelId of [OTHER_CHANNEL_ID, NEW_YEAR_SUMMARY_TEST_CHANNEL_ID]) {
      const response = await handleNewYearPortalRequest(deps, NEW_YEAR_ANNOUNCE_POST_PATH, {
        ...goldenBody(),
        channelId,
      });
      expect(response.httpStatus).toBe(400);
      expect(response.payload).toEqual({ status: 'error', error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });

  it('rejects empty, whitespace-only, or over-2000-character content with 400', async () => {
    const { deps, calls } = createDeps(true);
    for (const content of ['', '   \n\t  ', 'あ'.repeat(2_001)]) {
      const response = await handleNewYearPortalRequest(deps, NEW_YEAR_ANNOUNCE_POST_PATH, {
        ...goldenBody(),
        content,
        idempotencyKey: `new-year-announce:${GOLDEN_YEAR}:${sha256Hex(content)}`,
      });
      expect(response.httpStatus).toBe(400);
      expect(response.payload).toEqual({ status: 'error', error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });

  it('rejects invalid years with 400', async () => {
    const { deps, calls } = createDeps(true);
    for (const year of [1999, 2101, 2027.5, '2027']) {
      const response = await handleNewYearPortalRequest(deps, NEW_YEAR_ANNOUNCE_POST_PATH, {
        ...goldenBody(),
        year,
        idempotencyKey: `new-year-announce:${String(year)}:${GOLDEN_CONTENT_DIGEST}`,
      });
      expect(response.httpStatus).toBe(400);
      expect(response.payload).toEqual({ status: 'error', error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });

  it('rejects idempotency keys with mismatched year, hash, or namespace with 400', async () => {
    const { deps, calls } = createDeps(true);
    const badKeys = [
      `new-year-announce:2028:${GOLDEN_CONTENT_DIGEST}`,
      `new-year-announce:${GOLDEN_YEAR}:${'0'.repeat(64)}`,
      `new-year-summary:${GOLDEN_YEAR}:${GOLDEN_CONTENT_DIGEST}`,
      `new-year-summary-test:${GOLDEN_YEAR}:${GOLDEN_CONTENT_DIGEST}`,
    ];
    for (const idempotencyKey of badKeys) {
      const response = await handleNewYearPortalRequest(deps, NEW_YEAR_ANNOUNCE_POST_PATH, {
        ...goldenBody(),
        idempotencyKey,
      });
      expect(response.httpStatus).toBe(400);
      expect(response.payload).toEqual({ status: 'error', error: 'invalid_request' });
    }
    expect(calls).toHaveLength(0);
  });

  it('rejects actors outside the guild with 403', async () => {
    const { deps, calls } = createDeps(true);
    const response = await handleNewYearPortalRequest(deps, NEW_YEAR_ANNOUNCE_POST_PATH, {
      ...goldenBody(),
      actorDiscordUserId: OTHER_ACTOR_ID,
    });
    expect(response.httpStatus).toBe(403);
    expect(response.payload).toEqual({ status: 'error', error: 'actor_not_in_guild' });
    expect(calls).toHaveLength(0);
  });

  it('returns 503 when postAnnounce operation is not wired', async () => {
    const { deps } = createDeps(true);
    deps.operations = { postSummary: async () => ({ status: 'unavailable' }) };
    const response = await handleNewYearPortalRequest(
      deps,
      NEW_YEAR_ANNOUNCE_POST_PATH,
      goldenBody(),
    );
    expect(response.httpStatus).toBe(503);
  });
});
