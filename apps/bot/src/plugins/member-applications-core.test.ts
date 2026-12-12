import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMemberApplicationsApiRequest,
  buildMemberApplicationsPanelEmbed,
  callMemberApplicationsSubmitApi,
  formatMemberApplicationApiError,
  formatTodayHistoryApiError,
  isMemberApplicationKind,
  isTodayHistoryDuplicateResult,
  isUserNotRegisteredResult,
  isValidMinecraftUsername,
  memberApplicationApiErrorCode,
  memberApplicationKindLabel,
  memberApplicationSubmissionKey,
  normalizeMemberApplicationsConfig,
  parseTodayHistoryDateInput,
  resolveMemberApplicationsApiConfig,
  resolveMemberApplicationsSubmitApiConfig,
  MemberApplicationSubmissionGuard,
  MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  MEMBER_APPLICATIONS_PORTAL_URL,
  MINECRAFT_LINK_SUCCESS_MESSAGE,
  TODAY_HISTORY_SUBMIT_PATH,
  TODAY_HISTORY_UNAVAILABLE_MESSAGE,
  type MemberApplicationsApiResult,
} from './member-applications-core.js';

const apiConfig = { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' };

describe('normalizeMemberApplicationsConfig', () => {
  it('未設定では既定値 (有効・WL申請有効・パネル未設定) になる', () => {
    expect(normalizeMemberApplicationsConfig(undefined)).toEqual({
      enabled: true,
      panelChannelId: null,
      staffRoleIds: [],
      enabledKinds: ['minecraft-link'],
    });
  });

  it('種別フラグ OFF で enabledKinds から外れる', () => {
    const config = normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false });
    expect(config.enabledKinds).toEqual([]);
  });

  it('不正な値は落とし、staffRoleIds は重複除去と上限が効く', () => {
    const config = normalizeMemberApplicationsConfig({
      enabled: 'yes',
      panelChannelId: 'not-a-snowflake',
      staffRoleIds: ['123', '123', 'abc', 456],
    });
    expect(config.enabled).toBe(false);
    expect(config.panelChannelId).toBeNull();
    expect(config.staffRoleIds).toEqual(['123']);
  });

  it('panelChannelId は snowflake のときだけ通す', () => {
    expect(
      normalizeMemberApplicationsConfig({ panelChannelId: '123456789012345678' }).panelChannelId,
    ).toBe('123456789012345678');
  });
});

describe('buildMemberApplicationsPanelEmbed', () => {
  it('有効な種別の説明と、末尾にポータル登録リンクのフィールドを持つ', () => {
    const embed = buildMemberApplicationsPanelEmbed(normalizeMemberApplicationsConfig({}));
    const fields = embed.fields ?? [];
    expect(fields.map((field) => field.name)).toContain('Minecraft連携申請');
    const last = fields[fields.length - 1]!;
    expect(last.name).toBe('ポータル未登録の方');
    expect(last.value).toContain(MEMBER_APPLICATIONS_PORTAL_URL);
  });

  it('種別が無効ならそのフィールドは出ないが登録リンクは残る', () => {
    const embed = buildMemberApplicationsPanelEmbed(
      normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false }),
    );
    const names = (embed.fields ?? []).map((field) => field.name);
    expect(names).not.toContain('Minecraft連携申請');
    expect(names).toContain('ポータル未登録の方');
  });
});

