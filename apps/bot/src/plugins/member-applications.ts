import { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import type { PrismaClient } from '@herta/db';
import { memberApplicationsManifest } from '@herta/plugin-catalog';
import {
  definePlugin,
  type CommandHandler,
  type PluginEventHandler,
  type PluginRuntimeContext,
} from '@herta/plugin-sdk';
import {
  buildDailyQuizSubmissionFields,
  buildMemberApplicationsPanelEmbed,
  buildProfileSubmissionFields,
  callMemberApplicationsApi,
  callMemberApplicationsSubmitApi,
  formatMemberApplicationApiError,
  formatMemberApplicationSubmitApiError,
  formatProfileApiError,
  formatTodayHistoryApiError,
  isMemberApplicationKind,
  isTodayHistoryDuplicateResult,
  isUserNotRegisteredResult,
  isValidMinecraftUsername,
  memberApplicationKindLabel,
  memberApplicationSubmissionKey,
  normalizeMemberApplicationsConfig,
  parseSubmitBotDailyQuizEnabled,
  parseSubmitBotProfileEnabled,
  parseTodayHistoryDateInput,
  resolveMemberApplicationsApiConfig,
  resolveMemberApplicationsSubmitApiConfig,
  MemberApplicationSubmissionGuard,
  DAILY_QUIZ_NOT_ENABLED_MESSAGE,
  DAILY_QUIZ_SUCCESS_MESSAGE,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  MEMBER_APPLICATIONS_PORTAL_URL,
  MEMBER_APPLICATIONS_SUBMIT_UNAVAILABLE_MESSAGE,
  MEMBER_APPLICATIONS_UNAVAILABLE_MESSAGE,
  MINECRAFT_LINK_SUCCESS_MESSAGE,
  PROFILE_NOT_ENABLED_MESSAGE,
  PROFILE_SUBMIT_PATH,
  PROFILE_SUCCESS_MESSAGE,
  PROFILE_UNAVAILABLE_MESSAGE,
  TODAY_HISTORY_DATE_FORMAT_MESSAGE,
  TODAY_HISTORY_DUPLICATE_MESSAGE,
  TODAY_HISTORY_SUBMIT_PATH,
  TODAY_HISTORY_SUCCESS_MESSAGE,
  TODAY_HISTORY_UNAVAILABLE_MESSAGE,
  type MemberApplicationEmbed,
  type MemberApplicationKind,
  type MemberApplicationsConfig,
} from './member-applications-core.js';

const EPHEMERAL_FLAG = 64;
const CUSTOM_ID_PREFIX = 'herta:member-applications:v1:';
/** WL 申請の提出先 (既存の Minecraft Bot API。新規 Submit Bot API には依存しない) */
const MINECRAFT_LINK_REQUEST_PATH = '/minecraft/bot/link/request';
/** Submit Bot API (デイリー問題などの提出系。アカウント照会と提出) */
const SUBMIT_BOT_ACCOUNT_PATH = '/submit/bot/account';
const SUBMIT_BOT_DAILY_QUIZ_PATH = '/submit/bot/daily-quiz';

const submissionGuard = new MemberApplicationSubmissionGuard();

interface MemberApplicationMessageOptions {
  content?: string;
  embeds?: MemberApplicationEmbed[];
  components?: Array<Record<string, unknown>>;
  allowedMentions: { parse: []; roles?: string[]; users?: string[] };
}

interface MemberApplicationChannel {
  id: string;
  guildId: string | null;
  isTextBased(): boolean;
  send(options: MemberApplicationMessageOptions): Promise<{ id: string }>;
}

interface MemberApplicationsClient {
  channels: { fetch(id: string): Promise<MemberApplicationChannel | null> };
}

interface CommandInteraction {
  guildId: string | null;
  channelId: string | null;
  user: { id: string; username: string; displayName?: string };
  memberPermissions?: { has(permission: string): boolean } | null;
  member?: { roles?: { cache?: { has(id: string): boolean } } } | null;
  options: {
    getSubcommand(): string;
  };
  reply(options: MemberApplicationMessageOptions & { flags?: number }): Promise<unknown>;
  deferReply(options: { flags?: number }): Promise<unknown>;
  editReply(options: {
    content?: string;
    embeds?: MemberApplicationEmbed[];
    components?: Array<Record<string, unknown>>;
    allowedMentions?: MemberApplicationMessageOptions['allowedMentions'];
  }): Promise<unknown>;
  showModal(modal: ModalBuilder): Promise<unknown>;
}

interface ComponentInteraction {
  id: string;
  guildId: string | null;
  channelId: string | null;
  customId?: string;
  user: { id: string; username: string; displayName?: string };
  memberPermissions?: { has(permission: string): boolean } | null;
  member?: { roles?: { cache?: { has(id: string): boolean } } } | null;
  isButton?(): boolean;
  isModalSubmit?(): boolean;
  fields?: { getTextInputValue(id: string): string };
  reply(options: MemberApplicationMessageOptions & { flags?: number }): Promise<unknown>;
  deferReply(options: { flags?: number }): Promise<unknown>;
  editReply(options: {
    content?: string;
    embeds?: MemberApplicationEmbed[];
    components?: Array<Record<string, unknown>>;
    allowedMentions?: MemberApplicationMessageOptions['allowedMentions'];
  }): Promise<unknown>;
  showModal(modal: ModalBuilder): Promise<unknown>;
}

type MemberApplicationsContext = PluginRuntimeContext<
  MemberApplicationsConfig,
  MemberApplicationsClient,
  PrismaClient
>;

export const memberApplicationsPlugin = definePlugin<
  MemberApplicationsConfig,
  MemberApplicationsClient,
  PrismaClient
>({
  manifest: memberApplicationsManifest,
  provideCommands(context) {
    const command: CommandHandler<CommandInteraction> = {
      definition: memberApplicationsManifest.commands[0]!,
      async execute(interaction) {
        await executeApplicationCommand(context as MemberApplicationsContext, interaction);
      },
    };
    return [command];
  },
  provideEvents() {
    return [
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          await handleApplicationComponent(
            context as MemberApplicationsContext,
            args[0] as ComponentInteraction | undefined,
          );
        },
      },
    ] as PluginEventHandler<MemberApplicationsConfig, MemberApplicationsClient, PrismaClient>[];
  },
});

