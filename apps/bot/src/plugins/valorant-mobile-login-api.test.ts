import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { ButtonStyle } from 'discord.js';
import {
  buildValorantLoginExtensionButton,
  buildValorantMobileLoginApiRequest,
  buildValorantMobileLoginCancelButton,
  buildValorantMobileLoginCancelledEmbed,
  buildValorantMobileLoginCompletedEmbed,
  buildValorantMobileLoginExpiredEmbed,
  buildValorantMobileLoginFailedEmbed,
  buildValorantMobileLoginPendingMessage,
  buildValorantMobileLoginStartButton,
  cancelValorantMobileLogin,
  fetchValorantMobileLoginQr,
  fetchValorantMobileLoginStatus,
  parseValorantMobileLoginButton,
  parseValorantMobileLoginQrResponse,
  parseValorantMobileLoginStartResponse,
  parseValorantMobileLoginStatusResponse,
  pollValorantMobileLoginSession,
  startValorantMobileLogin,
  valorantMobileLoginFailureMessage,
  VALORANT_MOBILE_LOGIN_CANCEL_PATH,
  VALORANT_MOBILE_LOGIN_QR_PATH,
  VALORANT_MOBILE_LOGIN_START_PATH,
  VALORANT_MOBILE_LOGIN_STATUS_PATH,
  type ValorantMobileLoginApiConfig,
  type ValorantMobileLoginSessionStatus,
} from './valorant-mobile-login-api.js';

const config: ValorantMobileLoginApiConfig = {
  apiBaseUrl: 'https://api.example.test',
  secret: 'test-secret',
};

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fetcherReturning(handler: (url: string) => Response | Promise<Response>) {
  return vi.fn(async (url: unknown) => handler(String(url))) as unknown as typeof fetch;
}

const startedBody = {
  status: 'ok',
  sessionId: 'session-1',
  qrUrl: 'https://qrlogin.riotgames.com/riotmobile?cluster=uw2&suuid=abc',
  expiresAt: '2026-12-22T01:05:00.000Z',
};

function statusBody(state: string, extra: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    loginStatus: state,
    failureReason: null,
    riotIdName: null,
    riotIdTag: null,
    expiresAt: '2026-12-22T01:05:00.000Z',
    ...extra,
  };
}

describe('buildValorantMobileLoginApiRequest', () => {
  it('signs each path with the shared HMAC format', () => {
    for (const path of [
      VALORANT_MOBILE_LOGIN_START_PATH,
      VALORANT_MOBILE_LOGIN_STATUS_PATH,
      VALORANT_MOBILE_LOGIN_QR_PATH,
      VALORANT_MOBILE_LOGIN_CANCEL_PATH,
    ]) {
      const request = buildValorantMobileLoginApiRequest(
        config,
        path,
        { discordUserId: 'owner', guildId: 'guild', sessionId: 'session-1' },
        { timestamp: '1700000000000', eventId: 'vml-test' },
      );
      expect(request.url).toBe(`https://api.example.test${path}`);
      expect(request.init.method).toBe('POST');
      const expected = createHmac('sha256', 'test-secret')
        .update(`1700000000000.vml-test.POST.${path}.${request.init.body}`)
        .digest('hex');
      expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
      expect(request.init.headers['X-IVRM-Timestamp']).toBe('1700000000000');
      expect(request.init.headers['X-IVRM-Event-Id']).toBe('vml-test');
    }
  });
});

describe('startValorantMobileLogin', () => {
  it('returns the started session and sends only the caller identity', async () => {
    const fetcher = fetcherReturning(() => jsonResponse(startedBody));
    const result = await startValorantMobileLogin(
      config,
      { discordUserId: 'owner', guildId: 'guild' },
      fetcher,
    );
    expect(result).toEqual({
      status: 'ok',
      session: {
        sessionId: 'session-1',
        qrUrl: startedBody.qrUrl,
        expiresAt: startedBody.expiresAt,
      },
    });
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(url).toBe(`https://api.example.test${VALORANT_MOBILE_LOGIN_START_PATH}`);
    expect(JSON.parse(init.body)).toEqual({ discordUserId: 'owner', guildId: 'guild' });
  });

  it('maps the flag-off 404 to disabled', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'valorant_store_mobile_login_disabled' }, 404),
    );
    await expect(
      startValorantMobileLogin(config, { discordUserId: 'owner', guildId: 'guild' }, fetcher),
    ).resolves.toEqual({ status: 'disabled' });
  });

  it('maps member_not_found on start', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'member_not_found' }, 404),
    );
    await expect(
      startValorantMobileLogin(config, { discordUserId: 'owner', guildId: 'guild' }, fetcher),
    ).resolves.toEqual({ status: 'member_not_found' });
  });

  it('rejects malformed success bodies as unavailable', async () => {
    const fetcher = fetcherReturning(() => jsonResponse({ status: 'ok', sessionId: 'x' }));
    const result = await startValorantMobileLogin(
      config,
      { discordUserId: 'owner', guildId: 'guild' },
      fetcher,
    );
    expect(result.status).toBe('unavailable');
  });

  it('never throws on network failure', async () => {
    const fetcher = vi.fn(async () => {
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const result = await startValorantMobileLogin(
      config,
      { discordUserId: 'owner', guildId: 'guild' },
      fetcher,
    );
    expect(result).toEqual({ status: 'unavailable', httpStatus: 0, code: null });
  });
});

