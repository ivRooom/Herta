import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { submissionReviewManifest } from '@herta/plugin-catalog';
import {
  buildSubmissionReviewApiRequest,
  buildSubmissionReviewApproveModal,
  buildSubmissionReviewButtons,
  buildSubmissionReviewEmbed,
  buildSubmissionReviewNoticeEmbed,
  buildSubmissionReviewProcessedEmbed,
  buildSubmissionReviewReturnModal,
  canReviewSubmissions,
  collectSubmissionNotificationTimes,
  formatRewardPoints,
  formatSubmissionReviewApiError,
  handleSubmissionReviewComponent,
  normalizeSubmissionReviewConfig,
  orderSubmissionReviewOperatorCandidates,
  parseReviewPointsInput,
  parseSubmissionReviewComponentId,
  parseSubmissionReviewPending,
  rememberSubmissionReviewOperator,
  resolveSubmissionReviewApiConfig,
  runSubmissionReviewCycle,
  selectSubmissionNotifications,
  stopNotificationWorker,
  submissionReviewKey,
  type SubmissionReviewPendingItem,
} from './submission-review.js';

const approverRoleId = '222222222222222222';
const guildId = '964326043420872704';
const opsChannelId = '1573128498623676446';
const botUserId = '999999999999999999';
const operatorId = '111111111111111111';

const dailyItem: SubmissionReviewPendingItem = {
  kind: 'daily_quiz',
  id: 'dqs_1',
  state: 'submitted',
  title: '日本の首都はどこ？',
  authorDisplayName: 'member-a',
  authorDiscordUserId: '333333333333333333',
  submittedAt: '2026-11-25T00:00:00.000Z',
  reviewLink: 'https://admin.ivrm.jp/daily-quiz-reviews',
  canReview: true,
  daily: {
    question: '日本の首都はどこ？',
    choices: ['大阪', '東京', '名古屋', '福岡'],
    correctChoiceIndex: 1,
    explanation: '東京です',
    category: 'quiz',
    quizId: 'community_abc',
  },
  today: null,
  profile: null,
};

const todayItem: SubmissionReviewPendingItem = {
  kind: 'today_history',
  id: 'the_1',
  state: 'pending_review',
  title: 'テスト記念日',
  authorDisplayName: 'member-b',
  authorDiscordUserId: '444444444444444444',
  submittedAt: '2026-11-25T01:00:00.000Z',
  reviewLink: 'https://admin.ivrm.jp/today-history',
  canReview: true,
  daily: null,
  today: {
    summary: 'テストの記念日です',
    category: 'game',
    recurrence: 'annual',
    monthDay: '11-25',
    exactDate: null,
    originYear: 2020,
    sourceUrl: 'https://example.com/source',
    sourceLabel: '公式',
  },
  profile: null,
};

const profileItem: SubmissionReviewPendingItem = {
  kind: 'member_profile',
  id: '11111111-2222-4333-8444-555555555555',
  state: 'pending_review',
  title: '新しい表示名',
  authorDisplayName: '新しい表示名',
  // P1 の最小化ペイロードに authorDiscordUserId は無い (本人通知は Web 側経路)
  authorDiscordUserId: null,
  submittedAt: '2026-11-25T01:30:00.000Z',
  reviewLink:
    'https://admin.ivrm.jp/member-profile-reviews?review=11111111-2222-4333-8444-555555555555',
  canReview: true,
  daily: null,
  today: null,
  profile: {
    reviewType: 'update',
    slug: 'new-slug',
    changedFields: ['表示名', '好きなゲーム'],
    applicationNumber: null,
  },
};

const profilePendingEntry = (overrides: Record<string, unknown> = {}) => ({
  kind: 'member_profile',
  id: profileItem.id,
  state: 'pending_review',
  reviewType: 'update',
  authorDisplayName: '新しい表示名',
  slug: 'new-slug',
  changedFields: ['表示名', '好きなゲーム'],
  applicationNumber: null,
  canReview: true,
  submittedAt: '2026-11-25T01:30:00.000Z',
  createdAt: '2026-11-25T01:30:00.000Z',
  reviewLink: profileItem.reviewLink,
  ...overrides,
});

describe('parseSubmissionReviewComponentId', () => {
  it('dqr / thr の全アクションを解析する', () => {
    expect(parseSubmissionReviewComponentId('dqr:approve:dqs_1')).toEqual({
      kind: 'daily_quiz',
      action: 'approve',
      id: 'dqs_1',
    });
    expect(parseSubmissionReviewComponentId('thr:approve-custom:the_1')).toEqual({
      kind: 'today_history',
      action: 'approve-custom',
      id: 'the_1',
    });
    expect(parseSubmissionReviewComponentId('dqr:return:dqs_1')?.action).toBe('return');
    expect(parseSubmissionReviewComponentId('thr:status:the_1')?.action).toBe('status');
    expect(parseSubmissionReviewComponentId('dqr:approve-submit:dqs_1')?.action).toBe(
      'approve-submit',
    );
    expect(parseSubmissionReviewComponentId('thr:return-submit:the_1')?.action).toBe(
      'return-submit',
    );
    expect(parseSubmissionReviewComponentId(`pfr:approve:${profileItem.id}`)).toEqual({
      kind: 'member_profile',
      action: 'approve',
      id: profileItem.id,
    });
    expect(parseSubmissionReviewComponentId(`pfr:return:${profileItem.id}`)?.action).toBe('return');
    expect(parseSubmissionReviewComponentId(`pfr:status:${profileItem.id}`)?.action).toBe('status');
    expect(parseSubmissionReviewComponentId(`pfr:return-submit:${profileItem.id}`)?.action).toBe(
      'return-submit',
    );
  });

  it('未知の prefix / アクション / ID 欠落は null', () => {
    expect(parseSubmissionReviewComponentId('mcw:approve:x')).toBeNull();
    expect(parseSubmissionReviewComponentId('dqr:unknown:dqs_1')).toBeNull();
    expect(parseSubmissionReviewComponentId('dqr:approve:')).toBeNull();
    expect(parseSubmissionReviewComponentId('dqr:approve')).toBeNull();
    expect(parseSubmissionReviewComponentId('dqr::dqs_1')).toBeNull();
  });
});

