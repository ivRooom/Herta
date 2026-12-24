import type { XEmbedProvidersConfig } from './config.js';
import type { DiscordEmbedPayload } from './embed.js';
import { extractCandidateUrls } from './extract.js';

/**
 * 公式 oEmbed で展開できるプロバイダ (S3: YouTube / Spotify / TikTok)。
 * いずれも認証不要で、取得失敗時は null を返して元リンクを残す (fail-soft)。
 */
export type OEmbedProviderId = 'youtube' | 'spotify' | 'tiktok';

/**
 * YouTube の URL 形式。`shorts` / `live` は Discord のネイティブ埋め込みに
 * プレイヤーが付かない (カード止まりになる) ため、展開時に watch 形式の
 * URL を併記して再生できるようにする。YouTube 以外では null
 */
export type YouTubeUrlForm = 'watch' | 'youtu-be' | 'shorts' | 'live';

/** メッセージ本文から抽出した oEmbed 対象リンク */
export interface OEmbedRef {
  provider: OEmbedProviderId;
  /** 投稿された元のURL (Embed のリンク先に使う) */
  url: string;
  /** oEmbed へ渡す正規化URL (クエリ等を取り除いた形) */
  canonicalUrl: string;
  /** oEmbed が著者を返さない場合に URL から補える著者名 (TikTok の @ID) */
  authorNameHint: string | null;
  authorUrlHint: string | null;
  /** YouTube の URL 形式 (YouTube 以外は null) */
  youtubeUrlForm: YouTubeUrlForm | null;
}

/** oEmbed 応答を正規化した共通表現。DBには保存しない。 */
export interface OEmbedData {
  provider: OEmbedProviderId;
  url: string;
  title: string | null;
  authorName: string | null;
  authorUrl: string | null;
  thumbnailUrl: string | null;
  providerName: string;
}

export const OEMBED_PROVIDER_COLORS: Record<OEmbedProviderId, number> = {
  youtube: 0xff0000,
  spotify: 0x1db954,
  tiktok: 0x000000,
};

const OEMBED_PROVIDER_NAMES: Record<OEmbedProviderId, string> = {
  youtube: 'YouTube',
  spotify: 'Spotify',
  tiktok: 'TikTok',
};

const OEMBED_ENDPOINTS: Record<OEmbedProviderId, string> = {
  youtube: 'https://www.youtube.com/oembed',
  spotify: 'https://open.spotify.com/oembed',
  tiktok: 'https://www.tiktok.com/oembed',
};

export const OEMBED_TIMEOUT_MS = 8000;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);
const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const SPOTIFY_TYPES = new Set(['track', 'album', 'playlist', 'episode', 'show']);
// パスは /<type>/<id> 本体のみ (任意でロケール intl-xx か embed の接頭辞を許可)。
// セグメント走査だと /foo/track/<id>/bar や /artist/<id>/track/<id> まで通してしまうため開始位置にアンカーする
const SPOTIFY_PATH_PATTERN = new RegExp(
  `^(?:/(?:intl-[A-Za-z0-9-]+|embed))?/(${[...SPOTIFY_TYPES].join('|')})/([A-Za-z0-9]{22})/?$`,
);

/**
 * 本文から oEmbed 対象リンクを抽出する。
 * - `<URL>` / `||URL||` の内側は対象外 (extractCandidateUrls で除外済み)
 * - 無効化されたプロバイダは抽出しない
 * - 同一コンテンツ (正規化URL単位) は1回だけ、出現順を保持する
 */
export function extractOEmbedRefs(content: string, providers: XEmbedProvidersConfig): OEmbedRef[] {
  const refs: OEmbedRef[] = [];
  const seen = new Set<string>();
  for (const rawUrl of extractCandidateUrls(content)) {
    const ref = parseOEmbedUrl(rawUrl);
    if (!ref || !providers[ref.provider] || seen.has(ref.canonicalUrl)) continue;
    seen.add(ref.canonicalUrl);
    refs.push(ref);
  }
  return refs;
}

export function parseOEmbedUrl(rawUrl: string): OEmbedRef | null {
  const candidate = stripTrailingPunctuation(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  return (
    parseYouTubeUrl(parsed, host, candidate) ??
    parseSpotifyUrl(parsed, host, candidate) ??
    parseTikTokUrl(parsed, host, candidate)
  );
}

function parseYouTubeUrl(parsed: URL, host: string, originalUrl: string): OEmbedRef | null {
  let videoId: string | null = null;
  let urlForm: YouTubeUrlForm | null = null;
  if (host === 'youtu.be') {
    videoId = parsed.pathname.split('/')[1] ?? null;
    urlForm = 'youtu-be';
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (parsed.pathname === '/watch') {
      videoId = parsed.searchParams.get('v');
      urlForm = 'watch';
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] ?? null;
      urlForm = 'shorts';
    } else if (parsed.pathname.startsWith('/live/')) {
      videoId = parsed.pathname.split('/')[2] ?? null;
      urlForm = 'live';
    }
  }
  if (!videoId || !YOUTUBE_ID_PATTERN.test(videoId) || !urlForm) return null;
  return {
    provider: 'youtube',
    url: originalUrl,
    canonicalUrl: `https://www.youtube.com/watch?v=${videoId}`,
    authorNameHint: null,
    authorUrlHint: null,
    youtubeUrlForm: urlForm,
  };
}

