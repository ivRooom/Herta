import { describe, expect, it } from 'vitest';
import {
  buildBuildScoreField,
  buildScoreCharacterFields,
  buildScoreSelectionLabel,
  buildTargetProfileField,
  scoreProfileOptions,
  selectedTargetProfile,
  SCORE_VIEW_DEFAULT_STATE,
} from './game-accounts-core.js';
import type {
  BuildScore,
  BuildScoreTargetProfile,
  ShowcaseCharacterScore,
} from './game-accounts-ivrm.js';

// Five-surface consistency test (#3385 S9-QA, REQUIREMENTS R-20),
// Discord surface. The fixture below is the parsed form of the
// exact API DTO that the ivrm-web consistency test
// (apps/api/test/build-score-consistency.test.ts) produces from
// the fixed §9 snapshot + settings version 2: character 10000034,
// Jabrek simple DEF% total 47.6 with per-piece
// [7.3, 6.2, 28.7, 5.4, 0.0], and target shortfalls
// 941 (HP) / 58.2pt (crit rate) / 154.5pt (crit damage).
// This test pins that the Discord embed model renders those same
// values — formula, breakdown, total, targets, weapon condition,
// source and conditionNote — without recomputing anything.

const buildScore: BuildScore = {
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
    sourceUrl: 'https://example.com/fixture',
    descriptionJa: 'サブステ評価・メイン補正なし。',
  },
  availableFormulaIds: ['genshin.jabrek.def_pct'],
  total: 47.6,
  perPiece: [
    { score: 7.3, contributions: [] },
    { score: 6.2, contributions: [] },
    { score: 28.7, contributions: [] },
    { score: 5.4, contributions: [] },
    { score: 0.0, contributions: [] },
  ],
  scoredPieceCount: 5,
  historySupported: false,
};

const source = {
  kind: 'external',
  name: 'フィクスチャ出典',
  url: 'https://example.com/fixture',
  timestamp: null,
  checkedOn: '2026-12-20',
} as const;

const normalProfile: BuildScoreTargetProfile = {
  buildId: 'default',
  buildName: '標準ビルド',
  isDefaultBuild: true,
  mode: 'normal',
  weaponConditionKind: 'any',
  weaponId: '',
  weaponMatch: 'matched',
  weaponNotice: null,
  levelRequirement: 'Lv.90以上を推奨',
  conditionNote: '戦闘中バフ込みの数値です（出典明記）',
  gameVersion: null,
  source: { ...source },
  targets: [
    {
      statId: 'maxHp',
      targetBasis: 'final',
      unit: 'flat',
      comparator: 'gte',
      value: 2400,
      valueHigh: null,
      sortOrder: 0,
      currentValue: 1459,
      comparison: { status: 'short', diff: 941, diffUnit: 'flat' },
      source: { ...source },
    },
    {
      statId: 'critRate',
      targetBasis: 'final',
      unit: 'percent',
      comparator: 'gte',
      value: 90,
      valueHigh: null,
      sortOrder: 1,
      currentValue: 31.8,
      comparison: { status: 'short', diff: 58.2, diffUnit: 'pt' },
      source: { ...source },
    },
    {
      statId: 'critDmg',
      targetBasis: 'final',
      unit: 'percent',
      comparator: 'gte',
      value: 220,
      valueHigh: null,
      sortOrder: 2,
      currentValue: 65.5,
      comparison: { status: 'short', diff: 154.5, diffUnit: 'pt' },
      source: { ...source },
    },
    {
      statId: 'defPercent',
      targetBasis: 'equipment',
      unit: 'percent',
      comparator: 'gte',
      value: 20,
      valueHigh: null,
      sortOrder: 3,
      currentValue: 30.8,
      comparison: { status: 'achieved', diff: 0, diffUnit: 'pt' },
      source: {
        kind: null,
        name: '行単位の出典',
        url: null,
        timestamp: '12:34',
        checkedOn: null,
      },
    },
  ],
};

