import type { PrismaClient } from '@herta/db';
import { describe, expect, it } from 'vitest';
import {
  discardGameSessionIfExcluded,
  ensureGameSessionStarted,
  finishGameSession,
  finishVoiceSession,
  gameHourChunks,
  startGameSession,
  startVoiceSession,
  voiceHourChunks,
} from './community-activity.js';

interface GameSessionRow {
  guildId: string;
  userId: string;
  activityName: string;
  applicationId: string;
  startedAt: Date;
}

interface GameDailyKey {
  guildId: string;
  userId: string;
  activityName: string;
  applicationId: string;
  activityDate: Date;
}

interface GameHourlyKey extends GameDailyKey {
  hour: number;
}

interface VoiceSessionRow {
  guildId: string;
  userId: string;
  channelId: string;
  startedAt: Date;
}

interface ActivityDailyKey {
  guildId: string;
  userId: string;
  activityDate: Date;
  metric: string;
}

interface ChannelDailyKey extends ActivityDailyKey {
  channelId: string;
}

interface VoiceHourlyKey {
  guildId: string;
  userId: string;
  activityDate: Date;
  hour: number;
}

/**
 * community_game_sessions / community_game_activity_daily だけを再現する
 * 最小のインメモリPrisma。セッションの開始・破棄・終了加算の相互作用を
 * 実DBなしで検証するために使う。
 */
