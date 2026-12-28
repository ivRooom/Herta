import { describe, expect, it } from 'vitest';
import {
  EMBED_COLOR_ERROR,
  EMBED_COLOR_NEUTRAL,
  EMBED_COLOR_PRIMARY,
  EMBED_COLOR_SUCCESS,
  EMBED_COLOR_WARNING,
  GAME_CHOICES,
  MAX_EMBED_FIELDS,
  MAX_EMBED_FIELD_VALUE_CHARS,
  MAX_EMBED_TOTAL_CHARS,
  buildGameAccountsErrorEmbed,
  buildLinkSuccessEmbed,
  buildListEmbed,
  buildProgressEmbed,
  buildScoreCharacterEmbed,
  buildScoreEmbed,
  buildUnlinkCancelledEmbed,
  buildUnlinkConfirmEmbed,
  buildUnlinkSuccessEmbed,
  buildUnsupportedProgressEmbed,
  buildUnsupportedScoreEmbed,
  embedCharacterCount,
  formatGameAccountsError,
  formatJstDateTime,
  formatPercent,
  formatPercentBar,
  formatRolls,
  formatRollsShort,
  formatScoreBar,
  gameName,
  isProgressSupported,
  isScoreFormula,
  isShowcaseSupported,
  buildBuildScoreField,
  buildTargetProfileField,
  nextScoreProfileBuildIndex,
  parseScoreProfileValue,
  resolveScoreProfileValue,
  scoreProfileOptions,
  scoreProfileValue,
  buildScoreCardSummaryEmbed,
  buildScoreCharacterFields,
  buildScoreDetailEmbed,
  buildScoreDetailPageEmbed,
  buildScoreDetailPages,
  buildScoreFormulaAutocompleteChoices,
  buildScoreSelectionLabel,
  scoreDetailNeedsPaging,
  targetProfileLineGroups,
  buildScoreFormulaOptions,
  isBuildScoreFormulaValue,
  parseScoreViewStateToken,
  scoreCardRequestInput,
  scoreFormulaLabel,
  scoreTargetProfiles,
  scoreViewStateToken,
  selectedTargetProfile,
  SCORE_VIEW_DEFAULT_STATE,
  type ScoreViewState,
  scoreLabel,
  scorePieceLabel,
  scoreRollLegend,
  scoreRollsTotal,
  scoreSwitcherCharacters,
  RANKING_DEFAULT_SELECTION,
  buildRankingEmbed,
  rankingCardRequestInput,
  rankingRequestInput,
  rankingSlotLabel,
} from './game-accounts-core.js';
import type { HoyolabProgressSnapshot, IvrmGameAccountsResult } from './game-accounts-ivrm.js';

type ListResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'list' }>;
type ScoreResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'score' }>;
type LinkResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'link' }>;
type ProgressResult = Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'progress' }>;

const fetchedAt = '2026-11-15T14:43:29.060Z';

describe('game definitions', () => {
  it('covers the six supported titles with Japanese choice labels', () => {
    expect(GAME_CHOICES).toEqual([
      { name: '原神', value: 'genshin' },
      { name: '崩壊：スターレイル', value: 'starrail' },
      { name: 'ゼンレスゾーンゼロ', value: 'zzz' },
      { name: 'アークナイツ：エンドフィールド', value: 'endfield' },
      { name: '鳴潮', value: 'wuthering' },
      { name: 'NTE', value: 'nte' },
    ]);
    expect(gameName('genshin')).toBe('原神');
    expect(gameName('unknown-game')).toBe('unknown-game');
    expect(isShowcaseSupported('genshin')).toBe(true);
    expect(isShowcaseSupported('wuthering')).toBe(false);
    expect(isShowcaseSupported('nte')).toBe(false);
  });
  it('names the score per game in its own terms', () => {
    expect(scoreLabel('genshin')).toBe('聖遺物スコア');
    expect(scoreLabel('starrail')).toBe('遺物スコア');
    expect(scoreLabel('zzz')).toBe('ドライブディスクスコア');
  });
});

describe('formatJstDateTime', () => {
  it('renders JST and treats missing or invalid values as not fetched', () => {
    expect(formatJstDateTime(fetchedAt)).toBe('2026/11/15 23:43 (JST)');
    expect(formatJstDateTime(null)).toBe('未取得');
    expect(formatJstDateTime(undefined)).toBe('未取得');
    expect(formatJstDateTime('not-a-date')).toBe('未取得');
  });
});

describe('formatRolls', () => {
  it('labels stats in Japanese, sorts by count and hides zero counts', () => {
    expect(formatRolls({ critDmg: 3, critRate: 3, energyRecharge: 1, hpPercent: 0 })).toBe(
      '会心率×3・会心ダメージ×3・元素チャージ効率×1',
    );
    expect(formatRolls({})).toBe('有効ロールなし');
    expect(formatRolls({ customStat: 2 })).toBe('customStat×2');
  });
});

describe('formatRollsShort', () => {
  it('compresses stat labels without dropping roll kinds or counts', () => {
    expect(formatRollsShort({ critDmg: 3, critRate: 3, energyRecharge: 1, hpPercent: 0 })).toBe(
      '率×3・ダメ×3・チャージ×1',
    );
    expect(formatRollsShort({ atkPercent: 3, elementalMastery: 2, defPercent: 1, spd: 1 })).toBe(
      '攻撃%×3・熟知×2・防御%×1・速度×1',
    );
    expect(formatRollsShort({})).toBe('有効ロールなし');
    expect(formatRollsShort({ customStat: 2 })).toBe('customStat×2');
  });
  it('keeps the same ordering as the full-label form', () => {
    const rolls = { energyRecharge: 2, critDmg: 2, critRate: 3, hpPercent: 2 };
    expect(formatRollsShort(rolls)).toBe('率×3・ダメ×2・チャージ×2・HP%×2');
  });
});

describe('scorePieceLabel', () => {
  it('names Genshin pieces by slot in showcase order', () => {
    expect([0, 1, 2, 3, 4].map((index) => scorePieceLabel('genshin', index))).toEqual([
      '花',
      '羽',
      '砂',
      '杯',
      '冠',
    ]);
    expect(scorePieceLabel('genshin', 5)).toBe('部位6');
  });
  it('names Star Rail pieces by slot in showcase order', () => {
    expect([0, 1, 2, 3, 4, 5].map((index) => scorePieceLabel('starrail', index))).toEqual([
      '頭',
      '腕',
      '胴',
      '脚',
      '球',
      '縄',
    ]);
  });
  it('numbers ZZZ discs and Endfield equipment', () => {
    expect(scorePieceLabel('zzz', 0)).toBe('ディスク1');
    expect(scorePieceLabel('zzz', 5)).toBe('ディスク6');
    expect(scorePieceLabel('endfield', 0)).toBe('装備1');
    expect(scorePieceLabel('endfield', 3)).toBe('装備4');
    expect(scorePieceLabel('unknown-game', 1)).toBe('部位2');
  });
});

describe('formatScoreBar', () => {
  it('renders an empty bar at zero and a full bar at or above the scale max', () => {
    expect(formatScoreBar(0, 'genshin')).toBe('▱▱▱▱▱▱▱▱▱▱');
    expect(formatScoreBar(250, 'genshin')).toBe('▰▰▰▰▰▰▰▰▰▰');
    expect(formatScoreBar(999, 'genshin')).toBe('▰▰▰▰▰▰▰▰▰▰');
    expect(formatScoreBar(-10, 'genshin')).toBe('▱▱▱▱▱▱▱▱▱▱');
  });
  it('scales per game: six-piece games use a 300 max', () => {
    expect(formatScoreBar(160.8, 'genshin')).toBe('▰▰▰▰▰▰▱▱▱▱');
    expect(formatScoreBar(150, 'genshin')).toBe('▰▰▰▰▰▰▱▱▱▱');
    expect(formatScoreBar(150, 'starrail')).toBe('▰▰▰▰▰▱▱▱▱▱');
    expect(formatScoreBar(150, 'zzz')).toBe('▰▰▰▰▰▱▱▱▱▱');
    expect(formatScoreBar(100, 'endfield')).toBe('▰▰▰▰▰▱▱▱▱▱');
    expect(formatScoreBar(125, 'unknown-game')).toBe('▰▰▰▰▰▱▱▱▱▱');
  });
});

