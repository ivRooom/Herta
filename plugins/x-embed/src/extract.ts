/** メッセージ本文から展開対象の X (Twitter) ステータス参照を取り出す。 */
export interface TweetRef {
  tweetId: string;
  screenName: string;
  /** 正規化した元ツイートURL (x.com 形式) */
  url: string;
}

const TARGET_HOSTS = new Set(['x.com', 'twitter.com']);
const HOST_PREFIX_PATTERN = /^(www\.|mobile\.|m\.)/;
// Discordの埋め込み抑制記法 <URL> やメンション等の <...> 記法は丸ごと除外する。
// 正規表現 (/<[^>\s]*>/g) だと、閉じ '>' の無い '<' の長い繰り返しに対して
// 開始位置ごとに再走査する多項式バックトラッキングになり得る (CodeQL
// js/polynomial-redos) ため、'<' から空白を含まずに '>' へ届く範囲だけを
// 読み飛ばす線形走査で同等の除去を行う。
function stripAngleBrackets(value: string): string {
  let result = '';
  let index = 0;
  while (index < value.length) {
    if (value[index] === '<') {
      let end = index + 1;
      while (end < value.length && value[end] !== '>' && !/\s/.test(value[end]!)) {
        end += 1;
      }
      if (end < value.length && value[end] === '>') {
        result += ' ';
        index = end + 1;
        continue;
      }
      // '>' に届かず終わった範囲は記法にならない。範囲内の '<' から始めても
      // 終端条件は同じで記法にならないので、範囲ごとそのまま出力して進める
      // (1文字ずつ再走査すると '<' の繰り返しで二乗時間になる)。
      result += value.slice(index, end);
      index = end;
      continue;
    }
    result += value[index]!;
    index += 1;
  }
  return result;
}
// スポイラー ||...|| の内側は展開しない
const SPOILER_PATTERN = /\|\|[\s\S]*?\|\|/g;
const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const STATUS_PATH_PATTERN = /^\/([^/?#]+)\/status\/(\d{1,25})(?:\/[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/;
// 末尾句読点の除去は正規表現 (/[...]+$/) だと、句読点の長い繰り返しの後に
// 対象外文字が続く入力で開始位置ごとに再走査する多項式バックトラッキングに
// なる (CodeQL js/polynomial-redos)。末尾から1文字ずつ線形に削って回避する。
const TRAILING_PUNCTUATION_CHARS = new Set([')', ']', '.', ',', '!', '?', ';', ':', "'", '"']);

function stripTrailingPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING_PUNCTUATION_CHARS.has(value[end - 1]!)) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

/**
 * 本文からURL候補を出現順に取り出す。
 * `<URL>` / `||URL||` の内側はどのプロバイダでも対象外のため、ここで一括除外する。
 */
export function extractCandidateUrls(content: string): string[] {
  if (!content) return [];
  const cleaned = stripAngleBrackets(content.replace(SPOILER_PATTERN, ' '));
  return [...cleaned.matchAll(URL_PATTERN)].map((match) => match[0]);
}

/**
 * 本文からステータスURLを抽出する。
 * - `<URL>` / `||URL||` の内側は対象外
 * - fxtwitter / vxtwitter / fixupx / fixvx 等の代替ドメインはホスト判定で対象外
 * - 同一ツイートは1回だけ、出現順を保持する
 */
export function extractTweetRefs(content: string): TweetRef[] {
  const refs: TweetRef[] = [];
  const seen = new Set<string>();
  for (const rawUrl of extractCandidateUrls(content)) {
    const ref = parseTweetUrl(rawUrl);
    if (!ref || seen.has(ref.tweetId)) continue;
    seen.add(ref.tweetId);
    refs.push(ref);
  }
  return refs;
}

export function parseTweetUrl(rawUrl: string): TweetRef | null {
  const candidate = stripTrailingPunctuation(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(HOST_PREFIX_PATTERN, '');
  if (!TARGET_HOSTS.has(host)) return null;
  const pathMatch = STATUS_PATH_PATTERN.exec(parsed.pathname);
  if (!pathMatch) return null;
  const screenName = pathMatch[1]!;
  const tweetId = pathMatch[2]!;
  if (!/^[A-Za-z0-9_]{1,15}$/.test(screenName) && screenName !== 'i') return null;
  return {
    tweetId,
    screenName,
    url: `https://x.com/${screenName}/status/${tweetId}`,
  };
}
