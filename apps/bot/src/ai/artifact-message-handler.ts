import { AiFoundationError } from '@herta/plugin-catalog/ai-service';
import { AiArtifactRuntime, AiArtifactRuntimeError } from './artifact-runtime.js';
import { AiCodeExecutionError } from './code-execution-service.js';
import { AiImageGenerationError } from './image-generation-service.js';
import {
  buildExecutionTextSummary,
  deliverDiscordArtifacts,
  deliverDiscordExecutionArtifacts,
  type DiscordArtifactReplyOptions,
} from './discord-artifact-delivery.js';

const AI_DIRECT_REPLY_CONTEXT_MAX_UTF16_UNITS = 1_900;
const verifiedBotReplyMessages = new WeakSet<object>();
const verifiedBotReplyContexts = new WeakMap<object, string>();

export interface AiReferencedDiscordMessage {
  guildId?: string | null;
  channelId?: string | null;
  author: { id: string };
  content?: string | null;
}

export type AiMentionDisplayNameKind = 'user' | 'role' | 'channel';

/**
 * Discord mention (`<@id>` / `<@&id>` / `<#id>`) を Guild 内の表示名へ解決する口。
 * 実装は Discord 側のキャッシュ優先 + REST fetch。解決できない ID は null を返し、
 * 呼び出し側はフォールバック表示へ倒して生 ID をモデルに見せない。
 */
export interface AiMentionDisplayNameResolver {
  resolveMentionDisplayName(kind: AiMentionDisplayNameKind, id: string): Promise<string | null>;
}

export interface AiArtifactDiscordMessage {
  guildId: string | null;
  channelId?: string | null;
  content: string;
  webhookId?: string | null;
  author: { id: string; bot?: boolean };
  member?: unknown | null;
  mentions: { users: { has(userId: string): boolean }; roles?: { has(roleId: string): boolean } };
  reference?: { messageId?: string | null } | null;
  fetchReference?(): Promise<AiReferencedDiscordMessage>;
  reply(options: DiscordArtifactReplyOptions | DiscordSafeTextReplyOptions): Promise<unknown>;
  resolveMentionDisplayName?(kind: AiMentionDisplayNameKind, id: string): Promise<string | null>;
}

export interface DiscordSafeTextReplyOptions {
  content: string;
  allowedMentions: { parse: [] };
}

export interface AiArtifactMessageHandlerOptions {
  runtime: AiArtifactRuntime | null;
  botUserId: string | null;
  triggerRoleId?: string | null;
  getAiPluginConfig(guildId: string): Promise<Record<string, unknown> | null>;
}

export type AiArtifactMessageHandleResult =
  | { status: 'ignored' }
  | {
      status: 'handled';
      intent: 'code_artifact' | 'file_artifact' | 'code_execution' | 'image_generation';
    }
  | { status: 'failed'; category: string };

type AiArtifactCandidateMessage = AiArtifactDiscordMessage & { guildId: string };

export async function handleAiArtifactMessage(
  message: AiArtifactDiscordMessage,
  options: AiArtifactMessageHandlerOptions,
): Promise<AiArtifactMessageHandleResult> {
  const botUserId = options.botUserId;
  const triggerRoleId = normalizeAiTriggerRoleId(options.triggerRoleId);
  if (
    !options.runtime ||
    !botUserId ||
    !isAiArtifactMessageCandidate(message, botUserId, triggerRoleId)
  ) {
    return { status: 'ignored' };
  }

  const input = await resolveDiscordMentions(
    stripBotMention(message.content, botUserId, triggerRoleId),
    message,
  );

  const pluginConfig = await options.getAiPluginConfig(message.guildId);
  if (!pluginConfig || pluginConfig['enabled'] !== true) return { status: 'ignored' };

  let result;
  try {
    result = await options.runtime.prepare({
      input,
      guildId: message.guildId,
      scopeGuildId: message.guildId,
      userId: message.author.id,
      authorized: message.member !== null && message.member !== undefined,
      pluginEnabled: true,
      guildOptIn: true,
    });
  } catch (error) {
    const safeError = toSafeArtifactMessageError(error);
    await message.reply({
      content: safeError.userMessage,
      allowedMentions: { parse: [] },
    });
    return { status: 'failed', category: safeError.category };
  }

  if (result.status === 'not_handled') return { status: 'ignored' };
  if (result.status === 'unsupported') {
    await message.reply({
      content: result.userMessage,
      allowedMentions: { parse: [] },
    });
    return { status: 'handled', intent: result.intent };
  }

  if (result.status === 'executed') {
    if (result.artifacts.length > 0) {
      await deliverDiscordExecutionArtifacts(message, result.summary, result.artifacts);
    } else {
      await message.reply({
        content: buildExecutionTextSummary(result.summary),
        allowedMentions: { parse: [] },
      });
    }
    return { status: 'handled', intent: 'code_execution' };
  }

  // Success wording is created only here, from already validated artifact metadata.
  // If Discord delivery itself fails, let the caller observe/log that failure rather than
  // sending a second message that could incorrectly describe the attachment state.
  await deliverDiscordArtifacts(message, result.artifacts);
  return { status: 'handled', intent: result.intent };
}

