import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import type { HoyolabEndgameEntry, HoyolabProgressSnapshot } from './game-accounts-ivrm.js';
import {
  PROGRESS_HEADER_TEXT_X_WITH_AVATAR,
  loadProgressAvatarDataUri,
  progressAvatarSvg,
} from './game-progress-avatar.js';

/**
 * ZZZ progress image card (#1089): the Zenless Zone Zero sibling of
 * the Genshin (#1010) and Star Rail (#1079) progress cards, rendering
 * the stored HoYoLAB progress snapshot as a 1600x900 PNG in the same
 * sharp style. ZZZ snapshots carry no nickname, no numeric player
 * level and no per-area exploration, so the layout follows the
 * approved mock: the Inter-Knot reputation string (the only level-like
 * value, shown verbatim, never parsed) in a panel where the other
 * games put their headline metric, the four summary stats the
 * snapshot actually has, and the two endgame modes as side-by-side
 * cards. Shiyu Defense reports its metrics in the snapshot detail
 * (ratings / fastest clear) because the current hadal payload leaves
 * the summary scalars null. Endgame modes without an attempt this
 * schedule (hasData=false, or no entry at all) render as a grayed
 * 未挑戦 card instead of being dropped. The plugin falls back to the
 * text embed when rendering throws, so every failure here is safe.
 */

export const ZZZ_PROGRESS_CARD_WIDTH = 1600;
export const ZZZ_PROGRESS_CARD_HEIGHT = 900;
export const ZZZ_PROGRESS_CARD_FILE_NAME = 'zzz-progress-card.png';

const BACKGROUND_PATH = fileURLToPath(
  new URL('../../assets/game-progress/zzz-new-eridu.webp', import.meta.url),
);

const FONT_STACK = "'Noto Sans CJK JP','Noto Sans JP','Yu Gothic',sans-serif";
const FG = '#f5f5f7';
const MUTED = '#c9c9d4';
const SUBTLE = '#9298ad';
const ORANGE = '#ff9a3d';
const TEAL = '#5ad8e6';
const GOLD = '#ffc94d';
const NO_DATA_ACCENT = '#5a6274';
const NO_DATA_TEXT = '#8a90a3';
const SURFACE = 'rgba(13,16,32,0.80)';
const PANEL = 'rgba(13,16,32,0.55)';
const LINE = 'rgba(255,255,255,0.16)';

export interface ZzzProgressCardInput {
  snapshot: HoyolabProgressSnapshot;
  uid: string;
  /** Pre-formatted JST label (see formatJstDateTime in game-accounts-core). */
  fetchedAtLabel: string;
  /**
   * Discord avatar URL of the invoking user (#1114). When it loads, the
   * header shows the circular avatar left of the title block; null,
   * omitted or unloadable renders the previous header instead.
   */
  avatarUrl?: string | null;
}

export interface ZzzEndgameCardModel {
  kind: 'shiyu_defense' | 'deadly_assault';
  name: string;
  englishName: string;
  kanji: string;
  /** Accent color, already swapped for the gray no-data tone when hasData is false. */
  accent: string;
  hasData: boolean;
  /** Main metric label (評価 / 到達 / 合計スコア). */
  label: string;
  /** Main metric text, or 未挑戦 when the mode has no attempt this schedule. */
  value: string;
  /** Deadly Assault only: stars earned, when the snapshot reports them. */
  stars: number | null;
  /** Sub-line metrics in display order (最速クリア / フロンティア / 上位). */
  subMetrics: string[];
}

export interface ZzzProgressCardModel {
  playerLine: string;
  fetchedAtLabel: string;
  /** Inter-Knot reputation verbatim (e.g. "インターノットレベル 55"), or null when absent. */
  reputation: string | null;
  /** Only the stats the snapshot actually carries; missing stats are omitted, never zero-filled. */
  tiles: { label: string; value: string }[];
  endgame: ZzzEndgameCardModel[];
}

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!,
  );
}

function truncateChars(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value;
}