function createFakePrisma(
  hooks: { onGameSessionFindUnique?: (row: GameSessionRow | null) => void } = {},
) {
  const sessions = new Map<string, GameSessionRow>();
  const daily = new Map<string, bigint>();
  const hourly = new Map<string, bigint>();
  const voiceSessions = new Map<string, VoiceSessionRow>();
  const activityDaily = new Map<string, bigint>();
  const channelDaily = new Map<string, bigint>();
  const voiceHourly = new Map<string, bigint>();
  const sessionKey = (guildId: string, userId: string) => `${guildId}:${userId}`;
  const dailyKey = (key: GameDailyKey) =>
    `${key.guildId}:${key.userId}:${key.activityName}:${key.applicationId}:${key.activityDate.toISOString()}`;
  const hourlyKey = (key: GameHourlyKey) => `${dailyKey(key)}:${key.hour}`;
  const activityDailyKey = (key: ActivityDailyKey) =>
    `${key.guildId}:${key.userId}:${key.activityDate.toISOString()}:${key.metric}`;
  const channelDailyKey = (key: ChannelDailyKey) =>
    `${key.guildId}:${key.channelId}:${key.userId}:${key.activityDate.toISOString()}:${key.metric}`;
  const voiceHourlyKey = (key: VoiceHourlyKey) =>
    `${key.guildId}:${key.userId}:${key.activityDate.toISOString()}:${key.hour}`;

  const prisma = {
    communityGameSession: {
      findUnique: async ({
        where,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
      }) => {
        const row =
          sessions.get(sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId)) ??
          null;
        hooks.onGameSessionFindUnique?.(row);
        return row;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
        create: GameSessionRow;
        update: { activityName: string; applicationId: string; startedAt: Date };
      }) => {
        const key = sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId);
        const existing = sessions.get(key);
        if (existing) {
          existing.activityName = update.activityName;
          existing.applicationId = update.applicationId;
          existing.startedAt = update.startedAt;
          return existing;
        }
        sessions.set(key, { ...create });
        return create;
      },
      delete: async ({
        where,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
      }) => {
        const key = sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId);
        const row = sessions.get(key);
        sessions.delete(key);
        return row;
      },
      deleteMany: async ({
        where,
      }: {
        where: {
          guildId: string;
          userId?: string;
          activityName?: string;
          applicationId?: string;
          startedAt?: Date;
        };
      }) => {
        let count = 0;
        for (const [key, row] of sessions) {
          if (row.guildId !== where.guildId) continue;
          if (where.userId !== undefined && row.userId !== where.userId) continue;
          if (where.activityName !== undefined && row.activityName !== where.activityName) continue;
          if (where.applicationId !== undefined && row.applicationId !== where.applicationId)
            continue;
          if (
            where.startedAt !== undefined &&
            row.startedAt.getTime() !== where.startedAt.getTime()
          )
            continue;
          sessions.delete(key);
          count += 1;
        }
        return { count };
      },
    },
    communityGameActivityDaily: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId_activityName_applicationId_activityDate: GameDailyKey };
        create: GameDailyKey & { value: bigint };
        update: { value: { increment: bigint } };
      }) => {
        const key = dailyKey(where.guildId_userId_activityName_applicationId_activityDate);
        const current = daily.get(key);
        if (current === undefined) {
          daily.set(key, create.value);
          return { ...create };
        }
        const next = current + update.value.increment;
        daily.set(key, next);
        return { value: next };
      },
    },
    communityGameActivityHourlyDaily: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId_activityName_applicationId_activityDate_hour: GameHourlyKey };
        create: GameHourlyKey & { value: bigint };
        update: { value: { increment: bigint } };
      }) => {
        const key = hourlyKey(where.guildId_userId_activityName_applicationId_activityDate_hour);
        const current = hourly.get(key);
        if (current === undefined) {
          hourly.set(key, create.value);
          return { ...create };
        }
        const next = current + update.value.increment;
        hourly.set(key, next);
        return { value: next };
      },
    },
    communityVoiceSession: {
      findUnique: async ({
        where,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
      }) => {
        return (
          voiceSessions.get(
            sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId),
          ) ?? null
        );
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
        create: VoiceSessionRow;
        update: { channelId: string; startedAt: Date };
      }) => {
        const key = sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId);
        const existing = voiceSessions.get(key);
        if (existing) {
          existing.channelId = update.channelId;
          existing.startedAt = update.startedAt;
          return existing;
        }
        voiceSessions.set(key, { ...create });
        return create;
      },
      delete: async ({
        where,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
      }) => {
        const key = sessionKey(where.guildId_userId.guildId, where.guildId_userId.userId);
        const row = voiceSessions.get(key);
        voiceSessions.delete(key);
        return row;
      },
    },
    communityActivityDaily: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId_activityDate_metric: ActivityDailyKey };
        create: ActivityDailyKey & { value: bigint };
        update: { value: { increment: bigint } };
      }) => {
        const key = activityDailyKey(where.guildId_userId_activityDate_metric);
        const current = activityDaily.get(key);
        if (current === undefined) {
          activityDaily.set(key, create.value);
          return { ...create };
        }
        const next = current + update.value.increment;
        activityDaily.set(key, next);
        return { value: next };
      },
    },
    communityActivityChannelDaily: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_channelId_userId_activityDate_metric: ChannelDailyKey };
        create: ChannelDailyKey & { value: bigint };
        update: { value: { increment: bigint } };
      }) => {
        const key = channelDailyKey(where.guildId_channelId_userId_activityDate_metric);
        const current = channelDaily.get(key);
        if (current === undefined) {
          channelDaily.set(key, create.value);
          return { ...create };
        }
        const next = current + update.value.increment;
        channelDaily.set(key, next);
        return { value: next };
      },
    },
    communityVoiceActivityHourlyDaily: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId_activityDate_hour: VoiceHourlyKey };
        create: VoiceHourlyKey & { value: bigint };
        update: { value: { increment: bigint } };
      }) => {
        const key = voiceHourlyKey(where.guildId_userId_activityDate_hour);
        const current = voiceHourly.get(key);
        if (current === undefined) {
          voiceHourly.set(key, create.value);
          return { ...create };
        }
        const next = current + update.value.increment;
        voiceHourly.set(key, next);
        return { value: next };
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<number>) => fn(prisma),
  };

  return {
    prisma: prisma as unknown as PrismaClient,
    sessions,
    daily,
    hourly,
    voiceSessions,
    activityDaily,
    channelDaily,
    voiceHourly,
  };
}

const GUILD_ID = '100000000000000001';
const USER_ID = '200000000000000002';
// 2026-11-23 10:00 JST (同一JST日内に収まる時刻だけを使う)
const T0 = new Date('2026-11-23T01:00:00.000Z');

