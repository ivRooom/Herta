import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { dailyBonusThemedCardEnabled, replyDailyBonusResult } from './daily-bonus-reply.js';
import { renderDailyBonusCard } from './daily-bonus-card.js';
import type { ConfirmedDailyBonus } from './daily-bonus-presentation.js';
import type {
  DailyBonusCardConfig,
  DailyBonusCardConfigProvider,
} from './daily-bonus-card-config.js';

const result: ConfirmedDailyBonus = {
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

const config: DailyBonusCardConfig = {
  revision: 'rev-1',
  resultCardEnabled: true,
  candidates: [
    { id: 'h1', theme: 'herta', designId: 'herta-classic', enabled: true, published: true },
    { id: 'c1', theme: 'cyrene', designId: 'cyrene-petal', enabled: true, published: true },
  ],
};

const makeProvider = (
  cfg: DailyBonusCardConfig | null,
  characterImage: Buffer | null = null,
): DailyBonusCardConfigProvider & {
  fetchConfig: ReturnType<typeof vi.fn>;
  fetchCharacterImage: ReturnType<typeof vi.fn>;
} => ({
  fetchConfig: vi.fn(async () => cfg),
  fetchCharacterImage: vi.fn(async () => characterImage),
});

const fakeInteraction = () => {
  const calls: Record<string, unknown>[] = [];
  return {
    calls,
    interaction: {
      editReply: async (payload: Record<string, unknown>) => {
        calls.push(payload);
      },
    },
  };
};

const themedEnv = { DAILY_BONUS_RESULT_CARD_ENABLED: 'true' };

describe('daily bonus themed reply fallbacks', () => {
  it('gate helper needs both env and Studio flags', () => {
    expect(dailyBonusThemedCardEnabled(themedEnv, true)).toBe(true);
    expect(dailyBonusThemedCardEnabled(themedEnv, false)).toBe(false);
    expect(dailyBonusThemedCardEnabled({}, true)).toBe(false);
    expect(dailyBonusThemedCardEnabled({ DAILY_BONUS_RESULT_CARD_ENABLED: '0' }, true)).toBe(false);
  });

  it('env off: never fetches assets, replies with text + Embed', async () => {
    const provider = makeProvider(config);
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      {},
      { env: {}, studioResultCardEnabled: true, configProvider: provider, memberKey: 'm-1' },
    );
    expect(provider.fetchConfig).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.files).toBeUndefined();
    expect(Array.isArray(calls[0]!.embeds)).toBe(true);
    expect(String(calls[0]!.content)).toContain('Member・Discord共通');
  });

  it('Studio flag off: never fetches assets even with env on', async () => {
    const provider = makeProvider(config);
    const { interaction } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      {},
      {
        env: themedEnv,
        studioResultCardEnabled: false,
        configProvider: provider,
        memberKey: 'm-1',
      },
    );
    expect(provider.fetchConfig).not.toHaveBeenCalled();
  });

  it('both on: renders the themed card as the only attachment', async () => {
    const provider = makeProvider(config);
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      {},
      { env: themedEnv, studioResultCardEnabled: true, configProvider: provider, memberKey: 'm-1' },
    );
    expect(provider.fetchConfig).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(1);
    const files = calls[0]!.files as { attachment: Buffer; name: string }[];
    expect(files).toHaveLength(1);
    // Attachment names never leak member/receipt identifiers.
    expect(files[0]!.name).toBe('herta-daily-bonus.png');
    expect(await sharp(files[0]!.attachment).metadata()).toMatchObject({
      width: 1000,
      height: 730,
    });
  });

  it('config fetch failure -> standard card, never a re-claim', async () => {
    const provider: DailyBonusCardConfigProvider = {
      fetchConfig: async () => {
        throw new Error('network down');
      },
      fetchCharacterImage: async () => null,
    };
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      { resultCardEnabled: true } as never,
      { env: themedEnv, studioResultCardEnabled: true, configProvider: provider, memberKey: 'm-1' },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.files).toHaveLength(1);
  });

  it('zero candidates -> standard card', async () => {
    const provider = makeProvider({ ...config, candidates: [] });
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      { resultCardEnabled: true } as never,
      { env: themedEnv, studioResultCardEnabled: true, configProvider: provider, memberKey: 'm-1' },
    );
    expect(calls[0]!.files).toHaveLength(1);
  });

  it('corrupt character asset -> standard card fallback', async () => {
    const corruptConfig: DailyBonusCardConfig = {
      ...config,
      fixedCandidateId: 'h1',
      candidates: [
        {
          id: 'h1',
          theme: 'herta',
          designId: 'herta-classic',
          enabled: true,
          published: true,
          characterMediaId: 'media-1',
        },
      ],
    };
    const provider = makeProvider(corruptConfig, Buffer.from('definitely-not-an-image'));
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      renderDailyBonusCard,
      { resultCardEnabled: true } as never,
      { env: themedEnv, studioResultCardEnabled: true, configProvider: provider, memberKey: 'm-1' },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.files).toHaveLength(1);
  });

  it('render failure -> body + Embed (claim is not re-run)', async () => {
    const failingRender = async (): Promise<Buffer> => {
      throw new Error('DailyBonusCardBusy');
    };
    const { interaction, calls } = fakeInteraction();
    await replyDailyBonusResult(
      interaction as never,
      result,
      failingRender as never,
      { resultCardEnabled: true } as never,
      // env on + Studio settings on opens the standard-card gate (themed path
      // stays off via studioResultCardEnabled: false), so the render runs
      // and its failure is what is exercised here.
      { env: themedEnv, studioResultCardEnabled: false, memberKey: 'm-1' },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.files).toEqual([]);
    expect(Array.isArray(calls[0]!.embeds)).toBe(true);
    expect(String(calls[0]!.content)).toContain('+120pt');
  });
});
