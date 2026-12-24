import type { XEmbedProvidersConfig } from './config.js';
import type { DiscordEmbedField, DiscordEmbedPayload } from './embed.js';
import { extractCandidateUrls } from './extract.js';

/**
 * 公開 API で展開できるプロバイダ (S4: GitHub / Steam / ニコニコ動画、S5a: Booth、S5b: Pixiv)。
 * いずれも認証不要 (Secret 不要) で、取得失敗時は null を返して元リンクを残す (fail-soft)。
 * - GitHub: 公式 oEmbed が無いため公開 REST API (api.github.com) を使う。
 *   未認証は IP 単位 60 req/h のレート制限があるため、成功結果を短時間キャッシュする。
 * - Steam: ストア公開エンドポイント (store.steampowered.com/api/appdetails) を使う。
 *   価格・言語は日本向け (cc=jp / l=japanese) で取得する。
 * - ニコニコ動画: 公式 oEmbed (embed.nicovideo.jp/oembed) は 2026-12-20 実測で 404 のため、
 *   公開 API getthumbinfo (ext.nicovideo.jp) を使う。
 * - Booth: 非公式 JSON (booth.pm/ja/items/<id>.json) を主系に使う (2026-12-21 実測で
 *   商品名・価格・ショップ名・画像一覧まで構造化取得できることを確認)。
 *   JSON が失敗した場合は商品ページの OGP へフォールバックする。
 * - Pixiv: 非公式 ajax API (www.pixiv.net/ajax/illust/<id>) を主系に使う (2026-12-24 に
 *   本番 bot コンテナの egress から実測し、タイトル・作者・タグ・各種カウントまで
 *   構造化取得できることを確認。クラウド egress からは Cloudflare チャレンジで遮断
 *   されるため、本番 egress での疎通が前提)。公式 oEmbed (embed.pixiv.net) は本番
 *   egress からも 400 / 404 で利用できないため採用しない。ajax が失敗した場合は
 *   作品ページの OGP へフォールバックする。サムネイルは Referer 不要で取得できる
 *   公式の埋め込み用画像 (embed.pixiv.net/artwork.php) を使う (i.pximg.net の画像は
 *   Referer が無いと 403 になるため直接は使わない)。
 */
export type ApiProviderId = 'github' | 'steam' | 'nicovideo' | 'booth' | 'pixiv';

/** メッセージ本文から抽出した公開 API 対象リンク */
export type ApiRef =
  | {
      provider: 'github';
      /** 投稿された元のURL (Embed のリンク先に使う) */
      url: string;
      /** 重複排除とキャッシュのキーに使う正規化URL */
      canonicalUrl: string;
      kind: 'repo' | 'issue' | 'pull';
      owner: string;
      repo: string;
      number: number | null;
    }
  | {
      provider: 'steam';
      url: string;
      canonicalUrl: string;
      appId: number;
    }
  | {
      provider: 'nicovideo';
      url: string;
      canonicalUrl: string;
      videoId: string;
    }
  | {
      provider: 'booth';
      url: string;
      canonicalUrl: string;
      itemId: number;
    }
  | {
      provider: 'pixiv';
      url: string;
      canonicalUrl: string;
      illustId: number;
    };

/** 公開 API の応答を正規化した共通表現。DBには保存しない。 */
export interface LinkEmbedData {
  provider: ApiProviderId;
  url: string;
  title: string | null;
  description: string | null;
  authorName: string | null;
  authorUrl: string | null;
  authorIconUrl: string | null;
  thumbnailUrl: string | null;
  fields: DiscordEmbedField[];
  providerName: string;
  timestamp: string | null;
}

export const API_PROVIDER_COLORS: Record<ApiProviderId, number> = {
  github: 0x24292f,
  steam: 0x1b2838,
  nicovideo: 0x252525,
  booth: 0xfc4d50,
  pixiv: 0x0096fa,
};

const API_PROVIDER_NAMES: Record<ApiProviderId, string> = {
  github: 'GitHub',
  steam: 'Steam',
  nicovideo: 'ニコニコ動画',
  booth: 'BOOTH',
  pixiv: 'pixiv',
};

export const API_TIMEOUT_MS = 8000;

/** GitHub 未認証 API のレート制限 (60 req/h/IP) への配慮として成功結果を保持する期間 */
export const GITHUB_CACHE_TTL_MS = 10 * 60 * 1000;
const GITHUB_CACHE_MAX_ENTRIES = 200;