const signatureProfile: BuildScoreTargetProfile = {
  buildId: 'default',
  buildName: '標準ビルド',
  isDefaultBuild: true,
  mode: 'normal',
  weaponConditionKind: 'signature',
  weaponId: '',
  weaponMatch: 'unknown',
  weaponNotice: 'モチーフ武器装備時の目標です',
  levelRequirement: null,
  conditionNote: 'モチーフ武器前提の注記',
  gameVersion: null,
  source: { ...source },
  targets: [
    {
      statId: 'critRate',
      targetBasis: 'final',
      unit: 'percent',
      comparator: 'gte',
      value: 95,
      valueHigh: null,
      sortOrder: 0,
      currentValue: 31.8,
      comparison: { status: 'short', diff: 63.2, diffUnit: 'pt' },
      source: { ...source },
    },
  ],
};

const character: ShowcaseCharacterScore = {
  id: '10000034',
  name: 'フィクスチャ',
  level: 80,
  artifactScore: { total: 40.3, version: 1, perPiece: [] },
  buildScore,
  targetProfiles: [normalProfile, signatureProfile],
};

describe('five-surface consistency: Discord embed model (#3385 S9-QA, R-20)', () => {
  it('renders the same formula, total and per-piece breakdown as the API DTO', () => {
    const field = buildBuildScoreField('genshin', character);
    expect(field?.name).toContain('ビルドスコア 47.6');
    expect(field?.name).toContain('防御力%（簡易）');
    expect(field?.value).toContain('設定版 2');
    // Per-piece values in display order (花・羽・砂・杯・冠).
    expect(field?.value).toContain('7.3');
    expect(field?.value).toContain('6.2');
    expect(field?.value).toContain('28.7');
    expect(field?.value).toContain('5.4');
    expect(field?.value).toContain('0.0');
    // The unified selection label agrees with the Member format
    // family: state + formula name in one string (#1305).
    expect(buildScoreSelectionLabel(buildScore)).toBe('自動（防御力%（簡易））');
  });

  it('renders the same target shortfalls, source and notes as the API DTO', () => {
    const field = buildTargetProfileField(character, SCORE_VIEW_DEFAULT_STATE);
    expect(field?.name).toContain('目標（通常・標準ビルド）');
    expect(field?.name).toContain('達成 1/4');
    expect(field?.value).toContain('941');
    expect(field?.value).toContain('58.2pt');
    expect(field?.value).toContain('154.5pt');
    expect(field?.value).toContain('出典：フィクスチャ出典（2026-12-20確認）');
    expect(field?.value).toContain('Lv.90以上を推奨');
    expect(field?.value).toContain('戦闘中バフ込みの数値です（出典明記）');
  });

  it('auto-selects the matched any-weapon profile and keeps the signature variant separate', () => {
    const selected = selectedTargetProfile(character, SCORE_VIEW_DEFAULT_STATE);
    expect(selected?.weaponConditionKind).toBe('any');
    const options = scoreProfileOptions(character);
    expect(options).toHaveLength(2);
    expect(options.map((option) => option.description)).toContain('武器条件なし');
    expect(options.map((option) => option.description)).toContain('モチーフ武器条件');
    // Selecting the signature variant (second profile) renders its
    // own notice and conditionNote, not the any profile's.
    const fields = buildScoreCharacterFields('genshin', character, {
      ...SCORE_VIEW_DEFAULT_STATE,
      buildIndex: 2,
    });
    const target = fields.find((entry) => entry.name.startsWith('目標'));
    expect(target?.value).toContain('モチーフ武器装備時の目標です');
    expect(target?.value).toContain('モチーフ武器前提の注記');
    expect(target?.value).not.toContain('戦闘中バフ込みの数値です（出典明記）');
  });

  it('renders no target field at all when no profile is published (fail-closed)', () => {
    const fields = buildScoreCharacterFields(
      'genshin',
      { ...character, targetProfiles: [] },
      SCORE_VIEW_DEFAULT_STATE,
    );
    expect(fields.some((entry) => entry.name.startsWith('目標'))).toBe(false);
  });
});
