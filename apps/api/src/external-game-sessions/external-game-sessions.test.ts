import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  buildExternalGameSessionsSignature,
  verifyExternalGameSessionsRequest,
} from './external-game-sessions-auth';
import { ExternalGameSessionsGuard } from './external-game-sessions.guard';
import {
  ExternalGameSessionsService,
  type ExternalGameSessionRow,
  type ExternalGameSessionsPrismaClient,
} from './external-game-sessions.service';

const GUILD_ID = '111111111111111111';
const OTHER_GUILD_ID = '222222222222222222';
const USER_ID = '333333333333333333';
const SECRET = 'test-secret-value-with-32-plus-chars!!';
const PATH = '/api/v1/external-game-sessions/events';
const NOW = new Date('2026-12-24T03:00:00.000Z'); // JST 12:00

const EVENT_START = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EVENT_STOP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EVENT_START_2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const EVENT_STOP_2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

interface DailyKey {
  guildId: string;
  userId: string;
  activityName: string;
  applicationId: string;
  activityDate: Date;
  hour?: number;
}

class FakePrisma implements ExternalGameSessionsPrismaClient {
  sessions: ExternalGameSessionRow[] = [];
  daily = new Map<string, bigint>();
  hourly = new Map<string, bigint>();

  async $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T> {
    if (query.includes('SELECT id FROM guilds')) {
      return (values[0] === GUILD_ID ? [{ id: GUILD_ID }] : []) as T;
    }
    return [] as T;
  }

  async $transaction<T>(
    callback: (tx: ExternalGameSessionsPrismaClient) => Promise<T>,
  ): Promise<T> {
    return callback(this);
  }

  communityExternalGameSession = {
    findFirst: async (args: {
      where: Record<string, unknown>;
    }): Promise<ExternalGameSessionRow | null> => {
      const where = args.where;
      if (Array.isArray(where.OR)) {
        const conditions = where.OR as Array<Record<string, string>>;
        return (
          this.sessions.find((row) =>
            conditions.some(
              (condition) =>
                (condition.startEventId !== undefined &&
                  row.startEventId === condition.startEventId) ||
                (condition.endEventId !== undefined && row.endEventId === condition.endEventId),
            ),
          ) ?? null
        );
      }
      return (
        this.sessions.find(
          (row) =>
            row.guildId === where.guildId &&
            row.userId === where.userId &&
            row.activityName === where.activityName &&
            (where.endedAt === null ? row.endedAt === null : true),
        ) ?? null
      );
    },
    create: async (args: { data: Record<string, unknown> }): Promise<ExternalGameSessionRow> => {
      const data = args.data;
      if (this.sessions.some((row) => row.startEventId === data.startEventId)) {
        throw Object.assign(new Error('unique violation'), { code: 'P2002' });
      }
      const row: ExternalGameSessionRow = {
        id: String(data.id),
        guildId: String(data.guildId),
        userId: String(data.userId),
        activityName: String(data.activityName),
        source: String(data.source),
        startedAt: data.startedAt as Date,
        endedAt: null,
        endReason: null,
        startEventId: String(data.startEventId),
        endEventId: null,
        createdAt: NOW,
        updatedAt: NOW,
      };
      this.sessions.push(row);
      return row;
    },
    update: async (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }): Promise<ExternalGameSessionRow> => {
      const row = this.sessions.find((candidate) => candidate.id === args.where.id);
      if (!row) throw new Error('not found');
      row.endedAt = args.data.endedAt as Date;
      row.endReason = args.data.endReason as string;
      row.endEventId = args.data.endEventId as string | null;
      return row;
    },
  };

  private upsertInto(store: Map<string, bigint>) {
    return async (args: {
      where: Record<string, unknown>;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<unknown> => {
      const where = Object.values(args.where)[0] as DailyKey;
      const key = [
        where.guildId,
        where.userId,
        where.activityName,
        where.applicationId,
        where.activityDate.toISOString(),
        where.hour ?? '',
      ].join('|');
      const increment = (args.update.value as { increment: bigint }).increment;
      store.set(key, (store.get(key) ?? 0n) + increment);
      return {};
    };
  }

  communityGameActivityDaily = { upsert: this.upsertInto(this.daily) };
  communityGameActivityHourlyDaily = { upsert: this.upsertInto(this.hourly) };

  dailyValue(activityDateIso: string): bigint {
    for (const [key, value] of this.daily) {
      if (key.includes(activityDateIso)) return value;
    }
    return 0n;
  }
}

function startBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    discordUserId: USER_ID,
    guildId: GUILD_ID,
    eventId: EVENT_START,
    event: 'start',
    game: '原神',
    occurredAt: NOW.toISOString(),
    ...overrides,
  };
}

