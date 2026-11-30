import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { formatPercent } from './game-accounts-core.js';
import type { HoyolabEndgameEntry, HoyolabProgressSnapshot } from './game-accounts-ivrm.js';
import {
  PROGRESS_HEADER_TEXT_X_WITH_AVATAR,
  loadProgressAvatarDataUri,
  progressAvatarSvg,
} from './game-progress-avatar.js';

/**
 * Genshin progress image card (#1010): renders the stored HoYoLAB
 * progress snapshot as a 1600x900 PNG in the same sharp style as the
 * other bot cards, replacing the text embed for `/game progress`
 * (genshin only). The layout follows the approved mock (ナド・クライ風
 * 「霜月の祠」背景): overall-exploration donut, six summary tiles, an
 * endgame band with the three Genshin modes side by side (G3),
 * exploration bars sorted high to low in three columns, 0% areas
 * folded into chips and a stacked chest bar. The header shows the
 * invoking user's Discord avatar (#1114, shared with the Star Rail /
 * ZZZ cards via game-progress-avatar). The plugin falls back to
 * the text embed when rendering throws, so every failure here is safe.
 */

export const GENSHIN_PROGRESS_CARD_WIDTH = 1600;
export const GENSHIN_PROGRESS_CARD_HEIGHT = 900;
export const GENSHIN_PROGRESS_CARD_FILE_NAME = 'genshin-progress-card.png';

const BACKGROUND_PATH = fileURLToPath(
  new URL('../../assets/game-progress/nodkrai-frostmoon-shrine.webp', import.meta.url),
);

const FONT_STACK = "'Noto Sans CJK JP','Noto Sans JP','Yu Gothic',sans-serif";
const FG = '#f5f5f7';
const MUTED = '#c7c7cc';
const SUBTLE = '#8b93a7';
const TEAL = '#5ad8e6';
const GREEN = '#57f287';
const GOLD = '#ffc94d';
const PURPLE = '#c39bff';
const PINK = '#ff8fb3';
const SURFACE = 'rgba(13,18,30,0.80)';
const LINE = 'rgba(255,255,255,0.16)';

/** Bars fit three columns of 5 rows; lower positives beyond that are counted, not drawn. */
const MAX_AREA_BARS = 15;