describe('resolveMemberApplicationsApiConfig', () => {
  it('URL とシークレットが揃えば末尾スラッシュを除いて返す', () => {
    expect(
      resolveMemberApplicationsApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test/',
        HERTA_MINECRAFT_SYNC_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.example.test', secret: 'secret' });
  });

  it('どちらか欠ければ null (fail-closed)', () => {
    expect(resolveMemberApplicationsApiConfig({})).toBeNull();
    expect(
      resolveMemberApplicationsApiConfig({ IVRM_WEB_API_BASE_URL: 'https://api.example.test' }),
    ).toBeNull();
    expect(resolveMemberApplicationsApiConfig({ HERTA_MINECRAFT_SYNC_SECRET: 'x' })).toBeNull();
  });

  it('https 以外 (localhost を除く) は弾く', () => {
    expect(
      resolveMemberApplicationsApiConfig({
        IVRM_WEB_API_BASE_URL: 'http://api.example.test',
        HERTA_MINECRAFT_SYNC_SECRET: 'secret',
      }),
    ).toBeNull();
  });
});

describe('buildMemberApplicationsApiRequest', () => {
  it('minecraft-status と同じ署名形式 (`${timestamp}.${eventId}.POST.${path}.${body}`) で署名する', () => {
    const fields = { discordUserId: '111', guildId: '222', minecraftUsername: 'Steve' };
    const request = buildMemberApplicationsApiRequest(
      apiConfig,
      '/minecraft/bot/link/request',
      fields,
      { timestamp: '1735689600000', eventId: 'mapp-test-event' },
    );
    const body = JSON.stringify(fields);
    const expected = createHmac('sha256', 'test-secret')
      .update(`1735689600000.mapp-test-event.POST./minecraft/bot/link/request.${body}`)
      .digest('hex');
    expect(request.url).toBe('https://api.example.test/minecraft/bot/link/request');
    expect(request.init.method).toBe('POST');
    expect(request.init.body).toBe(body);
    expect(request.init.headers['X-IVRM-Timestamp']).toBe('1735689600000');
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('mapp-test-event');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
  });
});

describe('formatMemberApplicationApiError', () => {
  const result = (status: number, code?: string): MemberApplicationsApiResult => ({
    ok: false,
    status,
    data: code ? { code } : null,
  });

  it('user_not_registered は precedent の誘導文になる', () => {
    expect(formatMemberApplicationApiError(result(404, 'user_not_registered'))).toBe(
      MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
    );
    expect(isUserNotRegisteredResult(result(404, 'user_not_registered'))).toBe(true);
    expect(memberApplicationApiErrorCode(result(404, 'user_not_registered'))).toBe(
      'user_not_registered',
    );
  });

  it('pending 重複は申請中である旨の文面になる', () => {
    expect(formatMemberApplicationApiError(result(409, 'pending_request_exists'))).toContain(
      'すでに連携申請中です',
    );
  });

  it('pending 重複の文面には状態確認用に Minecraft ポータル URL が併記される', () => {
    const message = formatMemberApplicationApiError(result(409, 'pending_request_exists'));
    expect(message).toContain(MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL);
    expect(message).toContain('/mc link');
  });

  it('プロフィール未検出と接続不能を区別する', () => {
    expect(formatMemberApplicationApiError(result(404, 'minecraft_profile_not_found'))).toContain(
      '見つかりませんでした',
    );
    expect(formatMemberApplicationApiError(result(0))).toContain('接続できませんでした');
  });

  it('未知のコードはコード付きの汎用文になる', () => {
    expect(formatMemberApplicationApiError(result(500, 'something_new'))).toContain(
      'something_new',
    );
    expect(formatMemberApplicationApiError(result(503))).toContain('HTTP 503');
  });
});

describe('MINECRAFT_LINK_SUCCESS_MESSAGE', () => {
  it('状態確認用に Minecraft ポータル URL が併記され、/mc link は選択肢として残る', () => {
    expect(MINECRAFT_LINK_SUCCESS_MESSAGE).toContain(MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL);
    expect(MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL).toBe('https://member.ivrm.jp/minecraft');
    expect(MINECRAFT_LINK_SUCCESS_MESSAGE).toContain('/mc link');
  });
});

describe('isValidMinecraftUsername', () => {
  it('3〜16文字の英数字とアンダースコアを通す', () => {
    expect(isValidMinecraftUsername('Steve')).toBe(true);
    expect(isValidMinecraftUsername('a_b_1')).toBe(true);
    expect(isValidMinecraftUsername('ab')).toBe(false);
    expect(isValidMinecraftUsername('a'.repeat(17))).toBe(false);
    expect(isValidMinecraftUsername('bad name')).toBe(false);
    expect(isValidMinecraftUsername('bad-name')).toBe(false);
    expect(isValidMinecraftUsername('')).toBe(false);
  });
});

describe('MemberApplicationSubmissionGuard', () => {
  it('処理中は同じキーの再取得を拒否し、解放後は再取得できる', () => {
    const guard = new MemberApplicationSubmissionGuard();
    const key = memberApplicationSubmissionKey('g1', 'u1', 'minecraft-link');
    expect(guard.tryAcquire(key)).toBe(true);
    expect(guard.isInFlight(key)).toBe(true);
    expect(guard.tryAcquire(key)).toBe(false);
    guard.release(key);
    expect(guard.isInFlight(key)).toBe(false);
    expect(guard.tryAcquire(key)).toBe(true);
  });

  it('キー (guild/user/kind) が違えば干渉しない', () => {
    const guard = new MemberApplicationSubmissionGuard();
    expect(guard.tryAcquire(memberApplicationSubmissionKey('g1', 'u1', 'minecraft-link'))).toBe(
      true,
    );
    expect(guard.tryAcquire(memberApplicationSubmissionKey('g1', 'u2', 'minecraft-link'))).toBe(
      true,
    );
    expect(guard.tryAcquire(memberApplicationSubmissionKey('g2', 'u1', 'minecraft-link'))).toBe(
      true,
    );
  });
});

describe('isMemberApplicationKind / memberApplicationKindLabel', () => {
  it('既知の種別だけを通す', () => {
    expect(isMemberApplicationKind('minecraft-link')).toBe(true);
    expect(isMemberApplicationKind('daily-quiz')).toBe(false);
    expect(isMemberApplicationKind(undefined)).toBe(false);
    expect(memberApplicationKindLabel('minecraft-link')).toBe('Minecraft連携申請');
  });
});

describe('今日は何の日 (S3)', () => {
  it('種別として認識され、ラベルが返る', () => {
    expect(isMemberApplicationKind('today-history')).toBe(true);
    expect(memberApplicationKindLabel('today-history')).toBe('今日は何の日を投稿');
  });

  it('既定では無効 (opt-in) で、todayHistoryEnabled=true で有効になる', () => {
    expect(normalizeMemberApplicationsConfig({}).enabledKinds).toEqual(['minecraft-link']);
    expect(normalizeMemberApplicationsConfig({ todayHistoryEnabled: true }).enabledKinds).toEqual([
      'minecraft-link',
      'today-history',
    ]);
    expect(normalizeMemberApplicationsConfig({ todayHistoryEnabled: false }).enabledKinds).toEqual([
      'minecraft-link',
    ]);
  });

  it('パネル Embed に今日は何の日のフィールドが並ぶ', () => {
    const embed = buildMemberApplicationsPanelEmbed(
      normalizeMemberApplicationsConfig({ todayHistoryEnabled: true }),
    );
    const names = (embed.fields ?? []).map((field) => field.name);
    expect(names).toContain('今日は何の日を投稿');
    expect(names[names.length - 1]).toBe('ポータル未登録の方');
  });
});

describe('resolveMemberApplicationsSubmitApiConfig', () => {
  it('URL と Submit 用シークレットが揃えば返す', () => {
    expect(
      resolveMemberApplicationsSubmitApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test/',
        HERTA_SUBMIT_BOT_SECRET: 'submit-secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.example.test', secret: 'submit-secret' });
  });

  it('Minecraft 系のシークレットでは代替できない (系統別シークレット)', () => {
    expect(
      resolveMemberApplicationsSubmitApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test',
        HERTA_MINECRAFT_SYNC_SECRET: 'mc-secret',
      }),
    ).toBeNull();
    expect(resolveMemberApplicationsSubmitApiConfig({})).toBeNull();
  });
});