describe('scoreRollLegend', () => {
  it('explains the non-obvious short labels once per game', () => {
    expect(scoreRollLegend('genshin')).toContain('チャージ=元素チャージ効率');
    expect(scoreRollLegend('genshin')).toContain('熟知=元素熟知');
    expect(scoreRollLegend('starrail')).toBe('率=会心率・ダメ=会心ダメージ');
  });
});
describe('buildListEmbed', () => {
  it('guides to registration when nothing is linked', () => {
    const result: ListResult = { status: 'ok', action: 'list', accounts: [] };
    const embed = buildListEmbed(result);
    expect(embed.description).toContain('登録済みのゲームアカウントはありません');
    expect(embed.fields).toBeUndefined();
  });
  it('shows UID and last sync per game as fields, with unsupported titles marked', () => {
    const result: ListResult = {
      status: 'ok',
      action: 'list',
      accounts: [
        {
          gameCode: 'genshin',
          uid: '812468719',
          region: null,
          createdAt: fetchedAt,
          updatedAt: fetchedAt,
          showcaseStatus: 'ok',
          showcaseFetchedAt: fetchedAt,
        },
        {
          gameCode: 'starrail',
          uid: '800123456',
          region: null,
          createdAt: fetchedAt,
          updatedAt: fetchedAt,
          showcaseStatus: null,
          showcaseFetchedAt: null,
        },
        {
          gameCode: 'wuthering',
          uid: '123456789',
          region: null,
          createdAt: fetchedAt,
          updatedAt: fetchedAt,
          showcaseStatus: null,
          showcaseFetchedAt: null,
        },
      ],
    };
    const embed = buildListEmbed(result);
    expect(embed.title).toBe('🎮 登録済みのゲームアカウント');
    expect(embed.color).toBe(EMBED_COLOR_PRIMARY);
    expect(embed.fields).toHaveLength(3);
    expect(embed.fields?.[0]).toEqual({
      name: '原神',
      value: 'UID 812468719\n最終同期：2026/11/15 23:43 (JST)',
    });
    expect(embed.fields?.[1]?.value).toContain('最終同期：未取得');
    expect(embed.fields?.[2]?.value).toContain('ショーケース未対応');
  });
  it('keeps the total embed size within budget when UIDs are extremely long', () => {
    const longUid = '1'.repeat(1020);
    const result: ListResult = {
      status: 'ok',
      action: 'list',
      accounts: Array.from({ length: 6 }, (_, index) => ({
        gameCode: ['genshin', 'starrail', 'zzz', 'endfield', 'wuthering', 'nte'][index]!,
        uid: longUid,
        region: null,
        createdAt: fetchedAt,
        updatedAt: fetchedAt,
        showcaseStatus: null,
        showcaseFetchedAt: null,
      })),
    };
    const embed = buildListEmbed(result);
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
    expect(embed.fields?.at(-1)?.name).toContain('ほか');
  });
});

describe('buildScoreEmbed', () => {
  const base: ScoreResult = {
    status: 'ok',
    action: 'score',
    gameCode: 'genshin',
    uid: '812468719',
    showcaseStatus: 'ok',
    fetchedAt,
    hasSnapshot: true,
    characters: [
      {
        id: '10000098',
        name: 'クロリンデ',
        level: 80,
        artifactScore: {
          total: 160.8,
          version: 1,
          perPiece: [
            { cv: 34.9, rolls: { critRate: 3, critDmg: 3, energyRecharge: 1 } },
            { cv: 28, rolls: { critRate: 2, critDmg: 2 } },
          ],
        },
      },
      { id: '10000061', name: '綺良々', level: 70, artifactScore: null },
      { id: '10000091', name: null, level: 60, artifactScore: null },
    ],
  };
  it('renders one field per character with a score bar and slot-named breakdowns', () => {
    const embed = buildScoreEmbed(base);
    expect(embed.title).toBe('🎮 原神の聖遺物スコア');
    expect(embed.color).toBe(EMBED_COLOR_PRIMARY);
    expect(embed.footer?.text).toBe(
      'UID 812468719 ・ 取得：2026/11/15 23:43 (JST) ・ 凡例：率=会心率・ダメ=会心ダメージ・チャージ=元素チャージ効率・熟知=元素熟知',
    );
    expect(embed.fields).toHaveLength(3);
    expect(embed.fields?.[0]?.name).toBe('クロリンデ Lv.80 ・ スコア 160.8');
    expect(embed.fields?.[0]?.value).toContain('▰▰▰▰▰▰▱▱▱▱');
    expect(embed.fields?.[0]?.value).toContain('花 CV 34.9（率×3・ダメ×3・チャージ×1）');
    expect(embed.fields?.[0]?.value).toContain('羽 CV 28.0（率×2・ダメ×2）');
    expect(embed.fields?.[1]).toEqual({ name: '綺良々 Lv.70', value: 'スコアなし' });
    expect(embed.fields?.[2]?.name).toBe('キャラクターID 10000091 Lv.60');
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
  });
  it('names Star Rail pieces by slot and scales the bar to six pieces', () => {
    const embed = buildScoreEmbed({
      ...base,
      gameCode: 'starrail',
      characters: [
        {
          id: '1001',
          name: 'テストキャラ',
          level: 80,
          artifactScore: {
            total: 150,
            version: 1,
            perPiece: [
              { cv: 30, rolls: { critRate: 3, critDmg: 2 } },
              { cv: 25, rolls: { critDmg: 3 } },
              { cv: 20, rolls: { critRate: 2 } },
              { cv: 25, rolls: { critDmg: 2 } },
              { cv: 25, rolls: { critRate: 1 } },
              { cv: 25, rolls: { critDmg: 1 } },
            ],
          },
        },
      ],
    });
    const value = embed.fields?.[0]?.value ?? '';
    expect(value).toContain('▰▰▰▰▰▱▱▱▱▱');
    expect(value).toContain('頭 CV 30.0（率×3・ダメ×2）');
    expect(value).toContain('縄 CV 25.0（ダメ×1）');
    expect(embed.footer?.text).toContain('凡例：率=会心率・ダメ=会心ダメージ');
  });
  it('omits the legend when no character has a score', () => {
    const embed = buildScoreEmbed({
      ...base,
      characters: [{ id: '10000061', name: '綺良々', level: 70, artifactScore: null }],
    });
    expect(embed.footer?.text).toBe('UID 812468719 ・ 取得：2026/11/15 23:43 (JST)');
  });
  it('titles the embed with each game’s own score term', () => {
    expect(buildScoreEmbed({ ...base, gameCode: 'starrail' }).title).toBe(
      '🎮 崩壊：スターレイルの遺物スコア',
    );
    expect(buildScoreEmbed({ ...base, gameCode: 'zzz' }).title).toBe(
      '🎮 ゼンレスゾーンゼロのドライブディスクスコア',
    );
  });
  it('explains when no snapshot exists yet', () => {
    const embed = buildScoreEmbed({ ...base, hasSnapshot: false, characters: [] });
    expect(embed.description).toContain('ショーケースはまだ取得できていません');
    expect(embed.description).toContain('状態：ok');
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.fields).toBeUndefined();
  });
});

describe('buildScoreEmbed limits', () => {
  function manyCharacters(count: number, piecesPerCharacter = 2): ScoreResult['characters'] {
    return Array.from({ length: count }, (_, index) => ({
      id: String(1000 + index),
      name: `キャラ${index}`,
      level: 80,
      artifactScore: {
        total: 100,
        version: 1,
        perPiece: Array.from({ length: piecesPerCharacter }, () => ({
          cv: 30,
          rolls: { critRate: 3, critDmg: 3, energyRecharge: 1 },
        })),
      },
    }));
  }
  it('caps fields at 25 and folds the rest into an omission field', () => {
    const embed = buildScoreEmbed({
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      showcaseStatus: 'ok',
      fetchedAt,
      hasSnapshot: true,
      characters: manyCharacters(30),
    });
    expect(embed.fields).toHaveLength(MAX_EMBED_FIELDS);
    expect(embed.fields?.at(-1)?.name).toContain('ほか 6 件');
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
  });
  it('truncates an over-long field value to 1024 chars', () => {
    const embed = buildScoreEmbed({
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      showcaseStatus: 'ok',
      fetchedAt,
      hasSnapshot: true,
      characters: manyCharacters(1, 60),
    });
    const value = embed.fields?.[0]?.value ?? '';
    expect(value.length).toBeLessThanOrEqual(MAX_EMBED_FIELD_VALUE_CHARS);
    expect(value.endsWith('…')).toBe(true);
  });
  it('fits 30 pieces in one field now that the breakdown is compressed', () => {
    // 旧形式 (番号+正式名称) では 30 部位で 1024 字を超えて切り捨てられた。
    const embed = buildScoreEmbed({
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      showcaseStatus: 'ok',
      fetchedAt,
      hasSnapshot: true,
      characters: manyCharacters(1, 30),
    });
    const value = embed.fields?.[0]?.value ?? '';
    expect(value.length).toBeLessThanOrEqual(MAX_EMBED_FIELD_VALUE_CHARS);
    expect(value.endsWith('…')).toBe(false);
    expect(value).toContain('花 CV 30.0（率×3・ダメ×3・チャージ×1）');
    expect(value).toContain('部位30 CV 30.0（率×3・ダメ×3・チャージ×1）');
  });
  it('keeps the whole embed within 6000 chars even with many long fields', () => {
    const embed = buildScoreEmbed({
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      showcaseStatus: 'ok',
      fetchedAt,
      hasSnapshot: true,
      characters: manyCharacters(24, 30),
    });
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
    for (const field of embed.fields ?? []) {
      expect(field.value.length).toBeLessThanOrEqual(MAX_EMBED_FIELD_VALUE_CHARS);
    }
    expect(embed.fields?.at(-1)?.name).toContain('ほか');
  });
});

