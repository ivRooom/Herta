import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { renderDailyBonusCard } from './daily-bonus-card.js';
import {
  dailyBonusFailureMessage,
  dailyBonusResultText,
  dailyFirstClaimLabel,
  nextDailyBonusDate,
  type ConfirmedDailyBonus,
} from './daily-bonus-presentation.js';

const result: ConfirmedDailyBonus = {
  status: 'confirmed',
  alreadyClaimed: true,
  balance: 320,
  message: '本日は受取済みです。',
  receipt: {
    claimDateJst: '2026-10-30',
    rewardPoints: 44,
    rollPoints: 34,
    quizBonusPoints: 10,
    quizCorrect: true,
    streakDay: 3,
    channel: 'discord',
  },
};
describe('private daily bonus presentation', () => {
  it('renders a bounded PNG from the canonical receipt', async () => {
    const card = await renderDailyBonusCard(result);
    expect(await sharp(card).metadata()).toMatchObject({ width: 1000, height: 730, format: 'png' });
    expect(card.byteLength).toBeLessThan(1024 * 1024);
    expect(
      (await renderDailyBonusCard({ ...result, balance: Number.MAX_SAFE_INTEGER })).length,
    ).toBeGreaterThan(0);
  });
  it('labels first, second and third ranked claim receipts from the confirmed ledger', () => {
    expect(dailyFirstClaimLabel({ rank: 1, points: 10, scope: 'global' })).toBe(
      '🥇 1番乗り / 追加報酬 +10pt',
    );
    expect(dailyFirstClaimLabel({ rank: 2, points: 5, scope: 'global' })).toBe(
      '🥈 2番乗り / 追加報酬 +5pt',
    );
    expect(dailyFirstClaimLabel({ rank: 3, points: 3, scope: 'global' })).toBe(
      '🥉 3番乗り / 追加報酬 +3pt',
    );
    expect(dailyFirstClaimLabel({ rank: 4, points: 0, scope: 'global' })).toBe(
      '受取順位：4位 / 追加報酬なし',
    );
    expect(dailyFirstClaimLabel(null)).toBe('受取順位：記録なし / 追加報酬なし');
  });
  it('bounds concurrent rendering and recovers after busy fallback', async () => {
    const cards = await Promise.allSettled([
      renderDailyBonusCard(result),
      renderDailyBonusCard(result),
      renderDailyBonusCard(result),
    ]);
    expect(cards.filter((c) => c.status === 'fulfilled')).toHaveLength(2);
    expect(cards.filter((c) => c.status === 'rejected')).toHaveLength(1);
    expect((await renderDailyBonusCard(result)).length).toBeGreaterThan(0);
  });
  it('calculates next JST date across month, year and leap boundaries', () => {
    expect(nextDailyBonusDate('2026-12-31')).toBe('2027-01-01');
    expect(nextDailyBonusDate('2028-02-28')).toBe('2028-02-29');
    expect(nextDailyBonusDate('2026-10-31')).toBe('2026-11-01');
    expect(dailyBonusResultText(result)).toContain('2026-10-31 00:00 JST');
    expect(dailyBonusResultText(result)).toContain('Member・Discord共通');
    expect(dailyBonusResultText(result)).not.toContain('09:00');
    expect(dailyBonusResultText(result)).toContain(
      'ログイン基本分：+34pt / ログイン関連合計：+34pt',
    );
    expect(dailyBonusResultText(result)).toContain('デイリー問題：正解 / 正解追加：+10pt');
  });
  it('does not label identity/baseline failures as a missing profile', () => {
    expect(dailyBonusFailureMessage('profile_required')).toContain(
      'まだivRooomのプロフィールが作成されていません',
    );
    expect(dailyBonusFailureMessage('account_initialization_required')).toContain(
      'プロフィールは登録済み',
    );
    for (const status of ['unlinked', 'unavailable'] as const)
      expect(dailyBonusFailureMessage(status)).not.toContain('まだivRooomのプロフィール');
  });
});
