import sharp, { type OverlayOptions } from 'sharp';
import {
  loginBonusEarned,
  nextDailyBonusDate,
  type ConfirmedDailyBonus,
} from './daily-bonus-presentation.js';
import type { DailyBonusCardThemeId } from './daily-bonus-card-config.js';
import type { DailyBonusCardSelection } from './daily-bonus-card-selector.js';

/**
 * Themed login-bonus result card (Phase 2 redesign).
 *
 * Common layout: 1000x730 PNG, < 1 MiB, sharp + SVG, at most 2 concurrent
 * renders (busy renders throw DailyBonusCardBusy and the reply path falls
 * back to text + Embed; a claim is never re-run for presentation).
 *
 * Layer order when compositing:
 *   background -> decorations -> character -> readability shadow -> text.
 * All artwork is original: themes are built only from SVG gradients, shapes
 * and decorations defined here. No traced or shipped reference illustration
 * is used. An optional transparent character image may be supplied per
 * candidate; it is composited with its aspect ratio preserved (fit: inside)
 * and positioned by a focal point. It is never stretched.
 *
 * Randomness (selection) affects appearance only — never amounts, rank,
 * probability, grading or streak.
 */

export const DAILY_BONUS_CARD_WIDTH = 1000;
export const DAILY_BONUS_CARD_HEIGHT = 730;

export interface DailyBonusCardDesignDef {
  id: string;
  theme: DailyBonusCardThemeId;
}

/** Built-in original designs. Herta ships 3, Cyrene 1 (selection is theme-first, so themes stay 50/50). */
export const DAILY_BONUS_CARD_DESIGNS: readonly DailyBonusCardDesignDef[] = [
  { id: 'herta-classic', theme: 'herta' },
  { id: 'herta-sparkle', theme: 'herta' },
  { id: 'herta-midnight', theme: 'herta' },
  { id: 'cyrene-petal', theme: 'cyrene' },
];

export function resolveDailyBonusCardDesign(
  designId: string | undefined,
  theme: DailyBonusCardThemeId | undefined,
): DailyBonusCardDesignDef {
  if (designId) {
    const found = DAILY_BONUS_CARD_DESIGNS.find((d) => d.id === designId);
    // Never mix themes: an unknown or cross-theme design id falls back to the
    // first design of the requested theme instead of borrowing another theme.
    if (found && (!theme || found.theme === theme)) return found;
  }
  const byTheme = DAILY_BONUS_CARD_DESIGNS.find((d) => d.theme === (theme ?? 'herta'));
  return byTheme ?? DAILY_BONUS_CARD_DESIGNS[0]!;
}

export interface DailyBonusCardRenderOptions {
  selection?: DailyBonusCardSelection | null;
  theme?: DailyBonusCardThemeId;
  designId?: string;
  /** Optional transparent character layer (PNG/WebP buffer). Corrupt data throws. */
  characterImage?: Buffer | null;
  /** Focal point 0..1 for the character layer; defaults to the candidate's, then 0.5/0.5. */
  focalX?: number;
  focalY?: number;
}

interface ThemePalette {
  bgFrom: string;
  bgTo: string;
  frame: string;
  brand: string;
  mainText: string;
  subText: string;
  totalColor: string;
  panelFill: string;
  panelStroke: string;
  rowLabel: string;
  accent: string;
  decorA: string;
  decorB: string;
}