describe('link / unlink / error embeds', () => {
  const linkBase: LinkResult = {
    status: 'ok',
    action: 'link',
    account: {
      gameCode: 'genshin',
      uid: '812468719',
      region: null,
      createdAt: fetchedAt,
      updatedAt: fetchedAt,
    },
    showcase: { status: 'ok', stale: false, fetchedAt },
  };
  it('reports a fetched showcase after linking, in the success color', () => {
    const embed = buildLinkSuccessEmbed(linkBase);
    expect(embed.color).toBe(EMBED_COLOR_SUCCESS);
    expect(embed.title).toContain('原神 のUID（812468719）を登録しました');
    expect(embed.description).toContain('ショーケースを取得しました（2026/11/15 23:43 (JST)）');
  });
  it('reports a pending showcase and UID-only titles honestly', () => {
    expect(
      buildLinkSuccessEmbed({
        ...linkBase,
        showcase: { status: 'pending', stale: false, fetchedAt: null },
      }).description,
    ).toContain('ショーケースはまだ取得できていません（状態：pending）');
    expect(
      buildLinkSuccessEmbed({
        ...linkBase,
        account: { ...linkBase.account, gameCode: 'nte' },
      }).description,
    ).toContain('UIDの登録のみ行いました');
  });
  it('confirms unlink and names the game', () => {
    const embed = buildUnlinkSuccessEmbed('starrail');
    expect(embed.color).toBe(EMBED_COLOR_SUCCESS);
    expect(embed.title).toContain('崩壊：スターレイル のUID登録を解除しました');
  });
  it('asks for confirmation in the warning color and reports cancellation as neutral', () => {
    const confirm = buildUnlinkConfirmEmbed('genshin');
    expect(confirm.color).toBe(EMBED_COLOR_WARNING);
    expect(confirm.description).toContain('よろしいですか？');
    const cancelled = buildUnlinkCancelledEmbed('genshin');
    expect(cancelled.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(cancelled.description).toContain('キャンセルしました');
  });
  it('keeps the current error wording, shown in the error color', () => {
    const embed = buildGameAccountsErrorEmbed({ status: 'not-linked' });
    expect(embed.color).toBe(EMBED_COLOR_ERROR);
    expect(embed.description).toContain('会員連携が見つかりません');
    expect(embed.description).toContain('https://member.ivrm.jp/profile');
    expect(embed.description).toBe(formatGameAccountsError({ status: 'not-linked' }));
  });
  it('maps every failure status to a distinct message', () => {
    expect(formatGameAccountsError({ status: 'not-found', error: 'game_not_found' })).toContain(
      '連携対象外',
    );
    expect(
      formatGameAccountsError({ status: 'not-found', error: 'game_account_not_found' }),
    ).toContain('/game link で登録してください');
    expect(
      formatGameAccountsError({ status: 'invalid-input', field: 'uid', message: '形式が違います' }),
    ).toBe('入力を確認してください（uid：形式が違います）');
    expect(formatGameAccountsError({ status: 'ineligible-guild' })).toContain('対象外');
    expect(formatGameAccountsError({ status: 'unconfigured' })).toContain('未設定');
    expect(formatGameAccountsError({ status: 'unavailable' })).toContain('接続できません');
  });
  it('explains unsupported games for score as a neutral embed', () => {
    const embed = buildUnsupportedScoreEmbed('wuthering');
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.description).toContain(
      '鳴潮 はショーケース取得に未対応のため、スコアを表示できません',
    );
  });
});

describe('score switcher (one character at a time)', () => {
  function scored(
    id: string,
    name: string | null,
    total: number,
  ): ScoreResult['characters'][number] {
    return { id, name, level: 80, artifactScore: { total, version: 1, perPiece: [] } };
  }
  function resultWith(characters: ScoreResult['characters']): ScoreResult {
    return {
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      showcaseStatus: 'ok',
      fetchedAt,
      hasSnapshot: true,
      characters,
    };
  }

  it('keeps only scored characters, in showcase order', () => {
    const result = resultWith([
      scored('10000098', 'クロリンデ', 160.8),
      { id: '10000061', name: '綺良々', level: 70, artifactScore: null },
      scored('10000046', '胡桃', 74.5),
    ]);
    expect(scoreSwitcherCharacters(result).map((character) => character.id)).toEqual([
      '10000098',
      '10000046',
    ]);
  });

  it('caps the switcher at six characters', () => {
    const result = resultWith(
      Array.from({ length: 8 }, (_, index) => scored(`1000000${index}`, `キャラ${index}`, 10)),
    );
    expect(scoreSwitcherCharacters(result)).toHaveLength(6);
  });

  it('builds an embed for exactly one character, with its switcher position', () => {
    const result = resultWith([
      scored('10000098', 'クロリンデ', 160.8),
      scored('10000046', '胡桃', 74.5),
      { id: '10000061', name: '綺良々', level: 70, artifactScore: null },
    ]);
    const embed = buildScoreCharacterEmbed(result, '10000046');
    expect(embed?.title).toBe('🎮 原神の聖遺物スコア');
    expect(embed?.fields).toHaveLength(1);
    expect(embed?.fields?.[0]?.name).toBe('胡桃 Lv.80 ・ スコア 74.5');
    expect(embed?.footer?.text).toContain('UID 812468719');
    expect(embed?.footer?.text).toContain('凡例：');
    expect(embed?.footer?.text).toContain('2 / 2');
    expect(embedCharacterCount(embed!)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
  });

  it('omits the position for a single scored character', () => {
    const result = resultWith([scored('10000098', 'クロリンデ', 160.8)]);
    const embed = buildScoreCharacterEmbed(result, '10000098');
    expect(embed?.footer?.text).not.toContain('1 / 1');
  });

  it('returns null for an unknown character and without a snapshot', () => {
    const result = resultWith([scored('10000098', 'クロリンデ', 160.8)]);
    expect(buildScoreCharacterEmbed(result, '10000099')).toBeNull();
    expect(buildScoreCharacterEmbed({ ...result, hasSnapshot: false }, '10000098')).toBeNull();
  });

  it('shows roll counts instead of CV under the rolls formula (#1366)', () => {
    const result = resultWith([
      {
        id: '10000098',
        name: 'クロリンデ',
        level: 80,
        artifactScore: {
          total: 160.8,
          version: 1,
          perPiece: [
            { cv: 34.9, rolls: { critRate: 3, critDmg: 3, energyRecharge: 1 } },
            { cv: 30.3, rolls: { critDmg: 2 } },
          ],
        },
      },
    ]);
    expect(scoreRollsTotal(result.characters[0]!)).toBe(9);
    const embed = buildScoreCharacterEmbed(result, '10000098', 'rolls');
    expect(embed?.fields?.[0]?.name).toBe('クロリンデ Lv.80 ・ 有効ロール数 9');
    expect(embed?.fields?.[0]?.value).toContain('花 7 ロール（率×3・ダメ×3・チャージ×1）');
    expect(embed?.fields?.[0]?.value).toContain('羽 2 ロール（ダメ×2）');
    expect(embed?.fields?.[0]?.value).not.toContain('CV');
    expect(embed?.footer?.text).toContain('計算方法：有効ロール数');
  });

  it('shows the role-optimized score under the role formula (#1366)', () => {
    const result = resultWith([
      {
        id: '10000098',
        name: 'クロリンデ',
        level: 80,
        artifactScore: {
          total: 160.8,
          version: 1,
          perPiece: [{ cv: 34.9, rolls: { critRate: 3 } }],
          roleScore: { total: 20.7, perPiece: [7.0], role: 'attacker', profile: 'atk', version: 1 },
        },
      },
    ]);
    const embed = buildScoreCharacterEmbed(result, '10000098', 'role');
    expect(embed?.fields?.[0]?.name).toBe('クロリンデ Lv.80 ・ ロール最適化 20.7');
    expect(embed?.fields?.[0]?.value).toContain('役割：アタッカー');
    expect(embed?.fields?.[0]?.value).toContain('花 7.0');
    expect(embed?.footer?.text).toContain('計算方法：ロール最適化');
    expect(embed?.footer?.text).not.toContain('凡例：');
  });

  it('marks the role score as not-yet-computed when the snapshot predates it', () => {
    const result = resultWith([scored('10000098', 'クロリンデ', 160.8)]);
    const embed = buildScoreCharacterEmbed(result, '10000098', 'role');
    expect(embed?.fields?.[0]?.name).toBe('クロリンデ Lv.80 ・ ロール最適化 未計算');
    expect(embed?.fields?.[0]?.value).toContain('まだ計算されていません');
  });

  it('builds the card request with an explicit formula', () => {
    expect(scoreCardRequestInput('genshin', '10000098', 'role')).toEqual({
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'role',
    });
    expect(isScoreFormula('cv')).toBe(true);
    expect(isScoreFormula('role')).toBe(true);
    expect(isScoreFormula('bogus')).toBe(false);
    expect(scoreFormulaLabel('role')).toBe('ロール最適化');
  });
});

describe('progress support', () => {
  it('covers Genshin, Star Rail and ZZZ, matching the API', () => {
    expect(isProgressSupported('genshin')).toBe(true);
    expect(isProgressSupported('starrail')).toBe(true);
    expect(isProgressSupported('zzz')).toBe(true);
    expect(isProgressSupported('endfield')).toBe(false);
    expect(isProgressSupported('wuthering')).toBe(false);
    expect(isProgressSupported('nte')).toBe(false);
  });

  it('explains unsupported games as a neutral embed', () => {
    const embed = buildUnsupportedProgressEmbed('wuthering');
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.description).toContain('鳴潮 は探索度（HoYoLAB戦績）の表示に未対応です');
    expect(embed.description).toContain(
      '対応しているのは原神・崩壊：スターレイル・ゼンレスゾーンゼロです',
    );
    expect(formatGameAccountsError({ status: 'progress-unsupported' })).toContain(
      '対応しているのは原神・崩壊：スターレイル・ゼンレスゾーンゼロです',
    );
  });
});

