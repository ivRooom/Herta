import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  type ButtonInteraction,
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
  setMusicTrackChangeHandler,
  setMusicTrackStartedHandler,
  type LoopMode,
  type MusicQueueSnapshot,
  type PlayRequestResult,
} from '../music/session-manager.js';
import type { QueuedTrack } from '../music/music-queue.js';
import {
  countUserMusicPlaylists,
  createUserMusicPlaylist,
  deleteUserMusicPlaylist,
  findUserMusicPlaylist,
  listRecentMusicHistory,
  listUserMusicPlaylists,
  MAX_MUSIC_PLAYLIST_NAME_LENGTH,
  MAX_MUSIC_PLAYLIST_TRACKS,
  MAX_MUSIC_PLAYLISTS_PER_USER,
  MUSIC_HISTORY_DISPLAY_LIMIT,
  normalizeMusicPlaylistName,
  recordMusicPlayHistory,
  toMusicPlaylistTrackData,
  type MusicPlaylistTrackData,
} from './music-repository.js';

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

/** ms を m:ss 形式にする。 */
export function formatPlaybackTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

/**
 * seek の位置指定をパースする。"mm:ss" 形式と秒数のみの形式を受け付ける。
 * 解釈できなければ null。
 */
export function parseSeekPosition(raw: string): number | null {
  const trimmed = raw.trim();
  const colon = /^(\d+):([0-5]?\d)$/.exec(trimmed);
  if (colon) {
    return (Number(colon[1]) * 60 + Number(colon[2])) * 1000;
  }
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1000;
  }
  return null;
}

export type MusicControlCheck =
  | { allowed: true }
  | { allowed: false; reason: 'not_in_voice_channel' | 'not_same_voice_channel' | 'forbidden' };

/**
 * 制御系コマンド / ボタンの共通権限判定 (S2 #1169)。
 * - 音楽を再生中の VC に参加していない人は操作できない
 * - DJ ロール未設定時: 同じ VC の参加者なら誰でも操作できる
 * - DJ ロール設定時: DJ ロール保持者か、対象曲のリクエスト者本人だけが操作できる
 */
export function checkMusicControl(input: {
  djRoleIds: readonly string[];
  userId: string;
  memberRoleIds: readonly string[];
  memberVoiceChannelId: string | null;
  sessionVoiceChannelId: string;
  requesterIds: readonly string[];
}): MusicControlCheck {
  if (!input.memberVoiceChannelId) {
    return { allowed: false, reason: 'not_in_voice_channel' };
  }
  if (input.memberVoiceChannelId !== input.sessionVoiceChannelId) {
    return { allowed: false, reason: 'not_same_voice_channel' };
  }
  if (input.djRoleIds.length === 0) return { allowed: true };
  if (input.requesterIds.includes(input.userId)) return { allowed: true };
  if (input.memberRoleIds.some((roleId) => input.djRoleIds.includes(roleId))) {
    return { allowed: true };
  }
  return { allowed: false, reason: 'forbidden' };
}

function describeControlDenial(check: MusicControlCheck): string {
  if (check.allowed) return '';
  switch (check.reason) {
    case 'not_in_voice_channel':
      return 'ボイスチャンネルに参加してから操作してください。';
    case 'not_same_voice_channel':
      return '音楽を再生中のボイスチャンネルに参加してから操作してください。';
    case 'forbidden':
      return 'この操作はDJロールを持つメンバーか、対象の曲をリクエストした本人だけが行えます。';
  }
}

const LOOP_LABELS: Record<LoopMode, string> = {
  off: 'オフ',
  track: '現在の曲',
  queue: 'キュー全体',
};

const NEXT_LOOP_MODE: Record<LoopMode, LoopMode> = {
  off: 'track',
  track: 'queue',
  queue: 'off',
};

