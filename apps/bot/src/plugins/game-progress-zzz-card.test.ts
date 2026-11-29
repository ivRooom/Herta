import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { HoyolabEndgameEntry, HoyolabProgressSnapshot } from './game-accounts-ivrm.js';
import {
  ZZZ_PROGRESS_CARD_FILE_NAME,
  ZZZ_PROGRESS_CARD_HEIGHT,
  ZZZ_PROGRESS_CARD_WIDTH,
  buildZzzProgressCardModel,
  buildZzzProgressCardSvg,
  renderZzzProgressCard,
  type ZzzProgressCardInput,
} from './game-progress-zzz-card.js';

/** The approved mock's sample values, as the parser serves the stored snapshot. */
const mockSnapshot: HoyolabProgressSnapshot = {
  gameCode: 'zzz',
  uid: '1001234567',
  player: { nickname: null, level: null },
  stats: {
    activeDays: 480,
    achievements: 520,
    characters: 32,
    bangboos: 45,
    shiyuFrontiers: 7,
    interKnotReputation: 'インターノットレベル 55',
  },
  explorations: [],
  endgame: [
    {
      kind: 'shiyu_defense',
      scheduleId: 12,
      maxFloor: null,
      totalStars: null,
      totalScore: null,
      hasData: true,
      ratings: { S: 6, A: 1 },
      fastestClearSeconds: 185,
    },
    {
      kind: 'deadly_assault',
      scheduleId: 34,
      maxFloor: null,
      totalStars: 9,
      totalScore: 52340,
      hasData: true,
      rankPercent: '8.2%',
    },
  ],
};

const mockInput: ZzzProgressCardInput = {
  snapshot: mockSnapshot,
  uid: '1001234567',
  fetchedAtLabel: '2026/11/29 02:45 (JST)',
};

function inputWith(overrides: Partial<HoyolabProgressSnapshot>): ZzzProgressCardInput {
  return {
    snapshot: { ...mockSnapshot, ...overrides },
    uid: '1001234567',
    fetchedAtLabel: '2026/11/29 02:45 (JST)',
  };
}

describe('ZZZ progress card model (#1089)', () => {
  it('builds the header line, reputation and the four summary tiles from the snapshot', () => {
    const model = buildZzzProgressCardModel(mockInput);
    expect(model.playerLine).toBe('UID 1001234567');
    expect(model.reputation).toBe('インターノットレベル 55');
    expect(model.tiles).toEqual([
      { label: '活動日数', value: '480日' },
      { label: 'アチーブメント', value: '520' },
      { label: '所持エージェント', value: '32体' },
      { label: '所持ボンプー', value: '45体' },
    ]);
    const svg = buildZzzProgressCardSvg(model, null);
    expect(svg).toContain('ゼンレスゾーンゼロの戦績');
    expect(svg).toContain('取得 2026/11/29 02:45 (JST)');
    expect(svg).toContain('インターノットレベル 55');
  });

  it('maps the two endgame modes to cards in fixed order', () => {
    const model = buildZzzProgressCardModel(mockInput);
    expect(model.endgame.map((card) => card.kind)).toEqual(['shiyu_defense', 'deadly_assault']);
    const [shiyu, deadly] = model.endgame;
    expect(shiyu).toMatchObject({
      name: '式輿防衛戦',
      label: '評価',
      value: 'S×6 ・ A×1',
      hasData: true,
      subMetrics: ['最速クリア 3:05', 'フロンティア 7'],
    });
    expect(deadly).toMatchObject({
      name: '危局強襲戦',
      label: '合計スコア',
      value: '52,340',
      hasData: true,
      stars: 9,
      subMetrics: ['上位 8.2%'],
    });
    const svg = buildZzzProgressCardSvg(model, null);
    expect(svg).toContain('★ 9');
    expect(svg).toContain('52,340');
    expect(ZZZ_PROGRESS_CARD_WIDTH).toBe(1600);
    expect(ZZZ_PROGRESS_CARD_HEIGHT).toBe(900);
    expect(ZZZ_PROGRESS_CARD_FILE_NAME).toBe('zzz-progress-card.png');
  });

  it('falls back to maxFloor for v1-shaped Shiyu entries without ratings', () => {
    const entry: HoyolabEndgameEntry = {
      kind: 'shiyu_defense',
      scheduleId: 3,
      maxFloor: '7',
      totalStars: null,
      totalScore: null,
      hasData: true,
    };
    const model = buildZzzProgressCardModel(inputWith({ endgame: [entry] }));
    expect(model.endgame[0]).toMatchObject({ label: '到達', value: '7', hasData: true });
  });

  it('omits missing stats instead of zero-filling them', () => {
    const partial = buildZzzProgressCardModel(inputWith({ stats: { bangboos: 3 } }));
    expect(partial.tiles).toEqual([{ label: '所持ボンプー', value: '3体' }]);
    expect(partial.reputation).toBeNull();
    const empty = buildZzzProgressCardModel(inputWith({ stats: {} }));
    expect(empty.tiles).toEqual([]);
    const svg = buildZzzProgressCardSvg(empty, null);
    expect(svg).not.toContain('活動日数');
    expect(svg).toContain('ゼンレスゾーンゼロの戦績');
  });

  it('escapes member-controlled text', () => {
    const model = buildZzzProgressCardModel(
      inputWith({ stats: { interKnotReputation: '<script>' } }),
    );
    const svg = buildZzzProgressCardSvg(model, null);
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
  });
});