describe('formatPercentBar / formatPercent', () => {
  it('renders an empty bar at 0 and a full bar at 100, clamping outliers', () => {
    expect(formatPercentBar(0)).toBe('▱▱▱▱▱▱▱▱▱▱');
    expect(formatPercentBar(100)).toBe('▰▰▰▰▰▰▰▰▰▰');
    expect(formatPercentBar(120)).toBe('▰▰▰▰▰▰▰▰▰▰');
    expect(formatPercentBar(-5)).toBe('▱▱▱▱▱▱▱▱▱▱');
    expect(formatPercentBar(50)).toBe('▰▰▰▰▰▱▱▱▱▱');
  });

  it('drops the decimal part for whole percents only', () => {
    expect(formatPercent(100)).toBe('100');
    expect(formatPercent(0)).toBe('0');
    expect(formatPercent(96.4)).toBe('96.4');
  });
});

describe('buildProgressEmbed', () => {
  const succeededAt = '2026-11-16T01:15:00.000Z';

  function genshinSnapshot(): HoyolabProgressSnapshot {
    return {
      gameCode: 'genshin',
      uid: '812468719',
      player: { nickname: 'いゔる。', level: 56 },
      stats: {
        activeDays: 320,
        achievements: 580,
        characters: 42,
        waypoints: 183,
        domains: 35,
        commonChests: 800,
        exquisiteChests: 900,
        preciousChests: 300,
        luxuriousChests: 150,
        magicChests: 120,
        totalChests: 2270,
      },
      explorations: [
        { id: 1, name: 'モンド', percent: 96.4, level: 10, offerings: [] },
        { id: 2, name: 'フォンテーヌ', percent: 100, level: 10, offerings: [] },
        { id: 3, name: 'ナタ', percent: null, level: null, offerings: [] },
      ],
      endgame: [
        {
          kind: 'spiral_abyss',
          scheduleId: 42,
          maxFloor: '12-3',
          totalStars: 36,
          totalScore: null,
          hasData: true,
        },
      ],
    };
  }

  function progressResult(
    overrides: Partial<ProgressResult> = {},
    snapshot: HoyolabProgressSnapshot | null = genshinSnapshot(),
  ): ProgressResult {
    return {
      status: 'ok',
      action: 'progress',
      gameCode: snapshot?.gameCode ?? 'genshin',
      uid: '812468719',
      progressStatus: 'ok',
      fetchedAt: succeededAt,
      succeededAt,
      hasProgress: snapshot !== null,
      progress: snapshot,
      ...overrides,
    };
  }

  it('renders Genshin areas with bars, the chest breakdown and the Abyss', () => {
    const embed = buildProgressEmbed(progressResult());
    expect(embed.title).toBe('🗺️ 原神の探索度');
    expect(embed.color).toBe(EMBED_COLOR_PRIMARY);
    expect(embed.description).toContain('いゔる。');
    expect(embed.description).toContain('冒険ランク 56');
    const exploration = embed.fields?.find((field) => field.name === 'エリア別探索度');
    expect(exploration?.value).toContain('モンド ▰▰▰▰▰▰▰▰▰▰ 96.4%');
    expect(exploration?.value).toContain('フォンテーヌ ▰▰▰▰▰▰▰▰▰▰ 100%');
    expect(exploration?.value).toContain('ナタ 未計測');
    const chests = embed.fields?.find((field) => field.name === '宝箱');
    expect(chests?.value).toContain('合計 2,270');
    expect(chests?.value).toContain('普通の宝箱 800');
    expect(chests?.value).toContain('珍奇な宝箱 120');
    const record = embed.fields?.find((field) => field.name === '記録');
    expect(record?.value).toContain('アチーブメント 580');
    const abyss = embed.fields?.find((field) => field.name === '深境螺旋');
    expect(abyss?.value).toBe('到達 12-3 ・ ★36');
    expect(embed.footer?.text).toContain('UID 812468719');
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
  });

  it('renders Genshin Theater and Stygian Onslaught next to the Abyss', () => {
    const snapshot = genshinSnapshot();
    snapshot.endgame = [
      ...snapshot.endgame,
      {
        kind: 'imaginarium_theater',
        scheduleId: 31,
        maxFloor: null,
        totalStars: null,
        totalScore: null,
        hasData: true,
        maxRoundId: 10,
        medalNum: 8,
        difficultyId: 4,
        heraldry: 3,
      },
      {
        kind: 'stygian_onslaught',
        scheduleId: 13,
        maxFloor: null,
        totalStars: null,
        totalScore: null,
        hasData: true,
        bestDifficulty: 5,
        bestSeconds: 185,
      },
    ];
    const embed = buildProgressEmbed(progressResult({}, snapshot));
    const theater = embed.fields?.find((field) => field.name === '幻想シアター');
    expect(theater?.value).toBe('第10幕 ・ メダル 8 ・ 難易度 幻想 ・ 紋章 3');
    const stygian = embed.fields?.find((field) => field.name === '幽境の激戦');
    expect(stygian?.value).toBe('難易度 5 ・ ベスト 3:05');
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
  });

  it('does not list Genshin Theater or Stygian modes without a recorded attempt', () => {
    const snapshot = genshinSnapshot();
    snapshot.endgame = [
      ...snapshot.endgame,
      {
        kind: 'imaginarium_theater',
        scheduleId: 31,
        maxFloor: null,
        totalStars: null,
        totalScore: null,
        hasData: false,
      },
      {
        kind: 'stygian_onslaught',
        scheduleId: 13,
        maxFloor: null,
        totalStars: null,
        totalScore: null,
        hasData: false,
      },
    ];
    const embed = buildProgressEmbed(progressResult({}, snapshot));
    expect(embed.fields?.some((field) => field.name === '幻想シアター')).toBe(false);
    expect(embed.fields?.some((field) => field.name === '幽境の激戦')).toBe(false);
    expect(embed.fields?.find((field) => field.name === '深境螺旋')?.value).toBe(
      '到達 12-3 ・ ★36',
    );
  });

  it('renders Star Rail chests and all three endgame modes in one field', () => {
    const snapshot: HoyolabProgressSnapshot = {
      gameCode: 'starrail',
      uid: '804899751',
      player: { nickname: 'いゔる。', level: 70 },
      stats: { activeDays: 210, achievements: 340, characters: 28, chests: 1248 },
      explorations: [],
      endgame: [
        {
          kind: 'memory_of_chaos',
          scheduleId: 12,
          maxFloor: '12',
          totalStars: 36,
          totalScore: null,
          hasData: true,
        },
        {
          kind: 'pure_fiction',
          scheduleId: 12,
          maxFloor: null,
          totalStars: 12,
          totalScore: 65432,
          hasData: true,
        },
        {
          kind: 'apocalyptic_shadow',
          scheduleId: 12,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: false,
        },
      ],
    };
    const embed = buildProgressEmbed(progressResult({}, snapshot));
    expect(embed.title).toBe('🗺️ 崩壊：スターレイルの探索度');
    expect(embed.description).toContain('開拓レベル 70');
    const record = embed.fields?.find((field) => field.name === '記録');
    expect(record?.value).toContain('宝箱 1,248');
    const endgame = embed.fields?.find((field) => field.name === '高難易度コンテンツ');
    expect(endgame?.value).toContain('混沌の記憶：到達 12 ・ ★36');
    expect(endgame?.value).toContain('虚構叙事：★12 ・ スコア 65,432');
    // Modes without a recorded attempt this schedule are not listed.
    expect(endgame?.value).not.toContain('末日の幻影');
  });

  it('renders ZZZ stats and both endgame modes with their detail metrics', () => {
    const snapshot: HoyolabProgressSnapshot = {
      gameCode: 'zzz',
      uid: '1300123456',
      player: { nickname: null, level: null },
      stats: {
        activeDays: 320,
        achievements: 210,
        characters: 18,
        bangboos: 12,
        shiyuFrontiers: 7,
        interKnotReputation: 'インターノットレベル 55',
      },
      explorations: [],
      endgame: [
        {
          kind: 'shiyu_defense',
          scheduleId: 12,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          ratings: { S: 6, A: 1 },
          fastestClearSeconds: 185,
        },
        {
          kind: 'deadly_assault',
          scheduleId: 34,
          maxFloor: null,
          totalStars: 9,
          totalScore: 52340,
          hasData: true,
          rankPercent: '8.2%',
        },
      ],
    };
    const embed = buildProgressEmbed(progressResult({ uid: '1300123456' }, snapshot));
    expect(embed.title).toBe('🗺️ ゼンレスゾーンゼロの探索度');
    // ZZZ has no nickname or numeric level; the reputation string is the player line.
    expect(embed.description).toBe('インターノットレベル 55');
    const record = embed.fields?.find((field) => field.name === '記録');
    expect(record?.value).toContain('活動日数 320');
    expect(record?.value).toContain('所持エージェント 18');
    expect(record?.value).toContain('所持ボンプー 12');
    const endgame = embed.fields?.find((field) => field.name === '高難易度コンテンツ');
    expect(endgame?.value).toContain(
      '式輿防衛戦：評価 S×6 ・ A×1 ・ 最速クリア 3:05 ・ フロンティア 7',
    );
    expect(endgame?.value).toContain('危局強襲戦：スコア 52,340 ・ ★9 ・ 上位 8.2%');
    expect(embed.footer?.text).toContain('UID 1300123456');
  });

  it('notes an empty ZZZ endgame schedule instead of dropping the section', () => {
    const snapshot: HoyolabProgressSnapshot = {
      gameCode: 'zzz',
      uid: '1300123456',
      player: { nickname: null, level: null },
      stats: { activeDays: 10 },
      explorations: [],
      endgame: [
        {
          kind: 'deadly_assault',
          scheduleId: 34,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: false,
        },
      ],
    };
    const embed = buildProgressEmbed(progressResult({ uid: '1300123456' }, snapshot));
    const endgame = embed.fields?.find((field) => field.name === '高難易度コンテンツ');
    expect(endgame?.value).toBe('今期の記録はまだありません');
  });

  it('notes an empty endgame schedule instead of dropping the section', () => {
    const snapshot = genshinSnapshot();
    snapshot.endgame = [
      {
        kind: 'spiral_abyss',
        scheduleId: 42,
        maxFloor: null,
        totalStars: 0,
        totalScore: null,
        hasData: false,
      },
    ];
    const embed = buildProgressEmbed(progressResult({}, snapshot));
    const endgame = embed.fields?.find((field) => field.name === '高難易度コンテンツ');
    expect(endgame?.value).toBe('今期の記録はまだありません');
  });

  it('guides to wait when nothing has been fetched yet', () => {
    const embed = buildProgressEmbed(
      progressResult({ progressStatus: null, fetchedAt: null, succeededAt: null }, null),
    );
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.description).toContain('まだ取得できていません');
    expect(embed.description).not.toContain('状態：');
  });

  it('surfaces the stored status when the last fetch failed', () => {
    const embed = buildProgressEmbed(progressResult({ progressStatus: 'auth_invalid' }, null));
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.description).toContain('まだ取得できていません（状態：auth_invalid）');
  });

  it('tells the member to publish their record when the status is not_public', () => {
    const embed = buildProgressEmbed(progressResult({ progressStatus: 'not_public' }, null));
    expect(embed.color).toBe(EMBED_COLOR_WARNING);
    expect(embed.description).toContain('非公開になっています');
    expect(embed.description).toContain('公開をONにすると');
  });

  it('keeps a long exploration list within the embed limits', () => {
    const snapshot = genshinSnapshot();
    snapshot.explorations = Array.from({ length: 40 }, (_, index) => ({
      id: index + 1,
      name: `とても長い名前のエリア第${index + 1}区域`,
      percent: 87.5,
      level: 10,
      offerings: [],
    }));
    const embed = buildProgressEmbed(progressResult({}, snapshot));
    expect(embed.fields!.length).toBeLessThanOrEqual(MAX_EMBED_FIELDS);
    expect(embedCharacterCount(embed)).toBeLessThanOrEqual(MAX_EMBED_TOTAL_CHARS);
    for (const field of embed.fields ?? []) {
      expect(field.value.length).toBeLessThanOrEqual(MAX_EMBED_FIELD_VALUE_CHARS);
    }
    // 40 areas at 12 lines per field need 4 exploration fields, all kept.
    expect(embed.fields?.filter((field) => field.name.startsWith('エリア別探索度'))).toHaveLength(
      4,
    );
  });
});

