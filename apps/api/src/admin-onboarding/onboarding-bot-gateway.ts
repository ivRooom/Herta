import {
  channelNotSendableError,
  guildNotFoundError,
  unavailableError,
  validationError,
} from './onboarding-admin.errors';

/**
 * apps/api から Bot プロセスへ届くための内部 API クライアント。
 * Bot 連携方式は既存の内部 API の流儀に従う: Bot の health サーバー
 * (BOT_HEALTH_URL) の /internal/guilds/:guildId/onboarding/* を
 * BOT_INTERNAL_API_SECRET の Bearer で呼ぶ (Studio / Worker と同じ)。
 * env が未設定の間は Bot が必要なエンドポイントだけが 503
 * welcome_admin_unavailable になり、config の取得・更新 (DB のみ)
 * には影響しない。
 */
export const BOT_HEALTH_URL_ENV = 'BOT_HEALTH_URL';
export const BOT_INTERNAL_API_SECRET_ENV = 'BOT_INTERNAL_API_SECRET';

export interface OnboardingChannelItem {
  id: string;
  name: string;
}

export interface OnboardingTestSendResult {
  messageId: string;
  channelId: string;
  cardAttached: boolean;
}

export interface OnboardingBotGateway {
  listChannels(guildId: string): Promise<OnboardingChannelItem[]>;
  testSend(
    guildId: string,
    channelId: string,
    requestId: string,
  ): Promise<OnboardingTestSendResult>;
}

export interface OnboardingBotGatewayConfig {
  baseUrl: string | undefined;
  secret: string | undefined;
  fetchFn?: typeof fetch;
}

export class FetchOnboardingBotGateway implements OnboardingBotGateway {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: OnboardingBotGatewayConfig) {
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async listChannels(guildId: string): Promise<OnboardingChannelItem[]> {
    const body = await this.request(guildId, 'channels', { method: 'GET' });
    const items = (body as { items?: unknown }).items;
    if (!Array.isArray(items)) throw unavailableError();
    const channels: OnboardingChannelItem[] = [];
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
    channelId: string,
    requestId: string,
  ): Promise<OnboardingTestSendResult> {
    const body = await this.request(guildId, 'test-send', {
      method: 'POST',
      body: JSON.stringify({ channelId, requestId }),
    });
    const result = (body as { result?: unknown }).result;
    if (
      typeof result === 'object' &&
      result !== null &&
      typeof (result as { messageId?: unknown }).messageId === 'string' &&
      typeof (result as { channelId?: unknown }).channelId === 'string'
    ) {
      const record = result as { messageId: string; channelId: string; cardAttached?: unknown };
      return {
        messageId: record.messageId,
        channelId: record.channelId,
        cardAttached: record.cardAttached === true,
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

    // BOT_HEALTH_URL は http://bot:3000/healthz のようにパスを含む
    // ため、文字列連結ではなく URL として解釈し pathname を内部
    // ルートへ差し替える (Studio の bot-guild-options /
    // birthday-manual-delivery と同じ方式)。origin のみの URL でも
    // そのまま動く。
    let url: URL;
    try {
      url = new URL(baseUrl);
    } catch {
      throw unavailableError();
    }
    url.pathname = `/internal/guilds/${guildId}/onboarding/${route}`;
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
    if (status === 'plugin_not_enabled') {
      throw validationError('Onboarding プラグインが有効化されていません');
    }
    if (status === 'channel_conflict') {
      throw validationError('requestId が別のチャンネルで使用されています');
    }
    throw unavailableError();
  }
}