function parseSpotifyUrl(parsed: URL, host: string, originalUrl: string): OEmbedRef | null {
  if (host !== 'open.spotify.com') return null;
  // /track/<id> のほか /intl-ja/track/<id> のようなロケール接頭辞と /embed/track/<id> も対象にする
  const match = SPOTIFY_PATH_PATTERN.exec(parsed.pathname);
  if (!match) return null;
  const type = match[1]!;
  const id = match[2]!;
  return {
    provider: 'spotify',
    url: originalUrl,
    canonicalUrl: `https://open.spotify.com/${type}/${id}`,
    authorNameHint: null,
    authorUrlHint: null,
    youtubeUrlForm: null,
  };
}

function parseTikTokUrl(parsed: URL, host: string, originalUrl: string): OEmbedRef | null {
  if (host !== 'tiktok.com' && host !== 'www.tiktok.com') return null;
  // vm.tiktok.com / vt.tiktok.com の短縮URLは oEmbed が解決できない (実測 400) ため対象外
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  const [userSegment, kind, videoId] = segments;
  if (
    !userSegment?.startsWith('@') ||
    kind !== 'video' ||
    !videoId ||
    !/^\d{5,25}$/.test(videoId)
  ) {
    return null;
  }
  const user = userSegment.slice(1);
  if (!/^[A-Za-z0-9_.]{2,24}$/.test(user)) return null;
  return {
    provider: 'tiktok',
    url: originalUrl,
    canonicalUrl: `https://www.tiktok.com/@${user}/video/${videoId}`,
    // TikTok の oEmbed はタイトル・著者・サムネイルを返さない (2026-12-20 実測)。
    // 著者だけは URL から補えるため、展開には著者名とプロフィールURLを使う
    authorNameHint: `@${user}`,
    authorUrlHint: `https://www.tiktok.com/@${user}`,
    youtubeUrlForm: null,
  };
}

export interface FetchOEmbedOptions {
  fetchFn?: FetchLike;
  timeoutMs?: number;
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

/** 公式 oEmbed からコンテンツ情報を取得する。失敗はすべて null (fail-soft)。 */
export async function fetchOEmbed(
  ref: OEmbedRef,
  options: FetchOEmbedOptions = {},
): Promise<OEmbedData | null> {
  const fetchFn = options.fetchFn ?? (globalThis.fetch as FetchLike);
  const timeoutMs = options.timeoutMs ?? OEMBED_TIMEOUT_MS;
  const endpoint = `${OEMBED_ENDPOINTS[ref.provider]}?url=${encodeURIComponent(ref.canonicalUrl)}&format=json`;
  const payload = await fetchJson(fetchFn, endpoint, timeoutMs);
  return payload ? normalizeOEmbed(payload, ref) : null;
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

/**
 * oEmbed 応答を正規化する。
 * 表示できる情報 (タイトル・著者・サムネイルのいずれか) が無ければ null。
 * - YouTube: title / author_name / author_url / thumbnail_url が揃う
 * - Spotify: title / thumbnail_url のみ (著者は返らない)
 * - TikTok: いずれも返らないため、著者は URL からのヒントで補う
 */
export function normalizeOEmbed(payload: unknown, ref: OEmbedRef): OEmbedData | null {
  if (!isRecord(payload)) return null;
  const data: OEmbedData = {
    provider: ref.provider,
    url: ref.url,
    title: toText(payload.title),
    authorName: toText(payload.author_name) ?? ref.authorNameHint,
    authorUrl: toText(payload.author_url) ?? ref.authorUrlHint,
    thumbnailUrl: toText(payload.thumbnail_url),
    providerName: toText(payload.provider_name) ?? OEMBED_PROVIDER_NAMES[ref.provider],
  };
  if (!data.title && !data.authorName && !data.thumbnailUrl) return null;
  return data;
}

/**
 * 展開メッセージ本文に併記する動画再生リンク行。対象が無ければ null。
 * YouTube の /shorts/ / /live/ は元 URL のネイティブ埋め込みにプレイヤーが
 * 付かないため、watch 形式の URL を Herta の返信に併記し、Discord に
 * unfurl させてプレイヤー付きで表示させる (X の fixupx 併記と同じ方式)。
 * watch / youtu.be は元投稿のネイティブ埋め込み自体が再生できるため併記しない。
 */
export function buildPlaybackCompanionContent(ref: OEmbedRef): string | null {
  if (ref.provider !== 'youtube') return null;
  if (ref.youtubeUrlForm !== 'shorts' && ref.youtubeUrlForm !== 'live') return null;
  return `🎬 ${ref.canonicalUrl}`;
}

/** oEmbed の展開 Embed を組み立てる (タイトル・著者・サムネイルはあるものだけ表示)。 */
export function buildOEmbedEmbed(data: OEmbedData): DiscordEmbedPayload {
  const title = data.title ? truncate(data.title, MAX_TITLE_LENGTH) : null;
  const authorName = data.authorName ? truncate(data.authorName, MAX_AUTHOR_NAME_LENGTH) : null;
  return {
    ...(title ? { title } : {}),
    ...(authorName ? { author: { name: authorName, url: data.authorUrl ?? data.url } } : {}),
    url: data.url,
    color: OEMBED_PROVIDER_COLORS[data.provider],
    ...(data.thumbnailUrl ? { image: { url: data.thumbnailUrl } } : {}),
    footer: { text: data.providerName },
  };
}

const MAX_TITLE_LENGTH = 256;
const MAX_AUTHOR_NAME_LENGTH = 256;

// extract.ts と同じ理由 (CodeQL polynomial-redos 回避) で末尾句読点を線形に削る
const TRAILING_PUNCTUATION_CHARS = new Set([')', ']', '.', ',', '!', '?', ';', ':', "'", '"']);

function stripTrailingPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING_PUNCTUATION_CHARS.has(value[end - 1]!)) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1)}…`;
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