const rankingEntry = {
  rank: 1,
  memberName: '他の人',
  isSelf: false,
  characterId: '10000046',
  characterNameJa: '胡桃',
  score: 180.2,
  slot: null,
  rollsTotal: 12,
  fetchedAt: '2026-11-18T00:00:00.000Z',
};
const rankingSelfEntry = {
  ...rankingEntry,
  rank: 2,
  memberName: '自分',
  isSelf: true,
  characterId: '10000098',
  characterNameJa: 'クロリンデ',
  score: 160.8,
  rollsTotal: 9,
};
const rankingResult: Extract<IvrmGameAccountsResult, { status: 'ok'; action: 'ranking' }> = {
  status: 'ok',
  action: 'ranking',
  gameCode: 'genshin',
  axis: 'character',
  formula: 'cv',
  characterId: null,
  slot: null,
  limit: 10,
  populationSize: 2,
  viewerInPopulation: true,
  entries: [rankingEntry, rankingSelfEntry],
  selfEntries: [rankingSelfEntry],
  availableCharacters: [
    { characterId: '10000046', characterNameJa: '胡桃', memberCount: 1 },
    { characterId: '10000098', characterNameJa: 'クロリンデ', memberCount: 1 },
  ],
  availableSlots: ['flower', 'plume', 'sands', 'goblet', 'circlet'],
};

describe('buildRankingEmbed (#1196 R3)', () => {
  it('lists entries in rank order, bolds the viewer and adds their ranks', () => {
    const embed = buildRankingEmbed(rankingResult, RANKING_DEFAULT_SELECTION);
    expect(embed.title).toContain('サーバー内ランキング');
    expect(embed.description).toContain('公開設定をONにしたメンバー 2 人');
    const lines = embed.fields?.[0]?.value.split('\n') ?? [];
    expect(lines[0]).toContain('1.');
    expect(lines[0]).toContain('胡桃');
    expect(lines[0]).toContain('180.2');
    expect(lines[1]).toContain('**');
    expect(lines[1]).toContain('クロリンデ');
    expect(embed.fields?.[1]?.name).toBe('あなたの順位');
    expect(embed.fields?.[1]?.value).toContain('2 位');
  });

  it('guides a viewer who is not in the population', () => {
    const embed = buildRankingEmbed(
      { ...rankingResult, viewerInPopulation: false, selfEntries: [] },
      RANKING_DEFAULT_SELECTION,
    );
    expect(embed.fields?.[1]?.value).toContain('ランキング対象に含まれていません');
  });

  it('shows a neutral empty embed when nobody has a score yet', () => {
    const embed = buildRankingEmbed(
      { ...rankingResult, entries: [], selfEntries: [], populationSize: 0 },
      RANKING_DEFAULT_SELECTION,
    );
    expect(embed.color).toBe(EMBED_COLOR_NEUTRAL);
    expect(embed.description).toContain('まだスコア付きのショーケースがありません');
  });

  it('formats the rolls formula as a count and labels piece slots', () => {
    // The API returns the rolls total in `score` for the rolls formula.
    const rolls = buildRankingEmbed(
      {
        ...rankingResult,
        axis: 'formula',
        formula: 'rolls',
        entries: [{ ...rankingEntry, score: 12 }],
        selfEntries: [],
      },
      { axis: 'formula', characterId: null, slot: null, formula: 'rolls' },
    );
    expect(rolls.fields?.[0]?.value).toContain('12 ロール');
    const piece = buildRankingEmbed(
      {
        ...rankingResult,
        axis: 'piece',
        entries: [{ ...rankingEntry, slot: 'flower' }],
        selfEntries: [],
      },
      { axis: 'piece', characterId: null, slot: 'flower', formula: 'cv' },
    );
    expect(piece.fields?.[0]?.value).toContain('(花)');
    expect(piece.description).toContain('花');
  });
});

