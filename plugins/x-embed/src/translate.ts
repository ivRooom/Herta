/**
 * 認証不要の翻訳手段として translate.googleapis.com の無料エンドポイント (gtx) を使う。
 * 非公式エンドポイントのため、失敗はすべて null (fail-soft) とし、展開本体には影響させない。
 */

export interface TranslateResult {
  translatedText: string;
  /** 検出された原文の言語コード (例: 'en')。不明なら null */
  detectedLanguage: string | null;
}

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  body?: { cancel(): Promise<unknown> } | null;
  json(): Promise<unknown>;
}

export type HttpFetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<HttpResponseLike>;

export interface TranslateOptions {
  fetchFn?: HttpFetchLike;
  timeoutMs?: number;
  targetLanguage?: string;
}

export const DEFAULT_TRANSLATE_TIMEOUT_MS = 10000;
const TRANSLATE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/** targetLanguage (既定 'ja') へ翻訳する。応答形式が想定と違う場合も null を返す。 */
export async function translateText(
  text: string,
  options: TranslateOptions = {},
): Promise<TranslateResult | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fetchFn = options.fetchFn ?? (globalThis.fetch as HttpFetchLike);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TRANSLATE_TIMEOUT_MS;
  const target = options.targetLanguage ?? 'ja';
  const params = new URLSearchParams({
    client: 'gtx',
    sl: 'auto',
    tl: target,
    dt: 't',
    q: trimmed,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(`${TRANSLATE_ENDPOINT}?${params.toString()}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      // 破棄する応答本文はキャンセルして接続リソースを解放する
      try {
        await response.body?.cancel();
      } catch {
        // キャンセル失敗でも失敗結果は変わらない
      }
      return null;
    }
    return parseTranslateResponse(await response.json());
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * gtx 応答: [ [ [訳文, 原文, ...], ... ], null, 検出言語, ... ] (2026-12-19 実測)。
 * 訳文セグメントを連結して返す。
 */
export function parseTranslateResponse(payload: unknown): TranslateResult | null {
  if (!Array.isArray(payload)) return null;
  const segments = payload[0];
  if (!Array.isArray(segments)) return null;
  const parts: string[] = [];
  for (const segment of segments) {
    if (!Array.isArray(segment)) continue;
    const translated = segment[0];
    if (typeof translated === 'string') parts.push(translated);
  }
  const translatedText = parts.join('').trim();
  if (!translatedText) return null;
  const detected = payload[2];
  return {
    translatedText,
    detectedLanguage: typeof detected === 'string' && detected.length > 0 ? detected : null,
  };
}

/** 言語コードが日本語かどうか (ja / ja-JP 等) */
export function isJapaneseLanguage(language: string | null | undefined): boolean {
  if (!language) return false;
  return language.toLowerCase().split('-')[0] === 'ja';
}