export interface GenshinProgressCardInput {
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

export interface GenshinProgressAreaBar {
  name: string;
  percent: number;
}

export interface GenshinProgressChestSegment {
  label: string;
  shortLabel: string;
  count: number;
  color: string;
}

export interface GenshinEndgameCardModel {
  kind: 'spiral_abyss' | 'imaginarium_theater' | 'stygian_onslaught';
  name: string;
  englishName: string;
  kanji: string;
  /** Accent color, already swapped for the gray no-data tone when hasData is false. */
  accent: string;
  /** Primary metric line (G1 embed wording, first parts), or 未挑戦. */
  value: string;
  /** Secondary detail line (G1 embed wording, remaining parts). */
  detail: string;
  hasData: boolean;
}

export interface GenshinProgressCardModel {
  playerLine: string;
  fetchedAtLabel: string;
  endgame: GenshinEndgameCardModel[];
  /** Mean of the measured areas, or null when nothing was measured. */
  overallPercent: number | null;
  measuredAreaCount: number;
  bars: GenshinProgressAreaBar[];
  omittedBarCount: number;
  untouched: string[];
  untouchedLabel: string;
  tiles: { label: string; value: string }[];
  chestTotal: number | null;
  chestSegments: GenshinProgressChestSegment[];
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

/** One decimal at most, dropping a trailing .0 (same rule as the text embed). */
function formatOverallPercent(percent: number): string {
  const rounded = Math.round(percent * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}` : rounded.toFixed(1);
}

const CHEST_DEFS: ReadonlyArray<{
  label: string;
  shortLabel: string;
  key: string;
  color: string;
}> = [
  { label: '普通の宝箱', shortLabel: '普通', key: 'commonChests', color: '#8b93a7' },
  { label: '精巧な宝箱', shortLabel: '精巧', key: 'exquisiteChests', color: TEAL },
  { label: '貴重な宝箱', shortLabel: '貴重', key: 'preciousChests', color: GREEN },
  { label: '豪華な宝箱', shortLabel: '豪華', key: 'luxuriousChests', color: GOLD },
  { label: '珍奇な宝箱', shortLabel: '珍奇', key: 'magicChests', color: PINK },
];

function buildTiles(snapshot: HoyolabProgressSnapshot): GenshinProgressCardModel['tiles'] {
  const count = (key: string, suffix = ''): string => {
    const value = statNumber(snapshot, key);
    return value === null ? '—' : `${formatCount(value)}${suffix}`;
  };
  const abyss = snapshot.endgame.find((entry) => entry.kind === 'spiral_abyss');
  const abyssValue =
    abyss && abyss.hasData
      ? `到達 ${abyss.maxFloor ?? '—'} ・ ★${abyss.totalStars ?? 0}`
      : '記録なし';
  return [
    { label: '活動日数', value: count('activeDays', '日') },
    { label: 'アチーブメント', value: count('achievements') },
    { label: '所持キャラクター', value: count('characters', '体') },
    { label: 'ワープポイント', value: count('waypoints') },
    { label: '秘境', value: count('domains') },
    { label: '深境螺旋', value: abyssValue },
  ];
}

const NO_DATA_ACCENT = '#5a6274';

/** 幻想シアターの難易度名 (HoYoLAB の difficulty_id 1-5)。G1 の Embed 定義と同一。 */
const THEATER_DIFFICULTY_LABELS: Record<number, string> = {
  1: '簡単',
  2: '普通',
  3: 'ハード',
  4: '幻想',
  5: 'アルカナ',
};

/** G1 の Embed (formatClearSeconds) と同じ m:ss 表記。 */
function formatClearSeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const GENSHIN_ENDGAME_DEFS: ReadonlyArray<{
  kind: GenshinEndgameCardModel['kind'];
  name: string;
  englishName: string;
  kanji: string;
  accent: string;
}> = [
  {
    kind: 'spiral_abyss',
    name: '深境螺旋',
    englishName: 'Spiral Abyss',
    kanji: '螺',
    accent: PURPLE,
  },
  {
    kind: 'imaginarium_theater',
    name: '幻想シアター',
    englishName: 'Imaginarium Theater',
    kanji: '幻',
    accent: PINK,
  },
  {
    kind: 'stygian_onslaught',
    name: '幽境の激戦',
    englishName: 'Stygian Onslaught',
    kanji: '幽',
    accent: TEAL,
  },
];

/**
 * Endgame band cards (G3). The wording mirrors the G1 text embed
 * (formatGenshinEndgameValue) split into a primary line and a detail
 * line; modes without an attempt this schedule (hasData=false, or no
 * entry at all) render grayed as 未挑戦, the Star Rail / ZZZ convention.
 */
function buildEndgameCard(
  def: (typeof GENSHIN_ENDGAME_DEFS)[number],
  entry: HoyolabEndgameEntry | undefined,
): GenshinEndgameCardModel {
  const base = {
    kind: def.kind,
    name: def.name,
    englishName: def.englishName,
    kanji: def.kanji,
  };
  if (!entry || entry.hasData !== true) {
    return {
      ...base,
      accent: NO_DATA_ACCENT,
      value: '未挑戦',
      detail: '今期の記録はまだありません',
      hasData: false,
    };
  }
  let valueParts: string[] = [];
  let detailParts: string[] = [];
  if (def.kind === 'spiral_abyss') {
    valueParts = [`到達 ${entry.maxFloor ?? '—'}`];
    detailParts = [`獲得スター ★ ${entry.totalStars ?? 0} / 36`];
  } else if (def.kind === 'imaginarium_theater') {
    if (entry.maxRoundId != null) valueParts.push(`第${entry.maxRoundId}幕`);
    if (entry.medalNum != null) valueParts.push(`メダル ${formatCount(entry.medalNum)}`);
    if (entry.difficultyId != null) {
      detailParts.push(
        `難易度 ${THEATER_DIFFICULTY_LABELS[entry.difficultyId] ?? entry.difficultyId}`,
      );
    }
    if (entry.heraldry != null) detailParts.push(`紋章 ${formatCount(entry.heraldry)}`);
  } else {
    if (entry.bestDifficulty != null) valueParts.push(`難易度 ${entry.bestDifficulty}`);
    if (entry.bestSeconds != null) {
      detailParts.push(`ベストタイム ${formatClearSeconds(entry.bestSeconds)}`);
    }
  }
  if (valueParts.length === 0) {
    valueParts = detailParts.length > 0 ? detailParts : ['記録あり'];
    detailParts = [];
  }
  return {
    ...base,
    accent: def.accent,
    value: valueParts.join(' ・ '),
    detail: detailParts.join(' ・ '),
    hasData: true,
  };
}

function buildEndgameCards(snapshot: HoyolabProgressSnapshot): GenshinEndgameCardModel[] {
  return GENSHIN_ENDGAME_DEFS.map((def) =>
    buildEndgameCard(
      def,
      snapshot.endgame.find((entry) => entry.kind === def.kind),
    ),
  );
}

export function buildGenshinProgressCardModel(
  input: GenshinProgressCardInput,
): GenshinProgressCardModel {
  const { snapshot } = input;
  const measured = snapshot.explorations
    .map((area, index) => ({ area, index }))
    .filter(
      (entry): entry is { area: typeof entry.area; index: number } =>
        entry.area.percent !== null && Number.isFinite(entry.area.percent),
    );
  const overallPercent =
    measured.length > 0
      ? measured.reduce((sum, entry) => sum + (entry.area.percent ?? 0), 0) / measured.length
      : null;
  const sortedPositives = measured
    .filter((entry) => (entry.area.percent ?? 0) > 0)
    .sort((a, b) => (b.area.percent ?? 0) - (a.area.percent ?? 0) || a.index - b.index);
  const bars = sortedPositives.slice(0, MAX_AREA_BARS).map((entry) => ({
    name: entry.area.name ?? '名称不明のエリア',
    percent: entry.area.percent ?? 0,
  }));
  const zeroNames = measured
    .filter((entry) => entry.area.percent === 0)
    .map((entry) => entry.area.name ?? '名称不明のエリア');
  const unmeasuredNames = snapshot.explorations
    .filter((area) => area.percent === null)
    .map((area) => area.name ?? '名称不明のエリア');
  const untouched = [...zeroNames, ...unmeasuredNames];

  const chestSegments = CHEST_DEFS.flatMap((def) => {
    const count = statNumber(snapshot, def.key);
    return count === null
      ? []
      : [{ label: def.label, shortLabel: def.shortLabel, count, color: def.color }];
  });
  const chestTotal =
    statNumber(snapshot, 'totalChests') ??
    (chestSegments.length > 0
      ? chestSegments.reduce((sum, segment) => sum + segment.count, 0)
      : null);

  const playerParts: string[] = [];
  if (snapshot.player.nickname) playerParts.push(truncateChars(snapshot.player.nickname, 24));
  if (snapshot.player.level !== null) playerParts.push(`冒険ランク ${snapshot.player.level}`);
  playerParts.push(`UID ${input.uid}`);

  return {
    playerLine: playerParts.join(' ・ '),
    fetchedAtLabel: input.fetchedAtLabel,
    endgame: buildEndgameCards(snapshot),
    overallPercent,
    measuredAreaCount: measured.length,
    bars,
    omittedBarCount: sortedPositives.length - bars.length,
    untouched,
    untouchedLabel: unmeasuredNames.length > 0 ? '未着手・未計測' : '未着手（0%）',
    tiles: buildTiles(snapshot),
    chestTotal,
    chestSegments,
  };
}

function barColor(percent: number): string {
  if (percent >= 99) return GOLD;
  if (percent >= 35) return GREEN;
  if (percent >= 20) return TEAL;
  if (percent >= 10) return '#7aa8ff';
  return PURPLE;
}

type AreaIconKind = 'anemo' | 'geo' | 'electro' | 'dendro' | 'hydro' | 'pyro' | 'cryo' | 'moon';

interface AreaIcon {
  kind: AreaIconKind;
  color: string;
}

const AREA_ICONS: Readonly<Record<string, AreaIcon>> = {
  モンド: { kind: 'anemo', color: '#74E2C3' },
  風止みの山: { kind: 'anemo', color: '#74E2C3' },
  ドラゴンスパイン: { kind: 'anemo', color: '#74E2C3' },
  璃月: { kind: 'geo', color: '#FAB632' },
  層岩巨淵: { kind: 'geo', color: '#FAB632' },
  '層岩巨淵・地下鉱区': { kind: 'geo', color: '#FAB632' },
  沈玉の谷: { kind: 'geo', color: '#FAB632' },
  '沈玉の谷・上谷': { kind: 'geo', color: '#FAB632' },
  '沈玉の谷・南峰': { kind: 'geo', color: '#FAB632' },
  来歆山: { kind: 'geo', color: '#FAB632' },
  稲妻: { kind: 'electro', color: '#B18CFF' },
  淵下宮: { kind: 'electro', color: '#B18CFF' },
  スメール: { kind: 'dendro', color: '#A5C83B' },
  フォンテーヌ: { kind: 'hydro', color: '#4CC2F1' },
  往日の海: { kind: 'hydro', color: '#4CC2F1' },
  ナタ: { kind: 'pyro', color: '#FF7B4B' },
  古の聖山: { kind: 'pyro', color: '#FF7B4B' },
  スネージナヤ: { kind: 'cryo', color: '#9FD6E3' },
  'ナド・クライ': { kind: 'moon', color: '#8FE3FF' },
};

function areaIcon(name: string): AreaIcon | null {
  return AREA_ICONS[name] ?? null;
}

function glyphSvg(icon: AreaIcon): string {
  const c = icon.color;
  const stroke = `fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`;
  switch (icon.kind) {
    case 'anemo':
      return `<path d="M4.5 9.2C8 5.6 13.2 4.4 18.8 6.1c-.8 3.6-3.8 6-8.2 6H6.2" ${stroke}/><path d="M5.2 15.2c3 2.8 7.4 3.6 11.6 1.7M15.8 12.4c1.8.5 2.7 1.7 2.5 3.5" ${stroke}/>`;
    case 'geo':
      return `<polygon points="12,3.5 19,12 12,20.5 5,12" fill="${c}"/><polygon points="12,7.2 15.8,12 12,16.8 8.2,12" fill="none" stroke="#101620" stroke-width="1.3" opacity="0.55"/>`;
    case 'electro':
      return `<polygon points="13.2,3 6.4,13.1 10.8,13.1 9.9,21 17.8,10.4 13.3,10.4" fill="${c}"/>`;
    case 'dendro':
      return `<path d="M19.2 4.8C11.5 4.7 6.4 8.8 5 16.9c-.1.8-.1 1.5 0 2.3 7.9.7 13.7-4.9 14.2-14.4Z" fill="${c}"/><path d="M7.2 16.8C9.8 12.9 13 9.7 16.9 7.1" fill="none" stroke="#101620" stroke-width="1.4" stroke-linecap="round" opacity="0.55"/>`;
    case 'hydro':
      return `<path d="M12 3.2C12 3.2 5.9 10 5.9 14.2a6.1 6.1 0 0 0 12.2 0C18.1 10 12 3.2 12 3.2Z" fill="${c}"/><path d="M9.2 14.6a3 3 0 0 0 2 3.3" fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round"/>`;
    case 'pyro':
      return `<path d="M12.1 2.9c.8 3.1-.6 4.8-1.8 6.5-1.1 1.5-2.1 2.9-2.1 5a4.9 4.9 0 0 0 9.8 0c0-2-1-3.6-2-5.1-.4 1-1 1.8-1.9 2.3.3-2.8-.6-5.7-2-7.7Z" fill="${c}"/><path d="M12 20.2a3 3 0 0 1-3-3c0-1.3.8-2.3 1.5-3.3.5-.7 1-1.4 1.5-2.4.5 1 .9 1.8 1.4 2.5.7 1 1.6 2 1.6 3.2a3 3 0 0 1-3 3Z" fill="#FFD166" opacity="0.9"/>`;
    case 'cryo':
      return `<path d="M12 3.8v16.4M5.1 8l13.8 8M18.9 8L5.1 16M12 3.8l-2 2.2M12 3.8l2 2.2M12 20.2l-2-2.2M12 20.2l2-2.2" fill="none" stroke="${c}" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/>`;
    case 'moon':
      return `<path d="M17.3 3.7a8.9 8.9 0 1 0 3 12.5A7.1 7.1 0 0 1 17.3 3.7Z" fill="${c}"/>`;
  }
}

function areaBadgeSvg(name: string, cx: number, cy: number, radius = 11): string {
  const icon = areaIcon(name);
  if (!icon) return '';
  const scale = radius / 11;
  return (
    `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="#0d1422" fill-opacity="0.94" stroke="${icon.color}" stroke-opacity="0.78" stroke-width="1.2"/>` +
    `<g transform="translate(${cx - 12 * scale} ${cy - 12 * scale}) scale(${scale})">${glyphSvg(icon)}</g>`
  );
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

function bar(x: number, y: number, width: number, percent: number, height = 10): string {
  const color = barColor(percent);
  const filled = percent > 0 ? Math.max(10, (width * Math.min(100, percent)) / 100) : 0;
  return (
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="5" fill="rgba(255,255,255,0.10)"/>` +
    (filled > 0
      ? `<rect x="${x}" y="${y}" width="${filled}" height="${height}" rx="5" fill="${color}"/>`
      : '')
  );
}

/** Estimated chip width at 14px; icon chips carry a compact 18px badge. */
function chipWidth(name: string): number {
  const base = 20 + Array.from(name).length * 19;
  return areaIcon(name) ? base + 22 : base;
}

export function buildGenshinProgressCardSvg(
  model: GenshinProgressCardModel,
  backgroundDataUri: string | null,
  avatarDataUri: string | null = null,
): string {
  const W = GENSHIN_PROGRESS_CARD_WIDTH;
  const H = GENSHIN_PROGRESS_CARD_HEIGHT;
  let s = `<rect width="${W}" height="${H}" fill="#101620"/>`;
  if (backgroundDataUri) {
    s += `<image href="${backgroundDataUri}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`;
  }
  s += `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b101c" stop-opacity="0.42"/><stop offset="0.45" stop-color="#0b101c" stop-opacity="0.62"/><stop offset="1" stop-color="#0b101c" stop-opacity="0.86"/></linearGradient></defs>`;
  s += `<rect width="${W}" height="${H}" fill="url(#shade)"/>`;
  s += `<rect x="14" y="14" width="${W - 28}" height="${H - 28}" rx="30" fill="none" stroke="#a8c8ff" stroke-width="2" opacity="0.7"/>`;

  // Header (#1114: the invoker's Discord avatar left of the title block
  // when one was loaded; both header lines shift right to make room)
  const headerTextX = avatarDataUri ? PROGRESS_HEADER_TEXT_X_WITH_AVATAR : 56;
  s += progressAvatarSvg(avatarDataUri);
  s += text(headerTextX, 78, '原神の探索度', 40, FG, 800);
  s += text(headerTextX, 112, model.playerLine, 17, MUTED);
  s += `<rect x="1212" y="44" width="332" height="42" rx="21" fill="rgba(90,216,230,0.13)"/>`;
  s += text(1378, 72, `取得 ${model.fetchedAtLabel}`, 15, TEAL, 700, 'middle');

  // Overall donut (G3: slightly shrunk to make room for the endgame band)
  const cx = 148;
  const cy = 238;
  const r = 80;
  const circ = 2 * Math.PI * r;
  s += `<circle cx="${cx}" cy="${cy}" r="92" fill="rgba(13,18,30,0.55)"/>`;
  s += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(255,255,255,0.10)" stroke-width="20"/>`;
  if (model.overallPercent !== null) {
    const ratio = Math.min(1, Math.max(0, model.overallPercent / 100));
    s += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${TEAL}" stroke-width="20" stroke-linecap="round" stroke-dasharray="${circ * ratio} ${circ}" transform="rotate(-90 ${cx} ${cy})"/>`;
    s += text(cx, cy + 4, `${formatOverallPercent(model.overallPercent)}%`, 30, FG, 800, 'middle');
  } else {
    s += text(cx, cy + 4, '—', 30, FG, 800, 'middle');
  }
  s += text(cx, cy + 32, '総合探索度', 13, SUBTLE, 400, 'middle');
  s += text(
    cx,
    350,
    model.overallPercent !== null ? `全${model.measuredAreaCount}エリア平均` : '計測データなし',
    13,
    SUBTLE,
    400,
    'middle',
  );

  // Summary tiles (2 rows x 3; G3: height 96 -> 92, pitch 112 -> 104)
  model.tiles.forEach((tile, i) => {
    const x = 268 + (i % 3) * 428;
    const y = 140 + Math.floor(i / 3) * 104;
    s += `<rect x="${x}" y="${y}" width="404" height="92" rx="16" fill="${SURFACE}" stroke="${LINE}"/>`;
    s += text(x + 22, y + 30, tile.label, 14, SUBTLE);
    s += text(x + 22, y + 70, tile.value, 25, FG, 800);
  });

  // Endgame band (three modes side by side) — G3
  s += `<rect x="40" y="368" width="1520" height="184" rx="18" fill="rgba(13,18,30,0.55)"/>`;
  s += text(56, 396, 'エンドコンテンツ', 22, FG, 800);
  s += text(266, 396, '深境螺旋 ・ 幻想シアター ・ 幽境の激戦', 14, SUBTLE);
  model.endgame.forEach((card, i) => {
    const x = 56 + i * 502;
    const y = 414;
    const w = 482;
    const h = 122;
    s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${SURFACE}" stroke="${LINE}"/>`;
    s += text(x + w - 24, y + h - 16, card.kanji, 84, 'rgba(255,255,255,0.05)', 800, 'end');
    s += `<circle cx="${x + 36}" cy="${y + 34}" r="9" fill="${card.accent}"/>`;
    s += text(x + 56, y + 42, card.name, 19, card.hasData ? FG : MUTED, 800);
    s += text(x + w - 24, y + 40, card.englishName, 11, SUBTLE, 400, 'end');
    s += text(x + 24, y + 92, card.value, 30, card.hasData ? FG : SUBTLE, 800);
    if (card.detail) s += text(x + 24, y + 114, card.detail, 13, MUTED);
  });

  // Exploration bars (G3: three columns of 5 rows, high to low)
  s += `<rect x="40" y="568" width="1520" height="204" rx="18" fill="rgba(13,18,30,0.55)"/>`;
  s += text(56, 596, 'エリア別探索度', 22, FG, 800);
  s += text(
    266,
    596,
    model.omittedBarCount > 0
      ? `高い順 ・ ほか ${model.omittedBarCount} エリアは省略`
      : '高い順 ・ 0%は下段にまとめて表示',
    14,
    SUBTLE,
  );
  const colW = 480;
  const rowH = 31;
  model.bars.forEach((area, i) => {
    const col = Math.floor(i / 5);
    const idx = i % 5;
    const x = 56 + col * (colW + 24);
    const y = 612 + idx * rowH;
    const icon = areaIcon(area.name);
    if (icon) s += areaBadgeSvg(area.name, x + 11, y + 8, 11);
    s += text(
      icon ? x + 30 : x,
      y + 15,
      truncateChars(area.name, icon ? 16 : 18),
      15,
      MUTED,
      area.percent >= 99 ? 800 : 400,
    );
    s += text(
      x + colW,
      y + 15,
      `${formatPercent(area.percent)}%`,
      15,
      area.percent >= 99 ? GOLD : FG,
      800,
      'end',
    );
    s += bar(x, y + 21, colW, area.percent, 9);
  });
  if (model.bars.length === 0) {
    // Areas measured at 0% are not "not measured yet": they are folded into
    // the untouched chips below. Only claim there are no measurements when
    // nothing was measured at all.
    s += text(
      56,
      648,
      model.measuredAreaCount === 0
        ? '計測済みのエリアはまだありません'
        : '計測済みのエリアはすべて 0% です',
      16,
      MUTED,
    );
  }

  // Untouched chips (left half of the bottom row)
  if (model.untouched.length > 0) {
    s += text(56, 814, model.untouchedLabel, 15, SUBTLE, 700);
    const labelWidth = Array.from(model.untouchedLabel).reduce(
      (width, char) => width + (char.charCodeAt(0) > 255 ? 16 : 9),
      0,
    );
    let chipX = 56 + labelWidth + 20;
    const chipLimit = 792;
    let shown = 0;
    for (const name of model.untouched) {
      const w = chipWidth(name);
      const remaining = model.untouched.length - shown;
      const reserve = remaining > 1 ? chipWidth(`+${remaining - 1}`) + 12 : 0;
      if (chipX + w > chipLimit - reserve) break;
      s += `<rect x="${chipX}" y="792" width="${w}" height="34" rx="17" fill="rgba(13,18,30,0.80)" stroke="${LINE}"/>`;
      const icon = areaIcon(name);
      if (icon) {
        s += areaBadgeSvg(name, chipX + 16, 809, 9);
        s += text(chipX + 27 + (w - 27) / 2, 815, name, 14, MUTED, 400, 'middle');
      } else {
        s += text(chipX + w / 2, 815, name, 14, MUTED, 400, 'middle');
      }
      chipX += w + 8;
      shown += 1;
    }
    const hidden = model.untouched.length - shown;
    if (hidden > 0) {
      const label = `+${hidden}`;
      const w = chipWidth(label);
      s += `<rect x="${chipX}" y="792" width="${w}" height="34" rx="17" fill="rgba(13,18,30,0.80)" stroke="${LINE}"/>`;
      s += text(chipX + w / 2, 815, label, 14, MUTED, 400, 'middle');
    }
  }

  // Chest stacked bar (right half of the bottom row)
  const chX = 808;
  const chW = 720;
  if (model.chestTotal !== null) {
    s += text(chX, 790, `宝箱 合計 ${formatCount(model.chestTotal)}`, 15, FG, 800);
    if (model.chestSegments.length > 0) {
      // The per-type counts are independent stats and can add up to more
      // than the reported total; normalize against the larger of the two
      // so the stacked bar never spills out of its column.
      const segmentTotal = model.chestSegments.reduce((sum, segment) => sum + segment.count, 0);
      const denominator = Math.max(model.chestTotal, segmentTotal);
      let segX = chX;
      for (const segment of model.chestSegments) {
        const w = (chW * segment.count) / denominator;
        if (w > 0) {
          s += `<rect x="${segX}" y="800" width="${Math.max(w - 3, 4)}" height="18" rx="6" fill="${segment.color}"/>`;
        }
        segX += w;
      }
      let legX = chX;
      for (const segment of model.chestSegments) {
        s += `<circle cx="${legX + 7}" cy="840" r="7" fill="${segment.color}"/>`;
        s += text(legX + 20, 846, `${segment.shortLabel} ${formatCount(segment.count)}`, 14, MUTED);
        legX += 144;
      }
    }
  } else {
    s += text(chX, 790, '宝箱 データなし', 15, SUBTLE, 700);
  }

  s += text(56, 874, 'game progress ・ Herta', 13, SUBTLE);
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

export async function renderGenshinProgressCard(input: GenshinProgressCardInput): Promise<Buffer> {
  const model = buildGenshinProgressCardModel(input);
  const [background, avatar] = await Promise.all([
    loadBackgroundDataUri(),
    loadProgressAvatarDataUri(input.avatarUrl),
  ]);
  const svg = buildGenshinProgressCardSvg(model, background, avatar);
  return sharp(Buffer.from(svg)).png().toBuffer();
}