describe('ranking helpers (#1196 R3)', () => {
  it('sends only the condition that belongs to the axis', () => {
    expect(
      rankingRequestInput('genshin', {
        axis: 'character',
        characterId: '10000098',
        slot: 'flower',
        formula: 'rolls',
      }),
    ).toEqual({
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'character',
      characterId: '10000098',
      limit: 10,
    });
    expect(
      rankingRequestInput('genshin', {
        axis: 'piece',
        characterId: '10000098',
        slot: 'sands',
        formula: 'rolls',
      }),
    ).toEqual({ action: 'ranking', gameCode: 'genshin', axis: 'piece', slot: 'sands', limit: 10 });
    expect(
      rankingRequestInput('genshin', {
        axis: 'formula',
        characterId: null,
        slot: null,
        formula: 'rolls',
      }),
    ).toEqual({
      action: 'ranking',
      gameCode: 'genshin',
      axis: 'formula',
      formula: 'rolls',
      limit: 10,
    });
  });

  it('builds the ranking_card input from the same selection without a limit', () => {
    expect(
      rankingCardRequestInput('genshin', {
        axis: 'character',
        characterId: '10000098',
        slot: 'flower',
        formula: 'rolls',
      }),
    ).toEqual({
      action: 'ranking_card',
      gameCode: 'genshin',
      axis: 'character',
      characterId: '10000098',
    });
    expect(
      rankingCardRequestInput('genshin', {
        axis: 'formula',
        characterId: null,
        slot: null,
        formula: 'rolls',
      }),
    ).toEqual({
      action: 'ranking_card',
      gameCode: 'genshin',
      axis: 'formula',
      formula: 'rolls',
    });
  });

  it('labels slots including ZZZ discs and unknown keys', () => {
    expect(rankingSlotLabel('flower')).toBe('花');
    expect(rankingSlotLabel('rope')).toBe('縄');
    expect(rankingSlotLabel('disc3')).toBe('ディスク3');
    expect(rankingSlotLabel('mystery')).toBe('mystery');
    // Prototype keys must never resolve through the prototype chain.
    expect(rankingSlotLabel('constructor')).toBe('constructor');
    expect(rankingSlotLabel('toString')).toBe('toString');
  });

  it('adds the opt-in guidance to the empty state for viewers outside the population', () => {
    const embed = buildRankingEmbed(
      {
        ...rankingResult,
        entries: [],
        selfEntries: [],
        populationSize: 0,
        viewerInPopulation: false,
      },
      RANKING_DEFAULT_SELECTION,
    );
    expect(embed.description).toContain('まだスコア付きのショーケースがありません');
    expect(embed.description).toContain('「ゲームアカウント」をON');
    const included = buildRankingEmbed(
      {
        ...rankingResult,
        entries: [],
        selfEntries: [],
        populationSize: 0,
        viewerInPopulation: true,
      },
      RANKING_DEFAULT_SELECTION,
    );
    expect(included.description).not.toContain('「ゲームアカウント」をON');
  });

  it('labels the piece in personal placements on the piece axis', () => {
    const embed = buildRankingEmbed(
      {
        ...rankingResult,
        axis: 'piece',
        selfEntries: [{ ...rankingEntry, isSelf: true, slot: 'sands' }],
      },
      { axis: 'piece', characterId: null, slot: null, formula: 'cv' },
    );
    expect(embed.fields?.[1]?.value).toContain('(砂)');
  });
});

