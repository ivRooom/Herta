import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  SAVED_LINKS_SAVE_PATH,
  buildSavedLinksApiRequest,
  formatSaveLinkMessage,
  resolveSavedLinksApiConfig,
  saveLinkViaBotApi,
  type SaveLinkFetchLike,
  type SaveLinkInput,
  type SavedLinksApiConfig,
} from './saved-links.js';

const config: SavedLinksApiConfig = {
  apiBaseUrl: 'https://api.ivrm.jp',
  secret: 'test-secret',
};

const input: SaveLinkInput = {
  discordUserId: '123456789012345678',
  guildId: '111',
  url: 'https://x.com/jack/status/20',
  title: null,
  channelId: '222',
  messageId: '900',
};

describe('resolveSavedLinksApiConfig', () => {
  it('URLとシークレットが揃えば設定を返し、末尾スラッシュを除く', () => {
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp/',
        HERTA_SAVED_LINKS_BOT_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.ivrm.jp', secret: 'secret' });
  });

  it('末尾スラッシュが大量にある URL でも線形時間で処理できる', () => {
    const hostile = `https://api.ivrm.jp${'/'.repeat(100_000)}`;
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: hostile,
        HERTA_SAVED_LINKS_BOT_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.ivrm.jp', secret: 'secret' });
  });

  it('どちらか欠ければ null (機能は不活性)', () => {
    expect(resolveSavedLinksApiConfig({})).toBeNull();
    expect(resolveSavedLinksApiConfig({ IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp' })).toBeNull();
    expect(resolveSavedLinksApiConfig({ HERTA_SAVED_LINKS_BOT_SECRET: 'secret' })).toBeNull();
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp',
        HERTA_SAVED_LINKS_BOT_SECRET: '  ',
      }),
    ).toBeNull();
  });

  it('https でない URL (localhost を除く) と不正な URL は null', () => {
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: 'http://api.ivrm.jp',
        HERTA_SAVED_LINKS_BOT_SECRET: 'secret',
      }),
    ).toBeNull();
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: 'not-a-url',
        HERTA_SAVED_LINKS_BOT_SECRET: 'secret',
      }),
    ).toBeNull();
    expect(
      resolveSavedLinksApiConfig({
        IVRM_WEB_API_BASE_URL: 'http://localhost:8787',
        HERTA_SAVED_LINKS_BOT_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'http://localhost:8787', secret: 'secret' });
  });
});

describe('buildSavedLinksApiRequest', () => {
  it('S1 の service-auth と同じ署名形式でリクエストを構築する', () => {
    const request = buildSavedLinksApiRequest(config, input, {
      timestamp: '1766500000000',
      eventId: 'sl-test-event',
    });
    expect(request.url).toBe('https://api.ivrm.jp/saved-links/bot/save');
    expect(request.init.method).toBe('POST');
    const body = JSON.parse(request.init.body) as Record<string, unknown>;
    expect(body).toEqual({
      discordUserId: '123456789012345678',
      guildId: '111',
      url: 'https://x.com/jack/status/20',
      channelId: '222',
      messageId: '900',
    });
    const expectedSignature = createHmac('sha256', config.secret)
      .update(`1766500000000.sl-test-event.POST.${SAVED_LINKS_SAVE_PATH}.${request.init.body}`)
      .digest('hex');
    expect(request.init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-IVRM-Timestamp': '1766500000000',
      'X-IVRM-Event-Id': 'sl-test-event',
      'X-IVRM-Signature': expectedSignature,
    });
  });

  it('タイトルがある場合だけ title キーを含める', () => {
    const withTitle = buildSavedLinksApiRequest(config, { ...input, title: '動画タイトル' });
    expect(JSON.parse(withTitle.init.body)).toMatchObject({ title: '動画タイトル' });
    const withoutTitle = buildSavedLinksApiRequest(config, { ...input, title: '' });
    expect(JSON.parse(withoutTitle.init.body)).not.toHaveProperty('title');
  });

  it('eventId は API 側のパターン (8-128文字) に収まる既定形式', () => {
    const request = buildSavedLinksApiRequest(config, input);
    const eventId = request.init.headers['X-IVRM-Event-Id'] ?? '';
    expect(eventId).toMatch(/^sl-[A-Za-z0-9._:-]{8,128}$/);
  });
});

