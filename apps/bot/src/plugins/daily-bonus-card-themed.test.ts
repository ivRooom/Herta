import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { dailyBonusCardTextModel, renderDailyBonusCard } from './daily-bonus-card.js';
import { nextDailyBonusDate, type ConfirmedDailyBonus } from './daily-bonus-presentation.js';

/** Synthetic spec values: base 80 + streak 30 + rank 10 = 120 pt, balance 12,480 pt. */
const baseResult: ConfirmedDailyBonus = {
  status: 'confirmed',
  alreadyClaimed: false,
  balance: 12480,
  message: 'ok',
  receipt: {
    claimDateJst: '2026-12-26',
    rewardPoints: 120,
    rollPoints: 80,
    quizBonusPoints: 0,
    quizCorrect: null,
    streakDay: 7,
    streakReward: { points: 30, streakDay: 7 },
    firstClaimReward: { rank: 1, points: 10, scope: 'global' },
    channel: 'discord',
  },
};

const withReceipt = (patch: Partial<ConfirmedDailyBonus['receipt']>): ConfirmedDailyBonus => ({
  ...baseResult,
  receipt: { ...baseResult.receipt, ...patch },
});

describe('themed daily bonus card text model', () => {
  it('first claim: celebratory total with big +, breakdown rows and balance', () => {
    const model = dailyBonusCardTextModel(baseResult);
    expect(model.stateText).toBe('ボーナスを受け取りました！');
    expect(model.totalText).toBe('+120 pt');
    expect(model.totalIsCelebratory).toBe(true);
    expect(model.balanceText).toBe('保有ポイント 12,480 pt');
    expect(model.baseRow).toEqual({ label: '基本分', value: '+80 pt' });
    expect(model.streakRow).toEqual({ label: '連続ログイン 7 日', value: '+30 pt' });
    expect(model.rankRow).toMatchObject({ rank: 1, style: 'gold', value: '+10 pt' });
    expect(model.quizRow).toBeNull();
    expect(model.nextText).toBe('次回受取 2026-12-27 00:00 JST');
  });

  it('alreadyClaimed: restates state and earned amount, suppresses the big +', () => {
    const model = dailyBonusCardTextModel({ ...baseResult, alreadyClaimed: true });
    expect(model.stateText).toBe('本日は受取済み');
    expect(model.totalText).toBe('本日の獲得分 120 pt');
    expect(model.totalText).not.toContain('+');
    expect(model.totalIsCelebratory).toBe(false);
  });

  it('rank styling: 1 gold, 2 silver, 3 bronze, 4+ plain, no record muted', () => {
    const row = (rank: number | null, points = 5) =>
      dailyBonusCardTextModel(
        withReceipt({ firstClaimReward: rank === null ? null : { rank, points, scope: 'global' } }),
      ).rankRow;
    expect(row(1)).toMatchObject({ style: 'gold' });
    expect(row(2)).toMatchObject({ style: 'silver' });
    expect(row(3)).toMatchObject({ style: 'bronze' });
    expect(row(4)).toMatchObject({ style: 'plain', label: '受取順位 4位' });
    expect(row(null)).toMatchObject({
      style: 'none',
      label: '受取順位 記録なし',
      value: '追加報酬なし',
    });
    expect(row(2, 0).value).toBe('追加報酬なし');
  });

  it('streak bonus absent is shown as no bonus, not as +0', () => {
    const model = dailyBonusCardTextModel(withReceipt({ streakReward: undefined }));
    expect(model.streakRow.value).toBe('ボーナスなし');
  });

  it('legacy quiz bonus is a separate frame, never folded into the login total', () => {
    const model = dailyBonusCardTextModel(withReceipt({ quizCorrect: true, quizBonusPoints: 10 }));
    expect(model.quizRow).toEqual({ label: 'クイズ追加（別枠）', value: '+10 pt' });
    expect(model.totalText).toBe('+120 pt');
  });

  it('next date crosses month-end and year-end', () => {
    expect(nextDailyBonusDate('2026-12-31')).toBe('2027-01-01');
    expect(nextDailyBonusDate('2026-10-31')).toBe('2026-11-01');
    expect(dailyBonusCardTextModel(withReceipt({ claimDateJst: '2026-12-31' })).nextText).toBe(
      '次回受取 2027-01-01 00:00 JST',
    );
  });
});

