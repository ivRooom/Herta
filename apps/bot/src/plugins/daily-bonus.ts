import { createHash } from 'node:crypto';
import {
  AttachmentBuilder,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type Client,
  type ButtonInteraction,
  type ModalSubmitInteraction,
} from 'discord.js';
import {
  getDailyAnnouncement,
  getActiveDailyBonusTemplateRevision,
  claimNextDailyBonusTestSend,
  completeDailyBonusTestSend,
  listDailySpecialDayRules,
  reserveDailyAnnouncement,
  captureDailyAnnouncementPopulation,
  setDailyAnnouncement,
  setDailyAnnouncementTemplateRevision,
  recordDailyClaim,
  type PrismaClient,
} from '@herta/db';
import { dailyBonusManifest } from '@herta/plugin-catalog';
import { definePlugin, type PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  dailyBonusCalendarDate,
  dailyBonusDate,
  dailyBonusAllowedMentions,
  rejectDailyBonus,
} from './daily-bonus-policy.js';
import { captureDailyBonusPopulation } from './daily-bonus-population.js';
import { fetchDailyTodayHistory, type DailyBundleThemeKey } from './daily-today-history.js';
import { dailyBonusSendOpensAt, resolveDailyBonusScheduleTime } from './daily-bonus-schedule.js';
import { resolveSpecialDayOverride, type SpecialDayOverride } from './daily-special-days.js';

/** Accent colors for the daily bundle themes (ivrm-web #1304). */
const DAILY_BUNDLE_THEME_COLORS: Record<DailyBundleThemeKey, number> = {
  standard: 0xb9a2ff,
  halloween: 0xf4900c,
  christmas: 0xc0392b,
  new_year: 0xd4af37,
  sakura: 0xf2a7bb,
  summer: 0x38a3d1,
  autumn: 0xb5651d,
  anniversary: 0xffb300,
};
import { EMPTY_FORTUNE_PROFILE } from './fortune-core.js';
import { fetchIvrmFortuneProfile } from './fortune-ivrm-profile.js';
import { claimDailyBonus, dailyBonusStatus, type DailyWalletResult } from './daily-bonus-wallet.js';
import { savedDailyFortune } from './daily-fortune.js';
import { renderFortuneCard } from './fortune-card.js';
import { handleDailyParticipation, isParticipationInteraction } from './daily-participation.js';
import { scanParticipationResults } from './daily-participation-results.js';
import { scanCorrectionDeliveries } from './daily-participation-corrections.js';
import { scanRescueAnnouncements } from './daily-participation-rescue.js';
import {
  dailyQuizParticipationEnabled,
  loadDailyQuizStudioSettings,
} from './daily-quiz-settings.js';
import { replyDailyBonusResult } from './daily-bonus-reply.js';
import { getHertaDailyBonusCardConfigProvider } from './daily-bonus-card-config.js';
import { dailyAnniversaryHeading, dailyBonusFailureMessage } from './daily-bonus-presentation.js';
import {
  buildDailyBonusMessageContent,
  dailyBonusActionRow,
  dailyBonusTestActionRow,
  matchesDailyBonusMessageContent,
} from './daily-bonus-buttons.js';
import { fetchQuestBoardView } from './quest-board.js';
import { buildQuestBoardErrorEmbed } from './quest-board-core.js';
import {
  dailySupportActionRow,
  dailySupportFailureClass,
  handleDailySupportNotify,
  isDailySupportInteraction,
  type DailySupportFailureClass,
} from './daily-support.js';

interface Config {
  enabled: boolean;
  channelId: string;
  alertChannelId?: string;
  notificationRoleId: string;
  supportMentionId: string;
  scheduleTime: string;
  fortuneEnabled: boolean;
  anniversaryLimit: number;
  anniversaryCategories: string[];
  messageTemplate: string;
}
type Context = PluginRuntimeContext<Config, Client, PrismaClient>;
/**
 * Canonical Member Portal daily page, linked from the announcement
 * embed title. This URL is a fixed system value: it must not become
 * editable through Studio/Composer settings, so an announcement can
 * never be turned into an arbitrary external link.
 */
const MEMBER_DAILY_URL = 'https://member.ivrm.jp/participation';