describe('parseValorantMobileLoginStartResponse', () => {
  it('requires status ok and all three fields', () => {
    expect(parseValorantMobileLoginStartResponse(startedBody)).not.toBeNull();
    expect(parseValorantMobileLoginStartResponse({ ...startedBody, qrUrl: '' })).toBeNull();
    expect(parseValorantMobileLoginStartResponse({ ...startedBody, status: 'error' })).toBeNull();
    expect(parseValorantMobileLoginStartResponse(null)).toBeNull();
  });
});

describe('fetchValorantMobileLoginStatus / parseValorantMobileLoginStatusResponse', () => {
  it('parses every documented state', () => {
    for (const state of ['pending', 'approved', 'completed', 'expired', 'failed']) {
      const parsed = parseValorantMobileLoginStatusResponse(statusBody(state));
      expect(parsed?.state).toBe(state);
    }
  });

  it('rejects unknown states', () => {
    expect(parseValorantMobileLoginStatusResponse(statusBody('mystery'))).toBeNull();
  });

  it('keeps the failure reason and the linked Riot ID on completion', () => {
    const parsed = parseValorantMobileLoginStatusResponse(
      statusBody('completed', { riotIdName: 'Player', riotIdTag: 'JP1' }),
    );
    expect(parsed).toMatchObject({ riotIdName: 'Player', riotIdTag: 'JP1', failureReason: null });
    const failed = parseValorantMobileLoginStatusResponse(
      statusBody('failed', { failureReason: 'puuid_conflict' }),
    );
    expect(failed?.failureReason).toBe('puuid_conflict');
  });

  it('maps a 404 to not_found (other members sessions are invisible)', async () => {
    const fetcher = fetcherReturning(() =>
      jsonResponse({ status: 'error', code: 'mobile_login_session_not_found' }, 404),
    );
    await expect(
      fetchValorantMobileLoginStatus(
        config,
        { discordUserId: 'owner', guildId: 'guild', sessionId: 'session-1' },
        fetcher,
      ),
    ).resolves.toEqual({ status: 'not_found' });
  });
});

describe('fetchValorantMobileLoginQr / parseValorantMobileLoginQrResponse', () => {
  it('decodes a valid PNG payload', () => {
    const png = parseValorantMobileLoginQrResponse({ status: 'ok', qrPngBase64: PNG_BASE64 });
    expect(png).not.toBeNull();
    expect(png![0]).toBe(0x89);
    expect(png!.subarray(1, 4).toString('latin1')).toBe('PNG');
  });

  it('rejects non-PNG payloads', () => {
    const notPng = Buffer.from('this is not a png').toString('base64');
    expect(parseValorantMobileLoginQrResponse({ status: 'ok', qrPngBase64: notPng })).toBeNull();
    expect(parseValorantMobileLoginQrResponse({ status: 'ok' })).toBeNull();
  });

  it('fetches the QR for the session', async () => {
    const fetcher = fetcherReturning(() => jsonResponse({ status: 'ok', qrPngBase64: PNG_BASE64 }));
    const result = await fetchValorantMobileLoginQr(
      config,
      { discordUserId: 'owner', guildId: 'guild', sessionId: 'session-1' },
      fetcher,
    );
    expect(result.status).toBe('ok');
    const [url] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(`https://api.example.test${VALORANT_MOBILE_LOGIN_QR_PATH}`);
  });
});

