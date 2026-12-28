import { describe, expect, it } from 'vitest';
import {
  buildSenryuRankingPayload,
  categorizeSenryuDetection,
  createSenryuRankingStore,
  formatJstIso,
  isLastDayOfMonthJst,
  jstParts,
  monthlyPeriod,
  runSenryuRankingTick,
  yearlyPeriod,
  type SenryuRankingCandidate,
  type SenryuRankingPayload,
  type SenryuRankingPrismaClient,
  type SenryuRankingSnapshotRecord,
} from './ranking.js';

const GUILD_ID = '111';

function candidate(
  overrides: Partial<SenryuRankingCandidate> & { sourceMessageId: string },
): SenryuRankingCandidate {
  return {
    channelId: '900',
    sourceAuthorId: '700',
    sourceText: 'テストの句',
    phrases: ['テストの句'],
    verseKind: 'five-seven-five',
    seasonWords: [],
    likeCount: 1,
    mehCount: 0,
    detectedAt: new Date('2026-12-10T03:00:00.000Z'),
    ...overrides,
  };
}

describe('期間計算 (JST)', () => {
  it('monthlyPeriod は JST の月初〜翌月初 (排他) を返す', () => {
    const period = monthlyPeriod(2026, 12);
    expect(period.key).toBe('2026-12');
    expect(formatJstIso(period.start)).toBe('2026-12-01T00:00:00.000+09:00');
    expect(formatJstIso(period.end)).toBe('2027-01-01T00:00:00.000+09:00');
  });

  it('yearlyPeriod は JST の年始〜翌年始 (排他) を返す', () => {
    const period = yearlyPeriod(2026);
    expect(period.key).toBe('2026');
    expect(formatJstIso(period.start)).toBe('2026-01-01T00:00:00.000+09:00');
    expect(formatJstIso(period.end)).toBe('2027-01-01T00:00:00.000+09:00');
  });

  it('jstParts は UTC の瞬間を JST の暦へ変換する', () => {
    // 2026-12-31T15:00Z = 2027-01-01 00:00 JST
    expect(jstParts(new Date('2026-12-31T15:00:00.000Z'))).toEqual({
      year: 2027,
      month: 1,
      day: 1,
      hour: 0,
      minute: 0,
    });
    // 2026-12-31T14:59Z = 2026-12-31 23:59 JST
    expect(jstParts(new Date('2026-12-31T14:59:00.000Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 31,
      hour: 23,
      minute: 59,
    });
  });

  it('isLastDayOfMonthJst は JST の月末だけ true', () => {
    expect(isLastDayOfMonthJst(new Date('2026-12-31T03:00:00.000Z'))).toBe(true); // 12/31 12:00 JST
    expect(isLastDayOfMonthJst(new Date('2026-12-30T03:00:00.000Z'))).toBe(false);
    expect(isLastDayOfMonthJst(new Date('2026-02-28T03:00:00.000Z'))).toBe(true); // 2026年2月は28日まで
    expect(isLastDayOfMonthJst(new Date('2026-02-27T03:00:00.000Z'))).toBe(false);
  });
});

describe('categorizeSenryuDetection', () => {
  it('保存値から3種別を復元する', () => {
    expect(categorizeSenryuDetection({ verseKind: 'tanka', seasonWords: [] })).toBe('tanka');
    expect(categorizeSenryuDetection({ verseKind: 'tanka', seasonWords: ['雪'] })).toBe('tanka');
    expect(categorizeSenryuDetection({ verseKind: 'five-seven-five', seasonWords: ['蛙'] })).toBe(
      'haiku',
    );
    expect(categorizeSenryuDetection({ verseKind: 'five-seven-five', seasonWords: [] })).toBe(
      'senryu',
    );
  });
});

describe('buildSenryuRankingPayload', () => {
  const period = monthlyPeriod(2026, 12);
  const generatedAt = new Date('2026-12-31T03:00:00.000Z');

  it('いいね降順 → 微妙の少ない順 → 検出の早い順で並べる', () => {
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        candidate({ sourceMessageId: 'a', likeCount: 3, mehCount: 2 }),
        candidate({ sourceMessageId: 'b', likeCount: 5, mehCount: 9 }),
        candidate({ sourceMessageId: 'c', likeCount: 3, mehCount: 0 }),
        candidate({
          sourceMessageId: 'd',
          likeCount: 3,
          mehCount: 2,
          detectedAt: new Date('2026-12-09T03:00:00.000Z'),
        }),
      ],
    });
    expect(payload.top.map((entry) => entry.sourceMessageId)).toEqual(['b', 'c', 'd', 'a']);
    expect(payload.top.map((entry) => entry.rank)).toEqual([1, 2, 3, 4]);
  });

  it('3条件とも同点なら同順位で併記し、次の順位は飛ぶ', () => {
    const sameTime = new Date('2026-12-10T03:00:00.000Z');
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        candidate({ sourceMessageId: 'a', likeCount: 4, mehCount: 1, detectedAt: sameTime }),
        candidate({ sourceMessageId: 'b', likeCount: 4, mehCount: 1, detectedAt: sameTime }),
        candidate({ sourceMessageId: 'c', likeCount: 2, mehCount: 0 }),
      ],
    });
    expect(payload.top.map((entry) => [entry.sourceMessageId, entry.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
  });

  it('総合は順位5位以内まで (同順位併記で6件以上になることがある)', () => {
    const many = Array.from({ length: 7 }, (_, index) =>
      candidate({
        sourceMessageId: `m${index}`,
        likeCount: 10 - index,
        detectedAt: new Date(`2026-12-${String(10 + index).padStart(2, '0')}T03:00:00.000Z`),
      }),
    );
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: many,
    });
    expect(payload.top).toHaveLength(5);
    expect(payload.top.map((entry) => entry.rank)).toEqual([1, 2, 3, 4, 5]);

    const tiedAtFive = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        ...many.slice(0, 5),
        candidate({
          sourceMessageId: 'tie',
          likeCount: many[4]!.likeCount,
          mehCount: many[4]!.mehCount,
          detectedAt: many[4]!.detectedAt,
        }),
      ],
    });
    expect(tiedAtFive.top).toHaveLength(6);
    expect(tiedAtFive.top.filter((entry) => entry.rank === 5)).toHaveLength(2);
  });

  it('種別ごとの1位は総合 TOP5 の外からも選ばれる', () => {
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        candidate({ sourceMessageId: 's1', likeCount: 10 }),
        candidate({ sourceMessageId: 's2', likeCount: 9 }),
        candidate({ sourceMessageId: 's3', likeCount: 8 }),
        candidate({ sourceMessageId: 's4', likeCount: 7 }),
        candidate({ sourceMessageId: 's5', likeCount: 6 }),
        candidate({
          sourceMessageId: 't1',
          verseKind: 'tanka',
          likeCount: 1,
          detectedAt: new Date('2026-12-20T03:00:00.000Z'),
        }),
        candidate({
          sourceMessageId: 'h1',
          seasonWords: ['蛙'],
          likeCount: 2,
          detectedAt: new Date('2026-12-21T03:00:00.000Z'),
        }),
      ],
    });
    expect(payload.top.map((entry) => entry.sourceMessageId)).toEqual([
      's1',
      's2',
      's3',
      's4',
      's5',
    ]);
    const bestByCategory = new Map(
      payload.categoryBest.map((best) => [best.category, best.entry.sourceMessageId]),
    );
    expect(bestByCategory.get('senryu')).toBe('s1');
    expect(bestByCategory.get('haiku')).toBe('h1');
    expect(bestByCategory.get('tanka')).toBe('t1');
    // 種別1位の entry には総合順位が入る
    expect(payload.categoryBest.find((best) => best.category === 'tanka')?.entry.rank).toBe(7);
  });

  it('種別1位が同順位タイの場合は全員を categoryBest に併記する', () => {
    const sameTime = new Date('2026-12-10T03:00:00.000Z');
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        candidate({ sourceMessageId: 's1', likeCount: 10 }),
        candidate({ sourceMessageId: 's2', likeCount: 9 }),
        candidate({ sourceMessageId: 's3', likeCount: 8 }),
        candidate({ sourceMessageId: 's4', likeCount: 7 }),
        candidate({ sourceMessageId: 's5', likeCount: 6 }),
        // 短歌の1位が同順位 (6位) タイで2件。find で先頭だけ拾うと
        // 2件目が top にも categoryBest にも現れず欠落する (回帰防止)。
        candidate({
          sourceMessageId: 't1',
          verseKind: 'tanka',
          likeCount: 3,
          mehCount: 1,
          detectedAt: sameTime,
        }),
        candidate({
          sourceMessageId: 't2',
          verseKind: 'tanka',
          likeCount: 3,
          mehCount: 1,
          detectedAt: sameTime,
        }),
      ],
    });
    const tankaBests = payload.categoryBest.filter((best) => best.category === 'tanka');
    expect(tankaBests.map((best) => best.entry.sourceMessageId)).toEqual(['t1', 't2']);
    expect(tankaBests.map((best) => best.entry.rank)).toEqual([6, 6]);
  });

  it('候補0件では hasCandidates=false で空のランキングになる', () => {
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [],
    });
    expect(payload.hasCandidates).toBe(false);
    expect(payload.top).toEqual([]);
    expect(payload.categoryBest).toEqual([]);
    expect(payload.periodKey).toBe('2026-12');
    expect(payload.periodStart).toBe('2026-12-01T00:00:00.000+09:00');
  });

  it('entry には区切り表示・投稿者・票数・元メッセージリンクが入る', () => {
    const payload = buildSenryuRankingPayload({
      guildId: GUILD_ID,
      period,
      generatedAt,
      candidates: [
        candidate({
          sourceMessageId: '12345',
          channelId: '6789',
          sourceAuthorId: '4242',
          sourceText: '古池や蛙飛び込む水の音',
          phrases: ['古池や', '蛙飛び込む', '水の音'],
          seasonWords: ['蛙'],
          likeCount: 3,
          mehCount: 1,
        }),
      ],
    });
    const entry = payload.top[0]!;
    expect(entry.segmentedText).toBe('古池や／蛙飛び込む／水の音');
    expect(entry.category).toBe('haiku');
    expect(entry.categoryLabel).toBe('俳句っぽい');
    expect(entry.likeCount).toBe(3);
    expect(entry.mehCount).toBe(1);
    expect(entry.messageUrl).toBe('https://discord.com/channels/111/6789/12345');
    expect(entry.detectedAt).toBe('2026-12-10T12:00:00.000+09:00');
  });
});

