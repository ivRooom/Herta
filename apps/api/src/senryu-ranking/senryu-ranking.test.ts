import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildSenryuRankingSignature, verifySenryuRankingRequest } from './senryu-ranking-auth';
import { SenryuRankingError } from './senryu-ranking.errors';
import { SenryuRankingGuard } from './senryu-ranking.guard';
import {
  SenryuRankingService,
  periodKeyFromStart,
  periodStartFromKey,
  type SenryuRankingPrismaClient,
  type SenryuRankingSnapshotRow,
} from './senryu-ranking.service';

const SECRET = 'test-secret-value-with-32-plus-chars!!';
const GUILD_ID = '964326043420872704';
const PATH = `/api/v1/senryu-ranking/guilds/${GUILD_ID}/snapshots/latest`;
const NOW = new Date('2026-12-28T03:00:00.000Z'); // JST 12:00

describe('verifySenryuRankingRequest', () => {
  it('正規署名を受け付ける', () => {
    const timestamp = NOW.toISOString();
    const signature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      verifySenryuRankingRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('ok');
  });

  it('改ざんされた署名・別パス向けの署名を拒否する', () => {
    const timestamp = NOW.toISOString();
    expect(
      verifySenryuRankingRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature: '0'.repeat(64),
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');

    const otherPathSignature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: '/api/v1/admin/onboarding/guilds/123/config',
      timestamp,
      body: '',
    });
    expect(
      verifySenryuRankingRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature: otherPathSignature,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('シークレット未設定・短すぎる場合は unavailable (fail-closed)', () => {
    const timestamp = NOW.toISOString();
    const signature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      verifySenryuRankingRequest({
        secret: undefined,
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('unavailable');
    expect(
      verifySenryuRankingRequest({
        secret: 'short',
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('unavailable');
  });

  it('±5分を超えた timestamp を拒否する', () => {
    const stale = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    const signature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp: stale,
      body: '',
    });
    expect(
      verifySenryuRankingRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp: stale,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });
});

describe('SenryuRankingGuard', () => {
  function createGuard(secret: string | undefined) {
    return new SenryuRankingGuard({
      get: () => secret,
    } as never);
  }

  function createContext(headers: Record<string, string>, body?: unknown) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          originalUrl: PATH,
          url: PATH,
          headers,
          body,
        }),
      }),
    } as never;
  }

  it('シークレット未設定では 503 を投げる', () => {
    const guard = createGuard(undefined);
    expect(() => guard.canActivate(createContext({}))).toThrowError(
      expect.objectContaining({ status: 503 }),
    );
  });

  it('署名が無ければ 401、正しければ通す', () => {
    const guard = createGuard(SECRET);
    expect(() => guard.canActivate(createContext({}))).toThrowError(
      expect.objectContaining({ status: 401 }),
    );
    const timestamp = new Date().toISOString();
    const signature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      guard.canActivate(
        createContext({ 'x-ivrm-timestamp': timestamp, 'x-ivrm-signature': signature }),
      ),
    ).toBe(true);
  });

  it('bodyless GET で middleware が付けた空オブジェクト {} があっても、空 body の署名を通す', () => {
    // Nest の body-parser は body の無い GET でも request.body = {} を
    // 供給し rawBody は設定されない。その場合も契約どおり空文字列で
    // 検証しなければ、正規の署名が 401 になる (CodeRabbit 指摘の回帰)。
    const guard = createGuard(SECRET);
    const timestamp = new Date().toISOString();
    const signature = buildSenryuRankingSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      guard.canActivate(
        createContext({ 'x-ivrm-timestamp': timestamp, 'x-ivrm-signature': signature }, {}),
      ),
    ).toBe(true);
  });
});