describe('normalizeSubmissionReviewConfig / canReviewSubmissions', () => {
  it('チャンネルIDの形式を検証し、ロールを正規化する', () => {
    const config = normalizeSubmissionReviewConfig({
      enabled: true,
      opsChannelId,
      approverRoleIds: [approverRoleId, approverRoleId, 'bad'],
    });
    expect(config.opsChannelId).toBe(opsChannelId);
    expect(config.approverRoleIds).toEqual([approverRoleId]);
    expect(normalizeSubmissionReviewConfig({ opsChannelId: 'abc' }).opsChannelId).toBe('');
    expect(normalizeSubmissionReviewConfig(null).enabled).toBe(true);
  });

  it('ロール未設定なら全員不可 (fail-closed)', () => {
    const config = normalizeSubmissionReviewConfig({ approverRoleIds: [] });
    expect(canReviewSubmissions({ member: { roles: [approverRoleId] } }, config)).toBe(false);
  });

  it('承認ロールの保持者だけ許可する', () => {
    const config = normalizeSubmissionReviewConfig({ approverRoleIds: [approverRoleId] });
    expect(canReviewSubmissions({ member: { roles: [approverRoleId] } }, config)).toBe(true);
    expect(canReviewSubmissions({ member: { roles: ['555555555555555555'] } }, config)).toBe(false);
    expect(canReviewSubmissions({ member: undefined }, config)).toBe(false);
  });

  it('マニフェストは承認ロールを20件までに制限する (ランタイムの保持上限と一致)', () => {
    const properties = (
      submissionReviewManifest.configSchema as {
        properties?: { approverRoleIds?: { maxItems?: number } };
      }
    ).properties;
    expect(properties?.approverRoleIds?.maxItems).toBe(20);
  });
});

describe('orderSubmissionReviewOperatorCandidates', () => {
  it('以前成功した運営者を先頭にし、残りを開始位置から回転させる', () => {
    expect(
      orderSubmissionReviewOperatorCandidates(['a', 'b', 'c', 'd', 'e', 'f'], 'c', 0, 5),
    ).toEqual(['c', 'a', 'b', 'd', 'e']);
    expect(orderSubmissionReviewOperatorCandidates(['a', 'b', 'c'], null, 2, 5)).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(orderSubmissionReviewOperatorCandidates(['a', 'b'], null, 0, 5)).toEqual(['a', 'b']);
  });
});

describe('Review Bot API クライアント', () => {
  it('env が揃わない場合は null', () => {
    expect(resolveSubmissionReviewApiConfig({})).toBeNull();
    expect(
      resolveSubmissionReviewApiConfig({ IVRM_WEB_API_BASE_URL: 'https://api.example.test' }),
    ).toBeNull();
    expect(
      resolveSubmissionReviewApiConfig({
        IVRM_WEB_API_BASE_URL: 'https://api.example.test/',
        HERTA_REVIEW_BOT_SECRET: 'secret',
      }),
    ).toEqual({ apiBaseUrl: 'https://api.example.test', secret: 'secret' });
  });

  it('署名が S1 (herta-review-service-auth) の形式と一致する', () => {
    const request = buildSubmissionReviewApiRequest(
      { apiBaseUrl: 'https://api.example.test', secret: 'test-secret' },
      '/review/bot/pending',
      { discordUserId: operatorId, guildId, approverRoleVerified: true },
      { timestamp: '1764046800000', eventId: 'sr-test-event' },
    );
    const body = JSON.stringify({
      discordUserId: operatorId,
      guildId,
      approverRoleVerified: true,
    });
    const expected = createHmac('sha256', 'test-secret')
      .update(`1764046800000.sr-test-event.POST./review/bot/pending.${body}`)
      .digest('hex');
    expect(request.url).toBe('https://api.example.test/review/bot/pending');
    expect(request.init.headers['X-IVRM-Signature']).toBe(expected);
    expect(request.init.headers['X-IVRM-Event-Id']).toBe('sr-test-event');
    expect(request.init.body).toBe(body);
  });
});

describe('parseReviewPointsInput', () => {
  it('有効な金額を受け付ける', () => {
    expect(parseReviewPointsInput('5.0')).toEqual({ ok: true, points: 5 });
    expect(parseReviewPointsInput(' 7.5 ')).toEqual({ ok: true, points: 7.5 });
    expect(parseReviewPointsInput('30')).toEqual({ ok: true, points: 30 });
    expect(parseReviewPointsInput('1.0')).toEqual({ ok: true, points: 1 });
  });

  it('範囲外・刻み違反・非数値を弾く', () => {
    expect(parseReviewPointsInput('0.5').ok).toBe(false);
    expect(parseReviewPointsInput('30.5').ok).toBe(false);
    expect(parseReviewPointsInput('7.3').ok).toBe(false);
    expect(parseReviewPointsInput('abc').ok).toBe(false);
    expect(parseReviewPointsInput('').ok).toBe(false);
  });

  it('formatRewardPoints は milli を pt 表示にする', () => {
    expect(formatRewardPoints(5000)).toBe('5.0');
    expect(formatRewardPoints(7500)).toBe('7.5');
  });
});