// ---------------------------------------------------------------------------
// ストア (インメモリ fake)
// ---------------------------------------------------------------------------

interface FakeDetectionRow {
  guildId: string;
  sourceMessageId: string;
  channelId: string;
  sourceAuthorId: string;
  sourceText: string;
  verseKind: string;
  seasonWords: string[];
  createdAt: Date;
}

interface FakeVoteRow {
  guildId: string;
  sourceMessageId: string;
  vote: string;
}

interface FakeEventRow {
  guildId: string;
  sourceMessageId: string;
  deletionKey: string | null;
}

function createFakePrisma() {
  const detections: FakeDetectionRow[] = [];
  const votes: FakeVoteRow[] = [];
  const events: FakeEventRow[] = [];
  const snapshots: SenryuRankingSnapshotRecord[] = [];
  let snapshotSeq = 0;

  const client: SenryuRankingPrismaClient = {
    senryuDetection: {
      async findMany(args) {
        const where = args.where as {
          guildId: string;
          createdAt: { gte: Date; lt: Date };
        };
        return detections
          .filter(
            (row) =>
              row.guildId === where.guildId &&
              row.createdAt >= where.createdAt.gte &&
              row.createdAt < where.createdAt.lt,
          )
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      },
    },
    senryuDetectionVote: {
      async findMany(args) {
        const where = args.where as { guildId: string; sourceMessageId: { in: string[] } };
        return votes.filter(
          (row) =>
            row.guildId === where.guildId && where.sourceMessageId.in.includes(row.sourceMessageId),
        );
      },
    },
    senryuDetectionEvent: {
      async findMany(args) {
        const where = args.where as {
          guildId: string;
          sourceMessageId: { in: string[] };
          deletionKey: string;
        };
        return events.filter(
          (row) =>
            row.guildId === where.guildId &&
            where.sourceMessageId.in.includes(row.sourceMessageId) &&
            row.deletionKey === where.deletionKey,
        );
      },
    },
    senryuRankingSnapshot: {
      async findUnique(args) {
        const where = args.where as {
          guildId_periodType_periodStart: {
            guildId: string;
            periodType: string;
            periodStart: Date;
          };
        };
        const key = where.guildId_periodType_periodStart;
        return (
          snapshots.find(
            (row) =>
              row.guildId === key.guildId &&
              row.periodType === key.periodType &&
              row.periodStart.getTime() === key.periodStart.getTime(),
          ) ?? null
        );
      },
      async create(args) {
        const data = args.data as Omit<
          SenryuRankingSnapshotRecord,
          'id' | 'createdAt' | 'updatedAt'
        > & {
          publishedAt?: Date | null;
        };
        if (
          snapshots.some(
            (row) =>
              row.guildId === data.guildId &&
              row.periodType === data.periodType &&
              row.periodStart.getTime() === data.periodStart.getTime(),
          )
        ) {
          throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
        }
        const row: SenryuRankingSnapshotRecord = {
          id: `snapshot-${(snapshotSeq += 1)}`,
          guildId: data.guildId,
          periodType: data.periodType,
          periodStart: data.periodStart,
          periodEnd: data.periodEnd,
          status: data.status,
          payload: data.payload,
          publishedAt: data.publishedAt ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        snapshots.push(row);
        return row;
      },
      async updateMany(args) {
        const where = args.where as { id: string; status: string };
        const data = args.data as Partial<SenryuRankingSnapshotRecord>;
        const row = snapshots.find((item) => item.id === where.id && item.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };
  return { client, detections, votes, events, snapshots };
}

const segmentByPipe = (text: string): Promise<string[]> => Promise.resolve(text.split('|'));

function detectionRow(
  overrides: Partial<FakeDetectionRow> & { sourceMessageId: string },
): FakeDetectionRow {
  return {
    guildId: GUILD_ID,
    channelId: '900',
    sourceAuthorId: '700',
    sourceText: '句|の|テスト',
    verseKind: 'five-seven-five',
    seasonWords: [],
    createdAt: new Date('2026-12-10T03:00:00.000Z'),
    ...overrides,
  };
}

describe('createSenryuRankingStore', () => {
  it('delegate が揃っていない環境では undefined を返す (migration 未適用相当)', () => {
    expect(createSenryuRankingStore(undefined)).toBeUndefined();
    expect(createSenryuRankingStore({})).toBeUndefined();
    expect(createSenryuRankingStore({ senryuRankingSnapshot: {} })).toBeUndefined();
  });

  it('期間内の検出を集計し、足切り・削除済み・期間外を除外する', async () => {
    const fake = createFakePrisma();
    fake.detections.push(
      detectionRow({ sourceMessageId: 'keep', sourceText: '残る|句|です' }),
      detectionRow({ sourceMessageId: 'no-like', sourceText: '票なし|句|です' }),
      detectionRow({ sourceMessageId: 'deleted', sourceText: '消えた|句|です' }),
      detectionRow({
        sourceMessageId: 'outside',
        sourceText: '期間外|句|です',
        createdAt: new Date('2026-11-15T03:00:00.000Z'),
      }),
    );
    fake.votes.push(
      { guildId: GUILD_ID, sourceMessageId: 'keep', vote: 'like' },
      { guildId: GUILD_ID, sourceMessageId: 'keep', vote: 'like' },
      { guildId: GUILD_ID, sourceMessageId: 'keep', vote: 'meh' },
      { guildId: GUILD_ID, sourceMessageId: 'deleted', vote: 'like' },
      { guildId: GUILD_ID, sourceMessageId: 'outside', vote: 'like' },
    );
    fake.events.push({ guildId: GUILD_ID, sourceMessageId: 'deleted', deletionKey: 'deleted' });

    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe });
    expect(store).toBeDefined();
    const { snapshot, created } = await store!.generateDraft(
      GUILD_ID,
      monthlyPeriod(2026, 12),
      new Date('2026-12-31T03:00:00.000Z'),
    );
    expect(created).toBe(true);
    expect(snapshot.status).toBe('draft');
    const payload = snapshot.payload as SenryuRankingPayload;
    expect(payload.hasCandidates).toBe(true);
    expect(payload.top).toHaveLength(1);
    expect(payload.top[0]).toMatchObject({
      sourceMessageId: 'keep',
      likeCount: 2,
      mehCount: 1,
      segmentedText: '残る／句／です',
    });
  });

  it('generateDraft は冪等で、既存 draft を票が動いても上書きしない', async () => {
    const fake = createFakePrisma();
    fake.detections.push(detectionRow({ sourceMessageId: 'one' }));
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe })!;

    const first = await store.generateDraft(
      GUILD_ID,
      monthlyPeriod(2026, 12),
      new Date('2026-12-31T03:00:00.000Z'),
    );
    // draft 生成後に票が増えても、再実行で payload は変わらない
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const second = await store.generateDraft(
      GUILD_ID,
      monthlyPeriod(2026, 12),
      new Date('2026-12-31T06:00:00.000Z'),
    );
    expect(second.created).toBe(false);
    expect(second.snapshot.id).toBe(first.snapshot.id);
    expect((second.snapshot.payload as SenryuRankingPayload).top[0]!.likeCount).toBe(1);
    expect(fake.snapshots).toHaveLength(1);
  });

  it('publish は公開時点の票で再集計して凍結し、再実行では書き換えない', async () => {
    const fake = createFakePrisma();
    fake.detections.push(detectionRow({ sourceMessageId: 'one' }));
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe })!;
    const period = monthlyPeriod(2026, 12);

    await store.generateDraft(GUILD_ID, period, new Date('2026-12-31T03:00:00.000Z'));
    // 月末の draft 生成後に票が増えたら、確定は公開時点の数字になる
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const publishedAt = new Date('2027-01-01T00:00:00.000Z'); // 1/1 9:00 JST
    const result = await store.publish(GUILD_ID, period, publishedAt);
    expect(result.published).toBe(true);
    expect(result.snapshot.status).toBe('published');
    expect(result.snapshot.publishedAt).toEqual(publishedAt);
    expect((result.snapshot.payload as SenryuRankingPayload).top[0]!.likeCount).toBe(2);

    // 確定後に票が変わっても凍結された数字は変わらない
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const again = await store.publish(GUILD_ID, period, new Date('2027-01-01T01:00:00.000Z'));
    expect(again.published).toBe(false);
    expect((again.snapshot.payload as SenryuRankingPayload).top[0]!.likeCount).toBe(2);
  });

  it('publish の競合で条件付き更新に負けたら、勝者の published 行を読み直して返す', async () => {
    const fake = createFakePrisma();
    fake.detections.push(detectionRow({ sourceMessageId: 'one' }));
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const winnerPublishedAt = new Date('2027-01-01T00:00:00.000Z');
    let rigged = true;
    const client: SenryuRankingPrismaClient = {
      ...fake.client,
      senryuRankingSnapshot: {
        ...fake.client.senryuRankingSnapshot,
        async updateMany(args) {
          if (rigged) {
            rigged = false;
            // 並行 tick (勝者) が先に確定させた状態を作り、敗者には 0 を返す
            const row = fake.snapshots.find((item) => item.status === 'draft')!;
            row.status = 'published';
            row.publishedAt = winnerPublishedAt;
            row.payload = { version: 1, marker: 'winner' };
            return { count: 0 };
          }
          return fake.client.senryuRankingSnapshot.updateMany(args);
        },
      },
    };
    const store = createSenryuRankingStore(client, { segmentText: segmentByPipe })!;
    const period = monthlyPeriod(2026, 12);
    await store.generateDraft(GUILD_ID, period, new Date('2026-12-31T03:00:00.000Z'));

    const result = await store.publish(GUILD_ID, period, new Date('2027-01-01T00:05:00.000Z'));
    // 戻り値は手元の古い draft ではなく、凍結済みの勝者の行でなければならない
    expect(result.published).toBe(false);
    expect(result.snapshot.status).toBe('published');
    expect(result.snapshot.publishedAt).toEqual(winnerPublishedAt);
    expect(result.snapshot.payload).toEqual({ version: 1, marker: 'winner' });
  });

  it('draft が無い publish は生成してそのまま確定する', async () => {
    const fake = createFakePrisma();
    fake.detections.push(detectionRow({ sourceMessageId: 'one' }));
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'one', vote: 'like' });
    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe })!;
    const result = await store.publish(
      GUILD_ID,
      monthlyPeriod(2026, 12),
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(result.published).toBe(true);
    expect(result.snapshot.status).toBe('published');
    expect(fake.snapshots).toHaveLength(1);
  });

  it('候補0件の期間も hasCandidates=false のスナップショットで確定できる', async () => {
    const fake = createFakePrisma();
    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe })!;
    const result = await store.publish(
      GUILD_ID,
      monthlyPeriod(2026, 12),
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(result.published).toBe(true);
    const payload = result.snapshot.payload as SenryuRankingPayload;
    expect(payload.hasCandidates).toBe(false);
    expect(payload.top).toEqual([]);
  });
});

