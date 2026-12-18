import { definePlugin } from '@herta/plugin-sdk';
import type { PluginEventHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import { isChannelAllowed, normalizeXEmbedConfig, type XEmbedConfig } from './config.js';
import {
  buildDeleteButtonRow,
  buildTweetEmbeds,
  canDeleteExpansion,
  parseDeleteButtonCustomId,
  type DiscordActionRowPayload,
  type DiscordEmbedPayload,
} from './embed.js';
import { extractTweetRefs, type TweetRef } from './extract.js';
import { xEmbedManifest } from './manifest.js';
import { fetchTweet, type TweetData } from './service.js';

const EPHEMERAL_FLAG = 64;
const MANAGE_MESSAGES_PERMISSION = 8192n;

interface XEmbedReplyOptions {
  embeds: DiscordEmbedPayload[];
  components?: DiscordActionRowPayload[];
  allowedMentions: { parse: [] };
}

interface XEmbedMessage {
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId?: string | null;
  system?: boolean;
  author: { id: string; bot: boolean };
  suppressEmbeds(suppress?: boolean): Promise<unknown>;
  reply(options: XEmbedReplyOptions): Promise<unknown>;
}

interface XEmbedComponentInteraction {
  guildId: string | null;
  customId?: string;
  user: { id: string };
  memberPermissions?: { has(permission: bigint): boolean } | null;
  member?: { permissions?: { has(permission: bigint): boolean } | null } | null;
  message: { delete(): Promise<unknown> };
  isButton?(): boolean;
  reply(options: {
    content: string;
    flags?: number;
    allowedMentions: { parse: [] };
  }): Promise<unknown>;
}

type XEmbedRuntimeContext = PluginRuntimeContext<XEmbedConfig, unknown, unknown>;

export interface XEmbedDependencies {
  fetchTweet?: (ref: TweetRef) => Promise<TweetData | null>;
}

export const xEmbedPlugin = definePlugin<XEmbedConfig, unknown, unknown>({
  manifest: xEmbedManifest,

  async onEnable(context) {
    context.logger.info('X Embed Pluginを有効化しました');
  },

  async onDisable(context) {
    context.logger.info('X Embed Pluginを無効化しました');
  },

  provideEvents() {
    return [
      {
        event: 'messageCreate',
        async handler(context, ...args) {
          await handleXEmbedMessage(
            context as XEmbedRuntimeContext,
            args[0] as XEmbedMessage | undefined,
          );
        },
      },
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          await handleXEmbedComponent(
            context as XEmbedRuntimeContext,
            args[0] as XEmbedComponentInteraction | undefined,
          );
        },
      },
    ] as PluginEventHandler<XEmbedConfig>[];
  },
});

export async function handleXEmbedMessage(
  context: XEmbedRuntimeContext,
  message: XEmbedMessage | undefined,
  dependencies: XEmbedDependencies = {},
): Promise<void> {
  if (!message || !message.guildId || message.guildId !== context.guildId) return;
  if (message.author.bot || message.webhookId || message.system) return;
  if (!message.content) return;

  const config = normalizeXEmbedConfig(context.config);
  if (!config.enabled) return;
  if (!isChannelAllowed(config, message.channelId)) return;

  const refs = extractTweetRefs(message.content).slice(0, config.maxEmbedsPerMessage);
  if (refs.length === 0) return;

  const fetchTweetFn = dependencies.fetchTweet ?? ((ref: TweetRef) => fetchTweet(ref));
  let suppressed = false;
  for (const ref of refs) {
    const tweet = await fetchTweetFn(ref).catch(() => null);
    if (!tweet) continue;

    // 公式埋め込みの抑制は「実際に展開できた場合だけ」元投稿へ適用する
    if (config.suppressOriginal && !suppressed) {
      suppressed = true;
      try {
        await message.suppressEmbeds(true);
      } catch {
        // 権限不足等で抑制できなくても展開は続行する
      }
    }

    try {
      await message.reply({
        embeds: buildTweetEmbeds(tweet),
        components: [buildDeleteButtonRow(message.author.id)],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          channelId: message.channelId,
          tweetId: ref.tweetId,
        },
        'X Embedの送信に失敗しました',
      );
    }
  }
}

export async function handleXEmbedComponent(
  context: XEmbedRuntimeContext,
  interaction: XEmbedComponentInteraction | undefined,
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId) return;
  const originalAuthorId = parseDeleteButtonCustomId(interaction.customId);
  if (!originalAuthorId) return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;

  const config = normalizeXEmbedConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'X Embed Pluginは現在無効です。');
    return;
  }

  const canManageMessages =
    interaction.memberPermissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    interaction.member?.permissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    false;
  if (
    !canDeleteExpansion({
      requesterId: interaction.user.id,
      originalAuthorId,
      canManageMessages,
    })
  ) {
    await replyEphemeral(
      interaction,
      'この展開を削除できるのは投稿者本人かメッセージ管理権限者だけです。',
    );
    return;
  }

  try {
    await interaction.message.delete();
  } catch (error) {
    context.logger.warn({ err: error, guildId: context.guildId }, 'X Embedの削除に失敗しました');
    await replyEphemeral(interaction, '展開の削除に失敗しました。');
  }
}

async function replyEphemeral(
  interaction: XEmbedComponentInteraction,
  content: string,
): Promise<void> {
  try {
    await interaction.reply({ content, flags: EPHEMERAL_FLAG, allowedMentions: { parse: [] } });
  } catch {
    // 応答失敗は握りつぶす (Bot側の共通ハンドラが後段で処理する)
  }
}

export default xEmbedPlugin;
