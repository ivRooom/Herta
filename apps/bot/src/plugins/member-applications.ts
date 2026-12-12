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
  buildMemberApplicationsPanelEmbed,
  callMemberApplicationsApi,
  formatMemberApplicationApiError,
  isMemberApplicationKind,
  isUserNotRegisteredResult,
  isValidMinecraftUsername,
  memberApplicationKindLabel,
  memberApplicationSubmissionKey,
  normalizeMemberApplicationsConfig,
  resolveMemberApplicationsApiConfig,
  MemberApplicationSubmissionGuard,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  MEMBER_APPLICATIONS_PORTAL_URL,
  MEMBER_APPLICATIONS_UNAVAILABLE_MESSAGE,
  MINECRAFT_LINK_SUCCESS_MESSAGE,
  type MemberApplicationEmbed,
  type MemberApplicationKind,
  type MemberApplicationsConfig,
} from './member-applications-core.js';

const EPHEMERAL_FLAG = 64;
const CUSTOM_ID_PREFIX = 'herta:member-applications:v1:';
/** WL 申請の提出先 (既存の Minecraft Bot API。新規 Submit Bot API には依存しない) */
const MINECRAFT_LINK_REQUEST_PATH = '/minecraft/bot/link/request';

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
    }
  }
}

async function handleApplicationModalSubmit(
  context: MemberApplicationsContext,
  config: MemberApplicationsConfig,
  interaction: ComponentInteraction,
  kind: MemberApplicationKind,
): Promise<void> {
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