function dailySeconds(daily: Map<string, bigint>, activityName: string): number {
  let total = 0;
  for (const [key, value] of daily) {
    if (key.includes(`:${activityName}:`)) total += Number(value);
  }
  return total;
}

function dailySecondsFor(
  daily: Map<string, bigint>,
  activityName: string,
  applicationId: string,
): number {
  let total = 0;
  for (const [key, value] of daily) {
    if (key.includes(`:${activityName}:${applicationId}:`)) total += Number(value);
  }
  return total;
}

describe('ゲームセッションと除外リストの照合 (#980)', () => {
  it('除外リスト追加後に残ったセッションは加算されず、現在のゲームだけが計測される', async () => {
    const { prisma, daily } = createFakePrisma();
    // 除外される前: [Tracker, Game] のうちTrackerが計測対象でセッション開始
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Valorant Tracker App', T0);
    // 設定変更でTrackerが除外リストへ追加された後のPresenceUpdateを模す:
    // 旧・新presenceは両方ともVALORANTへ解決され差分なしになるが、
    // 保存済みセッションは現在の除外リストと照合して破棄する
    const discarded = await discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, [
      'Valorant Tracker App',
    ]);
    expect(discarded).toBe(true);
    // 破棄後に現在のゲームのセッションを開始する(bot.tsの後続処理)
    const t1 = new Date(T0.getTime() + 600_000);
    await startGameSession(prisma, GUILD_ID, USER_ID, 'VALORANT', t1);
    // ゲーム終了: VALORANTの分だけが加算され、Trackerは加算されない
    const t2 = new Date(T0.getTime() + 3_600_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t2)).resolves.toBe(3_000);
    expect(dailySeconds(daily, 'VALORANT')).toBe(3_000);
    expect(dailySeconds(daily, 'Valorant Tracker App')).toBe(0);
  });

  it('計測対象ゲームが残っていない場合も除外セッションは加算されずに破棄される', async () => {
    const { prisma, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Valorant Tracker App', T0);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, ['Valorant Tracker App']),
    ).resolves.toBe(true);
    const t1 = new Date(T0.getTime() + 3_600_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t1)).resolves.toBe(0);
    expect(daily.size).toBe(0);
  });

  it('除外対象でないセッションは破棄されずstartedAtが保持される', async () => {
    const { prisma, sessions, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'VALORANT', T0);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, ['Valorant Tracker App']),
    ).resolves.toBe(false);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.startedAt).toEqual(T0);
    const t1 = new Date(T0.getTime() + 3_600_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t1)).resolves.toBe(3_600);
    expect(dailySeconds(daily, 'VALORANT')).toBe(3_600);
  });

  it('セッションが無い場合と除外リストが空の場合は何もしない', async () => {
    const { prisma } = createFakePrisma();
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, ['Valorant Tracker App']),
    ).resolves.toBe(false);
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Valorant Tracker App', T0);
    await expect(discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, [])).resolves.toBe(false);
  });

  it('除外判定はセッション名の大文字小文字と前後空白を区別しない', async () => {
    const { prisma } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'valorant tracker app', T0);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, [' Valorant Tracker App ']),
    ).resolves.toBe(true);
  });

  it('読み取り後に並行処理が差し替えた新しいセッションは削除しない', async () => {
    let swapped = false;
    const { prisma, sessions } = createFakePrisma({
      onGameSessionFindUnique: (row) => {
        if (!row || swapped) return;
        swapped = true;
        // 読み取りと削除の間に、並行するPresenceUpdateが新しい
        // セッションへ差し替えた状況を模す
        sessions.set(`${GUILD_ID}:${USER_ID}`, {
          guildId: GUILD_ID,
          userId: USER_ID,
          activityName: 'VALORANT',
          applicationId: '',
          startedAt: new Date(T0.getTime() + 60_000),
        });
      },
    });
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Valorant Tracker App', T0);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, ['Valorant Tracker App']),
    ).resolves.toBe(false);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.activityName).toBe('VALORANT');
  });

  it('セッションが無い場合だけensureGameSessionStartedが開始し、既存は保持する', async () => {
    const { prisma, sessions } = createFakePrisma();
    // セッション無し: 開始される
    await expect(ensureGameSessionStarted(prisma, GUILD_ID, USER_ID, 'VALORANT', T0)).resolves.toBe(
      true,
    );
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.startedAt).toEqual(T0);
    // 同名の既存セッション: startedAtが保持される
    const later = new Date(T0.getTime() + 600_000);
    await expect(
      ensureGameSessionStarted(prisma, GUILD_ID, USER_ID, 'VALORANT', later),
    ).resolves.toBe(false);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.startedAt).toEqual(T0);
    // 別名の既存セッションにも触れない
    await expect(
      ensureGameSessionStarted(prisma, GUILD_ID, USER_ID, 'Overwatch', later),
    ).resolves.toBe(false);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.activityName).toBe('VALORANT');
  });
});

