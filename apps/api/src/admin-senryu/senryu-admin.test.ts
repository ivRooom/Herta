import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildSenryuAdminSignature, verifySenryuAdminRequest } from './senryu-admin-auth';
import { SenryuAdminError } from './senryu-admin.errors';
import { SenryuAdminGuard } from './senryu-admin.guard';
import {
  SenryuAdminService,
  type SenryuAdminPrismaClient,
  type SenryuDetectionEventRow,
  type SenryuDetectionReviewRow,
  type SenryuDetectionRow,
  type SenryuDetectionVoteRow,
  type SenryuExclusionWordRow,
  type SenryuRuleChangeRow,
  type SenryuSeasonWordRow,
} from './senryu-admin.service';
import {
  DefaultSenryuWordValidator,
  validateSenryuWord,
  type SenryuMorphologicalAnalyzer,
  type SenryuWordValidator,
} from './senryu-word-validation';

const SECRET = 'test-secret-value-with-32-plus-chars!!';
const GUILD_ID = '964326043420872704';
const PATH = `/api/v1/admin/senryu/guilds/${GUILD_ID}/detections`;
const NOW = new Date('2026-12-28T03:00:00.000Z'); // JST 12:00

function statusOf(error: unknown): number {
  if (error instanceof HttpException) return error.getStatus();
  throw error;
}

function codeOf(error: unknown): string {
  if (error instanceof SenryuAdminError) {
    return (error.getResponse() as { code: string }).code;
  }
  throw error;
}

// ---- 認証 ----

describe('verifySenryuAdminRequest', () => {
  it('正規署名を受け付ける (POST は raw body、GET は空 body)', () => {
    const timestamp = NOW.toISOString();
    const postBody = JSON.stringify({ actorId: 'admin-1', tag: 'boundary' });
    const postSignature = buildSenryuAdminSignature(SECRET, {
      method: 'POST',
      path: PATH,
      timestamp,
      body: postBody,
    });
    expect(
      verifySenryuAdminRequest({
        secret: SECRET,
        method: 'POST',
        path: PATH,
        timestamp,
        signature: postSignature,
        body: postBody,
        now: NOW,
      }),
    ).toBe('ok');

    const getSignature = buildSenryuAdminSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      verifySenryuAdminRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature: getSignature,
        body: '',
        now: NOW,
      }),
    ).toBe('ok');
  });

  it('改ざんされた署名・期限切れ timestamp を拒否する', () => {
    const timestamp = NOW.toISOString();
    expect(
      verifySenryuAdminRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature: '0'.repeat(64),
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');

    const oldTimestamp = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    const oldSignature = buildSenryuAdminSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp: oldTimestamp,
      body: '',
    });
    expect(
      verifySenryuAdminRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp: oldTimestamp,
        signature: oldSignature,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('シークレット未設定・短すぎる場合は unavailable (fail-closed)', () => {
    const timestamp = NOW.toISOString();
    const signature = buildSenryuAdminSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    for (const secret of [undefined, '', 'short']) {
      expect(
        verifySenryuAdminRequest({
          secret,
          method: 'GET',
          path: PATH,
          timestamp,
          signature,
          body: '',
          now: NOW,
        }),
      ).toBe('unavailable');
    }
  });
});