function signedHeaders(body: string, secret: string | undefined, timestamp = NOW.toISOString()) {
  return {
    secret,
    method: 'POST',
    path: PATH,
    timestamp,
    signature: secret
      ? buildExternalGameSessionsSignature(secret, { method: 'POST', path: PATH, timestamp, body })
      : undefined,
    body,
    now: NOW,
  };
}

describe('verifyExternalGameSessionsRequest', () => {
  it('正しい署名を受け付ける', () => {
    const body = JSON.stringify(startBody());
    expect(verifyExternalGameSessionsRequest(signedHeaders(body, SECRET))).toBe('ok');
  });

  it('署名が不正なら unauthorized', () => {
    const body = JSON.stringify(startBody());
    const input = signedHeaders(body, SECRET);
    expect(verifyExternalGameSessionsRequest({ ...input, signature: 'f'.repeat(64) })).toBe(
      'unauthorized',
    );
    // body を改変すると署名が一致しない
    expect(verifyExternalGameSessionsRequest({ ...input, body: `${body} ` })).toBe('unauthorized');
  });

  it('時刻窓 (±5分) を超えたら unauthorized', () => {
    const body = JSON.stringify(startBody());
    const stale = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    expect(verifyExternalGameSessionsRequest(signedHeaders(body, SECRET, stale))).toBe(
      'unauthorized',
    );
  });

  it('シークレット未設定・短すぎる場合は unavailable (fail-closed)', () => {
    const body = JSON.stringify(startBody());
    expect(verifyExternalGameSessionsRequest(signedHeaders(body, undefined))).toBe('unavailable');
    expect(verifyExternalGameSessionsRequest(signedHeaders(body, 'short'))).toBe('unavailable');
  });
});

describe('ExternalGameSessionsGuard', () => {
  function guardWith(secret: string | undefined): ExternalGameSessionsGuard {
    return new ExternalGameSessionsGuard({
      get: () => secret,
    } as never);
  }

  function contextFor(body: string, headers: Record<string, string>) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          originalUrl: PATH,
          url: PATH,
          headers,
          rawBody: Buffer.from(body, 'utf8'),
          body: JSON.parse(body),
        }),
      }),
    } as never;
  }

  it('シークレット未設定なら 503 で全拒否する', () => {
    const body = JSON.stringify(startBody());
    try {
      guardWith(undefined).canActivate(contextFor(body, {}));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(503);
    }
  });

  it('body が 8KB を超えたら 413', () => {
    const body = JSON.stringify(startBody({ game: 'あ'.repeat(9000) }));
    const timestamp = NOW.toISOString();
    const signature = buildExternalGameSessionsSignature(SECRET, {
      method: 'POST',
      path: PATH,
      timestamp,
      body,
    });
    try {
      guardWith(SECRET).canActivate(
        contextFor(body, { 'x-ivrm-timestamp': timestamp, 'x-ivrm-signature': signature }),
      );
      expect.unreachable();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(413);
    }
  });
});