describe('parseTodayHistoryDateInput', () => {
  it('MM-DD は毎年 (annual) として解釈する', () => {
    expect(parseTodayHistoryDateInput('12-25')).toEqual({
      recurrence: 'annual',
      monthDay: '12-25',
      exactDate: null,
    });
    expect(parseTodayHistoryDateInput(' 02-29 ')).toEqual({
      recurrence: 'annual',
      monthDay: '02-29',
      exactDate: null,
    });
  });

  it('YYYY-MM-DD は単発 (once) として解釈する', () => {
    expect(parseTodayHistoryDateInput('2026-12-25')).toEqual({
      recurrence: 'once',
      monthDay: null,
      exactDate: '2026-12-25',
    });
    expect(parseTodayHistoryDateInput('2024-02-29')).toEqual({
      recurrence: 'once',
      monthDay: null,
      exactDate: '2024-02-29',
    });
  });

  it('形式違いと実在しない日付は null', () => {
    expect(parseTodayHistoryDateInput('')).toBeNull();
    expect(parseTodayHistoryDateInput('12/25')).toBeNull();
    expect(parseTodayHistoryDateInput('2026-1-5')).toBeNull();
    expect(parseTodayHistoryDateInput('13-01')).toBeNull();
    expect(parseTodayHistoryDateInput('02-30')).toBeNull();
    expect(parseTodayHistoryDateInput('2026-02-29')).toBeNull();
    expect(parseTodayHistoryDateInput('2026-13-01')).toBeNull();
  });
});

