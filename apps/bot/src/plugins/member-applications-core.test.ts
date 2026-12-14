import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDailyQuizSubmissionFields,
  buildMemberApplicationsApiRequest,
  buildMemberApplicationsPanelEmbed,
  buildProfileSubmissionFields,
  callMemberApplicationsSubmitApi,
  formatMemberApplicationApiError,
  formatMemberApplicationSubmitApiError,
  formatProfileApiError,
  formatTodayHistoryApiError,
  isMemberApplicationKind,
  isTodayHistoryDuplicateResult,
  isUserNotRegisteredResult,
  isValidMinecraftUsername,
  memberApplicationApiErrorCode,
  memberApplicationKindLabel,
  memberApplicationSubmissionKey,
  normalizeMemberApplicationsConfig,
  parseSubmitBotDailyQuizEnabled,
  parseSubmitBotProfileEnabled,
  parseTodayHistoryDateInput,
  resolveMemberApplicationsApiConfig,
  resolveMemberApplicationsSubmitApiConfig,
  MemberApplicationSubmissionGuard,
  DAILY_QUIZ_NOT_ENABLED_MESSAGE,
  MEMBER_APPLICATIONS_DAILY_QUIZ_SUBMISSIONS_URL,
  MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  MEMBER_APPLICATIONS_PORTAL_URL,
  MINECRAFT_LINK_SUCCESS_MESSAGE,
  PROFILE_NOT_ENABLED_MESSAGE,
  PROFILE_OPTIONAL_FIELDS_NOTICE,
  PROFILE_SUBMIT_PATH,
  PROFILE_UNAVAILABLE_MESSAGE,
  TODAY_HISTORY_SUBMIT_PATH,
  TODAY_HISTORY_UNAVAILABLE_MESSAGE,
  type MemberApplicationsApiResult,
} from './member-applications-core.js';

const apiConfig = { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' };

describe('normalizeMemberApplicationsConfig', () => {
  it('未設定では既定値 (有効・全種別有効・パネル未設定) になる', () => {
    expect(normalizeMemberApplicationsConfig(undefined)).toEqual({
      enabled: true,
      panelChannelId: null,
      staffRoleIds: [],
      enabledKinds: ['minecraft-link', 'daily-quiz'],
    });
  });

  it('種別フラグ OFF で enabledKinds から外れる', () => {
    expect(normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false }).enabledKinds).toEqual(
      ['daily-quiz'],
    );
    expect(normalizeMemberApplicationsConfig({ dailyQuizEnabled: false }).enabledKinds).toEqual([
      'minecraft-link',
    ]);
    expect(
      normalizeMemberApplicationsConfig({
        minecraftLinkEnabled: false,
        dailyQuizEnabled: false,
      }).enabledKinds,
    ).toEqual([]);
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
    expect(fields.map((field) => field.name)).toContain('デイリー問題を投稿');
    const dailyQuiz = fields.find((field) => field.name === 'デイリー問題を投稿')!;
    expect(dailyQuiz.value).toContain(
      `画像・音声・動画ファイルを使った問題を登録したい方は[こちら](${MEMBER_APPLICATIONS_DAILY_QUIZ_SUBMISSIONS_URL})から提出してください`,
    );
    expect(MEMBER_APPLICATIONS_DAILY_QUIZ_SUBMISSIONS_URL).toBe(
      'https://member.ivrm.jp/daily-quiz-submissions',
    );
    const last = fields[fields.length - 1]!;
    expect(last.name).toBe('ポータル未登録の方');
    expect(last.value).toContain(MEMBER_APPLICATIONS_PORTAL_URL);
  });

  it('種別が無効ならそのフィールドは出ないが登録リンクは残る', () => {
    const embed = buildMemberApplicationsPanelEmbed(
      normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false, dailyQuizEnabled: false }),
    );
    const names = (embed.fields ?? []).map((field) => field.name);
    expect(names).not.toContain('Minecraft連携申請');
    expect(names).not.toContain('デイリー問題を投稿');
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

  it('idempotencyKey を渡すと Idempotency-Key ヘッダが付く (署名対象は body のみで不変)', () => {
    const request = buildMemberApplicationsApiRequest(
      apiConfig,
      '/submit/bot/daily-quiz',
      { discordUserId: '111', guildId: '222' },
      { timestamp: '1735689600000', eventId: 'mapp-test-event', idempotencyKey: 'interaction-1' },
    );
    expect(request.init.headers['Idempotency-Key']).toBe('interaction-1');
    const without = buildMemberApplicationsApiRequest(
      apiConfig,
      '/submit/bot/daily-quiz',
      { discordUserId: '111', guildId: '222' },
      { timestamp: '1735689600000', eventId: 'mapp-test-event' },
    );
    expect(without.init.headers['Idempotency-Key']).toBeUndefined();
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
    expect(isMemberApplicationKind('daily-quiz')).toBe(true);
    expect(isMemberApplicationKind('today-history')).toBe(true);
    expect(isMemberApplicationKind(undefined)).toBe(false);
    expect(memberApplicationKindLabel('minecraft-link')).toBe('Minecraft連携申請');
    expect(memberApplicationKindLabel('daily-quiz')).toBe('デイリー問題を投稿');
    expect(memberApplicationKindLabel('today-history')).toBe('今日は何の日を投稿');
  });
});