describe('ZZZ progress card no-data endgame (#1089)', () => {
  it('renders hasData=false modes as grayed 未挑戦 cards', () => {
    const noData: HoyolabEndgameEntry[] = mockSnapshot.endgame.map((entry) => ({
      ...entry,
      hasData: false,
    }));
    const model = buildZzzProgressCardModel(inputWith({ endgame: noData }));
    for (const card of model.endgame) {
      expect(card.hasData).toBe(false);
      expect(card.value).toBe('未挑戦');
      expect(card.accent).toBe('#5a6274');
      expect(card.stars).toBeNull();
      expect(card.subMetrics).toEqual([]);
    }
    const svg = buildZzzProgressCardSvg(model, null);
    expect(svg.match(/未挑戦/g)).toHaveLength(2);
    expect(svg).toContain('今期はまだ挑戦していません');
    expect(svg).not.toContain('S×6');
    expect(svg).not.toContain('★');
  });

  it('treats a missing endgame entry the same as hasData=false', () => {
    const model = buildZzzProgressCardModel(inputWith({ endgame: [] }));
    expect(model.endgame).toHaveLength(2);
    for (const card of model.endgame) {
      expect(card.hasData).toBe(false);
      expect(card.value).toBe('未挑戦');
    }
    const svg = buildZzzProgressCardSvg(model, null);
    expect(svg.match(/未挑戦/g)).toHaveLength(2);
  });
});

describe('ZZZ progress card render (#1089)', () => {
  it('renders a bounded PNG with the intended dimensions', async () => {
    const png = await renderZzzProgressCard(mockInput);
    const metadata = await sharp(png).metadata();
    expect(metadata.format).toBe('png');
    expect(metadata.width).toBe(ZZZ_PROGRESS_CARD_WIDTH);
    expect(metadata.height).toBe(ZZZ_PROGRESS_CARD_HEIGHT);
  }, 30_000);
});

// Same regression guard as the Genshin card (#1036): the renderer
// embeds the WebP asset as a data URI, but librsvg cannot rasterize
// WebP data URIs and silently drops the image, so the loader
// re-encodes the asset as JPEG first. Unlike the sibling cards, the
// ZZZ asset is added to the branch through the GitHub Web upload in a
// separate commit (the MCP write tools cannot carry binaries), so
// this test skips until the asset exists and enforces the regression
// from then on; every other test passes without the asset.
const backgroundAssetExists = existsSync(
  fileURLToPath(new URL('../../assets/game-progress/zzz-new-eridu.webp', import.meta.url)),
);

describe('ZZZ progress card background painting (#1089)', () => {
  it.skipIf(!backgroundAssetExists)(
    'paints the background photo instead of the flat fill',
    async () => {
      const png = await renderZzzProgressCard(mockInput);
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      // Sample the top strip (y=6): above the frame and every panel, only
      // the background image and the vertical shade gradient cover it. The
      // gradient is x-invariant, so a painted photo yields many distinct
      // colors along the strip, while a dropped image leaves exactly one
      // (the gradient over the flat #0d1020 fill).
      const colors = new Set<string>();
      for (let x = 20; x < info.width - 20; x += 10) {
        const i = (6 * info.width + x) * info.channels;
        colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
      }
      expect(colors.size).toBeGreaterThan(10);
    },
    30_000,
  );
});
