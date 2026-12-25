import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AttachmentBuilder,
  EmbedBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type Client,
} from 'discord.js';
import { DailyServiceFailureError, dailyServiceFetch } from './daily-bonus-wallet.js';
import {
  createDailyQuizSession,
  getDailyQuizSession,
  getDailyAnnouncement,
  recordDailyClaim,
  type PrismaClient,
} from '@herta/db';
import { dailyBonusDate, rejectDailyBonus } from './daily-bonus-policy.js';
import { dailyBonusFailureMessage } from './daily-bonus-presentation.js';
import { replyDailyBonusResult } from './daily-bonus-reply.js';
import { getHertaDailyBonusCardConfigProvider } from './daily-bonus-card-config.js';
import {
  dailyQuizParticipationEnabled,
  loadDailyQuizStudioSettings,
  type DailyQuizStudioSettings,
} from './daily-quiz-settings.js';
import {
  participationStatus,
  participationClaim,
  participationAnswer,
  yesterdayReview,
  type ParticipationStatus,
  type ParticipationQuestion,
  type YesterdayReview,
} from './daily-participation-client.js';
import { renderDailyQuestionCard, type DailyQuestionCardResult } from './daily-question-card.js';
import {
  buildDailyQuestionPresentation,
  choiceButtonLabel,
  escapeDiscordText,
  questionHeaderLines,
  type PlainEmbed,
} from './daily-question-presentation.js';
import { replyDailyParticipationAnswer } from './daily-result-card-reply.js';
import { dailySupportActionRow, type DailySupportReference } from './daily-support.js';
import type { PluginRuntimeContext } from '@herta/plugin-sdk';

interface Context {
  guildId: string;
  prisma: PrismaClient;
  client: Client;
  // daily-bonus.ts から渡される PluginRuntimeContext と同じロガー。
  // ローカル Context には元々 logger が無く、#1066 初版はここで型落ちした。
  // PluginRuntimeContext は TConfig が必須のため unknown を明示する。
  logger: PluginRuntimeContext<unknown>['logger'];
  config: {
    enabled: boolean;
    notificationRoleId: string;
    fortuneEnabled?: boolean;
    supportMentionId?: string;
  };
}
type Interaction = ButtonInteraction | ModalSubmitInteraction;
const sessionPattern = /^daily-participation:(answer|text|submit):([0-9a-f-]{36})(?::([0-3]))?$/;

export function isParticipationInteraction(interaction: { customId: string }) {
  return (
    interaction.customId.startsWith('daily-participation:') ||
    /^daily-bonus:(?:questions:)?\d{4}-\d\d-\d\d$/.test(interaction.customId)
  );
}
async function admission(ctx: Context, interaction: Interaction) {
  const sessionMatch = sessionPattern.exec(interaction.customId);
  const session = sessionMatch
    ? await getDailyQuizSession(ctx.prisma, sessionMatch[2]!, ctx.guildId, interaction.user.id)
    : null;
  if (sessionMatch && !session) throw new Error('expired');
  const date = session?.target_date ?? interaction.customId.split(':').at(-1)!;
  const messageId =
    session?.announcement_message_id ?? (interaction.isButton() ? interaction.message.id : '');
  const announcement = await getDailyAnnouncement(ctx.prisma, ctx.guildId, date);
  const member =
    interaction.guildId === ctx.guildId
      ? await interaction.guild?.members.fetch({ user: interaction.user.id, force: true })
      : null;
  const rejected = rejectDailyBonus({
    enabled: ctx.config.enabled,
    configuredGuildId: ctx.guildId,
    interactionGuildId: interaction.guildId,
    configuredRoleId: ctx.config.notificationRoleId,
    memberRoleIds: member ? [...member.roles.cache.keys()] : [],
    announcementMessageId: announcement?.message_id ?? '',
    interactionMessageId: messageId,
    announcementDate: date,
    announcementStatus: announcement?.status === 'sent' ? 'sent' : 'disabled',
    now: new Date(),
  });
  if (
    rejected ||
    announcement?.channel_id !== interaction.channelId ||
    announcement?.role_id !== ctx.config.notificationRoleId
  )
    throw new Error('expired');
  const channel = await interaction.guild!.channels.fetch(announcement.channel_id);
  if (!channel?.isTextBased() || !('messages' in channel)) throw new Error('expired');
  const original = await channel.messages.fetch(messageId);
  if (original.author.id !== ctx.client.user?.id) throw new Error('expired');
  return { date, messageId, session, sessionMatch };
}