// github.com の予約パス (ユーザー/組織名として使えない先頭セグメント)。
// これらを owner と誤認すると無駄な API 呼び出しになるため抽出段階で除外する。
// 注意: `actions` は実在する組織 (actions/checkout 等) なので含めない
const GITHUB_RESERVED_OWNERS = new Set([
  'about',
  'account',
  'apps',
  'blog',
  'codespaces',
  'collections',
  'contact',
  'copilot',
  'customer-stories',
  'dashboard',
  'enterprise',
  'events',
  'explore',
  'features',
  'gist',
  'gists',
  'issues',
  'join',
  'legal',
  'login',
  'logout',
  'marketplace',
  'new',
  'notifications',
  'open-source',
  'orgs',
  'packages',
  'personal',
  'press',
  'pricing',
  'pulls',
  'readme',
  'repositories',
  'search',
  'security',
  'settings',
  'signup',
  'site',
  'sponsors',
  'support',
  'team',
  'topics',
  'trending',
  'users',
]);
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_NUMBER_PATTERN = /^\d{1,9}$/;
const STEAM_APP_ID_PATTERN = /^\d{1,10}$/;
// ニコニコ動画の動画ID (sm/nm/so 接頭辞 + 数字、または数字のみ)。lv (生放送) 等は対象外
const NICOVIDEO_ID_PATTERN = /^(?:sm|nm|so)?\d{1,12}$/;
const BOOTH_ITEM_ID_PATTERN = /^\d{1,10}$/;
// booth.pm のロケールセグメント (ja / en 等の2文字)
const BOOTH_LOCALE_PATTERN = /^[a-z]{2}$/;
const PIXIV_ILLUST_ID_PATTERN = /^\d{1,12}$/;
// pixiv の言語セグメント (en / zh-tw 等)
const PIXIV_LANGUAGE_PATTERN = /^[a-z]{2}(?:-[a-z]{2})?$/;

/**
 * 本文から公開 API 対象リンクを抽出する。
 * - `<URL>` / `||URL||` の内側は対象外 (extractCandidateUrls で除外済み)
 * - 無効化されたプロバイダは抽出しない
 * - 同一コンテンツ (正規化URL単位) は1回だけ、出現順を保持する
 */
export function extractApiRefs(content: string, providers: XEmbedProvidersConfig): ApiRef[] {
  const refs: ApiRef[] = [];
  const seen = new Set<string>();
  for (const rawUrl of extractCandidateUrls(content)) {
    const ref = parseApiUrl(rawUrl);
    if (!ref || !providers[ref.provider] || seen.has(ref.canonicalUrl)) continue;
    seen.add(ref.canonicalUrl);
    refs.push(ref);
  }
  return refs;
}

export function parseApiUrl(rawUrl: string): ApiRef | null {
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
    parseGitHubUrl(parsed, host, candidate) ??
    parseSteamUrl(parsed, host, candidate) ??
    parseNicovideoUrl(parsed, host, candidate) ??
    parseBoothUrl(parsed, host, candidate) ??
    parsePixivUrl(parsed, host, candidate)
  );
}

function parseGitHubUrl(parsed: URL, host: string, originalUrl: string): ApiRef | null {
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  const [owner, repoSegment] = segments;
  if (!owner || !repoSegment) return null;
  if (GITHUB_RESERVED_OWNERS.has(owner.toLowerCase())) return null;
  if (!GITHUB_OWNER_PATTERN.test(owner)) return null;
  const repo = repoSegment.endsWith('.git') ? repoSegment.slice(0, -4) : repoSegment;
  if (!GITHUB_REPO_PATTERN.test(repo) || repo === '.' || repo === '..') return null;

  // canonicalUrl は重複排除・キャッシュキー専用。GitHub の owner/repo は
  // 大文字小文字を区別しないため小文字化し、表記揺れを同一コンテンツとして扱う
  // (ref.owner / ref.repo / ref.url は投稿どおりの表記を保持する)
  const canonicalBase = `https://github.com/${owner.toLowerCase()}/${repo.toLowerCase()}`;
  const base = { provider: 'github' as const, url: originalUrl, owner, repo };
  if (segments.length === 2) {
    return {
      ...base,
      canonicalUrl: canonicalBase,
      kind: 'repo',
      number: null,
    };
  }
  if (segments.length === 4 && GITHUB_NUMBER_PATTERN.test(segments[3]!)) {
    const number = Number(segments[3]);
    if (segments[2] === 'issues') {
      return {
        ...base,
        canonicalUrl: `${canonicalBase}/issues/${number}`,
        kind: 'issue',
        number,
      };
    }
    if (segments[2] === 'pull') {
      return {
        ...base,
        canonicalUrl: `${canonicalBase}/pull/${number}`,
        kind: 'pull',
        number,
      };
    }
  }
  return null;
}

function parseSteamUrl(parsed: URL, host: string, originalUrl: string): ApiRef | null {
  if (host !== 'store.steampowered.com') return null;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments[0] !== 'app' || !segments[1] || !STEAM_APP_ID_PATTERN.test(segments[1])) {
    return null;
  }
  const appId = Number(segments[1]);
  return {
    provider: 'steam',
    url: originalUrl,
    canonicalUrl: `https://store.steampowered.com/app/${appId}/`,
    appId,
  };
}

function parseNicovideoUrl(parsed: URL, host: string, originalUrl: string): ApiRef | null {
  let videoId: string | null = null;
  if (host === 'www.nicovideo.jp' || host === 'nicovideo.jp') {
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments[0] === 'watch' && segments[1]) videoId = segments[1];
  } else if (host === 'nico.ms') {
    const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments[0]) videoId = segments[0];
  }
  if (!videoId || !NICOVIDEO_ID_PATTERN.test(videoId)) return null;
  return {
    provider: 'nicovideo',
    url: originalUrl,
    canonicalUrl: `https://www.nicovideo.jp/watch/${videoId}`,
    videoId,
  };
}

