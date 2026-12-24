import { describe, expect, it, vi } from 'vitest';
import {
  createModerationAutomaticEvents,
  executeAutomaticDiscordAction,
} from './automatic-runtime.js';
import type { ModerationPrismaClient, ModerationTransactionClient } from './service.js';

interface ScoreRow {
  guild_id: string;
  user_id: string;
  detection_id: string | null;
  detection_kind: string;
  points: number;
  idempotency_key: string;
  occurred_at: Date;
  expires_at: Date;
}

interface ThresholdRow {
  guild_id: string;
  user_id: string;
  threshold_points: number;
  action: string;
  idempotency_key: string;
}

// moderation_detection_events / moderation_violation_score_events /
// moderation_violation_threshold_actions の冪等セマンティクスを再現する fake。
function createFakePrisma() {
  let sequence = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
  const detectionIds = new Map<string, string>();
  const scoreRows: ScoreRow[] = [];
  const thresholdRows: ThresholdRow[] = [];

  const queryRaw = async <T>(sql: string, ...values: unknown[]): Promise<T> => {
    if (sql.includes('pg_advisory_xact_lock')) {
      return [{}] as T;
    }
    if (sql.includes('FROM moderation_detection_events')) {
      const key = values[1] as string;
      const id = detectionIds.get(key);
      return (id ? [{ id }] : []) as T;
    }
    if (sql.includes('INSERT INTO moderation_violation_threshold_actions')) {
      const [guildId, userId, thresholdPoints, action, , , key] = values as [
        string,
        string,
        number,
        string,
        string,
        number,
        string,
      ];
      if (thresholdRows.some((row) => row.idempotency_key === key)) return [] as T;
      const row: ThresholdRow = {
        guild_id: guildId,
        user_id: userId,
        threshold_points: thresholdPoints,
        action,
        idempotency_key: key,
      };
      thresholdRows.push(row);
      return [
        { id: uuid(), ...row, score_event_id: '', score_after: 0, created_at: new Date() },
      ] as T;
    }
    if (sql.includes('COALESCE(SUM(points), 0) AS current_score')) {
      const [guildId, userId, at] = values as [string, string, Date];
      const sum = scoreRows
        .filter(
          (row) =>
            row.guild_id === guildId &&
            row.user_id === userId &&
            row.expires_at.getTime() > at.getTime(),
        )
        .reduce((total, row) => total + row.points, 0);
      return [{ current_score: sum }] as T;
    }
    if (sql.includes('FROM moderation_violation_score_events')) {
      const [guildId, key] = values as [string, string];
      const row = scoreRows.find(
        (candidate) => candidate.guild_id === guildId && candidate.idempotency_key === key,
      );
      return (row ? [{ id: uuid(), ...row, created_at: new Date() }] : []) as T;
    }
    throw new Error(`未対応のクエリ: ${sql.slice(0, 80)}`);
  };

  const executeRaw = async (sql: string, ...values: unknown[]): Promise<number> => {
    if (sql.includes('INSERT INTO moderation_detection_events')) {
      const key = values[9] as string;
      if (detectionIds.has(key)) return 0;
      detectionIds.set(key, uuid());
      return 1;
    }
    if (sql.includes('INSERT INTO moderation_violation_score_events')) {
      const [guildId, userId, detectionId, kind, points, key, occurredAt, expiresAt] = values as [
        string,
        string,
        string,
        string,
        number,
        string,
        Date,
        Date,
      ];
      if (scoreRows.some((row) => row.idempotency_key === key)) return 0;
      scoreRows.push({
        guild_id: guildId,
        user_id: userId,
        detection_id: detectionId,
        detection_kind: kind,
        points,
        idempotency_key: key,
        occurred_at: occurredAt,
        expires_at: expiresAt,
      });
      return 1;
    }
    throw new Error(`未対応の実行: ${sql.slice(0, 80)}`);
  };

  const tx = {
    $queryRawUnsafe: queryRaw,
    $executeRawUnsafe: executeRaw,
    auditLog: { create: vi.fn(async () => ({})) },
  } as unknown as ModerationTransactionClient;
  const prisma = {
    $queryRawUnsafe: queryRaw,
    $executeRawUnsafe: executeRaw,
    $transaction: async <T>(callback: (client: ModerationTransactionClient) => Promise<T>) =>
      callback(tx),
    auditLog: { create: vi.fn(async () => ({})) },
  } as unknown as ModerationPrismaClient;

  return { prisma, scoreRows, thresholdRows };
}

function createMessage(id: string, createdTimestamp: number) {
  return {
    id,
    guildId: '100',
    guild: {
      id: '100',
      name: 'test',
      ownerId: '999',
      members: {
        me: {
          id: '900',
          permissions: { has: () => true },
          roles: { highest: { position: 10 } },
        },
      },
      roles: { cache: { get: () => undefined } },
      channels: { cache: { get: () => undefined } },
    },
    channelId: '500',
    content: 'badword',
    createdTimestamp,
    webhookId: null,
    system: false,
    deletable: true,
    author: { id: '200', bot: false, send: vi.fn(async () => undefined) },
    member: {
      id: '200',
      user: { id: '200', bot: false },
      roles: { cache: { has: () => false }, highest: { position: 1 } },
    },
    mentions: { users: { size: 0 }, roles: { size: 0 }, everyone: false },
    delete: vi.fn(async () => undefined),
  };
}