type QuestionMedia = ParticipationQuestion['media'][number];

/** Convert the shared presentation builder's plain embeds to discord.js builders. */
function embedsFrom(plain: PlainEmbed[]): EmbedBuilder[] {
  return plain.map((e) => {
    const b = new EmbedBuilder();
    if (e.color !== undefined) b.setColor(e.color);
    if (e.title) b.setTitle(e.title);
    if (e.description) b.setDescription(e.description);
    if (e.fields?.length) b.addFields(e.fields);
    if (e.image) b.setImage(e.image.url);
    return b;
  });
}

// Attachment file names follow the media's actual MIME type (#988 review):
// the media schema accepts six types, so the fetch guard and the file name
// must cover all of them instead of assuming webp/wav.
const mediaFileExtensions: Record<QuestionMedia['mimeType'], string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
};

function mediaFileName(media: QuestionMedia): string {
  return `${media.id}.${mediaFileExtensions[media.mimeType]}`;
}

async function fetchQuestionMedia(
  ctx: Context,
  userId: string,
  media: QuestionMedia,
): Promise<Buffer> {
  const response = await dailyServiceFetch(ctx.guildId, userId, '/v2/participation/herta/media', {
    mediaId: media.id,
  });
  if (
    !response?.ok ||
    response.headers.get('X-IVRM-Media-Id') !== media.id ||
    response.headers.get('Content-Type') !== media.mimeType ||
    !(media.mimeType in mediaFileExtensions) ||
    Number(response.headers.get('Content-Length')) !== media.byteSize ||
    !response.headers.get('Cache-Control')?.includes('private') ||
    !response.headers.get('Cache-Control')?.includes('no-store') ||
    !response.body
  )
    throw Error('Invalid media response');
  const reader = response.body.getReader(),
    chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.length;
    if (total > 10485760) {
      await reader.cancel();
      throw Error('Media too large');
    }
    chunks.push(part.value);
  }
  if (total !== media.byteSize) throw Error('Media size mismatch');
  return Buffer.concat(chunks);
}

/**
 * An image attached to the question itself (not to one of its options) is the
 * author-provided visual for the question and overrides the default card (#851).
 */
export function questionHeroImage(question: ParticipationQuestion): QuestionMedia | null {
  const referenced = new Set(
    question.options.map((o) => o.mediaId).filter((id): id is string => id !== null),
  );
  return question.media.find((m) => m.kind === 'image' && !referenced.has(m.id)) ?? null;
}