describe('build score view state (#3385 S6)', () => {
  const catalogue = [
    { id: 'genshin_atk_pct', labelJa: '攻撃%簡易', version: 1, family: 'jabrek' },
    { id: 'genshin_def_pct', labelJa: '防御%簡易', version: 1, family: 'jabrek' },
  ];
  const buildScore = {
    kind: 'score',
    selection: {
      state: 'auto',
      formulaId: 'genshin_def_pct',
      version: 1,
      reason: 'role_profile',
      provisional: false,
    },
    settingsVersion: 2,
    formula: {
      id: 'genshin_def_pct',
      version: 1,
      labelJa: '防御%簡易',
      family: 'jabrek',
      sourceUrl: 'https://example.com/guide',
      descriptionJa: '防御%で評価する',
    },
    availableFormulaIds: ['genshin_atk_pct', 'genshin_def_pct'],
    total: 47.6,
    perPiece: [
      { score: 7.3, contributions: [] },
      { score: 6.2, contributions: [] },
    ],
    scoredPieceCount: 2,
    historySupported: false,
  };
  const targetProfile = {
    buildId: 'b1',
    buildName: '標準ビルド',
    isDefaultBuild: true,
    mode: 'normal',
    weaponConditionKind: 'any',
    weaponId: '',
    weaponMatch: 'not_applicable',
    levelRequirement: null,
    conditionNote: null,
    weaponNotice: null,
    gameVersion: null,
    source: {
      kind: 'guide',
      name: '攻略ガイド',
      url: null,
      timestamp: null,
      checkedOn: '2026-12-20',
    },
    targets: [
      {
        statId: 'critRate',
        targetBasis: 'final',
        unit: 'percent',
        comparator: 'gte',
        value: 60,
        valueHigh: null,
        sortOrder: 0,
        currentValue: 58.2,
        comparison: { status: 'short', diff: 1.8, diffUnit: 'pt' },
        source: {
          kind: 'guide',
          name: '攻略ガイド',
          url: null,
          timestamp: null,
          checkedOn: '2026-12-20',
        },
      },
    ],
  };
  const character = {
    id: '10000098',
    name: 'クロリンデ',
    level: 80,
    artifactScore: { total: 160.8, version: 1, perPiece: [{ cv: 34.9, rolls: { critRate: 3 } }] },
    buildScore,
    targetProfiles: [targetProfile],
  };
  const result: ScoreResult = {
    status: 'ok',
    action: 'score',
    gameCode: 'genshin',
    uid: '812468719',
    showcaseStatus: 'ok',
    fetchedAt,
    hasSnapshot: true,
    buildScoreFormulas: catalogue,
    characters: [character],
  };

  it('round-trips the state token and rejects unknown indices', () => {
    const state: ScoreViewState = {
      buildFormula: 'genshin_def_pct',
      view: 'detail',
      mode: 'hard',
      buildIndex: 2,
      headline: 'build',
    };
    const token = scoreViewStateToken(state, catalogue);
    expect(token).toBe('x2dh2b');
    expect(parseScoreViewStateToken(token, catalogue)).toEqual(state);
    expect(parseScoreViewStateToken('x0cn0l', catalogue)).toEqual(SCORE_VIEW_DEFAULT_STATE);
    expect(parseScoreViewStateToken('x9cn0l', catalogue)).toBeNull();
    expect(parseScoreViewStateToken('garbage', catalogue)).toBeNull();
  });

  it('builds formula options from the API catalogue only', () => {
    const options = buildScoreFormulaOptions(result);
    expect(options.map((option) => option.value)).toEqual([
      'auto',
      'genshin_atk_pct',
      'genshin_def_pct',
    ]);
    expect(isBuildScoreFormulaValue(result, 'genshin_def_pct')).toBe(true);
    expect(isBuildScoreFormulaValue(result, 'starrail_hp')).toBe(false);
  });

  it('formats the build-score field from the API block', () => {
    const field = buildBuildScoreField('genshin', character);
    expect(field?.name).toContain('ビルドスコア 47.6');
    expect(field?.name).toContain('防御%簡易');
    expect(field?.value).toContain('ロール・プロファイル');
    expect(field?.value).toContain('花 7.3');
    expect(buildBuildScoreField('genshin', { ...character, buildScore: null })).toBeNull();
    const contribution = buildBuildScoreField('endfield', {
      ...character,
      buildScore: { ...buildScore, kind: 'contribution_only', total: null, perPiece: null },
    });
    expect(contribution?.name).toContain('装備寄与');
  });

  it('formats the selected target profile with status and source', () => {
    const fields = buildScoreCharacterFields('genshin', character, SCORE_VIEW_DEFAULT_STATE);
    const target = fields.find((field) => field.name.startsWith('目標'));
    expect(target?.name).toContain('達成 0/1');
    expect(target?.value).toContain('会心率 58.2pt / 目標 60pt ・ 不足（あと 1.8pt）');
    expect(target?.value).toContain('出典：攻略ガイド（2026-12-20確認）');
    expect(selectedTargetProfile(character, SCORE_VIEW_DEFAULT_STATE)?.buildId).toBe('b1');
    expect(scoreTargetProfiles(character, 'hard')).toEqual([]);
    // No published profiles means no target field at all (fail-closed).
    expect(
      buildScoreCharacterFields(
        'genshin',
        { ...character, targetProfiles: [] },
        SCORE_VIEW_DEFAULT_STATE,
      ).some((field) => field.name.startsWith('目標')),
    ).toBe(false);
  });

  // #1302 (S7 ext 3): one build+mode can carry both an `any` and a
  // `signature` profile; the select value must tell them apart.
  const signatureProfile = {
    ...targetProfile,
    weaponConditionKind: 'signature',
    weaponMatch: 'unknown',
    levelRequirement: 'Lv.90以上',
    conditionNote: '戦闘中バフ込みの数値です（出典明記）',
    weaponNotice: null,
  };
  const variantCharacter = {
    ...character,
    targetProfiles: [targetProfile, signatureProfile],
  };

  it('gives weapon variants distinct select values and labels (#1302)', () => {
    const options = scoreProfileOptions(variantCharacter);
    expect(options.map((option) => option.value)).toEqual(['normal:b1:any', 'normal:b1:signature']);
    expect(new Set(options.map((option) => option.value)).size).toBe(2);
    expect(options[0]?.label).toContain('武器条件なし');
    expect(options[1]?.label).toContain('モチーフ武器前提');
    expect(scoreProfileValue(signatureProfile)).toBe('normal:b1:signature');
    // A character without variants keeps the legacy label shape.
    const single = scoreProfileOptions(character);
    expect(single[0]?.label).toBe('通常・標準ビルド');
    expect(single[0]?.value).toBe('normal:b1:any');
  });

  it('resolves each weapon variant separately from its select value (#1302)', () => {
    expect(resolveScoreProfileValue(variantCharacter, 'normal:b1:any')).toEqual({
      mode: 'normal',
      index: 0,
    });
    expect(resolveScoreProfileValue(variantCharacter, 'normal:b1:signature')).toEqual({
      mode: 'normal',
      index: 1,
    });
    expect(
      selectedTargetProfile(variantCharacter, { ...SCORE_VIEW_DEFAULT_STATE, buildIndex: 2 })
        ?.weaponConditionKind,
    ).toBe('signature');
    // A specific-weapon profile round-trips through the encoded value.
    const weaponProfile = {
      ...targetProfile,
      weaponConditionKind: 'weapon',
      weaponId: 'w:1',
      weaponMatch: 'matched',
    };
    const weaponCharacter = { ...character, targetProfiles: [weaponProfile] };
    expect(scoreProfileValue(weaponProfile)).toBe('normal:b1:weapon:w%3A1');
    expect(resolveScoreProfileValue(weaponCharacter, 'normal:b1:weapon:w%3A1')).toEqual({
      mode: 'normal',
      index: 0,
    });
    expect(resolveScoreProfileValue(weaponCharacter, 'normal:b1:any')).toBeNull();
  });

  it('cycles through every weapon variant exactly once (#1302)', () => {
    const at = (buildIndex: number) => ({ ...SCORE_VIEW_DEFAULT_STATE, buildIndex });
    expect(nextScoreProfileBuildIndex(variantCharacter, at(1))).toBe(2);
    expect(nextScoreProfileBuildIndex(variantCharacter, at(2))).toBe(1);
    // Fewer than two candidates in the mode: no cycling.
    expect(nextScoreProfileBuildIndex(character, at(1))).toBeNull();
    expect(nextScoreProfileBuildIndex(variantCharacter, { ...at(1), mode: 'hard' })).toBeNull();
  });

  it('shows levelRequirement and conditionNote on the target field (#1302)', () => {
    const field = buildTargetProfileField(variantCharacter, {
      ...SCORE_VIEW_DEFAULT_STATE,
      buildIndex: 2,
    });
    expect(field?.value).toContain('Lv.90以上');
    expect(field?.value).toContain('戦闘中バフ込みの数値です（出典明記）');
    // The existing target rows and source line stay intact.
    expect(field?.value).toContain('会心率 58.2pt / 目標 60pt ・ 不足（あと 1.8pt）');
    expect(field?.value).toContain('出典：攻略ガイド（2026-12-20確認）');
    // Profiles without notes render exactly as before.
    const plain = buildTargetProfileField(character, SCORE_VIEW_DEFAULT_STATE);
    expect(plain?.value).not.toContain('Lv.90以上');
    expect(plain?.value).not.toContain('戦闘中バフ込み');
  });

  it('resolves legacy select values fail-soft (#1302)', () => {
    // Values posted before #1302 carry no weapon condition; they
    // resolve to the first profile of the build instead of throwing.
    expect(parseScoreProfileValue('normal:b1')).toEqual({
      mode: 'normal',
      buildId: 'b1',
      weaponConditionKind: null,
      weaponId: null,
    });
    expect(resolveScoreProfileValue(variantCharacter, 'normal:b1')).toEqual({
      mode: 'normal',
      index: 0,
    });
    expect(resolveScoreProfileValue(variantCharacter, 'hard:b1')).toBeNull();
    expect(resolveScoreProfileValue(variantCharacter, 'garbage')).toBeNull();
    expect(parseScoreProfileValue('sideways:b1:any')).toBeNull();
    expect(parseScoreProfileValue('normal:b1:weapon:%E0%A4%A')).toBeNull();
  });

  it('uses cardAvailable for the switcher when the API provides it', () => {
    const mixed: ScoreResult = {
      ...result,
      characters: [
        { id: '1', name: 'A', level: 80, artifactScore: null, cardAvailable: true },
        {
          id: '2',
          name: 'B',
          level: 80,
          artifactScore: { total: 10, version: 1, perPiece: [] },
          cardAvailable: false,
        },
        { id: '3', name: 'C', level: 80, artifactScore: null },
      ],
    };
    expect(scoreSwitcherCharacters(mixed).map((entry) => entry.id)).toEqual(['1']);
  });

  it('renders the detail embed with build-score fields for every character', () => {
    const embed = buildScoreDetailEmbed(result, {
      ...SCORE_VIEW_DEFAULT_STATE,
      view: 'detail',
      headline: 'build',
    });
    expect(JSON.stringify(embed.fields)).toContain('ビルドスコア 47.6');
    expect(embed.footer?.text).toContain('表示：詳細');
  });

  it('extends the card request with the build-score keys whenever a state rides along (#3508)', () => {
    expect(scoreCardRequestInput('genshin', '10000098', 'cv')).toEqual({
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'cv',
    });
    expect(
      scoreCardRequestInput(
        'genshin',
        '10000098',
        'cv',
        { ...SCORE_VIEW_DEFAULT_STATE, headline: 'build' },
        'b1',
      ),
    ).toEqual({
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'cv',
      buildFormula: 'auto',
      buildScoreMode: 'normal',
      buildScoreBuild: 'b1',
    });
    // #3508: the mode rides along even without a build headline
    // state — the headline gate made the PNG draw CV while the
    // text named the build score.
    expect(
      scoreCardRequestInput('genshin', '10000098', 'cv', {
        ...SCORE_VIEW_DEFAULT_STATE,
        buildFormula: 'genshin_def_pct',
      }),
    ).toEqual({
      action: 'card',
      gameCode: 'genshin',
      characterId: '10000098',
      formula: 'cv',
      buildFormula: 'genshin_def_pct',
      buildScoreMode: 'normal',
    });
  });

  it('summarises the card view without per-piece detail (#1295 H-1)', () => {
    const summary = buildScoreCardSummaryEmbed(result, '10000098', 'cv', {
      ...SCORE_VIEW_DEFAULT_STATE,
      headline: 'build',
    });
    expect(summary?.fields).toHaveLength(1);
    expect(summary?.fields?.[0]?.name).toContain('クロリンデ');
    expect(summary?.fields?.[0]?.name).toContain('ビルドスコア 47.6');
    // The legacy score stays visible next to the build headline.
    expect(summary?.fields?.[0]?.value).toContain('従来スコア 160.8');
    expect(summary?.fields?.[0]?.value).toContain('計算基準：自動（防御%簡易）');
    expect(summary?.fields?.[0]?.value).toContain('決定理由：');
    expect(summary?.fields?.[0]?.value).toContain('設定版 2');
    // No per-piece detail in the summary; that lives in the detail view.
    expect(JSON.stringify(summary)).not.toContain('花 7.3');
    expect(JSON.stringify(summary)).not.toContain('CV 34.9');
  });

  it('names a manually selected build formula from the catalogue (#1295 H-1)', () => {
    // In the real flow a manual selection is re-read with that
    // formula, so the API block itself reports state 'manual' and
    // the manual formula (#1305: the label comes from the API
    // block, in the unified 手動（方式名） form).
    const manualResult = {
      ...result,
      characters: result.characters.map((entry) =>
        entry.id === '10000098'
          ? {
              ...entry,
              buildScore: {
                ...entry.buildScore!,
                selection: {
                  state: 'manual',
                  formulaId: 'genshin_atk_pct',
                  version: 1,
                  reason: 'manual',
                  provisional: false,
                },
                formula: {
                  id: 'genshin_atk_pct',
                  version: 1,
                  labelJa: '攻撃%簡易',
                  family: 'jabrek',
                  sourceUrl: 'https://example.com/guide',
                  descriptionJa: '攻撃%で評価する',
                },
              },
            }
          : entry,
      ),
    } as ScoreResult;
    const summary = buildScoreCardSummaryEmbed(manualResult, '10000098', 'cv', {
      ...SCORE_VIEW_DEFAULT_STATE,
      buildFormula: 'genshin_atk_pct',
      headline: 'build',
    });
    // #3508: the build score is always the headline (field
    // name); the legacy score stays as a line next to it.
    // #1305: the selection label is the unified 手動（方式名）
    // form built from the API block.
    expect(summary?.fields?.[0]?.name).toContain('ビルドスコア 47.6');
    expect(summary?.fields?.[0]?.value).toContain('従来スコア 160.8');
    expect(summary?.fields?.[0]?.value).toContain('計算基準：手動（攻撃%簡易）');
    expect(buildScoreCardSummaryEmbed(result, 'missing', 'cv')).toBeNull();
  });
});