function parseBoothUrl(parsed: URL, host: string, originalUrl: string): ApiRef | null {
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  let itemIdSegment: string | undefined;
  if (host === 'booth.pm' || host === 'www.booth.pm') {
    // booth.pm/<locale>/items/<id> 形式。ロケール無しの booth.pm/items/<id> は
    // 実在しない (2026-12-21 実測で 404) ため対象にしない
    if (
      segments.length === 3 &&
      BOOTH_LOCALE_PATTERN.test(segments[0]!) &&
      segments[1] === 'items'
    ) {
      itemIdSegment = segments[2];
    }
  } else if (host.endsWith('.booth.pm')) {
    // <shop>.booth.pm/items/<id> 形式 (Booth が返す商品の正規 URL の形)
    if (segments.length === 2 && segments[0] === 'items') {
      itemIdSegment = segments[1];
    }
  }
  if (!itemIdSegment || !BOOTH_ITEM_ID_PATTERN.test(itemIdSegment)) return null;
  const itemId = Number(itemIdSegment);
  return {
    provider: 'booth',
    url: originalUrl,
    canonicalUrl: `https://booth.pm/ja/items/${itemId}`,
    itemId,
  };
}

function parsePixivUrl(parsed: URL, host: string, originalUrl: string): ApiRef | null {
  if (host !== 'www.pixiv.net' && host !== 'pixiv.net') return null;
  const segments = parsed.pathname.split('/').filter((segment) => segment.length > 0);
  let illustIdSegment: string | undefined;
  if (segments.length === 2 && segments[0] === 'artworks') {
    // pixiv.net/artworks/<id> 形式
    illustIdSegment = segments[1];
  } else if (
    segments.length === 3 &&
    PIXIV_LANGUAGE_PATTERN.test(segments[0]!) &&
    segments[1] === 'artworks'
  ) {
    // pixiv.net/<言語>/artworks/<id> 形式 (言語セグメントは正規化で落とす)
    illustIdSegment = segments[2];
  }
  if (!illustIdSegment || !PIXIV_ILLUST_ID_PATTERN.test(illustIdSegment)) return null;
  const illustId = Number(illustIdSegment);
  return {
    provider: 'pixiv',
    url: originalUrl,
    canonicalUrl: `https://www.pixiv.net/artworks/${illustId}`,
    illustId,
  };
}

export interface FetchApiOptions {
  fetchFn?: ApiFetchLike;
  timeoutMs?: number;
  now?: () => number;
}

export interface ApiFetchResponseLike {
  ok: boolean;
  status: number;
  body?: { cancel(): Promise<unknown> } | null;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type ApiFetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<ApiFetchResponseLike>;

interface GitHubCacheEntry {
  data: LinkEmbedData;
  expiresAt: number;
}

const githubCache = new Map<string, GitHubCacheEntry>();

export function resetApiProviderCache(): void {
  githubCache.clear();
}

/** 公開 API からコンテンツ情報を取得する。失敗はすべて null (fail-soft)。 */
export async function fetchApiData(
  ref: ApiRef,
  options: FetchApiOptions = {},
): Promise<LinkEmbedData | null> {
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as ApiFetchLike);
  const timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
  const now = options.now ?? Date.now;

  if (ref.provider === 'github') {
    const cached = readGitHubCache(ref.canonicalUrl, now());
    // キャッシュ済みデータの url は最初の取得時のもの。#issuecomment 等の違いで
    // 今回の投稿 URL と食い違うため、現在の ref の URL に差し替えて返す
    if (cached) return { ...cached, url: ref.url };
    const data = await fetchGitHub(ref, fetchFn, timeoutMs);
    if (data) writeGitHubCache(ref.canonicalUrl, data, now());
    return data;
  }
  if (ref.provider === 'steam') {
    return fetchSteam(ref, fetchFn, timeoutMs);
  }
  if (ref.provider === 'booth') {
    return fetchBooth(ref, fetchFn, timeoutMs);
  }
  if (ref.provider === 'pixiv') {
    return fetchPixiv(ref, fetchFn, timeoutMs);
  }
  return fetchNicovideo(ref, fetchFn, timeoutMs);
}

function readGitHubCache(canonicalUrl: string, now: number): LinkEmbedData | null {
  const entry = githubCache.get(canonicalUrl);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    githubCache.delete(canonicalUrl);
    return null;
  }
  return entry.data;
}

function writeGitHubCache(canonicalUrl: string, data: LinkEmbedData, now: number): void {
  // 肥大化防止に期限切れを間引いてから上限を守る
  for (const [key, entry] of githubCache) {
    if (entry.expiresAt <= now) githubCache.delete(key);
  }
  if (githubCache.size >= GITHUB_CACHE_MAX_ENTRIES) {
    const oldestKey = githubCache.keys().next().value;
    if (oldestKey !== undefined) githubCache.delete(oldestKey);
  }
  githubCache.set(canonicalUrl, { data, expiresAt: now + GITHUB_CACHE_TTL_MS });
}

const GITHUB_API_HEADERS: Record<string, string> = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'Herta-XEmbed',
  'X-GitHub-Api-Version': '2022-11-28',
};

async function fetchGitHub(
  ref: Extract<ApiRef, { provider: 'github' }>,
  fetchFn: ApiFetchLike,
  timeoutMs: number,
): Promise<LinkEmbedData | null> {
  const base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const apiUrl =
    ref.kind === 'repo'
      ? base
      : ref.kind === 'issue'
        ? `${base}/issues/${ref.number}`
        : `${base}/pulls/${ref.number}`;
  const payload = await fetchJson(fetchFn, apiUrl, timeoutMs, GITHUB_API_HEADERS);
  if (!payload) return null;
  if (ref.kind === 'repo') return normalizeGitHubRepo(payload, ref);
  if (ref.kind === 'issue') return normalizeGitHubIssue(payload, ref);
  return normalizeGitHubPull(payload, ref);
}

