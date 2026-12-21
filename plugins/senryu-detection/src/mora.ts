/**
 * モーラ (音) 数え。設計書 §3.2 が正。
 *
 * - 通常のカナ 1 文字 = 1 音
 * - 促音「ッ」・撥音「ン」・長音「ー」= 1 音
 * - 拗音などの小書きカナ (ャュョァィゥェォヮ) は直前のカナと合わせて 1 音
 *   (直前が無い場合は独立した 1 音として数える)
 * - 小書きの「ヵヶ」は独立した 1 音として数える (現代語では単独のモーラ)
 */

/** 直前のカナと合わせて 1 音になる小書きカナ。 */
export const SMALL_KANA: ReadonlySet<string> = new Set([
  'ャ',
  'ュ',
  'ョ',
  'ァ',
  'ィ',
  'ゥ',
  'ェ',
  'ォ',
  'ヮ',
  'ゃ',
  'ゅ',
  'ょ',
  'ぁ',
  'ぃ',
  'ぅ',
  'ぇ',
  'ぉ',
  'ゎ',
]);

/** カタカナ読み (ー・ヽヾ含む) かどうか。長音と繰り返し記号は読みの一部として許容する。 */
export function isKatakanaReadingChar(char: string): boolean {
  return /^[ァ-ヶー゛゜ヽヾ]$/.test(char);
}

/**
 * カタカナ読み列のモーラ数を返す。
 * カタカナ以外の文字が含まれる場合は、その文字も 1 音として数える
 * (呼び出し側で読みの妥当性を別途検証する前提)。
 */
export function countMora(reading: string): number {
  let count = 0;
  for (const char of reading) {
    if (SMALL_KANA.has(char) && count > 0) {
      continue;
    }
    count += 1;
  }
  return count;
}