describe('parseSubmissionReviewPending', () => {
  it('S1 の pending 応答を統一形へ変換する', () => {
    const items = parseSubmissionReviewPending({
      items: [
        {
          kind: 'daily_quiz',
          id: 'dqs_1',
          state: 'submitted',
          authorDisplayName: 'member-a',
          authorDiscordUserId: '333333333333333333',
          submittedAt: '2026-11-25T00:00:00.000Z',
          reviewLink: 'https://admin.ivrm.jp/daily-quiz-reviews',
          quizId: 'community_abc',
          quiz: {
            question: '日本の首都はどこ？',
            choices: ['大阪', '東京', '名古屋', '福岡'],
            correctChoiceIndex: 1,
            explanation: '東京です',
            category: 'quiz',
          },
        },
        {
          kind: 'today_history',
          id: 'the_1',
          state: 'pending_review',
          title: 'テスト記念日',
          summary: 'テストの記念日です',
          category: 'game',
          recurrence: 'annual',
          monthDay: '11-25',
          originYear: 2020,
          sourceUrl: 'https://example.com/source',
          authorDisplayName: 'member-b',
          authorDiscordUserId: '444444444444444444',
          submittedAt: '2026-11-25T01:00:00.000Z',
          createdAt: '2026-11-25T01:00:00.000Z',
          reviewLink: 'https://admin.ivrm.jp/today-history',
          canReview: false,
        },
        { kind: 'unknown', id: 'x' },
        { kind: 'daily_quiz' },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.title).toBe('日本の首都はどこ？');
    expect(items[0]?.daily?.correctChoiceIndex).toBe(1);
    expect(items[1]?.today?.sourceUrl).toBe('https://example.com/source');
    expect(items[1]?.canReview).toBe(false);
  });

  it('P1 のプロフィール項目を最小化形で変換する (中身は保持しない)', () => {
    const items = parseSubmissionReviewPending({
      items: [profilePendingEntry({ canReview: false })],
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe('member_profile');
    expect(items[0]?.title).toBe('新しい表示名');
    expect(items[0]?.profile).toEqual({
      reviewType: 'update',
      slug: 'new-slug',
      changedFields: ['表示名', '好きなゲーム'],
      applicationNumber: null,
    });
    expect(items[0]?.canReview).toBe(false);
    expect(items[0]?.daily).toBeNull();
    expect(items[0]?.today).toBeNull();
    expect(submissionReviewKey(items[0]!)).toBe(`pfr:${profileItem.id}`);
  });
});

describe('Embed / ボタン / モーダル', () => {
  const nowMs = Date.parse('2026-11-25T02:00:00.000Z');

  it('デイリー通知に選択肢・正解・申請ID・審査リンクが入る', () => {
    const embed = buildSubmissionReviewEmbed(dailyItem, nowMs);
    const text = JSON.stringify(embed);
    expect(text).toContain('東京 ✅');
    expect(text).toContain('申請ID: dqs_1');
    expect(text).toContain('種別キー: dqr:dqs_1');
    expect(text).toContain('https://admin.ivrm.jp/daily-quiz-reviews');
    expect(embed.title).toContain('デイリー問題の申請が届きました');
  });

  it('今日は何の日の通知に対象日・出典・出典確認の注記が入る', () => {
    const embed = buildSubmissionReviewEmbed(todayItem, nowMs);
    const text = JSON.stringify(embed);
    expect(text).toContain('https://example.com/source');
    expect(text).toContain('11-25');
    expect(text).toContain('出典を確認済みとして記録');
  });

  it('リマインドはタイトルが変わる', () => {
    const embed = buildSubmissionReviewEmbed(dailyItem, nowMs, 'reminder');
    expect(embed.title).toContain('リマインド');
  });

  it('ボタン行に4ボタン + Webリンクが入る', () => {
    const rows = buildSubmissionReviewButtons(dailyItem);
    const text = JSON.stringify(rows);
    expect(text).toContain('dqr:approve:dqs_1');
    expect(text).toContain('dqr:approve-custom:dqs_1');
    expect(text).toContain('dqr:return:dqs_1');
    expect(text).toContain('dqr:status:dqs_1');
    expect(text).toContain('https://admin.ivrm.jp/daily-quiz-reviews');
    const todayRows = buildSubmissionReviewButtons(todayItem);
    expect(JSON.stringify(todayRows)).toContain('thr:approve:the_1');
  });

  it('モーダルの customId と入力上限が種別に合う', () => {
    const approve = buildSubmissionReviewApproveModal('today_history', 'the_1');
    expect(approve.custom_id).toBe('thr:approve-submit:the_1');
    expect(approve.title).toContain('出典確認済みとして記録');
    const dailyReturn = buildSubmissionReviewReturnModal('daily_quiz', 'dqs_1');
    const todayReturn = buildSubmissionReviewReturnModal('today_history', 'the_1');
    const dailyInput = (dailyReturn.components?.[0] as { components: { max_length?: number }[] })
      .components[0];
    const todayInput = (todayReturn.components?.[0] as { components: { max_length?: number }[] })
      .components[0];
    expect(dailyInput?.max_length).toBe(1000);
    expect(todayInput?.max_length).toBe(500);
  });

  it('プロフィール通知には表示名・slug・種別・変更項目名だけが入る', () => {
    const embed = buildSubmissionReviewEmbed(profileItem, nowMs);
    const text = JSON.stringify(embed);
    expect(embed.title).toContain('プロフィール申請が届きました');
    expect(text).toContain('新しい表示名');
    expect(text).toContain('new-slug');
    expect(text).toContain('更新');
    expect(text).toContain('表示名、好きなゲーム');
    expect(text).toContain(`種別キー: pfr:${profileItem.id}`);
    expect(text).toContain('member-profile-reviews?review=');
    // リマインド (24h) も同じ基盤でタイトルが変わる
    expect(buildSubmissionReviewEmbed(profileItem, nowMs, 'reminder').title).toContain(
      'リマインド',
    );
  });

  it('プロフィールのボタンは承認/却下/状況確認 + Webリンクで、金額指定はない', () => {
    const rows = buildSubmissionReviewButtons(profileItem);
    const text = JSON.stringify(rows);
    expect(text).toContain(`pfr:approve:${profileItem.id}`);
    expect(text).toContain(`pfr:return:${profileItem.id}`);
    expect(text).toContain(`pfr:status:${profileItem.id}`);
    expect(text).not.toContain('approve-custom');
    expect(text).toContain('member-profile-reviews?review=');
  });

  it('プロフィールで canReview:false なら承認・却下ボタンが無効化される', () => {
    const rows = buildSubmissionReviewButtons({ ...profileItem, canReview: false });
    const buttons = (
      rows[0] as unknown as { components: { custom_id?: string; disabled?: boolean }[] }
    ).components;
    const byId = new Map(buttons.map((b) => [b.custom_id, b.disabled === true]));
    expect(byId.get(`pfr:approve:${profileItem.id}`)).toBe(true);
    expect(byId.get(`pfr:return:${profileItem.id}`)).toBe(true);
    expect(byId.get(`pfr:status:${profileItem.id}`)).toBe(false);
  });

  it('プロフィールの却下モーダルは上限500字で却下理由を聞く', () => {
    const modal = buildSubmissionReviewReturnModal('member_profile', profileItem.id);
    expect(modal.custom_id).toBe(`pfr:return-submit:${profileItem.id}`);
    expect(modal.title).toContain('却下理由');
    const input = (modal.components?.[0] as { components: { max_length?: number }[] })
      .components[0];
    expect(input?.max_length).toBe(500);
  });

  it('プロフィールの処理済み Embed は承認/却下の文面になる', () => {
    const approved = buildSubmissionReviewProcessedEmbed({
      kind: 'member_profile',
      id: profileItem.id,
      title: profileItem.title,
      action: 'approve',
      approverDiscordUserId: operatorId,
    });
    expect(JSON.stringify(approved)).toContain('プロフィールの申請を承認しました');
    const rejected = buildSubmissionReviewProcessedEmbed({
      kind: 'member_profile',
      id: profileItem.id,
      title: profileItem.title,
      action: 'return',
      approverDiscordUserId: operatorId,
      reason: 'slug が不適切です',
    });
    const rejectedText = JSON.stringify(rejected);
    expect(rejectedText).toContain('プロフィールの申請を却下しました');
    expect(rejectedText).toContain('却下理由: slug が不適切です');
  });

  it('処理済み Embed と DM Embed に結果が入る', () => {
    const processed = buildSubmissionReviewProcessedEmbed({
      kind: 'daily_quiz',
      id: 'dqs_1',
      title: dailyItem.title,
      action: 'approve',
      approverDiscordUserId: operatorId,
      rewardPoints: 7.5,
      questionCreated: true,
      questionStatus: 'approved',
    });
    const text = JSON.stringify(processed);
    expect(text).toContain('7.5 pt');
    expect(text).toContain('作成済み');
    const notice = buildSubmissionReviewNoticeEmbed({
      kind: 'today_history',
      id: 'the_1',
      title: todayItem.title,
      action: 'return',
      approverDiscordUserId: operatorId,
      reason: '出典が不足しています',
    });
    expect(JSON.stringify(notice)).toContain('出典が不足しています');
  });
});

describe('通知の dedup / 振り分け', () => {
  const nowMs = Date.parse('2026-11-25T02:00:00.000Z');

  it('履歴から種別キーごとの最終通知時刻を復元する (Bot 自身の投稿のみ)', () => {
    const times = collectSubmissionNotificationTimes(
      [
        {
          author: { id: botUserId },
          createdTimestamp: nowMs - 60 * 60 * 1000,
          components: [{ components: [{ customId: 'dqr:approve:dqs_1' }] }],
        },
        {
          author: { id: 'someone-else' },
          createdTimestamp: nowMs,
          components: [{ components: [{ customId: 'dqr:approve:dqs_1' }] }],
        },
        {
          author: { id: botUserId },
          createdTimestamp: nowMs - 30 * 60 * 1000,
          components: [{ components: [{ customId: 'thr:approve:the_1' }] }],
        },
      ],
      botUserId,
    );
    expect(times.get('dqr:dqs_1')).toBe(nowMs - 60 * 60 * 1000);
    expect(times.get('thr:the_1')).toBe(nowMs - 30 * 60 * 1000);
  });

  it('表示文面のキーそっくりの文字列は誤検出しない (ボタン customId のみ読む)', () => {
    const times = collectSubmissionNotificationTimes(
      [
        {
          author: { id: botUserId },
          createdTimestamp: nowMs - 60 * 60 * 1000,
          // 問題文に別申請のキーが含まれていても、ボタンが無ければ通知とみなさない
          content: '種別キー: dqr:dqs_spoof',
          embeds: [
            {
              description: '種別キー: dqr:dqs_spoof が問題文に含まれる',
              fields: [{ name: '申請情報', value: '申請ID: dqs_1\n種別キー: dqr:dqs_1' }],
            },
          ],
        },
      ],
      botUserId,
    );
    expect(times.size).toBe(0);
  });

  it('未通知は即時、24時間未満は送らず、24時間以上でリマインド', () => {
    const notified = new Map<string, number>([
      [submissionReviewKey(dailyItem), nowMs - 23 * 60 * 60 * 1000],
      [submissionReviewKey(todayItem), nowMs - 24 * 60 * 60 * 1000],
    ]);
    const { fresh, reminders } = selectSubmissionNotifications(
      [dailyItem, todayItem, { ...dailyItem, id: 'dqs_new' }],
      notified,
      nowMs,
    );
    expect(fresh.map((item) => item.id)).toEqual(['dqs_new']);
    expect(reminders.map((item) => item.id)).toEqual(['the_1']);
  });
});

describe('formatSubmissionReviewApiError', () => {
  it('主要コードを日本語化する', () => {
    const wrap = (code: string, status = 400) => ({
      ok: false,
      status,
      data: { code },
    });
    expect(formatSubmissionReviewApiError(wrap('today_history_self_review', 403))).toContain(
      '自分の申請は審査できません',
    );
    expect(formatSubmissionReviewApiError(wrap('approver_role_required', 403))).toContain(
      '専用ロールが必要',
    );
    expect(formatSubmissionReviewApiError(wrap('reward_half_point_not_grantable', 422))).toContain(
      '整数のポイント',
    );
    expect(formatSubmissionReviewApiError(wrap('invalid_transition', 409))).toContain(
      '既に処理された可能性',
    );
    expect(formatSubmissionReviewApiError(wrap('bot_api_disabled', 401))).toContain('有効化されて');
    expect(formatSubmissionReviewApiError({ ok: false, status: 0, data: null })).toContain(
      '接続できませんでした',
    );
    // プロフィール (P1) の主要コード
    expect(formatSubmissionReviewApiError(wrap('self_review_not_allowed', 403))).toContain(
      '自分の申請は審査できません',
    );
    expect(formatSubmissionReviewApiError(wrap('reviewer_comment_required', 422))).toContain(
      '却下理由を入力',
    );
    expect(formatSubmissionReviewApiError(wrap('profile_review_already_processed', 409))).toContain(
      '既に処理された可能性',
    );
    expect(formatSubmissionReviewApiError(wrap('profile_slug_conflict', 409))).toContain(
      'スラッグが他のメンバーと競合',
    );
  });
});

describe('handleSubmissionReviewComponent', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['IVRM_WEB_API_BASE_URL'];
    delete process.env['HERTA_REVIEW_BOT_SECRET'];
  });

  const pendingPayload = {
    items: [
      {
        kind: 'daily_quiz',
        id: 'dqs_1',
        state: 'submitted',
        authorDisplayName: 'member-a',
        authorDiscordUserId: '333333333333333333',
        submittedAt: '2026-11-25T00:00:00.000Z',
        reviewLink: 'https://admin.ivrm.jp/daily-quiz-reviews',
        quizId: 'community_abc',
        quiz: {
          question: '日本の首都はどこ？',
          choices: ['大阪', '東京', '名古屋', '福岡'],
          correctChoiceIndex: 1,
          category: 'quiz',
        },
      },
    ],
  };

  function setupFetch(options: { approveStatus?: number; approveData?: unknown } = {}) {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_REVIEW_BOT_SECRET'] = 'test-secret';
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let pendingCount = 0;
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.endsWith('/review/bot/pending')) {
        pendingCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => (pendingCount === 1 ? pendingPayload : { items: [] }),
        };
      }
      const status = options.approveStatus ?? 200;
      return {
        ok: status < 300,
        status,
        json: async () =>
          options.approveData ?? {
            status: 'ok',
            rewardMilli: 5000,
            rewardGranted: true,
            questionCreated: true,
            questionAlreadyExists: false,
            questionStatus: 'approved',
            reviewLink: 'https://admin.ivrm.jp/daily-quiz-reviews',
          },
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  function makeContext(dmSend: ReturnType<typeof vi.fn>) {
    return {
      guildId,
      config: { enabled: true, opsChannelId, approverRoleIds: [approverRoleId] },
      client: {
        channels: { fetch: async () => null },
        users: {
          fetch: async (userId: string) =>
            userId === '333333333333333333' ? { send: dmSend } : null,
        },
      },
    } as unknown as Parameters<typeof handleSubmissionReviewComponent>[0];
  }

  function makeInteraction(overrides: Record<string, unknown>) {
    return {
      guildId,
      user: { id: operatorId },
      member: { roles: [approverRoleId] },
      isButton: () => true,
      isModalSubmit: () => false,
      isFromMessage: () => false,
      message: null,
      reply: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      deferReply: vi.fn(async () => {}),
      deferUpdate: vi.fn(async () => {}),
      editReply: vi.fn(async () => {}),
      followUp: vi.fn(async () => {}),
      showModal: vi.fn(async () => {}),
      ...overrides,
    } as unknown as Parameters<typeof handleSubmissionReviewComponent>[1] & {
      reply: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      deferReply: ReturnType<typeof vi.fn>;
      deferUpdate: ReturnType<typeof vi.fn>;
      editReply: ReturnType<typeof vi.fn>;
      followUp: ReturnType<typeof vi.fn>;
      showModal: ReturnType<typeof vi.fn>;
    };
  }

  it('承認ロールが無いと API を呼ばずに拒否する', async () => {
    const calls = setupFetch();
    const interaction = makeInteraction({
      customId: 'dqr:approve:dqs_1',
      member: { roles: [] },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(interaction.reply).toHaveBeenCalledTimes(1);
    expect(String(interaction.reply.mock.calls[0]?.[0]?.content)).toContain('専用ロールが必要');
    expect(calls).toHaveLength(0);
  });

  it('承認（5.0pt）ボタンで複合承認を呼び、元メッセージを処理済みに更新し DM する', async () => {
    const calls = setupFetch();
    const dmSend = vi.fn(async () => {});
    const interaction = makeInteraction({ customId: 'dqr:approve:dqs_1' });
    await handleSubmissionReviewComponent(makeContext(dmSend), interaction);
    const approveCalls = calls.filter((call) => call.url.endsWith('/review/bot/daily/approve'));
    expect(approveCalls).toHaveLength(1);
    expect(approveCalls[0]?.body).toMatchObject({
      submissionId: 'dqs_1',
      rewardPoints: 5,
      approverRoleVerified: true,
      discordUserId: operatorId,
    });
    // ボタンは deferUpdate してから API を呼び、成功時に editReply で元メッセージを更新する
    expect(interaction.deferUpdate).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const updated = interaction.editReply.mock.calls[0]?.[0] as {
      embeds: unknown[];
      components: unknown[];
    };
    expect(updated.components).toEqual([]);
    expect(JSON.stringify(updated.embeds)).toContain('5.0 pt');
    // DM は審査者への応答の後
    expect(dmSend).toHaveBeenCalledTimes(1);
    expect(interaction.editReply.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      dmSend.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('DM が拒否されても承認は完了し、元メッセージが更新される (fail-soft)', async () => {
    const calls = setupFetch();
    const dmSend = vi.fn(async () => {
      throw new Error('Cannot send messages to this user');
    });
    const interaction = makeInteraction({ customId: 'dqr:approve:dqs_1' });
    await expect(
      handleSubmissionReviewComponent(makeContext(dmSend), interaction),
    ).resolves.toBeUndefined();
    const approveCalls = calls.filter((call) => call.url.endsWith('/review/bot/daily/approve'));
    expect(approveCalls).toHaveLength(1);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
  });

  it('金額指定ボタンはモーダルを開くだけで API を呼ばない', async () => {
    const calls = setupFetch();
    const interaction = makeInteraction({ customId: 'thr:approve-custom:the_1' });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(interaction.showModal).toHaveBeenCalledTimes(1);
    const modal = interaction.showModal.mock.calls[0]?.[0] as { custom_id?: string };
    expect(modal.custom_id).toBe('thr:approve-submit:the_1');
    expect(calls).toHaveLength(0);
  });

  it('金額モーダルの送信で指定額が API に渡る', async () => {
    const calls = setupFetch();
    const interaction = makeInteraction({
      customId: 'dqr:approve-submit:dqs_1',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => '7.5' },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    const approveCalls = calls.filter((call) => call.url.endsWith('/review/bot/daily/approve'));
    expect(approveCalls[0]?.body).toMatchObject({ rewardPoints: 7.5 });
    // モーダルは deferReply してから API を呼び、結果を ephemeral で返す
    expect(interaction.deferReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(interaction.update).not.toHaveBeenCalled();
  });

  it('ボタン経由のモーダル送信では元メッセージも処理済みに更新する', async () => {
    setupFetch();
    const messageEdit = vi.fn(async (_options: unknown) => {});
    const interaction = makeInteraction({
      customId: 'dqr:approve-submit:dqs_1',
      isButton: () => false,
      isModalSubmit: () => true,
      isFromMessage: () => true,
      message: { edit: messageEdit },
      fields: { getTextInputValue: () => '5.0' },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(messageEdit).toHaveBeenCalledTimes(1);
    const edited = messageEdit.mock.calls[0]?.[0] as {
      embeds: unknown[];
      components: unknown[];
    };
    expect(edited.components).toEqual([]);
    expect(JSON.stringify(edited.embeds)).toContain('5.0 pt');
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
  });

  it('金額モーダルの刻み違反はローカルで弾き、承認 API を呼ばない', async () => {
    const calls = setupFetch();
    const interaction = makeInteraction({
      customId: 'dqr:approve-submit:dqs_1',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => '7.3' },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(String(interaction.reply.mock.calls[0]?.[0]?.content)).toContain('0.5 pt 刻み');
    expect(calls.filter((call) => call.url.includes('/approve'))).toHaveLength(0);
  });

  it('差し戻しモーダルの送信で理由つきで呼び、DM する', async () => {
    const calls = setupFetch();
    const dmSend = vi.fn(async () => {});
    const interaction = makeInteraction({
      customId: 'dqr:return-submit:dqs_1',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => '選択肢が重複しています' },
    });
    await handleSubmissionReviewComponent(makeContext(dmSend), interaction);
    const returnCalls = calls.filter((call) => call.url.endsWith('/review/bot/daily/return'));
    expect(returnCalls).toHaveLength(1);
    expect(returnCalls[0]?.body).toMatchObject({
      submissionId: 'dqs_1',
      reason: '選択肢が重複しています',
    });
    expect(dmSend).toHaveBeenCalledTimes(1);
  });

  it('自己審査 403 は分かりやすい文面で返る', async () => {
    setupFetch({
      approveStatus: 403,
      approveData: { status: 'error', code: 'today_history_self_review' },
    });
    const interaction = makeInteraction({ customId: 'thr:approve:the_1' });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    // ボタンは deferUpdate 済みのため、エラーは ephemeral の followUp で返す
    expect(interaction.deferUpdate).toHaveBeenCalledTimes(1);
    expect(interaction.followUp).toHaveBeenCalledTimes(1);
    expect(String(interaction.followUp.mock.calls[0]?.[0]?.content)).toContain(
      '自分の申請は審査できません',
    );
    expect(interaction.editReply).not.toHaveBeenCalled();
  });

  it('状況確認は pending に無ければ処理済みの可能性を返す', async () => {
    setupFetch();
    const interaction = makeInteraction({ customId: 'thr:status:the_1' });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    // 状況確認は deferReply してから取得し、結果を editReply で返す
    expect(interaction.deferReply).toHaveBeenCalledTimes(1);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    expect(String(interaction.editReply.mock.calls[0]?.[0]?.content)).toContain(
      '審査待ちにありません',
    );
  });
});

describe('handleSubmissionReviewComponent (プロフィール)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['IVRM_WEB_API_BASE_URL'];
    delete process.env['HERTA_REVIEW_BOT_SECRET'];
  });

  function setupProfileFetch(
    pendingOverrides: Record<string, unknown> = {},
    decision: { status?: number; data?: unknown } = {},
  ) {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_REVIEW_BOT_SECRET'] = 'test-secret';
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.endsWith('/review/bot/pending')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ items: [profilePendingEntry(pendingOverrides)] }),
        };
      }
      const status = decision.status ?? 200;
      return {
        ok: status < 300,
        status,
        json: async () =>
          decision.data ?? {
            status: 'ok',
            kind: 'member_profile',
            reviewId: profileItem.id,
            state: 'approved',
            reviewLink: 'https://admin.ivrm.jp/member-profile-reviews',
          },
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  function makeContext(dmSend: ReturnType<typeof vi.fn>) {
    return {
      guildId,
      config: { enabled: true, opsChannelId, approverRoleIds: [approverRoleId] },
      client: {
        channels: { fetch: async () => null },
        users: { fetch: async () => ({ send: dmSend }) },
      },
    } as unknown as Parameters<typeof handleSubmissionReviewComponent>[0];
  }

  function makeInteraction(overrides: Record<string, unknown>) {
    return {
      guildId,
      user: { id: operatorId },
      member: { roles: [approverRoleId] },
      isButton: () => true,
      isModalSubmit: () => false,
      isFromMessage: () => false,
      message: null,
      reply: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      deferReply: vi.fn(async () => {}),
      deferUpdate: vi.fn(async () => {}),
      editReply: vi.fn(async () => {}),
      followUp: vi.fn(async () => {}),
      showModal: vi.fn(async () => {}),
      ...overrides,
    } as unknown as Parameters<typeof handleSubmissionReviewComponent>[1] & {
      reply: ReturnType<typeof vi.fn>;
      editReply: ReturnType<typeof vi.fn>;
      followUp: ReturnType<typeof vi.fn>;
      showModal: ReturnType<typeof vi.fn>;
    };
  }

  it('承認ボタンで profile/approve を reviewId のみで呼び、処理済みに更新する (DMは送らない)', async () => {
    const calls = setupProfileFetch();
    const dmSend = vi.fn(async () => {});
    const interaction = makeInteraction({ customId: `pfr:approve:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(dmSend), interaction);
    const approveCalls = calls.filter((call) => call.url.endsWith('/review/bot/profile/approve'));
    expect(approveCalls).toHaveLength(1);
    expect(approveCalls[0]?.body).toMatchObject({
      reviewId: profileItem.id,
      approverRoleVerified: true,
      discordUserId: operatorId,
    });
    expect(approveCalls[0]?.body).not.toHaveProperty('rewardPoints');
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const updated = interaction.editReply.mock.calls[0]?.[0] as {
      embeds: unknown[];
      components: unknown[];
    };
    expect(updated.components).toEqual([]);
    expect(JSON.stringify(updated.embeds)).toContain('プロフィールの申請を承認しました');
    // P1 ペイロードに申請者の Discord ID が無いため Herta から DM は送らない
    // (本人通知は Web 側の decideReview 経路が担う)
    expect(dmSend).not.toHaveBeenCalled();
  });

  it('却下ボタンは理由モーダルを開き、送信で profile/reject へ reviewerComment を渡す', async () => {
    const calls = setupProfileFetch();
    const openInteraction = makeInteraction({ customId: `pfr:return:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), openInteraction);
    expect(openInteraction.showModal).toHaveBeenCalledTimes(1);
    const modal = openInteraction.showModal.mock.calls[0]?.[0] as { custom_id?: string };
    expect(modal.custom_id).toBe(`pfr:return-submit:${profileItem.id}`);
    expect(calls.filter((call) => call.url.includes('/profile/reject'))).toHaveLength(0);

    const submitInteraction = makeInteraction({
      customId: `pfr:return-submit:${profileItem.id}`,
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => 'slug が不適切です' },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), submitInteraction);
    const rejectCalls = calls.filter((call) => call.url.endsWith('/review/bot/profile/reject'));
    expect(rejectCalls).toHaveLength(1);
    expect(rejectCalls[0]?.body).toMatchObject({
      reviewId: profileItem.id,
      reviewerComment: 'slug が不適切です',
    });
    expect(rejectCalls[0]?.body).not.toHaveProperty('reason');
  });

  it('却下理由が空ならローカルで弾き、reject API を呼ばない', async () => {
    const calls = setupProfileFetch();
    const interaction = makeInteraction({
      customId: `pfr:return-submit:${profileItem.id}`,
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: () => '  ' },
    });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(String(interaction.reply.mock.calls[0]?.[0]?.content)).toContain('却下理由を入力');
    expect(calls.filter((call) => call.url.includes('/profile/reject'))).toHaveLength(0);
  });

  it('canReview:false の自分の申請は承認 API を呼ばずに自己審査禁止を表示する', async () => {
    const calls = setupProfileFetch({ canReview: false });
    const interaction = makeInteraction({ customId: `pfr:approve:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(calls.filter((call) => call.url.includes('/profile/approve'))).toHaveLength(0);
    expect(interaction.followUp).toHaveBeenCalledTimes(1);
    expect(String(interaction.followUp.mock.calls[0]?.[0]?.content)).toContain(
      '自分の申請は審査できません',
    );
  });

  it('金額指定はプロフィールでは受け付けない', async () => {
    const calls = setupProfileFetch();
    const interaction = makeInteraction({ customId: `pfr:approve-custom:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(interaction.showModal).not.toHaveBeenCalled();
    expect(String(interaction.reply.mock.calls[0]?.[0]?.content)).toContain(
      'ポイント指定はありません',
    );
    expect(calls).toHaveLength(0);
  });

  it('自己審査 403 (API) は分かりやすい文面で返る', async () => {
    setupProfileFetch(
      {},
      { status: 403, data: { status: 'error', code: 'self_review_not_allowed' } },
    );
    const interaction = makeInteraction({ customId: `pfr:approve:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(interaction.followUp).toHaveBeenCalledTimes(1);
    expect(String(interaction.followUp.mock.calls[0]?.[0]?.content)).toContain(
      '自分の申請は審査できません',
    );
  });

  it('状況確認でプロフィールの要約 (slug・変更項目) を返す', async () => {
    setupProfileFetch();
    const interaction = makeInteraction({ customId: `pfr:status:${profileItem.id}` });
    await handleSubmissionReviewComponent(makeContext(vi.fn(async () => {})), interaction);
    expect(interaction.editReply).toHaveBeenCalledTimes(1);
    const content = String(interaction.editReply.mock.calls[0]?.[0]?.content);
    expect(content).toContain('プロフィールの申請は審査待ちです');
    expect(content).toContain('new-slug');
    expect(content).toContain('表示名、好きなゲーム');
  });
});

describe('runSubmissionReviewCycle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['IVRM_WEB_API_BASE_URL'];
    delete process.env['HERTA_REVIEW_BOT_SECRET'];
  });

  const nowMs = Date.parse('2026-11-25T02:00:00.000Z');

  function setupFetch(items: unknown[]) {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_REVIEW_BOT_SECRET'] = 'test-secret';
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.endsWith('/review/bot/pending')) {
        return { ok: true, status: 200, json: async () => ({ items }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);
    return calls;
  }

  function pendingEntry(overrides: Record<string, unknown> = {}) {
    return {
      kind: 'daily_quiz',
      id: 'dqs_1',
      state: 'submitted',
      authorDisplayName: 'member-a',
      authorDiscordUserId: '333333333333333333',
      submittedAt: '2026-11-25T00:00:00.000Z',
      reviewLink: 'https://admin.ivrm.jp/daily-quiz-reviews',
      quiz: {
        question: '日本の首都はどこ？',
        choices: ['大阪', '東京', '名古屋', '福岡'],
        correctChoiceIndex: 1,
        category: 'quiz',
      },
      ...overrides,
    };
  }

  function makeContext(options: {
    guildIdSuffix: string;
    config?: Record<string, unknown>;
    history?: unknown[];
    send: ReturnType<typeof vi.fn>;
    guilds?: unknown;
  }) {
    const channel = {
      guildId: `guild-${options.guildIdSuffix}`,
      isTextBased: () => true,
      send: options.send,
      messages: {
        fetch: async () => ({ values: () => (options.history ?? []).values() }),
      },
    };
    return {
      guildId: `guild-${options.guildIdSuffix}`,
      config: options.config ?? {
        enabled: true,
        opsChannelId,
        approverRoleIds: [approverRoleId],
      },
      client: {
        user: { id: botUserId },
        channels: { fetch: async () => channel },
        users: { fetch: async () => null },
        guilds:
          'guilds' in options
            ? options.guilds
            : {
                fetch: async () => ({
                  roles: {
                    fetch: async (roleId: string) =>
                      roleId === approverRoleId ? { members: new Map([[operatorId, {}]]) } : null,
                  },
                }),
              },
      },
    } as unknown as Parameters<typeof runSubmissionReviewCycle>[0];
  }

  it('新規申請を1件1メッセージ・ボタン付き・メンションなしで通知する', async () => {
    const calls = setupFetch([pendingEntry()]);
    const send = vi.fn(async (_options: unknown) => {});
    await runSubmissionReviewCycle(makeContext({ guildIdSuffix: 'new', send }), nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0] as unknown as {
      embeds: unknown[];
      components: unknown[];
      allowedMentions: { parse: [] };
    };
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(JSON.stringify(payload.embeds)).toContain('申請ID: dqs_1');
    expect(JSON.stringify(payload.components)).toContain('dqr:approve:dqs_1');
    expect(calls[0]?.body).toMatchObject({
      discordUserId: operatorId,
      approverRoleVerified: true,
    });
  });

  it('プロフィール申請も1件1メッセージ・pfrボタン付きで通知する', async () => {
    setupFetch([profilePendingEntry()]);
    const send = vi.fn(async (_options: unknown) => {});
    await runSubmissionReviewCycle(makeContext({ guildIdSuffix: 'profile-new', send }), nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0] as unknown as {
      embeds: unknown[];
      components: unknown[];
      allowedMentions: { parse: [] };
    };
    expect(payload.allowedMentions).toEqual({ parse: [] });
    expect(JSON.stringify(payload.embeds)).toContain('プロフィール申請が届きました');
    expect(JSON.stringify(payload.embeds)).toContain('new-slug');
    expect(JSON.stringify(payload.components)).toContain(`pfr:approve:${profileItem.id}`);
    expect(JSON.stringify(payload.components)).not.toContain('approve-custom');
  });

  it('直近24時間に通知済みなら再送しない', async () => {
    setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    const history = [
      {
        author: { id: botUserId },
        createdTimestamp: nowMs - 60 * 60 * 1000,
        components: [{ components: [{ customId: 'dqr:approve:dqs_1' }] }],
      },
    ];
    await runSubmissionReviewCycle(makeContext({ guildIdSuffix: 'recent', send, history }), nowMs);
    expect(send).not.toHaveBeenCalled();
  });

  it('最終通知から24時間以上でリマインドを再送する', async () => {
    setupFetch([pendingEntry()]);
    const send = vi.fn(async (_options: unknown) => {});
    const history = [
      {
        author: { id: botUserId },
        createdTimestamp: nowMs - 25 * 60 * 60 * 1000,
        components: [{ components: [{ customId: 'dqr:approve:dqs_1' }] }],
      },
    ];
    await runSubmissionReviewCycle(makeContext({ guildIdSuffix: 'remind', send, history }), nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0] as unknown as { embeds: { title?: string }[] };
    expect(payload.embeds[0]?.title).toContain('リマインド');
  });

  it('プロセス内で送信済みなら履歴が空でも再送しない (100件より後ろへ流れた分)', async () => {
    setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    const context = makeContext({ guildIdSuffix: 'sent-memory', send });
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    // 履歴が空でも、プロセス内の送信記録により2回目は送らない
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('1件の送信失敗で他件を止めず、失敗件は次周期で再試行する', async () => {
    setupFetch([pendingEntry(), pendingEntry({ id: 'dqs_2' })]);
    const send = vi.fn(async (_options: unknown) => {});
    send.mockRejectedValueOnce(new Error('Invalid Form Body'));
    const context = makeContext({ guildIdSuffix: 'partial-fail', send });
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(2);
    // 2件目は送れたので次周期では送らず、失敗した1件目だけ再試行する
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(3);
    const third = send.mock.calls[2]?.[0] as unknown as { embeds: unknown[] };
    expect(JSON.stringify(third.embeds)).toContain('申請ID: dqs_1');
  });

  it('停止したワーカーは fetch 完了後の送信を開始しない', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_REVIEW_BOT_SECRET'] = 'test-secret';
    let resolvePending!: (value: unknown) => void;
    const pendingGate = new Promise((resolve) => {
      resolvePending = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/review/bot/pending')) {
          await pendingGate;
          return { ok: true, status: 200, json: async () => ({ items: [pendingEntry()] }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }),
    );
    const send = vi.fn(async () => {});
    const context = makeContext({ guildIdSuffix: 'stopped', send });
    const run = runSubmissionReviewCycle(context, nowMs);
    stopNotificationWorker('guild-stopped');
    resolvePending(undefined);
    await run;
    expect(send).not.toHaveBeenCalled();
  });

  it('チャンネル未設定なら API も呼ばず無効のまま動く', async () => {
    const calls = setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    await runSubmissionReviewCycle(
      makeContext({
        guildIdSuffix: 'nochan',
        send,
        config: { enabled: true, approverRoleIds: [approverRoleId] },
      }),
      nowMs,
    );
    expect(calls).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('探索できなくても、現在のロール保持を検証できた運営者の記憶で取得できる', async () => {
    const calls = setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    const context = makeContext({
      guildIdSuffix: 'remembered',
      send,
      guilds: {
        fetch: async () => ({
          roles: { fetch: async () => null },
          members: {
            fetch: async (userId: string) =>
              userId === operatorId ? { roles: [approverRoleId] } : null,
          },
        }),
      },
    });
    rememberSubmissionReviewOperator('guild-remembered', operatorId);
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    expect(calls[0]?.body).toMatchObject({ discordUserId: operatorId });
  });

  it('覚えている運営者がロールを失っていたら実行者に使わない', async () => {
    const calls = setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    const context = makeContext({
      guildIdSuffix: 'role-lost',
      send,
      guilds: {
        fetch: async () => ({
          roles: { fetch: async () => null },
          members: {
            fetch: async (userId: string) => (userId === operatorId ? { roles: [] } : null),
          },
        }),
      },
    });
    rememberSubmissionReviewOperator('guild-role-lost', operatorId);
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.url.endsWith('/review/bot/pending'))).toHaveLength(0);
  });

  it('検証手段が無ければ覚えている運営者を使わない (fail-closed)', async () => {
    const calls = setupFetch([pendingEntry()]);
    const send = vi.fn(async () => {});
    const context = makeContext({ guildIdSuffix: 'unverifiable', send, guilds: undefined });
    rememberSubmissionReviewOperator('guild-unverifiable', operatorId);
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).not.toHaveBeenCalled();
    expect(calls.filter((call) => call.url.endsWith('/review/bot/pending'))).toHaveLength(0);
  });

  it('全員失敗したサイクルは次回の開始位置を進め、6人目に到達する', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_REVIEW_BOT_SECRET'] = 'test-secret';
    const memberIds = [
      '100000000000000001',
      '100000000000000002',
      '100000000000000003',
      '100000000000000004',
      '100000000000000005',
      '100000000000000006',
    ];
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { body?: string }) => {
        const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        calls.push({ url, body });
        if (url.endsWith('/review/bot/pending')) {
          // 6人目だけ成功する
          if (body['discordUserId'] === memberIds[5]) {
            return { ok: true, status: 200, json: async () => ({ items: [pendingEntry()] }) };
          }
          return { ok: false, status: 403, json: async () => ({}) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }),
    );
    const send = vi.fn(async () => {});
    const context = makeContext({
      guildIdSuffix: 'rotate',
      send,
      guilds: {
        fetch: async () => ({
          roles: {
            fetch: async (roleId: string) =>
              roleId === approverRoleId
                ? { members: new Map(memberIds.map((id) => [id, {}] as [string, unknown])) }
                : null,
          },
        }),
      },
    });
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).not.toHaveBeenCalled();
    await runSubmissionReviewCycle(context, nowMs);
    expect(send).toHaveBeenCalledTimes(1);
    const successCall = calls.find(
      (call) =>
        call.url.endsWith('/review/bot/pending') && call.body['discordUserId'] === memberIds[5],
    );
    expect(successCall).toBeDefined();
  });
});