describe('resolveMemberApplicationsSubmitApiConfig', () => {
  it('Submit Bot API の共有鍵 (HERTA_SUBMIT_BOT_SECRET) を使う', () => {
    expect(
      resolveMemberApplicationsSubmitApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test/',
        HERTA_SUBMIT_BOT_SECRET: 'submit-secret',
        HERTA_MINECRAFT_SYNC_SECRET: 'other-secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.example.test', secret: 'submit-secret' });
  });

  it('Minecraft 系の鍵だけでは null (系統別シークレット)', () => {
    expect(
      resolveMemberApplicationsSubmitApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test',
        HERTA_MINECRAFT_SYNC_SECRET: 'other-secret',
      }),
    ).toBeNull();
  });
});

describe('buildDailyQuizSubmissionFields', () => {
  const base = {
    question: '日本の首都はどこでしょう？',
    choicesText: '東京\n大阪\n京都\n札幌',
    correctAnswer: '1',
    explanation: '日本の首都は東京です。',
    category: 'quiz',
  };

  it('5欄を API の下書き形へ変換する (正解番号は 0 始まり)', () => {
    expect(buildDailyQuizSubmissionFields(base)).toEqual({
      ok: true,
      fields: {
        question: '日本の首都はどこでしょう？',
        choices: ['東京', '大阪', '京都', '札幌'],
        correctChoiceIndex: 0,
        explanation: '日本の首都は東京です。',
        category: 'quiz',
      },
    });
  });

  it('全角の正解番号と日本語カテゴリを正規化する', () => {
    const built = buildDailyQuizSubmissionFields({
      ...base,
      correctAnswer: '３',
      category: 'なぞなぞ',
    });
    expect(built).toMatchObject({
      ok: true,
      fields: { correctChoiceIndex: 2, category: 'riddle' },
    });
  });

  it('選択肢が4つでなければ個数を明示して弾く', () => {
    const built = buildDailyQuizSubmissionFields({ ...base, choicesText: '東京\n大阪\n京都' });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.error).toContain('現在 3 個');
  });

  it('正解番号とカテゴリの不正を項目名付きで弾く', () => {
    const badAnswer = buildDailyQuizSubmissionFields({ ...base, correctAnswer: '5' });
    expect(badAnswer.ok).toBe(false);
    if (!badAnswer.ok) expect(badAnswer.error).toContain('正解番号');
    const badCategory = buildDailyQuizSubmissionFields({ ...base, category: 'trivia' });
    expect(badCategory.ok).toBe(false);
    if (!badCategory.ok) expect(badCategory.error).toContain('カテゴリ');
  });

  it('末尾の空行は選択肢として数えない', () => {
    const built = buildDailyQuizSubmissionFields({
      ...base,
      choicesText: '東京\n大阪\n京都\n札幌\n',
    });
    expect(built.ok).toBe(true);
  });
});

describe('parseSubmitBotDailyQuizEnabled', () => {
  it('account 応答の submissions.dailyQuiz を読む', () => {
    expect(
      parseSubmitBotDailyQuizEnabled({ registered: true, submissions: { dailyQuiz: true } }),
    ).toBe(true);
    expect(
      parseSubmitBotDailyQuizEnabled({ registered: true, submissions: { dailyQuiz: false } }),
    ).toBe(false);
  });

  it('形が不明なら null', () => {
    expect(parseSubmitBotDailyQuizEnabled(null)).toBeNull();
    expect(parseSubmitBotDailyQuizEnabled({ registered: false })).toBeNull();
    expect(parseSubmitBotDailyQuizEnabled({ registered: true, submissions: {} })).toBeNull();
  });
});

