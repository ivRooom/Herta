import { AttachmentBuilder, EmbedBuilder, type ButtonInteraction } from 'discord.js';
import sharp from 'sharp';
import { renderDailyBonusCard } from './daily-bonus-card.js';
import { dailyQuizResultCardEnabled, type DailyQuizStudioSettings } from './daily-quiz-settings.js';
import {
  dailyBonusResultText,
  loginBonusEarned,
  dailyFirstClaimLabel,
  type ConfirmedDailyBonus,
} from './daily-bonus-presentation.js';
import type { DailyBonusCardConfigProvider } from './daily-bonus-card-config.js';
import { selectDailyBonusCardDesign } from './daily-bonus-card-selector.js';

/**
 * Optional themed-card dependencies (Phase 2). All optional: with no deps the
 * reply keeps its exact legacy behaviour (standard card when the Studio
 * result-card setting is on, otherwise text + Embed).
 */
export interface DailyBonusReplyDeps {
  /** Environment source for DAILY_BONUS_RESULT_CARD_ENABLED. Defaults to process.env. */
  env?: Record<string, string | undefined>;
  /**
   * Internal member key used only as a selection hash input. Never displayed,
   * never logged, never put into an attachment name. Phase 3 supplies the
   * wallet member id from the claim context.
   */
  memberKey?: string;
  /** Published-config provider (Phase 3 wires the real fetcher). */
  configProvider?: DailyBonusCardConfigProvider | null;
  /** Studio-side resultCardEnabled flag for the bonus card, when known. */
  studioResultCardEnabled?: boolean;
}

const envFlagOn = (value: string | undefined): boolean => value === 'true';

/**
 * The themed card needs BOTH gates open: the env flag
 * DAILY_BONUS_RESULT_CARD_ENABLED and the Studio resultCardEnabled setting.
 * The semantics mirror dailyQuizResultCardEnabled exactly (one kill-switch
 * contract for both gates): the env flag is on only for the exact string
 * 'true', and the Studio setting closes the gate only when it is explicitly
 * false — an unset Studio value is no restriction. Either gate closed means:
 * do not fetch assets, keep the current text + Embed / standard-card
 * behaviour.
 */
export function dailyBonusThemedCardEnabled(
  env: Record<string, string | undefined>,
  studioResultCardEnabled: boolean,
): boolean {
  return envFlagOn(env.DAILY_BONUS_RESULT_CARD_ENABLED) && studioResultCardEnabled;
}

export async function replyDailyBonusResult(
  interaction: Pick<ButtonInteraction, 'editReply'>,
  result: ConfirmedDailyBonus,
  render = renderDailyBonusCard,
  studioSettings: DailyQuizStudioSettings = {},
  deps: DailyBonusReplyDeps = {},
) {
  const loginTotal = loginBonusEarned(result);
  const fallback = {
    content: dailyBonusResultText(result),
    embeds: [
      new EmbedBuilder()
        .setColor(0xb9a2ff)
        .setTitle(
          result.alreadyClaimed
            ? '🎁 本日のログインボーナス（受取済み）'
            : '🎁 ログインボーナス獲得！',
        )
        .addFields(
          {
            name: 'ログイン関連獲得ポイント',
            value: `+${loginTotal.toLocaleString('ja-JP')}pt`,
            inline: true,
          },
          {
            name: 'ログイン基本分',
            value: `+${result.receipt.rollPoints}pt`,
            inline: true,
          },
          ...(result.receipt.quizCorrect != null || result.receipt.quizBonusPoints > 0
            ? [
                {
                  name: 'クイズ正解追加（別枠）',
                  value: `+${result.receipt.quizBonusPoints}pt`,
                  inline: true,
                },
              ]
            : []),
          {
            name: '現在の保有ポイント',
            value: `${result.balance.toLocaleString('ja-JP')}pt`,
            inline: true,
          },
          {
            name: '連続ログイン',
            value: `${result.receipt.streakDay.toLocaleString('ja-JP')}日`,
            inline: true,
          },
          {
            name: '本日の受取順位・追加報酬',
            value: dailyFirstClaimLabel(result.receipt.firstClaimReward),
            inline: false,
          },
        )
        .setFooter({
          text: `受取日 ${result.receipt.claimDateJst} JST ・ 問題の回答は「今日の問題に挑戦」から`,
        }),
    ],
    components: [],
    allowedMentions: { parse: [] as never[] },
  };
  // Themed card path (Phase 2). Both gates must be open; otherwise assets are
  // never fetched. Any failure here (no config, zero candidates, corrupt
  // asset, render congestion) falls through to the standard card below, and
  // from there to text + Embed. The claim itself is already committed and is
  // never re-run for presentation.
  // Same semantics as dailyQuizResultCardEnabled: only an explicit Studio
  // false closes the gate. The production caller passes no
  // deps.studioResultCardEnabled, so this derivation decides the themed gate
  // for guilds that have not saved the Studio setting.
  const studioResultCardEnabled =
    deps.studioResultCardEnabled ??
    (studioSettings as { resultCardEnabled?: unknown }).resultCardEnabled !== false;
  if (
    deps.configProvider &&
    dailyBonusThemedCardEnabled(deps.env ?? process.env, studioResultCardEnabled)
  ) {
    try {
      const config = await deps.configProvider.fetchConfig();
      if (config?.resultCardEnabled) {
        const selection = selectDailyBonusCardDesign(config.candidates, {
          memberKey: deps.memberKey ?? '',
          claimDateJst: result.receipt.claimDateJst,
          revision: config.revision,
          fixedCandidateId: config.fixedCandidateId ?? null,
        });
        if (selection) {
          let characterImage: Buffer | null = null;
          if (selection.candidate.characterMediaId) {
            characterImage = await deps.configProvider.fetchCharacterImage(selection.candidate);
            if (!characterImage) {
              // A candidate that names a character asset but whose fetch
              // came back empty is a themed-path failure: fall back instead
              // of shipping the themed card silently without its character.
              throw new Error('DailyBonusCardAssetUnavailable');
            }
            if (characterImage) {
              // Corrupt assets must not reach the themed renderer path as a
              // silent blank layer: undecodable data falls back instead.
              const meta = await sharp(characterImage).metadata();
              if (!meta.width || !meta.height) throw new Error('DailyBonusCardAssetCorrupt');
            }
          }
          const card = await render(result, { selection, characterImage });
          await interaction.editReply({
            ...fallback,
            embeds: [],
            files: [new AttachmentBuilder(card, { name: 'herta-daily-bonus.png' })],
          });
          return;
        }
      }
    } catch {
      // Fall through to the standard card / text + Embed fallback.
    }
  }
  // The real dailyQuizResultCardEnabled takes the env as its second argument
  // (env is the kill switch, Studio only restricts). Pass the same env source
  // the themed gate used so both gates agree; it defaults to process.env,
  // which is exactly the pre-Phase-2 call.
  if (dailyQuizResultCardEnabled(studioSettings, deps.env ?? process.env)) {
    try {
      const card = await render(result);
      await interaction.editReply({
        ...fallback,
        embeds: [],
        files: [new AttachmentBuilder(card, { name: 'herta-daily-bonus.png' })],
      });
      return;
    } catch {
      // The canonical claim is committed. Retry only presentation, never the award.
      await interaction.editReply({ ...fallback, files: [], attachments: [] });
      return;
    }
  }
  await interaction.editReply(fallback);
}