export async function showParticipationQuestions(
  ctx: Context,
  interaction: Interaction,
  state: ParticipationStatus,
  messageId: string,
) {
  const date = dailyBonusDate(new Date());
  let shown = false;
  let claimRequired = false;
  for (const question of state.questions) {
    if (question.dateJst !== date || Date.parse(question.closesAt) <= Date.now()) continue;
    const response = state.responses.find((r) => r.questionId === question.id);
    if (response) {
      shown = true;
      const statusLine =
        response.state === 'pending'
          ? '回答済みです。結果確定をお待ちください。'
          : `回答済み / 獲得 ${response.rewardPoints}pt`;
      const selectedIndex = question.options.findIndex((o) => o.id === response.optionId);
      // Full-text guarantee: the re-display carries the full prompt and all
      // option labels in its text, with or without the card image.
      const presentation = buildDailyQuestionPresentation({
        headerLines: [statusLine],
        prompt: question.prompt,
        options: question.options,
        format: question.format,
        maxTextLength: question.maxTextLength,
        optionSuffixes: question.options.map((_, i) =>
          i === selectedIndex ? '（あなたの回答）' : null,
        ),
      });
      if (process.env.DAILY_QUESTION_CARD_ENABLED === 'true') {
        try {
          const card = await renderDailyQuestionCard({
            slot: question.slot,
            prompt: question.prompt,
            options: question.options,
            format: question.format,
            maxTextLength: question.maxTextLength,
            result: {
              state: response.state,
              isCorrect: response.isCorrect,
              selectedOptionIndex: selectedIndex >= 0 ? selectedIndex : null,
              selectedText: response.text,
              rewardPoints: response.rewardPoints,
            },
          });
          await interaction.followUp({
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
            content: presentation.content,
            embeds: [
              ...embedsFrom(presentation.embeds),
              new EmbedBuilder()
                .setColor(0xb9a2ff)
                .setImage('attachment://daily-question-answered.png'),
            ],
            files: [new AttachmentBuilder(card, { name: 'daily-question-answered.png' })],
          });
          continue;
        } catch {
          // Card rendering is presentation only; fall back to the text presentation below.
        }
      }
      await interaction.followUp({
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
        content: presentation.content,
        embeds: embedsFrom(presentation.embeds),
      });
      continue;
    }
    if (question.requiresClaim && !state.bonusClaimed) {
      claimRequired = true;
      continue;
    }
    const session = await createDailyQuizSession(
      ctx.prisma,
      ctx.guildId,
      interaction.user.id,
      date,
      messageId,
      question.id,
    );
    const buttons =
      question.format === 'free_text'
        ? [
            new ButtonBuilder()
              .setCustomId(`daily-participation:text:${session}`)
              .setLabel('回答を投稿する')
              .setStyle(ButtonStyle.Primary),
          ]
        : question.options.map((_option, index) =>
            new ButtonBuilder()
              .setCustomId(`daily-participation:answer:${session}:${index}`)
              .setLabel(choiceButtonLabel(index))
              .setStyle(ButtonStyle.Primary),
          );
    if (!buttons.length) continue;
    shown = true;
    const headerLines = questionHeaderLines(question);
    const presentation = buildDailyQuestionPresentation({
      headerLines,
      prompt: question.prompt,
      options: question.options,
      format: question.format,
      maxTextLength: question.maxTextLength,
    });
    const components = [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)];
    const hero = questionHeroImage(question);
    // Option media (image_choice artwork, audio) stays attached to its option.
    // A fetch failure must no longer hide the whole question (#851).
    for (const media of question.media.filter((m) => m !== hero)) {
      try {
        const buffer = await fetchQuestionMedia(ctx, interaction.user.id, media);
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content:
            escapeDiscordText(
              question.options
                .filter((o) => o.mediaId === media.id)
                .map((o) => o.label)
                .join(' / '),
            ) || '問題の素材',
          files: [
            new AttachmentBuilder(buffer, {
              name: mediaFileName(media),
            }),
          ],
        });
      } catch {
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          content:
            '問題の素材を取得できませんでした。Memberページで確認するか、時間をおいて再試行してください。\nhttps://member.ivrm.jp/participation',
        });
      }
    }
    // An author-provided question image replaces the default card image (#851).
    if (hero) {
      try {
        const buffer = await fetchQuestionMedia(ctx, interaction.user.id, hero);
        const name = mediaFileName(hero);
        const heroPresentation = buildDailyQuestionPresentation({
          headerLines,
          prompt: question.prompt,
          options: question.options,
          format: question.format,
          maxTextLength: question.maxTextLength,
          imageAttachmentName: name,
        });
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content: heroPresentation.content,
          embeds: embedsFrom(heroPresentation.embeds),
          files: [new AttachmentBuilder(buffer, { name })],
          components,
        });
        continue;
      } catch {
        // Fall through to the default presentation; never block answering on media.
      }
    }
    if (process.env.DAILY_QUESTION_CARD_ENABLED === 'true') {
      try {
        const card = await renderDailyQuestionCard({
          slot: question.slot,
          prompt: question.prompt,
          options: question.options,
          format: question.format,
          maxTextLength: question.maxTextLength,
        });
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content: presentation.content,
          embeds: embedsFrom(presentation.embeds),
          files: [new AttachmentBuilder(card, { name: 'herta-daily-question.png' })],
          components,
        });
        continue;
      } catch {
        // Card rendering is presentation only; fall back to the Embed below.
      }
    }
    await interaction.followUp({
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
      content: presentation.content,
      embeds: embedsFrom(presentation.embeds),
      components,
    });
  }
  if (!shown && (claimRequired || !state.questions.length)) {
    await interaction.followUp({
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
      content: claimRequired
        ? 'この問題への回答にはログインボーナスの受取が必要です。🎁 ボーナスを受け取るボタンで受取後、もう一度「今日の問題に挑戦」を押してください。'
        : '本日の問題は準備中です。ボーナスはそのまま受け取れます。',
    });
  }
}

