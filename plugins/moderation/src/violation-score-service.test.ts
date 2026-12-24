import { describe, expect, it, vi } from 'vitest';
import {
  getModerationViolationScoreSummary,
  listModerationViolationOffenders,
  listModerationViolationScoreEvents,
  listModerationViolationThresholdActions,
  recordModerationViolationScore,
  recordModerationViolationThresholdAction,
} from './violation-score-service.js';
import type { ModerationPrismaClient, ModerationTransactionClient } from './service.js';

const DETECTION_ID_1 = '11111111-1111-4111-8111-111111111111';
const DETECTION_ID_2 = '22222222-2222-4222-8222-222222222222';
const DETECTION_ID_3 = '33333333-3333-4333-8333-333333333333';
const T0 = new Date('2026-12-23T00:00:00Z');

interface ScoreRow {
  id: string;
  guild_id: string;
  user_id: string;
  detection_id: string | null;
  detection_kind: string;
  points: number;
  idempotency_key: string;
  occurred_at: Date;
  expires_at: Date;
  created_at: Date;
}

interface ThresholdRow {
  id: string;
  guild_id: string;
  user_id: string;
  threshold_points: number;
  action: string;
  score_event_id: string;
  score_after: number;
  idempotency_key: string;
  created_at: Date;
}

