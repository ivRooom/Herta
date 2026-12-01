import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HoyolabExploration, HoyolabProgressSnapshot } from './game-accounts-ivrm.js';
import {
  GENSHIN_PROGRESS_CARD_FILE_NAME,
  GENSHIN_PROGRESS_CARD_HEIGHT,
  GENSHIN_PROGRESS_CARD_WIDTH,
  buildGenshinProgressCardModel,
  buildGenshinProgressCardSvg,
  renderGenshinProgressCard,
  type GenshinProgressCardInput,
} from './game-progress-card.js';

function area(name: string, percent: number | null, id: number): HoyolabExploration {
  return { id, name, percent, level: null, offerings: [] };
}

/** The values from Kanata's 2026-11-25 screenshot, as the API snapshot serves them. */
const screenshotSnapshot: HoyolabProgressSnapshot = {
  gameCode: 'genshin',
  uid: '812468719',
  player: { nickname: 'いゔる。', level: 56 },
  stats: {
    activeDays: 321,
    achievements: 582,
    characters: 60,
    waypoints: 567,
    domains: 60,
    totalChests: 1421,
    commonChests: 660,
    exquisiteChests: 532,
    preciousChests: 151,
    luxuriousChests: 61,
    magicChests: 17,
  },
  explorations: [
    area('スネージナヤ', 2, 1),
    area('風止みの山', 33.8, 2),
    area('ナド・クライ', 6, 3),
    area('ナタ', 9, 4),
    area('沈玉の谷・上谷', 18.3, 5),
    area('沈玉の谷・南峰', 17.4, 6),
    area('フォンテーヌ', 18, 7),
    area('スメール', 22, 8),
    area('層岩巨淵・地下鉱区', 42.5, 9),
    area('層岩巨淵', 38, 10),
    area('淵下宮', 31.3, 11),
    area('稲妻', 32, 12),
    area('ドラゴンスパイン', 31, 13),
    area('璃月', 42.9, 14),
    area('モンド', 100, 15),
    area('空の神殿', 0, 16),
    area('古の聖山', 0, 17),
    area('往日の海', 0, 18),
    area('来歆山', 0, 19),
    area('沈玉の谷', 0, 20),
  ],
  endgame: [
    {
      kind: 'spiral_abyss',
      scheduleId: 1,
      maxFloor: '0-0',
      totalStars: 0,
      totalScore: null,
      hasData: true,
    },
  ],
};

const screenshotInput: GenshinProgressCardInput = {
  snapshot: screenshotSnapshot,
  uid: '812468719',
  fetchedAtLabel: '2026/11/25 20:39 (JST)',
};