/**
 * Yesterday review (#820): a read-only look back at the previous day's
 * questions with the member's own answer, the correct answer and the
 * explanation. It never claims, answers or opens a session, and answers
 * stay hidden until the API reports them revealed (09:00 JST).
 */
export async function showYesterdayReview(ctx: Context, interaction: Interaction) {
  let review: YesterdayReview;
  try {
    review = await yesterdayReview(ctx.guildId, interaction.user.id);
  } catch (error) {
    // Keep why the review call failed (#1065): the retry reply alone
    // leaves no trace, same as the claim/answer flow did before.
    // Expected rejections stay unlogged, matching the main handler:
    // setup states arrive as a plain Error carrying the setup value,
    // and a review for a day other than yesterday is 'expired'.
    const expected =
      error instanceof Error &&
      !(error instanceof DailyServiceFailureError) &&
      ['profile_required', 'account_initialization_required', 'expired'].includes(error.message);
    if (!expected)
      ctx.logger.warn(
        {
          guildId: ctx.guildId,
          userId: interaction.user.id,
          failure: error instanceof DailyServiceFailureError ? error.failure : null,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Daily participation yesterday review unavailable',
      );
    await interaction.editReply({
      content: '昨日の問題を取得できませんでした。時間をおいて再試行してください。',
      allowedMentions: { parse: [] },
      components: [],
    });
    return;
  }
  if (!review.entries.length) {
    await interaction.editReply({
      content: '昨日の問題はありませんでした。',
      allowedMentions: { parse: [] },
      components: [],
    });
    return;
  }
  if (!review.revealed) {
    await interaction.editReply({
      content: '答え合わせは 9:00 以降に確認できます。',
      allowedMentions: { parse: [] },
      components: [],
    });
    return;
  }
  await interaction.editReply({
    content: '昨日の答え合わせです。',
    allowedMentions: { parse: [] },
  });
  for (const entry of review.entries) {
    const { question, userResponse } = entry;
    const heading =
      question.slot === 'bonus'
        ? '昨日のボーナス問題'
        : question.slot === 'rescue'
          ? '昨日の追加問題'
          : '昨日の問題';
    // Question media rides along in the review payload, and the media route
    // is keyed by media ID alone (contract mediaRequest carries no date or
    // question ID), so the same authenticated fetch as today's flow serves
    // yesterday's questions. Any media failure degrades to the no-media
    // review below; it must never hide the answer check itself.
    const hero = questionHeroImage(question);
    let heroFile: AttachmentBuilder | null = null;
    let heroName: string | null = null;
    if (hero) {
      try {
        const buffer = await fetchQuestionMedia(ctx, interaction.user.id, hero);
        heroName = mediaFileName(hero);
        heroFile = new AttachmentBuilder(buffer, { name: heroName });
      } catch {
        // Degrade to the no-media review.
      }
    }
    for (const media of question.media.filter((m) => m !== hero)) {
      try {
        const buffer = await fetchQuestionMedia(ctx, interaction.user.id, media);
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content:
            escapeDiscordText(
              question.options
                .filter((o) => o.mediaId === media.id)
                .map((o) => o.label)
                .join(' / '),
            ) || '問題の素材',
          files: [
            new AttachmentBuilder(buffer, {
              name: mediaFileName(media),
            }),
          ],
        });
      } catch {
        // Skip this attachment; the review itself still follows.
      }
    }
    const selectedIndex = userResponse
      ? question.options.findIndex((o) => o.id === userResponse.optionId)
      : -1;
    const correctIndex = question.options.findIndex((o) => o.id === entry.correctOptionId);
    const result: DailyQuestionCardResult = userResponse
      ? {
          state: userResponse.state,
          isCorrect: userResponse.isCorrect,
          selectedOptionIndex: selectedIndex >= 0 ? selectedIndex : null,
          selectedText: userResponse.text,
          rewardPoints: userResponse.rewardPoints,
          correctOptionIndex: correctIndex >= 0 ? correctIndex : null,
        }
      : {
          state: 'graded',
          isCorrect: null,
          selectedOptionIndex: null,
          selectedText: null,
          rewardPoints: 0,
          correctOptionIndex: correctIndex >= 0 ? correctIndex : null,
          unanswered: true,
        };
    // A void response was invalidated: the card renders its own 無効化 pill
    // and no points chip, so the text must agree — no verdict, and the raw
    // rewardPoints must not be presented as earned.
    const verdict = !userResponse
      ? '昨日は未回答でした。'
      : userResponse.state === 'void'
        ? 'この回答は無効化されました。'
        : userResponse.state === 'pending'
          ? '昨日の問題は結果確定待ちです。'
          : userResponse.isCorrect === true
            ? `正解でした！ / 獲得 ${userResponse.rewardPoints}pt`
            : userResponse.isCorrect === false
              ? `不正解でした。 / 獲得 ${userResponse.rewardPoints}pt`
              : `回答済み / 獲得 ${userResponse.rewardPoints}pt`;
    // Community stats (#903) ride in the text next to the verdict: the
    // card image uses the shared fixed-layout renderer, and the review's
    // aggregate counts do not belong in that shared component.
    const stats = entry.stats
      ? `\n📊 回答 ${entry.stats.totalResponses}人${
          entry.stats.correctRate !== null ? ` ・ 正答率 ${entry.stats.correctRate}%` : ''
        }`
      : '';
    const explanation = entry.explanation
      ? `\n💡 解説：${escapeDiscordText(Array.from(entry.explanation).slice(0, 500).join(''))}`
      : '';
    const content = verdict + stats + explanation;
    // Full-text guarantee for the review: full prompt + all options (with
    // your-answer / correct markers) in the message text, card or not.
    const reviewPresentation = (heroName: string | null) =>
      buildDailyQuestionPresentation({
        headerLines: [heading, content],
        prompt: question.prompt,
        options: question.options,
        format: question.format,
        maxTextLength: question.maxTextLength,
        optionSuffixes: question.options.map(
          (_, i) =>
            [
              result.selectedOptionIndex === i ? '（あなたの回答）' : '',
              result.correctOptionIndex === i ? '（正解）' : '',
            ]
              .join('')
              .trim() || null,
        ),
        extraUnits:
          question.format === 'free_text' || !question.options.length
            ? [{ heading: 'あなたの回答', text: userResponse?.text ?? '（未回答）' }]
            : [],
        imageAttachmentName: heroName,
      });
    let reviewSent = false;
    if (process.env.DAILY_QUESTION_CARD_ENABLED === 'true') {
      try {
        const card = await renderDailyQuestionCard({
          slot: question.slot,
          heading,
          prompt: question.prompt,
          options: question.options,
          format: question.format,
          maxTextLength: question.maxTextLength,
          result,
        });
        const pres = reviewPresentation(heroName);
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content: pres.content,
          embeds: [
            new EmbedBuilder()
              .setColor(0xb9a2ff)
              .setImage('attachment://daily-question-yesterday.png'),
            ...embedsFrom(pres.embeds),
          ],
          files: [
            new AttachmentBuilder(card, { name: 'daily-question-yesterday.png' }),
            ...(heroFile ? [heroFile] : []),
          ],
        });
        reviewSent = true;
      } catch {
        // Card rendering is presentation only; fall back to the Embed below.
      }
    }
    if (!reviewSent) {
      const pres = reviewPresentation(heroName);
      await interaction.followUp({
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
        content: pres.content,
        ...(heroFile ? { files: [heroFile] } : {}),
        embeds: embedsFrom(pres.embeds),
      });
    }
    // Explanation attachments (#988) follow the review message, fetched the
    // same way as the question media above. A failed fetch drops only that
    // attachment; the answer check itself is already shown.
    for (const media of entry.explanationMedia ?? []) {
      try {
        const buffer = await fetchQuestionMedia(ctx, interaction.user.id, media);
        await interaction.followUp({
          flags: MessageFlags.Ephemeral,
          allowedMentions: { parse: [] },
          content: '解説の素材',
          files: [
            new AttachmentBuilder(buffer, {
              name: mediaFileName(media),
            }),
          ],
        });
      } catch {
        // Skip this attachment; the review itself still stands.
      }
    }
  }
}