/**
 * Load the day's special-day override (#705). The rules table is
 * applied by a separate migration gate, so any failure (including a
 * missing table) degrades to the standard announcement.
 */
async function loadSpecialDayOverride(
  prisma: PrismaClient,
  guildId: string,
  date: string,
): Promise<SpecialDayOverride | null> {
  try {
    return resolveSpecialDayOverride(await listDailySpecialDayRules(prisma, guildId), date);
  } catch {
    return null;
  }
}

/**
 * Load the guild's active message-template revision (#766 Phase C).
 * The revisions table is applied by a separate migration gate, so any
 * failure (including a missing table) degrades to the plugin config
 * template.
 */
async function loadActiveTemplateRevision(prisma: PrismaClient, guildId: string) {
  try {
    return await getActiveDailyBonusTemplateRevision(prisma, guildId);
  } catch {
    return null;
  }
}

const timers = new Map<string, NodeJS.Timeout>();
const running = new Set<string>();
const questViewInFlight = new Set<string>();
const generations = new Map<string, number>();
export const dailyBonusPlugin = definePlugin<Config, Client, PrismaClient>({
  manifest: dailyBonusManifest,
  async onEnable(ctx) {
    stop(ctx.guildId);
    if (!ctx.config.enabled) return;
    const run = () => {
      void scanDailyBonus(ctx).catch(() => ctx.logger.warn('Daily bonus scan failed'));
    };
    const timer = setInterval(run, 30_000);
    timer.unref();
    timers.set(ctx.guildId, timer);
    run();
  },
  async onDisable(ctx) {
    stop(ctx.guildId);
  },
  provideEvents() {
    return [
      {
        event: 'interactionCreate',
        async handler(ctx, ...args) {
          const interaction = args[0] as ButtonInteraction | ModalSubmitInteraction | undefined;
          if (interaction?.isButton() && isDailySupportInteraction(interaction.customId)) {
            await handleDailySupportNotify(ctx, interaction);
            return;
          }
          if (
            interaction &&
            (interaction.isButton() || interaction.isModalSubmit()) &&
            (interaction.customId.startsWith('daily-participation:') ||
              (isParticipationInteraction(interaction) &&
                dailyQuizParticipationEnabled(
                  await loadDailyQuizStudioSettings(ctx.prisma, ctx.guildId),
                )))
          ) {
            const activeGeneration = generations.get(ctx.guildId) ?? 0;
            await handleDailyParticipation(
              ctx,
              interaction,
              () => activeGeneration === (generations.get(ctx.guildId) ?? 0),
            );
            return;
          }
          if (interaction?.isButton() && interaction.customId.startsWith('daily-bonus-test:')) {
            // TEST message buttons are inert by design (#723): they can
            // never claim, answer, generate a fortune or move points.
            await interaction.reply({
              content:
                '🧪 これはTEST通知です。ボタンは表示確認用で、本番の受取・問題回答・運勢・ポイント付与は行われません。',
              flags: MessageFlags.Ephemeral,
            });
            return;
          }
          if (interaction?.isButton() && interaction.customId.startsWith('daily-bonus:quests:')) {
            await handleDailyBonusQuests(ctx, interaction);
            return;
          }
          if (!interaction?.isButton() || !interaction.customId.startsWith('daily-bonus:')) return;
          await handleDailyBonus(ctx, interaction);
        },
      },
    ];
  },
});
function stop(guild: string) {
  const timer = timers.get(guild);
  if (timer) clearInterval(timer);
  timers.delete(guild);
  generations.set(guild, (generations.get(guild) ?? 0) + 1);
}
/**
 * Deliver queued TEST sends (#766 Phase D1 / #723). The request row is
 * the only state: no production announcement, nonce or resend logic is
 * involved, the role is never pinged, and an unknown delivery outcome
 * is recorded as 'uncertain' instead of being retried.
 */
