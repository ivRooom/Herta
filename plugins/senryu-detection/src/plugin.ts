import { definePlugin } from '@herta/plugin-sdk';
import type { PluginEventHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import {
  isChannelAllowed,
  normalizeSenryuDetectionConfig,
  type SenryuDetectionConfig,
} from './config.js';
import {
  DEFAULT_PATTERNS,
  TANKA_PATTERN,
  detectVerse,
  type DetectionResult,
  type VerseDetection,
} from './detect.js';
import { senryuDetectionManifest } from './manifest.js';
import { defaultSeasonWordDetector } from './season-words.js';

export const DELETE_BUTTON_CUSTOM_ID_PREFIX = 'senryu-detection:delete:';
const EPHEMERAL_FLAG = 64;
const MANAGE_MESSAGES_PERMISSION = 8192n;
/** 処理済みメッセージIDの保持上限 (設計書 §6。プロセス内メモリのみ、永続化しない) */
export const MAX_PROCESSED_MESSAGE_IDS = 1000;

export interface DiscordButtonPayload {
  type: 2;
  style: number;
  label: string;
  custom_id: string;
}

export interface DiscordActionRowPayload {
  type: 1;
  components: DiscordButtonPayload[];
}

interface SenryuReplyOptions {
  content: string;
  components: DiscordActionRowPayload[];
  allowedMentions: { parse: [] };
}

interface SenryuMessage {
  id: string;
  guildId: string | null;
  channelId: string;
  content: string;
  webhookId?: string | null;
  system?: boolean;
  author: { id: string; bot: boolean };
  reply(options: SenryuReplyOptions): Promise<unknown>;
}

interface SenryuInteractionReplyOptions {
  content: string;
  flags?: number;
  allowedMentions: { parse: [] };
}

interface SenryuComponentInteraction {
  guildId: string | null;
  customId?: string;
  user: { id: string };
  memberPermissions?: { has(permission: bigint): boolean } | null;
  member?: { permissions?: { has(permission: bigint): boolean } | null } | null;
  message: { delete(): Promise<unknown> };
  isButton?(): boolean;
  reply(options: SenryuInteractionReplyOptions): Promise<unknown>;
}

type SenryuRuntimeContext = PluginRuntimeContext<SenryuDetectionConfig, unknown, unknown>;

export interface SenryuDetectionDependencies {
  /**
   * 検出コアの差し替え (テスト用)。既定は config.detectTanka に応じた
   * パターンと内蔵季語判定器を detectVerse へ渡す実装。
   */
  detect?: (text: string) => Promise<DetectionResult>;
  now?: () => number;
}

const processedMessageIds = new Set<string>();
const lastDetectionAtByGuildUser = new Map<string, number>();

/** テスト用にプロセス内状態 (処理済みID・クールダウン) を初期化する */
export function resetSenryuDetectionState(): void {
  processedMessageIds.clear();
  lastDetectionAtByGuildUser.clear();
}

export const senryuDetectionPlugin = definePlugin<SenryuDetectionConfig, unknown, unknown>({
  manifest: senryuDetectionManifest,

  async onEnable(context) {
    context.logger.info('川柳・俳句・短歌検出 Pluginを有効化しました');
  },

  async onDisable(context) {
    context.logger.info('川柳・俳句・短歌検出 Pluginを無効化しました');
  },

  provideEvents() {
    return [
      {
        event: 'messageCreate',
        async handler(context, ...args) {
          await handleSenryuMessage(
            context as SenryuRuntimeContext,
            args[0] as SenryuMessage | undefined,
          );
        },
      },
      {
        event: 'interactionCreate',
        async handler(context, ...args) {
          await handleSenryuComponent(
            context as SenryuRuntimeContext,
            args[0] as SenryuComponentInteraction | undefined,
          );
        },
      },
    ] as PluginEventHandler<SenryuDetectionConfig>[];
  },
});

export async function handleSenryuMessage(
  context: SenryuRuntimeContext,
  message: SenryuMessage | undefined,
  dependencies: SenryuDetectionDependencies = {},
): Promise<void> {
  if (!message || !message.guildId || message.guildId !== context.guildId) return;
  if (message.author.bot || message.webhookId || message.system) return;
  if (!message.content) return;

  const config = normalizeSenryuDetectionConfig(context.config);
  if (!config.enabled) return;
  if (!isChannelAllowed(config, message.channelId)) return;

  // 同一メッセージの再配信・再接続でも二重に返信しない (設計書 §6)
  if (!rememberProcessedMessageId(message.id)) return;

  // 短歌 (31音) は config.detectTanka が有効な Guild でのみパターンへ加える
  // (S3 で実効化、Issue #1217)。季語判定は内蔵リストの判定器を常時渡し、
  // 結果は文案の推定表示 (俳句っぽい/川柳っぽい) に使う。
  const detect =
    dependencies.detect ??
    ((text: string) =>
      detectVerse(text, {
        patterns: config.detectTanka ? [...DEFAULT_PATTERNS, TANKA_PATTERN] : DEFAULT_PATTERNS,
        seasonWordDetector: defaultSeasonWordDetector,
      }));
  const result = await detect(message.content);
  if (!result.matched) {
    // 解析基盤 (辞書ロード・トークナイズ) の失敗は無言で握りつぶさず、
    // 障害として観測できるよう warn を残す (検出しない fail-soft は維持)。
    if (result.reason === 'analyzer-error') {
      context.logger.warn({ guildId: context.guildId }, '川柳・俳句検出の形態素解析に失敗しました');
    }
    return;
  }

  const now = dependencies.now ?? Date.now;
  const cooldownKey = `${context.guildId}:${message.author.id}`;
  const claimedAt = now();
  const lastDetectionAt = lastDetectionAtByGuildUser.get(cooldownKey);
  if (
    config.cooldownSeconds > 0 &&
    lastDetectionAt !== undefined &&
    claimedAt - lastDetectionAt < config.cooldownSeconds * 1000
  ) {
    return;
  }
  // クールダウンは reply の完了を待たず、この時点で同期的に claim する。
  // 同一ユーザーのメッセージが並行に処理されても、後続は上のチェックで
  // 弾かれて二重返信にならない。代償として、reply に失敗した場合でも
  // クールダウンは消費される (その旨は plugin.test.ts で明示している)。
  lastDetectionAtByGuildUser.set(cooldownKey, claimedAt);

  try {
    await message.reply({
      content: buildDetectionContent(result.detection),
      components: [buildDeleteButtonRow(message.author.id)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の返信に失敗しました',
    );
  }
}

export async function handleSenryuComponent(
  context: SenryuRuntimeContext,
  interaction: SenryuComponentInteraction | undefined,
): Promise<void> {
  if (!interaction?.isButton?.() || !interaction.customId) return;
  const originalAuthorId = parseDeleteButtonCustomId(interaction.customId);
  if (!originalAuthorId) return;
  if (!interaction.guildId || interaction.guildId !== context.guildId) return;

  const config = normalizeSenryuDetectionConfig(context.config);
  if (!config.enabled) {
    await replyEphemeral(interaction, '川柳・俳句・短歌検出 Pluginは現在無効です。');
    return;
  }

  if (!canDeleteDetectionForInteraction(interaction, originalAuthorId)) {
    await replyEphemeral(
      interaction,
      'この検出を削除できるのは投稿者本人かメッセージ管理権限者だけです。',
    );
    return;
  }

  try {
    await interaction.message.delete();
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId },
      '川柳・俳句検出の削除に失敗しました',
    );
    await replyEphemeral(interaction, '検出の削除に失敗しました。');
  }
}

/**
 * 検出返信の本文 (設計書 §4、Issue #1217 で文案確定)。
 * 31 音形は「短歌っぽい」、17 音形は季語の有無で「俳句っぽい」/
 * 「川柳っぽい」と推定表示する (厳密な区別ではない)。
 */
export function buildDetectionContent(detection: VerseDetection): string {
  const phrases = detection.phrases.map((phrase) => phrase.text).join('／');
  return `${detectionHeadline(detection)}\n${phrases}`;
}

function detectionHeadline(detection: VerseDetection): string {
  if (detection.kind === 'tanka') {
    return '短歌っぽいのを検出しました！';
  }
  if (detection.seasonWords.length > 0) {
    return '俳句っぽいのを検出しました！';
  }
  return '川柳っぽいのを検出しました！';
}

export function buildDeleteButtonRow(originalAuthorId: string): DiscordActionRowPayload {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 4,
        label: '削除',
        custom_id: `${DELETE_BUTTON_CUSTOM_ID_PREFIX}${originalAuthorId}`,
      },
    ],
  };
}