describe('formatMemberApplicationSubmitApiError', () => {
  const result = (status: number, code?: string): MemberApplicationsApiResult => ({
    ok: false,
    status,
    data: code ? { code } : null,
  });

  it('submissions_not_enabled は受付停止の文面になる', () => {
    expect(formatMemberApplicationSubmitApiError(result(503, 'submissions_not_enabled'))).toBe(
      DAILY_QUIZ_NOT_ENABLED_MESSAGE,
    );
  });

  it('invalid_quiz は確認すべき項目を列挙する', () => {
    const message = formatMemberApplicationSubmitApiError(result(422, 'invalid_quiz'));
    expect(message).toContain('選択肢は4つ');
    expect(message).toContain('riddle');
  });

  it('media_requires_web は Web 提出へ誘導する', () => {
    expect(formatMemberApplicationSubmitApiError(result(422, 'media_requires_web'))).toContain(
      'Web ポータルから提出してください',
    );
  });

  it('user_not_registered は precedent の誘導文になる', () => {
    expect(formatMemberApplicationSubmitApiError(result(404, 'user_not_registered'))).toBe(
      MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
    );
  });
});

describe('今日は何の日 (S3)', () => {
  it('種別として認識され、ラベルが返る', () => {
    expect(isMemberApplicationKind('today-history')).toBe(true);
    expect(memberApplicationKindLabel('today-history')).toBe('今日は何の日を投稿');
  });

  it('既定では無効 (opt-in) で、todayHistoryEnabled=true で有効になる', () => {
    expect(normalizeMemberApplicationsConfig({}).enabledKinds).toEqual([
      'minecraft-link',
      'daily-quiz',
    ]);
    expect(normalizeMemberApplicationsConfig({ todayHistoryEnabled: true }).enabledKinds).toEqual([
      'minecraft-link',
      'daily-quiz',
      'today-history',
    ]);
    expect(normalizeMemberApplicationsConfig({ todayHistoryEnabled: false }).enabledKinds).toEqual([
      'minecraft-link',
      'daily-quiz',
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

describe('プロフィール申請 (S4)', () => {
  it('種別として認識され、ラベルが返る', () => {
    expect(isMemberApplicationKind('profile')).toBe(true);
    expect(memberApplicationKindLabel('profile')).toBe('プロフィール申請');
  });

  it('既定では無効 (opt-in) で、profileEnabled=true で有効になる', () => {
    expect(normalizeMemberApplicationsConfig({}).enabledKinds).not.toContain('profile');
    expect(normalizeMemberApplicationsConfig({ profileEnabled: true }).enabledKinds).toEqual([
      'minecraft-link',
      'daily-quiz',
      'profile',
    ]);
    expect(normalizeMemberApplicationsConfig({ profileEnabled: false }).enabledKinds).not.toContain(
      'profile',
    );
  });

  it('パネル Embed にプロフィール申請のフィールドと Web 追記案内が並ぶ', () => {
    const embed = buildMemberApplicationsPanelEmbed(
      normalizeMemberApplicationsConfig({ profileEnabled: true }),
    );
    const profile = (embed.fields ?? []).find((field) => field.name === 'プロフィール申請');
    expect(profile).toBeDefined();
    expect(profile!.value).toContain('Web ポータルで追記できます');
    const names = (embed.fields ?? []).map((field) => field.name);
    expect(names[names.length - 1]).toBe('ポータル未登録の方');
  });
});

describe('parseSubmitBotProfileEnabled', () => {
  it('account 応答の submissions.profile を読む', () => {
    expect(parseSubmitBotProfileEnabled({ registered: true, submissions: { profile: true } })).toBe(
      true,
    );
    expect(
      parseSubmitBotProfileEnabled({ registered: true, submissions: { profile: false } }),
    ).toBe(false);
  });

  it('形が不明なら null', () => {
    expect(parseSubmitBotProfileEnabled(null)).toBeNull();
    expect(parseSubmitBotProfileEnabled({ registered: false })).toBeNull();
    expect(parseSubmitBotProfileEnabled({ registered: true, submissions: {} })).toBeNull();
    expect(
      parseSubmitBotProfileEnabled({ registered: true, submissions: { dailyQuiz: true } }),
    ).toBeNull();
  });
});

describe('buildProfileSubmissionFields', () => {
  const base = {
    displayName: 'テスト太郎',
    slug: 'test-taro',
    birthday: '2000-01-01',
    favoriteGame: '原神',
    shortBio: 'よろしくお願いします。',
  };

  it('必須5欄を下書き形へ変換する (前後空白は除去)', () => {
    expect(buildProfileSubmissionFields({ ...base, displayName: ' テスト太郎 ' })).toEqual({
      ok: true,
      fields: base,
    });
  });

  it('slug は Web と同じく小文字化して送る', () => {
    const built = buildProfileSubmissionFields({ ...base, slug: 'Test-Taro' });
    expect(built).toMatchObject({ ok: true, fields: { slug: 'test-taro' } });
  });

  it('slug の形式不正 (短すぎ・連続ハイフン・記号) は項目名付きで弾く', () => {
    for (const slug of ['ab', 'a--b', '-abc', 'abc-', 'a_b', 'a'.repeat(41)]) {
      const built = buildProfileSubmissionFields({ ...base, slug });
      expect(built.ok).toBe(false);
      if (!built.ok) expect(built.error).toContain('slug');
    }
  });

  it('誕生日は形式違い・実在しない日付・未来日を弾く', () => {
    for (const birthday of ['2000/01/01', '2000-1-1', '2001-02-29', '2999-01-01', '']) {
      const built = buildProfileSubmissionFields({ ...base, birthday });
      expect(built.ok).toBe(false);
      if (!built.ok) expect(built.error).toContain('誕生日');
    }
    expect(buildProfileSubmissionFields({ ...base, birthday: '2000-02-29' }).ok).toBe(true);
  });

  it('空欄は項目名付きで弾く', () => {
    const noName = buildProfileSubmissionFields({ ...base, displayName: ' ' });
    expect(noName.ok).toBe(false);
    if (!noName.ok) expect(noName.error).toContain('表示名');
    const noGame = buildProfileSubmissionFields({ ...base, favoriteGame: '' });
    expect(noGame.ok).toBe(false);
    if (!noGame.ok) expect(noGame.error).toContain('好きなゲーム');
    const noBio = buildProfileSubmissionFields({ ...base, shortBio: '' });
    expect(noBio.ok).toBe(false);
    if (!noBio.ok) expect(noBio.error).toContain('自己紹介');
  });
});

describe('formatProfileApiError', () => {
  const result = (
    status: number,
    code?: string,
    extra?: Record<string, unknown>,
  ): MemberApplicationsApiResult => ({
    ok: false,
    status,
    data: { ...(code ? { code } : {}), ...extra },
  });

  it('user_not_registered は他種別と同じ誘導文になる', () => {
    expect(formatProfileApiError(result(404, 'user_not_registered'))).toBe(
      MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
    );
  });

  it('submissions_not_enabled / profile_unavailable はそれぞれの文面になる', () => {
    expect(formatProfileApiError(result(503, 'submissions_not_enabled'))).toBe(
      PROFILE_NOT_ENABLED_MESSAGE,
    );
    expect(formatProfileApiError(result(503, 'profile_unavailable'))).toBe(
      PROFILE_UNAVAILABLE_MESSAGE,
    );
  });

  it('invalid_profile は該当項目を日本語ラベルで明示する', () => {
    const message = formatProfileApiError(
      result(422, 'invalid_profile', {
        details: {
          errors: [
            { field: 'slug', message: 'slug must be 3-40 lowercase letters...' },
            { field: 'birthday', message: 'birthday must be a valid YYYY-MM-DD date...' },
          ],
        },
      }),
    );
    expect(message).toContain('slug');
    expect(message).toContain('誕生日');
    expect(message).not.toContain('must be');
  });

  it('接続不能と未知コードを区別する', () => {
    expect(formatProfileApiError(result(0))).toContain('接続できませんでした');
    expect(formatProfileApiError(result(500, 'something_new'))).toContain('something_new');
  });

  it('提出パスと任意項目の案内文が想定どおりである', () => {
    expect(PROFILE_SUBMIT_PATH).toBe('/submit/bot/profile');
    expect(PROFILE_OPTIONAL_FIELDS_NOTICE).toContain('Web ポータルで追記できます');
    expect(PROFILE_OPTIONAL_FIELDS_NOTICE).toContain(MEMBER_APPLICATIONS_PORTAL_URL);
  });
});