async function runMessageCreate(
  config: Record<string, unknown>,
  prisma: ModerationPrismaClient,
  message: ReturnType<typeof createMessage>,
) {
  const context = {
    config,
    guildId: '100',
    prisma,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    client: { user: null },
  };
  const events = createModerationAutomaticEvents(context as never);
  const handler = events.find((event) => event.event === 'messageCreate');
  expect(handler).toBeDefined();
  await handler!.handler(context as never, message);
}

const BASE_CONFIG = {
  automaticMode: 'observe',
  autoContainsWords: ['badword'],
  violationScoreEnabled: true,
  violationScorePoints: [{ kind: 'word_contains', points: 5 }],
  violationScoreThresholds: [
    { points: 5, action: 'warn', timeoutMinutes: 10 },
    { points: 10, action: 'timeout', timeoutMinutes: 10 },
  ],
};

describe('Moderation violation score runtime', () => {
  it('点数制 OFF の Guild では検知を記録しても台帳に何も書かれない', async () => {
    const { prisma, scoreRows, thresholdRows } = createFakePrisma();
    const { violationScoreEnabled: _ignored, ...offConfig } = BASE_CONFIG;
    await runMessageCreate(offConfig, prisma, createMessage('1', 1_700_000_000_000));
    expect(scoreRows).toHaveLength(0);
    expect(thresholdRows).toHaveLength(0);
  });

  it('同一メッセージの再処理では加算も閾値処置も二重に発火しない', async () => {
    const { prisma, scoreRows, thresholdRows } = createFakePrisma();
    const message = createMessage('1', 1_700_000_000_000);
    await runMessageCreate(BASE_CONFIG, prisma, message);
    await runMessageCreate(BASE_CONFIG, prisma, message);
    expect(scoreRows).toHaveLength(1);
    expect(thresholdRows).toHaveLength(1);
    expect(thresholdRows[0]?.action).toBe('warn');
  });

  it('閾値は累積が新たに跨いだ時だけ発火し、到達済みは再発火しない', async () => {
    const { prisma, scoreRows, thresholdRows } = createFakePrisma();
    await runMessageCreate(BASE_CONFIG, prisma, createMessage('1', 1_700_000_000_000));
    await runMessageCreate(BASE_CONFIG, prisma, createMessage('2', 1_700_000_060_000));
    await runMessageCreate(BASE_CONFIG, prisma, createMessage('3', 1_700_000_120_000));
    expect(scoreRows).toHaveLength(3);
    // 5点到達で warn、10点到達で timeout、15点では新規の到達がないので発火しない
    expect(thresholdRows.map((row) => row.action)).toEqual(['warn', 'timeout']);
  });
});

describe('executeAutomaticDiscordAction の timeout', () => {
  function createTimeoutMessage(communicationDisabledUntil: Date | null) {
    const timeout = vi.fn(async (_durationMs: number, _reason?: string) => undefined);
    const message = {
      member: {
        id: '200',
        user: { id: '200', bot: false },
        roles: { cache: { has: () => false }, highest: { position: 1 } },
        communicationDisabledUntil,
        timeout,
      },
    };
    return { message, timeout };
  }

  const timeoutPolicy = {
    selector: 'test',
    action: 'timeout' as const,
    severity: 'high' as const,
    timeoutMinutes: 10,
    roleId: null,
    warningMessage: null,
    banDeleteMessageSeconds: 0,
  };

  it('既存のタイムアウト期限が要求より後なら短縮しない', async () => {
    const { message, timeout } = createTimeoutMessage(new Date(Date.now() + 60 * 60 * 1000));
    await executeAutomaticDiscordAction(message as never, timeoutPolicy, 'reason');
    expect(timeout).toHaveBeenCalledTimes(1);
    const duration = timeout.mock.calls[0]?.[0] as number;
    // 既存期限（約60分後）を下回らない長さで再設定される
    expect(duration).toBeGreaterThanOrEqual(59 * 60 * 1000);
    expect(duration).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it('既存の期限が要求より早ければ要求どおり延長する', async () => {
    const { message, timeout } = createTimeoutMessage(new Date(Date.now() + 5 * 60 * 1000));
    await executeAutomaticDiscordAction(message as never, timeoutPolicy, 'reason');
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout.mock.calls[0]?.[0]).toBe(10 * 60 * 1000);
  });

  it('タイムアウト未適用なら要求どおりの長さを設定する', async () => {
    const { message, timeout } = createTimeoutMessage(null);
    await executeAutomaticDiscordAction(message as never, timeoutPolicy, 'reason');
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(timeout.mock.calls[0]?.[0]).toBe(10 * 60 * 1000);
  });
});