async function fetchSteam(
  ref: Extract<ApiRef, { provider: 'steam' }>,
  fetchFn: ApiFetchLike,
  timeoutMs: number,
): Promise<LinkEmbedData | null> {
  const apiUrl = `https://store.steampowered.com/api/appdetails?appids=${ref.appId}&cc=jp&l=japanese`;
  const payload = await fetchJson(fetchFn, apiUrl, timeoutMs);
  return payload ? normalizeSteamApp(payload, ref) : null;
}

async function fetchNicovideo(
  ref: Extract<ApiRef, { provider: 'nicovideo' }>,
  fetchFn: ApiFetchLike,
  timeoutMs: number,
): Promise<LinkEmbedData | null> {
  const apiUrl = `https://ext.nicovideo.jp/api/getthumbinfo/${encodeURIComponent(ref.videoId)}`;
  const xml = await fetchText(fetchFn, apiUrl, timeoutMs);
  return xml ? normalizeNicovideoThumb(xml, ref) : null;
}

async function fetchBooth(
  ref: Extract<ApiRef, { provider: 'booth' }>,
  fetchFn: ApiFetchLike,
  timeoutMs: number,
): Promise<LinkEmbedData | null> {
  // 主系: 非公式 JSON (価格・ショップ名まで構造化されている)
  const jsonUrl = `https://booth.pm/ja/items/${ref.itemId}.json`;
  const payload = await fetchJson(fetchFn, jsonUrl, timeoutMs);
  const fromJson = payload ? normalizeBoothItem(payload, ref) : null;
  if (fromJson) return fromJson;
  // フォールバック: 商品ページの OGP (価格・ショップ名は取れないため表示は最小限になる)
  const html = await fetchText(fetchFn, ref.canonicalUrl, timeoutMs);
  return html ? normalizeBoothOpenGraph(html, ref) : null;
}

// pixiv はブラウザ相当の User-Agent と作品ページの Referer が無いと
// Cloudflare に遮断されやすいため、取得リクエストには必ず付ける
const PIXIV_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function pixivRequestHeaders(ref: Extract<ApiRef, { provider: 'pixiv' }>): Record<string, string> {
  return {
    'User-Agent': PIXIV_USER_AGENT,
    Referer: ref.canonicalUrl,
  };
}

async function fetchPixiv(
  ref: Extract<ApiRef, { provider: 'pixiv' }>,
  fetchFn: ApiFetchLike,
  timeoutMs: number,
): Promise<LinkEmbedData | null> {
  // 主系: 非公式 ajax API (タイトル・作者・タグ・各種カウントまで構造化されている)
  const apiUrl = `https://www.pixiv.net/ajax/illust/${ref.illustId}`;
  const payload = await fetchJson(fetchFn, apiUrl, timeoutMs, pixivRequestHeaders(ref));
  const fromAjax = payload ? normalizePixivIllust(payload, ref) : null;
  if (fromAjax) return fromAjax;
  // フォールバック: 作品ページの OGP (カウント類は取れないため表示は最小限になる)
  const html = await fetchText(fetchFn, ref.canonicalUrl, timeoutMs, pixivRequestHeaders(ref));
  return html ? normalizePixivOpenGraph(html, ref) : null;
}

async function fetchJson(
  fetchFn: ApiFetchLike,
  url: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<unknown | null> {
  return fetchWithTimeout(fetchFn, url, timeoutMs, headers, (response) => response.json());
}

async function fetchText(
  fetchFn: ApiFetchLike,
  url: string,
  timeoutMs: number,
  headers?: Record<string, string>,
): Promise<string | null> {
  return fetchWithTimeout(fetchFn, url, timeoutMs, headers, (response) => response.text());
}

/**
 * ヘッダ到着だけでなく本文の読み取り完了までタイムアウトを維持する。
 * タイマーをヘッダ時点で解除すると、本文が止まったまま無制限にぶら下がり得る。
 * タイムアウト・デコード失敗はすべて null (fail-soft)。
 */
async function fetchWithTimeout<T>(
  fetchFn: ApiFetchLike,
  url: string,
  timeoutMs: number,
  headers: Record<string, string> | undefined,
  consume: (response: ApiFetchResponseLike) => Promise<T>,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      signal: controller.signal,
      ...(headers ? { headers } : {}),
    });
    if (!response.ok) {
      // 破棄する応答本文はキャンセルして接続リソースを解放する
      await cancelResponseBody(response);
      return null;
    }
    return await consume(response);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 読み捨てる応答本文をキャンセルする。失敗しても結果 (null) は変わらない。 */
async function cancelResponseBody(response: ApiFetchResponseLike): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // キャンセルできない応答でも処理は続行する
  }
}

type GitHubRef = Extract<ApiRef, { provider: 'github' }>;

