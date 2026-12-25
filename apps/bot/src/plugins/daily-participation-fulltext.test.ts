import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  createSession: vi.fn(async () => '11111111-1111-4111-8111-111111111111'),
  renderCard: vi.fn(async () => Buffer.from([0x89, 0x50, 1, 2])),
  media: vi.fn(),
  yesterday: vi.fn(),
}));
vi.mock('@herta/db', () => ({
  createDailyQuizSession: mocks.createSession,
  getDailyQuizSession: vi.fn(),
  getDailyAnnouncement: vi.fn(),
  recordDailyClaim: vi.fn(),
}));
vi.mock('@herta/plugin-sdk', () => ({}));
vi.mock('./daily-bonus-wallet.js', () => ({
  DailyServiceFailureError: class extends Error {},
  dailyServiceFetch: mocks.media,
}));
vi.mock('./daily-bonus-policy.js', () => ({
  dailyBonusDate: () => '2026-10-31',
  rejectDailyBonus: () => null,
}));
vi.mock('./daily-bonus-presentation.js', () => ({ dailyBonusFailureMessage: () => 'x' }));
vi.mock('./daily-bonus-reply.js', () => ({ replyDailyBonusResult: vi.fn() }));
vi.mock('./daily-quiz-settings.js', () => ({
  dailyQuizParticipationEnabled: () => true,
  loadDailyQuizStudioSettings: async () => ({}),
}));
vi.mock('./daily-participation-client.js', () => ({
  participationStatus: vi.fn(),
  participationClaim: vi.fn(),
  participationAnswer: vi.fn(),
  yesterdayReview: mocks.yesterday,
}));
vi.mock('./daily-question-card.js', () => ({ renderDailyQuestionCard: mocks.renderCard }));
vi.mock('./daily-result-card-reply.js', () => ({ replyDailyParticipationAnswer: vi.fn() }));
vi.mock('./daily-support.js', () => ({ dailySupportActionRow: () => ({}) }));
import { showParticipationQuestions, showYesterdayReview } from './daily-participation.js';
type Payload = {
  content?: string;
  embeds?: { toJSON: () => any }[];
  files?: { name: string }[];
  components?: { toJSON: () => any }[];
};
function payloadText(p: Payload): string {
  const parts: string[] = [p.content ?? ''];
  for (const e of p.embeds ?? []) {
    const j = e.toJSON();
    if (j.title) parts.push(j.title);
    if (j.description) parts.push(j.description);
    for (const f of j.fields ?? []) parts.push(f.name, f.value);
  }
  return parts.join('\n');
}
const allText = (calls: Payload[]) => calls.map(payloadText).join('\n====\n');
function buttonsOf(p: Payload) {
  const row = p.components?.[0]?.toJSON() as any;
  return (row?.components ?? []).map((c: any) => ({ custom_id: c.custom_id, label: c.label }));
}
const SESSION = '11111111-1111-4111-8111-111111111111';
function makeInteraction() {
  const calls: Payload[] = [];
  return {
    calls,
    interaction: {
      user: { id: 'user1' },
      followUp: vi.fn(async (p: Payload) => {
        calls.push(p);
      }),
      editReply: vi.fn(async () => {}),
    } as any,
  };
}
const ctx = {
  guildId: 'g1',
  prisma: {},
  client: { user: { id: 'bot' } },
  logger: { warn: vi.fn() },
  config: { enabled: true, notificationRoleId: 'r1' },
} as any;
function question(over: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    dateJst: '2026-10-31',
    slot: 'daily',
    categoryId: 'c1',
    themeId: 't1',
    format: 'choice4',
    scoring: 'instant',
    prompt: '短い問題文です。答えを選んでください。',
    options: [
      { id: 'opt-a', label: '選択肢ア', mediaId: null },
      { id: 'opt-b', label: '選択肢イ', mediaId: null },
      { id: 'opt-c', label: '選択肢ウ', mediaId: null },
      { id: 'opt-d', label: '選択肢エ', mediaId: null },
    ],
    media: [],
    closesAt: '2026-10-31T14:59:00.000Z',
    requiresClaim: false,
    maxTextLength: 500,
    ...over,
  } as any;
}
const state = (questions: any[], responses: any[] = []) =>
  ({ questions, responses, bonusClaimed: true }) as any;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-31T01:00:00Z'));
  vi.clearAllMocks();
  mocks.createSession.mockResolvedValue(SESSION);
  mocks.renderCard.mockResolvedValue(Buffer.from([0x89, 0x50, 1, 2]));
  delete process.env.DAILY_QUESTION_CARD_ENABLED;
});
describe('full-text guarantee (reproduction: fictional long question)', () => {
  const filler = 'これは架空の長い説明文です。途中の情報だけでは答えは分かりません。\n'.repeat(30);
  const promptTail = '最後の行だけが質問です：架空の都「ルーメン」の市長は誰ですか？';
  const longPrompt = filler + promptTail;
  const optTail = (n: string) =>
    `共通の長い前置き文がここまで続きます、最後だけが違います：候補${n}番`;
  const longOptions = ['一', '二', '三', '四'].map((n, i) => ({
    id: `opt-${i}`,
    label: 'あ'.repeat(60) + optTail(n),
    mediaId: null,
  }));
  it('unanswered (card OFF): prompt tail + all option tails in text, buttons map in order', async () => {
    const { interaction, calls } = makeInteraction();
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: longPrompt, options: longOptions })]),
      'msg1',
    );
    const q = calls.find((c) => c.components)!;
    const text = payloadText(q);
    expect(text).toContain(promptTail);
    for (const n of ['一', '二', '三', '四']) expect(text).toContain(`候補${n}番`);
    const buttons = buttonsOf(q);
    expect(buttons.map((b: any) => b.custom_id)).toEqual(
      [0, 1, 2, 3].map((i) => `daily-participation:answer:${SESSION}:${i}`),
    );
    expect(buttons.map((b: any) => b.label)).toEqual(['①', '②', '③', '④']);
    expect(q.content!.length).toBeLessThanOrEqual(2000);
  });
  it('unanswered (card ON): text complete with card attached', async () => {
    process.env.DAILY_QUESTION_CARD_ENABLED = 'true';
    const { interaction, calls } = makeInteraction();
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: longPrompt, options: longOptions })]),
      'msg1',
    );
    const q = calls.find((c) => c.components)!;
    const text = payloadText(q);
    expect(text).toContain(promptTail);
    for (const n of ['一', '二', '三', '四']) expect(text).toContain(`候補${n}番`);
    expect(q.files?.[0]?.name).toBe('herta-daily-question.png');
  });
  it('unanswered (card ON, render fails): still complete text + buttons', async () => {
    process.env.DAILY_QUESTION_CARD_ENABLED = 'true';
    mocks.renderCard.mockRejectedValueOnce(new Error('synthetic render failure'));
    const { interaction, calls } = makeInteraction();
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: longPrompt, options: longOptions })]),
      'msg1',
    );
    const q = calls.find((c) => c.components)!;
    expect(payloadText(q)).toContain(promptTail);
    expect(buttonsOf(q)).toHaveLength(4);
  });
  it('already-answered re-display: full prompt + options readable', async () => {
    const { interaction, calls } = makeInteraction();
    const responses = [
      {
        questionId: 'q1',
        optionId: 'opt-2',
        text: null,
        state: 'graded',
        isCorrect: true,
        rewardPoints: 10,
        submittedAt: '2026-10-31T01:00:00.000Z',
        origin: 'discord',
      },
    ];
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: longPrompt, options: longOptions })], responses),
      'msg1',
    );
    const text = allText(calls);
    expect(text).toContain('回答済み');
    expect(text).toContain(promptTail);
    for (const n of ['一', '二', '三', '四']) expect(text).toContain(`候補${n}番`);
  });
  it('descriptive (free_text): full prompt, answer button, wording', async () => {
    const { interaction, calls } = makeInteraction();
    await showParticipationQuestions(
      ctx,
      interaction,
      state([
        question({ format: 'free_text', options: [], prompt: longPrompt, maxTextLength: 300 }),
      ]),
      'msg1',
    );
    const main = calls.find((c) => c.components)!;
    expect(payloadText(main)).toContain(promptTail);
    expect(payloadText(main)).toContain('最大300文字');
    const buttons = buttonsOf(main);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].custom_id).toBe(`daily-participation:text:${SESSION}`);
  });
  it('multiple questions: each followUp carries its own full text', async () => {
    const { interaction, calls } = makeInteraction();
    const q2 = question({
      id: 'q2',
      slot: 'bonus',
      prompt: 'ボーナス側の末尾の質問です：架空の色は何色ですか？',
      options: longOptions,
    });
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: longPrompt, options: longOptions }), q2]),
      'msg1',
    );
    const withButtons = calls.filter((c) => c.components);
    expect(withButtons).toHaveLength(2);
    expect(payloadText(withButtons[0]!)).toContain(promptTail);
    expect(payloadText(withButtons[1]!)).toContain('架空の色は何色ですか？');
  });
});
describe('poster hero image path', () => {
  it('hero image: full text in same message, image embed points at the attachment, no prompt duplication in embeds', async () => {
    const hero = {
      id: 'heroimg',
      kind: 'image',
      mimeType: 'image/webp',
      url: 'https://example.invalid/hero.webp',
      byteSize: 4,
      durationMs: null,
      rights: 'original',
    };
    const bytes = Buffer.from([1, 2, 3, 4]);
    let served = false;
    mocks.media.mockResolvedValue({
      ok: true,
      headers: {
        get: (n: string) =>
          (
            ({
              'X-IVRM-Media-Id': 'heroimg',
              'Content-Type': 'image/webp',
              'Content-Length': '4',
              'Cache-Control': 'private, no-store',
            }) as any
          )[n] ?? null,
      },
      body: {
        getReader: () => ({
          read: async () => {
            if (served) return { done: true, value: undefined };
            served = true;
            return { done: false, value: new Uint8Array(bytes) };
          },
          cancel: async () => {},
        }),
      },
    });
    const { interaction, calls } = makeInteraction();
    await showParticipationQuestions(
      ctx,
      interaction,
      state([question({ prompt: 'ヒーロー画像付きの架空の質問です。答えは？', media: [hero] })]),
      'msg1',
    );
    const q = calls.find((c) => c.components)!;
    expect(q.files?.[0]?.name).toBe('heroimg.webp');
    expect(payloadText(q)).toContain('ヒーロー画像付きの架空の質問です');
    const images = (q.embeds ?? []).map((e) => e.toJSON().image?.url).filter(Boolean);
    expect(images).toEqual(['attachment://heroimg.webp']);
    const promptOccurrences = payloadText(q).split('ヒーロー画像付きの架空の質問です').length - 1;
    expect(promptOccurrences).toBe(1);
  });
});
describe('yesterday review full text', () => {
  it('review contains full prompt, option tails, correct/own markers', async () => {
    const filler = '架空の復習用の長い文です。\n'.repeat(40);
    const tail = '復習の最後の質問：架空の鳥の名前は？';
    const opts = ['甲', '乙', '丙', '丁'].map((n, i) => ({
      id: `opt-${i}`,
      label: 'い'.repeat(50) + `末尾は${n}`,
      mediaId: null,
    }));
    const entry = {
      question: question({ prompt: filler + tail, options: opts, dateJst: '2026-10-30' }),
      userResponse: {
        optionId: 'opt-1',
        text: null,
        state: 'graded',
        isCorrect: false,
        rewardPoints: 0,
        submittedAt: '2026-10-30T01:00:00.000Z',
        origin: 'discord',
      },
      correctOptionId: 'opt-2',
      explanation: '架空の解説です。',
      explanationMedia: [],
      corrected: false,
      correctionKind: null,
      stats: null,
    };
    mocks.yesterday.mockResolvedValue({
      status: 'ok',
      guildId: 'g1',
      discordUserId: 'user1',
      dateJst: '2026-10-30',
      revealed: true,
      entries: [entry],
    });
    const { interaction, calls } = makeInteraction();
    await showYesterdayReview(ctx, interaction);
    const text = allText(calls);
    expect(text).toContain(tail);
    for (const n of ['甲', '乙', '丙', '丁']) expect(text).toContain(`末尾は${n}`);
    expect(text).toContain('（正解）');
    expect(text).toContain('（あなたの回答）');
    expect(text).toContain('不正解でした');
  });
});
