import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  WELCOME_CARD_HEIGHT,
  WELCOME_CARD_WIDTH,
  renderWelcomeCard,
  welcomeCardTitle,
  type WelcomeCardInput,
} from './welcome-card.js';

const AVATAR_URL = 'https://cdn.discordapp.com/avatars/223456789012345678/abcdef.png?size=256';
const BACKGROUND_URL = 'https://example.com/welcome-bg.png';

const baseInput: WelcomeCardInput = {
  username: 'kouki0394',
  memberCount: 65,
  avatarUrl: null,
  backgroundPreset: 'sky',
  backgroundUrl: null,
};

/** A solid-color PNG standing in for a fetched image. */
async function solidPng(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 96, height: 96, channels: 4, background: { r, g, b, alpha: 1 } },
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

const failingFetch = vi.fn(async () => {
  throw new Error('network down');
}) as unknown as typeof fetch;

async function expectWelcomeCardPng(buffer: Buffer): Promise<void> {
  const metadata = await sharp(buffer).metadata();
  expect(metadata.format).toBe('png');
  expect(metadata.width).toBe(WELCOME_CARD_WIDTH);
  expect(metadata.height).toBe(WELCOME_CARD_HEIGHT);
}

describe('welcome card (#511 S1)', () => {
  it('プリセット背景で1200×630のPNGを生成する', async () => {
    for (const backgroundPreset of ['sky', 'sunset', 'night'] as const) {
      const card = await renderWelcomeCard(
        { ...baseInput, backgroundPreset },
        { fetchAvatar: failingFetch },
      );
      await expectWelcomeCardPng(card);
    }
  });

  it('プリセットを切り替えると描画が変わる', async () => {
    const sky = await renderWelcomeCard({ ...baseInput, backgroundPreset: 'sky' });
    const night = await renderWelcomeCard({ ...baseInput, backgroundPreset: 'night' });
    expect(sky.equals(night)).toBe(false);
  });

  it('アバター取得に成功するとアバター入りのカードになる', async () => {
    const withAvatar = await renderWelcomeCard(
      { ...baseInput, avatarUrl: AVATAR_URL },
      { fetchAvatar: fetchReturning(await solidPng(214, 48, 84)) },
    );
    await expectWelcomeCardPng(withAvatar);
    const withoutAvatar = await renderWelcomeCard(baseInput, { fetchAvatar: failingFetch });
    expect(withAvatar.equals(withoutAvatar)).toBe(false);
  });

  it('アバター取得に失敗しても頭文字タイルで生成を継続する', async () => {
    const card = await renderWelcomeCard(
      { ...baseInput, avatarUrl: AVATAR_URL },
      { fetchAvatar: failingFetch },
    );
    await expectWelcomeCardPng(card);
    const notAnImage = await renderWelcomeCard(
      { ...baseInput, avatarUrl: AVATAR_URL },
      { fetchAvatar: fetchReturning(Buffer.from('<html>error</html>')) },
    );
    await expectWelcomeCardPng(notAnImage);
  });

  it('カスタム背景URLの画像を背景に使う', async () => {
    const custom = await renderWelcomeCard(
      { ...baseInput, backgroundUrl: BACKGROUND_URL },
      { fetchBackgroundImage: async () => solidPng(20, 120, 60) },
    );
    await expectWelcomeCardPng(custom);
    const presetOnly = await renderWelcomeCard(baseInput);
    expect(custom.equals(presetOnly)).toBe(false);
  });

  it('カスタム背景の取得に失敗するとプリセットへフォールバックする', async () => {
    const fallback = await renderWelcomeCard(
      { ...baseInput, backgroundUrl: BACKGROUND_URL },
      { fetchBackgroundImage: async () => null },
    );
    await expectWelcomeCardPng(fallback);
    const presetOnly = await renderWelcomeCard(baseInput);
    expect(fallback.equals(presetOnly)).toBe(true);
  });

  it('カスタム背景の取得が例外でもプリセットへフォールバックする', async () => {
    const fallback = await renderWelcomeCard(
      { ...baseInput, backgroundUrl: BACKGROUND_URL },
      {
        fetchBackgroundImage: async () => {
          throw new Error('boom');
        },
      },
    );
    await expectWelcomeCardPng(fallback);
  });

  it('XML特殊文字を含むユーザー名でも生成できる', async () => {
    const card = await renderWelcomeCard({ ...baseInput, username: 'a<b>&"c\'d' });
    await expectWelcomeCardPng(card);
  });

  it('長いユーザー名はタイトルで切り詰める', () => {
    expect(welcomeCardTitle('short')).toBe('shortがサーバーに参加しました');
    const title = welcomeCardTitle('a'.repeat(30));
    expect(title).toBe(`${'a'.repeat(20)}…がサーバーに参加しました`);
  });
});
