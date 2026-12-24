import sharp from 'sharp';
import type { ModerationConfig } from './config.js';
import {
  isExempt,
  type AutomaticModerationFinding,
  type AutomaticModerationMessageSnapshot,
} from './detection.js';

/**
 * スパム画像の知覚ハッシュ検知（Epic #1238 / S2 #1236）。
 *
 * ハッシュ方式は dHash 64bit: 画像を 9x8 グレースケールへ縮小し、横方向の
 * 隣接ピクセル比較（左 > 右で 1）を 64bit に並べ、16桁 hex で表現する。
 * 解像度変更や軽微な再圧縮では隣接関係がほぼ保たれるため、同一画像の
 * バリエーションを小さいハミング距離で検知できる。計算は sharp による
 * 縮小・グレースケール化＋純 TypeScript のビット化で、新規依存は
 * monorepo 既存の sharp のみ（plugins/moderation の依存に追加）。
 *
 * fail-soft: 取得・復号に失敗した画像は「検知なし」として扱い、例外を
 * 呼び出し側へ伝播させない。動画・GIF（アニメーション判定を含む）は
 * 対象外で、先頭フレームも扱わない。
 */
export const SPAM_IMAGE_HASH_ALGORITHM = 'dhash64';
export type SpamImageHashAlgorithm = typeof SPAM_IMAGE_HASH_ALGORITHM;

const DHASH_GRID_WIDTH = 9;
const DHASH_GRID_HEIGHT = 8;
const DHASH_HEX_PATTERN = /^[0-9a-f]{16}$/;
const FETCH_TIMEOUT_MS = 5_000;

/** 9x8 グレースケールの生ピクセル（行優先）から dHash 64bit を16桁 hex で返す。 */
export function computeDHashFromGrayscale(
  pixels: Uint8Array,
  width: number = DHASH_GRID_WIDTH,
  height: number = DHASH_GRID_HEIGHT,
): string {
  if (width !== DHASH_GRID_WIDTH || height !== DHASH_GRID_HEIGHT) {
    throw new Error(`dHashのグリッドは${DHASH_GRID_WIDTH}x${DHASH_GRID_HEIGHT}固定です`);
  }
  if (pixels.length < width * height) {
    throw new Error('dHashのピクセル数が不足しています');
  }
  let hash = 0n;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width - 1; x += 1) {
      const left = pixels[y * width + x]!;
      const right = pixels[y * width + x + 1]!;
      hash = (hash << 1n) | (left > right ? 1n : 0n);
    }
  }
  return hash.toString(16).padStart(16, '0');
}

export function normalizeSpamImageHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return DHASH_HEX_PATTERN.test(normalized) ? normalized : null;
}

export function hammingDistanceHex(a: string, b: string): number {
  const left = normalizeSpamImageHash(a);
  const right = normalizeSpamImageHash(b);
  if (left === null || right === null) return Number.POSITIVE_INFINITY;
  let xor = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let distance = 0;
  while (xor > 0n) {
    distance += Number(xor & 1n);
    xor >>= 1n;
  }
  return distance;
}

/**
 * 画像バッファから dHash を計算する。アニメーション画像（複数フレーム）は
 * 先頭フレームも扱わず null を返す。復号できない場合も null（fail-soft）。
 */
export async function computeSpamImageHash(buffer: Uint8Array): Promise<string | null> {
  try {
    const image = sharp(buffer, { animated: false, failOn: 'error' });
    const metadata = await image.metadata();
    if ((metadata.pages ?? 1) > 1) return null;
    const { data, info } = await image
      .rotate()
      .resize(DHASH_GRID_WIDTH, DHASH_GRID_HEIGHT, { fit: 'fill' })
      .grayscale()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 1) return null;
    return computeDHashFromGrayscale(data, info.width, info.height);
  } catch {
    return null;
  }
}

export interface SpamImageHashEntryLike {
  hashAlgorithm: string;
  hashValue: string;
}

export interface SpamImageMatch<T extends SpamImageHashEntryLike> {
  entry: T;
  distance: number;
}