describe('Genshin progress card model (#1010)', () => {
  it('averages all measured areas for the donut (screenshot values give 22.2%)', () => {
    const model = buildGenshinProgressCardModel(screenshotInput);
    expect(model.measuredAreaCount).toBe(20);
    expect(model.overallPercent).toBeCloseTo(22.21, 2);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('22.2%');
    expect(svg).toContain('全20エリア平均');
  });

  it('sorts bars high to low and folds the 0% areas into untouched chips', () => {
    const model = buildGenshinProgressCardModel(screenshotInput);
    expect(model.bars).toHaveLength(15);
    expect(model.bars[0]).toEqual({ name: 'モンド', percent: 100 });
    expect(model.bars.at(-1)).toEqual({ name: 'スネージナヤ', percent: 2 });
    const percents = model.bars.map((bar) => bar.percent);
    expect(percents).toEqual([...percents].sort((a, b) => b - a));
    expect(model.untouched).toEqual(['空の神殿', '古の聖山', '往日の海', '来歆山', '沈玉の谷']);
    expect(model.untouchedLabel).toBe('未着手（0%）');
    expect(model.omittedBarCount).toBe(0);
  });

  it('builds the six summary tiles from the snapshot stats', () => {
    const model = buildGenshinProgressCardModel(screenshotInput);
    expect(model.tiles).toEqual([
      { label: '活動日数', value: '321日' },
      { label: 'アチーブメント', value: '582' },
      { label: '所持キャラクター', value: '60体' },
      { label: 'ワープポイント', value: '567' },
      { label: '秘境', value: '60' },
      { label: '深境螺旋', value: '到達 0-0 ・ ★0' },
    ]);
    expect(model.playerLine).toBe('いゔる。 ・ 冒険ランク 56 ・ UID 812468719');
  });

  it('resolves the Abyss tile by kind when Theater and Stygian entries join the endgame list', () => {
    // The parser now accepts the newer Genshin modes (#1092); the card
    // must keep reading the Spiral Abyss entry by kind, not by position.
    const snapshot: HoyolabProgressSnapshot = {
      ...screenshotSnapshot,
      endgame: [
        {
          kind: 'imaginarium_theater',
          scheduleId: 31,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          maxRoundId: 10,
          medalNum: 8,
          difficultyId: 4,
          heraldry: 3,
        },
        ...screenshotSnapshot.endgame,
        {
          kind: 'stygian_onslaught',
          scheduleId: 13,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: false,
        },
      ],
    };
    const model = buildGenshinProgressCardModel({ ...screenshotInput, snapshot });
    expect(model.tiles.at(-1)).toEqual({ label: '深境螺旋', value: '到達 0-0 ・ ★0' });
    expect(model.tiles).toHaveLength(6);
  });

  it('keeps the chest total and the five-way breakdown for the stacked bar', () => {
    const model = buildGenshinProgressCardModel(screenshotInput);
    expect(model.chestTotal).toBe(1421);
    expect(model.chestSegments.map((segment) => segment.count)).toEqual([660, 532, 151, 61, 17]);
    expect(model.chestSegments.reduce((sum, segment) => sum + segment.count, 0)).toBe(1421);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('宝箱 合計 1,421');
  });

  it('keeps the bar columns inside the card so percentages never clip', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    // The three bar columns end at x=536 / 1040 / 1544: the end-anchored
    // percent labels stay inside the 1600px canvas and its frame.
    expect(svg).toContain('x="536"');
    expect(svg).toContain('x="1040"');
    expect(svg).toContain('x="1544"');
    expect(GENSHIN_PROGRESS_CARD_WIDTH).toBe(1600);
    expect(GENSHIN_PROGRESS_CARD_HEIGHT).toBe(900);
    expect(GENSHIN_PROGRESS_CARD_FILE_NAME).toBe('genshin-progress-card.png');
  });

  it('escapes member-controlled text and degrades missing stats to placeholders', () => {
    const model = buildGenshinProgressCardModel({
      snapshot: {
        gameCode: 'genshin',
        uid: '800000001',
        player: { nickname: '<script>', level: null },
        stats: {},
        explorations: [area('未計測エリア', null, 1)],
        endgame: [],
      },
      uid: '800000001',
      fetchedAtLabel: '未取得',
    });
    expect(model.overallPercent).toBeNull();
    expect(model.bars).toEqual([]);
    expect(model.untouched).toEqual(['未計測エリア']);
    expect(model.untouchedLabel).toBe('未着手・未計測');
    expect(model.tiles.every((tile) => tile.value === '—' || tile.value === '記録なし')).toBe(true);
    expect(model.chestTotal).toBeNull();
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('宝箱 データなし');
  });
});

