import { fetchBirthdayCardBackgroundImage } from '@herta/birthday-card';
import sharp from 'sharp';
import { loadProgressAvatarDataUri } from './game-progress-avatar.js';

/**
 * Welcome card attached to the Onboarding plugin's join message
 * (#511 S1). The layout follows the approved mock: a background
 * (built-in SVG preset or a custom image) under a dark overlay, the
 * new member's circular avatar in the center, then
 * "<username>がサーバーに参加しました", an optional tagline line
 * (#1277), "<N>人目のメンバー" and an optional join-date line.
 *
 * Everything except the final rasterize is fail-soft: a missing or
 * broken avatar becomes an initial-letter tile, and a custom
 * background that cannot be fetched/validated falls back to the
 * preset, mirroring the birthday card background chain. Only a
 * sharp failure propagates, and the caller (onboarding.ts) catches
 * it and posts the text message without the card.
 */

export const WELCOME_CARD_WIDTH = 1200;
export const WELCOME_CARD_HEIGHT = 630;

export const WELCOME_CARD_BACKGROUND_PRESETS = ['sky', 'sunset', 'night'] as const;
export type WelcomeCardBackgroundPreset = (typeof WELCOME_CARD_BACKGROUND_PRESETS)[number];

export interface WelcomeCardInput {
  username: string;
  memberCount: number;
  avatarUrl: string | null;
  backgroundPreset: WelcomeCardBackgroundPreset;
  backgroundUrl: string | null;
  /**
   * サーバーの一言紹介 (タグライン行)。空文字・未指定なら行自体を
   * 出さず、従来レイアウトのまま描画する (#1277)。
   */
  tagline?: string | null;
  /**
   * 参加日行の元になる日時。null・未指定・不正な日時は行を出さない。
   * 実参加時はメンバーの参加日時、テスト送信時は送信日時を渡す。
   */
  joinedDate?: Date | null;
}

export interface WelcomeCardDependencies {
  /** Avatar fetch, injectable for tests. Defaults to global fetch. */
  fetchAvatar?: typeof fetch;
  /**
   * Custom background fetch. Defaults to the birthday card's
   * validated https fetch (size caps + image inspection, null on any
   * failure) so the welcome card inherits the same safety chain.
   */
  fetchBackgroundImage?: (url: string) => Promise<Buffer | null>;
}

const AVATAR_DIAMETER = 192;
const AVATAR_CENTER_X = WELCOME_CARD_WIDTH / 2;
const AVATAR_CENTER_Y = 246;
const MAX_USERNAME_LENGTH = 20;
const FONT_FAMILY = 'Noto Sans CJK JP, Noto Sans JP, Yu Gothic, sans-serif';

/** タグライン行に出す文字列。前後空白を取り、空なら空文字 (行を出さない)。 */
export function welcomeCardTaglineText(tagline: string | null | undefined): string {
  return typeof tagline === 'string' ? tagline.trim() : '';
}

export const WELCOME_CARD_TAGLINE_FONT_SIZE = 28;
/** タグライン行の最大描画幅 (カード幅から左右 60px の余白を除いた値)。 */
export const WELCOME_CARD_TAGLINE_MAX_WIDTH = WELCOME_CARD_WIDTH - 120;
const TAGLINE_MIN_FONT_SIZE = 12;

/**
 * 1文字の概算幅 (フォントサイズに対する比率)。全角文字は 1.0、
 * 半角文字は 0.55 とみなす概算で、フォントメトリクスに依存せず
 * 決定的に計算できる (テストで再現可能にするため)。
 */
function charWidthRatio(char: string): number {
  const codePoint = char.codePointAt(0) ?? 0;
  const fullWidth =
    (codePoint >= 0x1100 && codePoint <= 0x115f) || // Hangul Jamo
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) || // CJK Radicals 〜 Yi
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) || // Hangul Syllables
    (codePoint >= 0xf900 && codePoint <= 0xfaff) || // CJK Compatibility Ideographs
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) || // CJK Compatibility Forms
    (codePoint >= 0xff00 && codePoint <= 0xff60) || // Fullwidth Forms
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) || // Fullwidth signs
    (codePoint >= 0x1f300 && codePoint <= 0x1faff) || // 絵文字
    codePoint >= 0x20000; // CJK Extension B 以降
  return fullWidth ? 1 : 0.55;
}

/** テキストの概算描画幅 (px)。charWidthRatio の合計 × フォントサイズ。 */
export function welcomeCardTextWidthEstimate(text: string, fontSize: number): number {
  let width = 0;
  for (const char of text) width += fontSize * charWidthRatio(char);
  return width;
}

/**
 * タグラインのフォントサイズ。基準サイズで概算幅が最大幅を超える
 * 場合は、収まるように縮小する (下限あり)。60文字の日本語タグライン
 * (上限いっぱい) でもカード幅からはみ出さないための調整 (#1277)。
 */
