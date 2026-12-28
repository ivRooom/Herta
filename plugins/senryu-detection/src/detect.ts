import { countMora, isKatakanaReadingChar } from './mora.js';
import { getDefaultAnalyzer, type Morpheme, type MorphologicalAnalyzer } from './tokenizer.js';

/**
 * 五七五 / 短歌の検出コア (設計書 §3)。Discord 非依存の純粋モジュール。
 *
 * 精度原則:
 * - メッセージ全体がぴったり 17 音 (または有効化された 31 音) のときだけ成立
 * - 部分抜き出し・末尾切り捨てはしない
 * - 読みは形態素解析の第一読みのみ。別読みで成立するケースは不成立
 * - 区切り位置が形態素境界と一致すること
 * - 解析失敗・例外時は例外を外へ出さず「不成立」を返す (fail-soft)
 */

/** 五七五形 (17 音)。S1 の既定かつ唯一の有効パターン。 */
export const FIVE_SEVEN_FIVE_PATTERN: readonly number[] = [5, 7, 5];

/**
 * 短歌形 (五七五七七・31 音)。コアの既定パターンには含めず、プラグインが
 * config.detectTanka の有効な Guild でのみ patterns 引数へ追加して有効化する
 * (S3 で接続。Issue #1217)。
 */
export const TANKA_PATTERN: readonly number[] = [5, 7, 5, 7, 7];

export const DEFAULT_PATTERNS: readonly (readonly number[])[] = [FIVE_SEVEN_FIVE_PATTERN];

/** 事前フィルタの文字数上限/下限 (設計書 §7)。空白を除いた文字数で判定する。 */
export const MIN_TEXT_LENGTH = 5;
export const MAX_TEXT_LENGTH = 60;

export type DetectionKind = 'five-seven-five' | 'tanka';

export type NonMatchReason =
  | 'empty'
  | 'too-short'
  | 'too-long'
  | 'multiline'
  | 'contains-url'
  | 'contains-mention'
  | 'contains-code'
  | 'contains-spoiler'
  | 'contains-digit'
  | 'latin-dominant'
  | 'emoji-or-symbol-only'
  | 'unknown-reading'
  | 'mora-mismatch'
  | 'boundary-mismatch'
  | 'excluded-word'
  | 'analyzer-error';

export interface MorphemeInfo {
  surface: string;
  /** 第一読み (カタカナ)。記号などモーラ 0 の形態素は空文字。 */
  reading: string;
  /** 辞書の基本形。取得できない形態素は表層形で代用する。季語判定に使う。 */
  basicForm: string;
  moraCount: number;
}

export interface PhraseInfo {
  /** 原文を形態素境界で区切った 1 句。 */
  text: string;
  reading: string;
  moraCount: number;
  morphemes: MorphemeInfo[];
}

export interface VerseDetection {
  kind: DetectionKind;
  /** 句ごとの音数 (例: [5, 7, 5])。 */
  pattern: number[];
  totalMora: number;
  /** 全体の読み (カタカナ、記号を除く)。 */
  reading: string;
  phrases: PhraseInfo[];
  morphemes: MorphemeInfo[];
  /** 季語判定の差し込み口の結果。判定器未指定時は空配列。 */
  seasonWords: string[];
}

export type DetectionResult =
  { matched: true; detection: VerseDetection } | { matched: false; reason: NonMatchReason };

/**
 * 季語判定の差し込み口。
 * S1 ではインターフェースのみ用意し、S3 で season-words.ts の
 * ListSeasonWordDetector (内蔵季語リストとの基本形照合) を実装した。
 */
export interface SeasonWordDetector {
  detectSeasonWords(morphemes: readonly MorphemeInfo[]): string[];
}

export interface DetectOptions {
  analyzer?: MorphologicalAnalyzer;
  /** 有効化するパターン。既定は五七五のみ (31 音は S3 で有効化)。 */
  patterns?: readonly (readonly number[])[];
  seasonWordDetector?: SeasonWordDetector;
  /**
   * 除外語集合 (S7a2)。形態素の基本形が含まれていれば不成立にする。
   * 構造的除外 (§3.5) の後段、パターン照合の前段で適用する。
   * 未指定時は除外語なし (従来どおり)。
   */
  exclusionWords?: ReadonlySet<string>;
}