describe('ExternalGameSessionsService', () => {
  it('開始→終了で日次と時間帯別へ加算される', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    const started = await service.handleEvent(startBody(), NOW);
    expect(started.state).toBe('started');

    const stopAt = new Date(NOW.getTime() + 90 * 60 * 1000);
    const stopped = await service.handleEvent(
      startBody({ eventId: EVENT_STOP, event: 'stop', occurredAt: stopAt.toISOString() }),
      stopAt,
    );
    expect(stopped.state).toBe('stopped');
    expect(stopped.countedSeconds).toBe(5400);
    expect(prisma.dailyValue('2026-12-24')).toBe(5400n);
    // JST 12:00-13:30 → hour 12 が 3600、hour 13 が 1800
    const hourlyTotal = [...prisma.hourly.values()].reduce((a, b) => a + b, 0n);
    expect(hourlyTotal).toBe(5400n);
    expect(prisma.sessions[0]?.endReason).toBe('closed');
    expect(prisma.sessions[0]?.endEventId).toBe(EVENT_STOP);
  });

  it('JST 日跨ぎは 0:00 で分割される (23:00→翌1:00)', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    const start = new Date('2026-12-24T14:00:00.000Z');
    await service.handleEvent(startBody({ occurredAt: start.toISOString() }), start);
    const stop = new Date('2026-12-24T16:00:00.000Z');
    const stopped = await service.handleEvent(
      startBody({ eventId: EVENT_STOP, event: 'stop', occurredAt: stop.toISOString() }),
      stop,
    );
    expect(stopped.countedSeconds).toBe(7200);
    expect(prisma.dailyValue('2026-12-24')).toBe(3600n);
    expect(prisma.dailyValue('2026-12-25')).toBe(3600n);
  });

  it('同ゲームの再開始は旧セッションを superseded で締める', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await service.handleEvent(startBody(), NOW);
    const second = new Date(NOW.getTime() + 30 * 60 * 1000);
    const restarted = await service.handleEvent(
      startBody({ eventId: EVENT_START_2, occurredAt: second.toISOString() }),
      second,
    );
    expect(restarted.state).toBe('started');
    expect(restarted.countedSeconds).toBe(1800);
    expect(prisma.sessions).toHaveLength(2);
    expect(prisma.sessions[0]?.endReason).toBe('superseded');
    expect(prisma.sessions[1]?.endedAt).toBeNull();
  });

  it('別ゲームの開始は進行中セッションを締めない', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await service.handleEvent(startBody(), NOW);
    await service.handleEvent(
      startBody({ eventId: EVENT_START_2, game: '崩壊：スターレイル' }),
      NOW,
    );
    expect(prisma.sessions.filter((row) => row.endedAt === null)).toHaveLength(2);
  });

  it('12時間を超えた分は数えず cap で締める', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await service.handleEvent(startBody(), NOW);
    const stop = new Date(NOW.getTime() + 20 * 60 * 60 * 1000);
    const stopped = await service.handleEvent(
      startBody({ eventId: EVENT_STOP, event: 'stop', occurredAt: stop.toISOString() }),
      stop,
    );
    expect(stopped.countedSeconds).toBe(12 * 3600);
    expect(prisma.sessions[0]?.endReason).toBe('cap');
    expect(prisma.sessions[0]?.endedAt?.toISOString()).toBe(
      new Date(NOW.getTime() + 12 * 3600 * 1000).toISOString(),
    );
  });

  it('同じ eventId の再送は再処理しない (冪等)', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await service.handleEvent(startBody(), NOW);
    const duplicatedStart = await service.handleEvent(startBody(), NOW);
    expect(duplicatedStart.state).toBe('already');
    expect(prisma.sessions).toHaveLength(1);

    const stopAt = new Date(NOW.getTime() + 3600 * 1000);
    const stopBody = startBody({
      eventId: EVENT_STOP,
      event: 'stop',
      occurredAt: stopAt.toISOString(),
    });
    await service.handleEvent(stopBody, stopAt);
    const duplicatedStop = await service.handleEvent(stopBody, stopAt);
    expect(duplicatedStop.state).toBe('already');
    expect(prisma.dailyValue('2026-12-24')).toBe(3600n);
  });

  it('進行中セッションが無い stop は already で 0 秒', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    const result = await service.handleEvent(
      startBody({ eventId: EVENT_STOP_2, event: 'stop' }),
      NOW,
    );
    expect(result.state).toBe('already');
    expect(result.countedSeconds).toBe(0);
  });

  it('存在しない Guild は 404', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await expect(
      service.handleEvent(startBody({ guildId: OTHER_GUILD_ID }), NOW),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('不正な body は 400', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    await expect(service.handleEvent(startBody({ event: 'pause' }), NOW)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      service.handleEvent(startBody({ eventId: 'not-a-uuid' }), NOW),
    ).rejects.toMatchObject({ status: 400 });
    await expect(service.handleEvent(startBody({ game: '  ' }), NOW)).rejects.toMatchObject({
      status: 400,
    });
  });

  it('occurredAt が ±5分を超えてずれていたらサーバー時刻を採用する', async () => {
    const prisma = new FakePrisma();
    const service = new ExternalGameSessionsService(prisma);
    const stale = new Date(NOW.getTime() - 60 * 60 * 1000).toISOString();
    const started = await service.handleEvent(startBody({ occurredAt: stale }), NOW);
    expect(started.state).toBe('started');
    expect(prisma.sessions[0]?.startedAt.toISOString()).toBe(NOW.toISOString());
  });
});
