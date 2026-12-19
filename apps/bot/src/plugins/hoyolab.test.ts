import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hoyolabManifest } from '@herta/plugin-catalog';
import type { APIButtonComponentWithURL } from 'discord.js';
import {
  HOYOLAB_CHECKIN_PATH,
  HOYOLAB_IN_PROGRESS_MESSAGE,
  HOYOLAB_LINK_STATUS_PATH,
  HOYOLAB_LINK_UNAVAILABLE_MESSAGE,
  HOYOLAB_LINK_URL,
  HOYOLAB_SETTINGS_URL,
  HOYOLAB_STARRAIL_GACHA_URL,
  HOYOLAB_UNAVAILABLE_MESSAGE,
  beginHoyolabCheckin,
  buildHoyolabApiRequest,
  buildHoyolabCheckinEmbed,
  buildHoyolabLinkStatusComponents,
  buildHoyolabLinkStatusEmbed,
  endHoyolabCheckin,
  executeHoyolabCheckinCommand,
  executeHoyolabLinkCommand,
  formatHoyolabApiError,
  formatHoyolabLinkApiError,
  hoyolabEasyLinkLine,
  hoyolabFullLinkLine,
  hoyolabGameLabel,
  hoyolabOutcomeLine,
  hoyolabPreviousLine,
  isHoyolabCheckinInFlight,
  normalizeHoyolabConfig,
  parseHoyolabCheckinRun,
  parseHoyolabLinkStatus,
  resolveHoyolabApiConfig,
  type HoyolabApiConfig,
  type HoyolabCheckinPreviousAttempt,
  type HoyolabLinkStatus,
} from './hoyolab.js';