describe('S8-HERTA: labels, axis options, autocomplete, source and paging (#1305)', () => {
  const baseScore = {
    kind: 'score',
    selection: {
      state: 'auto',
      formulaId: 'genshin.jabrek.def_pct',
      version: 1,
      reason: 'role_profile',
      provisional: false,
    },
    settingsVersion: 2,
    formula: {
      id: 'genshin.jabrek.def_pct',
      version: 1,
      labelJa: '防御力%（簡易）',
      family: 'jabrek-simple',
      sourceUrl: 'https://v2.jabrek.net/genshin/help',
      descriptionJa: 'サブステ評価・メイン補正なし。',
    },
    availableFormulaIds: [],
    total: 47.6,
    perPiece: [{ score: 47.6, contributions: [] }],
    scoredPieceCount: 1,
    historySupported: false,
  };

  it('unifies the selection label with the Member format', () => {
    expect(buildScoreSelectionLabel(baseScore)).toBe('自動（防御力%（簡易））');
    expect(
      buildScoreSelectionLabel({
        ...baseScore,
        selection: { ...baseScore.selection, state: 'manual', reason: 'manual' },
      }),
    ).toBe('手動（防御力%（簡易））');
    expect(
      buildScoreSelectionLabel({
        ...baseScore,
        selection: { ...baseScore.selection, provisional: true, reason: 'game_default' },
      }),
    ).toBe('自動（ゲーム既定・暫定）');
    expect(buildScoreSelectionLabel({ ...baseScore, kind: 'contribution_only' })).toBe(
      '装備寄与（スコア式なし）',
    );
  });

  it('keeps one option per axis in the card select, preferring the fixed-value family (D-11)', () => {
    const catalogue = [
      {
        id: 'genshin.jabrek.def_pct',
        labelJa: '防御力%（簡易）',
        version: 1,
        family: 'jabrek-simple',
      },
      { id: 'genshin.relicer.def', labelJa: '防御（固定値込み）', version: 1, family: 'relicer' },
      {
        id: 'genshin.relicer.def_er',
        labelJa: '防御チャージ（固定値込み）',
        version: 1,
        family: 'relicer',
      },
      {
        id: 'genshin.relicer.def_only',
        labelJa: '防御のみ（固定値込み）',
        version: 1,
        family: 'relicer',
      },
      {
        id: 'genshin.jabrek.crit_only',
        labelJa: '率ダメのみ（簡易）',
        version: 1,
        family: 'jabrek-simple',
      },
      { id: 'starrail.relicer.break', labelJa: '撃破特効', version: 1, family: 'relicer' },
    ];
    const result = { buildScoreFormulas: catalogue } as unknown as ScoreResult;
    const full = buildScoreFormulaOptions(result);
    expect(full.map((option) => option.value)).toEqual([
      'auto',
      'genshin.jabrek.def_pct',
      'genshin.relicer.def',
      'genshin.relicer.def_er',
      'genshin.relicer.def_only',
      'genshin.jabrek.crit_only',
      'starrail.relicer.break',
    ]);
    const axisOnly = buildScoreFormulaOptions(result, { axisOnly: true });
    expect(axisOnly.map((option) => option.value)).toEqual([
      'auto',
      'genshin.relicer.def',
      'genshin.relicer.def_only',
      'genshin.jabrek.crit_only',
      'starrail.relicer.break',
    ]);
  });

  it('builds autocomplete choices by Japanese name and formula id, capped at 25', () => {
    const catalogue = [
      { id: 'genshin.relicer.def', labelJa: '防御（固定値込み）', version: 1, family: 'relicer' },
      { id: 'genshin.relicer.atk', labelJa: '攻撃（固定値込み）', version: 1, family: 'relicer' },
      { id: 'starrail.relicer.break', labelJa: '撃破特効', version: 1, family: 'relicer' },
    ];
    expect(buildScoreFormulaAutocompleteChoices(catalogue, '')).toEqual([
      { name: '自動選択', value: 'auto' },
      { name: '防御（固定値込み）', value: 'genshin.relicer.def' },
      { name: '攻撃（固定値込み）', value: 'genshin.relicer.atk' },
      { name: '撃破特効', value: 'starrail.relicer.break' },
    ]);
    expect(buildScoreFormulaAutocompleteChoices(catalogue, '撃破')).toEqual([
      { name: '自動選択', value: 'auto' },
      { name: '撃破特効', value: 'starrail.relicer.break' },
    ]);
    expect(buildScoreFormulaAutocompleteChoices(catalogue, 'RELICER.ATK')).toEqual([
      { name: '自動選択', value: 'auto' },
      { name: '攻撃（固定値込み）', value: 'genshin.relicer.atk' },
    ]);
    // No game / no catalogue yet: guidance only, never invented formulas.
    expect(buildScoreFormulaAutocompleteChoices(null, 'def')).toEqual([
      { name: 'ゲームを選ぶと計算基準の候補が表示されます', value: 'auto' },
    ]);
    expect(buildScoreFormulaAutocompleteChoices([], '')).toHaveLength(1);
    const many = Array.from({ length: 40 }, (_, index) => ({
      id: `genshin.relicer.f${index}`,
      labelJa: `方式${index}`,
      version: 1,
      family: 'relicer',
    }));
    expect(buildScoreFormulaAutocompleteChoices(many, '')).toHaveLength(25);
  });

  const sourceRow = {
    statId: 'critRate',
    targetBasis: 'final',
    unit: 'percent',
    comparator: 'gte',
    value: 60,
    valueHigh: null,
    sortOrder: 0,
    currentValue: 58.2,
    comparison: { status: 'short', diff: 1.8, diffUnit: 'pt' },
    source: { kind: 'external', name: null, url: null, timestamp: null, checkedOn: null },
  };
  const estimateProfile = {
    buildId: 'b1',
    buildName: '標準ビルド',
    isDefaultBuild: true,
    mode: 'normal',
    weaponConditionKind: 'weapon',
    weaponId: 'w1',
    weaponMatch: 'unmatched',
    levelRequirement: null,
    conditionNote: null,
    gameVersion: null,
    weaponNotice: '比較用：現在の装備武器とは異なる条件です',
    source: {
      kind: 'ivrm_estimate',
      name: null,
      url: null,
      timestamp: null,
      checkedOn: '2026-12-27',
    },
    targets: [sourceRow],
  };

  it('shows the API weaponNotice and the ivRooom 運営目安 source label', () => {
    const groups = targetProfileLineGroups(estimateProfile);
    expect(groups.conditions).toEqual(['比較用：現在の装備武器とは異なる条件です']);
    expect(groups.source).toEqual(['出典：ivRooom 運営目安（2026-12-27確認）']);
    // Without a weaponNotice the legacy weaponMatch wording returns.
    const fallback = targetProfileLineGroups({ ...estimateProfile, weaponNotice: null });
    expect(fallback.conditions).toEqual(['武器条件に一致していません']);
  });

  it('pages the detail by character and section instead of truncating', () => {
    const longTargets = Array.from({ length: 30 }, (_, index) => ({
      ...sourceRow,
      statId: `stat${index}`,
      sortOrder: index,
    }));
    const character = {
      id: '10000098',
      name: 'クロリンデ',
      level: 80,
      artifactScore: { total: 160.8, perPiece: [] },
      buildScore: baseScore,
      targetProfiles: [{ ...estimateProfile, targets: longTargets }],
    };
    const result = {
      status: 'ok',
      action: 'score',
      gameCode: 'genshin',
      uid: '812468719',
      fetchedAt,
      hasSnapshot: true,
      characters: [character],
      buildScoreFormulas: [],
    } as unknown as ScoreResult;
    expect(scoreDetailNeedsPaging(result, SCORE_VIEW_DEFAULT_STATE)).toBe(true);
    const pages = buildScoreDetailPages(result, SCORE_VIEW_DEFAULT_STATE);
    const keys = pages.map((page) => page.sectionKey);
    expect(keys).toContain('contributions');
    expect(keys).toContain('formula');
    expect(keys).toContain('targets');
    expect(keys).toContain('conditions');
    expect(keys).toContain('source');
    // Every target row survives on some page (no silent truncation).
    const allText = pages.map((page) => page.lines.join('\n')).join('\n');
    expect(allText).toContain('比較用：現在の装備武器とは異なる条件です');
    expect(allText).toContain('ivRooom 運営目安');
    const first = buildScoreDetailPageEmbed(result, SCORE_VIEW_DEFAULT_STATE, 0);
    expect(first?.pageCount).toBe(pages.length);
    expect(first?.embed.footer?.text).toContain(`ページ 1 / ${pages.length}`);
    // Out-of-range pages clamp instead of failing.
    const clamped = buildScoreDetailPageEmbed(result, SCORE_VIEW_DEFAULT_STATE, 999);
    expect(clamped?.pageIndex).toBe(pages.length - 1);
  });
});