describe('ゲームセッションのapplication_id伝播 (#1060 S7a)', () => {
  const APP_ID = '100000000000000001';
  const OTHER_APP_ID = '100000000000000002';

  it('application_idがセッションから日次へ伝播する', async () => {
    const { prisma, sessions, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Genshin Impact', T0, APP_ID);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.applicationId).toBe(APP_ID);
    const t1 = new Date(T0.getTime() + 3_600_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t1)).resolves.toBe(3_600);
    expect(dailySecondsFor(daily, 'Genshin Impact', APP_ID)).toBe(3_600);
    expect(dailySecondsFor(daily, 'Genshin Impact', '')).toBe(0);
  });

  it('application_idが無い(null)場合は番兵の空文字列で記録される', async () => {
    const { prisma, sessions, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Some Game', T0);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.applicationId).toBe('');
    const t1 = new Date(T0.getTime() + 1_800_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t1)).resolves.toBe(1_800);
    expect(dailySecondsFor(daily, 'Some Game', '')).toBe(1_800);
  });

  it('同名でもapplication_idが違えば日次では分かれて記録され、名前合算は一致する', async () => {
    const { prisma, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Genshin Impact', T0, APP_ID);
    const t1 = new Date(T0.getTime() + 3_600_000);
    await finishGameSession(prisma, GUILD_ID, USER_ID, t1);
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Genshin Impact', t1, OTHER_APP_ID);
    const t2 = new Date(T0.getTime() + 5_400_000);
    await finishGameSession(prisma, GUILD_ID, USER_ID, t2);
    expect(dailySecondsFor(daily, 'Genshin Impact', APP_ID)).toBe(3_600);
    expect(dailySecondsFor(daily, 'Genshin Impact', OTHER_APP_ID)).toBe(1_800);
    // 名前で合算する既存の読み方(SUM系消費者)は行が分かれても合計が変わらない
    expect(dailySeconds(daily, 'Genshin Impact')).toBe(5_400);
  });

  it('名前が除外でなくてもapplication_idが除外ならセッションは破棄される', async () => {
    const { prisma, daily } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Tracker Clone', T0, APP_ID);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, [], [APP_ID]),
    ).resolves.toBe(true);
    const t1 = new Date(T0.getTime() + 3_600_000);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, t1)).resolves.toBe(0);
    expect(daily.size).toBe(0);
  });

  it('番兵(空文字列)のセッションはid除外では破棄されない', async () => {
    const { prisma, sessions } = createFakePrisma();
    await startGameSession(prisma, GUILD_ID, USER_ID, 'Some Game', T0);
    await expect(
      discardGameSessionIfExcluded(prisma, GUILD_ID, USER_ID, [], [APP_ID]),
    ).resolves.toBe(false);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.startedAt).toEqual(T0);
  });

  it('ensureGameSessionStartedもapplication_idを伝播する', async () => {
    const { prisma, sessions } = createFakePrisma();
    await expect(
      ensureGameSessionStarted(prisma, GUILD_ID, USER_ID, 'Genshin Impact', T0, APP_ID),
    ).resolves.toBe(true);
    expect(sessions.get(`${GUILD_ID}:${USER_ID}`)?.applicationId).toBe(APP_ID);
  });
});

