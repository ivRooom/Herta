import { createRequire } from 'node:module';
import path from 'node:path';
import { wordValidationUnavailableError } from './senryu-admin.errors';

/**
 * 季語・除外語の保存時検証 (S7b #1285、設計 #1283 §6)。
 *
 * 検証規則の正本はプラグイン側 `plugins/senryu-detection/src/
 * word-validation.ts` の `validateSenryuWord`。ただしプラグインは
 * ESM 専用パッケージで apps/api (NestJS / CommonJS) から実行時に
 * import できないため (moderation の config 複製と同じ事情)、
 * 本ファイルに同等実装を持つ。規則を変える場合はプラグイン側と
 * 両方を追随させること。
 *
 * kuromoji 本体の使い方 (IPADIC 辞書の遅延ロード・シングルトン・
 * basic_form の '*' は未取得として扱う) はプラグインの tokenizer と
 * 同一セマンティクス。辞書ロードは API プロセス内でも遅延初期化し、
 * 初期化失敗時は次回呼び出しで再試行する。検証できない状態では
 * 保存させない (fail-closed: 503)。
 */
export const MAX_SENRYU_WORD_LENGTH = 20;

export interface SenryuMorpheme {
  surface: string;
  basicForm?: string;
}

export interface SenryuMorphologicalAnalyzer {
  tokenize(text: string): Promise<SenryuMorpheme[]>;
}

export type SenryuWordValidationResult = { ok: true; word: string } | { ok: false; reason: string };

/** 語の形式検証 + 基本形一致検証 (プラグイン側 validateSenryuWord と同一規則) */
export async function validateSenryuWord(
  analyzer: SenryuMorphologicalAnalyzer,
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

/** 季語・除外語の保存時検証器。サービスへはこの形で注入する */
export interface SenryuWordValidator {
  validate(rawWord: unknown): Promise<SenryuWordValidationResult>;
}

interface KuromojiToken {
  surface_form: string;
  basic_form?: string;
}

interface KuromojiTokenizer {
  tokenize(text: string): KuromojiToken[];
}

interface KuromojiBuilder {
  build(callback: (err: Error | null, tokenizer: KuromojiTokenizer) => void): void;
}

interface KuromojiModule {
  builder(options: { dicPath: string }): KuromojiBuilder;
}

function defaultDicPath(): string {
  // apps/api は CommonJS のため import.meta は使えない。__filename
  // 起点の require で kuromoji のインストール先から辞書を解決する
  // (プラグイン側 tokenizer の import.meta.url 起点と同じ解決)。
  const require = createRequire(__filename);
  const packageJsonPath = require.resolve('kuromoji/package.json');
  return path.join(path.dirname(packageJsonPath), 'dict');
}

/** kuromoji (IPADIC) を使う解析器。プラグインの tokenizer と同じ遅延初期化シングルトン方式 */
export class KuromojiSenryuAnalyzer implements SenryuMorphologicalAnalyzer {
  private tokenizerPromise: Promise<KuromojiTokenizer> | null = null;
  private readonly dicPath: string;

  constructor(dicPath?: string) {
    this.dicPath = dicPath ?? defaultDicPath();
  }

  private load(): Promise<KuromojiTokenizer> {
    if (this.tokenizerPromise === null) {
      const require = createRequire(__filename);
      const kuromoji = require('kuromoji') as KuromojiModule;
      this.tokenizerPromise = new Promise<KuromojiTokenizer>((resolve, reject) => {
        kuromoji.builder({ dicPath: this.dicPath }).build((err, tokenizer) => {
          if (err !== null || tokenizer === undefined) {
            reject(err ?? new Error('kuromoji tokenizer build failed'));
            return;
          }
          resolve(tokenizer);
        });
      }).catch((error: unknown) => {
        this.tokenizerPromise = null;
        throw error;
      });
    }
    return this.tokenizerPromise;
  }

  async tokenize(text: string): Promise<SenryuMorpheme[]> {
    const tokenizer = await this.load();
    return tokenizer.tokenize(text).map((token) => {
      const morpheme: SenryuMorpheme = { surface: token.surface_form };
      if (token.basic_form !== undefined && token.basic_form !== '*') {
        morpheme.basicForm = token.basic_form;
      }
      return morpheme;
    });
  }
}

let defaultAnalyzer: KuromojiSenryuAnalyzer | null = null;

/** プロセス内で共有する既定の解析器 (シングルトン) */
export function getDefaultSenryuAnalyzer(): KuromojiSenryuAnalyzer {
  if (defaultAnalyzer === null) {
    defaultAnalyzer = new KuromojiSenryuAnalyzer();
  }
  return defaultAnalyzer;
}

/** 既定の検証器。解析器の例外は 503 (fail-closed) に変換する */
export class DefaultSenryuWordValidator implements SenryuWordValidator {
  constructor(
    private readonly analyzer: SenryuMorphologicalAnalyzer = getDefaultSenryuAnalyzer(),
  ) {}

  async validate(rawWord: unknown): Promise<SenryuWordValidationResult> {
    try {
      return await validateSenryuWord(this.analyzer, rawWord);
    } catch {
      throw wordValidationUnavailableError();
    }
  }
}