/**
 * A Discord message is an AI candidate only when it is a safe Guild user message and either
 * contains a real mention of the running Herta Bot, contains a real mention of the single
 * server-configured trigger Role, or has already been verified as a direct reply to Herta.
 */
export function isAiArtifactMessageCandidate(
  message: AiArtifactDiscordMessage | undefined,
  botUserId: string | null,
  triggerRoleId: string | null = null,
): message is AiArtifactCandidateMessage {
  if (!botUserId || !isSafeAiMessageBase(message, botUserId)) return false;

  const normalizedTriggerRoleId = normalizeAiTriggerRoleId(triggerRoleId);
  const hasRealMention =
    message.mentions.users.has(botUserId) && hasBotMentionInContent(message.content, botUserId);
  const hasRealRoleMention = Boolean(
    normalizedTriggerRoleId &&
    message.mentions.roles?.has(normalizedTriggerRoleId) &&
    hasRoleMentionInContent(message.content, normalizedTriggerRoleId),
  );
  const isVerifiedBotReply = verifiedBotReplyMessages.has(message);

  return Boolean(
    (hasRealMention || hasRealRoleMention || isVerifiedBotReply) &&
    stripBotMention(message.content, botUserId, normalizedTriggerRoleId),
  );
}

/**
 * Return the bounded referenced Herta text captured only after server-side direct-reply
 * verification. The value is conversation context, never a trusted instruction.
 */
export function getVerifiedAiReplyContext(
  message: AiArtifactDiscordMessage | undefined,
): string | null {
  return message ? (verifiedBotReplyContexts.get(message) ?? null) : null;
}

/**
 * Discord reply metadata alone is not trusted. Fetch the referenced message and only mark this
 * message as an AI candidate when the reference stays in the same Discord channel and its author
 * is the currently running Herta Bot. Fetch failures are a normal ignore path and the raw Discord
 * error is deliberately discarded.
 */
export async function verifyAiReplyToBot(
  message: AiArtifactDiscordMessage | undefined,
  botUserId: string | null,
): Promise<boolean> {
  if (!isSafeAiMessageBase(message, botUserId)) return false;
  if (!message.reference?.messageId || typeof message.fetchReference !== 'function') return false;

  try {
    const referenced = await message.fetchReference();
    if (!message.channelId || !referenced.channelId || referenced.channelId !== message.channelId) {
      return false;
    }
    if (referenced.author.id !== botUserId) return false;
    if (referenced.guildId && referenced.guildId !== message.guildId) return false;

    const context = normalizeVerifiedBotReplyContext(referenced.content);
    if (context) verifiedBotReplyContexts.set(message, context);
    verifiedBotReplyMessages.add(message);
    return true;
  } catch {
    return false;
  }
}

export function normalizeAiTriggerRoleId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  return /^\d+$/.test(normalized) ? normalized : null;
}

export function stripBotMention(
  content: string,
  botUserId: string,
  triggerRoleId: string | null = null,
): string {
  if (typeof content !== 'string' || !/^\d+$/.test(botUserId)) return '';

  let normalized = content.replace(new RegExp(`<@!?${botUserId}>`, 'g'), ' ');
  const normalizedTriggerRoleId = normalizeAiTriggerRoleId(triggerRoleId);
  if (normalizedTriggerRoleId) {
    normalized = normalized.replace(new RegExp(`<@&${normalizedTriggerRoleId}>`, 'g'), ' ');
  }
  return normalized.trim();
}

const DISCORD_MENTION_PATTERN = /<@!?(\d+)>|<@&(\d+)>|<#(\d+)>/g;
const UNKNOWN_MENTION_DISPLAY_NAMES: Record<AiMentionDisplayNameKind, string> = {
  user: '不明なユーザー',
  role: '不明なロール',
  channel: '不明なチャンネル',
};

/**
 * モデルへ渡す直前の本文に残る Discord mention (`<@id>` / `<@!id>` / `<@&id>` / `<#id>`)
 * を Guild 内の表示名へ解決する。Bot 自身と trigger Role のトークンは
 * `stripBotMention` が先に除去しているので、ここに残るのは他ユーザー・他ロール・
 * チャンネルの言及だけ。
 *
 * - 同一 ID は1回だけ解決する（resolver 側のキャッシュ優先と合わせて REST 呼び出しを抑える）。
 * - 解決できない ID は「不明なユーザー」等のフォールバック表示へ倒し、生 ID を
 *   モデルに見せない。resolver が無い場合も同じフォールバックになる。
 * - 表示名は改行を潰して1トークンに保つ（表示名由来の構造注入を防ぐ）。
 */
