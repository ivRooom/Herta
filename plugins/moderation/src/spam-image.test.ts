import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { normalizeModerationConfig, type ModerationConfig } from './config.js';
import {
  computeDHashFromGrayscale,
  computeSpamImageHash,
  evaluateSpamImageFindings,
  findSpamImageMatch,
  hammingDistanceHex,
  isSpamImageCandidateAttachment,
  normalizeSpamImageHash,
  SPAM_IMAGE_HASH_ALGORITHM,
  type SpamImageEvaluationDeps,
} from './spam-image.js';

function blockPatternRaw(size: number, seed: number): Buffer {
  const data = Buffer.alloc(size * size * 3);
  let state = seed;
  const random = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
  const blocks: number[] = [];
  for (let i = 0; i < 64; i += 1) blocks.push(Math.floor(random() * 200) + 28);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const value = blocks[Math.floor(y / (size / 8)) * 8 + Math.floor(x / (size / 8))]!;
      const offset = (y * size + x) * 3;
      data[offset] = value;
      data[offset + 1] = value;
      data[offset + 2] = value;
    }
  }
  return data;
}

async function patternPng(size: number, seed: number): Promise<Buffer> {
  return sharp(blockPatternRaw(size, seed), {
    raw: { width: size, height: size, channels: 3 },
  })
    .png()
    .toBuffer();
}

const enabledConfig: ModerationConfig = normalizeModerationConfig({
  automaticMode: 'observe',
  autoSpamImageEnabled: true,
});

const baseMessage = {
  guildId: '100',
  channelId: '200',
  userId: '300',
  roleIds: [] as string[],
  messageLength: 0,
};

describe('dHash計算', () => {
  it('左から右へ暗くなるグラデーションは全ビット1になる', () => {
    const pixels = new Uint8Array(9 * 8);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 9; x += 1) pixels[y * 9 + x] = 255 - x * 20;
    }
    expect(computeDHashFromGrayscale(pixels)).toBe('ffffffffffffffff');
  });

  it('左から右へ明るくなるグラデーションは全ビット0になる', () => {
    const pixels = new Uint8Array(9 * 8);
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 9; x += 1) pixels[y * 9 + x] = x * 20;
    }
    expect(computeDHashFromGrayscale(pixels)).toBe('0000000000000000');
  });

  it('ハミング距離はビット差を数え、不正なハッシュは無限大にする', () => {
    expect(hammingDistanceHex('ffffffffffffffff', 'ffffffffffffffff')).toBe(0);
    expect(hammingDistanceHex('ffffffffffffffff', '0000000000000000')).toBe(64);
    expect(hammingDistanceHex('ffffffffffffffff', 'fffffffffffffffe')).toBe(1);
    expect(hammingDistanceHex('not-a-hash', 'ffffffffffffffff')).toBe(Number.POSITIVE_INFINITY);
  });

  it('ハッシュの正規化は16桁hexだけを受け付ける', () => {
    expect(normalizeSpamImageHash('ABCDEF0123456789')).toBe('abcdef0123456789');
    expect(normalizeSpamImageHash('abcdef012345678')).toBeNull();
    expect(normalizeSpamImageHash('ghijkl0123456789')).toBeNull();
    expect(normalizeSpamImageHash(123)).toBeNull();
  });
});

describe('実画像フィクスチャでのdHash安定性', () => {
  it('同一画像の解像度変更・再圧縮は既定閾値内で一致し、無関係な画像は一致しない', async () => {
    const base = await patternPng(96, 42);
    const baseHash = await computeSpamImageHash(base);
    expect(baseHash).not.toBeNull();

    const resizedDown = await sharp(base).resize(48, 48).png().toBuffer();
    const resizedUp = await sharp(base).resize(200, 200).png().toBuffer();
    const recompressed = await sharp(base).jpeg({ quality: 72 }).toBuffer();
    for (const variant of [resizedDown, resizedUp, recompressed]) {
      const variantHash = await computeSpamImageHash(variant);
      expect(variantHash).not.toBeNull();
      expect(hammingDistanceHex(baseHash!, variantHash!)).toBeLessThanOrEqual(
        enabledConfig.autoSpamImageHashThreshold,
      );
    }

    const unrelated = await patternPng(96, 777);
    const unrelatedHash = await computeSpamImageHash(unrelated);
    expect(unrelatedHash).not.toBeNull();
    expect(hammingDistanceHex(baseHash!, unrelatedHash!)).toBeGreaterThan(
      enabledConfig.autoSpamImageHashThreshold,
    );
  });

  it('復号できないバッファはnullを返す（fail-soft）', async () => {
    await expect(computeSpamImageHash(new Uint8Array([1, 2, 3, 4]))).resolves.toBeNull();
    await expect(computeSpamImageHash(new Uint8Array(0))).resolves.toBeNull();
  });
});

