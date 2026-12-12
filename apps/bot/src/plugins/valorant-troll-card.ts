import sharp from 'sharp';
import type {
  ValorantPortalTrollAssignment,
  ValorantPortalTrollCategory,
  ValorantPortalTrollRarity,
} from './valorant-portal-api.js';

/**
 * VALORANT 縛りガチャ結果カード (S9-4、Herta #1131)。
 *
 * S9-3 の結果投稿 Embed へ添付する、縛り専用の生成 PNG カード。
 * ピック結果カード (`renderValorantPickCard`) はエージェント割り当て
 * 前提で単独ガチャには流用できないため、描画は本ファイルで独立に
 * 持つ。基盤 (sharp + SVG) と作法 (同時描画の上限、サイズ上限、
 * ユーザー由来テキストのエスケープ) はピックカードに倣う。
 *
 * - 外部アセット・ネットワーク取得は一切しない (フォントは実行
 *   環境の Noto Sans CJK JP。本番イメージは font-noto-cjk を同梱)
 * - 参加者名・縛り文は制御文字を取り除いてから XML エスケープし、
 *   foreignObject / script / ユーザー由来 URL は使わない
 * - 描画の失敗は呼び出し側 (投稿処理) が Embed のみへ fail-soft
 *   する前提で、例外として伝播させる
 */

export const VALORANT_TROLL_CARD_WIDTH = 1200;
/** 添付ファイル名。Embed 側の `attachment://` 参照と一致させる */
export const VALORANT_TROLL_CARD_FILENAME = 'valorant-troll-result.png';

const RARITY_HEX: Record<ValorantPortalTrollRarity, string> = {
  normal: '#99aab5',
  rare: '#3498db',
  super_rare: '#9b59b6',
  ultra_rare: '#f1c40f',
};

const RARITY_LABELS: Record<ValorantPortalTrollRarity, string> = {
  normal: 'ノーマル',
  rare: 'レア',
  super_rare: 'スーパーレア',
  ultra_rare: 'ウルトラレア',
};

const CATEGORY_LABELS: Record<ValorantPortalTrollCategory, string> = {
  troll: 'トロール',
  punishment: '罰ゲーム',
  settings: '設定変更',
  custom: 'カスタム専用',
};

const RARITY_RANK: Record<ValorantPortalTrollRarity, number> = {
  normal: 0,
  rare: 1,
  super_rare: 2,
  ultra_rare: 3,
};

const VALORANT_RED = '#ff4655';
const OFF_COLOR = '#5b6470';
const INK = '#f5f0e8';
const MUTED = '#a9a9d2';

const MARGIN = 48;
const CONTENT_WIDTH = VALORANT_TROLL_CARD_WIDTH - MARGIN * 2;
const HEADER_HEIGHT = 176;
const ROW_GAP = 16;
const FOOTER_HEIGHT = 84;
const TEXT_FONT_SIZE = 27;
const TEXT_LINE_HEIGHT = 40;
const TEXT_MAX_LINES = 3;
const NAME_FONT_SIZES = [34, 30, 26, 22] as const;

// ---------------------------------------------------------------------------
// テキスト測定・整形 (librsvg の実測より広めに見積もる安全側の近似)
// ---------------------------------------------------------------------------

function sanitize(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, (char) => (char === '\n' ? '\n' : ''));
}

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!,
  );
}

/** 1 文字の推定幅 (fontSize 比)。全角・絵文字は 1em、半角は約 0.52em */
function charEmWidth(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  if (cp === 0x20) return 0.34;
  if (cp < 0x80) return 0.54;
  if (cp >= 0xff61 && cp <= 0xff9f) return 0.56; // 半角カナ
  return 1.02;
}

function measureWidth(value: string, fontSize: number): number {
  let width = 0;
  for (const char of value) width += charEmWidth(char) * fontSize;
  return width;
}

/** 推定幅に収まるよう末尾を省略する */
function truncateToWidth(value: string, fontSize: number, maxWidth: number): string {
  if (measureWidth(value, fontSize) <= maxWidth) return value;
  const ellipsis = '…';
  const chars = Array.from(value);
  while (chars.length > 0 && measureWidth(chars.join('') + ellipsis, fontSize) > maxWidth) {
    chars.pop();
  }
  return chars.join('') + ellipsis;
}

/** 改行と推定幅で折り返す。段落 (明示改行) は保持する */
function wrapText(value: string, fontSize: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split('\n')) {
    if (paragraph === '') {
      lines.push('');
      continue;
    }
    let current = '';
    for (const char of paragraph) {
      if (current !== '' && measureWidth(current + char, fontSize) > maxWidth) {
        lines.push(current);
        current = char;
      } else {
        current += char;
      }
    }
    lines.push(current);
  }
  return lines;
}