const PALETTES: Record<DailyBonusCardThemeId, Record<string, ThemePalette>> = {
  herta: {
    'herta-classic': {
      bgFrom: '#2a1650',
      bgTo: '#171029',
      frame: '#b9a2ff',
      brand: '#cdbcf7',
      mainText: '#f2eefc',
      subText: '#bdb4d9',
      totalColor: '#f5dfa0',
      panelFill: '#14101f',
      panelStroke: '#4a3a75',
      rowLabel: '#bdb4d9',
      accent: '#b9a2ff',
      decorA: '#8f76e8',
      decorB: '#e7a7d7',
    },
    'herta-sparkle': {
      bgFrom: '#33195e',
      bgTo: '#1b0f38',
      frame: '#d3bfff',
      brand: '#e0d2ff',
      mainText: '#f6f2ff',
      subText: '#c9bde8',
      totalColor: '#f7e3a1',
      panelFill: '#171126',
      panelStroke: '#5a4690',
      rowLabel: '#c9bde8',
      accent: '#d3bfff',
      decorA: '#a68cf0',
      decorB: '#f2b8e6',
    },
    'herta-midnight': {
      bgFrom: '#1d0f3d',
      bgTo: '#0d0819',
      frame: '#9d86e8',
      brand: '#b7a4ec',
      mainText: '#ece7fa',
      subText: '#a99ccb',
      totalColor: '#eed894',
      panelFill: '#0d0a18',
      panelStroke: '#3d2f66',
      rowLabel: '#a99ccb',
      accent: '#9d86e8',
      decorA: '#7763c4',
      decorB: '#c98fc0',
    },
  },
  cyrene: {
    'cyrene-petal': {
      // Left side is a dark navy -> purple gradient so text stays readable;
      // the right side carries the pale pink / pearl / ice-blue light.
      bgFrom: '#1d2440',
      bgTo: '#3a2a52',
      frame: '#f3cfdd',
      brand: '#f6dbe7',
      mainText: '#fdf6f9',
      subText: '#d9c8de',
      totalColor: '#fff3c4',
      panelFill: '#171a2e',
      panelStroke: '#5c4a72',
      rowLabel: '#d9c8de',
      accent: '#f0b8d2',
      decorA: '#f4c3da',
      decorB: '#bcd9f2',
    },
  },
};

const escapeXml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );

const fmt = (n: number): string => n.toLocaleString('ja-JP');

/** Shrink a font size so the estimated text width fits maxWidth. CJK glyphs count full-width. */
function fitFontSize(text: string, baseSize: number, maxWidth: number): number {
  let units = 0;
  for (const ch of text) units += ch.codePointAt(0)! > 0x2e7f ? 1 : 0.56;
  const estimated = units * baseSize;
  if (estimated <= maxWidth) return baseSize;
  return Math.max(16, Math.floor((baseSize * maxWidth) / estimated));
}

/** Deterministic decoration placement (seeded by design id; no Math.random in renders). */
function seededPositions(
  seedText: string,
  count: number,
  w: number,
  h: number,
): [number, number][] {
  let state = 2166136261;
  for (const ch of seedText) {
    state ^= ch.codePointAt(0)!;
    state = Math.imul(state, 16777619);
  }
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) % 10000) / 10000;
  };
  return Array.from({ length: count }, () => [Math.round(next() * w), Math.round(next() * h)]);
}

function star(x: number, y: number, r: number, fill: string, opacity: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    pts.push(`${(x + rad * Math.cos(a)).toFixed(1)},${(y + rad * Math.sin(a)).toFixed(1)}`);
  }
  return `<polygon points="${pts.join(' ')}" fill="${fill}" opacity="${opacity}"/>`;
}

function heart(x: number, y: number, s: number, fill: string, opacity: number): string {
  return `<path d="M ${x} ${y + s * 0.9} C ${x - s * 1.2} ${y + s * 0.1}, ${x - s * 0.55} ${y - s * 0.8}, ${x} ${y - s * 0.15} C ${x + s * 0.55} ${y - s * 0.8}, ${x + s * 1.2} ${y + s * 0.1}, ${x} ${y + s * 0.9} Z" fill="${fill}" opacity="${opacity}"/>`;
}

function petal(
  x: number,
  y: number,
  s: number,
  fill: string,
  opacity: number,
  rot: number,
): string {
  return `<path d="M ${x} ${y} C ${x + s * 0.7} ${y - s * 0.5}, ${x + s * 0.7} ${y + s * 0.5}, ${x} ${y + s} C ${x - s * 0.7} ${y + s * 0.5}, ${x - s * 0.7} ${y - s * 0.5}, ${x} ${y} Z" fill="${fill}" opacity="${opacity}" transform="rotate(${rot} ${x} ${y})"/>`;
}

