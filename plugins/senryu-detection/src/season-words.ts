import type { MorphemeInfo, SeasonWordDetector } from './detect.js';

/**
 * 内蔵季語リストと季語判定器 (設計書 §4、Issue #1217)。
 *
 * 方針:
 * - 俳句/川柳の厳密な区別はせず、代表的な季語に形態素の基本形が一致するか
 *   だけを見る。一致すれば「俳句っぽい」、しなければ「川柳っぽい」の推定表示。
 * - リストは一般的な歳時記で代表的とされる季語から、kuromoji (IPADIC) で
 *   1 形態素として取れ、基本形がそのまま一致する語だけを選んだ (75 語)。
 *   複数形態素に分かれる語 (例: 雛祭り) や、単独では一般語として頻出し
 *   誤認しやすい語 (月・星・風・雨・夢・空 など) はあえて入れない。
 * - 網羅的な歳時記データの導入は本スコープ外 (設計書 §9 未決4)。
 */
export type Season = 'spring' | 'summer' | 'autumn' | 'winter' | 'new-year';

export interface SeasonWordEntry {
  /** 季語 (辞書の基本形と一致する表記) */
  word: string;
  season: Season;
}

export const SEASON_WORDS: readonly SeasonWordEntry[] = [
  // 春
  { word: '桜', season: 'spring' },
  { word: '梅', season: 'spring' },
  { word: '蛙', season: 'spring' },
  { word: '鶯', season: 'spring' },
  { word: '燕', season: 'spring' },
  { word: '蝶', season: 'spring' },
  { word: '霞', season: 'spring' },
  { word: '春風', season: 'spring' },
  { word: '花見', season: 'spring' },
  { word: '桃', season: 'spring' },
  { word: '山桜', season: 'spring' },
  { word: '春雨', season: 'spring' },
  { word: '花吹雪', season: 'spring' },
  { word: '菜種', season: 'spring' },
  { word: '土筆', season: 'spring' },
  { word: '蒲公英', season: 'spring' },
  { word: '蓬', season: 'spring' },
  // 夏
  { word: '蝉', season: 'summer' },
  { word: '蛍', season: 'summer' },
  { word: '向日葵', season: 'summer' },
  { word: '紫陽花', season: 'summer' },
  { word: '梅雨', season: 'summer' },
  { word: '夕立', season: 'summer' },
  { word: '風鈴', season: 'summer' },
  { word: '朝顔', season: 'summer' },
  { word: '入道雲', season: 'summer' },
  { word: '南風', season: 'summer' },
  { word: '雷', season: 'summer' },
  { word: '蓮', season: 'summer' },
  { word: '蝉時雨', season: 'summer' },
  { word: '夕涼み', season: 'summer' },
  { word: '金魚', season: 'summer' },
  // 秋
  { word: '紅葉', season: 'autumn' },
  { word: '銀杏', season: 'autumn' },
  { word: '柿', season: 'autumn' },
  { word: '栗', season: 'autumn' },
  { word: '稲', season: 'autumn' },
  { word: '秋風', season: 'autumn' },
  { word: '彼岸花', season: 'autumn' },
  { word: '菊', season: 'autumn' },
  { word: '名月', season: 'autumn' },
  { word: '十五夜', season: 'autumn' },
  { word: '月見', season: 'autumn' },
  { word: '秋雨', season: 'autumn' },
  { word: '霧', season: 'autumn' },
  { word: '鹿', season: 'autumn' },
  { word: '芋', season: 'autumn' },
  { word: '案山子', season: 'autumn' },
  { word: '台風', season: 'autumn' },
  // 冬
  { word: '雪', season: 'winter' },
  { word: '氷', season: 'winter' },
  { word: '霜', season: 'winter' },
  { word: '北風', season: 'winter' },
  { word: '木枯らし', season: 'winter' },
  { word: '炬燵', season: 'winter' },
  { word: '初雪', season: 'winter' },
  { word: '寒月', season: 'winter' },
  { word: '冬空', season: 'winter' },
  { word: '枯れ木', season: 'winter' },
  { word: '雪だるま', season: 'winter' },
  { word: 'クリスマス', season: 'winter' },
  { word: '除夜', season: 'winter' },
  { word: '冬眠', season: 'winter' },
  { word: '焚き火', season: 'winter' },
  // 新年
  { word: '初夢', season: 'new-year' },
  { word: '初詣', season: 'new-year' },
  { word: '羽子板', season: 'new-year' },
  { word: '凧', season: 'new-year' },
  { word: '門松', season: 'new-year' },
  { word: 'お年玉', season: 'new-year' },
  { word: '鏡餅', season: 'new-year' },
  { word: '七草', season: 'new-year' },
  { word: '年賀状', season: 'new-year' },
  { word: '福袋', season: 'new-year' },
  { word: '書き初め', season: 'new-year' },
];

/**
 * 形態素の基本形を季語リストと照合する判定器。
 * 一致した季語を出現順 (重複なし) で返す。基本形が取れない形態素は
 * MorphemeInfo 側で表層形が基本形に代入されるため、表層一致も拾う。
 *
 * 既定は内蔵季語リスト (SEASON_WORDS)。S7a2 では DB から読み込んだ
 * 季語リストで構築した判定器をプラグインが差し替える
 * (src/rules.ts の SenryuRuleStore)。内蔵リストは DB 未読込時の
 * フォールバック兼、初期データの出所として残す。
 */
export class ListSeasonWordDetector implements SeasonWordDetector {
  private readonly wordSet: ReadonlySet<string>;

  constructor(words: readonly SeasonWordEntry[] = SEASON_WORDS) {
    this.wordSet = new Set(words.map((entry) => entry.word));
  }

  detectSeasonWords(morphemes: readonly MorphemeInfo[]): string[] {
    const found: string[] = [];
    for (const morpheme of morphemes) {
      const key = morpheme.basicForm;
      if (this.wordSet.has(key) && !found.includes(key)) {
        found.push(key);
      }
    }
    return found;
  }
}

/** プラグインが使う既定の季語判定器。 */
export const defaultSeasonWordDetector: SeasonWordDetector = new ListSeasonWordDetector();