describe('callMemberApplicationsSubmitApi', () => {
  it('指定した eventId がヘッダと署名に使われる (API 側の冪等キー)', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({ status: 'ok' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await callMemberApplicationsSubmitApi(
        apiConfig,
        TODAY_HISTORY_SUBMIT_PATH,
        { discordUserId: '111', guildId: '222', entry: { title: 't' } },
        { eventId: 'mapp-th-interaction-1' },
      );
      expect(result.ok).toBe(true);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        { headers: Record<string, string>; body: string },
      ];
      expect(url).toBe('https://api.example.test/submit/bot/today-history');
      expect(init.headers['X-IVRM-Event-Id']).toBe('mapp-th-interaction-1');
      const expected = createHmac('sha256', 'test-secret')
        .update(
          `${init.headers['X-IVRM-Timestamp']}.mapp-th-interaction-1.POST./submit/bot/today-history.${init.body}`,
        )
        .digest('hex');
      expect(init.headers['X-IVRM-Signature']).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('formatTodayHistoryApiError', () => {
  const result = (
    status: number,
    code?: string,
    extra?: Record<string, unknown>,
  ): MemberApplicationsApiResult => ({
    ok: false,
    status,
    data: { ...(code ? { code } : {}), ...extra },
  });

  it('user_not_registered は WL と同じ誘導文になる', () => {
    expect(formatTodayHistoryApiError(result(404, 'user_not_registered'))).toBe(
      MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
    );
  });

  it('today_history_unavailable は設定待ちの文面になる', () => {
    expect(formatTodayHistoryApiError(result(503, 'today_history_unavailable'))).toBe(
      TODAY_HISTORY_UNAVAILABLE_MESSAGE,
    );
  });

  it('invalid_entry は該当項目を日本語ラベルで明示する', () => {
    const message = formatTodayHistoryApiError(
      result(422, 'invalid_entry', {
        details: {
          errors: [
            { field: 'sourceUrl', message: 'Source URL must be a valid https URL.' },
            { field: 'monthDay', message: 'Annual entries need a valid MM-DD monthDay.' },
          ],
        },
      }),
    );
    expect(message).toContain('出典URL');
    expect(message).toContain('日付');
    expect(message).not.toContain('Source URL must be');
  });

  it('競合と接続不能を区別する', () => {
    expect(formatTodayHistoryApiError(result(409, 'today_history_transition_conflict'))).toContain(
      '処理中です',
    );
    expect(formatTodayHistoryApiError(result(0))).toContain('接続できませんでした');
  });

  it('duplicate フラグを検出できる', () => {
    expect(
      isTodayHistoryDuplicateResult({ ok: true, status: 200, data: { duplicate: true } }),
    ).toBe(true);
    expect(isTodayHistoryDuplicateResult({ ok: true, status: 201, data: {} })).toBe(false);
  });
});