export function welcomeCardTaglineFontSize(tagline: string): number {
  const estimated = welcomeCardTextWidthEstimate(tagline, WELCOME_CARD_TAGLINE_FONT_SIZE);
  if (estimated <= WELCOME_CARD_TAGLINE_MAX_WIDTH) return WELCOME_CARD_TAGLINE_FONT_SIZE;
  const scaled = Math.floor(
    (WELCOME_CARD_TAGLINE_FONT_SIZE * WELCOME_CARD_TAGLINE_MAX_WIDTH) / estimated,
  );
  return Math.max(TAGLINE_MIN_FONT_SIZE, scaled);
}

const JOIN_DATE_FORMATTER = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** "2026/12/26 参加" (Asia/Tokyo の暦日)。不正な日時なら null。 */
export function welcomeCardJoinDateLabel(date: Date | null | undefined): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const parts = JOIN_DATE_FORMATTER.formatToParts(date);
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}/${pick('month')}/${pick('day')} 参加`;
}

/** "<username>がサーバーに参加しました" with an over-long name truncated. */
export function welcomeCardTitle(username: string): string {
  const chars = Array.from(username);
  const name =
    chars.length > MAX_USERNAME_LENGTH
      ? `${chars.slice(0, MAX_USERNAME_LENGTH).join('')}…`
      : username;
  return `${name}がサーバーに参加しました`;
}

export async function renderWelcomeCard(
  input: WelcomeCardInput,
  dependencies: WelcomeCardDependencies = {},
): Promise<Buffer> {
  const fetchAvatar = dependencies.fetchAvatar ?? fetch;
  const fetchBackgroundImage =
    dependencies.fetchBackgroundImage ?? fetchBirthdayCardBackgroundImage;
  const [avatarDataUri, backgroundImage] = await Promise.all([
    loadProgressAvatarDataUri(input.avatarUrl, fetchAvatar),
    input.backgroundUrl
      ? fetchBackgroundImage(input.backgroundUrl).catch(() => null)
      : Promise.resolve(null),
  ]);
  const foreground = welcomeCardForegroundSvg(input, avatarDataUri);

  if (backgroundImage) {
    try {
      const base = await sharp(backgroundImage)
        .resize(WELCOME_CARD_WIDTH, WELCOME_CARD_HEIGHT, { fit: 'cover' })
        .png()
        .toBuffer();
      const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}">${foreground}</svg>`;
      return await sharp(base)
        .composite([{ input: Buffer.from(overlay) }])
        .png()
        .toBuffer();
    } catch {
      // An undecodable custom background must not lose the card:
      // fall through to the preset rendering below.
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}">${backgroundLayer(input.backgroundPreset)}${foreground}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function backgroundLayer(preset: WelcomeCardBackgroundPreset): string {
  if (preset === 'sunset') {
    return (
      `<defs><linearGradient id="welcome-bg" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#fde68a"/><stop offset="0.45" stop-color="#f97316"/>` +
      `<stop offset="0.75" stop-color="#db2777"/><stop offset="1" stop-color="#4c1d95"/>` +
      `</linearGradient></defs>` +
      `<rect width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}" fill="url(#welcome-bg)"/>` +
      `<circle cx="600" cy="470" r="150" fill="#fff7ed" opacity="0.75"/>` +
      `<path d="M0 520 Q 300 460 620 505 T 1200 490 V 630 H 0 Z" fill="#1e1b4b" opacity="0.55"/>` +
      `<path d="M0 565 Q 340 520 700 552 T 1200 545 V 630 H 0 Z" fill="#0f0a2e" opacity="0.6"/>`
    );
  }
  if (preset === 'night') {
    return (
      `<defs><linearGradient id="welcome-bg" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#020617"/><stop offset="0.55" stop-color="#1e1b4b"/>` +
      `<stop offset="1" stop-color="#312e81"/>` +
      `</linearGradient></defs>` +
      `<rect width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}" fill="url(#welcome-bg)"/>` +
      starField() +
      `<circle cx="1022" cy="108" r="54" fill="#f8fafc" opacity="0.18"/>` +
      `<circle cx="1022" cy="108" r="36" fill="#f8fafc" opacity="0.92"/>` +
      `<circle cx="1010" cy="98" r="7" fill="#cbd5e1" opacity="0.7"/>` +
      `<circle cx="1034" cy="120" r="5" fill="#cbd5e1" opacity="0.6"/>`
    );
  }
  // 'sky' (あおぞら)
  return (
    `<defs><linearGradient id="welcome-bg" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0" stop-color="#7dd3fc"/><stop offset="0.55" stop-color="#38bdf8"/>` +
    `<stop offset="1" stop-color="#1d4ed8"/>` +
    `</linearGradient></defs>` +
    `<rect width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}" fill="url(#welcome-bg)"/>` +
    `<circle cx="130" cy="96" r="46" fill="#fef9c3" opacity="0.9"/>` +
    cloud(240, 120, 1) +
    cloud(880, 84, 0.75) +
    cloud(1020, 430, 1.15) +
    cloud(120, 470, 0.9)
  );
}