function hourlySecondsFor(
  hourly: Map<string, bigint>,
  activityName: string,
  dateIso: string,
  hour: number,
): number {
  let total = 0;
  for (const [key, value] of hourly) {
    if (
      key.includes(`:${activityName}:`) &&
      key.includes(`:${dateIso}T00:00:00.000Z:`) &&
      key.endsWith(`:${hour}`)
    )
      total += Number(value);
  }
  return total;
}

describe('ゲームセッションの時間帯別収集 (#1139)', () => {
  it('gameHourChunksはJSTの時間境界で割り、日付合算が日次按分と一致する', () => {
    // 2026-11-23 22:30 JST → 2026-11-24 01:15 JST (日付も時間もまたぐ)
    const start = new Date('2026-11-23T13:30:00.000Z');
    const end = new Date('2026-11-23T16:15:00.000Z');
    const chunks = gameHourChunks(start, end);
    expect(
      chunks.map((chunk) => ({
        date: chunk.date.toISOString().slice(0, 10),
        hour: chunk.hour,
        seconds: chunk.seconds,
      })),
    ).toEqual([
      { date: '2026-11-23', hour: 22, seconds: 1800 },
      { date: '2026-11-23', hour: 23, seconds: 3600 },
      { date: '2026-11-24', hour: 0, seconds: 3600 },
      { date: '2026-11-24', hour: 1, seconds: 900 },
    ]);
    // 日付で合算すると日次按分 (voiceChunks) の 11/23: 5400 / 11/24: 4500 と一致
    const byDate = new Map<string, number>();
    for (const chunk of chunks) {
      const key = chunk.date.toISOString().slice(0, 10);
      byDate.set(key, (byDate.get(key) ?? 0) + chunk.seconds);
    }
    expect(byDate.get('2026-11-23')).toBe(5400);
    expect(byDate.get('2026-11-24')).toBe(4500);
  });

  it('正時ちょうどの開始・終了では空チャンクを作らない', () => {
    const start = new Date('2026-11-23T01:00:00.000Z'); // 10:00 JST
    const end = new Date('2026-11-23T03:00:00.000Z'); // 12:00 JST
    expect(gameHourChunks(start, end)).toEqual([
      { date: new Date('2026-11-23T00:00:00.000Z'), hour: 10, seconds: 3600 },
      { date: new Date('2026-11-23T00:00:00.000Z'), hour: 11, seconds: 3600 },
    ]);
    expect(gameHourChunks(start, start)).toEqual([]);
  });

  it('finishGameSessionは日次と時間帯へ同じ合計を同時加算する', async () => {
    const { prisma, daily, hourly } = createFakePrisma();
    // 2026-11-23 22:30 JST 開始、翌 00:30 JST 終了
    const start = new Date('2026-11-23T13:30:00.000Z');
    const end = new Date('2026-11-23T15:30:00.000Z');
    await startGameSession(prisma, GUILD_ID, USER_ID, 'VALORANT', start);
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, end)).resolves.toBe(7200);
    expect(dailySeconds(daily, 'VALORANT')).toBe(7200);
    expect(hourlySecondsFor(hourly, 'VALORANT', '2026-11-23', 22)).toBe(1800);
    expect(hourlySecondsFor(hourly, 'VALORANT', '2026-11-23', 23)).toBe(3600);
    expect(hourlySecondsFor(hourly, 'VALORANT', '2026-11-24', 0)).toBe(1800);
    // 時間帯側の総和も日次と一致する
    let hourlyTotal = 0;
    for (const value of hourly.values()) hourlyTotal += Number(value);
    expect(hourlyTotal).toBe(7200);
  });

  it('セッションが無い場合は時間帯へも何も書かない', async () => {
    const { prisma, hourly } = createFakePrisma();
    await expect(finishGameSession(prisma, GUILD_ID, USER_ID, T0)).resolves.toBe(0);
    expect(hourly.size).toBe(0);
  });
});

const CHANNEL_ID = '300000000000000003';