const URL_PATTERN = /https?:\/\/|www\./i;
const MENTION_PATTERN = /<@[!&]?\d+>|<#\d+>|@everyone|@here/;
const CODE_PATTERN = /```|`/;
const SPOILER_PATTERN = /\|\|/;
const DIGIT_PATTERN = /[0-9０-９]/;
const LATIN_PATTERN = /[A-Za-z]/g;
const CUSTOM_EMOJI_PATTERN = /<a?:[A-Za-z0-9_]+:\d+>/g;
const SYMBOL_ONLY_PATTERN =
  /^[\s\p{Extended_Pictographic}\p{So}\p{Sk}、。，．！？!?・…ー「」『』（）()［］[\]{}<>〈〉《》]+$/u;

/** 句読点・括弧など、モーラを数えない形態素の表層形。 */
const ZERO_MORA_SURFACE_PATTERN =
  /^[、。，．！？!?・…「」『』（）()［］[\]{}<>〈〉《》〜～：；:;]+$/;

function preFilter(text: string): NonMatchReason | null {
  if (text.length === 0) {
    return 'empty';
  }
  if (text.length < MIN_TEXT_LENGTH) {
    return 'too-short';
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return 'too-long';
  }
  if (/[\r\n]/.test(text)) {
    return 'multiline';
  }
  if (URL_PATTERN.test(text)) {
    return 'contains-url';
  }
  if (MENTION_PATTERN.test(text)) {
    return 'contains-mention';
  }
  if (CODE_PATTERN.test(text)) {
    return 'contains-code';
  }
  if (SPOILER_PATTERN.test(text)) {
    return 'contains-spoiler';
  }
  if (DIGIT_PATTERN.test(text)) {
    // 数字の読みは文脈依存で不安定なため、数字を含む本文は除外する (設計書 §3.3)。
    return 'contains-digit';
  }
  const withoutCustomEmoji = text.replace(CUSTOM_EMOJI_PATTERN, '');
  if (withoutCustomEmoji.length === 0 || SYMBOL_ONLY_PATTERN.test(withoutCustomEmoji)) {
    return 'emoji-or-symbol-only';
  }
  const latinCount = (text.match(LATIN_PATTERN) ?? []).length;
  if (latinCount * 2 > text.length) {
    return 'latin-dominant';
  }
  return null;
}

function toMorphemeInfo(morpheme: Morpheme): MorphemeInfo | null {
  if (ZERO_MORA_SURFACE_PATTERN.test(morpheme.surface)) {
    return {
      surface: morpheme.surface,
      reading: '',
      basicForm: morpheme.basicForm ?? morpheme.surface,
      moraCount: 0,
    };
  }
  let reading = morpheme.reading;
  if (reading === undefined || reading.length === 0) {
    // カタカナのみの形態素は表層形そのものが読みになる (例: 辞書に無い「ガチャ」)。
    // 漢字・英字など読みが一意に決まらない表層形には適用しない。
    if (/^[ァ-ヶー]+$/.test(morpheme.surface)) {
      reading = morpheme.surface;
    } else {
      return null;
    }
  }
  for (const char of reading) {
    if (!isKatakanaReadingChar(char)) {
      return null;
    }
  }
  return {
    surface: morpheme.surface,
    reading,
    basicForm: morpheme.basicForm ?? morpheme.surface,
    moraCount: countMora(reading),
  };
}