describe('runSenryuRankingTick', () => {
  function setup() {
    const fake = createFakePrisma();
    fake.detections.push(
      detectionRow({ sourceMessageId: 'dec-one' }),
      detectionRow({
        sourceMessageId: 'nov-one',
        createdAt: new Date('2026-11-10T03:00:00.000Z'),
      }),
    );
    fake.votes.push(
      { guildId: GUILD_ID, sourceMessageId: 'dec-one', vote: 'like' },
      { guildId: GUILD_ID, sourceMessageId: 'nov-one', vote: 'like' },
    );
    const store = createSenryuRankingStore(fake.client, { segmentText: segmentByPipe })!;
    return { fake, store };
  }

  it('月末最終日は当月の draft を生成し、確定時刻を過ぎた前月分は先に確定する', async () => {
    const { fake, store } = setup();
    // 2026-11-30 12:00 JST
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2026-11-30T03:00:00.000Z'),
    );
    expect(result.draftsEnsured).toEqual(['2026-11']);
    // 10月分は確定時刻 (11/1 9:00) を過ぎているため、月末の tick でも
    // 未確定のまま残さず確定する (候補0件のため hasCandidates=false)
    expect(result.publishedConfirmed).toEqual(['2026-10']);
    expect(fake.snapshots).toHaveLength(2);
    const november = fake.snapshots.find(
      (row) => row.periodStart.getTime() === monthlyPeriod(2026, 11).start.getTime(),
    )!;
    expect(november.status).toBe('draft');
    const october = fake.snapshots.find(
      (row) => row.periodStart.getTime() === monthlyPeriod(2026, 10).start.getTime(),
    )!;
    expect(october.status).toBe('published');
    expect((october.payload as SenryuRankingPayload).hasCandidates).toBe(false);
  });

  it('12月31日は monthly と yearly の draft を両方生成する (前月分は先に確定)', async () => {
    const { fake, store } = setup();
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2026-12-31T03:00:00.000Z'),
    );
    expect(result.draftsEnsured).toEqual(['2026-12', '2026']);
    expect(result.publishedConfirmed).toEqual(['2026-11']);
    expect(fake.snapshots).toHaveLength(3);
    const drafts = fake.snapshots.filter((row) => row.status === 'draft');
    expect(drafts.map((row) => row.periodType).sort()).toEqual(['monthly', 'yearly']);
    const november = fake.snapshots.find((row) => row.status === 'published')!;
    expect((november.payload as SenryuRankingPayload).top[0]!.sourceMessageId).toBe('nov-one');
  });

  it('1月1日 9:00 JST 前は前月の draft を用意するだけで確定しない', async () => {
    const { fake, store } = setup();
    // 2027-01-01 08:00 JST = 2026-12-31T23:00Z
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2026-12-31T23:00:00.000Z'),
    );
    expect(result.draftsEnsured).toEqual(['2026-12', '2026']);
    expect(result.publishedConfirmed).toEqual([]);
    expect(fake.snapshots.every((row) => row.status === 'draft')).toBe(true);
  });

  it('1月1日 9:00 JST に前月の monthly と yearly を同時に確定する', async () => {
    const { fake, store } = setup();
    // 2027-01-01 09:00 JST = 2027-01-01T00:00Z
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2027-01-01T00:00:00.000Z'),
    );
    expect(result.publishedConfirmed).toEqual(['2026-12', '2026']);
    expect(fake.snapshots.map((row) => row.periodType).sort()).toEqual(['monthly', 'yearly']);
    expect(fake.snapshots.every((row) => row.status === 'published')).toBe(true);
    const yearly = fake.snapshots.find((row) => row.periodType === 'yearly')!;
    // 年間集計には11月と12月の両方の検出が入る
    expect(
      (yearly.payload as SenryuRankingPayload).top.map((entry) => entry.sourceMessageId),
    ).toEqual(expect.arrayContaining(['dec-one', 'nov-one']));
  });

  it('通常月は1日 9:00 の確定で yearly を作らない', async () => {
    const { fake, store } = setup();
    // 2026-12-01 09:00 JST = 2026-12-01T00:00Z
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2026-12-01T00:00:00.000Z'),
    );
    expect(result.publishedConfirmed).toEqual(['2026-11']);
    expect(fake.snapshots).toHaveLength(1);
    expect(fake.snapshots[0]!.periodType).toBe('monthly');
  });

  it('月末の tick しか成功しなくても、前月分 (12月は yearly も) が未確定で残らない', async () => {
    const { fake, store } = setup();
    // 12/31 に draft を生成した後、1月中は 1/31 の月末 tick まで成功しない。
    // 旧実装は月末分岐の early return で12月分が永久に未確定になった (回帰防止)。
    await runSenryuRankingTick(store, GUILD_ID, new Date('2026-12-31T03:00:00.000Z'));
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2027-01-31T03:00:00.000Z'), // 1/31 12:00 JST
    );
    expect(result.publishedConfirmed).toEqual(['2026-12', '2026']);
    expect(result.draftsEnsured).toEqual(['2027-01']);
    const published = fake.snapshots.filter((row) => row.status === 'published');
    expect(published.map((row) => row.periodType).sort()).toEqual(['monthly', 'monthly', 'yearly']);
    const january = fake.snapshots.find(
      (row) => row.periodStart.getTime() === monthlyPeriod(2027, 1).start.getTime(),
    )!;
    expect(january.status).toBe('draft');
  });

  it('1か月以上 tick が止まっても、再開後の tick で未確定分が遡って確定する', async () => {
    const { fake, store } = setup();
    await runSenryuRankingTick(store, GUILD_ID, new Date('2026-12-31T03:00:00.000Z'));
    // 1月中は一度も成功せず、2/1 9:00 JST の tick で再開する
    const result = await runSenryuRankingTick(
      store,
      GUILD_ID,
      new Date('2027-02-01T00:00:00.000Z'),
    );
    expect(result.publishedConfirmed).toEqual(['2027-01', '2026-12', '2026']);
    expect(fake.snapshots).toHaveLength(4); // 11月・12月・1月 monthly + 2026 yearly
    expect(fake.snapshots.every((row) => row.status === 'published')).toBe(true);
  });

  it('tick を繰り返しても published は増えず数字も変わらない (冪等)', async () => {
    const { fake, store } = setup();
    const at = new Date('2027-01-01T00:00:00.000Z');
    await runSenryuRankingTick(store, GUILD_ID, at);
    fake.votes.push({ guildId: GUILD_ID, sourceMessageId: 'dec-one', vote: 'like' });
    await runSenryuRankingTick(store, GUILD_ID, new Date('2027-01-01T02:00:00.000Z'));
    expect(fake.snapshots).toHaveLength(2);
    const monthly = fake.snapshots.find((row) => row.periodType === 'monthly')!;
    expect((monthly.payload as SenryuRankingPayload).top[0]!.likeCount).toBe(1);
  });
});