function decorations(design: DailyBonusCardDesignDef, p: ThemePalette): string {
  const parts: string[] = [];
  if (design.theme === 'herta') {
    // Halftone dots (original SVG pattern), right side.
    parts.push(
      `<defs><pattern id="halftone" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="6" cy="6" r="3.2" fill="${p.decorA}" opacity="0.35"/></pattern></defs>`,
      `<rect x="600" y="0" width="400" height="730" fill="url(#halftone)"/>`,
    );
    const stars = seededPositions(
      design.id + ':stars',
      design.id === 'herta-sparkle' ? 16 : 11,
      940,
      640,
    );
    for (const [x, y] of stars) parts.push(star(40 + x, 40 + y, 7 + (x % 5), p.decorB, 0.5));
    const hearts = seededPositions(
      design.id + ':hearts',
      design.id === 'herta-classic' ? 3 : 6,
      880,
      560,
    );
    for (const [x, y] of hearts) parts.push(heart(60 + x, 80 + y, 13, p.decorB, 0.4));
    // Hand-drawn style strokes.
    parts.push(
      `<path d="M 620 640 q 60 -26 130 -6 q 70 20 150 -8" fill="none" stroke="${p.accent}" stroke-width="4" stroke-linecap="round" opacity="0.55"/>`,
      `<path d="M 70 700 q 90 -18 190 -4" fill="none" stroke="${p.accent}" stroke-width="3" stroke-linecap="round" opacity="0.35"/>`,
    );
  } else {
    // Cyrene: soft light blobs, petals and ribbon arcs — all original shapes.
    parts.push(
      `<circle cx="830" cy="170" r="190" fill="${p.decorA}" opacity="0.20"/>`,
      `<circle cx="900" cy="430" r="150" fill="${p.decorB}" opacity="0.22"/>`,
      `<circle cx="730" cy="560" r="90" fill="#ffffff" opacity="0.10"/>`,
    );
    const petals = seededPositions(design.id + ':petals', 14, 900, 620);
    petals.forEach(([x, y], i) =>
      parts.push(petal(50 + x, 40 + y, 15, i % 2 ? p.decorA : '#ffffff', 0.4, (x + y) % 70)),
    );
    parts.push(
      `<path d="M 590 120 C 720 40, 880 60, 975 160" fill="none" stroke="${p.decorA}" stroke-width="5" stroke-linecap="round" opacity="0.6"/>`,
      `<path d="M 600 660 C 740 590, 880 610, 970 520" fill="none" stroke="${p.decorB}" stroke-width="5" stroke-linecap="round" opacity="0.55"/>`,
    );
  }
  return parts.join('');
}

export interface DailyBonusCardTextModel {
  stateText: string;
  totalText: string;
  totalIsCelebratory: boolean;
  balanceText: string;
  baseRow: { label: string; value: string };
  streakRow: { label: string; value: string };
  rankRow: {
    label: string;
    value: string;
    rank: number | null;
    style: 'gold' | 'silver' | 'bronze' | 'plain' | 'none';
  };
  quizRow: { label: string; value: string } | null;
  nextText: string;
}

/** All dynamic strings for the card, kept separate from drawing so tests can assert them exactly. */
export function dailyBonusCardTextModel(result: ConfirmedDailyBonus): DailyBonusCardTextModel {
  const { receipt, balance, alreadyClaimed } = result;
  const total = loginBonusEarned(result);
  const first = receipt.firstClaimReward ?? null;

  let rankRow: DailyBonusCardTextModel['rankRow'];
  if (!first) {
    rankRow = { label: '受取順位 記録なし', value: '追加報酬なし', rank: null, style: 'none' };
  } else if (first.rank === 1 || first.rank === 2 || first.rank === 3) {
    const style = first.rank === 1 ? 'gold' : first.rank === 2 ? 'silver' : 'bronze';
    rankRow = {
      label: `受取順位 ${first.rank}位`,
      value: first.points > 0 ? `+${fmt(first.points)} pt` : '追加報酬なし',
      rank: first.rank,
      style,
    };
  } else {
    rankRow = {
      label: `受取順位 ${fmt(first.rank)}位`,
      value: first.points > 0 ? `+${fmt(first.points)} pt` : '追加報酬なし',
      rank: first.rank,
      style: 'plain',
    };
  }

  const hasQuiz = receipt.quizCorrect != null || receipt.quizBonusPoints > 0;

  return {
    stateText: alreadyClaimed ? '本日は受取済み' : 'ボーナスを受け取りました！',
    // alreadyClaimed drops the celebratory big '+': it restates today's earned amount.
    totalText: alreadyClaimed ? `本日の獲得分 ${fmt(total)} pt` : `+${fmt(total)} pt`,
    totalIsCelebratory: !alreadyClaimed,
    balanceText: `保有ポイント ${fmt(balance)} pt`,
    baseRow: { label: '基本分', value: `+${fmt(receipt.rollPoints)} pt` },
    streakRow: {
      label: `連続ログイン ${fmt(receipt.streakDay)} 日`,
      value: receipt.streakReward ? `+${fmt(receipt.streakReward.points)} pt` : 'ボーナスなし',
    },
    rankRow,
    quizRow: hasQuiz
      ? { label: 'クイズ追加（別枠）', value: `+${fmt(receipt.quizBonusPoints)} pt` }
      : null,
    nextText: `次回受取 ${nextDailyBonusDate(receipt.claimDateJst)} 00:00 JST`,
  };
}