describe('Genshin progress card layout guards (#1011 review fixes)', () => {
  /** Chip rects live on the bottom row at y=792; the chip column ends at x=792. */
  function chipRects(svg: string): { x: number; width: number }[] {
    return [...svg.matchAll(/<rect x="([\d.]+)" y="792" width="([\d.]+)" height="34"/g)].map(
      (match) => ({ x: Number(match[1]), width: Number(match[2]) }),
    );
  }

  /** Stacked chest segments live at y=800; the chest column spans x=808..1528. */
  function chestSegmentRects(svg: string): { x: number; width: number }[] {
    return [...svg.matchAll(/<rect x="([\d.]+)" y="800" width="([\d.]+)" height="18"/g)].map(
      (match) => ({ x: Number(match[1]), width: Number(match[2]) }),
    );
  }

  function inputWith(
    stats: HoyolabProgressSnapshot['stats'],
    explorations: HoyolabProgressSnapshot['explorations'],
  ): GenshinProgressCardInput {
    return {
      snapshot: {
        gameCode: 'genshin',
        uid: '800000001',
        player: { nickname: 'テスト', level: 50 },
        stats,
        explorations,
        endgame: [],
      },
      uid: '800000001',
      fetchedAtLabel: '2026/11/26 02:00 (JST)',
    };
  }

  it('applies the width budget to the first untouched chip too', () => {
    // A 30-char name estimates to 20 + 30*19 = 590px wide; starting after
    // the label at x=174 it would end at 764, and with the "+N" reserve
    // kept it exceeds the 792 column limit. It must fold into "+N".
    const longName = 'あ'.repeat(30);
    const model = buildGenshinProgressCardModel(
      inputWith({}, [area('モンド', 100, 1), area(longName, 0, 2), area('空の神殿', 0, 3)]),
    );
    expect(model.untouched).toEqual([longName, '空の神殿']);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).not.toContain(longName);
    expect(svg).toContain('+2');
    const rects = chipRects(svg);
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(792);
    }
  });

  it('keeps every screenshot chip inside the chip column', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    const rects = chipRects(svg);
    expect(rects).toHaveLength(5);
    for (const rect of rects) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(792);
    }
  });

  it('shows the chest total even when the per-type breakdown is missing', () => {
    const model = buildGenshinProgressCardModel(
      inputWith({ totalChests: 2270 }, [area('モンド', 100, 1)]),
    );
    expect(model.chestTotal).toBe(2270);
    expect(model.chestSegments).toEqual([]);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('宝箱 合計 2,270');
    expect(svg).not.toContain('宝箱 データなし');
    // No breakdown means no stacked bar is drawn.
    expect(chestSegmentRects(svg)).toEqual([]);
  });

  it('keeps the stacked bar inside its column when the breakdown exceeds the total', () => {
    const model = buildGenshinProgressCardModel(
      inputWith({ totalChests: 100, commonChests: 660, exquisiteChests: 532 }, [
        area('モンド', 100, 1),
      ]),
    );
    expect(model.chestTotal).toBe(100);
    expect(model.chestSegments.reduce((sum, segment) => sum + segment.count, 0)).toBe(1192);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('宝箱 合計 100');
    const rects = chestSegmentRects(svg);
    expect(rects).toHaveLength(2);
    for (const rect of rects) {
      expect(rect.x + rect.width).toBeLessThanOrEqual(1528);
    }
  });
});

describe('Genshin progress card zero-value handling (#1011 second review)', () => {
  it('does not claim "no measured areas" when every measured area is at 0%', () => {
    const model = buildGenshinProgressCardModel({
      snapshot: {
        gameCode: 'genshin',
        uid: '800000002',
        player: { nickname: 'テスト', level: 10 },
        stats: {},
        explorations: [area('エリア甲', 0, 1), area('エリア乙', 0, 2)],
        endgame: [],
      },
      uid: '800000002',
      fetchedAtLabel: '未取得',
    });
    expect(model.measuredAreaCount).toBe(2);
    expect(model.bars).toEqual([]);
    expect(model.untouched).toEqual(['エリア甲', 'エリア乙']);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).not.toContain('計測済みのエリアはまだありません');
    expect(svg).toContain('計測済みのエリアはすべて 0% です');
    expect(svg).toContain('エリア甲');
  });

  it('shows a chest total of 0 instead of "no data"', () => {
    const model = buildGenshinProgressCardModel({
      snapshot: {
        gameCode: 'genshin',
        uid: '800000003',
        player: { nickname: 'テスト', level: 1 },
        stats: { totalChests: 0 },
        explorations: [],
        endgame: [],
      },
      uid: '800000003',
      fetchedAtLabel: '未取得',
    });
    expect(model.chestTotal).toBe(0);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('宝箱 合計 0');
    expect(svg).not.toContain('宝箱 データなし');
  });
});

describe('Genshin progress card render (#1010)', () => {
  // The background binary (apps/bot/assets/game-progress/nodkrai-frostmoon-shrine.webp,
  // 2048x1152 WebP) is added to the branch through the GitHub Web upload,
  // because the MCP write tools store text verbatim and cannot carry
  // binaries. The renderer treats a missing asset as a plain dark card,
  // so this suite passes with or without it.
  it('renders a bounded PNG with the intended dimensions', async () => {
    const png = await renderGenshinProgressCard(screenshotInput);
    const metadata = await sharp(png).metadata();
    expect(metadata.format).toBe('png');
    expect(metadata.width).toBe(GENSHIN_PROGRESS_CARD_WIDTH);
    expect(metadata.height).toBe(GENSHIN_PROGRESS_CARD_HEIGHT);
  }, 30_000);
});