export function buildNowPlayingEmbed(snapshot: MusicQueueSnapshot): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(0x5865f2);
  const current = snapshot.current;
  if (!current) {
    return embed
      .setTitle('🎵 音楽再生')
      .setDescription(
        snapshot.upcoming.length > 0
          ? `現在は停止中です。キューに ${snapshot.upcoming.length} 件残っています (\`/music resume\` で再開できます)。`
          : '現在再生中の曲はありません。',
      );
  }
  const lines = [formatTrackLine(current)];
  if (current.durationMs !== null && snapshot.positionMs !== null) {
    const ratio = Math.min(1, Math.max(0, snapshot.positionMs / current.durationMs));
    const filled = Math.round(ratio * 20);
    lines.push(
      `\`${'█'.repeat(filled)}${'─'.repeat(20 - filled)}\` ${formatPlaybackTime(snapshot.positionMs)} / ${formatPlaybackTime(current.durationMs)}`,
    );
  } else if (current.durationMs === null) {
    lines.push('ライブ配信を再生中です');
  }
  const states = [
    snapshot.paused ? '⏸ 一時停止中' : '▶️ 再生中',
    `🔁 ループ: ${LOOP_LABELS[snapshot.loopMode]}`,
    `🔊 音量: ${snapshot.volume}`,
    `キュー: ${snapshot.upcoming.length} 件`,
  ];
  lines.push(states.join(' ・ '));
  if (snapshot.upcoming.length > 0) {
    lines.push(`**次に再生**\n${formatTrackLine(snapshot.upcoming[0]!)}`);
  }
  return embed.setTitle('🎵 再生中').setDescription(lines.join('\n'));
}

export const MUSIC_BUTTON_PREFIX = 'music:';