/** customId から元投稿者のIDを取り出す。形式が違えば null */
export function parseDeleteButtonCustomId(customId: string): string | null {
  if (!customId.startsWith(DELETE_BUTTON_CUSTOM_ID_PREFIX)) return null;
  const authorId = customId.slice(DELETE_BUTTON_CUSTOM_ID_PREFIX.length);
  return /^\d{1,20}$/.test(authorId) ? authorId : null;
}

/** 検出返信を削除できるのは元投稿者本人かメッセージ管理権限者だけ (x-embed と同じ権限モデル) */
export function canDeleteDetection(input: {
  requesterId: string;
  originalAuthorId: string;
  canManageMessages: boolean;
}): boolean {
  return input.requesterId === input.originalAuthorId || input.canManageMessages;
}

function canDeleteDetectionForInteraction(
  interaction: SenryuComponentInteraction,
  originalAuthorId: string,
): boolean {
  const canManageMessages =
    interaction.memberPermissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    interaction.member?.permissions?.has(MANAGE_MESSAGES_PERMISSION) ??
    false;
  return canDeleteDetection({
    requesterId: interaction.user.id,
    originalAuthorId,
    canManageMessages,
  });
}

function rememberProcessedMessageId(messageId: string): boolean {
  if (processedMessageIds.has(messageId)) return false;
  processedMessageIds.add(messageId);
  if (processedMessageIds.size > MAX_PROCESSED_MESSAGE_IDS) {
    const oldest = processedMessageIds.values().next().value;
    if (oldest !== undefined) processedMessageIds.delete(oldest);
  }
  return true;
}

async function replyEphemeral(
  interaction: SenryuComponentInteraction,
  content: string,
): Promise<void> {
  try {
    await interaction.reply({ content, flags: EPHEMERAL_FLAG, allowedMentions: { parse: [] } });
  } catch {
    // 応答失敗は握りつぶす (Bot側の共通ハンドラが後段で処理する)
  }
}

export default senryuDetectionPlugin;
