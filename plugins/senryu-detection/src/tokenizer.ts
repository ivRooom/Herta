import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * 形態素解析の読み取得層 (設計書 §3.3)。
 * 検出コアはこのインターフェースだけに依存し、解析器の差し替え
 * (Sudachi WASM 等) がコアへ影響しないようにする。
 */
export interface Morpheme {
  /** 原文の表層形。 */
  surface: string;
  /**
   * 辞書の第一読み (カタカナ)。読みが無い形態素は undefined。
   * 別読みは返さない (第一読み方針、設計書 §3.3)。
   */
  reading?: string;
  /**
   * 辞書の基本形 (kuromoji の basic_form)。季語リストとの突き合わせに使う
   * (Issue #1217)。未知語 ('*') や取得できない場合は undefined。
   */
  basicForm?: string;
  /** 品詞 (kuromoji の pos)。記号判定などに使う。 */
  partOfSpeech?: string;
}

export interface MorphologicalAnalyzer {
  tokenize(text: string): Promise<Morpheme[]>;
}

interface KuromojiToken {
  surface_form: string;
  reading?: string;
  basic_form?: string;
  pos?: string;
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

export interface KuromojiAnalyzerOptions {
  /** 辞書ディレクトリ。未指定時は kuromoji パッケージ同梱の dict を使う。 */
  dicPath?: string;
}

function defaultDicPath(): string {
  const require = createRequire(import.meta.url);
  const packageJsonPath = require.resolve('kuromoji/package.json');
  return path.join(path.dirname(packageJsonPath), 'dict');
}

/**
 * kuromoji (IPADIC) を使う読み取得層。
 * 辞書ロードは重いため、初回 tokenize 時に遅延初期化するシングルトンとして使う。
 * 初期化に失敗した場合、その Promise は保持し続けず次回呼び出しで再試行する。
 * 例外の握り潰し (fail-soft) は検出コア側の責務とする。
 */
export class KuromojiMorphologicalAnalyzer implements MorphologicalAnalyzer {
  private tokenizerPromise: Promise<KuromojiTokenizer> | null = null;
  private readonly dicPath: string;

  constructor(options: KuromojiAnalyzerOptions = {}) {
    this.dicPath = options.dicPath ?? defaultDicPath();
  }

  private load(): Promise<KuromojiTokenizer> {
    if (this.tokenizerPromise === null) {
      const require = createRequire(import.meta.url);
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

  async tokenize(text: string): Promise<Morpheme[]> {
    const tokenizer = await this.load();
    return tokenizer.tokenize(text).map((token) => {
      const morpheme: Morpheme = { surface: token.surface_form };
      if (token.reading !== undefined && token.reading !== '*') {
        morpheme.reading = token.reading;
      }
      if (token.basic_form !== undefined && token.basic_form !== '*') {
        morpheme.basicForm = token.basic_form;
      }
      if (token.pos !== undefined) {
        morpheme.partOfSpeech = token.pos;
      }
      return morpheme;
    });
  }
}

let defaultAnalyzer: KuromojiMorphologicalAnalyzer | null = null;

/** プロセス内で共有する既定の解析器 (シングルトン)。 */
export function getDefaultAnalyzer(): KuromojiMorphologicalAnalyzer {
  if (defaultAnalyzer === null) {
    defaultAnalyzer = new KuromojiMorphologicalAnalyzer();
  }
  return defaultAnalyzer;
}