/** ポータル登録ページへのリンクボタン (K3 の誘導用。パネル常設分と共用) */
function portalLinkButton(label: string): Record<string, unknown> {
  return {
    type: 2,
    style: 5,
    label,
    url: MEMBER_APPLICATIONS_PORTAL_URL,
  };
}

export function buildMemberApplicationsPanelMessage(
  config: MemberApplicationsConfig,
): MemberApplicationMessageOptions {
  const kindButtons = config.enabledKinds.map((kind) => ({
    type: 2,
    style: 1,
    custom_id: `${CUSTOM_ID_PREFIX}apply:${kind}`,
    label: memberApplicationKindLabel(kind),
  }));
  const components: Array<Record<string, unknown>> = [];
  if (kindButtons.length > 0) components.push({ type: 1, components: kindButtons });
  components.push({ type: 1, components: [portalLinkButton('ポータル未登録の方はこちら')] });
  return {
    embeds: [buildMemberApplicationsPanelEmbed(config)],
    components,
    allowedMentions: { parse: [] },
  };
}

export function buildMinecraftLinkModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${CUSTOM_ID_PREFIX}modal:minecraft-link`)
    .setTitle('Minecraft連携申請')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('minecraftUsername')
          .setLabel('Minecraftユーザー名')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(3)
          .setMaxLength(16)
          .setPlaceholder('例: Steve'),
      ),
    );
}

/**
 * デイリー問題モーダル (K6 案A: 1モーダル5欄で完結)。
 * 上限は API 側の共有検証 (問題文300字/選択肢各80字/解説300字) に合わせる。
 * 添付メディアは Discord から付けられないため、画像が必要な問題は
 * パネル説明と送信後の応答で Web へ誘導する。
 */
export function buildDailyQuizModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${CUSTOM_ID_PREFIX}modal:daily-quiz`)
    .setTitle('デイリー問題を投稿')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('question')
          .setLabel('問題文')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(300)
          .setPlaceholder('例: 日本の首都はどこでしょう？'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('choices')
          .setLabel('選択肢（4つを改行で区切って入力）')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(400)
          .setPlaceholder('東京\n大阪\n京都\n札幌'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('correctAnswer')
          .setLabel('正解番号（1〜4）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(2)
          .setPlaceholder('例: 1'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('explanation')
          .setLabel('解説（任意）')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(300),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('category')
          .setLabel('カテゴリ（quiz=クイズ / riddle=なぞなぞ）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(10)
          .setPlaceholder('quiz'),
      ),
    );
}

export function buildTodayHistoryModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${CUSTOM_ID_PREFIX}modal:today-history`)
    .setTitle('今日は何の日を投稿')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('date')
          .setLabel('日付（MM-DD は毎年 / YYYY-MM-DD は単発）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(5)
          .setMaxLength(10)
          .setPlaceholder('例: 12-25 または 2026-12-25'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('title')
          .setLabel('タイトル')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(200)
          .setPlaceholder('例: ○○が発売された日'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('summary')
          .setLabel('概要')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(2000),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('category')
          .setLabel('カテゴリ')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(64)
          .setPlaceholder('例: ゲーム'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('sourceUrl')
          .setLabel('出典URL（https://…）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(500)
          .setPlaceholder('https://'),
      ),
    );
}

/**
 * プロフィール申請モーダル (K2: 必須5欄のみ)。上限は API 側の共有検証
 * (validateMemberProfileDraft: 表示名80字/slug40字/好きなゲーム100字/
 * 自己紹介500字) に合わせる。任意7群はモーダルで表現困難なため受けず、
 * 提出完了時に Web 追記を案内する。
 */
export function buildProfileModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${CUSTOM_ID_PREFIX}modal:profile`)
    .setTitle('プロフィール申請')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('displayName')
          .setLabel('表示名')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(80),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('slug')
          .setLabel('slug（プロフィールURLの末尾）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(3)
          .setMaxLength(40)
          .setPlaceholder('例: your-name（小文字英数字とハイフン）'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('birthday')
          .setLabel('誕生日（YYYY-MM-DD）')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(10)
          .setMaxLength(10)
          .setPlaceholder('例: 2000-01-01'),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('favoriteGame')
          .setLabel('好きなゲーム')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(100),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('shortBio')
          .setLabel('自己紹介')
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(500),
      ),
    );
}

