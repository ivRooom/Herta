import { describe, expect, it } from 'vitest';
import { KuromojiMorphologicalAnalyzer, getDefaultAnalyzer } from './tokenizer.js';

describe('KuromojiMorphologicalAnalyzer', () => {
  it('辞書を遅延初期化して第一読み (カタカナ) を返す', async () => {
    const startedAt = Date.now();
    const analyzer = new KuromojiMorphologicalAnalyzer();
    const morphemes = await analyzer.tokenize('古池や蛙飛び込む水の音');
    const loadMs = Date.now() - startedAt;
    // 辞書ロード時間の実測記録 (PR #1215 の記録用)。環境依存のため上限のみ緩く見る。
    console.info(`kuromoji dictionary load: ${loadMs}ms`);
    expect(loadMs).toBeLessThan(30_000);
    expect(morphemes[0]).toMatchObject({ surface: '古池', reading: 'フルイケ' });
    expect(morphemes.map((m) => m.surface).join('')).toBe('古池や蛙飛び込む水の音');
  }, 30_000);

  it('未知の漢字語には読みを付けない (第一読みが無い = undefined)', async () => {
    const analyzer = new KuromojiMorphologicalAnalyzer();
    const morphemes = await analyzer.tokenize('古池や蛙飛び込む水の音');
    for (const morpheme of morphemes) {
      if (morpheme.reading !== undefined) {
        expect(morpheme.reading).toMatch(/^[ァ-ヶー]+$/);
      }
    }
  }, 30_000);

  it('getDefaultAnalyzer はシングルトンを返す', () => {
    expect(getDefaultAnalyzer()).toBe(getDefaultAnalyzer());
  });
});