describe('SenryuAdminGuard', () => {
  function guardWith(secret: string | undefined) {
    return new SenryuAdminGuard({ get: () => secret } as never);
  }

  function contextFor(request: Record<string, unknown>) {
    return {
      switchToHttp: () => ({ getRequest: () => request }),
    } as never;
  }

  function signedHeaders(method: string, path: string, body: string) {
    const timestamp = new Date().toISOString();
    return {
      'x-ivrm-timestamp': timestamp,
      'x-ivrm-signature': buildSenryuAdminSignature(SECRET, { method, path, timestamp, body }),
    };
  }

  it('bodyless GET は request.body が {} でも空 body 署名で通る (S6 の教訓)', () => {
    const guard = guardWith(SECRET);
    const request = {
      method: 'GET',
      url: `${PATH}?page=1`,
      originalUrl: `${PATH}?page=1`,
      headers: signedHeaders('GET', PATH, ''),
      body: {},
    };
    expect(guard.canActivate(contextFor(request))).toBe(true);
  });

  it('bodyless DELETE も空 body 署名で通る', () => {
    const guard = guardWith(SECRET);
    const path = '/api/v1/admin/senryu/season-words/%E8%9B%99';
    const request = {
      method: 'DELETE',
      url: path,
      originalUrl: path,
      headers: signedHeaders('DELETE', path, ''),
      body: {},
    };
    expect(guard.canActivate(contextFor(request))).toBe(true);
  });

  it('secret 未設定なら正規署名でも 503 で拒否する (fail-closed)', () => {
    const guard = guardWith(undefined);
    const request = {
      method: 'GET',
      url: PATH,
      originalUrl: PATH,
      headers: signedHeaders('GET', PATH, ''),
      body: undefined,
    };
    expect(() => guard.canActivate(contextFor(request))).toThrowError(expect.objectContaining({}));
    try {
      guard.canActivate(contextFor(request));
      expect.unreachable();
    } catch (error) {
      expect(statusOf(error)).toBe(503);
      expect(codeOf(error)).toBe('senryu_admin_unavailable');
    }
  });

  it('署名が無ければ 401', () => {
    const guard = guardWith(SECRET);
    const request = { method: 'GET', url: PATH, originalUrl: PATH, headers: {}, body: undefined };
    try {
      guard.canActivate(contextFor(request));
      expect.unreachable();
    } catch (error) {
      expect(statusOf(error)).toBe(401);
    }
  });
});

// ---- 語の検証 ----

function fakeAnalyzer(basicForms: Record<string, string[]>): SenryuMorphologicalAnalyzer {
  return {
    async tokenize(text: string) {
      return (basicForms[text] ?? []).map((basicForm) => ({ surface: text, basicForm }));
    },
  };
}

describe('validateSenryuWord (API 側同等実装)', () => {
  it('基本形が一致する語を受け付け、一致しない語・形式不正を拒否する', async () => {
    const analyzer = fakeAnalyzer({ 蛙: ['蛙'], 推し: ['推す'] });
    await expect(validateSenryuWord(analyzer, '蛙')).resolves.toEqual({ ok: true, word: '蛙' });
    await expect(validateSenryuWord(analyzer, '推し')).resolves.toMatchObject({ ok: false });
    await expect(validateSenryuWord(analyzer, '')).resolves.toMatchObject({ ok: false });
    await expect(validateSenryuWord(analyzer, 42)).resolves.toMatchObject({ ok: false });
  });

  it('実 kuromoji: 蛙 は通り、雛祭り (複数形態素) は通らない', async () => {
    const validator = new DefaultSenryuWordValidator();
    await expect(validator.validate('蛙')).resolves.toEqual({ ok: true, word: '蛙' });
    await expect(validator.validate('雛祭り')).resolves.toMatchObject({ ok: false });
  }, 30_000);
});

// ---- サービス (fake Prisma) ----

type AnyRow = Record<string, unknown>;