const RANK_COLORS: Record<DailyBonusCardTextModel['rankRow']['style'], string> = {
  gold: '#ffd75e',
  silver: '#e8ecf4',
  bronze: '#f0a868',
  plain: '#e9e7f5',
  none: '#9a92b5',
};

function buildBaseSvg(design: DailyBonusCardDesignDef, p: ThemePalette): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${DAILY_BONUS_CARD_WIDTH}" height="${DAILY_BONUS_CARD_HEIGHT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${p.bgFrom}"/><stop offset="1" stop-color="${p.bgTo}"/>
    </linearGradient>
  </defs>
  <rect width="1000" height="730" fill="url(#bg)"/>
  ${decorations(design, p)}
  <rect x="14" y="14" width="972" height="702" rx="26" fill="none" stroke="${p.frame}" stroke-width="2" opacity="0.8"/>
</svg>`;
}

function buildOverlaySvg(result: ConfirmedDailyBonus, p: ThemePalette): string {
  const model = dailyBonusCardTextModel(result);
  const { receipt } = result;
  const text = (
    value: string,
    x: number,
    y: number,
    size = 26,
    color: string = p.mainText,
    anchor = 'start',
    weight = 400,
  ) =>
    `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${escapeXml(value)}</text>`;

  const totalSize = model.totalIsCelebratory
    ? fitFontSize(model.totalText, 68, 520)
    : fitFontSize(model.totalText, 42, 520);
  const balanceSize = fitFontSize(model.balanceText, 27, 520);
  const quizY = model.quizRow ? 352 : 0;
  const panelY = model.quizRow ? 386 : 360;
  const rowYs = [panelY + 56, panelY + 122, panelY + 188];
  const rankColor = RANK_COLORS[model.rankRow.style];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${DAILY_BONUS_CARD_WIDTH}" height="${DAILY_BONUS_CARD_HEIGHT}">
  <defs>
    <linearGradient id="scrim" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#06040f" stop-opacity="0.55"/>
      <stop offset="0.58" stop-color="#06040f" stop-opacity="0.38"/>
      <stop offset="1" stop-color="#06040f" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="1000" height="730" fill="url(#scrim)"/>
  <g font-family="Noto Sans CJK JP, Noto Sans JP, Yu Gothic, sans-serif">
  ${text('HERTA / DAILY BONUS', 58, 66, 23, p.brand, 'start', 700)}
  ${text(receipt.claimDateJst, 566, 66, 22, p.subText, 'end')}
  ${text(model.stateText, 58, 130, fitFontSize(model.stateText, 33, 520), p.mainText, 'start', 700)}
  ${text(model.totalText, 58, 218, totalSize, p.totalColor, 'start', 700)}
  ${text(model.balanceText, 58, 268, balanceSize, p.mainText)}
  ${
    model.quizRow
      ? `<rect x="48" y="${quizY - 30}" width="552" height="46" rx="12" fill="none" stroke="${p.accent}" stroke-width="1.5" stroke-dasharray="6 4"/>
  ${text(model.quizRow.label, 68, quizY, 22, p.subText)}
  ${text(model.quizRow.value, 580, quizY, 22, p.mainText, 'end', 700)}`
      : ''
  }
  <rect x="48" y="${panelY}" width="552" height="224" rx="18" fill="${p.panelFill}" fill-opacity="0.92" stroke="${p.panelStroke}" stroke-width="1.5"/>
  ${text(model.baseRow.label, 72, rowYs[0]!, 25, p.rowLabel)}
  ${text(model.baseRow.value, 576, rowYs[0]!, 25, p.mainText, 'end', 700)}
  <path d="M72 ${panelY + 82} H576" stroke="${p.panelStroke}" stroke-width="1"/>
  ${text(model.streakRow.label, 72, rowYs[1]!, 25, p.rowLabel)}
  ${text(model.streakRow.value, 576, rowYs[1]!, 25, model.streakRow.value.startsWith('+') ? p.mainText : p.subText, 'end', 700)}
  <path d="M72 ${panelY + 148} H576" stroke="${p.panelStroke}" stroke-width="1"/>
  ${model.rankRow.rank !== null && model.rankRow.rank <= 3 ? `<circle cx="86" cy="${rowYs[2]! - 9}" r="13" fill="${rankColor}"/>${text(String(model.rankRow.rank), 86, rowYs[2]! - 2, 17, '#241a08', 'middle', 700)}` : ''}
  ${text(model.rankRow.label, model.rankRow.rank !== null && model.rankRow.rank <= 3 ? 110 : 72, rowYs[2]!, 25, rankColor)}
  ${text(model.rankRow.value, 576, rowYs[2]!, 25, rankColor, 'end', 700)}
  ${text(model.nextText, 58, 668, 24, p.brand)}
  ${text('Member・Discord共通 — どちらからでも受け取れます', 58, 700, 21, p.subText)}
  </g></svg>`;
}