describe('findSpamImageMatch', () => {
  it('最も近いハッシュを閾値内でのみ返し、別アルゴリズムは無視する', () => {
    const entries = [
      { hashAlgorithm: SPAM_IMAGE_HASH_ALGORITHM, hashValue: 'ffffffffffffff00' },
      { hashAlgorithm: SPAM_IMAGE_HASH_ALGORITHM, hashValue: '0000000000000000' },
      { hashAlgorithm: 'other', hashValue: 'ffffffffffffffff' },
    ];
    expect(findSpamImageMatch(entries, 'ffffffffffffffff', 10)?.distance).toBe(8);
    expect(findSpamImageMatch(entries, 'ffffffffffffffff', 4)).toBeNull();
    expect(findSpamImageMatch(entries, 'invalid', 10)).toBeNull();
  });
});

describe('evaluateSpamImageFindings', () => {
  const attachment = { contentType: 'image/png', size: 1024, url: 'https://cdn.example/a.png' };

  function deps(overrides: Partial<SpamImageEvaluationDeps> = {}): SpamImageEvaluationDeps {
    return {
      loadActiveHashes: vi.fn(async () => [
        { hashAlgorithm: SPAM_IMAGE_HASH_ALGORITHM, hashValue: 'ffffffffffffffff' },
      ]),
      fetchImage: vi.fn(async () => new Uint8Array([1])),
      computeHash: vi.fn(async () => 'fffffffffffffffe'),
      ...overrides,
    };
  }

  it('機能OFFでは登録簿も画像も読みにいかない', async () => {
    const d = deps();
    const findings = await evaluateSpamImageFindings(
      { ...baseMessage, attachments: [attachment] },
      normalizeModerationConfig({ autoSpamImageEnabled: false }),
      d,
    );
    expect(findings).toEqual([]);
    expect(d.loadActiveHashes).not.toHaveBeenCalled();
    expect(d.fetchImage).not.toHaveBeenCalled();
  });

  it('登録簿が空のGuildでは画像取得自体を行わない', async () => {
    const d = deps({ loadActiveHashes: vi.fn(async () => []) });
    const findings = await evaluateSpamImageFindings(
      { ...baseMessage, attachments: [attachment] },
      enabledConfig,
      d,
    );
    expect(findings).toEqual([]);
    expect(d.fetchImage).not.toHaveBeenCalled();
  });

  it('除外チャンネルでは登録簿を読みにいかない', async () => {
    const d = deps();
    const config = normalizeModerationConfig({
      autoSpamImageEnabled: true,
      autoExemptChannelIds: ['200'],
    });
    const findings = await evaluateSpamImageFindings(
      { ...baseMessage, attachments: [attachment] },
      config,
      d,
    );
    expect(findings).toEqual([]);
    expect(d.loadActiveHashes).not.toHaveBeenCalled();
  });

  it('GIF・動画・サイズ超過の添付は候補から外れる', async () => {
    const d = deps();
    const findings = await evaluateSpamImageFindings(
      {
        ...baseMessage,
        attachments: [
          { contentType: 'image/gif', size: 100, url: 'https://cdn.example/a.gif' },
          { contentType: 'video/mp4', size: 100, url: 'https://cdn.example/a.mp4' },
          {
            contentType: 'image/png',
            size: enabledConfig.autoSpamImageMaxBytes + 1,
            url: 'https://cdn.example/big.png',
          },
        ],
      },
      enabledConfig,
      d,
    );
    expect(findings).toEqual([]);
    expect(d.loadActiveHashes).not.toHaveBeenCalled();
  });

  it('画像取得や復号に失敗しても検知なしで終わる', async () => {
    const fetchFails = deps({ fetchImage: vi.fn(async () => null) });
    await expect(
      evaluateSpamImageFindings(
        { ...baseMessage, attachments: [attachment] },
        enabledConfig,
        fetchFails,
      ),
    ).resolves.toEqual([]);

    const decodeFails = deps({ computeHash: vi.fn(async () => null) });
    await expect(
      evaluateSpamImageFindings(
        { ...baseMessage, attachments: [attachment] },
        enabledConfig,
        decodeFails,
      ),
    ).resolves.toEqual([]);
  });

  it('閾値内の一致でspam_image findingを1件だけ返す', async () => {
    const d = deps();
    const findings = await evaluateSpamImageFindings(
      { ...baseMessage, messageLength: 12, attachments: [attachment, attachment] },
      enabledConfig,
      d,
    );
    expect(findings).toEqual([
      { kind: 'spam_image', messageLength: 12, observedCount: 1, threshold: 10 },
    ]);
  });

  it('閾値を超えるハッシュは検知しない', async () => {
    const d = deps({ computeHash: vi.fn(async () => '0000000000000000') });
    const findings = await evaluateSpamImageFindings(
      { ...baseMessage, attachments: [attachment] },
      enabledConfig,
      d,
    );
    expect(findings).toEqual([]);
  });
});

describe('isSpamImageCandidateAttachment', () => {
  it('contentTypeのパラメータ付き表記も画像として扱う', () => {
    expect(
      isSpamImageCandidateAttachment(
        { contentType: 'image/jpeg; charset=binary', size: 10, url: 'https://x/y' },
        enabledConfig,
      ),
    ).toBe(true);
    expect(
      isSpamImageCandidateAttachment(
        { contentType: null, size: 10, url: 'https://x/y' },
        enabledConfig,
      ),
    ).toBe(false);
  });
});
