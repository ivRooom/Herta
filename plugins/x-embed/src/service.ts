import type { TweetRef } from './extract.js';

/** FxTwitter / VxTwitter の両形式を正規化した共通ツイート表現。DBには保存しない。 */
export interface TweetData {
  id: string;
  url: string;
  text: string;
  authorName: string;
  authorScreenName: string;
  authorAvatarUrl: string | null;
  likes: number;
  reposts: number;
  replies: number;
  views: number | null;
  createdAtEpochSeconds: number | null;
  /** ISO 639-1 等の言語コード (取得できない場合は null) */
  language: string | null;
  media: TweetMedia[];
  /** 引用ツイート (引用が無い・取得できない場合は null) */
  quote: TweetQuote | null;
  source: 'fxtwitter' | 'vxtwitter';
}

/** 引用ツイートの要約表現。引用の引用は辿らない (1段まで)。 */
export interface TweetQuote {
  /** 引用元ツイートの ID (「引用元ポストを見る」ボタンの再取得に使う) */
  id: string;
  text: string;
  authorName: string;
  authorScreenName: string;
  url: string;
  media: TweetMedia[];
}

export interface TweetMedia {
  type: 'photo' | 'video' | 'gif';
  /** Embedのimageへ設定できる静止画URL (動画はサムネイル) */
  imageUrl: string;
  /**
   * 添付ファイル再投稿に使える実ファイルのURL (写真は画像そのもの、動画/GIFはMP4)。
   * 取得できない場合は null。
   */
  fileUrl: string | null;
  /** 実ファイルのバイト数が判明している場合のサイズ (不明なら null) */
  fileSizeBytes: number | null;
  /** 動画/GIF の別解像度候補 (添付上限に収まるものを選ぶために使う) */
  renditions: TweetMediaRendition[];
}

export interface TweetMediaRendition {
  url: string;
  sizeBytes: number | null;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  body?: { cancel(): Promise<unknown> } | null;
  json(): Promise<unknown>;
}

export type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<FetchResponseLike>;

export interface FetchTweetOptions {
  fetchFn?: FetchLike;
  timeoutMs?: number;
}

export const DEFAULT_FETCH_TIMEOUT_MS = 8000;

const FX_API_BASE = 'https://api.fxtwitter.com/2/status/';
const VX_API_BASE = 'https://api.vxtwitter.com/';

/**
 * 主系 FxTwitter → 副系 VxTwitter の順に取得する。
 * 外部APIはコミュニティ運営で壊れうるため、失敗はすべて null (fail-soft) とする。
 */
export async function fetchTweet(
  ref: TweetRef,
  options: FetchTweetOptions = {},
): Promise<TweetData | null> {
  const fetchFn = options.fetchFn ?? (globalThis.fetch as FetchLike);
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;

  const fxPayload = await fetchJson(fetchFn, `${FX_API_BASE}${ref.tweetId}`, timeoutMs);
  const fxTweet = fxPayload ? normalizeFxTweet(fxPayload, ref) : null;
  if (fxTweet) return fxTweet;

  const vxPayload = await fetchJson(
    fetchFn,
    `${VX_API_BASE}${encodeURIComponent(ref.screenName)}/status/${ref.tweetId}`,
    timeoutMs,
  );
  return vxPayload ? normalizeVxTweet(vxPayload, ref) : null;
}

