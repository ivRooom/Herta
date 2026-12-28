import { describe, expect, it, vi } from 'vitest';
import type { MorphemeInfo } from './detect.js';
import {
  SENRYU_RULES_TTL_MS,
  buildSenryuRuleSnapshot,
  createSenryuRuleStore,
  type SenryuExclusionWordRow,
  type SenryuSeasonWordRow,
} from './rules.js';
import { SEASON_WORDS } from './season-words.js';

const info = (basicForm: string): MorphemeInfo => ({
  surface: basicForm,
  reading: '',
  basicForm,
  moraCount: 0,
});

interface FakeRulesPrisma {
  state: {
    seasonRows: SenryuSeasonWordRow[];
    exclusionRows: SenryuExclusionWordRow[];
    failWith: Error | null;
    seasonCalls: number;
    exclusionCalls: number;
    lastSeasonArgs: Record<string, unknown> | null;
  };
  senryuSeasonWord: { findMany: (args: Record<string, unknown>) => Promise<SenryuSeasonWordRow[]> };
  senryuExclusionWord: {
    findMany: (args: Record<string, unknown>) => Promise<SenryuExclusionWordRow[]>;
  };
}

function createFakePrisma(
  seasonRows: SenryuSeasonWordRow[] = [],
  exclusionRows: SenryuExclusionWordRow[] = [],
): FakeRulesPrisma {
  const state: FakeRulesPrisma['state'] = {
    seasonRows: seasonRows.map((row) => ({ ...row })),
    exclusionRows: exclusionRows.map((row) => ({ ...row })),
    failWith: null,
    seasonCalls: 0,
    exclusionCalls: 0,
    lastSeasonArgs: null,
  };
  return {
    state,
    senryuSeasonWord: {
      findMany: async (args) => {
        state.seasonCalls += 1;
        state.lastSeasonArgs = args;
        if (state.failWith) throw state.failWith;
        return state.seasonRows.map((row) => ({ ...row }));
      },
    },
    senryuExclusionWord: {
      findMany: async () => {
        state.exclusionCalls += 1;
        if (state.failWith) throw state.failWith;
        return state.exclusionRows.map((row) => ({ ...row }));
      },
    },
  };
}

const seasonRow = (word: string, season = 'winter', enabled = true): SenryuSeasonWordRow => ({
  word,
  season,
  enabled,
});

describe('createSenryuRuleStore の delegate 判定', () => {
  it('delegate が揃っていない環境では undefined を返す', () => {
    expect(createSenryuRuleStore(undefined)).toBeUndefined();
    expect(createSenryuRuleStore({})).toBeUndefined();
    expect(
      createSenryuRuleStore({ senryuSeasonWord: { findMany: async () => [] } }),
    ).toBeUndefined();
    expect(
      createSenryuRuleStore({ senryuExclusionWord: { findMany: async () => [] } }),
    ).toBeUndefined();
  });

  it('delegate が揃っていればストアを返す', () => {
    expect(createSenryuRuleStore(createFakePrisma())).toBeDefined();
  });
});