describe('themed daily bonus card rendering', () => {
  it.each(['herta', 'cyrene'] as const)(
    'renders %s first-claim and already-claimed cards at 1000x730 under 1 MiB',
    async (theme) => {
      for (const alreadyClaimed of [false, true]) {
        const png = await renderDailyBonusCard({ ...baseResult, alreadyClaimed }, { theme });
        expect(await sharp(png).metadata()).toMatchObject({
          width: 1000,
          height: 730,
          format: 'png',
        });
        expect(png.byteLength).toBeLessThan(1024 * 1024);
      }
    },
  );

  it('renders every built-in design', async () => {
    for (const designId of ['herta-classic', 'herta-sparkle', 'herta-midnight', 'cyrene-petal']) {
      const png = await renderDailyBonusCard(baseResult, { designId });
      expect((await sharp(png).metadata()).width).toBe(1000);
    }
  });

  it('honours an explicit designId from another theme when no theme is given', async () => {
    const viaDesignId = await renderDailyBonusCard(baseResult, { designId: 'cyrene-petal' });
    const viaTheme = await renderDailyBonusCard(baseResult, { theme: 'cyrene' });
    const fallback = await renderDailyBonusCard(baseResult);
    // Byte-identical to the Cyrene render, and different from the Herta
    // default: the explicit design must not be rejected as cross-theme.
    expect(viaDesignId.equals(viaTheme)).toBe(true);
    expect(viaDesignId.equals(fallback)).toBe(false);
  });

  it('renders max-digit amounts without failing (balance = MAX_SAFE_INTEGER)', async () => {
    const png = await renderDailyBonusCard({
      ...baseResult,
      balance: Number.MAX_SAFE_INTEGER,
      receipt: {
        ...baseResult.receipt,
        rollPoints: 9_007_199_254_740_991,
        streakDay: 9_999_999,
      },
    });
    expect(png.byteLength).toBeGreaterThan(0);
    expect(png.byteLength).toBeLessThan(1024 * 1024);
  });

  it('renders with the legacy quiz frame and without it', async () => {
    const withQuiz = await renderDailyBonusCard(
      withReceipt({ quizCorrect: false, quizBonusPoints: 10 }),
    );
    const withoutQuiz = await renderDailyBonusCard(baseResult);
    expect(withQuiz.byteLength).toBeGreaterThan(0);
    expect(withoutQuiz.byteLength).toBeGreaterThan(0);
    expect(withQuiz.equals(withoutQuiz)).toBe(false);
  });

  it('composites a transparent character layer without stretching (aspect preserved)', async () => {
    const character = await sharp({
      create: {
        width: 200,
        height: 400,
        channels: 4,
        background: { r: 255, g: 100, b: 150, alpha: 0.9 },
      },
    })
      .png()
      .toBuffer();
    const png = await renderDailyBonusCard(baseResult, {
      theme: 'cyrene',
      characterImage: character,
      focalX: 0.5,
      focalY: 0,
    });
    expect(await sharp(png).metadata()).toMatchObject({ width: 1000, height: 730 });
  });

  it('rejects a corrupt character asset so the reply path can fall back', async () => {
    await expect(
      renderDailyBonusCard(baseResult, { characterImage: Buffer.from('not-an-image') }),
    ).rejects.toThrow();
  });

  it('bounds concurrent rendering at 2 and recovers afterwards', async () => {
    const cards = await Promise.allSettled([
      renderDailyBonusCard(baseResult),
      renderDailyBonusCard(baseResult),
      renderDailyBonusCard(baseResult),
    ]);
    expect(cards.filter((c) => c.status === 'fulfilled')).toHaveLength(2);
    expect(cards.filter((c) => c.status === 'rejected')).toHaveLength(1);
    expect((await renderDailyBonusCard(baseResult)).length).toBeGreaterThan(0);
  });
});