export async function handleDailyParticipation(
  ctx: Context,
  interaction: Interaction,
  isCurrent: () => boolean = () => true,
) {
  // Studio の daily-quiz 設定はハンドラ入口で1回だけ解決する (#887)。
  // env の kill switch は各判定時点で従来どおり読み直す。
  const studioSettings: DailyQuizStudioSettings = await loadDailyQuizStudioSettings(
    ctx.prisma,
    ctx.guildId,
  );
  const ensureCurrent = () => {
    if (
      !isCurrent() ||
      !dailyQuizParticipationEnabled(studioSettings) ||
      process.env.DAILY_BONUS_ENABLED !== 'true' ||
      !ctx.config.enabled
    )
      throw new Error('disabled');
  };
  // Opening a Modal must be the initial interaction response. All authorization/scoring is rechecked at submission.
  const opening = /^daily-participation:text:([0-9a-f-]{36})$/.exec(interaction.customId);
  if (opening && interaction.isButton()) {
    if (
      !dailyQuizParticipationEnabled(studioSettings) ||
      process.env.DAILY_BONUS_ENABLED !== 'true' ||
      !ctx.config.enabled
    ) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        content: '日次参加機能は現在準備中です。',
      });
      return;
    }
    const session = await getDailyQuizSession(
      ctx.prisma,
      opening[1]!,
      ctx.guildId,
      interaction.user.id,
    );
    if (!session || session.target_date !== dailyBonusDate(new Date())) {
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        content: '回答ボタンの期限が切れています。当日の通知から再確認してください。',
      });
      return;
    }
    await interaction.showModal(
      new ModalBuilder()
        .setCustomId(`daily-participation:submit:${session.id}`)
        .setTitle('今日のボーナス問題に回答')
        .addComponents(
          new ActionRowBuilder<TextInputBuilder>().addComponents(
            new TextInputBuilder()
              .setCustomId('answer')
              .setLabel('回答（問題の文字数制限内で入力）')
              .setStyle(TextInputStyle.Paragraph)
              .setMaxLength(1000)
              .setRequired(true),
          ),
        ),
    );
    return;
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  // The operation a failure reply should escalate (#896). Updated as the
  // flow identifies what the member was doing; empty target = no context
  // yet, and the catch block then keeps the plain reply.
  let supportRef: DailySupportReference = {
    kind: 'answer',
    failureClass: 'service_unavailable',
    target: '',
  };
  try {
    if (
      !dailyQuizParticipationEnabled(studioSettings) ||
      process.env.DAILY_BONUS_ENABLED !== 'true'
    )
      throw new Error('disabled');
    const { date, messageId, session, sessionMatch } = await admission(ctx, interaction);
    supportRef = { kind: 'answer', failureClass: 'service_unavailable', target: date };
    if (session) {
      supportRef = {
        kind: 'answer',
        failureClass: 'service_unavailable',
        target: session.quiz_id,
      };
      const state = await participationStatus(ctx.guildId, interaction.user.id);
      ensureCurrent();
      const question = state.questions.find((q) => q.id === session.quiz_id && q.dateJst === date);
      if (
        !question ||
        Date.parse(question.closesAt) <= Date.now() ||
        (question.requiresClaim && !state.bonusClaimed)
      )
        throw new Error('expired');
      const modal = interaction.isModalSubmit();
      if (modal !== (question.format === 'free_text') || (modal && sessionMatch?.[1] !== 'submit'))
        throw new Error('expired');
      const option = modal ? null : question.options[Number(sessionMatch?.[3])];
      const text = modal ? interaction.fields.getTextInputValue('answer').trim() : null;
      if (
        (!modal && !option) ||
        (modal && (!text || Array.from(text!).length > (question.maxTextLength ?? 1000)))
      )
        throw new Error('invalid_answer');
      const answer = await participationAnswer(
        ctx.guildId,
        interaction.user.id,
        question.id,
        option?.id ?? null,
        text,
      );
      await replyDailyParticipationAnswer(interaction, {
        guildId: ctx.guildId,
        userId: interaction.user.id,
        content: `${answer.mode === 'already_answered' ? 'この問題は回答済みです。' : answer.response.state === 'pending' ? '回答を受け付けました。結果の確定をお待ちください。' : answer.response.isCorrect === true ? '正解です！' : answer.response.isCorrect === false ? '今回は不正解です。' : '回答を受け付けました。'}\n獲得：${answer.response.rewardPoints}pt / 保有：${answer.balance}pt\nhttps://member.ivrm.jp/login-bonus`,
        // The result card is presentation over the committed answer (#803).
        // Only a graded outcome is carded; the selector seed is derived from
        // server-finalized answer values so re-displays stay stable.
        result:
          answer.response.state === 'graded' && answer.response.isCorrect !== null
            ? answer.response.isCorrect
              ? 'correct'
              : 'incorrect'
            : null,
        rewardPoints: answer.response.rewardPoints,
        balance: answer.balance,
        finalizedReceiptId: `daily-participation-answer:${interaction.user.id}:${answer.response.questionId}:${answer.response.submittedAt}`,
      });
      return;
    }
    // Yesterday review is a standalone read-only action (#820). It must not
    // fall through to today's status/questions or trigger a claim.
    if (interaction.customId.startsWith('daily-participation:yesterday:')) {
      ensureCurrent();
      await showYesterdayReview(ctx, interaction);
      return;
    }

    // Claim is a standalone action. Neither question retrieval nor Fortune
    // rendering is an implicit side effect of accepting a login bonus.
    const wantsClaim = /^daily-bonus:\d{4}-\d\d-\d\d$/.test(interaction.customId);
    if (wantsClaim) {
      supportRef = { kind: 'claim', failureClass: 'service_unavailable', target: date };
      ensureCurrent();
      const claimed = await participationClaim(ctx.guildId, interaction.user.id, date, messageId);
      if (claimed.receipt.claimDateJst !== date) throw new Error('expired');
      const receipt = claimed.receipt;
      await recordDailyClaim(
        ctx.prisma,
        ctx.guildId,
        interaction.user.id,
        date,
        'confirmed',
        receipt,
      );
      await replyDailyBonusResult(
        interaction,
        {
          status: 'confirmed',
          alreadyClaimed: claimed.mode === 'already_claimed',
          receipt: { ...receipt, streakReward: receipt.streakReward ?? undefined },
          balance: claimed.balance,
          message: `${claimed.mode === 'already_claimed' ? '本日は受取済みです。' : 'ボーナスを受け取りました！'}\n獲得：${receipt.rewardPoints + (receipt.streakReward?.points ?? 0) + (receipt.firstClaimReward?.points ?? 0)}pt / 保有：${claimed.balance}pt / 連続：${receipt.streakDay}日`,
        },
        undefined,
        studioSettings,
        {
          // Same themed-card wiring as the legacy claim path in
          // daily-bonus.ts: the Discord user id is used solely as the
          // selection hash input and the signed service-call identity, and
          // the shared provider performs no I/O unless the reply path's
          // env/Studio gates are open. The claim above is already committed
          // and is not repeated for presentation.
          memberKey: interaction.user.id,
          configProvider: getHertaDailyBonusCardConfigProvider({
            guildId: ctx.guildId,
            userId: interaction.user.id,
          }),
        },
      );
      return;
    }

    // Independent question button: a publication may explicitly require
    // claiming, but an ordinary standalone question must not trigger it.
    const state: ParticipationStatus = await participationStatus(ctx.guildId, interaction.user.id);
    ensureCurrent();
    await interaction.editReply({
      content: '今日の問題を確認します。',
      allowedMentions: { parse: [] },
    });
    await showParticipationQuestions(ctx, interaction, state, messageId);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    // Keep why a service call failed (#1065): without this log the
    // generic member reply is the only trace of the failure. Known
    // rejections (expired, invalid input, disabled, setup states) are
    // normal flow and stay unlogged.
    // An answer setup outcome reaches this catch as the response
    // schema's ZodError over the { setupRequired } marker; that is an
    // expected rejection too, not a malformed response.
    const isSetupParse =
      error instanceof Error &&
      error.name === 'ZodError' &&
      error.message.includes('setupRequired');
    if (error instanceof DailyServiceFailureError)
      ctx.logger.warn(
        {
          guildId: ctx.guildId,
          userId: interaction.user.id,
          action: supportRef.kind,
          failure: error.failure,
        },
        'Daily participation service request failed',
      );
    else if (
      !isSetupParse &&
      ![
        'expired',
        'invalid_answer',
        'disabled',
        'profile_required',
        'account_initialization_required',
      ].includes(code)
    )
      ctx.logger.warn(
        {
          guildId: ctx.guildId,
          userId: interaction.user.id,
          action: supportRef.kind,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'Daily participation request failed unexpectedly',
      );
    const content =
      code === 'expired'
        ? '対象ロール・当日の通知・回答期限を確認してください。'
        : code === 'invalid_answer'
          ? '回答の文字数や選択肢を確認してください。'
          : dailyBonusFailureMessage(
              code === 'profile_required'
                ? 'profile_required'
                : code === 'account_initialization_required'
                  ? 'account_initialization_required'
                  : 'unavailable',
            );
    // Only service-side failures (the unavailable fallback above) gain
    // the support escalation row (#896). Normal rejections, input issues
    // and setup states keep the plain reply.
    const escalates =
      supportRef.target !== '' &&
      ![
        'expired',
        'invalid_answer',
        'disabled',
        'profile_required',
        'account_initialization_required',
      ].includes(code);
    await interaction.editReply({
      content,
      allowedMentions: { parse: [] },
      components: escalates ? [dailySupportActionRow(supportRef, ctx.config)] : [],
    });
  }
}
