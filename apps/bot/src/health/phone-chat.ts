import { DiscordAPIError, type Client, type Message } from 'discord.js';

/**
 * スマホチャット中継の Bot 内部 API (Herta #1291) 用ロジック。
 * 呼び出し元は apps/api の phone-chat-relay で、health/server.ts の
 * /internal/guilds/:guildId/phone-chat/messages から Bearer 認証
 * (BOT_INTERNAL_API_SECRET) 経由で呼ばれる。
 *
 * 履歴は都度 Discord から取得し、Bot 側にも DB 保存・キャッシュは
 * 置かない (設計 CHAT-B-DESIGN 前提2)。編集・削除は次回取得で
 * 自然に反映される。
 */

export interface PhoneChatAttachmentItem {
  name: string;
  contentType: string | null;
}

export interface PhoneChatMessageItem {
  id: string;
  authorName: string;
  authorAvatarUrl: string;
  authorIsBot: boolean;
  webhook: boolean;
  content: string;
  createdAt: string;
  editedAt: string | null;
  attachments: PhoneChatAttachmentItem[];
}

export interface PhoneChatThreadMessages {
  thread: { id: string; name: string };
  messages: PhoneChatMessageItem[];
}

export type PhoneChatFetchErrorCode =
  'guild_not_found' | 'thread_not_found' | 'rate_limited' | 'unavailable';

export class PhoneChatFetchError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: PhoneChatFetchErrorCode,
  ) {
    super(message);
    this.name = 'PhoneChatFetchError';
  }
}

export const PHONE_CHAT_MAX_MESSAGES = 50;

/** discord.js の Message から DTO へ写像するための構造的な最小形 (テスト用に切り出す) */
export interface PhoneChatRawMessage {
  id: string;
  content: string;
  createdAt: Date;
  editedAt: Date | null;
  webhookId: string | null;
  author: {
    username: string;
    displayName: string | null;
    bot: boolean;
    avatarUrl: string;
  };
  memberDisplayName: string | null;
  attachments: Array<{ name: string; contentType: string | null }>;
}

/**
 * DTO への写像。表示名はサーバーニックネーム優先、無ければグローバル
 * 表示名、それも無ければユーザー名 (設計 §12 の推奨どおり)。
 * 並びは discord.js の取得順 (新しい順) を反転して古い順にする。
 */
export function toPhoneChatMessageItems(
  rawMessages: PhoneChatRawMessage[],
): PhoneChatMessageItem[] {
  return [...rawMessages].reverse().map((raw) => ({
    id: raw.id,
    authorName: raw.memberDisplayName ?? raw.author.displayName ?? raw.author.username,
    authorAvatarUrl: raw.author.avatarUrl,
    authorIsBot: raw.author.bot,
    webhook: raw.webhookId !== null,
    content: raw.content,
    createdAt: raw.createdAt.toISOString(),
    editedAt: raw.editedAt ? raw.editedAt.toISOString() : null,
    attachments: raw.attachments.map((attachment) => ({
      name: attachment.name,
      contentType: attachment.contentType,
    })),
  }));
}

function toRawMessage(message: Message): PhoneChatRawMessage {
  return {
    id: message.id,
    content: message.content,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
    webhookId: message.webhookId,
    author: {
      username: message.author.username,
      displayName: message.author.displayName,
      bot: message.author.bot,
      avatarUrl: message.author.displayAvatarURL(),
    },
    memberDisplayName: message.member?.displayName ?? null,
    attachments: [...message.attachments.values()].map((attachment) => ({
      name: attachment.name,
      contentType: attachment.contentType,
    })),
  };
}

function mapDiscordError(error: unknown): PhoneChatFetchError {
  if (error instanceof DiscordAPIError) {
    // 10003: Unknown Channel / 10008: Unknown Message (対象が消えている)
    if (error.code === 10003 || error.code === 10008) {
      return new PhoneChatFetchError('対象スレッドが見つかりません', 404, 'thread_not_found');
    }
    if (error.status === 429) {
      return new PhoneChatFetchError('Discord API のレート制限中です', 429, 'rate_limited');
    }
  }
  return new PhoneChatFetchError('Discord からの取得に失敗しました', 503, 'unavailable');
}

/**
 * 対象スレッドの最新メッセージを都度取得する。guild が Bot の
 * キャッシュに無い場合は null (route 側で guild_not_found に写像)。
 * スレッドが引けない・別 guild のスレッド・スレッドでない場合は
 * thread_not_found。アーカイブ済みスレッドでも channels.fetch で
 * 解決できればそのまま読む。
 */
export async function fetchPhoneChatThreadMessages(
  client: Client,
  guildId: string,
  threadId: string,
  limit: number,
  after?: string,
): Promise<PhoneChatThreadMessages | null> {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;

  const normalizedLimit = Math.max(1, Math.min(PHONE_CHAT_MAX_MESSAGES, Math.trunc(limit) || 1));

  let channel: Awaited<ReturnType<Client['channels']['fetch']>>;
  try {
    channel = await client.channels.fetch(threadId);
  } catch (error) {
    throw mapDiscordError(error);
  }
  if (!channel || !channel.isThread() || channel.guildId !== guildId) {
    throw new PhoneChatFetchError('対象スレッドが見つかりません', 404, 'thread_not_found');
  }

  let fetched: Awaited<ReturnType<typeof channel.messages.fetch>>;
  try {
    fetched = await channel.messages.fetch({
      limit: normalizedLimit,
      ...(after ? { after } : {}),
    });
  } catch (error) {
    throw mapDiscordError(error);
  }

  return {
    thread: { id: channel.id, name: channel.name },
    messages: toPhoneChatMessageItems([...fetched.values()].map(toRawMessage)),
  };
}