export function normalizeGitHubRepo(payload: unknown, ref: GitHubRef): LinkEmbedData | null {
  if (!isRecord(payload)) return null;
  const fullName = toText(payload.full_name) ?? `${ref.owner}/${ref.repo}`;
  const owner = isRecord(payload.owner) ? payload.owner : null;
  const fields: DiscordEmbedField[] = [];
  const stars = toCount(payload.stargazers_count);
  if (stars !== null) fields.push({ name: '⭐ スター', value: formatNumber(stars), inline: true });
  const forks = toCount(payload.forks_count);
  if (forks !== null)
    fields.push({ name: '🍴 フォーク', value: formatNumber(forks), inline: true });
  const language = toText(payload.language);
  if (language) fields.push({ name: '言語', value: language, inline: true });
  return {
    provider: 'github',
    url: ref.url,
    title: fullName,
    description: toText(payload.description),
    authorName: owner ? toText(owner.login) : null,
    authorUrl: owner ? toText(owner.html_url) : null,
    authorIconUrl: owner ? toText(owner.avatar_url) : null,
    thumbnailUrl: null,
    fields,
    providerName: API_PROVIDER_NAMES.github,
    timestamp: null,
  };
}

export function normalizeGitHubIssue(payload: unknown, ref: GitHubRef): LinkEmbedData | null {
  if (!isRecord(payload)) return null;
  const title = toText(payload.title);
  if (!title) return null;
  // issues エンドポイントは PR も返す。/issues/ の URL で開かれた場合はそのまま Issue として扱う
  const user = isRecord(payload.user) ? payload.user : null;
  const fields: DiscordEmbedField[] = [
    {
      name: '状態',
      value: payload.state === 'open' ? '🟢 Open' : '🔴 Closed',
      inline: true,
    },
  ];
  const comments = toCount(payload.comments);
  if (comments !== null && comments > 0) {
    fields.push({ name: '💬 コメント', value: formatNumber(comments), inline: true });
  }
  return {
    provider: 'github',
    url: ref.url,
    title: `#${ref.number} ${title}`,
    description: excerptBody(payload.body),
    authorName: user ? toText(user.login) : null,
    authorUrl: user ? toText(user.html_url) : null,
    authorIconUrl: user ? toText(user.avatar_url) : null,
    thumbnailUrl: null,
    fields,
    providerName: API_PROVIDER_NAMES.github,
    timestamp: toText(payload.created_at),
  };
}

export function normalizeGitHubPull(payload: unknown, ref: GitHubRef): LinkEmbedData | null {
  if (!isRecord(payload)) return null;
  const title = toText(payload.title);
  if (!title) return null;
  const user = isRecord(payload.user) ? payload.user : null;
  const stateText = toText(payload.merged_at)
    ? '🟣 Merged'
    : payload.state === 'open'
      ? payload.draft === true
        ? '⚪ Draft'
        : '🟢 Open'
      : '🔴 Closed';
  const fields: DiscordEmbedField[] = [{ name: '状態', value: stateText, inline: true }];
  const additions = toCount(payload.additions);
  const deletions = toCount(payload.deletions);
  if (additions !== null && deletions !== null) {
    fields.push({
      name: '変更行',
      value: `+${formatNumber(additions)} / -${formatNumber(deletions)}`,
      inline: true,
    });
  }
  const changedFiles = toCount(payload.changed_files);
  if (changedFiles !== null) {
    fields.push({ name: '変更ファイル', value: formatNumber(changedFiles), inline: true });
  }
  return {
    provider: 'github',
    url: ref.url,
    title: `#${ref.number} ${title}`,
    description: excerptBody(payload.body),
    authorName: user ? toText(user.login) : null,
    authorUrl: user ? toText(user.html_url) : null,
    authorIconUrl: user ? toText(user.avatar_url) : null,
    thumbnailUrl: null,
    fields,
    providerName: API_PROVIDER_NAMES.github,
    timestamp: toText(payload.created_at),
  };
}

export function normalizeSteamApp(
  payload: unknown,
  ref: Extract<ApiRef, { provider: 'steam' }>,
): LinkEmbedData | null {
  if (!isRecord(payload)) return null;
  const entry = payload[String(ref.appId)];
  if (!isRecord(entry) || entry.success !== true || !isRecord(entry.data)) return null;
  const data = entry.data;
  const name = toText(data.name);
  if (!name) return null;

  const fields: DiscordEmbedField[] = [];
  const priceField = buildSteamPriceField(data);
  if (priceField) fields.push(priceField);
  const releaseDate = isRecord(data.release_date) ? toText(data.release_date.date) : null;
  if (releaseDate) fields.push({ name: '発売日', value: releaseDate, inline: true });
  const genres = toTextList(data.genres, 'description').slice(0, 3);
  if (genres.length > 0) fields.push({ name: 'ジャンル', value: genres.join(' / '), inline: true });
  const developers = toTextList(data.developers).slice(0, 2);
  if (developers.length > 0) {
    fields.push({ name: '開発元', value: developers.join(' / '), inline: true });
  }

  return {
    provider: 'steam',
    url: ref.url,
    title: name,
    description: excerptBody(stripHtml(toText(data.short_description) ?? '')) || null,
    authorName: null,
    authorUrl: null,
    authorIconUrl: null,
    thumbnailUrl: toText(data.header_image),
    fields,
    providerName: API_PROVIDER_NAMES.steam,
    timestamp: null,
  };
}