describe('cancelValorantMobileLogin', () => {
  it('treats an ok response as cancelled', async () => {
    const fetcher = fetcherReturning(() => jsonResponse({ status: 'ok' }));
    await expect(
      cancelValorantMobileLogin(
        config,
        { discordUserId: 'owner', guildId: 'guild', sessionId: 'session-1' },
        fetcher,
      ),
    ).resolves.toEqual({ status: 'ok' });
    const [url] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(url).toBe(`https://api.example.test${VALORANT_MOBILE_LOGIN_CANCEL_PATH}`);
  });
});

describe('pollValorantMobileLoginSession', () => {
  const input = { discordUserId: 'owner', guildId: 'guild', sessionId: 'session-1' };
  const noSleep = async () => {};

  function sequenceFetcher(bodies: Array<Response | (() => Response)>) {
    let index = 0;
    return vi.fn(async () => {
      const entry = bodies[Math.min(index, bodies.length - 1)]!;
      index += 1;
      return typeof entry === 'function' ? entry() : entry;
    }) as unknown as typeof fetch;
  }

  it('follows pending → approved → completed and reports progress once', async () => {
    const fetcher = sequenceFetcher([
      jsonResponse(statusBody('pending')),
      jsonResponse(statusBody('approved')),
      jsonResponse(statusBody('completed', { riotIdName: 'Player', riotIdTag: 'JP1' })),
    ]);
    const progress: ValorantMobileLoginSessionStatus[] = [];
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
      onProgress: (session) => {
        progress.push(session);
      },
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') {
      expect(result.session.state).toBe('completed');
      expect(result.session.riotIdName).toBe('Player');
    }
    expect(progress.map((session) => session.state)).toEqual(['pending', 'approved']);
  });

  it('stops at expired without further fetches', async () => {
    const fetcher = sequenceFetcher([
      jsonResponse(statusBody('pending')),
      jsonResponse(statusBody('expired')),
      jsonResponse(statusBody('completed')),
    ]);
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.session.state).toBe('expired');
    expect((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(2);
  });

  it('stops quietly when shouldStop turns true (cancel path)', async () => {
    const fetcher = sequenceFetcher([jsonResponse(statusBody('pending'))]);
    let polls = 0;
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
      shouldStop: () => {
        polls += 1;
        return polls > 1;
      },
    });
    expect(result).toEqual({ status: 'stopped' });
  });

  it('tolerates two transient failures and still completes', async () => {
    const fetcher = sequenceFetcher([
      () => jsonResponse({ status: 'error', code: 'boom' }, 500),
      () => jsonResponse({ status: 'error', code: 'boom' }, 500),
      jsonResponse(statusBody('completed')),
    ]);
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
    });
    expect(result.status).toBe('ok');
  });

  it('gives up after three consecutive failures', async () => {
    const fetcher = sequenceFetcher([() => jsonResponse({ status: 'error', code: 'boom' }, 500)]);
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
    });
    expect(result.status).toBe('unavailable');
  });

  it('returns the last pending state when the poll budget runs out', async () => {
    const fetcher = sequenceFetcher([jsonResponse(statusBody('pending'))]);
    const result = await pollValorantMobileLoginSession(config, input, {
      fetcher,
      sleep: noSleep,
      maxPolls: 3,
    });
    expect(result.status).toBe('ok');
    if (result.status === 'ok') expect(result.session.state).toBe('pending');
  });
});