// Bound raster work across all Guilds. Busy renders fall back to text without queuing PII.
let activeRenders = 0;

export async function renderDailyBonusCard(
  result: ConfirmedDailyBonus,
  options: DailyBonusCardRenderOptions = {},
): Promise<Buffer> {
  if (activeRenders >= 2) throw new Error('DailyBonusCardBusy');
  activeRenders++;
  try {
    // Leave the theme unspecified when neither the selection nor the caller
    // named one: defaulting to 'herta' here would make the resolver reject
    // an explicit designId from another theme as cross-theme. The resolver
    // itself falls back to Herta when no design is identified either.
    const theme = options.selection?.theme ?? options.theme;
    const design = resolveDailyBonusCardDesign(
      options.selection?.designId ?? options.designId,
      theme,
    );
    const palette =
      PALETTES[design.theme][design.id] ??
      PALETTES[design.theme][DAILY_BONUS_CARD_DESIGNS.find((d) => d.theme === design.theme)!.id]!;

    const basePng = await sharp(Buffer.from(buildBaseSvg(design, palette)))
      .png()
      .toBuffer();

    const composites: OverlayOptions[] = [];

    const characterImage = options.characterImage ?? null;
    if (characterImage) {
      // Corrupt assets throw here (sharp cannot read metadata) -> caller falls back.
      const meta = await sharp(characterImage).metadata();
      if (!meta.width || !meta.height) throw new Error('DailyBonusCardAssetCorrupt');
      // Character box: right ~40% of the card. Aspect ratio is preserved.
      const box = { x: 618, y: 118, w: 364, h: 492 };
      const resized = await sharp(characterImage)
        .resize(box.w, box.h, { fit: 'inside' })
        .png()
        .toBuffer();
      const resizedMeta = await sharp(resized).metadata();
      const w = resizedMeta.width ?? box.w;
      const h = resizedMeta.height ?? box.h;
      const focalX = options.focalX ?? options.selection?.candidate.focalX ?? 0.5;
      const focalY = options.focalY ?? options.selection?.candidate.focalY ?? 0.5;
      composites.push({
        input: resized,
        left: box.x + Math.round(Math.min(1, Math.max(0, focalX)) * (box.w - w)),
        top: box.y + Math.round(Math.min(1, Math.max(0, focalY)) * (box.h - h)),
      });
    }

    // Readability shadow + dynamic text always render above the character.
    const overlayPng = await sharp(Buffer.from(buildOverlaySvg(result, palette)))
      .png()
      .toBuffer();
    composites.push({ input: overlayPng, left: 0, top: 0 });

    return await sharp(basePng).composite(composites).png({ compressionLevel: 9 }).toBuffer();
  } finally {
    activeRenders--;
  }
}