describe('SenryuRuleStore のスナップショット', () => {
  it('初回ロード前は内蔵リスト相当 (蛙を検出し、除外語は空)', () => {
    const store = createSenryuRuleStore(createFakePrisma());
    expect(store).toBeDefined();
    if (!store) return;
    const snapshot = store.getSnapshot();
    expect(snapshot.seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual(['蛙']);
    expect(snapshot.exclusionWords.size).toBe(0);
  });

  it('季語の追加が再読込で判定器へ反映される', async () => {
    const prisma = createFakePrisma([seasonRow('雪')], [{ word: 'ガチャ' }]);
    let nowMs = 0;
    const store = createSenryuRuleStore(prisma, { now: () => nowMs });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]);
    expect(store.getSnapshot().exclusionWords.has('ガチャ')).toBe(true);
    // 季語は enabled:true の行だけを問い合わせる
    expect(prisma.state.lastSeasonArgs).toEqual({ where: { enabled: true } });

    // Admin で蛙を追加し、TTL 満了後に再読込すると反映される
    prisma.state.seasonRows.push(seasonRow('蛙', 'spring'));
    nowMs += SENRYU_RULES_TTL_MS;
    store.refreshIfStale();
    await vi.waitFor(() =>
      expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([
        '蛙',
      ]),
    );
    expect(prisma.state.seasonCalls).toBe(2);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual(['蛙']);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);
  });

  it('季語の削除が再読込で判定器へ反映される', async () => {
    const prisma = createFakePrisma([seasonRow('雪'), seasonRow('蛙', 'spring')]);
    let nowMs = 0;
    const store = createSenryuRuleStore(prisma, { now: () => nowMs });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual(['蛙']);

    prisma.state.seasonRows = prisma.state.seasonRows.filter((row) => row.word !== '蛙');
    nowMs += SENRYU_RULES_TTL_MS;
    store.refreshIfStale();
    await vi.waitFor(() =>
      expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]),
    );
    expect(prisma.state.seasonCalls).toBe(2);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);
  });

  it('enabled:false の季語は判定器に入らない', async () => {
    const prisma = createFakePrisma([
      seasonRow('雪'),
      { word: '蛙', season: 'spring', enabled: false },
    ]);
    const store = createSenryuRuleStore(prisma);
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]);
  });

  it('TTL 内は findMany が再実行されない', async () => {
    const prisma = createFakePrisma([seasonRow('雪')]);
    let nowMs = 0;
    const store = createSenryuRuleStore(prisma, { now: () => nowMs });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(prisma.state.seasonCalls).toBe(1);
    expect(prisma.state.exclusionCalls).toBe(1);

    nowMs += SENRYU_RULES_TTL_MS - 1;
    store.refreshIfStale();
    store.refreshIfStale();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(prisma.state.seasonCalls).toBe(1);
    expect(prisma.state.exclusionCalls).toBe(1);
  });

  it('TTL 満了後は再読込される', async () => {
    const prisma = createFakePrisma([seasonRow('雪')]);
    let nowMs = 0;
    const store = createSenryuRuleStore(prisma, { now: () => nowMs });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    nowMs += SENRYU_RULES_TTL_MS;
    store.refreshIfStale();
    await vi.waitFor(() => expect(prisma.state.seasonCalls).toBe(2));
    expect(prisma.state.exclusionCalls).toBe(2);
  });

  it('TTL 満了時の再読込を kick した直後は旧スナップショットが残る (反映は成功後)', async () => {
    // S7a2 修正 (CodeRabbit 指摘): 「Admin の変更は最大5分で反映」は
    // 過大な保証で、再読込はバックグラウンド非同期のため、kick した
    // 当該メッセージは旧スナップショットで処理される。
    const prisma = createFakePrisma([seasonRow('雪')]);
    let nowMs = 0;
    const store = createSenryuRuleStore(prisma, { now: () => nowMs });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]);

    // Admin で蛙を追加し、TTL 満了後に再読込を kick する
    prisma.state.seasonRows.push(seasonRow('蛙', 'spring'));
    nowMs += SENRYU_RULES_TTL_MS;
    store.refreshIfStale();
    // kick 直後はまだ旧スナップショット (蛙は入っていない)
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([]);
    // 再読込の成功後に反映される
    await vi.waitFor(() =>
      expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('蛙')])).toEqual([
        '蛙',
      ]),
    );
    expect(prisma.state.seasonCalls).toBe(2);
  });

  it('並行した load() は単一の読み込みに集約される', async () => {
    const prisma = createFakePrisma([seasonRow('雪')]);
    const store = createSenryuRuleStore(prisma);
    expect(store).toBeDefined();
    if (!store) return;

    await Promise.all([store.load(), store.load(), store.load()]);
    expect(prisma.state.seasonCalls).toBe(1);
    expect(prisma.state.exclusionCalls).toBe(1);
  });
});