describe('mobile login buttons', () => {
  it('round-trips the start and cancel customIds', () => {
    const start = buildValorantMobileLoginStartButton('owner');
    const startData = start.data as {
      label?: string;
      style?: ButtonStyle;
      custom_id?: string;
    };
    expect(startData.label).toBe('Riotモバイルでログイン');
    expect(startData.style).toBe(ButtonStyle.Primary);
    expect(parseValorantMobileLoginButton(startData.custom_id!)).toEqual({
      action: 'start',
      ownerId: 'owner',
      sessionId: null,
    });
    const cancel = buildValorantMobileLoginCancelButton('owner', 'session-1');
    const cancelData = cancel.data as { custom_id?: string };
    expect(parseValorantMobileLoginButton(cancelData.custom_id!)).toEqual({
      action: 'cancel',
      ownerId: 'owner',
      sessionId: 'session-1',
    });
    const extension = buildValorantLoginExtensionButton('owner');
    const extensionData = extension.data as {
      label?: string;
      style?: ButtonStyle;
      custom_id?: string;
    };
    expect(extensionData.label).toBe('拡張機能でログイン');
    expect(extensionData.style).toBe(ButtonStyle.Primary);
    expect(parseValorantMobileLoginButton(extensionData.custom_id!)).toEqual({
      action: 'extension',
      ownerId: 'owner',
      sessionId: null,
    });
  });

  it('rejects foreign or malformed customIds', () => {
    expect(parseValorantMobileLoginButton('herta:valorant:store:v1:accessory:owner')).toBeNull();
    expect(parseValorantMobileLoginButton('herta:valorant:mobile-login:v1:start:')).toBeNull();
    expect(
      parseValorantMobileLoginButton('herta:valorant:mobile-login:v1:cancel:owner'),
    ).toBeNull();
    expect(parseValorantMobileLoginButton('herta:valorant:mobile-login:v1:peek:owner')).toBeNull();
    expect(parseValorantMobileLoginButton('herta:valorant:mobile-login:v1:extension:')).toBeNull();
    expect(
      parseValorantMobileLoginButton('herta:valorant:mobile-login:v1:extension:owner:extra'),
    ).toBeNull();
  });
});

describe('mobile login messages (design §10)', () => {
  const session = {
    sessionId: 'session-1',
    qrUrl: startedBody.qrUrl,
    expiresAt: startedBody.expiresAt,
  };

  it('pending message carries every required notice and the QR attachment', () => {
    const png = Buffer.from(PNG_BASE64, 'base64');
    const message = buildValorantMobileLoginPendingMessage({
      session,
      qrPng: png,
      ownerId: 'owner',
    });
    const embed = message.embeds[0]!.data;
    expect(embed.title).toBe('Riotモバイルでログイン');
    const description = embed.description ?? '';
    expect(description).toContain('Riot Client へのサインイン');
    expect(description).toContain('所在地');
    expect(description).toContain('パスワードが当方に渡ることはありません');
    expect(description).toContain('身に覚えのない承認は絶対にしないでください');
    expect(description).toContain('他人に共有しないでください');
    expect(description).toContain('有効期限');
    expect(embed.image?.url).toBe('attachment://riot-mobile-login-qr.png');
    expect(message.files).toHaveLength(1);
    const buttons = message.components[0]!.components.map((button) => button.data);
    const link = buttons.find((button) => button.style === ButtonStyle.Link);
    expect(link && 'url' in link ? link.url : null).toBe(startedBody.qrUrl);
    const cancel = buttons.find((button) => button.style === ButtonStyle.Secondary);
    expect(cancel && 'custom_id' in cancel ? cancel.custom_id : null).toBe(
      'herta:valorant:mobile-login:v1:cancel:owner:session-1',
    );
  });

  it('pending message stays usable without a QR image', () => {
    const message = buildValorantMobileLoginPendingMessage({
      session,
      qrPng: null,
      ownerId: 'owner',
    });
    expect(message.files).toHaveLength(0);
    expect(message.embeds[0]!.data.description).toContain('リンクボタンから開いてください');
    expect(message.components).toHaveLength(1);
  });

  it('completed embed names the linked Riot ID', () => {
    const embed = buildValorantMobileLoginCompletedEmbed({
      riotIdName: 'Player',
      riotIdTag: 'JP1',
    });
    expect(embed.data.description).toContain('Player#JP1');
    expect(embed.data.description).toContain('解除できます');
  });

  it('expired and cancelled embeds guide the next step', () => {
    expect(buildValorantMobileLoginExpiredEmbed().data.description).toContain('/valorant login');
    expect(buildValorantMobileLoginCancelledEmbed().data.description).toContain(
      '連携は行われていません',
    );
  });

  it('failure messages hide internal codes and map known reasons', () => {
    expect(valorantMobileLoginFailureMessage('puuid_conflict')).toContain('別のメンバー');
    expect(valorantMobileLoginFailureMessage('account_limit')).toContain('5件まで');
    expect(valorantMobileLoginFailureMessage('exchange_failed')).not.toContain('exchange_failed');
    expect(valorantMobileLoginFailureMessage('something_new')).not.toContain('something_new');
    const embed = buildValorantMobileLoginFailedEmbed('riot_unavailable');
    expect(embed.data.description).toContain('Riot のサーバーへ接続できませんでした');
    expect(embed.data.description).toContain('https://member.ivrm.jp/games/valorant');
    expect(embed.data.description).not.toContain('riot_unavailable');
  });
});
