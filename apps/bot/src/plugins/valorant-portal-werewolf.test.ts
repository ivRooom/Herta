import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@herta/db';
import type { Logger } from 'pino';

const repoMocks = vi.hoisted(() => ({
  getValorantWerewolfState: vi.fn(),
  getValorantWerewolfVoteProgress: vi.fn(),
  getValorantWerewolfRevealed: vi.fn(),
  getValorantWerewolfSecretForUser: vi.fn(),
  getValorantWerewolfOwnVote: vi.fn(),
  markValorantWerewolfSecretViewed: vi.fn(),
  openValorantWerewolfVote: vi.fn(),
  castValorantWerewolfVote: vi.fn(),
  abortValorantWerewolfGame: vi.fn(),
}));
vi.mock('./valorant-werewolf-repository.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./valorant-werewolf-repository.js')>();
  return { ...actual, ...repoMocks };
});

const serviceMocks = vi.hoisted(() => ({
  startValorantWerewolf: vi.fn(),
  closeValorantWerewolfRoundAndSettle: vi.fn(),
  retryValorantWerewolfPunishment: vi.fn(),
}));
vi.mock('./valorant-werewolf-service.js', () => ({ ...serviceMocks }));

const sessionMocks = vi.hoisted(() => ({
  getValorantSession: vi.fn(),
}));
vi.mock('./valorant-session-repository.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./valorant-session-repository.js')>();
  return { ...actual, ...sessionMocks };
});

import {
  handleValorantPortalRequest,
  VALORANT_PORTAL_API_PREFIX,
  type ValorantPortalActionRecord,
  type ValorantPortalDeps,
  type ValorantPortalMemberInfo,
  type ValorantPortalPrisma,
} from './valorant-portal-api.js';
import { createValorantPortalWerewolfOperations } from './valorant-portal-werewolf.js';
import type { ValorantPortalDiscordPort } from './valorant.js';

const GUILD_ID = '964326043420872704';
const CHANNEL_ID = '555555555555555555';
const SESSION_ID = 'cfc92874-f6ab-4a68-9acf-c5ecc5010a05';
const CREATOR_ID = '111111111111111111';
const WEREWOLF_ID = '222222222222222222';
const CITIZEN_ID = '333333333333333333';
const OUTSIDER_ID = '444444444444444444';
const PREFIX = VALORANT_PORTAL_API_PREFIX;
const CANARY_TEXT = 'SECRET_TROLL_CANARY_TEXT';
const CANARY_TROLL = {
  itemId: 'troll-item-canary',
  text: CANARY_TEXT,
  rarity: 'rare',
  category: 'settings',
} as const;

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

function sessionFixture(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: SESSION_ID,
    guildId: GUILD_ID,
    channelId: CHANNEL_ID,
    messageId: 'message-1',
    creatorId: CREATOR_ID,
    mode: 'WEREWOLF',
    mapId: null,
    status: 'IN_PROGRESS',
    maxParticipants: 5,
    expiresAt: new Date(now.getTime() + 30 * 60_000),
    voiceChannelId: null,
    vcAutoJoin: false,
    trollOffUserIds: [] as string[],
    rulesVersion: 'werewolf-v1',
    result: null,
    candidates: [],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    participants: [
      { userId: CREATOR_ID, joinedAt: now },
      { userId: WEREWOLF_ID, joinedAt: now },
      { userId: CITIZEN_ID, joinedAt: now },
    ],
    ...overrides,
  };
}