// moderation_violation_score_events / moderation_violation_threshold_actions の
// SQL セマンティクス（冪等キー・有効期間フィルタ）を再現するインメモリ fake。
// 実際の SQL の適用検証は隔離 PG17 で別途行う。
function createFakePrisma() {
  let sequence = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
  const scoreRows: ScoreRow[] = [];
  const thresholdRows: ThresholdRow[] = [];
  const lockKeys: string[] = [];

  const queryRaw = async <T>(sql: string, ...values: unknown[]): Promise<T> => {
    if (sql.includes('pg_advisory_xact_lock')) {
      lockKeys.push(String(values[0]));
      return [{}] as T;
    }
    if (sql.includes('INSERT INTO moderation_violation_threshold_actions')) {
      const [guildId, userId, thresholdPoints, action, scoreEventId, scoreAfter, key] = values as [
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
        id: uuid(),
        guild_id: guildId,
        user_id: userId,
        threshold_points: thresholdPoints,
        action,
        score_event_id: scoreEventId,
        score_after: scoreAfter,
        idempotency_key: key,
        created_at: new Date(),
      };
      thresholdRows.push(row);
      return [row] as T;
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
    if (
      sql.includes('FROM moderation_violation_score_events') &&
      sql.includes('idempotency_key = $2')
    ) {
      const [guildId, key] = values as [string, string];
      return scoreRows.filter(
        (row) => row.guild_id === guildId && row.idempotency_key === key,
      ) as T;
    }
    if (sql.includes('GROUP BY user_id')) {
      const [guildId, now, limit] = values as unknown as [string, Date, number];
      const byUser = new Map<string, ScoreRow[]>();
      for (const row of scoreRows) {
        if (row.guild_id !== guildId || row.expires_at.getTime() <= now.getTime()) continue;
        byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
      }
      const grouped = [...byUser.entries()]
        .map(([userId, rows]) => ({
          user_id: userId,
          current_score: rows.reduce((total, row) => total + row.points, 0),
          active_count: rows.length,
          last_violation_at: new Date(Math.max(...rows.map((row) => row.occurred_at.getTime()))),
        }))
        .filter((row) => row.current_score > 0)
        .sort((a, b) => b.current_score - a.current_score)
        .slice(0, limit);
      return grouped as T;
    }
    if (sql.includes('AS current_score') && sql.includes('MAX(occurred_at) AS last_violation_at')) {
      const [guildId, userId, now] = values as [string, string, Date];
      const userRows = scoreRows.filter(
        (row) => row.guild_id === guildId && row.user_id === userId,
      );
      const active = userRows.filter((row) => row.expires_at.getTime() > now.getTime());
      return [
        {
          current_score: active.reduce((total, row) => total + row.points, 0),
          active_count: active.length,
          total_count: userRows.length,
          last_violation_at:
            userRows.length === 0
              ? null
              : new Date(Math.max(...userRows.map((row) => row.occurred_at.getTime()))),
        },
      ] as T;
    }
    if (sql.includes('FROM moderation_violation_score_events')) {
      const [guildId, userId, includeExpired, now, limit] = values as [
        string,
        string,
        boolean,
        Date,
        number,
      ];
      return scoreRows
        .filter(
          (row) =>
            row.guild_id === guildId &&
            row.user_id === userId &&
            (includeExpired || row.expires_at.getTime() > now.getTime()),
        )
        .sort((a, b) => b.occurred_at.getTime() - a.occurred_at.getTime())
        .slice(0, limit) as T;
    }
    if (sql.includes('FROM moderation_violation_threshold_actions')) {
      const [guildId, userId, limit] = values as [string, string | null, number];
      return thresholdRows
        .filter((row) => row.guild_id === guildId && (userId === null || row.user_id === userId))
        .slice(0, limit) as T;
    }
    throw new Error(`未対応のクエリ: ${sql.slice(0, 80)}`);
  };

  const executeRaw = async (sql: string, ...values: unknown[]): Promise<number> => {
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
        id: uuid(),
        guild_id: guildId,
        user_id: userId,
        detection_id: detectionId,
        detection_kind: kind,
        points,
        idempotency_key: key,
        occurred_at: occurredAt,
        expires_at: expiresAt,
        created_at: new Date(),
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

  return { prisma, scoreRows, thresholdRows, lockKeys };
}

describe('Moderation violation score service', () => {
  it('点数加算は検知イベントと冪等に対応し、二重加算しない', async () => {
    const { prisma, scoreRows } = createFakePrisma();
    const input = {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'url_malicious' as const,
      points: 5,
      occurredAt: T0,
      decayDays: 30,
    };

    const first = await recordModerationViolationScore(prisma, input);
    expect(first.inserted).toBe(true);
    expect(first.scoreBefore).toBe(0);
    expect(first.scoreAfter).toBe(5);
    expect(first.event?.expiresAt.getTime()).toBe(T0.getTime() + 30 * 24 * 60 * 60 * 1000);

    const second = await recordModerationViolationScore(prisma, input);
    expect(second.inserted).toBe(false);
    expect(second.scoreAfter).toBe(5);
    expect(scoreRows).toHaveLength(1);
  });

  it('有効期間を過ぎた点数は現在値から外れ、履歴には残る', async () => {
    const { prisma } = createFakePrisma();
    await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'word_contains',
      points: 3,
      occurredAt: T0,
      decayDays: 30,
    });

    const after31Days = new Date(T0.getTime() + 31 * 24 * 60 * 60 * 1000);
    const summary = await getModerationViolationScoreSummary(prisma, '100', '200', after31Days);
    expect(summary.currentScore).toBe(0);
    expect(summary.activeEventCount).toBe(0);
    expect(summary.totalEventCount).toBe(1);
    expect(summary.lastViolationAt?.getTime()).toBe(T0.getTime());

    const events = await listModerationViolationScoreEvents(prisma, '100', '200', {
      now: after31Days,
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.expired).toBe(true);

    // 失効後に新しい検知が来ても、古い点数は加算前の現在値に含まれない
    const next = await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_2,
      detectionKind: 'word_contains',
      points: 2,
      occurredAt: after31Days,
      decayDays: 30,
    });
    expect(next.scoreBefore).toBe(0);
    expect(next.scoreAfter).toBe(2);
  });

  it('閾値到達の記録は同一トリガーで1回だけ作られる', async () => {
    const { prisma, thresholdRows } = createFakePrisma();
    const scored = await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'spam_image',
      points: 5,
      occurredAt: T0,
      decayDays: 30,
    });
    const input = {
      guildId: '100',
      userId: '200',
      threshold: { points: 5, action: 'warn' as const, timeoutMinutes: 10 },
      scoreEventId: scored.event!.id,
      scoreAfter: scored.scoreAfter,
    };

    const first = await recordModerationViolationThresholdAction(prisma, input);
    expect(first?.action).toBe('warn');
    const second = await recordModerationViolationThresholdAction(prisma, input);
    expect(second).toBeNull();
    expect(thresholdRows).toHaveLength(1);

    const actions = await listModerationViolationThresholdActions(prisma, '100', {
      userId: '200',
    });
    expect(actions).toHaveLength(1);
    expect(actions[0]?.thresholdPoints).toBe(5);
  });

  it('違反者リストは有効な点数だけを集計し、失効したユーザーを除外する', async () => {
    const { prisma } = createFakePrisma();
    await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'url_malicious',
      points: 5,
      occurredAt: T0,
      decayDays: 30,
    });
    await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '300',
      detectionId: DETECTION_ID_2,
      detectionKind: 'word_contains',
      points: 1,
      occurredAt: new Date(T0.getTime() - 40 * 24 * 60 * 60 * 1000),
      decayDays: 30,
    });
    await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_3,
      detectionKind: 'spam_image',
      points: 5,
      occurredAt: T0,
      decayDays: 30,
    });

    const offenders = await listModerationViolationOffenders(prisma, '100', { now: T0 });
    expect(offenders).toEqual([
      { userId: '200', currentScore: 10, activeEventCount: 2, lastViolationAt: T0 },
    ]);
  });

  it('閾値を渡すと到達記録が加算と同一処理で作られ、再処理でも二重化しない', async () => {
    const { prisma, thresholdRows, lockKeys } = createFakePrisma();
    const thresholds = [{ points: 5, action: 'warn' as const, timeoutMinutes: 10 }];
    const input = {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'url_malicious' as const,
      points: 5,
      occurredAt: T0,
      decayDays: 30,
      thresholds,
    };

    const first = await recordModerationViolationScore(prisma, input);
    expect(first.inserted).toBe(true);
    expect(first.crossedThreshold?.points).toBe(5);
    expect(first.thresholdAction?.action).toBe('warn');
    expect(first.thresholdAction?.scoreEventId).toBe(first.event?.id);
    expect(thresholdRows).toHaveLength(1);
    // 加算は Guild・ユーザー単位の advisory lock で直列化される
    expect(lockKeys).toEqual(['moderation-violation-score:100:200']);

    const second = await recordModerationViolationScore(prisma, input);
    expect(second.inserted).toBe(false);
    expect(second.crossedThreshold).toBeNull();
    expect(second.thresholdAction).toBeNull();
    expect(thresholdRows).toHaveLength(1);
  });

  it('閾値に届かない加算では到達記録を作らない', async () => {
    const { prisma, thresholdRows } = createFakePrisma();
    const result = await recordModerationViolationScore(prisma, {
      guildId: '100',
      userId: '200',
      detectionId: DETECTION_ID_1,
      detectionKind: 'word_contains',
      points: 3,
      occurredAt: T0,
      decayDays: 30,
      thresholds: [{ points: 5, action: 'warn' as const, timeoutMinutes: 10 }],
    });
    expect(result.crossedThreshold).toBeNull();
    expect(result.thresholdAction).toBeNull();
    expect(thresholdRows).toHaveLength(0);
  });

  it('不正な入力は台帳へ書かずに検証エラーにする', async () => {
    const { prisma, scoreRows } = createFakePrisma();
    await expect(
      recordModerationViolationScore(prisma, {
        guildId: 'invalid',
        userId: '200',
        detectionId: DETECTION_ID_1,
        detectionKind: 'word_contains',
        points: 1,
        occurredAt: T0,
        decayDays: 30,
      }),
    ).rejects.toThrow('Guild IDが不正です');
    await expect(
      recordModerationViolationScore(prisma, {
        guildId: '100',
        userId: '200',
        detectionId: DETECTION_ID_1,
        detectionKind: 'word_contains',
        points: 0,
        occurredAt: T0,
        decayDays: 30,
      }),
    ).rejects.toThrow('加算点数が不正です');
    expect(scoreRows).toHaveLength(0);
  });
});