function matchPattern(
  morphemes: MorphemeInfo[],
  pattern: readonly number[],
): VerseDetection | 'mora-mismatch' | 'boundary-mismatch' {
  const totalMora = morphemes.reduce((sum, m) => sum + m.moraCount, 0);
  const patternTotal = pattern.reduce((sum, n) => sum + n, 0);
  if (totalMora !== patternTotal) {
    return 'mora-mismatch';
  }
  const phrases: PhraseInfo[] = [];
  let cumulative = 0;
  let current: MorphemeInfo[] = [];
  let phraseIndex = 0;
  for (const morpheme of morphemes) {
    if (phraseIndex >= pattern.length) {
      // 全句が確定した後の末尾の記号 (モーラ 0) は最後の句に付ける。
      if (morpheme.moraCount === 0 && phrases.length > 0) {
        const last = phrases[phrases.length - 1] as PhraseInfo;
        last.text += morpheme.surface;
        last.morphemes.push(morpheme);
        continue;
      }
      return 'boundary-mismatch';
    }
    current.push(morpheme);
    cumulative += morpheme.moraCount;
    const boundary = pattern.slice(0, phraseIndex + 1).reduce((sum, n) => sum + n, 0);
    if (cumulative === boundary && phraseIndex < pattern.length) {
      phrases.push({
        text: current.map((m) => m.surface).join(''),
        reading: current.map((m) => m.reading).join(''),
        moraCount: pattern[phraseIndex] as number,
        morphemes: current,
      });
      current = [];
      phraseIndex += 1;
    } else if (cumulative > boundary) {
      return 'boundary-mismatch';
    }
  }
  if (phraseIndex !== pattern.length || current.length > 0) {
    return 'boundary-mismatch';
  }
  return {
    kind: patternTotal === 31 ? 'tanka' : 'five-seven-five',
    pattern: [...pattern],
    totalMora,
    reading: morphemes.map((m) => m.reading).join(''),
    phrases,
    morphemes,
    seasonWords: [],
  };
}

/**
 * 本文全体を判定する。成立しない場合は理由コード付きで返す。
 * 例外は外へ出さない (fail-soft)。
 */
export async function detectVerse(
  rawText: string,
  options: DetectOptions = {},
): Promise<DetectionResult> {
  try {
    // 前後の空白は除き、行内の空白 (半角/全角スペース) は区切りとして除去する。
    const text = rawText.trim().replace(/[ 　]/g, '');
    const excluded = preFilter(text);
    if (excluded !== null) {
      return { matched: false, reason: excluded };
    }
    const analyzer = options.analyzer ?? getDefaultAnalyzer();
    const morphemes = await analyzer.tokenize(text);
    if (morphemes.length === 0) {
      return { matched: false, reason: 'unknown-reading' };
    }
    const infos: MorphemeInfo[] = [];
    for (const morpheme of morphemes) {
      const info = toMorphemeInfo(morpheme);
      if (info === null) {
        // 読みが確定できない形態素を含む本文は不成立 (設計書 §3.3)。
        return { matched: false, reason: 'unknown-reading' };
      }
      infos.push(info);
    }
    // 除外語の適用 (S7a2、Issue #1283 §6)。形態素の基本形で照合し、
    // いずれか1形態素でも一致すれば不成立にする。構造的除外 (§3.5)
    // の後段、パターン照合の前段。
    const exclusionWords = options.exclusionWords;
    if (exclusionWords !== undefined && exclusionWords.size > 0) {
      for (const info of infos) {
        if (exclusionWords.has(info.basicForm)) {
          return { matched: false, reason: 'excluded-word' };
        }
      }
    }
    const patterns = options.patterns ?? DEFAULT_PATTERNS;
    let sawMoraMatch = false;
    for (const pattern of patterns) {
      const result = matchPattern(infos, pattern);
      if (result === 'mora-mismatch') {
        continue;
      }
      if (result === 'boundary-mismatch') {
        sawMoraMatch = true;
        continue;
      }
      const seasonWords = options.seasonWordDetector?.detectSeasonWords(result.morphemes) ?? [];
      return { matched: true, detection: { ...result, seasonWords } };
    }
    return {
      matched: false,
      reason: sawMoraMatch ? 'boundary-mismatch' : 'mora-mismatch',
    };
  } catch {
    return { matched: false, reason: 'analyzer-error' };
  }
}