/** 最大行数に収め、溢れる場合は最終行を省略記号で締める */
function clampLines(lines: string[], fontSize: number, maxWidth: number): string[] {
  if (lines.length <= TEXT_MAX_LINES) return lines;
  const kept = lines.slice(0, TEXT_MAX_LINES);
  kept[TEXT_MAX_LINES - 1] = truncateToWidth(kept[TEXT_MAX_LINES - 1]! + '…', fontSize, maxWidth);
  return kept;
}

// ---------------------------------------------------------------------------
// SVG 組み立て
// ---------------------------------------------------------------------------

interface CardRow {
  assignment: ValorantPortalTrollAssignment;
  nameFontSize: number;
  name: string;
  textLines: string[];
  height: number;
}

function buildRows(assignments: readonly ValorantPortalTrollAssignment[]): CardRow[] {
  return assignments.map((assignment) => {
    const nameMaxWidth = CONTENT_WIDTH - 220; // 右端の連番・余白ぶんを除く
    let nameFontSize: number = NAME_FONT_SIZES[0];
    for (const size of NAME_FONT_SIZES) {
      nameFontSize = size;
      if (measureWidth(sanitize(assignment.participantName), size) <= nameMaxWidth) break;
    }
    const name = truncateToWidth(
      sanitize(assignment.participantName).replace(/\n/g, ' '),
      nameFontSize,
      nameMaxWidth,
    );
    if (!assignment.troll) {
      return { assignment, nameFontSize, name, textLines: [], height: 108 };
    }
    const textLines = clampLines(
      wrapText(sanitize(assignment.troll.text), TEXT_FONT_SIZE, CONTENT_WIDTH - 96),
      TEXT_FONT_SIZE,
      CONTENT_WIDTH - 96,
    );
    return {
      assignment,
      nameFontSize,
      name,
      textLines,
      height: 148 + textLines.length * TEXT_LINE_HEIGHT,
    };
  });
}

function highestRarityColor(assignments: readonly ValorantPortalTrollAssignment[]): string {
  let color = VALORANT_RED;
  let best = -1;
  for (const assignment of assignments) {
    if (assignment.troll && RARITY_RANK[assignment.troll.rarity] > best) {
      best = RARITY_RANK[assignment.troll.rarity];
      color = RARITY_HEX[assignment.troll.rarity];
    }
  }
  return color;
}

function chip(x: number, y: number, label: string, fill: string, dark: boolean): string {
  const width = Math.ceil(measureWidth(label, 20)) + 30;
  return (
    '<rect x="' +
    x +
    '" y="' +
    y +
    '" width="' +
    width +
    '" height="34" rx="17" fill="' +
    fill +
    '"/>' +
    '<text x="' +
    (x + 15) +
    '" y="' +
    (y + 24) +
    '" font-size="20" font-weight="800" fill="' +
    (dark ? '#17130a' : '#ffffff') +
    '">' +
    escapeXml(label) +
    '</text>'
  );
}

function rowSvg(row: CardRow, index: number, top: number): string {
  const { assignment } = row;
  const parts: string[] = [];
  const accent = assignment.troll ? RARITY_HEX[assignment.troll.rarity] : OFF_COLOR;
  parts.push(
    '<rect x="' +
      MARGIN +
      '" y="' +
      top +
      '" width="' +
      CONTENT_WIDTH +
      '" height="' +
      row.height +
      '" rx="14" fill="#141232" stroke="' +
      accent +
      '" stroke-width="1.5"/>',
    '<path d="M' +
      (MARGIN + 3) +
      ' ' +
      (top + 14) +
      ' V' +
      (top + row.height - 14) +
      '" stroke="' +
      accent +
      '" stroke-width="5"/>',
    '<text x="' +
      (MARGIN + 28) +
      '" y="' +
      (top + 52) +
      '" font-size="22" font-weight="850" fill="' +
      MUTED +
      '">' +
      String(index + 1).padStart(2, '0') +
      '</text>',
    '<text x="' +
      (MARGIN + 76) +
      '" y="' +
      (top + 56) +
      '" font-size="' +
      row.nameFontSize +
      '" font-weight="850" fill="' +
      INK +
      '">' +
      escapeXml(row.name) +
      '</text>',
  );
  if (!assignment.troll) {
    parts.push(
      '<text x="' +
        (MARGIN + 76) +
        '" y="' +
        (top + 94) +
        '" font-size="24" font-weight="700" fill="' +
        MUTED +
        '">縛りオフ（対象外）</text>',
    );
    return parts.join('');
  }
  const rarity = assignment.troll.rarity;
  const rarityLabel = RARITY_LABELS[rarity];
  const categoryLabel = CATEGORY_LABELS[assignment.troll.category];
  const rarityChip = chip(
    MARGIN + 76,
    top + 70,
    rarityLabel,
    RARITY_HEX[rarity],
    rarity === 'ultra_rare',
  );
  const rarityChipWidth = Math.ceil(measureWidth(rarityLabel, 20)) + 30;
  parts.push(
    rarityChip,
    chip(MARGIN + 76 + rarityChipWidth + 10, top + 70, categoryLabel, '#262257', false),
  );
  row.textLines.forEach((line, i) => {
    parts.push(
      '<text x="' +
        (MARGIN + 76) +
        '" y="' +
        (top + 140 + i * TEXT_LINE_HEIGHT) +
        '" font-size="' +
        TEXT_FONT_SIZE +
        '" font-weight="650" fill="' +
        INK +
        '">' +
        escapeXml(line) +
        '</text>',
    );
  });
  return parts.join('');
}