function statNumber(snapshot: HoyolabProgressSnapshot, key: string): number | null {
  const value = snapshot.stats[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatCount(value: number): string {
  return value.toLocaleString('ja-JP');
}

/** Seconds as M:SS (Shiyu Defense fastest clear). */
function formatClearSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** Shiyu Defense ratings in the Web view's format: `S×6 ・ A×1`. */
function formatRatings(ratings: Record<string, number>): string {
  return Object.entries(ratings)
    .map(([grade, count]) => `${grade}×${count}`)
    .join(' ・ ');
}

function buildTiles(snapshot: HoyolabProgressSnapshot): ZzzProgressCardModel['tiles'] {
  const tiles: ZzzProgressCardModel['tiles'] = [];
  const activeDays = statNumber(snapshot, 'activeDays');
  if (activeDays !== null) tiles.push({ label: '活動日数', value: `${formatCount(activeDays)}日` });
  const achievements = statNumber(snapshot, 'achievements');
  if (achievements !== null) {
    tiles.push({ label: 'アチーブメント', value: formatCount(achievements) });
  }
  const characters = statNumber(snapshot, 'characters');
  if (characters !== null) {
    tiles.push({ label: '所持エージェント', value: `${formatCount(characters)}体` });
  }
  const bangboos = statNumber(snapshot, 'bangboos');
  if (bangboos !== null) tiles.push({ label: '所持ボンプー', value: `${formatCount(bangboos)}体` });
  return tiles;
}

const ENDGAME_DEFS: ReadonlyArray<{
  kind: ZzzEndgameCardModel['kind'];
  name: string;
  englishName: string;
  kanji: string;
  accent: string;
}> = [
  {
    kind: 'shiyu_defense',
    name: '式輿防衛戦',
    englishName: 'Shiyu Defense',
    kanji: '式',
    accent: ORANGE,
  },
  {
    kind: 'deadly_assault',
    name: '危局強襲戦',
    englishName: 'Deadly Assault',
    kanji: '危',
    accent: TEAL,
  },
];

function buildEndgameCard(
  def: (typeof ENDGAME_DEFS)[number],
  entry: HoyolabEndgameEntry | undefined,
  snapshot: HoyolabProgressSnapshot,
): ZzzEndgameCardModel {
  const base = {
    kind: def.kind,
    name: def.name,
    englishName: def.englishName,
    kanji: def.kanji,
  };
  if (entry?.hasData !== true) {
    return {
      ...base,
      accent: NO_DATA_ACCENT,
      hasData: false,
      label: '',
      value: '未挑戦',
      stars: null,
      subMetrics: [],
    };
  }
  if (def.kind === 'shiyu_defense') {
    const subMetrics: string[] = [];
    if (entry.fastestClearSeconds != null) {
      subMetrics.push(`最速クリア ${formatClearSeconds(entry.fastestClearSeconds)}`);
    }
    const frontiers = statNumber(snapshot, 'shiyuFrontiers');
    if (frontiers !== null) subMetrics.push(`フロンティア ${formatCount(frontiers)}`);
    // The current Shiyu payload (hadal_info_v2) leaves every summary
    // scalar null; the ratings from the detail are the headline. Older
    // v1-shaped snapshots only carry maxFloor, which then takes over.
    if (entry.ratings && Object.keys(entry.ratings).length > 0) {
      return {
        ...base,
        accent: def.accent,
        hasData: true,
        label: '評価',
        value: formatRatings(entry.ratings),
        stars: null,
        subMetrics,
      };
    }
    return {
      ...base,
      accent: def.accent,
      hasData: true,
      label: '到達',
      value: entry.maxFloor ?? '—',
      stars: null,
      subMetrics,
    };
  }
  const subMetrics: string[] = [];
  if (entry.rankPercent) subMetrics.push(`上位 ${entry.rankPercent}`);
  return {
    ...base,
    accent: def.accent,
    hasData: true,
    label: '合計スコア',
    value: entry.totalScore === null ? '—' : formatCount(entry.totalScore),
    stars: entry.totalStars,
    subMetrics,
  };
}

export function buildZzzProgressCardModel(input: ZzzProgressCardInput): ZzzProgressCardModel {
  const { snapshot } = input;
  const reputation = snapshot.stats['interKnotReputation'];
  return {
    playerLine: `UID ${input.uid}`,
    fetchedAtLabel: input.fetchedAtLabel,
    reputation: typeof reputation === 'string' && reputation ? truncateChars(reputation, 24) : null,
    tiles: buildTiles(snapshot),
    endgame: ENDGAME_DEFS.map((def) =>
      buildEndgameCard(
        def,
        snapshot.endgame.find((entry) => entry.kind === def.kind),
        snapshot,
      ),
    ),
  };
}

function text(
  x: number,
  y: number,
  value: string,
  size = 14,
  fill = FG,
  weight = 400,
  anchor: 'start' | 'middle' | 'end' = 'start',
): string {
  return `<text x="${x}" y="${y}" font-family="${FONT_STACK}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${escapeXml(value)}</text>`;
}

export function buildZzzProgressCardSvg(
  model: ZzzProgressCardModel,
  backgroundDataUri: string | null,
  avatarDataUri: string | null = null,
): string {
  const W = ZZZ_PROGRESS_CARD_WIDTH;
  const H = ZZZ_PROGRESS_CARD_HEIGHT;
  let s = `<rect width="${W}" height="${H}" fill="#0d1020"/>`;
  if (backgroundDataUri) {
    s += `<image href="${backgroundDataUri}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`;
  }
  s += `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a0c1e" stop-opacity="0.40"/><stop offset="0.45" stop-color="#0a0c1e" stop-opacity="0.62"/><stop offset="1" stop-color="#0a0c1e" stop-opacity="0.88"/></linearGradient><linearGradient id="neonGrad" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${ORANGE}" stop-opacity="0.15"/><stop offset="0.5" stop-color="${ORANGE}"/><stop offset="1" stop-color="${TEAL}" stop-opacity="0.15"/></linearGradient></defs>`;
  s += `<rect width="${W}" height="${H}" fill="url(#shade)"/>`;
  s += `<rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="30" fill="none" stroke="#a8c8ff" stroke-width="2" opacity="0.7"/>`;

  // Header (#1114: the invoker's Discord avatar left of the title block
  // when one was loaded; both header lines shift right to make room)
  const headerTextX = avatarDataUri ? PROGRESS_HEADER_TEXT_X_WITH_AVATAR : 56;
  s += progressAvatarSvg(avatarDataUri);
  s += text(headerTextX, 78, 'ゼンレスゾーンゼロの戦績', 40, FG, 800);
  s += text(headerTextX, 112, model.playerLine, 17, MUTED);
  s += `<rect x="1212" y="44" width="332" height="42" rx="21" fill="rgba(255,154,61,0.14)"/>`;
  s += text(1378, 72, `取得 ${model.fetchedAtLabel}`, 15, ORANGE, 700, 'middle');

  // Inter-Knot reputation panel (where the other games put their
  // headline metric; ZZZ has no numeric level to emblem).
  s += `<rect x="56" y="140" width="420" height="208" rx="16" fill="${SURFACE}" stroke="${LINE}"/>`;
  s += `<circle cx="90" cy="176" r="10" fill="${ORANGE}"/>`;
  s += text(110, 184, '名声', 15, FG, 800);
  s += text(80, 244, model.reputation ?? '—', 27, FG, 800);
  s += text(80, 276, 'Inter-Knot Reputation', 12, SUBTLE);
  for (const [dx, color] of [
    [92, ORANGE],
    [118, TEAL],
    [144, ORANGE],
  ] as const) {
    s += `<rect x="${dx - 5}" y="316" width="10" height="10" fill="${color}" transform="rotate(45 ${dx} 321)"/>`;
  }

  // Summary tiles (2 rows x 2, only the stats the snapshot carries)
  model.tiles.forEach((tile, i) => {
    const x = 500 + (i % 2) * 532;
    const y = 140 + Math.floor(i / 2) * 112;
    s += `<rect x="${x}" y="${y}" width="508" height="96" rx="16" fill="${SURFACE}" stroke="${LINE}"/>`;
    s += text(x + 22, y + 34, tile.label, 14, SUBTLE);
    s += text(x + 22, y + 74, tile.value, 26, FG, 800);
  });

  // Endgame panel (two modes side by side)
  s += `<rect x="40" y="388" width="1520" height="352" rx="18" fill="${PANEL}"/>`;
  s += text(56, 416, 'エンドコンテンツ', 22, FG, 800);
  s += text(266, 416, '評価 ・ 最速クリア ・ 合計スコア', 14, SUBTLE);
  model.endgame.forEach((card, i) => {
    const x = 56 + i * 760;
    const y = 440;
    const w = 736;
    const h = 264;
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${SURFACE}" stroke="${LINE}"/>`;
    s += text(x + w - 28, y + h - 24, card.kanji, 110, 'rgba(255,255,255,0.05)', 800, 'end');
    s += `<circle cx="${x + 38}" cy="${y + 40}" r="10" fill="${card.accent}"/>`;
    s += text(x + 58, y + 48, card.name, 20, card.hasData ? FG : MUTED, 800);
    if (!card.hasData) {
      s += text(x + 24, y + 150, '未挑戦', 40, NO_DATA_TEXT, 800);
      s += text(x + 24, y + 182, '今期はまだ挑戦していません', 14, SUBTLE);
    } else {
      s += text(x + 24, y + 104, card.label, 13, SUBTLE);
      s += text(x + 24, y + 158, card.value, 44, FG, 800);
      if (card.stars !== null) {
        s += text(x + w - 24, y + 158, `★ ${card.stars}`, 30, GOLD, 800, 'end');
      }
      card.subMetrics.forEach((metric, j) => {
        s += text(x + 24 + j * 276, y + 196, metric, 16, MUTED);
      });
    }
    s += `<rect x="${x + 24}" y="${y + 216}" width="${w - 48}" height="1" fill="${LINE}"/>`;
    s += text(x + 24, y + 242, card.englishName, 12, SUBTLE);
  });

  // New Eridu neon decoration (bottom band)
  s += `<rect x="56" y="790" width="1488" height="3" fill="url(#neonGrad)"/>`;
  [56, 428, 800, 1172, 1544].forEach((dx, i) => {
    if (i === 2) {
      s += `<circle cx="${dx}" cy="791" r="9" fill="${ORANGE}"/>`;
    } else {
      s += `<circle cx="${dx}" cy="791" r="6" fill="#0d1020" stroke="${i % 2 ? TEAL : ORANGE}" stroke-width="2"/>`;
    }
  });

  s += text(56, 852, 'game progress ・ Herta', 13, SUBTLE);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${s}</svg>`;
}

async function loadBackgroundDataUri(): Promise<string | null> {
  try {
    const bytes = await readFile(BACKGROUND_PATH);
    // librsvg (sharp's SVG rasterizer) cannot rasterize WebP data URIs and
    // silently drops the <image>, leaving a flat card (#1036). Re-encode
    // the asset as JPEG, which librsvg does paint, before embedding it.
    const jpeg = await sharp(bytes).jpeg({ quality: 82 }).toBuffer();
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    // A missing decorative asset must not prevent the card (fortune-card pattern);
    // the plugin still falls back to the text embed if the render itself fails.
    return null;
  }
}

export async function renderZzzProgressCard(input: ZzzProgressCardInput): Promise<Buffer> {
  const model = buildZzzProgressCardModel(input);
  const [background, avatar] = await Promise.all([
    loadBackgroundDataUri(),
    loadProgressAvatarDataUri(input.avatarUrl),
  ]);
  const svg = buildZzzProgressCardSvg(model, background, avatar);
  return sharp(Buffer.from(svg)).png().toBuffer();
}