async function scanDailyBonusTestSends(ctx: Context) {
  let request;
  try {
    request = await claimNextDailyBonusTestSend(ctx.prisma, ctx.guildId);
  } catch {
    return; // Table not applied yet: test sends stay unavailable.
  }
  if (!request) return;
  const fail = (errorCode: string) =>
    completeDailyBonusTestSend(ctx.prisma, request.id, 'failed', null, errorCode).catch(
      () => false,
    );
  try {
    const guild = await ctx.client.guilds.fetch(ctx.guildId);
    const channel = await guild.channels.fetch(request.channel_id);
    const me = await guild.members.fetchMe();
    if (!channel?.isTextBased() || channel.isThread() || !('send' in channel)) {
      await fail('TestTargetInvalid');
      return;
    }
    const permissions = channel.permissionsFor(me);
    if (
      !permissions?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
    ) {
      await fail('TestTargetPermissions');
      return;
    }
    // Preview mode: a test send never freezes the day's snapshot.
    const todayHistory = await fetchDailyTodayHistory(
      ctx.guildId,
      request.target_date,
      ctx.config.anniversaryLimit,
      undefined,
      'preview',
    );
    const events = todayHistory?.events ?? [];
    const bundle = todayHistory?.bundle ?? null;
    const specialDay = await loadSpecialDayOverride(ctx.prisma, ctx.guildId, request.target_date);
    const templateRevision = await loadActiveTemplateRevision(ctx.prisma, ctx.guildId);
    const baseTemplate = templateRevision?.message_template ?? ctx.config.messageTemplate;
    const embed = new EmbedBuilder()
      .setColor(bundle?.themeKey ? DAILY_BUNDLE_THEME_COLORS[bundle.themeKey] : 0xb9a2ff)
      .setTitle(
        `【TEST】${specialDay?.title ?? `🎁 ${request.target_date} 本日のログインボーナス`}`,
      )
      .setURL(MEMBER_DAILY_URL)
      .setDescription(
        `${specialDay?.intro ?? baseTemplate}\n\n下のボタンで共通ログインボーナスを受け取れます。\n付与額・連続日数はメンバーポータルと共通です。\n受取期限：当日23:59 JST\n📋 [クエストボードはこちら](https://member.ivrm.jp/quests)`,
      )
      .setFooter({
        text: '🧪 これはTEST送信です。本番の受取・ポイント付与は行われません',
      });
    if (bundle?.image) embed.setImage(bundle.image.url);
    if (events.length)
      embed.addFields({
        name: dailyAnniversaryHeading(events.length),
        value: '公式情報を確認した本日の記念日です。',
      });
    for (const event of events)
      embed.addFields({
        name: `🎮 ${event.title}${event.anniversary === null ? '' : `（${event.anniversary}周年）`}`,
        value: `${event.summary || '記念日をお祝いしましょう'}\n[出典](${event.sourceUrl})`,
      });
    if (process.env.DAILY_BONUS_ENABLED !== 'true') {
      await fail('ConfigurationChanged');
      return;
    }
    try {
      const message = await channel.send({
        content: bundle?.video ? bundle.video.url : undefined,
        embeds: [embed],
        components: [dailyBonusTestActionRow(request.id)],
        allowedMentions: { parse: [] },
      });
      await completeDailyBonusTestSend(ctx.prisma, request.id, 'sent', message.id, null);
    } catch {
      await completeDailyBonusTestSend(
        ctx.prisma,
        request.id,
        'uncertain',
        null,
        'DiscordSendUnconfirmed',
      ).catch(() => false);
    }
  } catch {
    await fail('TestSendFailed');
  }
}
export async function scanDailyBonus(ctx: Context, now = new Date()) {
  if (process.env.DAILY_BONUS_ENABLED !== 'true' || !ctx.config.enabled || running.has(ctx.guildId))
    return;
  // TEST sends (#723) target their own channel and are independent of
  // the daily slot, so they are scanned before the production gates.
  await scanDailyBonusTestSends(ctx).catch(() =>
    ctx.logger.warn('Daily bonus test send scan failed'),
  );
  if (!ctx.config.channelId) return;
  // Announcements are created for the JST calendar day itself, and
  // admission (dailyBonusDate) resolves to the same calendar date
  // (ivrm-web #2523), so creation and admission always agree.
  const date = dailyBonusCalendarDate(now);
  // The send time is configurable within the calendar day, but the day
  // itself is anchored at 00:00 JST: the date above, the claim window,
  // and the receive deadline never move with scheduleTime.
  const sendOpensAt = dailyBonusSendOpensAt(
    date,
    resolveDailyBonusScheduleTime(ctx.config.scheduleTime),
  );
  const resultGeneration = generations.get(ctx.guildId) ?? 0;
  await scanParticipationResults(
    ctx,
    () => resultGeneration === (generations.get(ctx.guildId) ?? 0),
  );
  await scanCorrectionDeliveries(
    ctx,
    () => resultGeneration === (generations.get(ctx.guildId) ?? 0),
  );
  await scanRescueAnnouncements(
    ctx,
    () => resultGeneration === (generations.get(ctx.guildId) ?? 0),
  );
  if (resultGeneration !== (generations.get(ctx.guildId) ?? 0)) return;
  if (now.getTime() < sendOpensAt) return;
  // A late restart may deliver today's message; never creates a past-day occurrence.
  running.add(ctx.guildId);
  const generation = generations.get(ctx.guildId) ?? 0;
  try {
    const prior = await getDailyAnnouncement(ctx.prisma, ctx.guildId, date);
    if (prior?.status === 'sending' && new Date(prior.updated_at).getTime() < Date.now() - 120000) {
      await ctx.prisma
        .$executeRaw`UPDATE daily_bonus_announcements SET status='uncertain',error_code='InterruptedSendRequiresReview',updated_at=NOW() WHERE guild_id=${ctx.guildId} AND target_date=${date} AND status='sending' AND updated_at<NOW()-INTERVAL '2 minutes'`;
      return;
    }
    if (prior?.status === 'uncertain' && prior.error_code === 'ReconcileRequested') {
      const guild = await ctx.client.guilds.fetch(ctx.guildId),
        channel = await guild.channels.fetch(prior.channel_id);
      if (!channel?.isTextBased() || !('messages' in channel)) return;
      const messages = await channel.messages.fetch({ limit: 100 });
      const matches = messages.filter(
        (message) =>
          message.author.id === ctx.client.user?.id &&
          message.createdTimestamp >= sendOpensAt &&
          matchesDailyBonusMessageContent(message.content, prior.role_id) &&
          message.components.some(
            (row) =>
              'components' in row &&
              row.components.some(
                (component) =>
                  'customId' in component && component.customId === `daily-bonus:${date}`,
              ),
          ),
      );
      if (matches.size === 1)
        await setDailyAnnouncement(
          ctx.prisma,
          ctx.guildId,
          date,
          'sent',
          matches.first()!.id,
          null,
        );
      else
        await setDailyAnnouncement(
          ctx.prisma,
          ctx.guildId,
          date,
          'uncertain',
          null,
          matches.size ? 'MultipleMessagesRequireReview' : 'MessageNotFoundRequiresReview',
        );
      return;
    }
    if (prior && prior.status !== 'pending') return; // uncertain never blindly resent.
    const reservation = await reserveDailyAnnouncement(
      ctx.prisma,
      ctx.guildId,
      date,
      ctx.config.channelId,
      ctx.config.notificationRoleId,
    );
    if (!reservation) return;
    try {
      const guild = await ctx.client.guilds.fetch(ctx.guildId);
      const role = await guild.roles.fetch(ctx.config.notificationRoleId);
      const channel = await guild.channels.fetch(ctx.config.channelId);
      const me = await guild.members.fetchMe();
      if (
        !role ||
        role.id === guild.id ||
        !channel?.isTextBased() ||
        channel.isThread() ||
        !('send' in channel)
      )
        throw new Error('InvalidDailyBonusTarget');
      const permissions = channel.permissionsFor(me);
      if (
        !permissions?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
          PermissionFlagsBits.ReadMessageHistory,
        ]) ||
        (!role.mentionable && !permissions.has(PermissionFlagsBits.MentionEveryone))
      )
        throw new Error('DailyBonusPermissions');
      const population = await captureDailyBonusPopulation(guild, role.id);
      await captureDailyAnnouncementPopulation(ctx.prisma, ctx.guildId, date, role.id, population);
      const todayHistory = await fetchDailyTodayHistory(
        ctx.guildId,
        date,
        ctx.config.anniversaryLimit,
      );
      const events = todayHistory?.events ?? [];
      const bundle = todayHistory?.bundle ?? null;
      const specialDay = await loadSpecialDayOverride(ctx.prisma, ctx.guildId, date);
      const templateRevision = await loadActiveTemplateRevision(ctx.prisma, ctx.guildId);
      const baseTemplate = templateRevision?.message_template ?? ctx.config.messageTemplate;
      const embed = new EmbedBuilder()
        .setColor(bundle?.themeKey ? DAILY_BUNDLE_THEME_COLORS[bundle.themeKey] : 0xb9a2ff)
        .setTitle(specialDay?.title ?? `🎁 ${date} 本日のログインボーナス`)
        .setURL(MEMBER_DAILY_URL)
        .setDescription(
          `${specialDay?.intro ?? baseTemplate}\n\n下のボタンで共通ログインボーナスを受け取れます。\n付与額・連続日数はメンバーポータルと共通です。\n受取期限：当日23:59 JST\n📋 [クエストボードはこちら](https://member.ivrm.jp/quests)`,
        )
        .setFooter({ text: '受取と今日の運勢は本人にだけ表示します' });
      if (bundle?.image) embed.setImage(bundle.image.url);
      if (events.length)
        embed.addFields({
          name: dailyAnniversaryHeading(events.length),
          value: '公式情報を確認した本日の記念日です。',
        });
      for (const event of events)
        embed.addFields({
          name: `🎮 ${event.title}${event.anniversary === null ? '' : `（${event.anniversary}周年）`}`,
          value: `${event.summary || '記念日をお祝いしましょう'}\n[出典](${event.sourceUrl})`,
        });
      if (
        generation !== (generations.get(ctx.guildId) ?? 0) ||
        process.env.DAILY_BONUS_ENABLED !== 'true' ||
        dailyBonusCalendarDate(new Date()) !== date
      ) {
        await setDailyAnnouncement(
          ctx.prisma,
          ctx.guildId,
          date,
          'failed',
          null,
          'ConfigurationChanged',
        );
        return;
      }
      try {
        const message = await channel.send({
          content: buildDailyBonusMessageContent(role.id, bundle?.video?.url ?? null),
          embeds: [embed],
          components: [
            dailyBonusActionRow(
              date,
              dailyQuizParticipationEnabled(
                await loadDailyQuizStudioSettings(ctx.prisma, ctx.guildId),
              ),
            ),
          ],
          allowedMentions: dailyBonusAllowedMentions(role.id),
          nonce: createHash('sha256').update(`${ctx.guildId}:${date}`).digest('hex').slice(0, 25),
          enforceNonce: true,
        });
        await setDailyAnnouncement(ctx.prisma, ctx.guildId, date, 'sent', message.id, null);
        if (templateRevision) {
          // Delivery snapshot for audit (#766 Phase C). Best-effort:
          // the announcement itself is already recorded as sent.
          try {
            await setDailyAnnouncementTemplateRevision(
              ctx.prisma,
              ctx.guildId,
              date,
              templateRevision.id,
            );
          } catch {
            // Audit-only; never fail a sent announcement over it.
          }
        }
      } catch {
        await setDailyAnnouncement(
          ctx.prisma,
          ctx.guildId,
          date,
          'uncertain',
          null,
          'DiscordSendUnconfirmed',
        );
      }
    } catch {
      await setDailyAnnouncement(
        ctx.prisma,
        ctx.guildId,
        date,
        'failed',
        null,
        'TargetOrPermissionInvalid',
      );
    }
  } finally {
    running.delete(ctx.guildId);
  }
}
/**
 * Claim failure replies gain the support escalation row (#896) when the
 * failure is a service-side one the member cannot resolve alone. Setup
 * states keep their plain self-service guidance.
 */