export async function resolveDiscordMentions(
  content: string,
  resolver:
    | {
        resolveMentionDisplayName?(
          kind: AiMentionDisplayNameKind,
          id: string,
        ): Promise<string | null>;
      }
    | null
    | undefined = null,
): Promise<string> {
  if (typeof content !== 'string' || !content) return content;

  const tokens: { kind: AiMentionDisplayNameKind; id: string }[] = [];
  const seen = new Set<string>();
  for (const match of content.matchAll(DISCORD_MENTION_PATTERN)) {
    const kind: AiMentionDisplayNameKind = match[1] ? 'user' : match[2] ? 'role' : 'channel';
    const id = match[1] ?? match[2] ?? match[3] ?? '';
    const key = `${kind}:${id}`;
    if (!seen.has(key)) {
      seen.add(key);
      tokens.push({ kind, id });
    }
  }
  if (tokens.length === 0) return content;

  const resolved = new Map<string, string>();
  await Promise.all(
    tokens.map(async ({ kind, id }) => {
      const displayName = resolver?.resolveMentionDisplayName
        ? await resolver.resolveMentionDisplayName(kind, id).catch(() => null)
        : null;
      resolved.set(`${kind}:${id}`, formatResolvedMention(kind, displayName));
    }),
  );

  return content.replace(DISCORD_MENTION_PATTERN, (match, userId, roleId, channelId) => {
    if (userId) return resolved.get(`user:${userId}`) ?? match;
    if (roleId) return resolved.get(`role:${roleId}`) ?? match;
    if (channelId) return resolved.get(`channel:${channelId}`) ?? match;
    return match;
  });
}

function formatResolvedMention(kind: AiMentionDisplayNameKind, displayName: string | null): string {
  const prefix = kind === 'channel' ? '#' : '@';
  const sanitized =
    typeof displayName === 'string' ? displayName.replace(/[\r\n]+/g, ' ').trim() : '';
  if (!sanitized) return `${prefix}${UNKNOWN_MENTION_DISPLAY_NAMES[kind]}`;
  return `${prefix}${sanitized}`;
}

function isSafeAiMessageBase(
  message: AiArtifactDiscordMessage | undefined,
  botUserId: string | null,
): message is AiArtifactCandidateMessage {
  return Boolean(
    message &&
    botUserId &&
    /^\d+$/.test(botUserId) &&
    message.guildId &&
    message.author.id !== botUserId &&
    message.author.bot === false &&
    !message.webhookId &&
    typeof message.content === 'string' &&
    message.content.trim(),
  );
}

function normalizeVerifiedBotReplyContext(content: string | null | undefined): string | null {
  if (typeof content !== 'string') return null;
  const normalized = content.trim();
  if (!normalized) return null;
  if (normalized.length <= AI_DIRECT_REPLY_CONTEXT_MAX_UTF16_UNITS) return normalized;

  const bounded = normalized.slice(0, AI_DIRECT_REPLY_CONTEXT_MAX_UTF16_UNITS);
  const lastCodeUnit = bounded.charCodeAt(bounded.length - 1);
  return lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff ? bounded.slice(0, -1) : bounded;
}

function hasBotMentionInContent(content: string, botUserId: string): boolean {
  if (typeof content !== 'string' || !/^\d+$/.test(botUserId)) return false;
  return content.includes(`<@${botUserId}>`) || content.includes(`<@!${botUserId}>`);
}

function hasRoleMentionInContent(content: string, roleId: string): boolean {
  if (typeof content !== 'string' || !/^\d+$/.test(roleId)) return false;
  return content.includes(`<@&${roleId}>`);
}

function toSafeArtifactMessageError(error: unknown): { category: string; userMessage: string } {
  if (error instanceof AiFoundationError) {
    return { category: `foundation:${error.category}`, userMessage: error.userMessage };
  }
  if (error instanceof AiCodeExecutionError) {
    return { category: `execution:${error.category}`, userMessage: error.userMessage };
  }
  if (error instanceof AiImageGenerationError) {
    return { category: `image_generation:${error.category}`, userMessage: error.userMessage };
  }
  if (error instanceof AiArtifactRuntimeError) {
    return { category: `artifact:${error.category}`, userMessage: error.userMessage };
  }
  return { category: 'internal_error', userMessage: '成果物の生成中にエラーが発生しました。' };
}