describe('Genshin progress card background painting (#1036)', () => {
  // Regression: the renderer embedded the WebP asset as a data URI, but
  // librsvg (sharp's SVG rasterizer) cannot rasterize WebP data URIs and
  // silently dropped the image, so production cards came out flat even
  // though the asset was present. This test renders with the committed
  // asset in place and checks the actual pixels, not just the layout.
  it('paints the background photo instead of the flat fill', async () => {
    const png = await renderGenshinProgressCard(screenshotInput);
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    // Sample the top strip (y=6): above the frame and every panel, only
    // the background image and the vertical shade gradient cover it. The
    // gradient is x-invariant, so a painted photo yields many distinct
    // colors along the strip, while a dropped image leaves exactly one
    // (the gradient over the flat #101620 fill).
    const colors = new Set<string>();
    for (let x = 20; x < info.width - 20; x += 10) {
      const i = (6 * info.width + x) * info.channels;
      colors.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
    }
    expect(colors.size).toBeGreaterThan(10);
  }, 30_000);
});

describe('Genshin progress card area icons (#1043)', () => {
  /** Nation badges are circles filled #0d1422; bar badges use r=11, chip badges r=9. */
  function badgeCircles(svg: string, radius: number): string[] {
    return [...svg.matchAll(new RegExp(`<circle[^>]*r="${radius}" fill="#0d1422"[^>]*>`, 'g'))].map(
      (match) => match[0],
    );
  }

  function inputWithAreas(
    explorations: HoyolabProgressSnapshot['explorations'],
  ): GenshinProgressCardInput {
    return {
      snapshot: {
        gameCode: 'genshin',
        uid: '800000001',
        player: { nickname: 'テスト', level: 50 },
        stats: {},
        explorations,
        endgame: [],
      },
      uid: '800000001',
      fetchedAtLabel: '2026/11/27 06:00 (JST)',
    };
  }

  it('paints a nation badge next to every screenshot bar and most chips', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    // All 15 screenshot bars are mapped areas, so each gets a badge.
    expect(badgeCircles(svg, 11)).toHaveLength(15);
    // Every element color shows up among the bar badges.
    const barBadges = badgeCircles(svg, 11).join('');
    for (const color of [
      '#74E2C3',
      '#FAB632',
      '#B18CFF',
      '#A5C83B',
      '#4CC2F1',
      '#FF7B4B',
      '#9FD6E3',
      '#8FE3FF',
    ]) {
      expect(barBadges).toContain(`stroke="${color}"`);
    }
    // Four of the five untouched chips are mapped (空の神殿 is not).
    expect(badgeCircles(svg, 9)).toHaveLength(4);
  });

  it('maps sub-areas to their parent nation icon', () => {
    const cases: [string, string][] = [
      ['淵下宮', '#B18CFF'],
      ['層岩巨淵・地下鉱区', '#FAB632'],
      ['沈玉の谷・南峰', '#FAB632'],
      ['ドラゴンスパイン', '#74E2C3'],
      ['往日の海', '#4CC2F1'],
      ['古の聖山', '#FF7B4B'],
      ['ナド・クライ', '#8FE3FF'],
    ];
    for (const [name, color] of cases) {
      const svg = buildGenshinProgressCardSvg(
        buildGenshinProgressCardModel(inputWithAreas([area(name, 50, 1)])),
        null,
      );
      expect(badgeCircles(svg, 11)).toHaveLength(1);
      expect(svg).toContain(`stroke="${color}"`);
    }
  });

  it('draws no badge for unmapped areas and keeps rendering (fail-soft)', () => {
    const svg = buildGenshinProgressCardSvg(
      buildGenshinProgressCardModel(
        inputWithAreas([area('未知のエリア', 50, 1), area('空の神殿', 0, 2)]),
      ),
      null,
    );
    expect(badgeCircles(svg, 11)).toEqual([]);
    expect(badgeCircles(svg, 9)).toEqual([]);
    expect(svg).toContain('未知のエリア');
    expect(svg).toContain('50%');
    expect(svg).toContain('空の神殿');
  });

  it('keeps percent labels anchored at the column ends with icons present', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    // Icons shift the area names, never the end-anchored percent labels:
    // the three columns end at x=536, x=1040 and x=1544.
    expect(svg).toContain('x="536"');
    expect(svg).toContain('x="1040"');
    expect(svg).toContain('x="1544"');
  });
});

