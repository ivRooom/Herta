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
  media: TweetMedia[];
  source: 'fxtwitter' | 'vxtwitter';
}

export interface TweetMedia {
  type: 'photo' | 'video' | 'gif';
  /** Embedのimageへ設定できる静止画URL (動画はサムネイル) */
  imageUrl: string;
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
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
    if (!response.ok) return null;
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
    media: normalizeFxMedia(status.media),
    source: 'fxtwitter',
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
    media: normalizeVxMedia(payload),
    source: 'vxtwitter',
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
    result.push({ type, imageUrl });
  }
  return result;
}

function normalizeVxMedia(payload: Record<string, unknown>): TweetMedia[] {
  const extended = Array.isArray(payload.media_extended) ? payload.media_extended : [];
  const result: TweetMedia[] = [];
  for (const entry of extended) {
    if (!isRecord(entry)) continue;
    const type = entry.type === 'video' ? 'video' : entry.type === 'animated_gif' ? 'gif' : 'photo';
    const imageUrl = type === 'photo' ? toText(entry.url) : (toText(entry.thumbnail_url) ?? null);
    if (!imageUrl) continue;
    result.push({ type, imageUrl });
  }
  if (result.length > 0) return result;
  const urls = Array.isArray(payload.mediaURLs) ? payload.mediaURLs : [];
  return urls
    .map((url) => toText(url))
    .filter((url): url is string => url !== null)
    .map((imageUrl) => ({ type: 'photo' as const, imageUrl }));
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