function buildSteamPriceField(data: Record<string, unknown>): DiscordEmbedField | null {
  if (data.is_free === true) return { name: '価格', value: '無料', inline: true };
  const price = isRecord(data.price_overview) ? data.price_overview : null;
  const finalFormatted = price ? toText(price.final_formatted) : null;
  if (!finalFormatted) return null;
  const discount = price ? toCount(price.discount_percent) : null;
  return {
    name: '価格',
    value:
      discount !== null && discount > 0 ? `${finalFormatted} (${discount}% OFF)` : finalFormatted,
    inline: true,
  };
}

export function normalizeNicovideoThumb(
  xml: string,
  ref: Extract<ApiRef, { provider: 'nicovideo' }>,
): LinkEmbedData | null {
  if (!xml.includes('status="ok"')) return null;
  const title = extractXmlTagValue(xml, 'title');
  const thumbnailUrl = extractXmlTagValue(xml, 'thumbnail_url');
  if (!title && !thumbnailUrl) return null;

  const fields: DiscordEmbedField[] = [];
  const views = toCount(extractXmlTagValue(xml, 'view_counter'));
  if (views !== null) fields.push({ name: '▶ 再生数', value: formatNumber(views), inline: true });
  const comments = toCount(extractXmlTagValue(xml, 'comment_num'));
  if (comments !== null) {
    fields.push({ name: '💬 コメント', value: formatNumber(comments), inline: true });
  }
  const length = extractXmlTagValue(xml, 'length');
  if (length) fields.push({ name: '長さ', value: length, inline: true });

  const userId = extractXmlTagValue(xml, 'user_id');
  return {
    provider: 'nicovideo',
    url: ref.url,
    title,
    description: excerptBody(extractXmlTagValue(xml, 'description')),
    authorName: extractXmlTagValue(xml, 'user_nickname'),
    authorUrl: userId ? `https://www.nicovideo.jp/user/${userId}` : null,
    authorIconUrl: extractXmlTagValue(xml, 'user_icon_url'),
    thumbnailUrl,
    fields,
    providerName: API_PROVIDER_NAMES.nicovideo,
    timestamp: extractXmlTagValue(xml, 'first_retrieve'),
  };
}

type BoothRef = Extract<ApiRef, { provider: 'booth' }>;

/**
 * Booth 非公式 JSON を正規化する (2026-12-21 実測形式)。
 * 価格は `price` が "¥ 1,200" のような整形済み文字列で返るため、そのまま表示する
 * (バリエーションで価格が異なる場合は Booth 側が範囲表記等を返す)。
 */
export function normalizeBoothItem(payload: unknown, ref: BoothRef): LinkEmbedData | null {
  if (!isRecord(payload)) return null;
  const name = toText(payload.name);
  if (!name) return null;
  const shop = isRecord(payload.shop) ? payload.shop : null;

  const fields: DiscordEmbedField[] = [];
  const price = toText(payload.price);
  if (price) fields.push({ name: '価格', value: price, inline: true });
  if (payload.is_sold_out === true) {
    fields.push({ name: '状態', value: '売り切れ', inline: true });
  } else if (payload.is_end_of_sale === true) {
    fields.push({ name: '状態', value: '販売終了', inline: true });
  }
  const category = isRecord(payload.category) ? toText(payload.category.name) : null;
  if (category) fields.push({ name: 'カテゴリ', value: category, inline: true });
  const wishCount = toCount(payload.wish_lists_count);
  if (wishCount !== null && wishCount > 0) {
    fields.push({ name: '♥ ほしいもの', value: formatNumber(wishCount), inline: true });
  }

  return {
    provider: 'booth',
    url: ref.url,
    title: name,
    description: excerptBody(payload.description),
    authorName: shop ? toText(shop.name) : null,
    authorUrl: shop ? toText(shop.url) : null,
    authorIconUrl: shop ? toText(shop.thumbnail_url) : null,
    thumbnailUrl: firstBoothImageUrl(payload.images),
    fields,
    providerName: API_PROVIDER_NAMES.booth,
    timestamp: toText(payload.published_at),
  };
}

function firstBoothImageUrl(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  for (const image of images) {
    if (!isRecord(image)) continue;
    const url = toText(image.original) ?? toText(image.resized);
    if (url) return url;
  }
  return null;
}

/**
 * Booth 商品ページの OGP から最小限の表示を作る (JSON フォールバック用)。
 * og:title は「商品名 - ショップ名 - BOOTH」の形のため、末尾の " - BOOTH" を取り除く。
 */
export function normalizeBoothOpenGraph(html: string, ref: BoothRef): LinkEmbedData | null {
  const og = parseOpenGraphTags(html);
  const rawTitle = og.get('og:title') ?? null;
  const title = rawTitle ? rawTitle.replace(/\s+-\s+BOOTH$/, '') || rawTitle : null;
  const thumbnailUrl = og.get('og:image') ?? null;
  if (!title && !thumbnailUrl) return null;
  return {
    provider: 'booth',
    url: ref.url,
    title,
    description: excerptBody(og.get('og:description')),
    authorName: null,
    authorUrl: null,
    authorIconUrl: null,
    thumbnailUrl,
    fields: [],
    providerName: API_PROVIDER_NAMES.booth,
    timestamp: null,
  };
}

type PixivRef = Extract<ApiRef, { provider: 'pixiv' }>;