/** 登録簿から最も近いハッシュを探し、閾値以下の場合だけ一致として返す。 */
export function findSpamImageMatch<T extends SpamImageHashEntryLike>(
  entries: readonly T[],
  hashValue: string,
  threshold: number,
): SpamImageMatch<T> | null {
  const target = normalizeSpamImageHash(hashValue);
  if (target === null) return null;
  let best: SpamImageMatch<T> | null = null;
  for (const entry of entries) {
    if (entry.hashAlgorithm !== SPAM_IMAGE_HASH_ALGORITHM) continue;
    const distance = hammingDistanceHex(target, entry.hashValue);
    if (distance > threshold) continue;
    if (best === null || distance < best.distance) {
      best = { entry, distance };
    }
  }
  return best;
}

export interface SpamImageAttachmentInput {
  contentType: string | null;
  size: number;
  url: string;
}

export interface SpamImageEvaluationDeps {
  loadActiveHashes(guildId: string): Promise<SpamImageHashEntryLike[]>;
  fetchImage?(url: string, maxBytes: number): Promise<Uint8Array | null>;
  computeHash?(buffer: Uint8Array): Promise<string | null>;
}

/** CDN から画像を取得する。失敗・サイズ超過は null（fail-soft）。 */
export async function fetchSpamImageBytes(
  url: string,
  maxBytes: number,
): Promise<Uint8Array | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return null;
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null;
    return buffer;
  } catch {
    return null;
  }
}

export function isSpamImageCandidateAttachment(
  attachment: SpamImageAttachmentInput,
  config: Pick<ModerationConfig, 'autoSpamImageMaxBytes'>,
): boolean {
  const contentType = attachment.contentType?.split(';')[0]?.trim().toLowerCase();
  if (!contentType || !contentType.startsWith('image/')) return false;
  // GIF はアニメーションの判別が付かないため静止画も含め対象外で開始する。
  if (contentType === 'image/gif') return false;
  if (!Number.isSafeInteger(attachment.size) || attachment.size <= 0) return false;
  if (attachment.size > config.autoSpamImageMaxBytes) return false;
  return typeof attachment.url === 'string' && attachment.url.length > 0;
}

/**
 * 添付画像に対するスパム検知。登録簿が空/全て無効な Guild では画像の
 * 取得自体を行わない（loadActiveHashes を先に評価する）。
 * 戻り値は最大1件の finding（同一メッセージへの同種 finding は冪等キーで
 * 1件に潰れるため、最初に一致した時点で確定する）。
 */
export async function evaluateSpamImageFindings(
  message: Pick<
    AutomaticModerationMessageSnapshot,
    'guildId' | 'channelId' | 'userId' | 'roleIds'
  > & {
    messageLength: number;
    attachments: SpamImageAttachmentInput[];
  },
  config: ModerationConfig,
  deps: SpamImageEvaluationDeps,
): Promise<AutomaticModerationFinding[]> {
  if (!config.autoSpamImageEnabled) return [];
  if (isExempt(message, config)) return [];

  const candidates = message.attachments.filter((attachment) =>
    isSpamImageCandidateAttachment(attachment, config),
  );
  if (candidates.length === 0) return [];

  const entries = await deps.loadActiveHashes(message.guildId);
  const activeEntries = entries.filter(
    (entry) =>
      entry.hashAlgorithm === SPAM_IMAGE_HASH_ALGORITHM &&
      normalizeSpamImageHash(entry.hashValue) !== null,
  );
  if (activeEntries.length === 0) return [];

  const fetchImage = deps.fetchImage ?? fetchSpamImageBytes;
  const computeHash = deps.computeHash ?? computeSpamImageHash;

  for (const attachment of candidates) {
    const buffer = await fetchImage(attachment.url, config.autoSpamImageMaxBytes);
    if (!buffer) continue;
    const hashValue = await computeHash(buffer);
    if (!hashValue) continue;
    const match = findSpamImageMatch(activeEntries, hashValue, config.autoSpamImageHashThreshold);
    if (match) {
      return [
        {
          kind: 'spam_image',
          messageLength: message.messageLength,
          observedCount: match.distance,
          threshold: config.autoSpamImageHashThreshold,
        },
      ];
    }
  }
  return [];
}
