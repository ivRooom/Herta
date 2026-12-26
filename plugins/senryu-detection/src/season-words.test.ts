import { describe, expect, it } from 'vitest';
import { detectVerse, type MorphemeInfo } from './detect.js';
import { ListSeasonWordDetector, SEASON_WORDS } from './season-words.js';
import { getDefaultAnalyzer } from './tokenizer.js';

const info = (basicForm: string, surface = basicForm): MorphemeInfo => ({
  surface,
  reading: '',
  basicForm,
  moraCount: 0,
});

describe('SEASON_WORDS リスト自体の健全性', () => {
  it('重複が無く、数十語規模 (50〜100 語) で全季節をカバーする', () => {
    const words = SEASON_WORDS.map((entry) => entry.word);
    expect(new Set(words).size).toBe(words.length);
    expect(words.length).toBeGreaterThanOrEqual(50);
    expect(words.length).toBeLessThanOrEqual(100);
    for (const season of ['spring', 'summer', 'autumn', 'winter', 'new-year'] as const) {
      expect(SEASON_WORDS.filter((entry) => entry.season === season).length).toBeGreaterThanOrEqual(
        10,
      );
    }
  });

  it('全エントリが kuromoji で 1 形態素として取れ、基本形がそのまま一致する', async () => {
    const analyzer = getDefaultAnalyzer();
    for (const entry of SEASON_WORDS) {
      const morphemes = await analyzer.tokenize(entry.word);
      expect(
        morphemes.some((morpheme) => morpheme.basicForm === entry.word),
        `季語「${entry.word}」の基本形が kuromoji の解析で一致しない`,
      ).toBe(true);
    }
  }, 30_000);
});

describe('ListSeasonWordDetector', () => {
  const detector = new ListSeasonWordDetector();

  it('基本形が季語に一致すれば検出する (蛙 = 春の季語)', () => {
    expect(detector.detectSeasonWords([info('古池'), info('蛙'), info('飛び込む')])).toEqual([
      '蛙',
    ]);
  });

  it('表層がカナ表記でも基本形で正規化されて一致する (さくら → 桜)', () => {
    expect(detector.detectSeasonWords([info('桜', 'さくら')])).toEqual(['桜']);
  });

  it('出現順に重複なく返す', () => {
    expect(detector.detectSeasonWords([info('雪'), info('蛙'), info('雪'), info('桜')])).toEqual([
      '雪',
      '蛙',
      '桜',
    ]);
  });

  it('季語でない一般語は誤認しない (Issue #1217 の衝突チェック)', () => {
    // 月・星・風・雨・夢・空 は単独では一般語として頻出するため、
    // 誤認防止にあえてリストへ入れていない。推し の基本形は動詞の 推す。
    const nonSeasonWords = [
      '猫',
      '犬',
      '車',
      '月',
      '星',
      '風',
      '雨',
      '夢',
      '空',
      '海',
      '幸せ',
      '推す',
      '寝不足',
      '結果',
      '確認',
    ];
    for (const word of nonSeasonWords) {
      expect(detector.detectSeasonWords([info(word)]), `「${word}」を季語と誤認した`).toEqual([]);
    }
  });

  it('形態素が無ければ空配列を返す', () => {
    expect(detector.detectSeasonWords([])).toEqual([]);
  });
});

describe('検出コアとの統合 (実 kuromoji)', () => {
  const detector = new ListSeasonWordDetector();

  it('季語あり俳句: 古池や蛙飛び込む水の音 → 季語「蛙」を検出する', async () => {
    const result = await detectVerse('古池や蛙飛び込む水の音', { seasonWordDetector: detector });
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.seasonWords).toEqual(['蛙']);
  }, 30_000);

  it('季語なし川柳: ガチャ回し推しが出るまで寝不足だ → 季語なし', async () => {
    const result = await detectVerse('ガチャ回し推しが出るまで寝不足だ', {
      seasonWordDetector: detector,
    });
    expect(result.matched).toBe(true);
    if (!result.matched) return;
    expect(result.detection.seasonWords).toEqual([]);
  }, 30_000);
});