describe('SenryuRuleStore のフォールバック (fail-soft)', () => {
  it('初回から DB が読めない場合は内蔵75語＋除外語なしで検出を続ける', async () => {
    const prisma = createFakePrisma([seasonRow('雪')], [{ word: 'ガチャ' }]);
    prisma.state.failWith = new Error('connection failed');
    const onLoadError = vi.fn();
    const store = createSenryuRuleStore(prisma, { onLoadError });
    expect(store).toBeDefined();
    if (!store) return;

    // 失敗しても例外は投げない
    await store.load();
    expect(onLoadError).toHaveBeenCalledTimes(1);
    const snapshot = store.getSnapshot();
    // 内蔵リスト相当: 全75語が判定器に入っている
    expect(
      snapshot.seasonWordDetector.detectSeasonWords(SEASON_WORDS.map((entry) => info(entry.word))),
    ).toEqual(SEASON_WORDS.map((entry) => entry.word));
    expect(snapshot.exclusionWords.size).toBe(0);
  });

  it('読み込み済みの後に失敗しても直前のスナップショットを保持する', async () => {
    const prisma = createFakePrisma([seasonRow('雪')], [{ word: 'ガチャ' }]);
    let nowMs = 0;
    const onLoadError = vi.fn();
    const store = createSenryuRuleStore(prisma, { now: () => nowMs, onLoadError });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);

    prisma.state.failWith = new Error('connection failed');
    nowMs += SENRYU_RULES_TTL_MS;
    store.refreshIfStale();
    await vi.waitFor(() => expect(onLoadError).toHaveBeenCalledTimes(1));
    expect(prisma.state.seasonCalls).toBe(2);
    // 直前のスナップショット (DB 由来の雪＋ガチャ除外) が残る
    expect(store.getSnapshot().seasonWordDetector.detectSeasonWords([info('雪')])).toEqual(['雪']);
    expect(store.getSnapshot().exclusionWords.has('ガチャ')).toBe(true);
  });

  it('失敗後の再試行は次回 TTL 満了時まで行わない', async () => {
    const prisma = createFakePrisma([seasonRow('雪')]);
    prisma.state.failWith = new Error('connection failed');
    let nowMs = 0;
    const onLoadError = vi.fn();
    const store = createSenryuRuleStore(prisma, { now: () => nowMs, onLoadError });
    expect(store).toBeDefined();
    if (!store) return;

    await store.load();
    expect(prisma.state.seasonCalls).toBe(1);

    nowMs += SENRYU_RULES_TTL_MS - 1;
    store.refreshIfStale();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(prisma.state.seasonCalls).toBe(1);
    expect(onLoadError).toHaveBeenCalledTimes(1);

    // TTL 満了で再試行する (まだ失敗する)
    nowMs += 1;
    store.refreshIfStale();
    await vi.waitFor(() => expect(onLoadError).toHaveBeenCalledTimes(2));
    expect(prisma.state.seasonCalls).toBe(2);
  });
});

describe('buildSenryuRuleSnapshot', () => {
  it('不正な季節の行と空文字の語は無視する', () => {
    const snapshot = buildSenryuRuleSnapshot(
      [
        { word: '雪', season: 'winter', enabled: true },
        { word: '謎語', season: 'unknown-season', enabled: true },
        { word: '', season: 'winter', enabled: true },
        { word: '蛙', season: 'spring', enabled: false },
      ],
      [{ word: 'ガチャ' }, { word: '' }],
    );
    expect(snapshot.seasonWordDetector.detectSeasonWords([info('雪'), info('謎語')])).toEqual([
      '雪',
    ]);
    expect(snapshot.exclusionWords).toEqual(new Set(['ガチャ']));
  });
});
