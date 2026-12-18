import {
  EmbedBuilder,
  MessageFlags,
  type ChatInputCommandInteraction,
  type Client,
  type VoiceState,
} from 'discord.js';
import type { PrismaClient } from '@herta/db';
import { musicManifest } from '@herta/plugin-catalog';
import { definePlugin, type CommandHandler, type PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  DEFAULT_IDLE_LEAVE_MS,
  musicSessionManager,
  type PlayRequestResult,
} from '../music/session-manager.js';
import type { QueuedTrack } from '../music/music-queue.js';

export interface MusicConfig {
  enabled: boolean;
  allowedChannelIds: string[];
  djRoleIds: string[];
  maxQueueSize: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizedIds(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value)) return [];
  const idPattern = /^\d+$/;
  return [
    ...new Set(
      value.filter((item): item is string => typeof item === 'string' && idPattern.test(item)),
    ),
  ].slice(0, maxItems);
}

export function normalizeMusicConfig(value: unknown): MusicConfig {
  const source = isRecord(value) ? value : {};
  const maxQueueSize =
    typeof source.maxQueueSize === 'number' && Number.isFinite(source.maxQueueSize)
      ? Math.min(1000, Math.max(1, Math.floor(source.maxQueueSize)))
      : 200;
  return {
    enabled: source.enabled === true,
    allowedChannelIds: normalizedIds(source.allowedChannelIds, 50),
    djRoleIds: normalizedIds(source.djRoleIds, 50),
    maxQueueSize,
  };
}

type MusicRuntimeContext = PluginRuntimeContext<MusicConfig, Client, PrismaClient>;

const QUEUE_DISPLAY_LIMIT = 10;

export function formatTrackLine(track: QueuedTrack): string {
  const duration =
    track.durationMs === null
      ? 'ライブ'
      : `${Math.floor(track.durationMs / 60000)}:${String(
          Math.floor((track.durationMs % 60000) / 1000),
        ).padStart(2, '0')}`;
  const title = track.uri ? `[${track.title}](${track.uri})` : track.title;
  return `${title} — ${track.author} (${duration}) ・ <@${track.requesterId}>`;
}

function describePlayResult(result: PlayRequestResult): string {
  switch (result.status) {
    case 'playing': {
      const extra =
        result.addedCount > 1
          ? `\n${result.playlistName ?? 'プレイリスト'} から ${result.addedCount} 件を再生・キューに追加しました` +
            (result.addedCount < result.loadedCount
              ? ` (キューの上限により ${result.loadedCount - result.addedCount} 件は追加できませんでした)`
              : '')
          : '';
      return `▶️ 再生を開始しました: ${formatTrackLine(result.track)}${extra}`;
    }
    case 'queued': {
      const extra =
        result.addedCount > 1
          ? ` (${result.addedCount} 件追加${result.addedCount < result.loadedCount ? `、上限により ${result.loadedCount - result.addedCount} 件は追加できませんでした` : ''})`
          : '';
      return `➕ キューに追加しました (#${result.position}): ${formatTrackLine(result.track)}${extra}`;
    }
    case 'recap_active':
      return 'VC Recap の記録中は音楽を再生できません。記録を終了してからお試しください。';
    case 'backend_unavailable':
      return '音楽再生基盤に接続できていないため、再生できません。時間をおいて再度お試しください。';
    case 'unsupported':
      if (result.reason === 'spotify') {
        return 'Spotify のURLはまだ対応していません (S3で対応予定です)。曲名か YouTube / SoundCloud のURLでお試しください。';
      }
      if (result.reason === 'empty') return '曲名またはURLを指定してください。';
      return 'そのURLには対応していません。YouTube / SoundCloud のURLか曲名でお試しください。';
    case 'not_found':
      return '曲が見つかりませんでした。検索ワードを変えてお試しください。';
    case 'load_failed':
      return `曲の読み込みに失敗しました: ${result.message}`;
    case 'queue_full':
      return 'キューが上限に達しています。`/music queue`で確認し、曲が進んでから追加してください。';
    case 'busy':
      return '再生の準備中です。少し待ってから再度お試しください。';
  }
}