export function buildMusicControlRows(
  snapshot: MusicQueueSnapshot,
  disabled = false,
): ActionRowBuilder<ButtonBuilder>[] {
  const toggle = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}toggle`)
    .setLabel(snapshot.paused ? '再開' : '一時停止')
    .setEmoji(snapshot.paused ? '▶️' : '⏸️')
    .setStyle(ButtonStyle.Primary)
    .setDisabled(disabled);
  const skip = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}skip`)
    .setLabel('スキップ')
    .setEmoji('⏭️')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
  const stop = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}stop`)
    .setLabel('停止')
    .setEmoji('⏹️')
    .setStyle(ButtonStyle.Danger)
    .setDisabled(disabled);
  const loop = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}loop`)
    .setLabel(`ループ: ${LOOP_LABELS[snapshot.loopMode]}`)
    .setEmoji('🔁')
    .setStyle(snapshot.loopMode === 'off' ? ButtonStyle.Secondary : ButtonStyle.Success)
    .setDisabled(disabled);
  const volumeDown = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}vol-down`)
    .setLabel('音量 -10')
    .setEmoji('🔉')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
  const volumeUp = new ButtonBuilder()
    .setCustomId(`${MUSIC_BUTTON_PREFIX}vol-up`)
    .setLabel('音量 +10')
    .setEmoji('🔊')
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled);
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(toggle, skip, stop, loop),
    new ActionRowBuilder<ButtonBuilder>().addComponents(volumeDown, volumeUp),
  ];
}

function buildDisabledRows(): ActionRowBuilder<ButtonBuilder>[] {
  const empty: MusicQueueSnapshot = {
    voiceChannelId: '',
    textChannelId: '',
    current: null,
    upcoming: [],
    loopMode: 'off',
    paused: false,
    volume: 100,
    positionMs: null,
  };
  return buildMusicControlRows(empty, true);
}

/* パネル (nowplaying メッセージ) の管理。Guild ごとに最新の1件だけを有効とする。 */
interface PanelRef {
  channelId: string;
  messageId: string;
}

const panelByGuild = new Map<string, PanelRef>();
let panelClient: Client | null = null;

async function disablePanelMessage(client: Client, ref: PanelRef): Promise<void> {
  try {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(ref.messageId).catch(() => null);
    if (!message) return;
    await message.edit({ components: buildDisabledRows() }).catch(() => undefined);
  } catch {
    // パネルが消えている場合は何もしない (fail-soft)。
  }
}

async function registerPanel(client: Client, guildId: string, ref: PanelRef): Promise<void> {
  const previous = panelByGuild.get(guildId);
  panelByGuild.set(guildId, ref);
  if (previous && (previous.messageId !== ref.messageId || previous.channelId !== ref.channelId)) {
    await disablePanelMessage(client, previous);
  }
}

async function refreshPanelOnTrackChange(guildId: string): Promise<void> {
  const client = panelClient;
  const ref = panelByGuild.get(guildId);
  if (!client || !ref) return;
  try {
    const channel = await client.channels.fetch(ref.channelId).catch(() => null);
    if (!channel?.isTextBased()) return;
    const message = await channel.messages.fetch(ref.messageId).catch(() => null);
    if (!message) {
      panelByGuild.delete(guildId);
      return;
    }
    const snapshot = musicSessionManager.snapshot(guildId);
    if (!snapshot || !snapshot.current) {
      await message.edit({
        embeds: [
          new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle('🎵 音楽再生')
            .setDescription('再生は終了しました。'),
        ],
        components: buildDisabledRows(),
      });
      panelByGuild.delete(guildId);
      return;
    }
    await message.edit({
      embeds: [buildNowPlayingEmbed(snapshot)],
      components: buildMusicControlRows(snapshot),
    });
  } catch {
    // パネル更新の失敗で再生処理に影響させない (fail-soft)。
  }
}

let trackChangeHandlerRegistered = false;

function ensurePanelRuntime(context: MusicRuntimeContext): void {
  panelClient = context.client;
  if (trackChangeHandlerRegistered) return;
  trackChangeHandlerRegistered = true;
  setMusicTrackChangeHandler((guildId) => {
    void refreshPanelOnTrackChange(guildId);
  });
}

/* 再生履歴の記録 (S3a #1170)。セッション管理からの開始通知を DB へ書く。 */
let libraryPrisma: PrismaClient | null = null;
let libraryContext: MusicRuntimeContext | null = null;
let historyHandlerRegistered = false;

function ensureLibraryRuntime(context: MusicRuntimeContext): void {
  libraryPrisma = context.prisma;
  libraryContext = context;
  if (historyHandlerRegistered) return;
  historyHandlerRegistered = true;
  setMusicTrackStartedHandler((guildId, track) => {
    const prisma = libraryPrisma;
    if (!prisma) return;
    // 履歴記録の失敗で再生を止めない (fail-soft)。保持件数のローテーションは
    // リポジトリ側で行う。
    void recordMusicPlayHistory(prisma, { guildId, track }).catch((error: unknown) => {
      libraryContext?.logger.warn({ err: error, guildId }, '音楽の再生履歴の記録に失敗しました');
    });
  });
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

async function replyEphemeral(
  interaction: ChatInputCommandInteraction | ButtonInteraction,
  content: string,
): Promise<void> {
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

async function checkEnabled(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction | ButtonInteraction,
): Promise<MusicConfig | null> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'このサーバーでは音楽再生が無効化されています。');
    return null;
  }
  return config;
}

interface ControlContext {
  config: MusicConfig;
  snapshot: MusicQueueSnapshot;
}

/**
 * 制御系コマンド共通の前提確認 (有効化・セッション存在・同一VC・権限)。
 * 問題があれば ephemeral で理由を返して null を返す。
 * requesterIds は権限判定で「リクエスト者本人」として扱うユーザーID群。
 */
async function resolveControlContext(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
  requesterIdsOf: (snapshot: MusicQueueSnapshot) => string[],
): Promise<ControlContext | null> {
  const config = await checkEnabled(context, interaction);
  if (!config) return null;
  if (!interaction.guild || !interaction.guildId) return null;
  const snapshot = musicSessionManager.snapshot(interaction.guildId);
  if (!snapshot) {
    await replyEphemeral(
      interaction,
      '現在再生中の音楽はありません。`/music play`で再生できます。',
    );
    return null;
  }
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  const check = checkMusicControl({
    djRoleIds: config.djRoleIds,
    userId: interaction.user.id,
    memberRoleIds: member ? [...member.roles.cache.keys()] : [],
    memberVoiceChannelId: member?.voice.channelId ?? null,
    sessionVoiceChannelId: snapshot.voiceChannelId,
    requesterIds: requesterIdsOf(snapshot),
  });
  if (!check.allowed) {
    await replyEphemeral(interaction, describeControlDenial(check));
    return null;
  }
  return { config, snapshot };
}

function currentRequesterIds(snapshot: MusicQueueSnapshot): string[] {
  return snapshot.current ? [snapshot.current.requesterId] : [];
}

async function executePlay(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'このサーバーでは音楽再生が無効化されています。');
    return;
  }
  if (!interaction.guild || !interaction.guildId) return;
  if (
    config.allowedChannelIds.length > 0 &&
    !config.allowedChannelIds.includes(interaction.channelId)
  ) {
    await replyEphemeral(interaction, 'このチャンネルでは `/music` を利用できません。');
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  const voiceChannel = member?.voice.channel ?? null;
  if (!voiceChannel) {
    await replyEphemeral(interaction, '先にボイスチャンネルへ参加してから実行してください。');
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
  if (result.status === 'playing') {
    const snapshot = musicSessionManager.snapshot(interaction.guildId);
    if (snapshot?.current) {
      const message = await interaction.editReply({
        content: describePlayResult(result),
        embeds: [buildNowPlayingEmbed(snapshot)],
        components: buildMusicControlRows(snapshot),
      });
      await registerPanel(context.client, interaction.guildId, {
        channelId: interaction.channelId,
        messageId: message.id,
      });
      return;
    }
  }
  await interaction.editReply(describePlayResult(result));
}

async function executeQueue(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const snapshot = musicSessionManager.snapshot(interaction.guildId);
  if (!snapshot || (!snapshot.current && snapshot.upcoming.length === 0)) {
    await replyEphemeral(interaction, '現在再生中の曲はありません。`/music play`で再生できます。');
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
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const left = await musicSessionManager.leave(interaction.guildId);
  await interaction.reply({
    content: left ? '再生を止めて退出しました。' : '現在再生中の音楽はありません。',
    flags: MessageFlags.Ephemeral,
  });
}

async function executeSkip(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = await musicSessionManager.skip(interaction.guildId);
  if (result.status === 'skipped') {
    await interaction.reply(
      result.next
        ? `⏭️ スキップしました。次は ${formatTrackLine(result.next)}`
        : '⏭️ スキップしました。キューは空です。',
    );
    return;
  }
  await replyEphemeral(
    interaction,
    result.status === 'no_session' ? '現在再生中の音楽はありません。' : '再生中の曲がありません。',
  );
}

async function executePause(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = await musicSessionManager.pause(interaction.guildId);
  switch (result.status) {
    case 'paused':
      await interaction.reply('⏸️ 一時停止しました。`/music resume`で再開できます。');
      return;
    case 'already_paused':
      await replyEphemeral(interaction, '既に一時停止中です。');
      return;
    default:
      await replyEphemeral(interaction, '再生中の曲がありません。');
      return;
  }
}

async function executeResume(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = await musicSessionManager.resume(interaction.guildId);
  switch (result.status) {
    case 'resumed':
      await interaction.reply('▶️ 再生を再開しました。');
      return;
    case 'started_next':
      await interaction.reply(`▶️ 再生を再開しました: ${formatTrackLine(result.track)}`);
      return;
    case 'already_playing':
      await replyEphemeral(interaction, '既に再生中です。');
      return;
    default:
      await replyEphemeral(interaction, '再開できる曲がありません。');
      return;
  }
}

async function executeStop(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = await musicSessionManager.stopPlayback(interaction.guildId);
  if (result.status === 'stopped') {
    await interaction.reply(
      result.queuedCount > 0
        ? `⏹️ 再生を停止しました。キューには ${result.queuedCount} 件残っています (\`/music resume\` で再開できます)。`
        : '⏹️ 再生を停止しました。',
    );
    return;
  }
  await replyEphemeral(interaction, '再生中の曲がありません。');
}