/** Deterministic star field (fixed seed) so renders are reproducible. */
function starField(): string {
  let seed = 42;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let stars = '';
  for (let i = 0; i < 70; i += 1) {
    const x = Math.round(next() * WELCOME_CARD_WIDTH);
    const y = Math.round(next() * WELCOME_CARD_HEIGHT);
    const r = (next() * 1.9 + 0.7).toFixed(1);
    const opacity = (next() * 0.55 + 0.3).toFixed(2);
    stars += `<circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" opacity="${opacity}"/>`;
  }
  return stars;
}

function cloud(x: number, y: number, scale: number): string {
  return (
    `<g fill="#ffffff" opacity="0.5" transform="translate(${x} ${y}) scale(${scale})">` +
    `<ellipse cx="0" cy="0" rx="90" ry="30"/>` +
    `<ellipse cx="-52" cy="10" rx="58" ry="22"/>` +
    `<ellipse cx="54" cy="10" rx="62" ry="24"/>` +
    `</g>`
  );
}

/**
 * 前景 (暗幕・アバター・テキスト行) の SVG。描画するテキストと
 * レイアウト寸法をテストから直接検証できるよう公開する。
 */
export function welcomeCardForegroundSvg(
  input: WelcomeCardInput,
  avatarDataUri: string | null,
): string {
  const memberCount = Math.max(0, Math.trunc(input.memberCount));
  const tagline = welcomeCardTaglineText(input.tagline);
  const joinDateLabel = welcomeCardJoinDateLabel(input.joinedDate);
  // タグラインが無い場合は従来レイアウト (タイトル 452 / メンバー数
  // 518) をそのまま維持し、ある場合だけメンバー数行を下へずらす。
  const memberCountY = tagline ? 556 : 518;
  let texts = `<text x="${WELCOME_CARD_WIDTH / 2}" y="452" font-size="54" font-weight="700" fill="#ffffff">${escapeXml(welcomeCardTitle(input.username))}</text>`;
  if (tagline) {
    texts += `<text x="${WELCOME_CARD_WIDTH / 2}" y="505" font-size="${welcomeCardTaglineFontSize(tagline)}" fill="#f1f5f9">${escapeXml(tagline)}</text>`;
  }
  texts += `<text x="${WELCOME_CARD_WIDTH / 2}" y="${memberCountY}" font-size="33" fill="#e0e7ff">${memberCount}人目のメンバー</text>`;
  if (joinDateLabel) {
    texts += `<text x="${WELCOME_CARD_WIDTH / 2}" y="${memberCountY + 42}" font-size="24" fill="#cbd5e1">${escapeXml(joinDateLabel)}</text>`;
  }
  return (
    `<rect width="${WELCOME_CARD_WIDTH}" height="${WELCOME_CARD_HEIGHT}" fill="#000000" opacity="0.42"/>` +
    avatarSvg(input.username, avatarDataUri) +
    `<g font-family="${FONT_FAMILY}" text-anchor="middle">` +
    texts +
    `</g>`
  );
}

function avatarSvg(username: string, avatarDataUri: string | null): string {
  const radius = AVATAR_DIAMETER / 2;
  if (avatarDataUri) {
    // loadProgressAvatarDataUri masks at 156px (78px at 2x); the
    // welcome card draws it at 192px, a mild upscale that keeps the
    // shared pipeline instead of duplicating the fetch/mask code.
    return (
      `<image href="${avatarDataUri}" x="${AVATAR_CENTER_X - radius}" y="${AVATAR_CENTER_Y - radius}" width="${AVATAR_DIAMETER}" height="${AVATAR_DIAMETER}"/>` +
      `<circle cx="${AVATAR_CENTER_X}" cy="${AVATAR_CENTER_Y}" r="${radius}" fill="none" stroke="#ffffff" stroke-width="6"/>`
    );
  }
  const initial = escapeXml(Array.from(username)[0] ?? '?');
  return (
    `<circle cx="${AVATAR_CENTER_X}" cy="${AVATAR_CENTER_Y}" r="${radius}" fill="#5865f2"/>` +
    `<circle cx="${AVATAR_CENTER_X}" cy="${AVATAR_CENTER_Y}" r="${radius}" fill="none" stroke="#ffffff" stroke-width="6"/>` +
    `<text x="${AVATAR_CENTER_X}" y="${AVATAR_CENTER_Y + 30}" font-family="${FONT_FAMILY}" font-size="84" font-weight="700" fill="#ffffff" text-anchor="middle">${initial}</text>`
  );
}

function escapeXml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!,
  );
}