/**
 * Pixiv ajax API の応答を正規化する (2026-12-24 実測形式)。
 * サムネイルは i.pximg.net の画像 URL ではなく、作品ページの og:image にも使われる
 * 公式の埋め込み用画像 (embed.pixiv.net/artwork.php) を使う。pximg の画像は
 * Referer が無いと 403 になり、Discord 側の取得でも表示できないため。
 * 年齢制限作品など未ログインで取得できない作品は error=true や本文欠落になり、
 * その場合は null を返して OGP フォールバック (または fail-soft) に委ねる。
 */
export function normalizePixivIllust(payload: unknown, ref: PixivRef): LinkEmbedData | null {
  if (!isRecord(payload) || payload.error === true) return null;
  const body = isRecord(payload.body) ? payload.body : null;
  if (!body) return null;
  const title = toText(body.illustTitle) ?? toText(body.title);
  if (!title) return null;

  const fields: DiscordEmbedField[] = [];
  const bookmarks = toCount(body.bookmarkCount);
  if (bookmarks !== null) {
    fields.push({ name: '♥ ブックマーク', value: formatNumber(bookmarks), inline: true });
  }
  const views = toCount(body.viewCount);
  if (views !== null) {
    fields.push({ name: '👁 閲覧数', value: formatNumber(views), inline: true });
  }
  const pageCount = toCount(body.pageCount);
  if (pageCount !== null && pageCount > 1) {
    fields.push({ name: 'ページ数', value: `${pageCount}ページ`, inline: true });
  }
  const tags = extractPixivTagNames(body.tags).slice(0, 6);
  if (tags.length > 0) fields.push({ name: 'タグ', value: tags.join(' / '), inline: false });

  const userId = toText(body.userId);
  return {
    provider: 'pixiv',
    url: ref.url,
    title,
    description:
      excerptBody(stripHtml(toText(body.illustComment) ?? toText(body.description) ?? '')) || null,
    authorName: toText(body.userName),
    authorUrl: userId ? `https://www.pixiv.net/users/${userId}` : null,
    authorIconUrl: null,
    thumbnailUrl: `https://embed.pixiv.net/artwork.php?illust_id=${ref.illustId}`,
    fields,
    providerName: API_PROVIDER_NAMES.pixiv,
    timestamp: toText(body.createDate),
  };
}

/** ajax 応答の tags は { tags: [{ tag: '...' }, ...] } の入れ子形式 */
function extractPixivTagNames(tags: unknown): string[] {
  if (!isRecord(tags) || !Array.isArray(tags.tags)) return [];
  const names: string[] = [];
  for (const entry of tags.tags) {
    const name = isRecord(entry) ? toText(entry.tag) : null;
    if (name) names.push(name);
  }
  return names;
}

/**
 * Pixiv 作品ページの OGP から最小限の表示を作る (ajax フォールバック用)。
 * og:title は「#タグ タイトル - 作者のイラスト - pixiv」の形のため、
 * 末尾の " - pixiv" だけを取り除く (タイトル部分の切り分けはしない)。
 */
export function normalizePixivOpenGraph(html: string, ref: PixivRef): LinkEmbedData | null {
  const og = parseOpenGraphTags(html);
  const rawTitle = og.get('og:title') ?? null;
  const title = rawTitle ? rawTitle.replace(/\s+-\s+pixiv$/, '') || rawTitle : null;
  const thumbnailUrl = og.get('og:image') ?? null;
  if (!title && !thumbnailUrl) return null;
  return {
    provider: 'pixiv',
    url: ref.url,
    title,
    description: excerptBody(og.get('og:description')),
    authorName: null,
    authorUrl: null,
    authorIconUrl: null,
    thumbnailUrl,
    fields: [],
    providerName: API_PROVIDER_NAMES.pixiv,
    timestamp: null,
  };
}

/**
 * HTML から Open Graph の meta タグ (property="og:..." / content="...") を取り出す。
 * meta タグの走査と属性パースはすべて indexOf ベースの線形処理にし、
 * 正規表現の多項式バックトラッキング (CodeQL js/polynomial-redos) を避ける。
 */
export function parseOpenGraphTags(html: string): Map<string, string> {
  const result = new Map<string, string>();
  let cursor = 0;
  while (cursor < html.length) {
    const tagStart = indexOfAsciiCaseInsensitive(html, '<meta', cursor);
    if (tagStart < 0) break;
    const tagEnd = html.indexOf('>', tagStart);
    if (tagEnd < 0) break;
    const attributes = parseTagAttributes(html.slice(tagStart, tagEnd + 1));
    const property = attributes.get('property') ?? attributes.get('name');
    const content = attributes.get('content');
    if (property && content && property.startsWith('og:') && !result.has(property)) {
      result.set(property, decodeXmlEntities(content));
    }
    cursor = tagEnd + 1;
  }
  return result;
}

/** タグ内の key="value" / key='value' 属性を線形に読み取る */
function parseTagAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let index = 0;
  while (index < tag.length) {
    // 属性名の開始位置まで読み飛ばす
    while (index < tag.length && !isAttributeNameChar(tag[index]!)) index += 1;
    if (index >= tag.length) break;
    const nameStart = index;
    while (index < tag.length && isAttributeNameChar(tag[index]!)) index += 1;
    const name = tag.slice(nameStart, index).toLowerCase();
    while (index < tag.length && isSpaceChar(tag[index]!)) index += 1;
    if (tag[index] !== '=') continue;
    index += 1;
    while (index < tag.length && isSpaceChar(tag[index]!)) index += 1;
    const quote = tag[index];
    if (quote !== '"' && quote !== "'") continue;
    index += 1;
    const valueStart = index;
    const valueEnd = tag.indexOf(quote, valueStart);
    if (valueEnd < 0) break;
    if (!attributes.has(name)) attributes.set(name, tag.slice(valueStart, valueEnd));
    index = valueEnd + 1;
  }
  return attributes;
}