async function executeNowPlaying(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const snapshot = musicSessionManager.snapshot(interaction.guildId);
  if (!snapshot || !snapshot.current) {
    await replyEphemeral(interaction, '現在再生中の曲はありません。`/music play`で再生できます。');
    return;
  }
  const message = await interaction.reply({
    embeds: [buildNowPlayingEmbed(snapshot)],
    components: buildMusicControlRows(snapshot),
    fetchReply: true,
  });
  await registerPanel(context.client, interaction.guildId, {
    channelId: interaction.channelId,
    messageId: message.id,
  });
}

async function executeLoop(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const mode = interaction.options.getString('mode', true) as LoopMode;
  const result = musicSessionManager.setLoopMode(interaction.guildId, mode);
  if (result.status === 'set') {
    await interaction.reply(`🔁 ループを「${LOOP_LABELS[result.mode]}」に設定しました。`);
    return;
  }
  await replyEphemeral(interaction, '現在再生中の音楽はありません。');
}

async function executeShuffle(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = musicSessionManager.shuffleQueue(interaction.guildId);
  if (result.status === 'shuffled') {
    await interaction.reply(`🔀 キュー (${result.count} 件) をシャッフルしました。`);
    return;
  }
  await replyEphemeral(
    interaction,
    result.status === 'too_few'
      ? 'シャッフルするにはキューに2件以上必要です。'
      : '現在再生中の音楽はありません。',
  );
}