async function executeApplicationCommand(
  context: MemberApplicationsContext,
  interaction: CommandInteraction,
): Promise<void> {
  if (!interaction.guildId) {
    await replyEphemeral(interaction, 'このコマンドはDiscordサーバー内でのみ利用できます。');
    return;
  }
  const config = normalizeMemberApplicationsConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'Member Applications Pluginは現在無効です。');
    return;
  }
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'panel') {
    if (!canManageApplications(interaction, config)) {
      await replyEphemeral(
        interaction,
        'パネルの設置にはManage Server権限または設定済みStaff Roleが必要です。',
      );
      return;
    }
    // チャンネル取得と送信で初回応答の期限 (約3秒) を切らないよう、認可後に先に defer する
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const channelId = config.panelChannelId ?? interaction.channelId;
    const channel = channelId
      ? await context.client.channels.fetch(channelId).catch(() => null)
      : null;
    if (!channel?.isTextBased()) {
      await editEphemeral(
        interaction,
        'パネル設置先チャンネルを利用できません。Studio設定とBot権限を確認してください。',
      );
      return;
    }
    // Studio設定で他サーバーのチャンネルが指定されても投稿しないよう、ギルド一致を必須にする
    if (channel.guildId !== interaction.guildId) {
      await editEphemeral(
        interaction,
        'パネル設置先チャンネルがこのサーバーのチャンネルではありません。Studio設定を確認してください。',
      );
      return;
    }
    await channel.send(buildMemberApplicationsPanelMessage(config));
    await editEphemeral(interaction, '申請パネルを設置しました。');
    return;
  }
  await replyEphemeral(interaction, '不明な申請操作です。');
}

