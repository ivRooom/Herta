import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  buildValorantTrollCardSvg,
  renderValorantTrollCard,
  VALORANT_TROLL_CARD_WIDTH,
} from './valorant-troll-card.js';
import type { ValorantPortalTrollAssignment } from './valorant-portal-api.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SINGLE: ValorantPortalTrollAssignment[] = [
  {
    participantName: 'アクター',
    troll: { text: '次のマッチはショットガンのみで戦う', rarity: 'rare', category: 'troll' },
  },
];

const FIVE: ValorantPortalTrollAssignment[] = [
  {
    participantName: 'たいちょう',
    troll: {
      text: '全ラウンドで最初にスパイクを設置しに行き、設置中は一切振り向いてはいけない。味方がカバーしてくれることを信じること',
      rarity: 'ultra_rare',
      category: 'troll',
    },
  },
  {
    participantName: 'ゲスト<攻撃的>&"名前"',
    troll: {
      text: 'アビリティを一切使わずに1マッチ戦う <script>alert(1)</script>',
      rarity: 'super_rare',
      category: 'settings',
    },
  },
  { participantName: 'みけ', troll: null },
  {
    participantName: 'ながーーーーーーーーーーーーーーーーーーーーーーい名前のプレイヤーさん',
    troll: { text: '負けたら腕立て10回', rarity: 'normal', category: 'punishment' },
  },
  {
    participantName: 'zunda',
    troll: {
      text: 'カスタムマッチ専用の縛り。味方全員のエージェントをランダムで決める',
      rarity: 'rare',
      category: 'custom',
    },
  },
];

describe('buildValorantTrollCardSvg', () => {
  it('renders names, rarity/category chips and troll texts for every participant', () => {
    const svg = buildValorantTrollCardSvg(FIVE);
    expect(svg).toContain('縛りガチャ結果');
    expect(svg).toContain('参加者 5 / 5');
    expect(svg).toContain('たいちょう');
    expect(svg).toContain('ウルトラレア');
    expect(svg).toContain('スーパーレア');
    expect(svg).toContain('罰ゲーム');
    expect(svg).toContain('カスタム専用');
    expect(svg).toContain('縛りオフ（対象外）');
  });

  it('escapes XML in participant names and troll texts', () => {
    const svg = buildValorantTrollCardSvg(FIVE);
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).toContain('&lt;攻撃的&gt;');
    expect(svg).toContain('&amp;');
    expect(svg).toContain('&quot;名前&quot;');
  });

  it('wraps long troll texts into multiple lines', () => {
    const svg = buildValorantTrollCardSvg(FIVE);
    const textLines = svg.match(/font-size="27"/g) ?? [];
    // 最長の縛り文は複数行に折り返される
    expect(textLines.length).toBeGreaterThan(3);
  });

  it('clamps troll texts beyond three lines with an ellipsis', () => {
    const svg = buildValorantTrollCardSvg([
      {
        participantName: 'テスト',
        troll: { text: 'あ'.repeat(150), rarity: 'normal', category: 'troll' },
      },
    ]);
    const textLines = svg.match(/font-size="27"/g) ?? [];
    expect(textLines).toHaveLength(3);
    expect(svg).toContain('…');
  });

  it('shrinks or truncates very long participant names instead of overflowing', () => {
    const svg = buildValorantTrollCardSvg([{ participantName: 'あ'.repeat(100), troll: null }]);
    // 100 字の名前はそのままでは入らないため省略される
    expect(svg).not.toContain('あ'.repeat(60));
    expect(svg).toContain('…');
  });

  it('grows taller as the participant count increases', () => {
    const single = buildValorantTrollCardSvg(SINGLE);
    const five = buildValorantTrollCardSvg(FIVE);
    const heightOf = (svg: string) => Number(/height="(\d+)"/.exec(svg)?.[1]);
    expect(heightOf(five)).toBeGreaterThan(heightOf(single));
  });
});

describe('renderValorantTrollCard', () => {
  it('renders a PNG with the fixed card width', async () => {
    const png = await renderValorantTrollCard(SINGLE);
    expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    const metadata = await sharp(png).metadata();
    expect(metadata.format).toBe('png');
    expect(metadata.width).toBe(VALORANT_TROLL_CARD_WIDTH);
    expect(metadata.height).toBeGreaterThan(300);
  });

  it('renders five participants including long texts and an all-off mix', async () => {
    const png = await renderValorantTrollCard(FIVE);
    expect(png.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    const metadata = await sharp(png).metadata();
    expect(metadata.width).toBe(VALORANT_TROLL_CARD_WIDTH);
    expect(metadata.height).toBeGreaterThan(900);
  });

  it('rejects an out-of-range participant count', async () => {
    await expect(renderValorantTrollCard([])).rejects.toThrow(RangeError);
    await expect(renderValorantTrollCard([...FIVE, ...FIVE])).rejects.toThrow(RangeError);
  });
});