async function executeVolume(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const volume = interaction.options.getInteger('volume', true);
  const result = await musicSessionManager.setVolume(interaction.guildId, volume);
  switch (result.status) {
    case 'set':
      await interaction.reply(`🔊 音量を ${result.volume} に設定しました。`);
      return;
    case 'invalid':
      await replyEphemeral(interaction, '音量は 0〜100 の整数で指定してください。');
      return;
    default:
      await replyEphemeral(interaction, '再生中の曲がありません。');
      return;
  }
}

async function executeSeek(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const raw = interaction.options.getString('position', true);
  const positionMs = parseSeekPosition(raw);
  if (positionMs === null) {
    await replyEphemeral(interaction, '位置は `mm:ss` 形式 (例: 1:30) か秒数で指定してください。');
    return;
  }
  const result = await musicSessionManager.seek(interaction.guildId, positionMs);
  switch (result.status) {
    case 'seeked':
      await interaction.reply(`⏩ ${formatPlaybackTime(result.positionMs)} へ移動しました。`);
      return;
    case 'live_stream':
      await replyEphemeral(interaction, 'ライブ配信では位置の移動はできません。');
      return;
    case 'out_of_range':
      await replyEphemeral(interaction, '曲の長さを超える位置には移動できません。');
      return;
    default:
      await replyEphemeral(interaction, '再生中の曲がありません。');
      return;
  }
}

async function executeRemove(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const position = interaction.options.getInteger('position', true);
  const control = await resolveControlContext(context, interaction, (snapshot) => {
    const target = snapshot.upcoming[position - 1];
    return target ? [target.requesterId] : currentRequesterIds(snapshot);
  });
  if (!control) return;
  if (!interaction.guildId) return;
  const result = musicSessionManager.removeFromQueue(interaction.guildId, position);
  if (result.status === 'removed') {
    await interaction.reply(`🗑️ キューから削除しました: ${formatTrackLine(result.track)}`);
    return;
  }
  await replyEphemeral(
    interaction,
    result.status === 'out_of_range'
      ? `キューの ${position} 件目はありません。\`/music queue\`で確認してください。`
      : '現在再生中の音楽はありません。',
  );
}

async function executeClear(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const control = await resolveControlContext(context, interaction, currentRequesterIds);
  if (!control) return;
  if (!interaction.guildId) return;
  const result = musicSessionManager.clearQueue(interaction.guildId);
  if (result.status === 'cleared') {
    await interaction.reply(
      result.count > 0
        ? `🧹 キューを空にしました (${result.count} 件削除)。再生中の曲はそのまま再生されます。`
        : 'キューは既に空です。',
    );
    return;
  }
  await replyEphemeral(interaction, '現在再生中の音楽はありません。');
}

/* プレイリスト・再生履歴 (S3a #1170) */

const PLAYLIST_SHOW_LIMIT = 10;

export type MusicPlaylistAction = 'save' | 'load' | 'list' | 'show' | 'delete';

function formatStoredTrackLine(track: MusicPlaylistTrackData): string {
  const duration = track.durationMs === null ? 'ライブ' : formatPlaybackTime(track.durationMs);
  const title = track.uri ? `[${track.title}](${track.uri})` : track.title;
  return `${title} — ${track.author} (${duration})`;
}

function playlistNameOption(
  interaction: ChatInputCommandInteraction,
): { name: string } | { error: string } {
  const raw = interaction.options.getString('name');
  if (!raw) return { error: 'プレイリスト名を指定してください。' };
  const name = normalizeMusicPlaylistName(raw);
  if (!name) {
    return {
      error: `プレイリスト名は1〜${MAX_MUSIC_PLAYLIST_NAME_LENGTH}文字で指定してください。`,
    };
  }
  return { name };
}

