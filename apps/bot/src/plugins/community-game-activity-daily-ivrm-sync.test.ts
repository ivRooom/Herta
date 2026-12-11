import { createHmac } from 'node:crypto';
import type { PrismaClient } from '@herta/db';
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '@herta/logger';
import type { ActivityDailySyncConfig } from './community-activity-daily-ivrm-sync.js';
import {
  buildGameActivityDailySyncRequest,
  collectGameActivityDailyRows,
  collectGameActivityDailyRowsForRange,
  pushGameActivityDailyToIvrmWeb,
  type GameActivityDailyRow,
} from './community-game-activity-daily-ivrm-sync.js';

const GUILD_ID = '964326043420872704';
const config: ActivityDailySyncConfig = {
  apiBaseUrl: 'https://api.ivrm.jp',
  secret: 'test-secret',
  guildId: GUILD_ID,
};

const rows: GameActivityDailyRow[] = [
  {
    discordUserId: '123456789012345678',
    activityDate: '2026-12-01',
    activityName: '原神',
    seconds: 3600,
  },
  {
    discordUserId: '123456789012345678',
    activityDate: '2026-12-01',
    activityName: 'VALORANT',
    seconds: 600,
  },
];

function silentLogger(): Logger {
  return { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
}

describe('collectGameActivityDailyRows', () => {
  it('community_game_activity_daily を (user, date, activity_name, seconds) 行へ変換し安定順で返す', async () => {
    const communityGameActivityDaily = {
      findMany: vi.fn().mockResolvedValue([
        {
          userId: 'u1',
          activityDate: new Date('2026-11-23T00:00:00.000Z'),
          activityName: '原神',
          value: 3600n,
        },
        {
          userId: 'u1',
          activityDate: new Date('2026-11-23T00:00:00.000Z'),
          activityName: 'VALORANT',
          value: 600n,
        },
        {
          userId: 'u2',
          activityDate: new Date('2026-11-22T00:00:00.000Z'),
          activityName: '原神',
          value: 60n,
        },
        // 空名・負値は送らない
        {
          userId: 'u2',
          activityDate: new Date('2026-11-22T00:00:00.000Z'),
          activityName: ' ',
          value: 10n,
        },
        {
          userId: 'u2',
          activityDate: new Date('2026-11-22T00:00:00.000Z'),
          activityName: '原神',
          value: -1n,
        },
      ]),
    };
    const prisma = { communityGameActivityDaily } as unknown as PrismaClient;

    // JST では 2026-11-23 19:00 → 窓は 2026-11-16〜2026-11-23
    const collected = await collectGameActivityDailyRows(
      prisma,
      GUILD_ID,
      new Date('2026-11-23T10:00:00.000Z'),
    );

    expect(collected).toEqual([
      { discordUserId: 'u2', activityDate: '2026-11-22', activityName: '原神', seconds: 60 },
      { discordUserId: 'u1', activityDate: '2026-11-23', activityName: 'VALORANT', seconds: 600 },
      { discordUserId: 'u1', activityDate: '2026-11-23', activityName: '原神', seconds: 3600 },
    ]);

    const args = communityGameActivityDaily.findMany.mock.calls[0]![0];
    expect(args.where.guildId).toBe(GUILD_ID);
    expect(args.where.activityDate.gte).toEqual(new Date('2026-11-16T00:00:00.000Z'));
    expect(args.where.activityDate.lte).toEqual(new Date('2026-11-23T00:00:00.000Z'));
  });

  it('範囲 collect は指定期間 (両端含む) で引き、逆転範囲では引かない', async () => {
    const communityGameActivityDaily = { findMany: vi.fn().mockResolvedValue([]) };
    const prisma = { communityGameActivityDaily } as unknown as PrismaClient;

    await collectGameActivityDailyRowsForRange(prisma, GUILD_ID, '2026-01-01', '2026-01-31');
    const args = communityGameActivityDaily.findMany.mock.calls[0]![0];
    expect(args.where.activityDate.gte).toEqual(new Date('2026-01-01T00:00:00.000Z'));
    expect(args.where.activityDate.lte).toEqual(new Date('2026-01-31T00:00:00.000Z'));

    await collectGameActivityDailyRowsForRange(prisma, GUILD_ID, '2026-02-01', '2026-01-01');
    expect(communityGameActivityDaily.findMany).toHaveBeenCalledTimes(1);
  });
});

describe('buildGameActivityDailySyncRequest', () => {
  it('/v1/herta/game-activity-daily 契約と一致するURL・header・bodyを生成する', () => {
    const timestamp = '2026-12-11T10:00:01.000Z';
    const eventId = '018f4b20-8a6f-7a2a-8f4b-1234567890ab';
    const request = buildGameActivityDailySyncRequest(config, eventId, rows, timestamp);

    expect(request.url).toBe('https://api.ivrm.jp/v1/herta/game-activity-daily');
    expect(request.init.method).toBe('POST');
    expect(request.init.headers['X-IVRM-Timestamp']).toBe(timestamp);
    expect(request.init.headers['X-IVRM-Event-Id']).toBe(eventId);
    expect(JSON.parse(request.init.body)).toEqual({
      schemaVersion: 1,
      eventId,
      guildId: GUILD_ID,
      rows,
    });

    const canonical = [
      'POST',
      '/v1/herta/game-activity-daily',
      timestamp,
      eventId,
      request.init.body,
    ].join('\n');
    const expected = createHmac('sha256', config.secret).update(canonical).digest('hex');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
  });

  it('backfill時はbodyにbackfill: trueが付く', () => {
    const request = buildGameActivityDailySyncRequest(
      config,
      'evt',
      rows,
      '2026-12-11T10:00:01.000Z',
      {
        backfill: true,
      },
    );
    expect(JSON.parse(request.init.body).backfill).toBe(true);
  });
});

describe('pushGameActivityDailyToIvrmWeb', () => {
  it('行が無い場合は送信せずtrueを返す', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(pushGameActivityDailyToIvrmWeb(config, [], silentLogger())).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('chunkSizeで行を分割して送る', async () => {
    const many: GameActivityDailyRow[] = Array.from({ length: 5 }, (_, i) => ({
      discordUserId: 'u1',
      activityDate: '2026-12-01',
      activityName: `Game${i}`,
      seconds: 60,
    }));
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      pushGameActivityDailyToIvrmWeb(config, many, silentLogger(), { chunkSize: 2 }),
    ).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const sizes = fetchMock.mock.calls.map(
      (call) => (JSON.parse((call[1] as { body: string }).body) as { rows: unknown[] }).rows.length,
    );
    expect(sizes).toEqual([2, 2, 1]);
    vi.unstubAllGlobals();
  });

  it('404は通常モードでは無視するが、treatNotFoundAsFailureでは失敗にする', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    await expect(pushGameActivityDailyToIvrmWeb(config, rows, silentLogger())).resolves.toBe(true);
    await expect(
      pushGameActivityDailyToIvrmWeb(config, rows, silentLogger(), {
        backfill: true,
        treatNotFoundAsFailure: true,
      }),
    ).resolves.toBe(false);
    vi.unstubAllGlobals();
  });

  it('5xxはwarnを出してfalseを返すが例外は投げない', async () => {
    const logger = silentLogger();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 502 })));
    await expect(pushGameActivityDailyToIvrmWeb(config, rows, logger)).resolves.toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});