async function replyClaimFailure(
  ctx: Context,
  interaction: ButtonInteraction,
  status: DailyWalletResult['status'],
  date: string,
  failureClass: DailySupportFailureClass | null = dailySupportFailureClass(status),
) {
  const content = dailyBonusFailureMessage(status);
  if (!failureClass) {
    await interaction.editReply(content);
    return;
  }
  await interaction.editReply({
    content,
    components: [dailySupportActionRow({ kind: 'claim', failureClass, target: date }, ctx.config)],
  });
}

/**
 * Quest view button (#954): answers only the presser (ephemeral) with
 * their own quest board, reusing the /quest command's fetch and
 * rendering (#946). The date in the customId is informational: the
 * board API derives the current periods server-side. Read-only - it
 * never claims, answers or moves points.
 */
async function handleDailyBonusQuests(ctx: Context, interaction: ButtonInteraction) {
  if (interaction.guildId !== ctx.guildId) return;
  const key = `${ctx.guildId}:${interaction.user.id}`;
  if (questViewInFlight.has(key)) {
    await interaction.reply({
      content: 'クエストを表示中です。完了するまでお待ちください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  questViewInFlight.add(key);
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const fetched = await fetchQuestBoardView(ctx.guildId, interaction.user.id, 'daily');
    if (fetched.kind === 'error') {
      await interaction.editReply({ embeds: [buildQuestBoardErrorEmbed(fetched.result)] });
      return;
    }
    await interaction.editReply({
      embeds: fetched.view.embeds,
      components: fetched.view.components,
      files: fetched.view.files,
    });
  } catch {
    ctx.logger.warn('Daily bonus quest view failed');
    await interaction
      .editReply('クエストを表示できませんでした。少し待ってから再度お試しください。')
      .catch(() => undefined);
  } finally {
    questViewInFlight.delete(key);
  }
}

async function handleDailyBonus(ctx: Context, interaction: ButtonInteraction) {
  const generation = generations.get(ctx.guildId) ?? 0;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (process.env.DAILY_BONUS_ENABLED !== 'true') {
      await interaction.editReply('デイリーボーナスは現在準備中です。');
      return;
    }
    // Legacy V1 quiz buttons on old announcements have no handler here any
    // more: they fall through to the generic rejection below and can never
    // claim points. The quiz entrypoint lives in Daily Participation V2 only.
    const auxiliary = /^daily-bonus:(fortune):(\d{4}-\d{2}-\d{2})$/.exec(interaction.customId);
    const date = auxiliary?.[2] ?? interaction.customId.slice('daily-bonus:'.length);
    const originalMessage = interaction.message.id;
    const announcement = await getDailyAnnouncement(ctx.prisma, ctx.guildId, date);
    const member =
      interaction.guildId === ctx.guildId
        ? await interaction.guild?.members.fetch({ user: interaction.user.id, force: true })
        : null;
    const rejection = rejectDailyBonus({
      enabled: ctx.config.enabled,
      configuredGuildId: ctx.guildId,
      interactionGuildId: interaction.guildId,
      configuredRoleId: ctx.config.notificationRoleId,
      memberRoleIds: member ? [...member.roles.cache.keys()] : [],
      announcementMessageId: announcement?.message_id ?? '',
      interactionMessageId: originalMessage,
      announcementDate: date,
      announcementStatus: announcement?.status === 'sent' ? 'sent' : 'disabled',
      now: new Date(),
    });
    if (
      rejection ||
      announcement?.channel_id !== interaction.channelId ||
      announcement.role_id !== ctx.config.notificationRoleId
    ) {
      await interaction.editReply(
        'このボーナスは受け取れません。対象ロール・当日の通知・受取期限を確認してください。',
      );
      return;
    }
    // Deleted/foreign original announcements never authorize a private quiz response.
    const originalChannel = await interaction.guild!.channels.fetch(announcement.channel_id);
    if (
      !originalChannel?.isTextBased() ||
      !('messages' in originalChannel) ||
      !(await originalChannel.messages.fetch(originalMessage))
    ) {
      await interaction.editReply('元の通知を確認できません。');
      return;
    }
    if (auxiliary?.[1] === 'fortune') {
      if (!ctx.config.fortuneEnabled) {
        await interaction.editReply('今日の運勢は現在無効です。');
        return;
      }
      try {
        await displayDailyFortune(ctx, interaction, date);
      } catch {
        await interaction.editReply(
          '運勢を表示できませんでした。/fortune today から再確認できます。',
        );
      }
      return;
    }
    const status = await dailyBonusStatus(ctx.guildId, interaction.user.id);
    if (status.status !== 'ready' && status.status !== 'confirmed') {
      if (status.status === 'unavailable') {
        // Keep why the wallet call failed: without this log and record,
        // the generic member reply is the only trace of the failure.
        ctx.logger.warn(
          {
            guildId: ctx.guildId,
            userId: interaction.user.id,
            date,
            stage: 'status',
            failure: status.failure ?? null,
          },
          'Daily bonus status check unavailable',
        );
        await recordDailyClaim(ctx.prisma, ctx.guildId, interaction.user.id, date, 'unavailable');
      }
      await replyClaimFailure(ctx, interaction, status.status, date);
      return;
    }
    await recordDailyClaim(ctx.prisma, ctx.guildId, interaction.user.id, date, 'pending');
    if (
      generation !== (generations.get(ctx.guildId) ?? 0) ||
      process.env.DAILY_BONUS_ENABLED !== 'true' ||
      dailyBonusDate(new Date()) !== date
    ) {
      await interaction.editReply(
        '設定または日付が変更されました。当日の通知から再確認してください。',
      );
      return;
    }
    // Paired with Web #862: only a null/null claim skips the legacy quiz.
    // No daily question or fortune may be awarded by this button.
    const result = await claimDailyBonus(ctx.guildId, interaction.user.id, date, originalMessage);
    if (result.status !== 'confirmed') {
      if (result.status === 'unavailable') {
        ctx.logger.warn(
          {
            guildId: ctx.guildId,
            userId: interaction.user.id,
            date,
            stage: 'claim',
            failure: result.failure ?? null,
          },
          'Daily bonus claim unavailable',
        );
      }
      await recordDailyClaim(
        ctx.prisma,
        ctx.guildId,
        interaction.user.id,
        date,
        ['unlinked', 'profile_required', 'account_initialization_required'].includes(result.status)
          ? 'unlinked'
          : 'unavailable',
      );
      await replyClaimFailure(ctx, interaction, result.status, date);
      return;
    }
    await recordDailyClaim(
      ctx.prisma,
      ctx.guildId,
      interaction.user.id,
      date,
      'confirmed',
      result.receipt,
    );
    await replyDailyBonusResult(
      interaction,
      result,
      undefined,
      await loadDailyQuizStudioSettings(ctx.prisma, ctx.guildId),
      {
        // The Discord user id is the only member identity the wallet layer
        // knows: it is used solely as the bonus-card selection hash input
        // and as the signed service-call identity inside the provider. It
        // is never displayed, logged or put into an attachment name. The
        // provider performs no I/O until the reply path's env/Studio gates
        // are both on and it actually asks for the config.
        memberKey: interaction.user.id,
        // Shared provider: its config/media caches (60s TTL, knownRevision)
        // must survive across replies, so it is not recreated per call.
        configProvider: getHertaDailyBonusCardConfigProvider({
          guildId: ctx.guildId,
          userId: interaction.user.id,
        }),
      },
    );
  } catch {
    const content =
      '処理結果を確認できませんでした。同じボタンから再確認してください。重複付与はされません。';
    const failedDate = /(\d{4}-\d{2}-\d{2})/.exec(interaction.customId)?.[1];
    if (!failedDate) {
      await interaction.editReply(content);
      return;
    }
    await interaction.editReply({
      content,
      components: [
        dailySupportActionRow(
          { kind: 'claim', failureClass: 'unexpected', target: failedDate },
          ctx.config,
        ),
      ],
    });
  }
}

async function displayDailyFortune(ctx: Context, interaction: ButtonInteraction, date: string) {
  const source = await fetchIvrmFortuneProfile(ctx.guildId, interaction.user.id, date);
  const fortune = await savedDailyFortune(
    ctx.prisma,
    ctx.guildId,
    interaction.user.id,
    date,
    source.status === 'linked' ? source.profile : EMPTY_FORTUNE_PROFILE,
  );
  const card = await renderFortuneCard(fortune, interaction.user.displayName, null);
  const payload = {
    allowedMentions: { parse: [] as [] },
    files: [new AttachmentBuilder(card, { name: 'herta-fortune.png' })],
    embeds: [
      new EmbedBuilder()
        .setImage('attachment://herta-fortune.png')
        .setTitle(`🔮 ${fortune.title}`)
        .setColor(fortune.hex as `#${string}`)
        .setDescription(
          `${fortune.message}\n総合運 ${'★'.repeat(fortune.stars)}\n${fortune.action}`,
        )
        .addFields({ name: '今日のラッキー', value: `${fortune.color} / ${fortune.item}` })
        .setFooter({ text: fortune.disclaimer }),
    ],
  };
  await interaction.editReply(payload);
}