async function executePlaylistSave(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const parsed = playlistNameOption(interaction);
  if ('error' in parsed) {
    await replyEphemeral(interaction, parsed.error);
    return;
  }
  const snapshot = musicSessionManager.snapshot(interaction.guildId);
  const tracks = [...(snapshot?.current ? [snapshot.current] : []), ...(snapshot?.upcoming ?? [])];
  if (tracks.length === 0) {
    await replyEphemeral(
      interaction,
      '保存できる曲がありません。再生中かキューに曲があるときに実行してください。',
    );
    return;
  }
  if (tracks.length > MAX_MUSIC_PLAYLIST_TRACKS) {
    await replyEphemeral(
      interaction,
      `プレイリストに保存できるのは ${MAX_MUSIC_PLAYLIST_TRACKS} 件までです (現在 ${tracks.length} 件)。`,
    );
    return;
  }
  const existing = await findUserMusicPlaylist(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
    parsed.name,
  );
  if (existing) {
    await replyEphemeral(
      interaction,
      `プレイリスト「${parsed.name}」は既にあります。同名では保存できません (削除してから保存し直してください)。`,
    );
    return;
  }
  const count = await countUserMusicPlaylists(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
  );
  if (count >= MAX_MUSIC_PLAYLISTS_PER_USER) {
    await replyEphemeral(
      interaction,
      `プレイリストは1人 ${MAX_MUSIC_PLAYLISTS_PER_USER} 件までです。不要なものを削除してください。`,
    );
    return;
  }
  await createUserMusicPlaylist(context.prisma, {
    guildId: interaction.guildId,
    ownerId: interaction.user.id,
    name: parsed.name,
    tracks: tracks.map(toMusicPlaylistTrackData),
  });
  await interaction.reply(
    `💾 プレイリスト「${parsed.name}」を保存しました (${tracks.length} 件)。\`/music playlist load\` で呼び出せます。`,
  );
}

async function executePlaylistList(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const playlists = await listUserMusicPlaylists(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
  );
  if (playlists.length === 0) {
    await replyEphemeral(
      interaction,
      '保存済みのプレイリストはありません。`/music playlist save <名前>` で保存できます。',
    );
    return;
  }
  const lines = playlists.map(
    (playlist) =>
      `**${playlist.name}** — ${playlist.trackCount} 件 (更新: <t:${Math.floor(
        playlist.updatedAt.getTime() / 1000,
      )}:d>)`,
  );
  const embed = new EmbedBuilder()
    .setTitle('💾 あなたのプレイリスト')
    .setDescription(lines.join('\n'))
    .setColor(0x5865f2);
  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
}

async function executePlaylistShow(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const parsed = playlistNameOption(interaction);
  if ('error' in parsed) {
    await replyEphemeral(interaction, parsed.error);
    return;
  }
  const playlist = await findUserMusicPlaylist(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
    parsed.name,
  );
  if (!playlist) {
    await replyEphemeral(interaction, `プレイリスト「${parsed.name}」が見つかりません。`);
    return;
  }
  const shown = playlist.tracks.slice(0, PLAYLIST_SHOW_LIMIT);
  const lines = shown.map((track, index) => `${index + 1}. ${formatStoredTrackLine(track)}`);
  if (playlist.tracks.length > shown.length) {
    lines.push(`…ほか ${playlist.tracks.length - shown.length} 件`);
  }
  const embed = new EmbedBuilder()
    .setTitle(`💾 プレイリスト「${playlist.name}」 (${playlist.tracks.length} 件)`)
    .setDescription(lines.length > 0 ? lines.join('\n') : '曲が入っていません。')
    .setColor(0x5865f2);
  await interaction.reply({ embeds: [embed] });
}

async function executePlaylistDelete(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const parsed = playlistNameOption(interaction);
  if ('error' in parsed) {
    await replyEphemeral(interaction, parsed.error);
    return;
  }
  const deleted = await deleteUserMusicPlaylist(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
    parsed.name,
  );
  if (!deleted) {
    await replyEphemeral(
      interaction,
      `プレイリスト「${parsed.name}」が見つかりません (削除できるのは自分のプレイリストだけです)。`,
    );
    return;
  }
  await interaction.reply(`🗑️ プレイリスト「${parsed.name}」を削除しました。`);
}

