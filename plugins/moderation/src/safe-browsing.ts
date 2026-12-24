import { createHash } from 'node:crypto';
import type { ModerationConfig } from './config.js';
import {
  isExempt,
  type AutomaticModerationFinding,
  type AutomaticModerationMessageSnapshot,
} from './detection.js';

/**
 * Google Safe Browsing API v4 による悪性 URL 照合。
 *
 * API キーは env `SAFE_BROWSING_API_KEY` から読む（ivrm-web 側の申し送り
 * SSM `/ivrm/api/safe-browsing-api-key` に対応する Herta 側の受け口）。
 * キー未設定の間はクライアント自体を生成せず、URL 検知だけ inert になる。
 * 照合の失敗（タイムアウト・HTTP エラー・quota 超過等）は全て「検知なし」
 * として扱い、呼び出し側で処置を行わない fail-soft 設計とする。
 */
export const SAFE_BROWSING_API_KEY_ENV = 'SAFE_BROWSING_API_KEY';

export const SAFE_BROWSING_THREAT_TYPES = [
  'MALWARE',
  'SOCIAL_ENGINEERING',
  'UNWANTED_SOFTWARE',
  'POTENTIALLY_HARMFUL_APPLICATION',
] as const;

export type SafeBrowsingThreatType = (typeof SAFE_BROWSING_THREAT_TYPES)[number];

export interface SafeBrowsingThreatMatch {
  url: string;
  threatType: string;
}

export interface SafeBrowsingClient {
  findThreatMatches(urls: readonly string[]): Promise<SafeBrowsingThreatMatch[]>;
}

export interface SafeBrowsingFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface SafeBrowsingFetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type SafeBrowsingFetch = (
  url: string,
  init: SafeBrowsingFetchInit,
) => Promise<SafeBrowsingFetchResponse>;

export interface SafeBrowsingClientOptions {
  apiKey: string;
  fetchFn?: SafeBrowsingFetch;
  timeoutMs?: number;
  cacheTtlMs?: number;
  now?: () => number;
  clientVersion?: string;
}

export const SAFE_BROWSING_API_ENDPOINT =
  'https://safebrowsing.googleapis.com/v4/threatMatches:find';
export const DEFAULT_SAFE_BROWSING_TIMEOUT_MS = 3_000;
export const DEFAULT_SAFE_BROWSING_CACHE_TTL_MS = 5 * 60 * 1000;
export const MAX_SAFE_BROWSING_URLS_PER_MESSAGE = 10;
export const MAX_SAFE_BROWSING_CACHE_ENTRIES = 1_000;

const URL_SCHEMES = ['https://', 'http://'] as const;
const URL_TERMINATOR_CHARS = '<>"\'`()[]{}|';
const TRAILING_PUNCTUATION_CHARS = '.,;:!?、。）」』】';

interface CacheEntry {
  matches: SafeBrowsingThreatMatch[];
  expiresAt: number;
}

export class SafeBrowsingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SafeBrowsingError';
  }
}

function isUrlTerminator(char: string): boolean {
  // 空白（ASCII 制御・半角・全角）と、URL を囲む/区切る記号で URL を終端する。
  return (
    char <= ' ' || char === '\u00a0' || char === '\u3000' || URL_TERMINATOR_CHARS.includes(char)
  );
}

function stripTrailingPunctuation(candidate: string): string {
  let end = candidate.length;
  while (end > 0 && TRAILING_PUNCTUATION_CHARS.includes(candidate[end - 1] as string)) {
    end -= 1;
  }
  return candidate.slice(0, end);
}

/**
 * URL 抽出は正規表現を使わず線形スキャンで行う。
 * 制御不能な本文に対する多項式時間の正規表現マッチ（CodeQL:
 * Polynomial regular expression used on uncontrolled data）を避けるため、
 * スキームの前方検索と終端文字までの走査はいずれも入力長に対して線形に収まる。
 */
export function extractUrls(content: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  let searchFrom = 0;
  while (searchFrom < content.length) {
    let schemeIndex = -1;
    let schemeLength = 0;
    for (let index = searchFrom; index < content.length; index += 1) {
      const head = content.slice(index, index + 8).toLowerCase();
      const matched = URL_SCHEMES.find((scheme) => head.startsWith(scheme));
      if (matched) {
        schemeIndex = index;
        schemeLength = matched.length;
        break;
      }
    }
    if (schemeIndex === -1) break;

    let end = schemeIndex + schemeLength;
    while (end < content.length && !isUrlTerminator(content[end] as string)) {
      end += 1;
    }
    searchFrom = Math.max(end, schemeIndex + schemeLength);

    const candidate = stripTrailingPunctuation(content.slice(schemeIndex, end));
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (!parsed.hostname.includes('.')) continue;
    } catch {
      continue;
    }
    if (!seen.has(candidate)) {
      seen.add(candidate);
      urls.push(candidate);
    }
    if (urls.length >= MAX_SAFE_BROWSING_URLS_PER_MESSAGE) break;
  }
  return urls;
}