const apiConfig: HoyolabApiConfig = {
  apiBaseUrl: 'https://api.ivrm.jp',
  secret: 'test-secret',
};
const userId = '111111111111111111';
const guildId = '964326043420872704';
const configuredEnv = {
  IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp',
  HERTA_HOYOLAB_BOT_SECRET: 'test-secret',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('hoyolab manifest', () => {
  it('declares the hoyolab-checkin and hoyolab-link commands and defaults to disabled', () => {
    expect(hoyolabManifest.id).toBe('hoyolab');
    expect(hoyolabManifest.commands.map((command) => command.name)).toEqual([
      'hoyolab-checkin',
      'hoyolab-link',
    ]);
    const properties = hoyolabManifest.configSchema.properties as Record<
      string,
      { default?: unknown }
    >;
    expect(properties['enabled']?.default).toBe(false);
  });
});

describe('normalizeHoyolabConfig', () => {
  it('defaults to disabled and only accepts exact true', () => {
    expect(normalizeHoyolabConfig({})).toEqual({ enabled: false });
    expect(normalizeHoyolabConfig({ enabled: true })).toEqual({ enabled: true });
    expect(normalizeHoyolabConfig({ enabled: false })).toEqual({ enabled: false });
    expect(normalizeHoyolabConfig({ enabled: 'true' })).toEqual({ enabled: false });
    expect(normalizeHoyolabConfig(null)).toEqual({ enabled: false });
  });
});

describe('resolveHoyolabApiConfig', () => {
  it('requires both the base URL and the hoyolab secret', () => {
    expect(resolveHoyolabApiConfig({})).toBeNull();
    expect(resolveHoyolabApiConfig({ IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp' })).toBeNull();
    expect(resolveHoyolabApiConfig({ HERTA_HOYOLAB_BOT_SECRET: 'secret' })).toBeNull();
    expect(
      resolveHoyolabApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.ivrm.jp/',
        HERTA_HOYOLAB_BOT_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.ivrm.jp', secret: 'secret' });
  });

  it('rejects non-https remote URLs but allows localhost', () => {
    expect(
      resolveHoyolabApiConfig({
        IVRM_WEB_API_BASE_URL: 'http://api.ivrm.jp',
        HERTA_HOYOLAB_BOT_SECRET: 'x',
      }),
    ).toBeNull();
    expect(
      resolveHoyolabApiConfig({
        IVRM_WEB_API_BASE_URL: 'http://localhost:8787',
        HERTA_HOYOLAB_BOT_SECRET: 'x',
      }),
    ).toEqual({ apiBaseUrl: 'http://localhost:8787', secret: 'x' });
  });
});

describe('buildHoyolabApiRequest', () => {
  it('signs exactly like ivrm-web herta-hoyolab-service-auth', () => {
    const request = buildHoyolabApiRequest(
      apiConfig,
      HOYOLAB_CHECKIN_PATH,
      { discordUserId: userId, guildId },
      { timestamp: '1764000000000', eventId: 'hl-test-event-1' },
    );
    const body = JSON.stringify({ discordUserId: userId, guildId });
    const expected = createHmac('sha256', apiConfig.secret)
      .update(`1764000000000.hl-test-event-1.POST./hoyolab/bot/checkin/run.${body}`)
      .digest('hex');
    expect(request.url).toBe('https://api.ivrm.jp/hoyolab/bot/checkin/run');
    expect(request.init.method).toBe('POST');
    expect(request.init.body).toBe(body);
    expect(request.init.headers['X-IVRM-Timestamp']).toBe('1764000000000');
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('hl-test-event-1');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
  });

  it('signs the link-status path the same way', () => {
    const request = buildHoyolabApiRequest(
      apiConfig,
      HOYOLAB_LINK_STATUS_PATH,
      { discordUserId: userId, guildId },
      { timestamp: '1764000000000', eventId: 'hl-test-event-2' },
    );
    const body = JSON.stringify({ discordUserId: userId, guildId });
    const expected = createHmac('sha256', apiConfig.secret)
      .update(`1764000000000.hl-test-event-2.POST./hoyolab/bot/link-status.${body}`)
      .digest('hex');
    expect(request.url).toBe('https://api.ivrm.jp/hoyolab/bot/link-status');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
  });
});

describe('game and outcome display', () => {
  it('maps the five game codes to Japanese labels', () => {
    expect(hoyolabGameLabel('genshin')).toBe('原神');
    expect(hoyolabGameLabel('starrail')).toBe('崩壊：スターレイル');
    expect(hoyolabGameLabel('zzz')).toBe('ゼンレスゾーンゼロ');
    expect(hoyolabGameLabel('petitplanet')).toBe('プチプラネット');
    expect(hoyolabGameLabel('honkai3rd')).toBe('崩壊3rd');
    expect(hoyolabGameLabel('unknown')).toBeNull();
  });

  it('maps every API outcome to a member-facing line without internal names', () => {
    const outcomes = [
      'success',
      'already_done',
      'profile_not_found',
      'not_logged_in',
      'rate_limited',
      'risk_control',
      'failed',
    ];
    for (const outcome of outcomes) {
      const line = hoyolabOutcomeLine(outcome);
      expect(line.length).toBeGreaterThan(0);
      expect(line).not.toContain(outcome);
    }
    expect(hoyolabOutcomeLine('success')).toContain('受け取りました');
    expect(hoyolabOutcomeLine('already_done')).toContain('受け取り済み');
    expect(hoyolabOutcomeLine('profile_not_found')).toContain('見つかりませんでした');
    expect(hoyolabOutcomeLine('something_new')).toBe(hoyolabOutcomeLine('failed'));
  });
});

describe('parseHoyolabCheckinRun', () => {
  const okPayload = {
    status: 'ok',
    dateKey: '2026-12-19',
    results: [
      { gameCode: 'genshin', outcome: 'success' },
      { gameCode: 'starrail', outcome: 'already_done' },
      { gameCode: 'zzz', outcome: 'profile_not_found' },
      { gameCode: 'petitplanet', outcome: 'not_logged_in' },
      { gameCode: 'honkai3rd', outcome: 'failed' },
    ],
    summary: { claimed: 1, alreadyDone: 1, failed: 3, skipped: 0 },
  };

  it('accepts a well-formed run result', () => {
    const parsed = parseHoyolabCheckinRun(okPayload);
    expect(parsed?.dateKey).toBe('2026-12-19');
    expect(parsed?.results).toHaveLength(5);
    expect(parsed?.results[0]).toEqual({
      gameCode: 'genshin',
      outcome: 'success',
      previous: null,
    });
  });

  it('accepts a previous attempt per title and treats a missing one as null', () => {
    const previous: HoyolabCheckinPreviousAttempt = {
      occurredAt: '2026-12-18T16:01:00.000Z',
      outcome: 'already_done',
      route: 'server_checkin',
      actorType: 'batch',
    };
    const parsed = parseHoyolabCheckinRun({
      ...okPayload,
      results: [
        { gameCode: 'genshin', outcome: 'success', previous },
        { gameCode: 'zzz', outcome: 'failed', previous: null },
      ],
    });
    expect(parsed?.results[0]?.previous).toEqual(previous);
    expect(parsed?.results[1]?.previous).toBeNull();
  });

  it('rejects a malformed previous attempt (fail-closed)', () => {
    const withPrevious = (previous: unknown) => ({
      ...okPayload,
      results: [{ gameCode: 'genshin', outcome: 'success', previous }],
    });
    expect(
      parseHoyolabCheckinRun(
        withPrevious({
          occurredAt: 'not-a-date',
          outcome: 'success',
          route: 'server_checkin',
          actorType: 'batch',
        }),
      ),
    ).toBeNull();
    expect(
      parseHoyolabCheckinRun(
        withPrevious({
          occurredAt: '2026-12-18T16:01:00.000Z',
          outcome: 'unknown_outcome',
          route: 'server_checkin',
          actorType: 'batch',
        }),
      ),
    ).toBeNull();
    expect(
      parseHoyolabCheckinRun(
        withPrevious({
          occurredAt: '2026-12-18T16:01:00.000Z',
          outcome: 'success',
          route: 42,
          actorType: 'batch',
        }),
      ),
    ).toBeNull();
    expect(parseHoyolabCheckinRun(withPrevious('yesterday'))).toBeNull();
  });

  it('rejects error payloads and malformed results (fail-closed)', () => {
    expect(parseHoyolabCheckinRun(null)).toBeNull();
    expect(parseHoyolabCheckinRun({ status: 'error', code: 'x' })).toBeNull();
    expect(parseHoyolabCheckinRun({ ...okPayload, results: [] })).toBeNull();
    expect(
      parseHoyolabCheckinRun({
        ...okPayload,
        results: [{ gameCode: 'unknown-game', outcome: 'success' }],
      }),
    ).toBeNull();
    expect(
      parseHoyolabCheckinRun({
        ...okPayload,
        results: [{ gameCode: 'genshin', outcome: 'unknown_outcome' }],
      }),
    ).toBeNull();
    expect(
      parseHoyolabCheckinRun({
        ...okPayload,
        results: [
          { gameCode: 'genshin', outcome: 'success' },
          { gameCode: 'genshin', outcome: 'already_done' },
        ],
      }),
    ).toBeNull();
  });

  it('builds an embed with one field per game in canonical order', () => {
    const parsed = parseHoyolabCheckinRun(okPayload);
    expect(parsed).not.toBeNull();
    const embed = buildHoyolabCheckinEmbed(parsed!).data;
    expect(embed.title).toContain('HoYoLAB');
    expect(embed.fields?.map((field) => field.name)).toEqual([
      '原神',
      '崩壊：スターレイル',
      'ゼンレスゾーンゼロ',
      'プチプラネット',
      '崩壊3rd',
      '連携の再登録について',
    ]);
    expect(embed.footer?.text).toContain('2026-12-19');
    for (const field of embed.fields ?? []) {
      expect(field.value).not.toContain('前回');
    }
  });

  it('adds a previous line only to titles that have a previous attempt', () => {
    const parsed = parseHoyolabCheckinRun({
      ...okPayload,
      results: [
        {
          gameCode: 'genshin',
          outcome: 'already_done',
          previous: {
            occurredAt: '2026-12-18T16:01:00.000Z',
            outcome: 'success',
            route: 'server_checkin',
            actorType: 'batch',
          },
        },
        { gameCode: 'zzz', outcome: 'failed', previous: null },
      ],
    });
    const embed = buildHoyolabCheckinEmbed(parsed!).data;
    const genshin = embed.fields?.find((field) => field.name === '原神');
    expect(genshin?.value).toContain('今日は受け取り済みでした');
    expect(genshin?.value).toContain('前回：12/19 01:01（サーバー自動・受け取り）');
    const zzz = embed.fields?.find((field) => field.name === 'ゼンレスゾーンゼロ');
    expect(zzz?.value).not.toContain('前回');
  });
});

describe('hoyolabPreviousLine', () => {
  it('renders the JST time with the route and outcome labels', () => {
    expect(
      hoyolabPreviousLine({
        occurredAt: '2026-12-18T16:01:00.000Z',
        outcome: 'already_done',
        route: 'server_checkin',
        actorType: 'batch',
      }),
    ).toBe('前回：12/19 01:01（サーバー自動・受け取り済み）');
    expect(
      hoyolabPreviousLine({
        occurredAt: '2026-12-18T10:00:00.000Z',
        outcome: 'success',
        route: 'discord_command',
        actorType: 'member',
      }),
    ).toBe('前回：12/18 19:00（Discordコマンド・受け取り）');
  });

  it('falls back to the actor type when the route is unknown', () => {
    expect(
      hoyolabPreviousLine({
        occurredAt: '2026-12-18T16:01:00.000Z',
        outcome: 'failed',
        route: 'some_future_route',
        actorType: 'member',
      }),
    ).toBe('前回：12/19 01:01（Discordコマンド・失敗）');
    expect(
      hoyolabPreviousLine({
        occurredAt: '2026-12-18T16:01:00.000Z',
        outcome: 'failed',
        route: null,
        actorType: 'admin',
      }),
    ).toBe('前回：12/19 01:01（失敗）');
  });

  it('returns null for an unparseable timestamp', () => {
    expect(
      hoyolabPreviousLine({
        occurredAt: 'not-a-date',
        outcome: 'success',
        route: 'server_checkin',
        actorType: 'batch',
      }),
    ).toBeNull();
  });
});

describe('formatHoyolabApiError', () => {
  it('maps the known codes to member-facing messages', () => {
    expect(
      formatHoyolabApiError({ ok: false, status: 401, data: { code: 'bot_api_disabled' } }),
    ).toBe(HOYOLAB_UNAVAILABLE_MESSAGE);
    expect(
      formatHoyolabApiError({ ok: false, status: 404, data: { code: 'server_checkin_disabled' } }),
    ).toContain('停止中');
    expect(
      formatHoyolabApiError({ ok: false, status: 404, data: { code: 'user_not_registered' } }),
    ).toContain('アカウントが見つかりませんでした');
    const credential = formatHoyolabApiError({
      ok: false,
      status: 404,
      data: { code: 'credential_not_registered' },
    });
    expect(credential).toContain('連携が登録されていません');
    expect(credential).toContain(HOYOLAB_LINK_URL);
    expect(
      formatHoyolabApiError({ ok: false, status: 503, data: { code: 'hoyolab_bot_unavailable' } }),
    ).toContain('処理できませんでした');
  });

  it('never leaks raw codes and handles transport failures', () => {
    const unknown = formatHoyolabApiError({
      ok: false,
      status: 401,
      data: { code: 'invalid_service_auth' },
    });
    expect(unknown).not.toContain('invalid_service_auth');
    expect(formatHoyolabApiError({ ok: false, status: 0, data: null })).toContain(
      '接続できませんでした',
    );
    const other = formatHoyolabApiError({ ok: false, status: 500, data: { code: 'weird_code' } });
    expect(other).not.toContain('weird_code');
  });
});

describe('in-flight guard', () => {
  it('allows one run per key and releases it afterwards', () => {
    const key = 'guild:user';
    expect(isHoyolabCheckinInFlight(key)).toBe(false);
    expect(beginHoyolabCheckin(key)).toBe(true);
    expect(isHoyolabCheckinInFlight(key)).toBe(true);
    expect(beginHoyolabCheckin(key)).toBe(false);
    endHoyolabCheckin(key);
    expect(isHoyolabCheckinInFlight(key)).toBe(false);
    expect(beginHoyolabCheckin(key)).toBe(true);
    endHoyolabCheckin(key);
  });
});

// ---------------------------------------------------------------------------
// コマンド実行 (fake interaction)
// ---------------------------------------------------------------------------

function createFakeInteraction() {
  return {
    guildId,
    user: { id: userId },
    reply: vi.fn(async (_options: { content: string; flags?: number }) => ({})),
    deferReply: vi.fn(async (_options?: { flags?: number }) => ({})),
    editReply: vi.fn(
      async (_options: string | { embeds?: unknown[]; components?: unknown[] }) => ({}),
    ),
  };
}

const context = {
  config: { enabled: true },
  guildId,
  logger: { error: vi.fn() },
};

describe('executeHoyolabCheckinCommand', () => {
  it('fails closed with guidance when the API is not configured', async () => {
    const interaction = createFakeInteraction();
    await executeHoyolabCheckinCommand(context, interaction, {});
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply.mock.calls[0]?.[0]?.content).toBe(HOYOLAB_UNAVAILABLE_MESSAGE);
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.editReply).not.toHaveBeenCalled();
  });

  it('suppresses a second run while one is in flight, then releases', async () => {
    let resolveFetch: ((response: unknown) => void) | undefined;
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const first = createFakeInteraction();
    const firstRun = executeHoyolabCheckinCommand(context, first, configuredEnv);
    // 1回目が defer まで進むのを待つ
    await vi.waitFor(() => expect(first.deferReply).toHaveBeenCalledTimes(1));
    expect(isHoyolabCheckinInFlight(`${guildId}:${userId}`)).toBe(true);

    const second = createFakeInteraction();
    await executeHoyolabCheckinCommand(context, second, configuredEnv);
    expect(second.reply).toHaveBeenCalledTimes(1);
    expect(second.reply.mock.calls[0]?.[0]?.content).toBe(HOYOLAB_IN_PROGRESS_MESSAGE);
    expect(second.deferReply).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveFetch?.({
      ok: true,
      status: 200,
      json: async () => ({
        status: 'ok',
        dateKey: '2026-12-19',
        results: [{ gameCode: 'genshin', outcome: 'success' }],
        summary: { claimed: 1, alreadyDone: 0, failed: 0, skipped: 0 },
      }),
    });
    await firstRun;
    expect(first.editReply).toHaveBeenCalledTimes(1);
    const editArg = first.editReply.mock.calls[0]?.[0] as { embeds?: unknown[] };
    expect(editArg.embeds).toHaveLength(1);
    expect(isHoyolabCheckinInFlight(`${guildId}:${userId}`)).toBe(false);
  });

  it('shows the portal guidance when the member has no credential registered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => ({
          status: 'error',
          error: 'credential_not_registered',
          code: 'credential_not_registered',
        }),
      })),
    );
    const interaction = createFakeInteraction();
    await executeHoyolabCheckinCommand(context, interaction, configuredEnv);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const message = interaction.editReply.mock.calls[0]?.[0] as string;
    expect(message).toContain('連携が登録されていません');
    expect(message).toContain(HOYOLAB_LINK_URL);
    expect(isHoyolabCheckinInFlight(`${guildId}:${userId}`)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 連携状態 (/hoyolab-link)
// ---------------------------------------------------------------------------

describe('hoyolab link status', () => {
  const registered: HoyolabLinkStatus = {
    full: { state: 'registered', updatedAt: '2026-12-17T00:00:00.000Z' },
    easy: { starrail: { state: 'saved', expiresAt: '2026-12-19T12:00:00.000Z' } },
  };
  const now = new Date('2026-12-19T00:00:00.000Z');

  it('parses a well-formed status payload and rejects malformed ones (fail-closed)', () => {
    expect(
      parseHoyolabLinkStatus({
        status: 'ok',
        full: registered.full,
        easy: registered.easy,
      }),
    ).toEqual(registered);
    expect(parseHoyolabLinkStatus(null)).toBeNull();
    expect(parseHoyolabLinkStatus({ status: 'error', code: 'x' })).toBeNull();
    expect(
      parseHoyolabLinkStatus({
        status: 'ok',
        full: { state: 'weird', updatedAt: null },
        easy: registered.easy,
      }),
    ).toBeNull();
    expect(
      parseHoyolabLinkStatus({
        status: 'ok',
        full: registered.full,
        easy: { starrail: { state: 'saved', expiresAt: 42 } },
      }),
    ).toBeNull();
    expect(parseHoyolabLinkStatus({ status: 'ok', full: registered.full })).toBeNull();
  });

  it('renders member-facing lines for every state without internal names', () => {
    const full = hoyolabFullLinkLine(registered);
    expect(full).toContain('登録済みです');
    expect(full).toContain('2026/12/17');
    expect(
      hoyolabFullLinkLine({
        ...registered,
        full: { state: 'expired', updatedAt: '2026-12-17T00:00:00.000Z' },
      }),
    ).toContain('有効期限が切れています');
    expect(
      hoyolabFullLinkLine({
        ...registered,
        full: { state: 'not_registered', updatedAt: null },
      }),
    ).toContain('まだ登録されていません');
    expect(hoyolabEasyLinkLine(registered, now)).toContain('あと約12時間');
    expect(
      hoyolabEasyLinkLine(
        { ...registered, easy: { starrail: { state: 'not_saved', expiresAt: null } } },
        now,
      ),
    ).toContain('保存されていません');
    expect(
      hoyolabEasyLinkLine(
        {
          ...registered,
          easy: { starrail: { state: 'saved', expiresAt: '2026-12-18T00:00:00.000Z' } },
        },
        now,
      ),
    ).toContain('保存されていません');
  });

  it('builds an embed whose guidance fields follow the state', () => {
    const okEmbed = buildHoyolabLinkStatusEmbed(registered, now).data;
    expect(okEmbed.title).toContain('連携の状態');
    expect(okEmbed.fields?.map((field) => field.name)).toEqual([
      'フル連携（チェックイン・定期取り込みなど）',
      'かんたん連携（スタレの祈願履歴）',
    ]);
    const missing: HoyolabLinkStatus = {
      full: { state: 'not_registered', updatedAt: null },
      easy: { starrail: { state: 'not_saved', expiresAt: null } },
    };
    const missingEmbed = buildHoyolabLinkStatusEmbed(missing, now).data;
    expect(missingEmbed.fields?.map((field) => field.name)).toEqual([
      'フル連携（チェックイン・定期取り込みなど）',
      'かんたん連携（スタレの祈願履歴）',
      '連携・再登録の方法',
      'かんたん連携について',
    ]);
    expect(missingEmbed.fields?.[2]?.value).toContain(HOYOLAB_SETTINGS_URL);
    expect(missingEmbed.fields?.[3]?.value).toContain(HOYOLAB_STARRAIL_GACHA_URL);
  });

  it('always offers the portal button and adds the starrail page while unsaved', () => {
    const savedRows = buildHoyolabLinkStatusComponents(registered);
    const savedButtons = savedRows[0]!.components.map(
      (button) => button.data as APIButtonComponentWithURL,
    );
    expect(savedButtons).toHaveLength(1);
    expect(savedButtons[0]?.url).toBe(HOYOLAB_SETTINGS_URL);
    const unsavedRows = buildHoyolabLinkStatusComponents({
      ...registered,
      easy: { starrail: { state: 'not_saved', expiresAt: null } },
    });
    const unsavedButtons = unsavedRows[0]!.components.map(
      (button) => button.data as APIButtonComponentWithURL,
    );
    expect(unsavedButtons.map((button) => button.url)).toEqual([
      HOYOLAB_SETTINGS_URL,
      HOYOLAB_STARRAIL_GACHA_URL,
    ]);
    expect(unsavedButtons.map((button) => button.label)).toEqual([
      'ポータルで連携する',
      'スタレの祈願履歴ページ',
    ]);
  });

  it('maps bot_api_disabled to the link-specific unavailable message', () => {
    expect(
      formatHoyolabLinkApiError({ ok: false, status: 401, data: { code: 'bot_api_disabled' } }),
    ).toBe(HOYOLAB_LINK_UNAVAILABLE_MESSAGE);
    expect(
      formatHoyolabLinkApiError({ ok: false, status: 404, data: { code: 'user_not_registered' } }),
    ).toContain('アカウントが見つかりませんでした');
    expect(formatHoyolabLinkApiError({ ok: false, status: 0, data: null })).toContain(
      '接続できませんでした',
    );
  });
});

describe('executeHoyolabLinkCommand', () => {
  it('fails closed with guidance when the API is not configured', async () => {
    const interaction = createFakeInteraction();
    await executeHoyolabLinkCommand(context, interaction, {});
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(interaction.reply.mock.calls[0]?.[0]?.content).toBe(HOYOLAB_LINK_UNAVAILABLE_MESSAGE);
    expect(interaction.deferReply).not.toHaveBeenCalled();
    expect(interaction.editReply).not.toHaveBeenCalled();
  });

  it('shows the status embed with buttons on success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          full: { state: 'registered', updatedAt: '2026-12-17T00:00:00.000Z' },
          easy: { starrail: { state: 'not_saved', expiresAt: null } },
        }),
      })),
    );
    const interaction = createFakeInteraction();
    await executeHoyolabLinkCommand(context, interaction, configuredEnv);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const arg = interaction.editReply.mock.calls[0]?.[0] as {
      embeds?: unknown[];
      components?: unknown[];
    };
    expect(arg.embeds).toHaveLength(1);
    expect(arg.components).toHaveLength(1);
  });

  it('shows the registration guidance when the member is not registered', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 404,
        json: async () => ({
          status: 'error',
          error: 'user_not_registered',
          code: 'user_not_registered',
        }),
      })),
    );
    const interaction = createFakeInteraction();
    await executeHoyolabLinkCommand(context, interaction, configuredEnv);
    const message = interaction.editReply.mock.calls[0]?.[0] as string;
    expect(message).toContain('アカウントが見つかりませんでした');
  });

  it('fails closed on a malformed status payload', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ status: 'ok', full: { state: 'weird' } }),
      })),
    );
    const interaction = createFakeInteraction();
    await executeHoyolabLinkCommand(context, interaction, configuredEnv);
    const message = interaction.editReply.mock.calls[0]?.[0] as string;
    expect(message).toContain('取得できませんでした');
  });
});