export function buildValorantTrollCardSvg(
  assignments: readonly ValorantPortalTrollAssignment[],
): string {
  const rows = buildRows(assignments);
  const rowsHeight = rows.reduce((sum, row) => sum + row.height, 0) + ROW_GAP * (rows.length - 1);
  const height = HEADER_HEIGHT + rowsHeight + FOOTER_HEIGHT;
  const accent = highestRarityColor(assignments);
  const parts: string[] = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      VALORANT_TROLL_CARD_WIDTH +
      '" height="' +
      height +
      '" viewBox="0 0 ' +
      VALORANT_TROLL_CARD_WIDTH +
      ' ' +
      height +
      '">',
    '<defs>',
    '<linearGradient id="scene" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#06091b"/><stop offset=".55" stop-color="#131035"/><stop offset="1" stop-color="#0a0d24"/></linearGradient>',
    '<linearGradient id="neon" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#ff659f"/><stop offset=".5" stop-color="#b568ff"/><stop offset="1" stop-color="#69d9ff"/></linearGradient>',
    '</defs>',
    '<g font-family="Noto Sans CJK JP, Noto Sans JP, Yu Gothic, Arial, sans-serif">',
    '<rect width="' + VALORANT_TROLL_CARD_WIDTH + '" height="' + height + '" fill="url(#scene)"/>',
    '<rect width="' + VALORANT_TROLL_CARD_WIDTH + '" height="10" fill="' + accent + '"/>',
    '<path d="M1058 0 H1200 V150 L1105 104 Z" fill="' + VALORANT_RED + '" opacity=".28"/>',
    '<text x="' +
      MARGIN +
      '" y="64" font-size="19" font-weight="800" letter-spacing="3" fill="#c8b5ef">VALORANT / TROLL GACHA</text>',
    '<text x="' +
      MARGIN +
      '" y="128" font-size="54" font-weight="900" fill="#fcf4ff">縛りガチャ結果</text>',
    '<rect x="986" y="86" width="166" height="46" rx="23" fill="#171330" stroke="' +
      accent +
      '" stroke-width="1.5"/>',
    '<text x="1069" y="118" font-size="23" font-weight="850" text-anchor="middle" fill="#fcf2ff">参加者 ' +
      assignments.length +
      ' / 5</text>',
    '<path d="M' +
      MARGIN +
      ' 158 H' +
      (VALORANT_TROLL_CARD_WIDTH - MARGIN) +
      '" stroke="url(#neon)" stroke-width="2" opacity=".8"/>',
  ];
  let y = HEADER_HEIGHT;
  rows.forEach((row, i) => {
    parts.push(rowSvg(row, i, y));
    y += row.height + ROW_GAP;
  });
  parts.push(
    '<text x="' +
      MARGIN +
      '" y="' +
      (height - 30) +
      '" font-size="16" font-weight="650" fill="#ae9bd9">HERTA. / DISCORD BOT FOR GAMERS</text>',
    '<text x="' +
      (VALORANT_TROLL_CARD_WIDTH - MARGIN) +
      '" y="' +
      (height - 30) +
      '" font-size="16" font-weight="650" text-anchor="end" fill="#ae9bd9">ivRooom 縛りガチャ</text>',
    '</g></svg>',
  );
  return parts.join('');
}

// ---------------------------------------------------------------------------
// PNG 描画 (同時実行とサイズに上限を設ける。ピックカードと同じ作法)
// ---------------------------------------------------------------------------

let activeRenders = 0;

export async function renderValorantTrollCard(
  assignments: readonly ValorantPortalTrollAssignment[],
): Promise<Buffer> {
  if (assignments.length < 1 || assignments.length > 5) {
    throw new RangeError('VALORANT troll card requires 1..5 assignments');
  }
  if (activeRenders >= 2) throw new Error('ValorantTrollCardBusy');
  activeRenders++;
  try {
    const svg = buildValorantTrollCardSvg(assignments);
    const png = await sharp(Buffer.from(svg), { limitInputPixels: 4_000_000 }).png().toBuffer();
    if (png.byteLength > 8 * 1024 * 1024) throw new Error('ValorantTrollCardTooLarge');
    return png;
  } finally {
    activeRenders--;
  }
}
