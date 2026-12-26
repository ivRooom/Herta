import {
  channelConflictError,
  channelNotSendableError,
  guildNotFoundError,
  unavailableError,
} from './daily-bonus-admin.errors';

/**
 * apps/api から Bot プロセスへ届くための内部 API クライアント。
 * welcome (onboarding-bot-gateway.ts) と同じ Bot 連携方式:
 * Bot の health サーバー (BOT_HEALTH_URL) の
 * /internal/guilds/:guildId/daily-bonus/* を BOT_INTERNAL_API_SECRET
 * の Bearer で呼ぶ。env が未設定の間は 503
 * daily_bonus_admin_unavailable になる (fail-closed)。
 */
export const BOT_HEALTH_URL_ENV = 'BOT_HEALTH_URL';
export const BOT_INTERNAL_API_SECRET_ENV = 'BOT_INTERNAL_API_SECRET';

export interface DailyBonusChannelItem {
  id: string;
  name: string;
}

export interface DailyBonusTestDesign {
  designId: string;
  theme: 'herta' | 'cyrene';
  characterMediaId?: string | null;
  characterMimeType?: string | null;
  characterByteSize?: number | null;
  focalX?: number;
  focalY?: number;
}

export interface DailyBonusTestSendResult {
  messageId: string;
  channelId: string;
  characterAttached: boolean;
}

export interface DailyBonusBotGateway {
  listChannels(guildId: string): Promise<DailyBonusChannelItem[]>;
  testSend(
    guildId: string,
    input: { channelId: string; design: DailyBonusTestDesign; requestId: string },
  ): Promise<DailyBonusTestSendResult>;
}

export interface DailyBonusBotGatewayConfig {
  baseUrl: string | undefined;
  secret: string | undefined;
  fetchFn?: typeof fetch;
}

export class FetchDailyBonusBotGateway implements DailyBonusBotGateway {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: DailyBonusBotGatewayConfig) {
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async listChannels(guildId: string): Promise<DailyBonusChannelItem[]> {
    const body = await this.request(guildId, 'channels', { method: 'GET' });
    const items = (body as { items?: unknown }).items;
    if (!Array.isArray(items)) throw unavailableError();
    const channels: DailyBonusChannelItem[] = [];
    for (const item of items) {
      if (
        typeof item === 'object' &&
        item !== null &&
        typeof (item as { id?: unknown }).id === 'string' &&
        typeof (item as { name?: unknown }).name === 'string'
      ) {
        const record = item as { id: string; name: string };
        channels.push({ id: record.id, name: record.name });
      }
    }
    return channels;
  }

  async testSend(
    guildId: string,
    input: { channelId: string; design: DailyBonusTestDesign; requestId: string },
  ): Promise<DailyBonusTestSendResult> {
    const body = await this.request(guildId, 'test-send', {
      method: 'POST',
      body: JSON.stringify({
        channelId: input.channelId,
        design: input.design,
        requestId: input.requestId,
      }),
    });
    const result = (body as { result?: unknown }).result;
    if (
      typeof result === 'object' &&
      result !== null &&
      typeof (result as { messageId?: unknown }).messageId === 'string' &&
      typeof (result as { channelId?: unknown }).channelId === 'string'
    ) {
      const record = result as {
        messageId: string;
        channelId: string;
        characterAttached?: unknown;
      };
      return {
        messageId: record.messageId,
        channelId: record.channelId,
        characterAttached: record.characterAttached === true,
      };
    }
    throw unavailableError();
  }

  private async request(
    guildId: string,
    route: 'channels' | 'test-send',
    init: { method: 'GET' | 'POST'; body?: string },
  ): Promise<Record<string, unknown>> {
    const baseUrl = this.config.baseUrl?.trim();
    const secret = this.config.secret?.trim();
    if (!baseUrl || !secret) throw unavailableError();

    // BOT_HEALTH_URL はパスを含むため URL として解釈し pathname を
    // 内部ルートへ差し替える (welcome gateway と同じ方式)。
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw unavailableError();
    }
    url.pathname = `/internal/guilds/${guildId}/daily-bonus/${route}`;
    url.search = '';
    url.hash = '';

    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${secret}`,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(init.body ? { body: init.body } : {}),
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
    const status = (body as { status?: unknown } | null)?.status;

    if (response.ok) {
      return (body ?? {}) as Record<string, unknown>;
    }
    if (response.status === 404 || status === 'guild_not_found') throw guildNotFoundError();
    if (status === 'channel_not_sendable') {
      throw channelNotSendableError('Bot がこのチャンネルへ投稿できません');
    }
    if (status === 'channel_conflict') {
      throw channelConflictError('requestId が別のチャンネルで使用されています');
    }
    throw unavailableError();
  }
}