async function executePlay(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await interaction.reply({
      content: 'このサーバーでは音楽再生が無効化されています。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!interaction.guild || !interaction.guildId) return;
  if (
    config.allowedChannelIds.length > 0 &&
    !config.allowedChannelIds.includes(interaction.channelId)
  ) {
    await interaction.reply({
      content: 'このチャンネルでは `/music` を利用できません。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  const voiceChannel = member?.voice.channel ?? null;
  if (!voiceChannel) {
    await interaction.reply({
      content: '先にボイスチャンネルへ参加してから実行してください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const query = interaction.options.getString('query', true);
  await interaction.deferReply();
  const result = await musicSessionManager.requestPlay({
    guildId: interaction.guildId,
    voiceChannelId: voiceChannel.id,
    textChannelId: interaction.channelId,
    requesterId: interaction.user.id,
    rawQuery: query,
    config: { maxQueueSize: config.maxQueueSize, idleLeaveMs: DEFAULT_IDLE_LEAVE_MS },
  });
  await interaction.editReply(describePlayResult(result));
}

async function executeQueue(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await interaction.reply({
      content: 'このサーバーでは音楽再生が無効化されています。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!interaction.guildId) return;
  const snapshot = musicSessionManager.snapshot(interaction.guildId);
  if (!snapshot || (!snapshot.current && snapshot.upcoming.length === 0)) {
    await interaction.reply({
      content: '現在再生中の曲はありません。`/music play`で再生できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const lines: string[] = [];
  if (snapshot.current) {
    lines.push(`**再生中**\n${formatTrackLine(snapshot.current)}`);
  }
  if (snapshot.upcoming.length > 0) {
    const shown = snapshot.upcoming.slice(0, QUEUE_DISPLAY_LIMIT);
    lines.push(
      `**キュー (${snapshot.upcoming.length} 件)**\n` +
        shown.map((track, index) => `${index + 1}. ${formatTrackLine(track)}`).join('\n') +
        (snapshot.upcoming.length > shown.length
          ? `\n…ほか ${snapshot.upcoming.length - shown.length} 件`
          : ''),
    );
  }
  const embed = new EmbedBuilder()
    .setTitle('🎵 音楽キュー')
    .setDescription(lines.join('\n\n'))
    .setColor(0x5865f2);
  await interaction.reply({ embeds: [embed] });
}

async function executeLeave(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await interaction.reply({
      content: 'このサーバーでは音楽再生が無効化されています。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!interaction.guildId) return;
  const left = await musicSessionManager.leave(interaction.guildId);
  await interaction.reply({
    content: left ? '再生を止めて退出しました。' : '現在再生中の音楽はありません。',
    flags: MessageFlags.Ephemeral,
  });
}

async function handleVoiceStateUpdate(
  context: MusicRuntimeContext,
  oldState: VoiceState,
  newState: VoiceState,
): Promise<void> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) return;

  const snapshot = musicSessionManager.snapshot(context.guildId);
  if (!snapshot) return;
  const channelId = snapshot.voiceChannelId;
  if (oldState.channelId !== channelId && newState.channelId !== channelId) return;

  const channel = oldState.guild.channels.cache.get(channelId);
  if (!channel?.isVoiceBased()) return;
  const remainingHumans = channel.members.filter((member) => !member.user.bot).size;
  if (remainingHumans > 0) return;

  await musicSessionManager.handleVoiceEmpty(context.guildId, channelId);
}

export const musicPlugin = definePlugin<MusicConfig, Client, PrismaClient>({
  manifest: musicManifest,
  async onDisable(context) {
    await musicSessionManager.leave(context.guildId);
  },
  provideCommands(context) {
    return [
      {
        definition: musicManifest.commands[0]!,
        async execute(interaction) {
          const subcommand = interaction.options.getSubcommand();
          if (subcommand === 'play') {
            await executePlay(context, interaction);
            return;
          }
          if (subcommand === 'queue') {
            await executeQueue(context, interaction);
            return;
          }
          if (subcommand === 'leave') {
            await executeLeave(context, interaction);
            return;
          }
          await interaction.reply({
            content: '不明な操作です。',
            flags: MessageFlags.Ephemeral,
          });
        },
      } as CommandHandler<ChatInputCommandInteraction>,
    ];
  },
  provideEvents(context) {
    return [
      {
        event: 'voiceStateUpdate',
        async handler(_ctx, ...args) {
          await handleVoiceStateUpdate(context, args[0] as VoiceState, args[1] as VoiceState);
        },
      },
    ];
  },
});