export function hashSafeBrowsingUrl(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

export function safeBrowsingUrlDomain(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

export function resolveSafeBrowsingApiKey(env: Record<string, string | undefined>): string | null {
  const value = env[SAFE_BROWSING_API_KEY_ENV]?.trim();
  return value ? value : null;
}

export function createSafeBrowsingClient(
  options: SafeBrowsingClientOptions,
): SafeBrowsingClient | null {
  const apiKey = options.apiKey.trim();
  if (!apiKey) return null;
  const fetchFn = options.fetchFn ?? defaultFetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SAFE_BROWSING_TIMEOUT_MS;
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_SAFE_BROWSING_CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const clientVersion = options.clientVersion ?? '2.6.0';
  const cache = new Map<string, CacheEntry>();

  return {
    async findThreatMatches(urls) {
      const uniqueUrls = [...new Set(urls)].slice(0, MAX_SAFE_BROWSING_URLS_PER_MESSAGE);
      if (uniqueUrls.length === 0) return [];

      const matches: SafeBrowsingThreatMatch[] = [];
      const uncached: string[] = [];
      const currentTime = now();
      for (const url of uniqueUrls) {
        const entry = cache.get(url);
        if (entry && entry.expiresAt > currentTime) {
          matches.push(...entry.matches);
        } else {
          if (entry) cache.delete(url);
          uncached.push(url);
        }
      }
      if (uncached.length === 0) return matches;

      const remoteMatches = await requestThreatMatches(
        fetchFn,
        apiKey,
        uncached,
        timeoutMs,
        clientVersion,
      );
      const expiresAt = now() + cacheTtlMs;
      for (const url of uncached) {
        const urlMatches = remoteMatches.filter((match) => match.url === url);
        cache.set(url, { matches: urlMatches, expiresAt });
        matches.push(...urlMatches);
      }
      pruneCache(cache, now());
      return matches;
    },
  };
}

export function createSafeBrowsingClientFromEnv(
  env: Record<string, string | undefined> = process.env,
  options: Omit<SafeBrowsingClientOptions, 'apiKey'> = {},
): SafeBrowsingClient | null {
  const apiKey = resolveSafeBrowsingApiKey(env);
  if (!apiKey) return null;
  return createSafeBrowsingClient({ ...options, apiKey });
}

export interface EvaluateSafeBrowsingInput {
  message: AutomaticModerationMessageSnapshot;
  config: ModerationConfig;
  client: SafeBrowsingClient | null;
  onError?: (error: unknown) => void;
}

/**
 * Safe Browsing 検知の本体。同期検知（AutomaticModerationDetector.evaluate）と
 * 同じ門番（本文長・除外）を適用し、条件を満たさない場合は API を呼ばない。
 * いかなる失敗も finding なしとして返し、例外は呼び出し側へ伝播しない。
 */
export async function evaluateSafeBrowsingFindings(
  input: EvaluateSafeBrowsingInput,
): Promise<AutomaticModerationFinding[]> {
  const { message, config, client } = input;
  if (!config.autoSafeBrowsingEnabled) return [];
  if (!client) return [];
  if (!message.content || message.content.length > config.autoMaxMessageLength) return [];
  if (isExempt(message, config)) return [];

  const urls = extractUrls(message.content);
  if (urls.length === 0) return [];

  let matches: SafeBrowsingThreatMatch[];
  try {
    matches = await client.findThreatMatches(urls);
  } catch (error) {
    input.onError?.(error);
    return [];
  }
  if (matches.length === 0) return [];

  const maliciousUrls = [...new Set(matches.map((match) => match.url))];
  return [
    {
      kind: 'url_malicious',
      messageLength: message.content.length,
      observedCount: maliciousUrls.length,
    },
  ];
}

async function requestThreatMatches(
  fetchFn: SafeBrowsingFetch,
  apiKey: string,
  urls: string[],
  timeoutMs: number,
  clientVersion: string,
): Promise<SafeBrowsingThreatMatch[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: SafeBrowsingFetchResponse;
  try {
    response = await fetchFn(`${SAFE_BROWSING_API_ENDPOINT}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client: { clientId: 'herta-moderation', clientVersion },
        threatInfo: {
          threatTypes: [...SAFE_BROWSING_THREAT_TYPES],
          platformTypes: ['ANY_PLATFORM'],
          threatEntryTypes: ['URL'],
          threatEntries: urls.map((url) => ({ url })),
        },
      }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new SafeBrowsingError(
      error instanceof Error
        ? `Safe Browsing照合に失敗しました: ${error.name}`
        : 'Safe Browsing照合に失敗しました',
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new SafeBrowsingError(`Safe Browsing照合がHTTP ${response.status}で失敗しました`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new SafeBrowsingError('Safe Browsing照合の応答を解釈できませんでした');
  }
  if (!isRecord(payload)) return [];
  const rawMatches = payload.matches;
  if (!Array.isArray(rawMatches)) return [];

  const matches: SafeBrowsingThreatMatch[] = [];
  for (const raw of rawMatches) {
    if (!isRecord(raw)) continue;
    const threat = isRecord(raw.threat) ? raw.threat : null;
    const url = threat && typeof threat.url === 'string' ? threat.url : null;
    const threatType = typeof raw.threatType === 'string' ? raw.threatType : null;
    if (!url || !threatType) continue;
    if (!urls.includes(url)) continue;
    matches.push({ url, threatType });
  }
  return matches;
}

function pruneCache(cache: Map<string, CacheEntry>, currentTime: number): void {
  for (const [url, entry] of cache) {
    if (entry.expiresAt <= currentTime) cache.delete(url);
  }
  while (cache.size > MAX_SAFE_BROWSING_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    cache.delete(oldestKey);
  }
}

const defaultFetch: SafeBrowsingFetch = async (url, init) => {
  const impl = (globalThis as { fetch?: unknown }).fetch;
  if (typeof impl !== 'function') {
    throw new SafeBrowsingError('fetchが利用できない実行環境です');
  }
  const response = (await (
    impl as (target: string, init: SafeBrowsingFetchInit) => Promise<SafeBrowsingFetchResponse>
  )(url, init)) as SafeBrowsingFetchResponse;
  return response;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
