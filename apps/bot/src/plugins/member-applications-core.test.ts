import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildMemberApplicationsApiRequest,
  buildMemberApplicationsPanelEmbed,
  formatMemberApplicationApiError,
  isMemberApplicationKind,
  isUserNotRegisteredResult,
  isValidMinecraftUsername,
  memberApplicationApiErrorCode,
  memberApplicationKindLabel,
  memberApplicationSubmissionKey,
  normalizeMemberApplicationsConfig,
  resolveMemberApplicationsApiConfig,
  MemberApplicationSubmissionGuard,
  MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  MEMBER_APPLICATIONS_PORTAL_URL,
  MINECRAFT_LINK_SUCCESS_MESSAGE,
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
