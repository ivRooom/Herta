import type { TweetMedia } from './service.js';

/**
 * Discord の添付上限。非ブースト Guild の標準上限 25MB を安全側として使う。
 * (上限は Guild のブースト段階で変わるが、プラグインからは判別できないため固定とする)
 */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 20000;

export interface BinaryResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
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
    if (!byUrl.has(url)) byUrl.set(url, sizeBytes);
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
      if (!response.ok) continue;
      const declared = parseContentLength(response.headers?.get('content-length'));
      if (declared !== null && declared > maxBytes) {
        sawTooLarge = true;
        continue;
      }
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        sawTooLarge = true;
        continue;
      }
      if (buffer.byteLength === 0) continue;
      return {
        status: 'ok',
        file: {
          attachment: new Uint8Array(buffer),
          name: buildAttachmentFileName(url, media.type, tweetId),
          sizeBytes: buffer.byteLength,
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