async function executePlaylistLoad(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guild || !interaction.guildId) return;
  const parsed = playlistNameOption(interaction);
  if ('error' in parsed) {
    await replyEphemeral(interaction, parsed.error);
    return;
  }
  const playlist = await findUserMusicPlaylist(
    context.prisma,
    interaction.guildId,
    interaction.user.id,
    parsed.name,
  );
  if (!playlist) {
    await replyEphemeral(interaction, `プレイリスト「${parsed.name}」が見つかりません。`);
    return;
  }
  if (playlist.tracks.length === 0) {
    await replyEphemeral(interaction, `プレイリスト「${parsed.name}」には曲が入っていません。`);
    return;
  }

  const guildId = interaction.guildId;
  const snapshot = musicSessionManager.snapshot(guildId);
  let voiceChannelId: string;
  if (snapshot) {
    // 再生中は制御系と同じ権限ルール (同一VC・DJロール) に従う。
    const control = await resolveControlContext(context, interaction, currentRequesterIds);
    if (!control) return;
    voiceChannelId = snapshot.voiceChannelId;
  } else {
    // セッションが無い場合は play と同じ前提 (チャンネル制限・VC参加) を確認する。
    if (
      config.allowedChannelIds.length > 0 &&
      !config.allowedChannelIds.includes(interaction.channelId)
    ) {
      await replyEphemeral(interaction, 'このチャンネルでは `/music` を利用できません。');
      return;
    }
    const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    const voiceChannel = member?.voice.channel ?? null;
    if (!voiceChannel) {
      await replyEphemeral(interaction, '先にボイスチャンネルへ参加してから実行してください。');
      return;
    }
    voiceChannelId = voiceChannel.id;
  }

  await interaction.deferReply();
  const result = await musicSessionManager.requestTracks({
    guildId,
    voiceChannelId,
    textChannelId: interaction.channelId,
    requesterId: interaction.user.id,
    tracks: playlist.tracks.map((track) => ({ ...track, requesterId: interaction.user.id })),
    config: { maxQueueSize: config.maxQueueSize, idleLeaveMs: DEFAULT_IDLE_LEAVE_MS },
    playlistName: playlist.name,
  });
  if (result.status === 'playing') {
    const now = musicSessionManager.snapshot(guildId);
    if (now?.current) {
      const message = await interaction.editReply({
        content: describePlayResult(result),
        embeds: [buildNowPlayingEmbed(now)],
        components: buildMusicControlRows(now),
      });
      await registerPanel(context.client, guildId, {
        channelId: interaction.channelId,
        messageId: message.id,
      });
      return;
    }
  }
  await interaction.editReply(describePlayResult(result));
}

async function executePlaylist(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const action = interaction.options.getString('action', true) as MusicPlaylistAction;
  switch (action) {
    case 'save':
      await executePlaylistSave(context, interaction);
      return;
    case 'load':
      await executePlaylistLoad(context, interaction);
      return;
    case 'list':
      await executePlaylistList(context, interaction);
      return;
    case 'show':
      await executePlaylistShow(context, interaction);
      return;
    case 'delete':
      await executePlaylistDelete(context, interaction);
      return;
    default:
      await replyEphemeral(interaction, '不明な操作です。');
      return;
  }
}

async function executeRecent(
  context: MusicRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const config = await checkEnabled(context, interaction);
  if (!config) return;
  if (!interaction.guildId) return;
  const history = await listRecentMusicHistory(
    context.prisma,
    interaction.guildId,
    MUSIC_HISTORY_DISPLAY_LIMIT,
  );
  if (history.length === 0) {
    await replyEphemeral(interaction, '再生履歴はまだありません。');
    return;
  }
  const lines = history.map(
    (record, index) =>
      `${index + 1}. ${formatTrackLine(record)} ・ <t:${Math.floor(
        record.playedAt.getTime() / 1000,
      )}:R>`,
  );
  const embed = new EmbedBuilder()
    .setTitle('🕘 最近再生した曲')
    .setDescription(lines.join('\n'))
    .setColor(0x5865f2);
  await interaction.reply({ embeds: [embed] });
}

type MusicButtonAction = 'toggle' | 'skip' | 'stop' | 'loop' | 'vol-down' | 'vol-up';