function gameFixture(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    sessionId: SESSION_ID,
    phase: 'PLAYING',
    rosterSnapshot: [
      { userId: CREATOR_ID, displayName: 'Alice' },
      { userId: WEREWOLF_ID, displayName: 'Bob' },
      { userId: CITIZEN_ID, displayName: 'Carol' },
    ],
    currentRound: 0,
    currentCandidateUserIds: [] as string[],
    roundHistory: [],
    firstRoundTally: null,
    voteEndsAt: null,
    assignmentStatus: 'READY',
    assignmentErrorCode: null,
    outcome: null,
    outcomeReason: null,
    accusedUserId: null,
    punishmentUserId: null,
    punishmentStatus: 'NONE',
    punishmentDrawId: null,
    punishmentItemId: null,
    punishmentText: null,
    punishmentRarity: null,
    punishmentCategory: null,
    revealedTrollItemId: null,
    revealedTrollText: null,
    revealedTrollRarity: null,
    revealedTrollCategory: null,
    startedAt: now,
    resolvedAt: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

interface Harness {
  deps: ValorantPortalDeps;
  records: ValorantPortalActionRecord[];
  syncWerewolfCalls: unknown[];
  syncRecruitmentCalls: unknown[];
  game: Record<string, unknown>;
  setGame: (game: Record<string, unknown> | null) => void;
}

function createHarness(options: { werewolfEnabled?: boolean } = {}): Harness {
  const enabled = options.werewolfEnabled ?? true;
  const records: ValorantPortalActionRecord[] = [];
  const syncWerewolfCalls: unknown[] = [];
  const syncRecruitmentCalls: unknown[] = [];
  let game: Record<string, unknown> | null = gameFixture();
  const session = sessionFixture();

  repoMocks.getValorantWerewolfState.mockImplementation(async () =>
    game ? { session, game } : { session, game: null },
  );
  repoMocks.getValorantWerewolfVoteProgress.mockImplementation(async () =>
    game ? { game, votedCount: 1, rosterSize: 3 } : null,
  );
  repoMocks.getValorantWerewolfRevealed.mockResolvedValue(null);
  repoMocks.getValorantWerewolfSecretForUser.mockImplementation(
    async (_prisma: unknown, _guildId: string, _id: string, userId: string) => {
      if (!game) return { kind: 'not_started' };
      if (userId === WEREWOLF_ID) return { kind: 'werewolf', troll: { ...CANARY_TROLL } };
      if (userId === CREATOR_ID || userId === CITIZEN_ID) return { kind: 'citizen' };
      return { kind: 'not_participant' };
    },
  );
  repoMocks.getValorantWerewolfOwnVote.mockResolvedValue(null);
  repoMocks.markValorantWerewolfSecretViewed.mockResolvedValue(undefined);
  repoMocks.openValorantWerewolfVote.mockImplementation(async () => ({
    status: 'ok',
    session,
    game,
  }));
  repoMocks.castValorantWerewolfVote.mockImplementation(async () => ({
    status: 'ok',
    game,
    votedCount: 2,
    rosterSize: 3,
    allVoted: false,
  }));
  repoMocks.abortValorantWerewolfGame.mockImplementation(async () => ({
    status: 'ok',
    changed: true,
    session,
    game,
  }));
  serviceMocks.startValorantWerewolf.mockImplementation(async () => ({
    status: 'ok',
    session,
    game,
  }));
  serviceMocks.closeValorantWerewolfRoundAndSettle.mockImplementation(async () => ({
    status: 'ok',
    kind: 'resolved',
    session,
    game,
  }));
  serviceMocks.retryValorantWerewolfPunishment.mockImplementation(async () => ({
    status: 'ok',
    session,
    game,
  }));
  sessionMocks.getValorantSession.mockResolvedValue(session);

  const config: Record<string, unknown> = enabled
    ? { enabled: true, trollWerewolfEnabled: true, trollRarityFilter: 'rare_plus' }
    : { enabled: true };
  const operationsPrisma = {
    guildPlugin: {
      findUnique: async () => ({ enabled: true, config }),
    },
    valorantPickSession: {
      findMany: async () => [session],
    },
  } as unknown as PrismaClient;

  const discord: ValorantPortalDiscordPort = {
    postRecruitmentMessage: async () => 'message-1',
    syncRecruitment: async (synced) => {
      syncRecruitmentCalls.push(synced);
      return true;
    },
    syncWerewolf: async (synced) => {
      syncWerewolfCalls.push(synced);
      return true;
    },
    publishDrawResult: async () => true,
  };

  const werewolf = createValorantPortalWerewolfOperations({
    prisma: operationsPrisma,
    guildId: GUILD_ID,
    discord,
    logger,
    resolveDisplayNames: async (userIds) =>
      new Map(userIds.map((userId) => [userId, `name-${userId.slice(0, 1)}`])),
    resolveApiConfig: () => null,
  });

  const members = new Map<string, ValorantPortalMemberInfo>([
    [CREATOR_ID, { userId: CREATOR_ID, displayName: 'Alice', isAdmin: false }],
    [WEREWOLF_ID, { userId: WEREWOLF_ID, displayName: 'Bob', isAdmin: false }],
    [CITIZEN_ID, { userId: CITIZEN_ID, displayName: 'Carol', isAdmin: false }],
    [OUTSIDER_ID, { userId: OUTSIDER_ID, displayName: 'Dave', isAdmin: false }],
  ]);

  // transport 側の最小 prisma: 実 DB と同じく mode != WEREWOLF の
  // フィルタを尊重する fake (通常一覧から人狼が漏れないことの確認用)
  const transportPrisma: ValorantPortalPrisma = {
    valorantPickSession: {
      findMany: async (args: unknown) => {
        const { where } = args as { where?: { mode?: { not?: string } } };
        if (where?.mode?.not === 'WEREWOLF') return [];
        return [session] as never;
      },
      findFirst: async () => null,
    },
  };

  return {
    records,
    syncWerewolfCalls,
    syncRecruitmentCalls,
    get game() {
      return game as Record<string, unknown>;
    },
    setGame: (next) => {
      game = next;
    },
    deps: {
      prisma: transportPrisma,
      guildId: GUILD_ID,
      werewolf,
      actions: {
        findSessionIdByIdempotencyKey: async () => null,
        recordAction: async (record) => {
          records.push(record);
        },
      },
      guild: {
        getMember: async (userId) => members.get(userId) ?? null,
        listPostableTextChannels: async () => [],
        listVoiceChannels: async () => [],
        listVoiceChannelMembers: async () => [],
        resolveDisplayNames: async () => new Map(),
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('valorant portal werewolf (S6-W-H, #1078)', () => {
  it('returns a personal view without the secret, even to the werewolf', async () => {
    const harness = createHarness();
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/get`, {
      actorDiscordUserId: WEREWOLF_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(200);
    expect(response.payload['werewolfEnabled']).toBe(true);
    const serialized = JSON.stringify(response.payload);
    expect(serialized).not.toContain(CANARY_TEXT);
    expect(serialized).not.toContain('troll-item-canary');
    const view = response.payload['view'] as {
      viewer: { isWerewolf: boolean | null; secretTroll: unknown };
    };
    // 人狼本人であること (真偽値) は返してよいが、縛り文は view に無い
    expect(view.viewer.isWerewolf).toBe(true);
    expect(view.viewer.secretTroll).toBeNull();
  });

  it('marks citizens as non-werewolf in their own view', async () => {
    const harness = createHarness();
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/get`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(200);
    const view = response.payload['view'] as { viewer: { isWerewolf: boolean | null } };
    expect(view.viewer.isWerewolf).toBe(false);
    expect(JSON.stringify(response.payload)).not.toContain(CANARY_TEXT);
  });

  it('fails closed on every werewolf route while the guild flag is off', async () => {
    const harness = createHarness({ werewolfEnabled: false });
    for (const route of [
      'get',
      'secret',
      'start',
      'vote-open',
      'close',
      'abort',
      'punishment-retry',
    ]) {
      const response = await handleValorantPortalRequest(
        harness.deps,
        `${PREFIX}/werewolf/${route}`,
        { actorDiscordUserId: CREATOR_ID, sessionId: SESSION_ID },
      );
      expect(response.httpStatus).toBe(403);
      expect(response.payload['error']).toBe('werewolf_disabled');
    }
    const vote = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/vote`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
      targetUserId: CITIZEN_ID,
    });
    expect(vote.httpStatus).toBe(403);
    expect(vote.payload['error']).toBe('werewolf_disabled');
  });

  it('serves the secret only to the werewolf and records the view', async () => {
    const harness = createHarness();
    const own = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/secret`, {
      actorDiscordUserId: WEREWOLF_ID,
      sessionId: SESSION_ID,
    });
    expect(own.httpStatus).toBe(200);
    const secret = own.payload['secret'] as { kind: string; troll?: { text: string } };
    expect(secret.kind).toBe('werewolf');
    expect(secret.troll?.text).toBe(CANARY_TEXT);
    expect(repoMocks.markValorantWerewolfSecretViewed).toHaveBeenCalledTimes(1);

    const citizen = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/secret`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
    });
    expect(citizen.httpStatus).toBe(200);
    expect((citizen.payload['secret'] as { kind: string }).kind).toBe('citizen');
    expect(JSON.stringify(citizen.payload)).not.toContain(CANARY_TEXT);
    expect(repoMocks.markValorantWerewolfSecretViewed).toHaveBeenCalledTimes(1);
  });

  it('starts the game with the guild rarity filter and syncs via syncWerewolf only', async () => {
    const harness = createHarness();
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/start`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(200);
    const startArgs = serviceMocks.startValorantWerewolf.mock.calls[0]?.[1] as {
      rarityFilter: string;
    };
    expect(startArgs.rarityFilter).toBe('rare_plus');
    expect(harness.syncWerewolfCalls).toHaveLength(1);
    expect(harness.syncRecruitmentCalls).toHaveLength(0);
    expect(harness.records).toEqual([
      { sessionId: SESSION_ID, actorUserId: CREATOR_ID, action: 'werewolf_start' },
    ]);
    expect(JSON.stringify(response.payload)).not.toContain(CANARY_TEXT);
  });

  it('surfaces assignment_failed so the start can be retried', async () => {
    const harness = createHarness();
    serviceMocks.startValorantWerewolf.mockResolvedValue({
      status: 'assignment_failed',
      code: 'troll_api_unavailable',
      session: sessionFixture(),
      game: gameFixture({ assignmentStatus: 'PENDING' }),
    });
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/start`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(200);
    expect(response.payload['assignmentFailed']).toBe(true);
    expect(response.payload['assignmentCode']).toBe('troll_api_unavailable');
    expect(harness.syncWerewolfCalls).toHaveLength(1);
    expect(harness.syncRecruitmentCalls).toHaveLength(0);
  });

  it('settles inside the vote request once everyone has voted', async () => {
    const harness = createHarness();
    harness.setGame(
      gameFixture({
        phase: 'VOTING',
        currentRound: 1,
        currentCandidateUserIds: [CREATOR_ID, WEREWOLF_ID, CITIZEN_ID],
        voteEndsAt: new Date(Date.now() + 60_000),
      }),
    );
    repoMocks.castValorantWerewolfVote.mockResolvedValue({
      status: 'ok',
      game: harness.game,
      votedCount: 3,
      rosterSize: 3,
      allVoted: true,
    });
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/vote`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
      targetUserId: WEREWOLF_ID,
    });
    expect(response.httpStatus).toBe(200);
    const settleArgs = serviceMocks.closeValorantWerewolfRoundAndSettle.mock.calls[0]?.[1] as {
      reason: string;
    };
    expect(settleArgs.reason).toBe('all_voted');
    expect(harness.syncWerewolfCalls).toHaveLength(1);
    expect(harness.syncRecruitmentCalls).toHaveLength(0);
    expect(harness.records).toEqual([
      { sessionId: SESSION_ID, actorUserId: CITIZEN_ID, action: 'werewolf_vote' },
    ]);
  });

  it('lazy-closes an expired vote instead of casting', async () => {
    const harness = createHarness();
    harness.setGame(
      gameFixture({
        phase: 'VOTING',
        currentRound: 1,
        currentCandidateUserIds: [CREATOR_ID, WEREWOLF_ID, CITIZEN_ID],
        voteEndsAt: new Date(Date.now() - 60_000),
      }),
    );
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/vote`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
      targetUserId: WEREWOLF_ID,
    });
    expect(response.httpStatus).toBe(200);
    expect(response.payload['expired']).toBe(true);
    expect(repoMocks.castValorantWerewolfVote).not.toHaveBeenCalled();
    const settleArgs = serviceMocks.closeValorantWerewolfRoundAndSettle.mock.calls[0]?.[1] as {
      reason: string;
      userId: string;
      isAdmin: boolean;
    };
    expect(settleArgs.reason).toBe('expired');
    expect(settleArgs.userId).toBe(CREATOR_ID);
    expect(settleArgs.isAdmin).toBe(true);
  });

  it('maps vote errors (self vote) to HTTP errors', async () => {
    const harness = createHarness();
    harness.setGame(
      gameFixture({
        phase: 'VOTING',
        currentRound: 1,
        currentCandidateUserIds: [CREATOR_ID, WEREWOLF_ID, CITIZEN_ID],
        voteEndsAt: new Date(Date.now() + 60_000),
      }),
    );
    repoMocks.castValorantWerewolfVote.mockResolvedValue({ status: 'self_vote' });
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/vote`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
      targetUserId: CITIZEN_ID,
    });
    expect(response.httpStatus).toBe(400);
    expect(response.payload['error']).toBe('self_vote');
    expect(harness.records).toHaveLength(0);
  });

  it('maps a forbidden manual close to 403', async () => {
    const harness = createHarness();
    harness.setGame(
      gameFixture({
        phase: 'VOTING',
        currentRound: 1,
        voteEndsAt: new Date(Date.now() + 60_000),
      }),
    );
    serviceMocks.closeValorantWerewolfRoundAndSettle.mockResolvedValue({ status: 'forbidden' });
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/close`, {
      actorDiscordUserId: CITIZEN_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(403);
    expect(response.payload['error']).toBe('forbidden');
  });

  it('opens votes, aborts and retries punishment through their routes', async () => {
    const harness = createHarness();
    const opened = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/vote-open`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(opened.httpStatus).toBe(200);
    const aborted = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/abort`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(aborted.httpStatus).toBe(200);
    const retried = await handleValorantPortalRequest(
      harness.deps,
      `${PREFIX}/werewolf/punishment-retry`,
      { actorDiscordUserId: CREATOR_ID, sessionId: SESSION_ID },
    );
    expect(retried.httpStatus).toBe(200);
    expect(harness.syncWerewolfCalls.length).toBeGreaterThanOrEqual(3);
    expect(harness.syncRecruitmentCalls).toHaveLength(0);
    expect(harness.records.map((record) => record.action)).toEqual([
      'werewolf_vote_open',
      'werewolf_abort',
      'werewolf_punishment_retry',
    ]);
  });

  it('keeps werewolf rooms out of the normal lists and exposes them separately', async () => {
    const harness = createHarness();
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/sessions/list`, {
      actorDiscordUserId: CREATOR_ID,
    });
    expect(response.httpStatus).toBe(200);
    expect(response.payload['werewolfEnabled']).toBe(true);
    expect(response.payload['openSessions']).toEqual([]);
    expect(response.payload['actorSessions']).toEqual([]);
    const werewolfSessions = response.payload['werewolfSessions'] as unknown[];
    expect(werewolfSessions).toHaveLength(1);
    expect(JSON.stringify(response.payload)).not.toContain(CANARY_TEXT);
  });

  it('reports werewolfEnabled=false and no rooms while the flag is off', async () => {
    const harness = createHarness({ werewolfEnabled: false });
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/sessions/list`, {
      actorDiscordUserId: CREATOR_ID,
    });
    expect(response.httpStatus).toBe(200);
    expect(response.payload['werewolfEnabled']).toBe(false);
    expect(response.payload['werewolfSessions']).toEqual([]);
  });

  it('hides non-werewolf sessions from the werewolf routes', async () => {
    const harness = createHarness();
    sessionMocks.getValorantSession.mockResolvedValue(sessionFixture({ mode: 'RANDOM' }));
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/get`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(404);
  });

  it('returns 503 for werewolf routes when the operations are not wired', async () => {
    const harness = createHarness();
    delete harness.deps.werewolf;
    const response = await handleValorantPortalRequest(harness.deps, `${PREFIX}/werewolf/get`, {
      actorDiscordUserId: CREATOR_ID,
      sessionId: SESSION_ID,
    });
    expect(response.httpStatus).toBe(503);
  });
});