async function handleApplicationComponent(
  context: MemberApplicationsContext,
  interaction: ComponentInteraction | undefined,
): Promise<void> {
  if (!interaction?.customId?.startsWith(CUSTOM_ID_PREFIX) || !interaction.guildId) return;
  const config = normalizeMemberApplicationsConfig(context.config);
  if (!config.enabled) return;
  const rest = interaction.customId.slice(CUSTOM_ID_PREFIX.length);

  if (interaction.isModalSubmit?.() && rest.startsWith('modal:')) {
    const kind = rest.slice('modal:'.length);
    if (isMemberApplicationKind(kind)) {
      await handleApplicationModalSubmit(context, config, interaction, kind);
    }
    return;
  }
  if (!interaction.isButton?.()) return;
  if (rest.startsWith('apply:')) {
    const kind = rest.slice('apply:'.length);
    if (!isMemberApplicationKind(kind) || !config.enabledKinds.includes(kind)) {
      await replyEphemeral(interaction, 'その申請は現在受け付けていません。');
      return;
    }
    if (kind === 'minecraft-link') {
      await interaction.showModal(buildMinecraftLinkModal());
      return;
    }
    if (kind === 'daily-quiz') {
      await handleDailyQuizButton(context, interaction);
      return;
    }
    if (kind === 'today-history') {
      await interaction.showModal(buildTodayHistoryModal());
      return;
    }
    if (kind === 'profile') {
      await handleProfileButton(context, interaction);
    }
  }
}

/**
 * プロフィール申請ボタン: デイリー問題と同じく、まず Submit Bot API で
 * アカウント照会をし、登録が無ければ誘導、種別が無効ならその旨を
 * 返し、問題なければモーダルを開く (Issue #2604 のフロー)。
 */
async function handleProfileButton(
  context: MemberApplicationsContext,
  interaction: ComponentInteraction,
): Promise<void> {
  const api = resolveMemberApplicationsSubmitApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, PROFILE_UNAVAILABLE_MESSAGE);
    return;
  }
  const result = await callMemberApplicationsApi(api, SUBMIT_BOT_ACCOUNT_PATH, {
    discordUserId: interaction.user.id,
    guildId: interaction.guildId,
  });
  if (isUserNotRegisteredResult(result)) {
    await replyNotRegistered(interaction);
    return;
  }
  if (!result.ok) {
    context.logger.warn(
      { status: result.status, kind: 'profile' },
      'プロフィール申請のアカウント照会が失敗しました',
    );
    await replyEphemeral(interaction, formatProfileApiError(result));
    return;
  }
  const profileEnabled = parseSubmitBotProfileEnabled(result.data);
  if (profileEnabled === null) {
    await replyEphemeral(interaction, PROFILE_UNAVAILABLE_MESSAGE);
    return;
  }
  if (!profileEnabled) {
    await replyEphemeral(interaction, PROFILE_NOT_ENABLED_MESSAGE);
    return;
  }
  await interaction.showModal(buildProfileModal());
}

/**
 * デイリー問題ボタン: まず Submit Bot API でアカウント照会をし、
 * 登録が無ければ誘導、種別が無効ならその旨を返し、問題なければ
 * モーダルを開く (Issue #2602 のフロー)。
 */
async function handleDailyQuizButton(
  context: MemberApplicationsContext,
  interaction: ComponentInteraction,
): Promise<void> {
  const api = resolveMemberApplicationsSubmitApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, MEMBER_APPLICATIONS_SUBMIT_UNAVAILABLE_MESSAGE);
    return;
  }
  const result = await callMemberApplicationsApi(api, SUBMIT_BOT_ACCOUNT_PATH, {
    discordUserId: interaction.user.id,
    guildId: interaction.guildId,
  });
  if (isUserNotRegisteredResult(result)) {
    await replyNotRegistered(interaction);
    return;
  }
  if (!result.ok) {
    context.logger.warn(
      { status: result.status, kind: 'daily-quiz' },
      'デイリー問題のアカウント照会が失敗しました',
    );
    await replyEphemeral(interaction, formatMemberApplicationSubmitApiError(result));
    return;
  }
  const dailyQuizEnabled = parseSubmitBotDailyQuizEnabled(result.data);
  if (dailyQuizEnabled === null) {
    await replyEphemeral(interaction, MEMBER_APPLICATIONS_SUBMIT_UNAVAILABLE_MESSAGE);
    return;
  }
  if (!dailyQuizEnabled) {
    await replyEphemeral(interaction, DAILY_QUIZ_NOT_ENABLED_MESSAGE);
    return;
  }
  await interaction.showModal(buildDailyQuizModal());
}

/** アカウント無しユーザーへの誘導 (ephemeral＋ポータル登録リンクボタン、K3) */
async function replyNotRegistered(interaction: ComponentInteraction): Promise<void> {
  await interaction.reply({
    content: MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
    components: [{ type: 1, components: [portalLinkButton('Webポータルで登録する')] }],
    flags: EPHEMERAL_FLAG,
    allowedMentions: { parse: [] },
  });
}

