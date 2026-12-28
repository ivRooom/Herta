import {
  guildNotFoundError,
  threadNotFoundError,
  unavailableError,
} from './phone-chat-relay.errors';

/**
 * apps/api から Bot プロセスへ届くための内部 API クライアント。
 * 既存の内部 API の流儀に従う: Bot の health サーバー (BOT_HEALTH_URL) の
 * /internal/guilds/:guildId/phone-chat/messages を
 * BOT_INTERNAL_API_SECRET の Bearer で呼ぶ (onboarding-bot-gateway と同型)。
 * env が未設定の間はこの中継エンドポイントだけが 503
 * phone_chat_unavailable になる fail-closed。
 */
export const BOT_HEALTH_URL_ENV = 'BOT_HEALTH_URL';
export const BOT_INTERNAL_API_SECRET_ENV = 'BOT_INTERNAL_API_SECRET';

export interface PhoneChatAttachment {
  name: string;
  contentType: string | null;
}

export interface PhoneChatMessage {
  id: string;
  authorName: string;
  authorAvatarUrl: string;
  authorIsBot: boolean;
  webhook: boolean;
  content: string;
  createdAt: string;
  editedAt: string | null;
  attachments: PhoneChatAttachment[];
}

export interface PhoneChatThreadMessages {
  thread: { id: string; name: string };
  messages: PhoneChatMessage[];
}

export interface PhoneChatBotGateway {
  fetchMessages(
    guildId: string,
    threadId: string,
    limit: number,
    after?: string,
  ): Promise<PhoneChatThreadMessages>;
}

export interface PhoneChatBotGatewayConfig {
  baseUrl: string | undefined;
  secret: string | undefined;
  fetchFn?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toPhoneChatMessage(value: unknown): PhoneChatMessage | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== 'string' ||
    typeof value.authorName !== 'string' ||
    typeof value.authorAvatarUrl !== 'string' ||
    typeof value.content !== 'string' ||
    typeof value.createdAt !== 'string'
  ) {
    return null;
  }
  const attachments: PhoneChatAttachment[] = [];
  if (Array.isArray(value.attachments)) {
    for (const attachment of value.attachments) {
      if (isRecord(attachment) && typeof attachment.name === 'string') {
        attachments.push({
          name: attachment.name,
          contentType: typeof attachment.contentType === 'string' ? attachment.contentType : null,
        });
      }
    }
  }
  return {
    id: value.id,
    authorName: value.authorName,
    authorAvatarUrl: value.authorAvatarUrl,
    authorIsBot: value.authorIsBot === true,
    webhook: value.webhook === true,
    content: value.content,
    createdAt: value.createdAt,
    editedAt: typeof value.editedAt === 'string' ? value.editedAt : null,
    attachments,
  };
}

export class FetchPhoneChatBotGateway implements PhoneChatBotGateway {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: PhoneChatBotGatewayConfig) {
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async fetchMessages(
    guildId: string,
    threadId: string,
    limit: number,
    after?: string,
  ): Promise<PhoneChatThreadMessages> {
    const baseUrl = this.config.baseUrl?.trim();
    const secret = this.config.secret?.trim();
    if (!baseUrl || !secret) throw unavailableError();

    // BOT_HEALTH_URL は http://bot:3000/healthz のようにパスを含む
    // ため、文字列連結ではなく URL として解釈し pathname を内部
    // ルートへ差し替える (onboarding-bot-gateway と同じ方式)。
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw unavailableError();
    }
    url.pathname = `/internal/guilds/${guildId}/phone-chat/messages`;
    url.search = '';
    url.hash = '';
    url.searchParams.set('threadId', threadId);
    url.searchParams.set('limit', String(limit));
    if (after) url.searchParams.set('after', after);

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw unavailableError();
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const status = isRecord(body) ? body.status : undefined;

    if (response.ok) {
      if (!isRecord(body) || !isRecord(body.thread) || !Array.isArray(body.messages)) {
        throw unavailableError();
      }
      const threadIdValue = body.thread.id;
      const threadName = body.thread.name;
      if (typeof threadIdValue !== 'string' || typeof threadName !== 'string') {
        throw unavailableError();
      }
      const messages: PhoneChatMessage[] = [];
      for (const item of body.messages) {
        const message = toPhoneChatMessage(item);
        if (!message) throw unavailableError();
        messages.push(message);
      }
      return { thread: { id: threadIdValue, name: threadName }, messages };
    }
    if (status === 'guild_not_found') throw guildNotFoundError();
    if (status === 'thread_not_found') throw threadNotFoundError();
    if (response.status === 404) throw guildNotFoundError();
    throw unavailableError();
  }
}