describe('Genshin progress card endgame band (#1104)', () => {
  function inputWithEndgame(endgame: HoyolabProgressSnapshot['endgame']): GenshinProgressCardInput {
    return { ...screenshotInput, snapshot: { ...screenshotSnapshot, endgame } };
  }

  it('renders the Abyss card from the pre-G2 snapshot and grays the two modes without entries', () => {
    // Snapshots stored before the API emitted the new kinds (G2) carry
    // only the Spiral Abyss entry; the missing modes must degrade to
    // 未挑戦 instead of breaking the card.
    const model = buildGenshinProgressCardModel(screenshotInput);
    expect(model.endgame).toEqual([
      {
        kind: 'spiral_abyss',
        name: '深境螺旋',
        englishName: 'Spiral Abyss',
        kanji: '螺',
        accent: '#c39bff',
        value: '到達 0-0',
        detail: '獲得スター ★ 0 / 36',
        hasData: true,
      },
      {
        kind: 'imaginarium_theater',
        name: '幻想シアター',
        englishName: 'Imaginarium Theater',
        kanji: '幻',
        accent: '#5a6274',
        value: '未挑戦',
        detail: '今期の記録はまだありません',
        hasData: false,
      },
      {
        kind: 'stygian_onslaught',
        name: '幽境の激戦',
        englishName: 'Stygian Onslaught',
        kanji: '幽',
        accent: '#5a6274',
        value: '未挑戦',
        detail: '今期の記録はまだありません',
        hasData: false,
      },
    ]);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('エンドコンテンツ');
    expect(svg).toContain('幻想シアター');
    expect(svg).toContain('幽境の激戦');
    expect(svg).toContain('未挑戦');
  });

  it('grays both new modes when their entries exist but record no attempt (Kanata shape)', () => {
    const model = buildGenshinProgressCardModel(
      inputWithEndgame([
        ...screenshotSnapshot.endgame,
        {
          kind: 'imaginarium_theater',
          scheduleId: 31,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: false,
          maxRoundId: null,
          medalNum: null,
          difficultyId: null,
          heraldry: null,
        },
        {
          kind: 'stygian_onslaught',
          scheduleId: 13,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: false,
          bestDifficulty: null,
          bestSeconds: null,
        },
      ]),
    );
    expect(model.endgame.map((card) => card.hasData)).toEqual([true, false, false]);
    expect(model.endgame[1]?.value).toBe('未挑戦');
    expect(model.endgame[2]?.value).toBe('未挑戦');
  });

  it('splits the G1 embed wording into value and detail lines when all modes are attempted', () => {
    const model = buildGenshinProgressCardModel(
      inputWithEndgame([
        {
          kind: 'spiral_abyss',
          scheduleId: 1,
          maxFloor: '12-3',
          totalStars: 36,
          totalScore: null,
          hasData: true,
        },
        {
          kind: 'imaginarium_theater',
          scheduleId: 31,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          maxRoundId: 10,
          medalNum: 8,
          difficultyId: 4,
          heraldry: 3,
        },
        {
          kind: 'stygian_onslaught',
          scheduleId: 13,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          bestDifficulty: 5,
          bestSeconds: 187,
        },
      ]),
    );
    expect(model.endgame[0]).toMatchObject({
      value: '到達 12-3',
      detail: '獲得スター ★ 36 / 36',
      accent: '#c39bff',
      hasData: true,
    });
    expect(model.endgame[1]).toMatchObject({
      value: '第10幕 ・ メダル 8',
      detail: '難易度 幻想 ・ 紋章 3',
      accent: '#ff8fb3',
      hasData: true,
    });
    expect(model.endgame[2]).toMatchObject({
      value: '難易度 5',
      detail: 'ベストタイム 3:07',
      accent: '#5ad8e6',
      hasData: true,
    });
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('第10幕 ・ メダル 8');
    expect(svg).toContain('難易度 幻想 ・ 紋章 3');
    expect(svg).toContain('ベストタイム 3:07');
    expect(svg).not.toContain('未挑戦');
  });

  it('drops missing fields per part and promotes the detail when the value is empty', () => {
    const model = buildGenshinProgressCardModel(
      inputWithEndgame([
        {
          kind: 'imaginarium_theater',
          scheduleId: 31,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          difficultyId: 4,
        },
        {
          kind: 'stygian_onslaught',
          scheduleId: 13,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
          bestSeconds: 187,
        },
      ]),
    );
    // Only detail parts exist, so they move up into the value line.
    expect(model.endgame[1]).toMatchObject({ value: '難易度 幻想', detail: '', hasData: true });
    expect(model.endgame[2]).toMatchObject({
      value: 'ベストタイム 3:07',
      detail: '',
      hasData: true,
    });
  });

  it('falls back to 記録あり when an attempted entry carries no display fields at all', () => {
    const model = buildGenshinProgressCardModel(
      inputWithEndgame([
        {
          kind: 'imaginarium_theater',
          scheduleId: 31,
          maxFloor: null,
          totalStars: null,
          totalScore: null,
          hasData: true,
        },
      ]),
    );
    expect(model.endgame[1]).toMatchObject({ value: '記録あり', detail: '', hasData: true });
  });

  it('keeps all three modes unattempted and the card intact when the endgame list is empty', () => {
    const model = buildGenshinProgressCardModel(inputWithEndgame([]));
    expect(model.endgame).toHaveLength(3);
    expect(model.endgame.every((card) => card.hasData === false)).toBe(true);
    const svg = buildGenshinProgressCardSvg(model, null);
    expect(svg).toContain('エンドコンテンツ');
    expect(svg).toContain('深境螺旋');
  });

  it('lays the 15 bars out as three columns of five rows', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    // Bar tracks sit 21px below each row start (rows start at y=612,
    // pitch 31) and are 9px high; the first row of each column shares y.
    const firstRow = [
      ...svg.matchAll(
        /<rect x="(56|560|1064)" y="633" width="480" height="9" rx="5" fill="rgba\(255,255,255,0\.10\)"\/>/g,
      ),
    ];
    expect(firstRow).toHaveLength(3);
    // The fifth row (index 4) starts at y=612 + 4*31 + 21 = 757.
    expect(svg).toContain('y="757"');
    // No bar track keeps the old two-column geometry (720 wide, 10 high).
    expect(svg).not.toContain('width="720" height="10"');
  });
});