describe('saveLinkViaBotApi', () => {
  function fetchReturning(status: number, payload: unknown): SaveLinkFetchLike {
    return vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    }));
  }

  it('201 + outcome=created を created に変換する', async () => {
    const result = await saveLinkViaBotApi(config, input, {
      fetchFn: fetchReturning(201, { status: 'ok', outcome: 'created', link: {} }),
    });
    expect(result).toEqual({ status: 'created' });
  });

  it('200 + outcome=already_saved を already_saved に変換する', async () => {
    const result = await saveLinkViaBotApi(config, input, {
      fetchFn: fetchReturning(200, { status: 'ok', outcome: 'already_saved', link: {} }),
    });
    expect(result).toEqual({ status: 'already_saved' });
  });

  it('404 user_not_registered を not_registered に変換する', async () => {
    const result = await saveLinkViaBotApi(config, input, {
      fetchFn: fetchReturning(404, {
        status: 'error',
        error: 'user_not_registered',
        code: 'user_not_registered',
      }),
    });
    expect(result).toEqual({ status: 'not_registered' });
  });

  it('401 のコードを disabled / auth_error に振り分ける', async () => {
    await expect(
      saveLinkViaBotApi(config, input, {
        fetchFn: fetchReturning(401, { status: 'error', code: 'bot_api_disabled' }),
      }),
    ).resolves.toEqual({ status: 'disabled' });
    await expect(
      saveLinkViaBotApi(config, input, {
        fetchFn: fetchReturning(401, { status: 'error', code: 'invalid_service_auth' }),
      }),
    ).resolves.toEqual({ status: 'auth_error' });
  });

  it('503 とネットワーク失敗は unavailable、その他の失敗は failed', async () => {
    await expect(
      saveLinkViaBotApi(config, input, {
        fetchFn: fetchReturning(503, { status: 'error', code: 'saved_links_bot_unavailable' }),
      }),
    ).resolves.toEqual({ status: 'unavailable' });
    await expect(
      saveLinkViaBotApi(config, input, {
        fetchFn: vi.fn(async () => {
          throw new Error('network down');
        }),
      }),
    ).resolves.toEqual({ status: 'unavailable' });
    await expect(
      saveLinkViaBotApi(config, input, {
        fetchFn: fetchReturning(422, { status: 'error', code: 'invalid_request' }),
      }),
    ).resolves.toEqual({ status: 'failed' });
  });

  it('送信先 URL と署名ヘッダ付きで fetch する', async () => {
    const fetchFn = vi.fn<SaveLinkFetchLike>(async () => ({
      ok: true,
      status: 201,
      json: async () => ({ status: 'ok', outcome: 'created', link: {} }),
    }));
    await saveLinkViaBotApi(config, input, { fetchFn });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ];
    expect(url).toBe('https://api.ivrm.jp/saved-links/bot/save');
    expect(init.headers['X-IVRM-Signature']).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.parse(init.body)).toMatchObject({ discordUserId: input.discordUserId });
  });
});

describe('formatSaveLinkMessage', () => {
  it('結果ごとにメンバー向けの文面を返し、内部コードは出さない', () => {
    expect(formatSaveLinkMessage({ status: 'created' })).toContain('あとで見るに保存しました');
    expect(formatSaveLinkMessage({ status: 'created' })).toContain(
      'https://member.ivrm.jp/saved-links',
    );
    expect(formatSaveLinkMessage({ status: 'already_saved' })).toContain('すでに');
    expect(formatSaveLinkMessage({ status: 'not_registered' })).toContain(
      'アカウントが見つかりませんでした',
    );
    expect(formatSaveLinkMessage({ status: 'disabled' })).toContain('有効化されていません');
    expect(formatSaveLinkMessage({ status: 'auth_error' })).toContain('運営にお知らせください');
    expect(formatSaveLinkMessage({ status: 'unavailable' })).toContain('保存できませんでした');
    expect(formatSaveLinkMessage({ status: 'failed' })).toContain('保存できませんでした');
    for (const status of ['not_registered', 'disabled', 'auth_error'] as const) {
      expect(formatSaveLinkMessage({ status })).not.toContain('user_not_registered');
      expect(formatSaveLinkMessage({ status })).not.toContain('bot_api_disabled');
      expect(formatSaveLinkMessage({ status })).not.toContain('invalid_service_auth');
    }
  });
});