describe('期間キーの変換', () => {
  it('monthly のキーは JST 月初の瞬間に対応する', () => {
    const start = periodStartFromKey('monthly', '2026-12');
    expect(start.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(periodKeyFromStart('monthly', start)).toBe('2026-12');
  });

  it('yearly のキーは JST 年始の瞬間に対応する', () => {
    const start = periodStartFromKey('yearly', '2026');
    expect(start.toISOString()).toBe('2025-12-31T15:00:00.000Z');
    expect(periodKeyFromStart('yearly', start)).toBe('2026');
  });

  it('不正なキーは validation_failed にする', () => {
    for (const key of ['2026-13', '2026-1', '26-12', '2026/12']) {
      expect(() => periodStartFromKey('monthly', key)).toThrowError(SenryuRankingError);
    }
    expect(() => periodStartFromKey('yearly', '2026-12')).toThrowError(SenryuRankingError);
  });
});

function publishedRow(overrides: Partial<SenryuRankingSnapshotRow> = {}): SenryuRankingSnapshotRow {
  return {
    id: 'snapshot-1',
    guildId: GUILD_ID,
    periodType: 'monthly',
    periodStart: new Date('2026-11-30T15:00:00.000Z'),
    periodEnd: new Date('2026-12-31T15:00:00.000Z'),
    status: 'published',
    payload: { version: 1, hasCandidates: true, top: [], categoryBest: [] },
    publishedAt: new Date('2027-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createService(rows: SenryuRankingSnapshotRow[]) {
  const calls: Record<string, unknown>[] = [];
  const prisma: SenryuRankingPrismaClient = {
    senryuRankingSnapshot: {
      async findFirst(args) {
        calls.push(args);
        const where = args.where as {
          guildId: string;
          periodType: string;
          status: string;
          periodStart?: Date;
        };
        const matched = rows.filter(
          (row) =>
            row.guildId === where.guildId &&
            row.periodType === where.periodType &&
            row.status === where.status &&
            (where.periodStart === undefined ||
              row.periodStart.getTime() === where.periodStart.getTime()),
        );
        const orderBy = args.orderBy as { periodStart?: string } | undefined;
        if (orderBy?.periodStart === 'desc') {
          matched.sort((a, b) => b.periodStart.getTime() - a.periodStart.getTime());
        }
        return matched[0] ?? null;
      },
    },
  };
  return { service: new SenryuRankingService(prisma), calls };
}

describe('SenryuRankingService', () => {
  it('latest は published のうち最新の期間を返し、draft は返さない', async () => {
    const { service, calls } = createService([
      publishedRow({ id: 'nov', periodStart: new Date('2026-10-31T15:00:00.000Z') }),
      publishedRow({ id: 'dec' }),
      publishedRow({
        id: 'jan-draft',
        status: 'draft',
        periodStart: new Date('2026-12-31T15:00:00.000Z'),
        publishedAt: null,
      }),
    ]);
    const result = await service.getLatest(GUILD_ID);
    expect(result.periodKey).toBe('2026-12');
    expect(result.status).toBe('published');
    expect(result.periodStart).toBe('2026-12-01T00:00:00.000+09:00');
    expect(result.periodEnd).toBe('2027-01-01T00:00:00.000+09:00');
    expect(result.publishedAt).toBe('2027-01-01T09:00:00.000+09:00');
    // クエリは status=published で絞っている
    expect(calls[0]).toMatchObject({
      where: { guildId: GUILD_ID, periodType: 'monthly', status: 'published' },
    });
  });

  it('published が無ければ 404 (snapshot_not_found)', async () => {
    const { service } = createService([
      publishedRow({ id: 'draft-only', status: 'draft', publishedAt: null }),
    ]);
    await expect(service.getLatest(GUILD_ID)).rejects.toMatchObject({
      status: 404,
      response: expect.objectContaining({ code: 'snapshot_not_found' }),
    });
  });

  it('getByPeriod は期間キーで published を引き、JST 表記で返す', async () => {
    const { service } = createService([
      publishedRow({
        periodType: 'yearly',
        periodStart: new Date('2025-12-31T15:00:00.000Z'),
        periodEnd: new Date('2026-12-31T15:00:00.000Z'),
      }),
    ]);
    const result = await service.getByPeriod(GUILD_ID, 'yearly', '2026');
    expect(result.periodType).toBe('yearly');
    expect(result.periodKey).toBe('2026');
    expect(result.payload).toMatchObject({ hasCandidates: true });
  });

  it('候補0件で確定した期間は 200 で hasCandidates=false の payload が返る', async () => {
    const { service } = createService([
      publishedRow({
        payload: { version: 1, hasCandidates: false, top: [], categoryBest: [] },
      }),
    ]);
    const result = await service.getByPeriod(GUILD_ID, 'monthly', '2026-12');
    expect(result.payload).toMatchObject({ hasCandidates: false });
  });

  it('不正な guildId / periodType は validation_failed にする', async () => {
    const { service } = createService([]);
    await expect(service.getLatest('not-a-snowflake')).rejects.toBeInstanceOf(HttpException);
    await expect(service.getLatest(GUILD_ID, 'weekly')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'validation_failed' }),
    });
    await expect(service.getByPeriod(GUILD_ID, 'monthly', '2026-13')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'validation_failed' }),
    });
  });
});
