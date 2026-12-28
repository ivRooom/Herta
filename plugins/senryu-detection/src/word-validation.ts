import type { MorphologicalAnalyzer } from './tokenizer.js';

/**
 * 季語・除外語の保存時検証 (S7b #1285、設計 #1283 §6 の機械検証)。
 *
 * Admin から季語・除外語を保存するときに、内蔵リストの健全性テスト
 * (season-words.test.ts) と同じ規則を保存時点で同期的に課すための
 * 純粋関数。検出時の照合は形態素の基本形で行うため、基本形が入力語と
 * 一致する形態素として取れない語は、登録しても絶対に効かない
 * (表層の揺れで効かない語を登録させない)。
 *
 * この関数はプラグイン側が正本。apps/api (CommonJS) は ESM 専用の
 * 本パッケージを実行時に import できないため、admin-senryu 側に
 * 同等実装 (senryu-word-validation.ts) を持ち、規則は本ファイルに
 * 合わせる (moderation の config 複製と同じ扱い)。
 */
export const MAX_SENRYU_WORD_LENGTH = 20;

export type SenryuWordValidationResult = { ok: true; word: string } | { ok: false; reason: string };

/**
 * 語の形式検証 + kuromoji による基本形一致検証。
 * 重複チェックは保存先 (DB) の状態に依存するため、ここでは行わない
 * (呼び出し側で既存リストと突き合わせる)。
 */
export async function validateSenryuWord(
  analyzer: MorphologicalAnalyzer,
  rawWord: unknown,
): Promise<SenryuWordValidationResult> {
  if (typeof rawWord !== 'string') {
    return { ok: false, reason: '語は文字列で指定してください' };
  }
  const word = rawWord.trim();
  if (word.length === 0) {
    return { ok: false, reason: '語が空です' };
  }
  if (word.length > MAX_SENRYU_WORD_LENGTH) {
    return { ok: false, reason: `語は ${MAX_SENRYU_WORD_LENGTH} 文字以内で指定してください` };
  }
  if (/\s/u.test(word)) {
    return { ok: false, reason: '語に空白は含められません' };
  }
  const morphemes = await analyzer.tokenize(word);
  if (!morphemes.some((morpheme) => morpheme.basicForm === word)) {
    return {
      ok: false,
      reason: '基本形が入力語と一致する形態素として解析できない語は登録できません',
    };
  }
  return { ok: true, word };
}