async function handleMusicButton(
  context: MusicRuntimeContext,
  interaction: ButtonInteraction,
): Promise<void> {
  if (!interaction.customId.startsWith(MUSIC_BUTTON_PREFIX)) return;
  if (!interaction.guild || !interaction.guildId) return;
  const action = interaction.customId.slice(MUSIC_BUTTON_PREFIX.length) as MusicButtonAction;
  if (!['toggle', 'skip', 'stop', 'loop', 'vol-down', 'vol-up'].includes(action)) return;

  const config = normalizeMusicConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, 'このサーバーでは音楽再生が無効化されています。');
    return;
  }

  const guildId = interaction.guildId;
  const snapshot = musicSessionManager.snapshot(guildId);
  if (!snapshot || !snapshot.current) {
    // 再生が終わっているパネルは無効化して閉じる。
    await interaction
      .update({
        embeds: [
          buildNowPlayingEmbed(
            snapshot ?? {
              voiceChannelId: '',
              textChannelId: '',
              current: null,
              upcoming: [],
              loopMode: 'off',
              paused: false,
              volume: 100,
              positionMs: null,
            },
          ),
        ],
        components: buildDisabledRows(),
      })
      .catch(() => undefined);
    panelByGuild.delete(guildId);
    return;
  }

  // 最新パネル以外 (古いパネル) のボタンは無効化して閉じる。
  const latest = panelByGuild.get(guildId);
  if (latest && latest.messageId !== interaction.message.id) {
    await interaction.update({ components: buildDisabledRows() }).catch(() => undefined);
    return;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  const check = checkMusicControl({
    djRoleIds: config.djRoleIds,
    userId: interaction.user.id,
    memberRoleIds: member ? [...member.roles.cache.keys()] : [],
    memberVoiceChannelId: member?.voice.channelId ?? null,
    sessionVoiceChannelId: snapshot.voiceChannelId,
    requesterIds: currentRequesterIds(snapshot),
  });
  if (!check.allowed) {
    await replyEphemeral(interaction, describeControlDenial(check));
    return;
  }

  switch (action) {
    case 'toggle':
      if (snapshot.paused) await musicSessionManager.resume(guildId);
      else await musicSessionManager.pause(guildId);
      break;
    case 'skip':
      await musicSessionManager.skip(guildId);
      break;
    case 'stop':
      await musicSessionManager.stopPlayback(guildId);
      break;
    case 'loop':
      musicSessionManager.setLoopMode(guildId, NEXT_LOOP_MODE[snapshot.loopMode]);
      break;
    case 'vol-down':
      await musicSessionManager.setVolume(guildId, Math.max(0, snapshot.volume - 10));
      break;
    case 'vol-up':
      await musicSessionManager.setVolume(guildId, Math.min(100, snapshot.volume + 10));
      break;
  }

  const updated = musicSessionManager.snapshot(guildId);
  if (!updated || !updated.current) {
    await interaction
      .update({
        embeds: [buildNowPlayingEmbed(updated ?? snapshot)],
        components: buildDisabledRows(),
      })
      .catch(() => undefined);
    panelByGuild.delete(guildId);
    return;
  }
  panelByGuild.set(guildId, {
    channelId: interaction.channelId,
    messageId: interaction.message.id,
  });
  await interaction
    .update({
      embeds: [buildNowPlayingEmbed(updated)],
      components: buildMusicControlRows(updated),
    })
    .catch(() => undefined);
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
    ensurePanelRuntime(context);
    ensureLibraryRuntime(context);
    return [
      {
        definition: musicManifest.commands[0]!,
        async execute(interaction) {
          const subcommand = interaction.options.getSubcommand();
          switch (subcommand) {
            case 'play':
              await executePlay(context, interaction);
              return;
            case 'queue':
              await executeQueue(context, interaction);
              return;
            case 'leave':
              await executeLeave(context, interaction);
              return;
            case 'skip':
              await executeSkip(context, interaction);
              return;
            case 'pause':
              await executePause(context, interaction);
              return;
            case 'resume':
              await executeResume(context, interaction);
              return;
            case 'stop':
              await executeStop(context, interaction);
              return;
            case 'nowplaying':
              await executeNowPlaying(context, interaction);
              return;
            case 'loop':
              await executeLoop(context, interaction);
              return;
            case 'shuffle':
              await executeShuffle(context, interaction);
              return;
            case 'volume':
              await executeVolume(context, interaction);
              return;
            case 'seek':
              await executeSeek(context, interaction);
              return;
            case 'remove':
              await executeRemove(context, interaction);
              return;
            case 'clear':
              await executeClear(context, interaction);
              return;
            case 'playlist':
              await executePlaylist(context, interaction);
              return;
            case 'recent':
              await executeRecent(context, interaction);
              return;
            default:
              await interaction.reply({
                content: '不明な操作です。',
                flags: MessageFlags.Ephemeral,
              });
              return;
          }
        },
      } as CommandHandler<ChatInputCommandInteraction>,
    ];
  },
  provideEvents(context) {
    ensurePanelRuntime(context);
    ensureLibraryRuntime(context);
    return [
      {
        event: 'voiceStateUpdate',
        async handler(_ctx, ...args) {
          await handleVoiceStateUpdate(context, args[0] as VoiceState, args[1] as VoiceState);
        },
      },
      {
        event: 'interactionCreate',
        async handler(_ctx, ...args) {
          const interaction = args[0] as ButtonInteraction;
          if (!interaction?.isButton?.()) return;
          await handleMusicButton(context, interaction);
        },
      },
    ];
  },
});