async function handleApplicationModalSubmit(
  context: MemberApplicationsContext,
  config: MemberApplicationsConfig,
  interaction: ComponentInteraction,
  kind: MemberApplicationKind,
): Promise<void> {
  if (kind === 'daily-quiz') {
    await handleDailyQuizModalSubmit(context, config, interaction);
    return;
  }
  if (kind === 'today-history') {
    await handleTodayHistoryModalSubmit(context, config, interaction);
    return;
  }
  if (kind === 'profile') {
    await handleProfileModalSubmit(context, config, interaction);
    return;
  }
  if (kind !== 'minecraft-link') return;
  if (!config.enabledKinds.includes(kind)) {
    await replyEphemeral(interaction, 'その申請は現在受け付けていません。');
    return;
  }
  const username = interaction.fields?.getTextInputValue('minecraftUsername')?.trim() ?? '';
  if (!isValidMinecraftUsername(username)) {
    await replyEphemeral(
      interaction,
      'Minecraftユーザー名は3〜16文字の英数字とアンダースコアで入力してください。',
    );
    return;
  }
  const api = resolveMemberApplicationsApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, MEMBER_APPLICATIONS_UNAVAILABLE_MESSAGE);
    return;
  }
  // 二重送信・再タップの抑止 (interaction 単位)。処理中は同じ申請を受け付けない。
  const guardKey = memberApplicationSubmissionKey(interaction.guildId!, interaction.user.id, kind);
  if (!submissionGuard.tryAcquire(guardKey)) {
    await replyEphemeral(interaction, '申請を処理中です。少し待ってから再度お試しください。');
    return;
  }
  try {
    // Bot API の応答待ちで応答期限 (約3秒) を切らないよう、先に defer する
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callMemberApplicationsApi(api, MINECRAFT_LINK_REQUEST_PATH, {
      discordUserId: interaction.user.id,
      guildId: interaction.guildId,
      minecraftUsername: username,
    });
    if (result.ok) {
      await interaction.editReply({
        content: MINECRAFT_LINK_SUCCESS_MESSAGE,
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (isUserNotRegisteredResult(result)) {
      // アカウント無しは誘導文＋ポータル登録へのリンクボタンで返す (K3)
      await interaction.editReply({
        content: MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
        components: [{ type: 1, components: [portalLinkButton('Webポータルで登録する')] }],
        allowedMentions: { parse: [] },
      });
      return;
    }
    context.logger.warn(
      { status: result.status, kind },
      'Minecraft連携申請のBot API呼び出しが失敗しました',
    );
    await interaction.editReply({
      content: formatMemberApplicationApiError(result),
      allowedMentions: { parse: [] },
    });
  } finally {
    submissionGuard.release(guardKey);
  }
}

async function handleDailyQuizModalSubmit(
  context: MemberApplicationsContext,
  config: MemberApplicationsConfig,
  interaction: ComponentInteraction,
): Promise<void> {
  const kind: MemberApplicationKind = 'daily-quiz';
  if (!config.enabledKinds.includes(kind)) {
    await replyEphemeral(interaction, 'その申請は現在受け付けていません。');
    return;
  }
  const built = buildDailyQuizSubmissionFields({
    question: interaction.fields?.getTextInputValue('question') ?? '',
    choicesText: interaction.fields?.getTextInputValue('choices') ?? '',
    correctAnswer: interaction.fields?.getTextInputValue('correctAnswer') ?? '',
    explanation: interaction.fields?.getTextInputValue('explanation') ?? '',
    category: interaction.fields?.getTextInputValue('category') ?? '',
  });
  if (!built.ok) {
    // 構造エラーは項目名を明示して再入力を促す (API は呼ばない)
    await replyEphemeral(interaction, built.error);
    return;
  }
  const api = resolveMemberApplicationsSubmitApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, MEMBER_APPLICATIONS_SUBMIT_UNAVAILABLE_MESSAGE);
    return;
  }
  const guardKey = memberApplicationSubmissionKey(interaction.guildId!, interaction.user.id, kind);
  if (!submissionGuard.tryAcquire(guardKey)) {
    await replyEphemeral(interaction, '申請を処理中です。少し待ってから再度お試しください。');
    return;
  }
  try {
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callMemberApplicationsApi(
      api,
      SUBMIT_BOT_DAILY_QUIZ_PATH,
      {
        discordUserId: interaction.user.id,
        guildId: interaction.guildId,
        ...built.fields,
      },
      // モーダル送信 interaction の id を冪等キーにし、応答喪失時の
      // 再送でも API 側で同じ提出に解決されるようにする
      { idempotencyKey: interaction.id },
    );
    if (result.ok) {
      await interaction.editReply({
        content: DAILY_QUIZ_SUCCESS_MESSAGE,
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (isUserNotRegisteredResult(result)) {
      await interaction.editReply({
        content: MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
        components: [{ type: 1, components: [portalLinkButton('Webポータルで登録する')] }],
        allowedMentions: { parse: [] },
      });
      return;
    }
    context.logger.warn(
      { status: result.status, kind },
      'デイリー問題のBot API呼び出しが失敗しました',
    );
    await interaction.editReply({
      content: formatMemberApplicationSubmitApiError(result),
      allowedMentions: { parse: [] },
    });
  } finally {
    submissionGuard.release(guardKey);
  }
}

/**
 * 今日は何の日のモーダル送信 (#2603 S3)。日付欄の形式から recurrence を
 * 推定し、Submit Bot API へ作成＋提出を1リクエストで送る。アカウント
 * 判定と入力検証は API 側 (Web と同じサービス層) が担い、エラー文面は
 * WL と同じ作法 (ephemeral＋誘導) で返す。
 */
async function handleTodayHistoryModalSubmit(
  context: MemberApplicationsContext,
  config: MemberApplicationsConfig,
  interaction: ComponentInteraction,
): Promise<void> {
  const kind: MemberApplicationKind = 'today-history';
  if (!config.enabledKinds.includes(kind)) {
    await replyEphemeral(interaction, 'その申請は現在受け付けていません。');
    return;
  }
  const dateInput = parseTodayHistoryDateInput(interaction.fields?.getTextInputValue('date') ?? '');
  if (!dateInput) {
    await replyEphemeral(interaction, TODAY_HISTORY_DATE_FORMAT_MESSAGE);
    return;
  }
  const entry: Record<string, unknown> = {
    title: interaction.fields?.getTextInputValue('title')?.trim() ?? '',
    summary: interaction.fields?.getTextInputValue('summary')?.trim() ?? '',
    category: interaction.fields?.getTextInputValue('category')?.trim() ?? '',
    sourceUrl: interaction.fields?.getTextInputValue('sourceUrl')?.trim() ?? '',
    recurrence: dateInput.recurrence,
    monthDay: dateInput.monthDay,
    exactDate: dateInput.exactDate,
  };
  const api = resolveMemberApplicationsSubmitApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, TODAY_HISTORY_UNAVAILABLE_MESSAGE);
    return;
  }
  // 二重送信・再タップの抑止 (interaction 単位)。API 側にも冪等キーがある。
  const guardKey = memberApplicationSubmissionKey(interaction.guildId!, interaction.user.id, kind);
  if (!submissionGuard.tryAcquire(guardKey)) {
    await replyEphemeral(interaction, '申請を処理中です。少し待ってから再度お試しください。');
    return;
  }
  try {
    // Bot API の応答待ちで応答期限 (約3秒) を切らないよう、先に defer する
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callMemberApplicationsSubmitApi(
      api,
      TODAY_HISTORY_SUBMIT_PATH,
      {
        discordUserId: interaction.user.id,
        guildId: interaction.guildId,
        entry,
      },
      // interaction id を event id に使うことで、API 側の冪等キーが
      // 同じ interaction の再配送を同一提出として扱う
      interaction.id ? { eventId: `mapp-th-${interaction.id}` } : {},
    );
    if (result.ok) {
      await interaction.editReply({
        content: isTodayHistoryDuplicateResult(result)
          ? TODAY_HISTORY_DUPLICATE_MESSAGE
          : TODAY_HISTORY_SUCCESS_MESSAGE,
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (isUserNotRegisteredResult(result)) {
      // アカウント無しは誘導文＋ポータル登録へのリンクボタンで返す (K3、WL と同じ作法)
      await interaction.editReply({
        content: MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
        components: [{ type: 1, components: [portalLinkButton('Webポータルで登録する')] }],
        allowedMentions: { parse: [] },
      });
      return;
    }
    context.logger.warn(
      { status: result.status, kind },
      '今日は何の日のBot API呼び出しが失敗しました',
    );
    await interaction.editReply({
      content: formatTodayHistoryApiError(result),
      allowedMentions: { parse: [] },
    });
  } finally {
    submissionGuard.release(guardKey);
  }
}

/**
 * プロフィール申請のモーダル送信 (#2604 S4)。必須5項目のみを下書き形に
 * 整形し、Submit Bot API へ保存＋提出を1リクエストで送る。任意7群は
 * 送らず、成功文で Web 追記を案内する (K2)。アカウント判定と内容の
 * 最終検証は API 側 (Web と同じ検証) が担う。
 */
async function handleProfileModalSubmit(
  context: MemberApplicationsContext,
  config: MemberApplicationsConfig,
  interaction: ComponentInteraction,
): Promise<void> {
  const kind: MemberApplicationKind = 'profile';
  if (!config.enabledKinds.includes(kind)) {
    await replyEphemeral(interaction, 'その申請は現在受け付けていません。');
    return;
  }
  const built = buildProfileSubmissionFields({
    displayName: interaction.fields?.getTextInputValue('displayName') ?? '',
    slug: interaction.fields?.getTextInputValue('slug') ?? '',
    birthday: interaction.fields?.getTextInputValue('birthday') ?? '',
    favoriteGame: interaction.fields?.getTextInputValue('favoriteGame') ?? '',
    shortBio: interaction.fields?.getTextInputValue('shortBio') ?? '',
  });
  if (!built.ok) {
    // 形式エラーは項目名を明示して再入力を促す (API は呼ばない)
    await replyEphemeral(interaction, built.error);
    return;
  }
  const api = resolveMemberApplicationsSubmitApiConfig(process.env);
  if (!api) {
    await replyEphemeral(interaction, PROFILE_UNAVAILABLE_MESSAGE);
    return;
  }
  // 二重送信・再タップの抑止 (interaction 単位)。API 側にも冪等キーがある。
  const guardKey = memberApplicationSubmissionKey(interaction.guildId!, interaction.user.id, kind);
  if (!submissionGuard.tryAcquire(guardKey)) {
    await replyEphemeral(interaction, '申請を処理中です。少し待ってから再度お試しください。');
    return;
  }
  try {
    // Bot API の応答待ちで応答期限 (約3秒) を切らないよう、先に defer する
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callMemberApplicationsSubmitApi(
      api,
      PROFILE_SUBMIT_PATH,
      {
        discordUserId: interaction.user.id,
        guildId: interaction.guildId,
        profile: built.fields,
      },
      // interaction id を event id に使うことで、API 側の冪等キーが
      // 同じ interaction の再配送を同一提出として扱う
      interaction.id ? { eventId: `mapp-pf-${interaction.id}` } : {},
    );
    if (result.ok) {
      await interaction.editReply({
        content: PROFILE_SUCCESS_MESSAGE,
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (isUserNotRegisteredResult(result)) {
      // アカウント無しは誘導文＋ポータル登録へのリンクボタンで返す (K3、他種別と同じ作法)
      await interaction.editReply({
        content: MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
        components: [{ type: 1, components: [portalLinkButton('Webポータルで登録する')] }],
        allowedMentions: { parse: [] },
      });
      return;
    }
    context.logger.warn(
      { status: result.status, kind },
      'プロフィール申請のBot API呼び出しが失敗しました',
    );
    await interaction.editReply({
      content: formatProfileApiError(result),
      allowedMentions: { parse: [] },
    });
  } finally {
    submissionGuard.release(guardKey);
  }
}

function canManageApplications(
  interaction: CommandInteraction | ComponentInteraction,
  config: MemberApplicationsConfig,
): boolean {
  if (interaction.memberPermissions?.has('ManageGuild')) return true;
  return config.staffRoleIds.some(
    (roleId) => interaction.member?.roles?.cache?.has(roleId) === true,
  );
}

async function replyEphemeral(
  interaction: CommandInteraction | ComponentInteraction,
  content: string,
): Promise<void> {
  await interaction.reply({ content, flags: EPHEMERAL_FLAG, allowedMentions: { parse: [] } });
}

/** deferReply 済みの interaction への ephemeral 応答 (editReply 版) */
async function editEphemeral(interaction: CommandInteraction, content: string): Promise<void> {
  await interaction.editReply({ content, allowedMentions: { parse: [] } });
}