async function fetchJson(
  fetchFn: FetchLike,
  url: string,
  timeoutMs: number,
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    if (!response.ok) {
      // 破棄する応答本文はキャンセルして接続リソースを解放する
      try {
        await response.body?.cancel();
      } catch {
        // キャンセル失敗でも失敗結果は変わらない
      }
      return null;
    }
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** FxTwitter API v2: { code: 200, status: { ... } } を正規化する (2026-12-18 実測形式)。 */
export function normalizeFxTweet(payload: unknown, ref: TweetRef): TweetData | null {
  if (!isRecord(payload) || payload.code !== 200) return null;
  const status = isRecord(payload.status) ? payload.status : null;
  if (!status) return null;
  const id = toIdString(status.id) ?? ref.tweetId;
  const text = toText(status.text) ?? toText(recordText(status.raw_text));
  if (text === null) return null;
  const author = isRecord(status.author) ? status.author : {};
  return {
    id,
    url: toText(status.url) ?? ref.url,
    text,
    authorName: toText(author.name) ?? toText(author.screen_name) ?? 'Unknown',
    authorScreenName: toText(author.screen_name) ?? ref.screenName,
    authorAvatarUrl: toText(author.avatar_url),
    likes: toCount(status.likes),
    reposts: toCount(status.reposts),
    replies: toCount(status.replies),
    views: toNullableCount(status.views),
    createdAtEpochSeconds: toEpochSeconds(status.created_timestamp),
    language: toText(status.lang),
    media: normalizeFxMedia(status.media),
    quote: normalizeFxQuote(status.quote),
    source: 'fxtwitter',
  };
}

/** FxTwitter v2 の quote は APITwitterStatus と同形 (再帰) か tombstone。表示できる形だけ通す。 */
function normalizeFxQuote(value: unknown): TweetQuote | null {
  if (!isRecord(value)) return null;
  const text = toText(value.text) ?? toText(recordText(value.raw_text));
  if (text === null) return null;
  const author = isRecord(value.author) ? value.author : {};
  const screenName = toText(author.screen_name);
  const id = toIdString(value.id);
  if (!screenName || !id) return null;
  return {
    id,
    text,
    authorName: toText(author.name) ?? screenName,
    authorScreenName: screenName,
    url: toText(value.url) ?? `https://x.com/${screenName}/status/${id}`,
    media: normalizeFxMedia(value.media),
  };
}

/** VxTwitter API: フラットな { tweetID, text, ... } を正規化する (2026-12-18 実測形式)。 */
export function normalizeVxTweet(payload: unknown, ref: TweetRef): TweetData | null {
  if (!isRecord(payload)) return null;
  const id = toIdString(payload.tweetID) ?? ref.tweetId;
  const text = toText(payload.text);
  if (text === null || toText(payload.tweetID) === null) return null;
  return {
    id,
    url: toText(payload.tweetURL) ?? ref.url,
    text,
    authorName: toText(payload.user_name) ?? toText(payload.user_screen_name) ?? 'Unknown',
    authorScreenName: toText(payload.user_screen_name) ?? ref.screenName,
    authorAvatarUrl: toText(payload.user_profile_image_url),
    likes: toCount(payload.likes),
    reposts: toCount(payload.retweets),
    replies: toCount(payload.replies),
    views: null,
    createdAtEpochSeconds: toEpochSeconds(payload.date_epoch),
    language: toText(payload.lang),
    media: normalizeVxMedia(payload),
    quote: normalizeVxQuote(payload),
    source: 'vxtwitter',
  };
}

/** VxTwitter の引用は qrt (同形オブジェクト) + qrtURL で返る。表示できる形だけ通す。 */
function normalizeVxQuote(payload: Record<string, unknown>): TweetQuote | null {
  const qrt = isRecord(payload.qrt) ? payload.qrt : null;
  if (!qrt) return null;
  const text = toText(qrt.text);
  const screenName = toText(qrt.user_screen_name);
  const id = toIdString(qrt.tweetID);
  if (text === null || !screenName || !id) return null;
  return {
    id,
    text,
    authorName: toText(qrt.user_name) ?? screenName,
    authorScreenName: screenName,
    url: toText(payload.qrtURL) ?? `https://x.com/${screenName}/status/${id}`,
    media: normalizeVxMedia(qrt),
  };
}

function normalizeFxMedia(media: unknown): TweetMedia[] {
  if (!isRecord(media)) return [];
  const entries: unknown[] = Array.isArray(media.all)
    ? media.all
    : [
        ...(Array.isArray(media.photos) ? media.photos : []),
        ...(Array.isArray(media.videos) ? media.videos : []),
      ];
  const result: TweetMedia[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const type = entry.type === 'video' ? 'video' : entry.type === 'gif' ? 'gif' : 'photo';
    // 動画/GIFはmp4 URLをimageへ入れられないためサムネイルを使う。無い場合は表示しない
    const imageUrl = type === 'photo' ? toText(entry.url) : (toText(entry.thumbnail_url) ?? null);
    if (!imageUrl) continue;
    if (type === 'photo') {
      result.push({ type, imageUrl, fileUrl: imageUrl, fileSizeBytes: null, renditions: [] });
      continue;
    }
    // 動画/GIF: url が実ファイル (MP4)、formats が解像度別候補 (2026-12-19 OpenAPI 実測)
    result.push({
      type,
      imageUrl,
      fileUrl: toText(entry.url),
      fileSizeBytes: toNullableCount(entry.filesize),
      renditions: normalizeFxRenditions(entry.formats),
    });
  }
  return result;
}

/** FxTwitter v2 の formats[] から MP4 候補だけを取り出す (m3u8 は添付に使えない)。 */
function normalizeFxRenditions(formats: unknown): TweetMediaRendition[] {
  if (!Array.isArray(formats)) return [];
  const result: TweetMediaRendition[] = [];
  for (const format of formats) {
    if (!isRecord(format)) continue;
    if (format.container !== undefined && format.container !== 'mp4') continue;
    const url = toText(format.url);
    if (!url) continue;
    result.push({ url, sizeBytes: toNullableCount(format.size) });
  }
  return result;
}

function normalizeVxMedia(payload: Record<string, unknown>): TweetMedia[] {
  const extended = Array.isArray(payload.media_extended) ? payload.media_extended : [];
  const result: TweetMedia[] = [];
  for (const entry of extended) {
    if (!isRecord(entry)) continue;
    // Vx は GIF を 'animated_gif' のほか 'gif' でも返す (実応答で確認済み)
    const type =
      entry.type === 'video'
        ? 'video'
        : entry.type === 'animated_gif' || entry.type === 'gif'
          ? 'gif'
          : 'photo';
    const imageUrl = type === 'photo' ? toText(entry.url) : (toText(entry.thumbnail_url) ?? null);
    if (!imageUrl) continue;
    if (type === 'photo') {
      result.push({ type, imageUrl, fileUrl: imageUrl, fileSizeBytes: null, renditions: [] });
      continue;
    }
    // Vx の動画/GIF は url が実ファイルとは限らないため、動画ファイルらしい URL の時だけ採用する
    const candidate = toText(entry.url);
    result.push({
      type,
      imageUrl,
      fileUrl: candidate && isLikelyVideoFileUrl(candidate) ? candidate : null,
      fileSizeBytes: null,
      renditions: [],
    });
  }
  if (result.length > 0) return result;
  const urls = Array.isArray(payload.mediaURLs) ? payload.mediaURLs : [];
  return urls
    .map((url) => toText(url))
    .filter((url): url is string => url !== null)
    .map((imageUrl) => ({
      type: 'photo' as const,
      imageUrl,
      fileUrl: imageUrl,
      fileSizeBytes: null,
      renditions: [],
    }));
}

/**
 * 動画ファイルURLらしいかをホスト名で判定する。
 * 部分文字列判定だと `video.twimg.com.evil.example` やパス・クエリに
 * `video.twimg.com` を含む任意ホストのURLが通ってしまう (CodeQL
 * js/incomplete-url-substring-sanitization) ため、URLをパースして
 * hostname が video.twimg.com 本人かそのサブドメインの場合のみ許可する。
 * パースできないURLは許可しない (fail-closed)。
 */
export function isLikelyVideoFileUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return host === 'video.twimg.com' || host.endsWith('.video.twimg.com');
}

function recordText(value: unknown): unknown {
  return isRecord(value) ? value.text : undefined;
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function toIdString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  return null;
}

function toCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function toNullableCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function toEpochSeconds(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