describe('Genshin progress card header avatar (#1114)', () => {
  const avatarDataUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('draws the avatar and shifts both header lines right when one is loaded', () => {
    const svg = buildGenshinProgressCardSvg(
      buildGenshinProgressCardModel(screenshotInput),
      null,
      avatarDataUri,
    );
    expect(svg).toContain(`<image href="${avatarDataUri}" x="56" y="37" width="78" height="78"/>`);
    expect(svg).toContain('<circle cx="95" cy="76" r="39"');
    expect(svg).toContain('<text x="150" y="78"');
    expect(svg).toContain('<text x="150" y="112"');
  });

  it('keeps the previous header when there is no avatar', () => {
    const svg = buildGenshinProgressCardSvg(buildGenshinProgressCardModel(screenshotInput), null);
    expect(svg).not.toContain('<image href="data:image/png');
    expect(svg).toContain('<text x="56" y="78"');
    expect(svg).toContain('<text x="56" y="112"');
  });

  /** A solid-color PNG standing in for the Discord CDN avatar image. */
  async function solidAvatarPng(): Promise<Buffer> {
    return sharp({
      create: {
        width: 96,
        height: 96,
        channels: 4,
        background: { r: 214, g: 48, b: 84, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
  }

  function stubAvatarFetch(body: Buffer): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new Uint8Array(body).buffer as ArrayBuffer,
      })),
    );
  }

  async function pixelAt(png: Buffer, x: number, y: number): Promise<[number, number, number]> {
    const { data, info } = await sharp(png)
      .extract({ left: x, top: y, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    void info;
    return [data[0]!, data[1]!, data[2]!];
  }

  function colorDistance(a: [number, number, number], b: [number, number, number]): number {
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  }

  it('paints the fetched avatar into the header and masks its corners', async () => {
    stubAvatarFetch(await solidAvatarPng());
    const withAvatar = await renderGenshinProgressCard({
      ...screenshotInput,
      avatarUrl: 'https://cdn.discordapp.com/avatars/example/avatar.png?size=128',
    });
    const withoutAvatar = await renderGenshinProgressCard(screenshotInput);
    // The avatar center takes the source color; the masked corner keeps
    // whatever the avatar-less card paints there.
    const center = await pixelAt(withAvatar, 95, 76);
    expect(colorDistance(center, [214, 48, 84])).toBeLessThan(30);
    expect(colorDistance(center, await pixelAt(withoutAvatar, 95, 76))).toBeGreaterThan(100);
    expect(await pixelAt(withAvatar, 59, 40)).toEqual(await pixelAt(withoutAvatar, 59, 40));
  }, 30_000);

  it('renders the previous card when the avatar fetch fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const png = await renderGenshinProgressCard({
      ...screenshotInput,
      avatarUrl: 'https://cdn.discordapp.com/avatars/example/avatar.png?size=128',
    });
    const baseline = await renderGenshinProgressCard(screenshotInput);
    const rendered = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const expected = await sharp(baseline).raw().toBuffer({ resolveWithObject: true });
    expect(rendered.info.width).toBe(expected.info.width);
    expect(rendered.data.equals(expected.data)).toBe(true);
  }, 30_000);
});
