import type { TweetMedia } from './service.js';

/**
 * Discord の添付上限。非ブースト Guild の標準上限 25MB を安全側として使う。
 * (上限は Guild のブースト段階で変わるが、プラグインからは判別できないため固定とする)
 */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 20000;

export interface BinaryResponseBodyLike {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(): Promise<unknown>;
  };
  cancel(): Promise<unknown>;
}

export interface BinaryResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  body?: BinaryResponseBodyLike | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type BinaryFetchLike = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<BinaryResponseLike>;

export interface DownloadedMediaFile {
  attachment: Uint8Array;
  name: string;
  sizeBytes: number;
}

export type DownloadMediaResult =
  { status: 'ok'; file: DownloadedMediaFile } | { status: 'too-large' } | { status: 'unavailable' };

export interface DownloadMediaOptions {
  fetchFn?: BinaryFetchLike;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * 添付に使う候補 URL を優先順に返す。
 * サイズが判明している候補は上限に収まる最大のものを先にし、
 * サイズ不明の候補は最後に回す (ダウンロード後に実測で判定する)。
 */
export function pickMediaCandidates(media: TweetMedia, maxBytes: number): string[] {
  const byUrl = new Map<string, number | null>();
  const consider = (url: string | null, sizeBytes: number | null) => {
    if (!url) return;
    const stored = byUrl.get(url);
    if (stored === undefined) {
      byUrl.set(url, sizeBytes);
    } else if (stored === null && sizeBytes !== null) {
      // 同一URLの後続候補がサイズを持っていれば引き継ぐ (重複は1件に保つ)
      byUrl.set(url, sizeBytes);
    }
  };
  consider(media.fileUrl, media.fileSizeBytes);
  for (const rendition of media.renditions) consider(rendition.url, rendition.sizeBytes);

  const entries = [...byUrl.entries()].map(([url, sizeBytes]) => ({ url, sizeBytes }));
  const fits = entries
    .filter((entry) => entry.sizeBytes !== null && entry.sizeBytes <= maxBytes)
    .sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  const unknown = entries.filter((entry) => entry.sizeBytes === null);
  return [...fits, ...unknown].map((entry) => entry.url);
}

/** サイズが判明している候補がすべて上限超なら、ダウンロードせず 'too-large' を返す。 */
export function isKnownTooLarge(media: TweetMedia, maxBytes: number): boolean {
  const sizes: number[] = [];
  if (media.fileSizeBytes !== null) sizes.push(media.fileSizeBytes);
  for (const rendition of media.renditions) {
    if (rendition.sizeBytes !== null) sizes.push(rendition.sizeBytes);
  }
  if (media.renditions.length === 0 && media.fileUrl && media.fileSizeBytes === null) return false;
  if (!media.fileUrl && media.renditions.length === 0) return false;
  const hasUnknownCandidate =
    (media.fileUrl !== null && media.fileSizeBytes === null) ||
    media.renditions.some((rendition) => rendition.sizeBytes === null);
  if (hasUnknownCandidate) return false;
  return sizes.length > 0 && sizes.every((size) => size > maxBytes);
}

/**
 * メディア実ファイルをダウンロードする。
 * 候補を順に試し、上限に収まる最初の1件を返す。全滅時は理由を区別して返す。
 */
export async function downloadMediaFile(
  media: TweetMedia,
  tweetId: string,
  options: DownloadMediaOptions = {},
): Promise<DownloadMediaResult> {
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_BYTES;
  const candidates = pickMediaCandidates(media, maxBytes);
  if (candidates.length === 0) {
    return isKnownTooLarge(media, maxBytes) ? { status: 'too-large' } : { status: 'unavailable' };
  }
  const fetchFn = options.fetchFn ?? (globalThis.fetch as unknown as BinaryFetchLike);
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  let sawTooLarge = false;

  for (const url of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchFn(url, { signal: controller.signal });
      if (!response.ok) {
        // 破棄する応答本文はキャンセルして接続リソースを解放する
        await cancelResponseBody(response);
        continue;
      }
      const declared = parseContentLength(response.headers?.get('content-length'));
      if (declared !== null && declared > maxBytes) {
        sawTooLarge = true;
        await cancelResponseBody(response);
        continue;
      }
      // Content-Length が無い/過小でも全量をバッファしないよう、読みながら上限を強制する
      const bytes = await readBodyWithLimit(response, maxBytes);
      if (bytes === 'too-large') {
        sawTooLarge = true;
        continue;
      }
      if (bytes.byteLength === 0) continue;
      return {
        status: 'ok',
        file: {
          attachment: bytes,
          name: buildAttachmentFileName(url, media.type, tweetId),
          sizeBytes: bytes.byteLength,
        },
      };
    } catch {
      // 次の候補を試す
    } finally {
      clearTimeout(timer);
    }
  }
  return sawTooLarge || isKnownTooLarge(media, maxBytes)
    ? { status: 'too-large' }
    : { status: 'unavailable' };
}

/**
 * 応答本文を上限を守りながら読む。ストリームがあれば逐次読み、
 * 累計が上限を超えた時点でキャンセルして 'too-large' を返す
 * (Content-Length の無い応答でも上限超のメモリ確保をしない)。
 */
export async function readBodyWithLimit(
  response: BinaryResponseLike,
  maxBytes: number,
): Promise<Uint8Array | 'too-large'> {
  const body = response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // キャンセル失敗でも上限超の結果は変わらない
        }
        return 'too-large';
      }
      chunks.push(value);
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > maxBytes) return 'too-large';
  return new Uint8Array(buffer);
}

/** 使わない応答本文をキャンセルして接続を解放する。失敗しても呼び出し側には影響させない。 */
export async function cancelResponseBody(response: BinaryResponseLike): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // キャンセルできない応答でも処理は続行する
  }
}

const EXTENSION_BY_TYPE: Record<TweetMedia['type'], string> = {
  photo: 'jpg',
  video: 'mp4',
  gif: 'mp4',
};

/** URL のパス末尾から安全なファイル名を作る。取れない場合は種別から組み立てる。 */
export function buildAttachmentFileName(
  url: string,
  type: TweetMedia['type'],
  tweetId: string,
): string {
  try {
    const pathname = new URL(url).pathname;
    const base = pathname.split('/').filter(Boolean).pop() ?? '';
    const sanitized = base.replace(/[^A-Za-z0-9._-]/g, '_');
    if (sanitized && sanitized.includes('.')) return sanitized.slice(0, 100);
  } catch {
    // URLとして解釈できない場合は既定名にフォールバックする
  }
  return `x-media-${tweetId}.${EXTENSION_BY_TYPE[type]}`;
}

function parseContentLength(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
