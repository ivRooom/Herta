import { describe, expect, it } from 'vitest';
import type { Morpheme, MorphologicalAnalyzer } from './tokenizer.js';
import { getDefaultAnalyzer } from './tokenizer.js';
import { MAX_SENRYU_WORD_LENGTH, validateSenryuWord } from './word-validation.js';

/** 基本形マップで応答する偽の解析器 (キーに無い語は基本形なしとして返す) */
function fakeAnalyzer(basicForms: Record<string, string[]>): MorphologicalAnalyzer {
  return {
    async tokenize(text: string): Promise<Morpheme[]> {
      return (basicForms[text] ?? []).map((basicForm) => ({ surface: text, basicForm }));
    },
  };
}

describe('validateSenryuWord (形式検証)', () => {
  const analyzer = fakeAnalyzer({ 蛙: ['蛙'] });

  it('基本形が一致する語を受け付ける', async () => {
    await expect(validateSenryuWord(analyzer, '蛙')).resolves.toEqual({ ok: true, word: '蛙' });
  });

  it('前後の空白は除去して判定する', async () => {
    await expect(validateSenryuWord(analyzer, '  蛙 ')).resolves.toEqual({ ok: true, word: '蛙' });
  });

  it('文字列でない入力・空文字を拒否する', async () => {
    await expect(validateSenryuWord(analyzer, undefined)).resolves.toMatchObject({ ok: false });
    await expect(validateSenryuWord(analyzer, '')).resolves.toMatchObject({ ok: false });
    await expect(validateSenryuWord(analyzer, '   ')).resolves.toMatchObject({ ok: false });
  });

  it('長すぎる語・空白を含む語を拒否する', async () => {
    await expect(
      validateSenryuWord(analyzer, 'あ'.repeat(MAX_SENRYU_WORD_LENGTH + 1)),
    ).resolves.toMatchObject({
      ok: false,
    });
    await expect(validateSenryuWord(analyzer, '古池 や')).resolves.toMatchObject({ ok: false });
  });

  it('基本形が一致する形態素が無い語を拒否する', async () => {
    await expect(validateSenryuWord(analyzer, '存在しない語')).resolves.toMatchObject({
      ok: false,
    });
    // 基本形が別語になる (表層の揺れ) ケースも拒否する
    const inflected = fakeAnalyzer({ 推し: ['推す'] });
    await expect(validateSenryuWord(inflected, '推し')).resolves.toMatchObject({ ok: false });
  });
});

describe('validateSenryuWord (実 kuromoji)', () => {
  it('内蔵季語は基本形が一致して通る (蛙・桜・雪だるま)', async () => {
    const analyzer = getDefaultAnalyzer();
    for (const word of ['蛙', '桜', '雪だるま']) {
      await expect(validateSenryuWord(analyzer, word)).resolves.toEqual({ ok: true, word });
    }
  }, 30_000);

  it('複数形態素に分かれる語 (雛祭り) は基本形一致が無いため拒否する', async () => {
    const analyzer = getDefaultAnalyzer();
    await expect(validateSenryuWord(analyzer, '雛祭り')).resolves.toMatchObject({ ok: false });
  }, 30_000);
});