function voiceHourlySecondsFor(
  voiceHourly: Map<string, bigint>,
  dateIso: string,
  hour: number,
): number {
  let total = 0;
  for (const [key, value] of voiceHourly) {
    if (key.includes(`:${dateIso}T00:00:00.000Z:`) && key.endsWith(`:${hour}`))
      total += Number(value);
  }
  return total;
}

function mapTotal(map: Map<string, bigint>): number {
  let total = 0;
  for (const value of map.values()) total += Number(value);
  return total;
}

describe('VCセッションの時間帯別収集 (#1144)', () => {
  it('voiceHourChunksはJSTの時間境界で割り、日付合算が日次按分と一致する', () => {
    // 2026-11-23 22:30 JST → 2026-11-24 01:15 JST (日付も時間もまたぐ)
    const start = new Date('2026-11-23T13:30:00.000Z');
    const end = new Date('2026-11-23T16:15:00.000Z');
    const chunks = voiceHourChunks(start, end);
    expect(
      chunks.map((chunk) => ({
        date: chunk.date.toISOString().slice(0, 10),
        hour: chunk.hour,
        seconds: chunk.seconds,
      })),
    ).toEqual([
      { date: '2026-11-23', hour: 22, seconds: 1800 },
      { date: '2026-11-23', hour: 23, seconds: 3600 },
      { date: '2026-11-24', hour: 0, seconds: 3600 },
      { date: '2026-11-24', hour: 1, seconds: 900 },
    ]);
    // 日付で合算すると日次按分 (voiceChunks) の 11/23: 5400 / 11/24: 4500 と一致
    const byDate = new Map<string, number>();
    for (const chunk of chunks) {
      const key = chunk.date.toISOString().slice(0, 10);
      byDate.set(key, (byDate.get(key) ?? 0) + chunk.seconds);
    }
    expect(byDate.get('2026-11-23')).toBe(5400);
    expect(byDate.get('2026-11-24')).toBe(4500);
  });

  it('正時ちょうどの開始・終了では空チャンクを作らない', () => {
    const start = new Date('2026-11-23T01:00:00.000Z'); // 10:00 JST
    const end = new Date('2026-11-23T03:00:00.000Z'); // 12:00 JST
    expect(voiceHourChunks(start, end)).toEqual([
      { date: new Date('2026-11-23T00:00:00.000Z'), hour: 10, seconds: 3600 },
      { date: new Date('2026-11-23T00:00:00.000Z'), hour: 11, seconds: 3600 },
    ]);
    expect(voiceHourChunks(start, start)).toEqual([]);
  });

  it('finishVoiceSessionは日次・チャンネル別と時間帯へ同じ合計を同時加算する', async () => {
    const { prisma, activityDaily, channelDaily, voiceHourly } = createFakePrisma();
    // 2026-11-23 22:30 JST 開始、翌 00:30 JST 終了
    const start = new Date('2026-11-23T13:30:00.000Z');
    const end = new Date('2026-11-23T15:30:00.000Z');
    await startVoiceSession(prisma, GUILD_ID, USER_ID, CHANNEL_ID, start);
    await expect(finishVoiceSession(prisma, GUILD_ID, USER_ID, end)).resolves.toBe(7200);
    // 日次・チャンネル別の合計は従来どおり
    expect(mapTotal(activityDaily)).toBe(7200);
    expect(mapTotal(channelDaily)).toBe(7200);
    // 時間帯側も同じ合計で、(日付, hour) ごとに割れている
    expect(voiceHourlySecondsFor(voiceHourly, '2026-11-23', 22)).toBe(1800);
    expect(voiceHourlySecondsFor(voiceHourly, '2026-11-23', 23)).toBe(3600);
    expect(voiceHourlySecondsFor(voiceHourly, '2026-11-24', 0)).toBe(1800);
    expect(mapTotal(voiceHourly)).toBe(7200);
  });

  it('セッションが無い場合は時間帯へも何も書かない', async () => {
    const { prisma, voiceHourly } = createFakePrisma();
    await expect(finishVoiceSession(prisma, GUILD_ID, USER_ID, T0)).resolves.toBe(0);
    expect(voiceHourly.size).toBe(0);
  });
});
