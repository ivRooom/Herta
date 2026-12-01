import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  PROGRESS_AVATAR_DIAMETER,
  loadProgressAvatarDataUri,
  progressAvatarSvg,
} from './game-progress-avatar.js';

const AVATAR_URL = 'https://cdn.discordapp.com/avatars/223456789012345678/abcdef.png?size=128';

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

function fetchReturning(body: Buffer, ok = true): typeof fetch {
  return vi.fn(async () => ({
    ok,
    arrayBuffer: async () => new Uint8Array(body).buffer as ArrayBuffer,
  })) as unknown as typeof fetch;
}

describe('progress avatar loading (#1114)', () => {
  it('returns null without a URL and never fetches', async () => {
    const fetchAvatar = vi.fn() as unknown as typeof fetch;
    expect(await loadProgressAvatarDataUri(null, fetchAvatar)).toBeNull();
    expect(await loadProgressAvatarDataUri(undefined, fetchAvatar)).toBeNull();
    expect(await loadProgressAvatarDataUri('', fetchAvatar)).toBeNull();
    expect(fetchAvatar).not.toHaveBeenCalled();
  });

  it('returns null when the fetch throws', async () => {
    const fetchAvatar = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    expect(await loadProgressAvatarDataUri(AVATAR_URL, fetchAvatar)).toBeNull();
  });

  it('returns null on a non-OK response', async () => {
    const fetchAvatar = fetchReturning(Buffer.from('not found'), false);
    expect(await loadProgressAvatarDataUri(AVATAR_URL, fetchAvatar)).toBeNull();
  });

  it('returns null when the bytes are not an image', async () => {
    const fetchAvatar = fetchReturning(Buffer.from('<html>error</html>'));
    expect(await loadProgressAvatarDataUri(AVATAR_URL, fetchAvatar)).toBeNull();
  });

  it('masks the fetched image into a circular PNG data URI at 2x', async () => {
    const dataUri = await loadProgressAvatarDataUri(
      AVATAR_URL,
      fetchReturning(await solidAvatarPng()),
    );
    expect(dataUri).toMatch(/^data:image\/png;base64,/);
    const png = Buffer.from(dataUri!.split(',')[1]!, 'base64');
    const size = PROGRESS_AVATAR_DIAMETER * 2;
    const metadata = await sharp(png).metadata();
    expect(metadata.width).toBe(size);
    expect(metadata.height).toBe(size);
    expect(metadata.format).toBe('png');
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => {
      const i = (y * info.width + x) * info.channels;
      return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    };
    // Center keeps the source color, fully opaque; the corner is masked out.
    expect(pixel(size / 2, size / 2)).toEqual([214, 48, 84, 255]);
    expect(pixel(0, 0)![3]).toBe(0);
  });
});

describe('progress avatar SVG fragment (#1114)', () => {
  it('is empty without an avatar', () => {
    expect(progressAvatarSvg(null)).toBe('');
  });

  it('places the image and ring at the approved 案A geometry', () => {
    const svg = progressAvatarSvg('data:image/png;base64,AAAA');
    expect(svg).toContain(
      '<image href="data:image/png;base64,AAAA" x="56" y="37" width="78" height="78"/>',
    );
    expect(svg).toContain('<circle cx="95" cy="76" r="39"');
    expect(svg).toContain('stroke="#a8c8ff"');
  });
});