function isAttributeNameChar(char: string): boolean {
  return (
    (char >= 'a' && char <= 'z') ||
    (char >= 'A' && char <= 'Z') ||
    (char >= '0' && char <= '9') ||
    char === '-' ||
    char === '_' ||
    char === ':' ||
    char === '.'
  );
}

function isSpaceChar(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f';
}

/** ASCII の needle を大文字小文字を無視して探す (対象は '<meta' のみ) */
function indexOfAsciiCaseInsensitive(haystack: string, needle: string, fromIndex: number): number {
  const lastStart = haystack.length - needle.length;
  for (let i = Math.max(fromIndex, 0); i <= lastStart; i += 1) {
    let matched = true;
    for (let j = 0; j < needle.length; j += 1) {
      const code = haystack.charCodeAt(i + j);
      const lower = code >= 65 && code <= 90 ? code + 32 : code;
      if (lower !== needle.charCodeAt(j)) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

/** 公開 API の展開 Embed を組み立てる (ある要素だけ表示する)。 */
export function buildApiEmbed(data: LinkEmbedData): DiscordEmbedPayload {
  const title = data.title ? truncate(data.title, MAX_TITLE_LENGTH) : null;
  const description = data.description ? truncate(data.description, MAX_DESCRIPTION_LENGTH) : null;
  const authorName = data.authorName ? truncate(data.authorName, MAX_AUTHOR_NAME_LENGTH) : null;
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(authorName
      ? {
          author: {
            name: authorName,
            url: data.authorUrl ?? data.url,
            ...(data.authorIconUrl ? { icon_url: data.authorIconUrl } : {}),
          },
        }
      : {}),
    url: data.url,
    color: API_PROVIDER_COLORS[data.provider],
    ...(data.thumbnailUrl ? { image: { url: data.thumbnailUrl } } : {}),
    ...(data.fields.length > 0 ? { fields: data.fields } : {}),
    footer: { text: data.providerName },
    ...(data.timestamp ? { timestamp: data.timestamp } : {}),
  };
}

const MAX_TITLE_LENGTH = 256;
const MAX_DESCRIPTION_LENGTH = 350;
const MAX_AUTHOR_NAME_LENGTH = 256;

/** 本文 (Issue/PR の body や説明文) を Embed 用に短く抜粋する */
function excerptBody(value: unknown): string | null {
  const text = toText(value);
  if (!text) return null;
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > 0 ? collapsed : null;
}

/**
 * Steam の short_description 等に混ざる HTML タグを取り除く。
 * 正規表現 (/<[^>]*>/g) だと、'>' を含まない '<' の長い繰り返しに対して
 * 開始位置ごとに再走査する多項式バックトラッキングになる (CodeQL
 * js/polynomial-redos)。'<' から次の '>' までをタグとして読み飛ばす
 * 線形走査に置き換える (タグ部分は正規表現版と同じく半角スペース1つに置換)。
 */
export function stripHtml(value: string): string {
  let result = '';
  let index = 0;
  while (index < value.length) {
    if (value[index] === '<') {
      const close = value.indexOf('>', index + 1);
      if (close >= 0) {
        result += ' ';
        index = close + 1;
        continue;
      }
      // 以降に '>' がもう無いので残りはタグにならない。ここで打ち切らないと
      // '<' ごとに末尾まで再走査して二乗時間になる。
      result += value.slice(index);
      break;
    }
    result += value[index]!;
    index += 1;
  }
  return result;
}

/**
 * getthumbinfo の XML から単一タグの値を取り出す。
 * 対象タグは属性を持たない単純な要素だけなので、開始/終了タグの位置検索で線形に処理する。
 */
function extractXmlTagValue(xml: string, tag: string): string | null {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const start = xml.indexOf(open);
  if (start < 0) return null;
  const contentStart = start + open.length;
  const end = xml.indexOf(close, contentStart);
  if (end < 0) return null;
  let content = xml.slice(contentStart, end);
  if (content.startsWith('<![CDATA[') && content.endsWith(']]>')) {
    content = content.slice('<![CDATA['.length, -']]>'.length);
  }
  const decoded = decodeXmlEntities(content).trim();
  return decoded.length > 0 ? decoded : null;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function safeFromCodePoint(codePoint: number): string {
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return '';
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return '';
  }
}

// extract.ts / oembed.ts と同じ理由 (CodeQL polynomial-redos 回避) で末尾句読点を線形に削る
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

function formatNumber(value: number): string {
  return value.toLocaleString('en-US');
}

function toText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function toCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

function toTextList(value: unknown, key?: string): string[] {
  if (!Array.isArray(value)) return [];
  const texts: string[] = [];
  for (const item of value) {
    const text = key ? (isRecord(item) ? toText(item[key]) : null) : toText(item);
    if (text) texts.push(text);
  }
  return texts;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
