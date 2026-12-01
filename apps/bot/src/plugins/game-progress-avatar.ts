import sharp from 'sharp';

/**
 * Shared Discord-avatar handling for the three `/game progress` image
 * cards (#1114). The approved header layout (案A) puts a 78px circular
 * avatar left of the title + player lines on every card, so the
 * fetch/mask pipeline and the SVG fragment live here once instead of
 * being copied into each card file. Everything is fail-soft: any
 * failure resolves to null / an empty fragment and the cards render
 * exactly as they did before avatars existed.
 */

/** Diameter (px) of the header avatar; the masked source is kept at 2x. */
export const PROGRESS_AVATAR_DIAMETER = 78;
/** Header position shared by all three cards (the title block's top-left). */
export const PROGRESS_AVATAR_X = 56;
export const PROGRESS_AVATAR_Y = 37;
/** Title / player-line x when an avatar is shown; without one they stay at 56. */
export const PROGRESS_HEADER_TEXT_X_WITH_AVATAR = 150;

/**
 * Fetches the avatar image and re-encodes it as a circular-masked PNG
 * data URI. PNG is used because librsvg (sharp's SVG rasterizer) paints
 * alpha PNG data URIs, unlike WebP (#1036); the transparent corners of
 * the mask are what make the circle. Returns null on any failure
 * (network error, non-OK status, non-image bytes, sharp errors) so the
 * caller falls back to the no-avatar layout.
 */
export async function loadProgressAvatarDataUri(
  avatarUrl: string | null | undefined,
  fetchAvatar: typeof fetch = fetch,
): Promise<string | null> {
  if (!avatarUrl) return null;
  try {
    const response = await fetchAvatar(avatarUrl);
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    const size = PROGRESS_AVATAR_DIAMETER * 2;
    const mask = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#fff"/></svg>`,
    );
    const png = await sharp(bytes)
      .resize(size, size, { fit: 'cover' })
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

/** The avatar <image> plus its silver-blue ring, or '' without an avatar. */
export function progressAvatarSvg(avatarDataUri: string | null): string {
  if (!avatarDataUri) return '';
  const d = PROGRESS_AVATAR_DIAMETER;
  const cx = PROGRESS_AVATAR_X + d / 2;
  const cy = PROGRESS_AVATAR_Y + d / 2;
  return (
    `<image href="${avatarDataUri}" x="${PROGRESS_AVATAR_X}" y="${PROGRESS_AVATAR_Y}" width="${d}" height="${d}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${d / 2}" fill="none" stroke="#a8c8ff" stroke-opacity="0.85" stroke-width="2"/>`
  );
}