function matchesWhere(row: AnyRow, where: AnyRow = {}): boolean {
  for (const [key, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    const value = row[key];
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      const cond = condition as Record<string, unknown>;
      if ('in' in cond) {
        if (!(cond.in as unknown[]).includes(value)) return false;
        continue;
      }
      if ('gte' in cond && !((value as Date) >= (cond.gte as Date))) return false;
      if ('lt' in cond && !((value as Date) < (cond.lt as Date))) return false;
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

function applyOrder<T extends AnyRow>(rows: T[], orderBy?: unknown): T[] {
  if (!orderBy) return rows;
  const specs = (Array.isArray(orderBy) ? orderBy : [orderBy]) as Array<Record<string, string>>;
  const sorted = [...rows];
  for (const spec of [...specs].reverse()) {
    const [field, direction] = Object.entries(spec)[0]!;
    sorted.sort((a, b) => {
      const av = a[field] as string | number;
      const bv = b[field] as string | number;
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return direction === 'desc' ? -cmp : cmp;
    });
  }
  return sorted;
}

function makeDelegate<T extends AnyRow>(store: T[], keyOf: (row: T) => string) {
  return {
    async findMany(args: Record<string, unknown> = {}) {
      let rows = store.filter((row) => matchesWhere(row, (args.where as AnyRow) ?? {}));
      rows = applyOrder(rows, args.orderBy);
      if (typeof args.skip === 'number') rows = rows.slice(args.skip);
      if (typeof args.take === 'number') rows = rows.slice(0, args.take);
      return rows;
    },
    async findFirst(args: Record<string, unknown> = {}) {
      const rows = store.filter((row) => matchesWhere(row, (args.where as AnyRow) ?? {}));
      return applyOrder(rows, args.orderBy)[0] ?? null;
    },
    async findUnique(args: Record<string, unknown> = {}) {
      const where = (args.where as AnyRow) ?? {};
      const key = (where.word as string) ?? (where.id as string);
      return store.find((row) => keyOf(row) === key) ?? null;
    },
    async count(args: Record<string, unknown> = {}) {
      return store.filter((row) => matchesWhere(row, (args.where as AnyRow) ?? {})).length;
    },
    async create(args: Record<string, unknown> = {}) {
      // Prisma の @default(now()) / @updatedAt 相当を補う
      const data = {
        id: `generated-${store.length + 1}`,
        createdAt: T0,
        updatedAt: T0,
        ...((args.data as AnyRow) ?? {}),
      } as unknown as T;
      store.push(data);
      return data;
    },
    async update(args: Record<string, unknown> = {}) {
      const where = (args.where as AnyRow) ?? {};
      const key = where.word as string;
      const row = store.find((r) => keyOf(r) === key);
      if (!row) throw new Error('not found');
      Object.assign(row, (args.data as AnyRow) ?? {});
      return row;
    },
    async upsert(args: Record<string, unknown> = {}) {
      const where = (
        args.where as { guildId_sourceMessageId: { guildId: string; sourceMessageId: string } }
      ).guildId_sourceMessageId;
      const existing = store.find(
        (r) => r.guildId === where.guildId && r.sourceMessageId === where.sourceMessageId,
      );
      if (existing) {
        Object.assign(existing, (args.update as AnyRow) ?? {});
        return existing;
      }
      const created = {
        id: `generated-${store.length + 1}`,
        createdAt: T0,
        updatedAt: T0,
        ...((args.create as AnyRow) ?? {}),
      } as unknown as T;
      store.push(created);
      return created;
    },
    async delete(args: Record<string, unknown> = {}) {
      const where = (args.where as AnyRow) ?? {};
      const key = where.word as string;
      const index = store.findIndex((r) => keyOf(r) === key);
      if (index === -1) throw new Error('not found');
      return store.splice(index, 1)[0]!;
    },
    async groupBy(args: Record<string, unknown> = {}) {
      const where = (args.where as AnyRow) ?? {};
      const counts = new Map<string, number>();
      for (const row of store.filter((r) => matchesWhere(r, where))) {
        const tag = row.tag as string;
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
      return [...counts.entries()].map(([tag, count]) => ({ tag, _count: { _all: count } }));
    },
  };
}

interface FakeDb {
  detections: SenryuDetectionRow[];
  votes: SenryuDetectionVoteRow[];
  events: SenryuDetectionEventRow[];
  reviews: SenryuDetectionReviewRow[];
  seasonWords: SenryuSeasonWordRow[];
  exclusionWords: SenryuExclusionWordRow[];
  ruleChanges: SenryuRuleChangeRow[];
}

const T0 = new Date('2026-12-01T00:00:00.000Z');

function detection(id: string, sourceMessageId: string, extra: Partial<SenryuDetectionRow> = {}) {
  return {
    id,
    guildId: GUILD_ID,
    channelId: '111111111111111111',
    sourceMessageId,
    replyMessageId: `9${sourceMessageId}`,
    sourceAuthorId: '222222222222222222',
    sourceText: '古池や蛙飛び込む水の音',
    verseKind: 'five-seven-five',
    seasonWords: ['蛙'],
    createdAt: T0,
    ...extra,
  } as SenryuDetectionRow;
}

function seedDb(): FakeDb {
  return {
    detections: [
      detection('d1', '100000000000000001'),
      detection('d2', '100000000000000002', { verseKind: 'tanka', seasonWords: [] }),
      detection('d3', '100000000000000003'),
    ],
    votes: [
      {
        id: 'v1',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000001',
        voterId: 'u1',
        vote: 'like',
        createdAt: T0,
        updatedAt: T0,
      },
      {
        id: 'v2',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000001',
        voterId: 'u2',
        vote: 'meh',
        createdAt: T0,
        updatedAt: T0,
      },
      {
        id: 'v3',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000002',
        voterId: 'u1',
        vote: 'meh',
        createdAt: T0,
        updatedAt: T0,
      },
      {
        id: 'v4',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000002',
        voterId: 'u3',
        vote: 'meh',
        createdAt: T0,
        updatedAt: T0,
      },
    ] as SenryuDetectionVoteRow[],
    events: [
      {
        id: 'e1',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000003',
        eventType: 'reply_deleted_button',
        actorId: '222222222222222222',
        vote: null,
        previousVote: null,
        deletionKey: 'deleted',
        createdAt: T0,
      },
      {
        id: 'e2',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000001',
        eventType: 'vote_created',
        actorId: 'u1',
        vote: 'like',
        previousVote: null,
        deletionKey: null,
        createdAt: T0,
      },
    ] as SenryuDetectionEventRow[],
    reviews: [
      {
        id: 'r1',
        guildId: GUILD_ID,
        sourceMessageId: '100000000000000001',
        tag: 'not-error',
        note: null,
        reviewer: 'admin-0',
        createdAt: T0,
        updatedAt: T0,
      },
    ] as SenryuDetectionReviewRow[],
    seasonWords: [
      {
        word: '蛙',
        season: 'spring',
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
        updatedBy: null,
      },
      {
        word: '桜',
        season: 'spring',
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
        updatedBy: null,
      },
      {
        word: '雪',
        season: 'winter',
        enabled: true,
        createdAt: T0,
        updatedAt: T0,
        updatedBy: null,
      },
    ] as SenryuSeasonWordRow[],
    exclusionWords: [] as SenryuExclusionWordRow[],
    ruleChanges: [] as SenryuRuleChangeRow[],
  };
}

function makeService(db: FakeDb, validator?: SenryuWordValidator) {
  const prisma = {
    guild: {
      async findUnique(args: Record<string, unknown>) {
        const id = (args.where as { id: string }).id;
        return id === GUILD_ID ? { id } : null;
      },
    },
    senryuDetection: makeDelegate(db.detections as unknown as AnyRow[], (r) => r.id as string),
    senryuDetectionVote: makeDelegate(db.votes as unknown as AnyRow[], (r) => r.id as string),
    senryuDetectionEvent: makeDelegate(db.events as unknown as AnyRow[], (r) => r.id as string),
    senryuDetectionReview: makeDelegate(db.reviews as unknown as AnyRow[], (r) => r.id as string),
    senryuSeasonWord: makeDelegate(db.seasonWords as unknown as AnyRow[], (r) => r.word as string),
    senryuExclusionWord: makeDelegate(
      db.exclusionWords as unknown as AnyRow[],
      (r) => r.word as string,
    ),
    senryuRuleChange: makeDelegate(db.ruleChanges as unknown as AnyRow[], (r) => r.id as string),
    async $transaction<T>(callback: (tx: SenryuAdminPrismaClient) => Promise<T>): Promise<T> {
      return callback(prisma as unknown as SenryuAdminPrismaClient);
    },
  };
  const wordValidator: SenryuWordValidator = validator ?? {
    async validate(rawWord: unknown) {
      if (rawWord === '蛙' || rawWord === '兎' || rawWord === 'ガチャ') {
        return { ok: true, word: rawWord };
      }
      return {
        ok: false,
        reason: '基本形が入力語と一致する形態素として解析できない語は登録できません',
      };
    },
  };
  return {
    service: new SenryuAdminService(prisma as unknown as SenryuAdminPrismaClient, wordValidator),
    db,
  };
}

describe('SenryuAdminService: 検出履歴', () => {
  it('一覧に票数・削除状態・レビューが付き、フィルタが効く', async () => {
    const { service } = makeService(seedDb());

    const all = await service.listDetections(GUILD_ID, {});
    expect(all.total).toBe(3);
    const first = all.items.find((i) => i.sourceMessageId === '100000000000000001')!;
    expect(first.likeCount).toBe(1);
    expect(first.mehCount).toBe(1);
    expect(first.deleted).toBe(false);
    expect(first.review?.tag).toBe('not-error');
    const third = all.items.find((i) => i.sourceMessageId === '100000000000000003')!;
    expect(third.deleted).toBe(true);
    expect(third.deletion?.eventType).toBe('reply_deleted_button');

    expect((await service.listDetections(GUILD_ID, { deletedOnly: 'true' })).total).toBe(1);
    expect((await service.listDetections(GUILD_ID, { mehMin: '2' })).total).toBe(1);
    expect((await service.listDetections(GUILD_ID, { mehExceedsLikes: 'true' })).total).toBe(1);
    expect((await service.listDetections(GUILD_ID, { reviewTag: 'unreviewed' })).total).toBe(2);
    expect((await service.listDetections(GUILD_ID, { reviewTag: 'not-error' })).total).toBe(1);
    expect((await service.listDetections(GUILD_ID, { verseKind: 'tanka' })).total).toBe(1);
  });

  it('詳細はイベント履歴を時系列で返し、無い検出は 404', async () => {
    const { service } = makeService(seedDb());
    const detail = await service.getDetection(GUILD_ID, '100000000000000001');
    expect(detail.detection?.likeCount).toBe(1);
    expect(detail.events.map((e) => e.eventType)).toEqual(['vote_created']);
    await expect(service.getDetection(GUILD_ID, '100000000000000099')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('分類別件数は byTag と未分類件数を返す', async () => {
    const { service } = makeService(seedDb());
    const summary = await service.getReviewSummary(GUILD_ID);
    expect(summary.totalDetections).toBe(3);
    expect(summary.reviewed).toBe(1);
    expect(summary.unreviewed).toBe(2);
    expect(summary.byTag['not-error']).toBe(1);
    expect(summary.byTag['boundary']).toBe(0);
  });

  it('存在しない Guild は 404、不正な guildId は 400', async () => {
    const { service } = makeService(seedDb());
    await expect(service.listDetections('123456789012345678', {})).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.listDetections('abc', {})).rejects.toMatchObject({ status: 400 });
  });
});

describe('SenryuAdminService: 分類タグの書き込み', () => {
  it('タグ付けでレビューが保存され、変更履歴 (target=review) が残る', async () => {
    const { service, db } = makeService(seedDb());
    const result = await service.updateReview(GUILD_ID, '100000000000000002', {
      actorId: 'admin-1',
      tag: 'boundary',
      note: '区切りが不自然',
    });
    expect(result.review.tag).toBe('boundary');
    expect(result.review.reviewer).toBe('admin-1');
    expect(db.ruleChanges).toHaveLength(1);
    expect(db.ruleChanges[0]).toMatchObject({
      target: 'review',
      word: '100000000000000002',
      action: 'tag',
      previousValue: null,
      newValue: 'boundary',
      changedBy: 'admin-1',
    });

    const updated = await service.updateReview(GUILD_ID, '100000000000000002', {
      actorId: 'admin-2',
      tag: 'not-error',
    });
    expect(updated.review.tag).toBe('not-error');
    expect(db.ruleChanges[1]).toMatchObject({ previousValue: 'boundary', newValue: 'not-error' });
  });

  it('不正なタグ・actorId 欠落は 400、無い検出は 404 で保存しない', async () => {
    const { service, db } = makeService(seedDb());
    await expect(
      service.updateReview(GUILD_ID, '100000000000000002', { actorId: 'a', tag: 'unknown' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateReview(GUILD_ID, '100000000000000002', { tag: 'boundary' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateReview(GUILD_ID, '100000000000000099', { actorId: 'a', tag: 'boundary' }),
    ).rejects.toMatchObject({ status: 404 });
    expect(db.reviews.find((r) => r.sourceMessageId === '100000000000000002')).toBeUndefined();
    expect(db.ruleChanges).toHaveLength(0);
  });
});

describe('SenryuAdminService: 季語・除外語の書き込み', () => {
  it('季語の追加・季節変更・削除が履歴つきで保存される', async () => {
    const { service, db } = makeService(seedDb());

    const added = await service.addSeasonWord({ actorId: 'admin-1', word: '兎', season: 'winter' });
    expect(added.seasonWord).toMatchObject({ word: '兎', season: 'winter', updatedBy: 'admin-1' });

    const changed = await service.changeSeasonWordSeason('兎', {
      actorId: 'admin-1',
      season: 'spring',
    });
    expect(changed.seasonWord.season).toBe('spring');

    const removed = await service.removeSeasonWord('兎', { actorId: 'admin-1' });
    expect(removed).toEqual({ removed: true, word: '兎' });
    expect(db.seasonWords.find((w) => w.word === '兎')).toBeUndefined();

    expect(db.ruleChanges.map((c) => [c.target, c.action, c.previousValue, c.newValue])).toEqual([
      ['season', 'add', null, 'winter'],
      ['season', 'season_change', 'winter', 'spring'],
      ['season', 'remove', 'spring', null],
    ]);
  });

  it('検証を通らない季語は 400 で保存されず、重複は 409', async () => {
    const { service, db } = makeService(seedDb());
    await expect(
      service.addSeasonWord({ actorId: 'a', word: '雛祭り', season: 'spring' }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.addSeasonWord({ actorId: 'a', word: '蛙', season: 'spring' }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.addSeasonWord({ actorId: 'a', word: '兎', season: 'rainy' }),
    ).rejects.toMatchObject({ status: 400 });
    expect(db.seasonWords).toHaveLength(3);
    expect(db.ruleChanges).toHaveLength(0);
  });

  it('季節カバーを壊す削除 (その季節の最後の1語) は 400', async () => {
    const { service, db } = makeService(seedDb());
    await expect(service.removeSeasonWord('雪', { actorId: 'a' })).rejects.toMatchObject({
      status: 400,
    });
    expect(db.seasonWords.find((w) => w.word === '雪')).toBeDefined();
    // 同じ季節にもう1語あれば削除できる
    await service.addSeasonWord({ actorId: 'a', word: '兎', season: 'winter' });
    await expect(service.removeSeasonWord('雪', { actorId: 'a' })).resolves.toEqual({
      removed: true,
      word: '雪',
    });
  });

  it('無い季語の季節変更・削除は 404', async () => {
    const { service } = makeService(seedDb());
    await expect(
      service.changeSeasonWordSeason('兎', { actorId: 'a', season: 'winter' }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(service.removeSeasonWord('兎', { actorId: 'a' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('除外語の追加・削除が履歴つきで保存され、検証NG・重複は保存されない', async () => {
    const { service, db } = makeService(seedDb());
    const added = await service.addExclusionWord({ actorId: 'admin-1', word: 'ガチャ' });
    expect(added.exclusionWord).toMatchObject({ word: 'ガチャ', createdBy: 'admin-1' });

    await expect(service.addExclusionWord({ actorId: 'a', word: 'ガチャ' })).rejects.toMatchObject({
      status: 409,
    });
    await expect(service.addExclusionWord({ actorId: 'a', word: '雛祭り' })).rejects.toMatchObject({
      status: 400,
    });

    const removed = await service.removeExclusionWord('ガチャ', { actorId: 'admin-1' });
    expect(removed).toEqual({ removed: true, word: 'ガチャ' });
    await expect(service.removeExclusionWord('ガチャ', { actorId: 'a' })).rejects.toMatchObject({
      status: 404,
    });

    expect(db.ruleChanges.map((c) => [c.target, c.action])).toEqual([
      ['exclusion', 'add'],
      ['exclusion', 'remove'],
    ]);
  });

  it('変更履歴の一覧がページングつきで返る', async () => {
    const { service } = makeService(seedDb());
    await service.addSeasonWord({ actorId: 'a', word: '兎', season: 'winter' });
    await service.addExclusionWord({ actorId: 'a', word: 'ガチャ' });
    const all = await service.listRuleChanges({});
    expect(all.total).toBe(2);
    const onlySeason = await service.listRuleChanges({ target: 'season' });
    expect(onlySeason.total).toBe(1);
    expect(onlySeason.items[0]?.word).toBe('兎');
  });
});
