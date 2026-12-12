import { afterEach, describe, expect, it, vi } from 'vitest';
import { memberApplicationsManifest } from '@herta/plugin-catalog';
import {
  buildDailyQuizModal,
  buildMemberApplicationsPanelMessage,
  buildMinecraftLinkModal,
  buildProfileModal,
  buildTodayHistoryModal,
  memberApplicationsPlugin,
} from './member-applications.js';
import {
  normalizeMemberApplicationsConfig,
  DAILY_QUIZ_SUCCESS_MESSAGE,
  MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE,
  PROFILE_NOT_ENABLED_MESSAGE,
  PROFILE_SUCCESS_MESSAGE,
  TODAY_HISTORY_SUCCESS_MESSAGE,
} from './member-applications-core.js';

describe('memberApplicationsPlugin', () => {
  it('manifest の id が member-applications で catalog と一致する', () => {
    expect(memberApplicationsPlugin.manifest.id).toBe('member-applications');
    expect(memberApplicationsPlugin.manifest).toBe(memberApplicationsManifest);
  });

  it('コマンド定義は manifest の application/panel を返す', () => {
    const commands = memberApplicationsPlugin.provideCommands?.({} as never) ?? [];
    expect(commands).toHaveLength(1);
    expect(commands[0]!.definition.name).toBe('application');
    expect(commands[0]!.definition.subcommands?.map((sub) => sub.name)).toEqual(['panel']);
  });
});

describe('buildMemberApplicationsPanelMessage', () => {
  it('種別ボタンとポータル登録リンクボタンを含む', () => {
    const message = buildMemberApplicationsPanelMessage(normalizeMemberApplicationsConfig({}));
    const rows = (message.components ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    const buttons = rows.flatMap((row) => row.components);
    const kindButton = buttons.find(
      (button) => button['custom_id'] === 'herta:member-applications:v1:apply:minecraft-link',
    );
    expect(kindButton).toMatchObject({ type: 2, style: 1, label: 'Minecraft連携申請' });
    const quizButton = buttons.find(
      (button) => button['custom_id'] === 'herta:member-applications:v1:apply:daily-quiz',
    );
    expect(quizButton).toMatchObject({ type: 2, style: 1, label: 'デイリー問題を投稿' });
    const linkButton = buttons.find((button) => button['style'] === 5);
    expect(linkButton).toMatchObject({ url: 'https://member.ivrm.jp' });
    expect(linkButton?.['custom_id']).toBeUndefined();
  });

  it('種別が無効なら種別ボタンは出ないが登録リンクは残る', () => {
    const message = buildMemberApplicationsPanelMessage(
      normalizeMemberApplicationsConfig({ minecraftLinkEnabled: false, dailyQuizEnabled: false }),
    );
    const rows = (message.components ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    const buttons = rows.flatMap((row) => row.components);
    expect(buttons.some((button) => 'custom_id' in button)).toBe(false);
    expect(buttons.some((button) => button['style'] === 5)).toBe(true);
  });
});

describe('/application panel コマンド', () => {
  const PANEL_CHANNEL_ID = '123456789012345678';

  function createPanelHarness(
    channelGuildId: string | null,
    options: { textBased?: boolean } = {},
  ) {
    const sent: unknown[] = [];
    const replies: Array<Record<string, unknown>> = [];
    const defers: Array<Record<string, unknown>> = [];
    const edits: Array<Record<string, unknown>> = [];
    const channel = {
      id: PANEL_CHANNEL_ID,
      guildId: channelGuildId,
      isTextBased: () => options.textBased ?? true,
      send: async (message: unknown) => {
        sent.push(message);
        return { id: 'panel-message-1' };
      },
    };
    const context = {
      config: { panelChannelId: PANEL_CHANNEL_ID },
      client: { channels: { fetch: async () => channel } },
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
    };
    const interaction = {
      guildId: 'guild-1',
      channelId: '999999999999999999',
      user: { id: 'user-1', username: 'tester' },
      memberPermissions: { has: () => true },
      member: { roles: { cache: { has: () => false } } },
      options: { getSubcommand: () => 'panel' },
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      deferReply: async (message: Record<string, unknown>) => {
        defers.push(message);
      },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
      showModal: async () => undefined,
    };
    return { sent, replies, defers, edits, context, interaction };
  }

  async function executePanel(harness: ReturnType<typeof createPanelHarness>): Promise<void> {
    const commands = memberApplicationsPlugin.provideCommands?.(harness.context as never) ?? [];
    await commands[0]!.execute(harness.interaction as never);
  }

  it('ギルドが一致すれば defer 後にパネルを送信し、editReply で完了を返す', async () => {
    const harness = createPanelHarness('guild-1');
    await executePanel(harness);
    expect(harness.sent).toHaveLength(1);
    expect(harness.defers).toEqual([{ flags: 64 }]);
    expect(harness.replies).toHaveLength(0);
    expect(harness.edits).toEqual([
      { content: '申請パネルを設置しました。', allowedMentions: { parse: [] } },
    ]);
  });

  it('ギルドが不一致ならパネルを送信せず、editReply でエラーを返す', async () => {
    const harness = createPanelHarness('other-guild');
    await executePanel(harness);
    expect(harness.sent).toHaveLength(0);
    expect(harness.defers).toEqual([{ flags: 64 }]);
    expect(harness.replies).toHaveLength(0);
    expect(harness.edits).toHaveLength(1);
    expect(String(harness.edits[0]?.['content'])).toContain(
      'このサーバーのチャンネルではありません',
    );
  });

  it('テキストチャンネルでなければ送信せず、editReply でエラーを返す', async () => {
    const harness = createPanelHarness('guild-1', { textBased: false });
    await executePanel(harness);
    expect(harness.sent).toHaveLength(0);
    expect(harness.edits).toHaveLength(1);
    expect(String(harness.edits[0]?.['content'])).toContain('利用できません');
  });
});

describe('buildDailyQuizModal', () => {
  it('customId が modal:daily-quiz で、5欄 (問題文/選択肢/正解番号/解説/カテゴリ) のモーダルになる', () => {
    const json = buildDailyQuizModal().toJSON();
    expect(json.custom_id).toBe('herta:member-applications:v1:modal:daily-quiz');
    expect(json.title).toBe('デイリー問題を投稿');
    const components = (json.components ?? []) as unknown as Array<{
      components?: Array<Record<string, unknown>>;
    }>;
    expect(components).toHaveLength(5);
    const inputs = components.map((row) => row.components?.[0] ?? {});
    expect(inputs.map((input) => input['custom_id'])).toEqual([
      'question',
      'choices',
      'correctAnswer',
      'explanation',
      'category',
    ]);
    // 解説は Web と同じく任意 (API の共有検証で空が許容される)
    expect(inputs.find((input) => input['custom_id'] === 'explanation')?.['required']).toBe(false);
    expect(inputs.find((input) => input['custom_id'] === 'question')?.['max_length']).toBe(300);
  });
});

describe('デイリー問題のボタンとモーダル送信', () => {
  const ACCOUNT_OK = { registered: true, submissions: { dailyQuiz: true } };

  function stubFetch(handler: (url: string) => { ok: boolean; status: number; data: unknown }) {
    const calls: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> =
      [];
    vi.stubGlobal(
      'fetch',
      async (url: string, init: { headers: Record<string, string>; body: string }) => {
        calls.push({ url, init });
        const result = handler(url);
        return {
          ok: result.ok,
          status: result.status,
          json: async () => result.data,
        };
      },
    );
    return calls;
  }

  function createContext() {
    return {
      config: {},
      client: { channels: { fetch: async () => null } },
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
    };
  }

  async function dispatch(context: unknown, interaction: unknown): Promise<void> {
    const events = memberApplicationsPlugin.provideEvents?.({} as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
  }

  function baseInteraction(overrides: Record<string, unknown>) {
    return {
      id: 'interaction-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      user: { id: 'user-1', username: 'tester' },
      memberPermissions: { has: () => false },
      member: { roles: { cache: { has: () => false } } },
      reply: async () => undefined,
      deferReply: async () => undefined,
      editReply: async () => undefined,
      showModal: async () => undefined,
      ...overrides,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['IVRM_WEB_API_BASE_URL'];
    delete process.env['HERTA_SUBMIT_BOT_SECRET'];
  });

  function enableSubmitApi(): void {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_SUBMIT_BOT_SECRET'] = 'submit-secret';
  }

  it('ボタン押下でアカウント照会をし、問題なければモーダルを開く', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({ ok: true, status: 200, data: ACCOUNT_OK }));
    const shown: unknown[] = [];
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:apply:daily-quiz',
      isButton: () => true,
      isModalSubmit: () => false,
      showModal: async (modal: unknown) => {
        shown.push(modal);
      },
    });
    await dispatch(createContext(), interaction);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.test/submit/bot/account']);
    expect(shown).toHaveLength(1);
    const modalJson = (shown[0] as { toJSON(): { custom_id: string } }).toJSON();
    expect(modalJson.custom_id).toBe('herta:member-applications:v1:modal:daily-quiz');
  });

  it('アカウントが無ければ誘導文と登録リンクボタンを返し、モーダルは開かない', async () => {
    enableSubmitApi();
    stubFetch(() => ({ ok: false, status: 404, data: { code: 'user_not_registered' } }));
    const replies: Array<Record<string, unknown>> = [];
    let modalShown = false;
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:apply:daily-quiz',
      isButton: () => true,
      isModalSubmit: () => false,
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      showModal: async () => {
        modalShown = true;
      },
    });
    await dispatch(createContext(), interaction);
    expect(modalShown).toBe(false);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.['content']).toBe(MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE);
    expect(replies[0]?.['flags']).toBe(64);
    const components = (replies[0]?.['components'] ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    expect(components[0]?.components[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp' });
  });

  it('モーダル送信で整形済みの下書きを冪等キー付きで提出し、成功文を返す', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({
      ok: true,
      status: 201,
      data: { status: 'ok', state: 'submitted' },
    }));
    const edits: Array<Record<string, unknown>> = [];
    const values: Record<string, string> = {
      question: '日本の首都はどこでしょう？',
      choices: '東京\n大阪\n京都\n札幌',
      correctAnswer: '1',
      explanation: '日本の首都は東京です。',
      category: 'quiz',
    };
    const interaction = baseInteraction({
      id: 'interaction-modal-1',
      customId: 'herta:member-applications:v1:modal:daily-quiz',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id: string) => values[id] ?? '' },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
    });
    await dispatch(createContext(), interaction);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.example.test/submit/bot/daily-quiz');
    expect(calls[0]?.init.headers['Idempotency-Key']).toBe('interaction-modal-1');
    const sent = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(sent).toMatchObject({
      discordUserId: 'user-1',
      guildId: 'guild-1',
      question: '日本の首都はどこでしょう？',
      choices: ['東京', '大阪', '京都', '札幌'],
      correctChoiceIndex: 0,
      category: 'quiz',
    });
    expect(edits).toEqual([
      { content: DAILY_QUIZ_SUCCESS_MESSAGE, allowedMentions: { parse: [] } },
    ]);
  });

  it('選択肢が4つでなければ API を呼ばず、項目名付きのエラーを返す', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({ ok: true, status: 200, data: ACCOUNT_OK }));
    const replies: Array<Record<string, unknown>> = [];
    const values: Record<string, string> = {
      question: '問題文',
      choices: 'a\nb\nc',
      correctAnswer: '1',
      explanation: '',
      category: 'quiz',
    };
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:modal:daily-quiz',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id: string) => values[id] ?? '' },
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
    });
    await dispatch(createContext(), interaction);
    expect(calls).toHaveLength(0);
    expect(replies).toHaveLength(1);
    expect(String(replies[0]?.['content'])).toContain('選択肢は4つ');
  });
});

describe('buildMinecraftLinkModal', () => {
  it('customId が modal:minecraft-link で、ユーザー名1欄 (3〜16文字) のモーダルになる', () => {
    const json = buildMinecraftLinkModal().toJSON();
    expect(json.custom_id).toBe('herta:member-applications:v1:modal:minecraft-link');
    expect(json.title).toBe('Minecraft連携申請');
    const components = (json.components ?? []) as unknown as Array<{
      components?: Array<Record<string, unknown>>;
    }>;
    expect(components).toHaveLength(1);
    const input = components[0]?.components?.[0] ?? {};
    expect(input['custom_id']).toBe('minecraftUsername');
    expect(input['min_length']).toBe(3);
    expect(input['max_length']).toBe(16);
    expect(input['required']).toBe(true);
  });
});

describe('今日は何の日 (S3)', () => {
  it('todayHistoryEnabled のときだけパネルに今日は何の日のボタンが出る', () => {
    const enabled = buildMemberApplicationsPanelMessage(
      normalizeMemberApplicationsConfig({ todayHistoryEnabled: true }),
    );
    const enabledButtons = (
      (enabled.components ?? []) as Array<{ components: Array<Record<string, unknown>> }>
    ).flatMap((row) => row.components);
    const button = enabledButtons.find(
      (candidate) => candidate['custom_id'] === 'herta:member-applications:v1:apply:today-history',
    );
    expect(button).toMatchObject({ type: 2, style: 1, label: '今日は何の日を投稿' });

    const disabled = buildMemberApplicationsPanelMessage(normalizeMemberApplicationsConfig({}));
    const disabledButtons = (
      (disabled.components ?? []) as Array<{ components: Array<Record<string, unknown>> }>
    ).flatMap((row) => row.components);
    expect(
      disabledButtons.some(
        (candidate) =>
          candidate['custom_id'] === 'herta:member-applications:v1:apply:today-history',
      ),
    ).toBe(false);
  });

  it('モーダルは日付/タイトル/概要/カテゴリ/出典URLの5欄 (全て必須)', () => {
    const json = buildTodayHistoryModal().toJSON();
    expect(json.custom_id).toBe('herta:member-applications:v1:modal:today-history');
    expect(json.title).toBe('今日は何の日を投稿');
    const components = (json.components ?? []) as unknown as Array<{
      components?: Array<Record<string, unknown>>;
    }>;
    expect(components).toHaveLength(5);
    const inputs = components.map((row) => row.components?.[0] ?? {});
    expect(inputs.map((input) => input['custom_id'])).toEqual([
      'date',
      'title',
      'summary',
      'category',
      'sourceUrl',
    ]);
    for (const input of inputs) expect(input['required']).toBe(true);
    expect(inputs[0]?.['min_length']).toBe(5);
    expect(inputs[0]?.['max_length']).toBe(10);
  });
});

describe('今日は何の日のモーダル送信', () => {
  const FIELD_VALUES: Record<string, string> = {
    date: '12-25',
    title: 'テスト記念日',
    summary: 'テスト用の概要です。',
    category: 'ゲーム',
    sourceUrl: 'https://example.com/today',
  };

  function createModalHarness(fieldValues: Record<string, string> = FIELD_VALUES) {
    const replies: Array<Record<string, unknown>> = [];
    const defers: Array<Record<string, unknown>> = [];
    const edits: Array<Record<string, unknown>> = [];
    const context = {
      config: { todayHistoryEnabled: true },
      client: { channels: { fetch: async () => null } },
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
    };
    const interaction = {
      id: 'interaction-th-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      customId: 'herta:member-applications:v1:modal:today-history',
      user: { id: 'user-1', username: 'tester' },
      isButton: () => false,
      isModalSubmit: () => true,
      fields: {
        getTextInputValue: (id: string) => {
          const value = fieldValues[id];
          if (value === undefined) throw new Error(`unknown field ${id}`);
          return value;
        },
      },
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      deferReply: async (message: Record<string, unknown>) => {
        defers.push(message);
      },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
      showModal: async () => undefined,
    };
    return { replies, defers, edits, context, interaction };
  }

  async function dispatchModal(harness: ReturnType<typeof createModalHarness>): Promise<void> {
    const events = memberApplicationsPlugin.provideEvents?.({} as never) ?? [];
    const entry = events.find((candidate) => candidate.event === 'interactionCreate');
    await entry!.handler(harness.context as never, harness.interaction as never);
  }

  function stubSubmitEnv(): void {
    vi.stubEnv('IVRM_WEB_API_BASE_URL', 'https://api.example.test');
    vi.stubEnv('HERTA_SUBMIT_BOT_SECRET', 'submit-secret');
  }

  it('正常系: defer 後に Submit Bot API へ送り、受付完了を返す', async () => {
    stubSubmitEnv();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({ status: 'ok', item: { id: 'th_1', status: 'pending_review' } }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const harness = createModalHarness();
      await dispatchModal(harness);
      expect(harness.defers).toEqual([{ flags: 64 }]);
      expect(harness.replies).toHaveLength(0);
      expect(harness.edits).toEqual([
        { content: TODAY_HISTORY_SUCCESS_MESSAGE, allowedMentions: { parse: [] } },
      ]);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [
        string,
        { headers: Record<string, string>; body: string },
      ];
      expect(url).toBe('https://api.example.test/submit/bot/today-history');
      expect(init.headers['X-IVRM-Event-Id']).toBe('mapp-th-interaction-th-1');
      const sent = JSON.parse(init.body) as {
        discordUserId: string;
        guildId: string;
        entry: Record<string, unknown>;
      };
      expect(sent.discordUserId).toBe('user-1');
      expect(sent.guildId).toBe('guild-1');
      expect(sent.entry).toEqual({
        title: 'テスト記念日',
        summary: 'テスト用の概要です。',
        category: 'ゲーム',
        sourceUrl: 'https://example.com/today',
        recurrence: 'annual',
        monthDay: '12-25',
        exactDate: null,
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('アカウント無しは誘導文＋登録リンクボタンで返す', async () => {
    stubSubmitEnv();
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 404,
      json: async () => ({ status: 'error', code: 'user_not_registered' }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const harness = createModalHarness();
      await dispatchModal(harness);
      expect(harness.edits).toHaveLength(1);
      expect(harness.edits[0]?.['content']).toBe(MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE);
      const components = harness.edits[0]?.['components'] as Array<{
        components: Array<Record<string, unknown>>;
      }>;
      expect(components[0]?.components[0]).toMatchObject({
        style: 5,
        url: 'https://member.ivrm.jp',
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('日付の形式が違う場合は API を呼ばず形式エラーを返す', async () => {
    stubSubmitEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      const harness = createModalHarness({ ...FIELD_VALUES, date: '25/12' });
      await dispatchModal(harness);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(harness.defers).toHaveLength(0);
      expect(harness.replies).toHaveLength(1);
      expect(String(harness.replies[0]?.['content'])).toContain('MM-DD');
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('プロフィール申請 (S4)', () => {
  it('profileEnabled のときだけパネルにプロフィール申請ボタンが出る', () => {
    const enabled = buildMemberApplicationsPanelMessage(
      normalizeMemberApplicationsConfig({ profileEnabled: true }),
    );
    const enabledButtons = (
      (enabled.components ?? []) as Array<{ components: Array<Record<string, unknown>> }>
    ).flatMap((row) => row.components);
    const button = enabledButtons.find(
      (candidate) => candidate['custom_id'] === 'herta:member-applications:v1:apply:profile',
    );
    expect(button).toMatchObject({ type: 2, style: 1, label: 'プロフィール申請' });

    const disabled = buildMemberApplicationsPanelMessage(normalizeMemberApplicationsConfig({}));
    const disabledButtons = (
      (disabled.components ?? []) as Array<{ components: Array<Record<string, unknown>> }>
    ).flatMap((row) => row.components);
    expect(
      disabledButtons.some(
        (candidate) => candidate['custom_id'] === 'herta:member-applications:v1:apply:profile',
      ),
    ).toBe(false);
  });

  it('モーダルは必須5欄 (表示名/slug/誕生日/好きなゲーム/自己紹介) で上限は Web 検証に一致する', () => {
    const json = buildProfileModal().toJSON();
    expect(json.custom_id).toBe('herta:member-applications:v1:modal:profile');
    expect(json.title).toBe('プロフィール申請');
    const components = (json.components ?? []) as unknown as Array<{
      components?: Array<Record<string, unknown>>;
    }>;
    expect(components).toHaveLength(5);
    const inputs = components.map((row) => row.components?.[0] ?? {});
    expect(inputs.map((input) => input['custom_id'])).toEqual([
      'displayName',
      'slug',
      'birthday',
      'favoriteGame',
      'shortBio',
    ]);
    for (const input of inputs) expect(input['required']).toBe(true);
    expect(inputs.map((input) => input['max_length'])).toEqual([80, 40, 10, 100, 500]);
    expect(inputs.find((input) => input['custom_id'] === 'slug')?.['min_length']).toBe(3);
    expect(inputs.find((input) => input['custom_id'] === 'birthday')?.['min_length']).toBe(10);
  });
});

describe('プロフィール申請のボタンとモーダル送信', () => {
  const ACCOUNT_OK = { registered: true, submissions: { profile: true } };

  function stubFetch(handler: (url: string) => { ok: boolean; status: number; data: unknown }) {
    const calls: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> =
      [];
    vi.stubGlobal(
      'fetch',
      async (url: string, init: { headers: Record<string, string>; body: string }) => {
        calls.push({ url, init });
        const result = handler(url);
        return {
          ok: result.ok,
          status: result.status,
          json: async () => result.data,
        };
      },
    );
    return calls;
  }

  function createContext(config: Record<string, unknown> = { profileEnabled: true }) {
    return {
      config,
      client: { channels: { fetch: async () => null } },
      logger: { warn: () => undefined, info: () => undefined, error: () => undefined },
    };
  }

  async function dispatch(context: unknown, interaction: unknown): Promise<void> {
    const events = memberApplicationsPlugin.provideEvents?.({} as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
  }

  function baseInteraction(overrides: Record<string, unknown>) {
    return {
      id: 'interaction-1',
      guildId: 'guild-1',
      channelId: 'channel-1',
      user: { id: 'user-1', username: 'tester' },
      memberPermissions: { has: () => false },
      member: { roles: { cache: { has: () => false } } },
      reply: async () => undefined,
      deferReply: async () => undefined,
      editReply: async () => undefined,
      showModal: async () => undefined,
      ...overrides,
    };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['IVRM_WEB_API_BASE_URL'];
    delete process.env['HERTA_SUBMIT_BOT_SECRET'];
  });

  function enableSubmitApi(): void {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_SUBMIT_BOT_SECRET'] = 'submit-secret';
  }

  it('ボタン押下でアカウント照会をし、問題なければモーダルを開く', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({ ok: true, status: 200, data: ACCOUNT_OK }));
    const shown: unknown[] = [];
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:apply:profile',
      isButton: () => true,
      isModalSubmit: () => false,
      showModal: async (modal: unknown) => {
        shown.push(modal);
      },
    });
    await dispatch(createContext(), interaction);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.test/submit/bot/account']);
    expect(shown).toHaveLength(1);
    const modalJson = (shown[0] as { toJSON(): { custom_id: string } }).toJSON();
    expect(modalJson.custom_id).toBe('herta:member-applications:v1:modal:profile');
  });

  it('アカウントが無ければ誘導文と登録リンクボタンを返し、モーダルは開かない', async () => {
    enableSubmitApi();
    stubFetch(() => ({ ok: false, status: 404, data: { code: 'user_not_registered' } }));
    const replies: Array<Record<string, unknown>> = [];
    let modalShown = false;
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:apply:profile',
      isButton: () => true,
      isModalSubmit: () => false,
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      showModal: async () => {
        modalShown = true;
      },
    });
    await dispatch(createContext(), interaction);
    expect(modalShown).toBe(false);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.['content']).toBe(MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE);
    expect(replies[0]?.['flags']).toBe(64);
    const components = (replies[0]?.['components'] ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    expect(components[0]?.components[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp' });
  });

  it('API 側で profile が無効なら受付停止の文面を返し、モーダルは開かない', async () => {
    enableSubmitApi();
    stubFetch(() => ({
      ok: true,
      status: 200,
      data: { registered: true, submissions: { profile: false } },
    }));
    const replies: Array<Record<string, unknown>> = [];
    let modalShown = false;
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:apply:profile',
      isButton: () => true,
      isModalSubmit: () => false,
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
      showModal: async () => {
        modalShown = true;
      },
    });
    await dispatch(createContext(), interaction);
    expect(modalShown).toBe(false);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.['content']).toBe(PROFILE_NOT_ENABLED_MESSAGE);
  });

  it('モーダル送信で必須5項目を profile として送り、成功文に Web 追記案内が含まれる', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({
      ok: true,
      status: 201,
      data: { status: 'ok', state: 'pending_review' },
    }));
    const edits: Array<Record<string, unknown>> = [];
    const defers: Array<Record<string, unknown>> = [];
    const values: Record<string, string> = {
      displayName: 'テスト太郎',
      slug: 'Test-Taro',
      birthday: '2000-01-01',
      favoriteGame: '原神',
      shortBio: 'よろしくお願いします。',
    };
    const interaction = baseInteraction({
      id: 'interaction-pf-1',
      customId: 'herta:member-applications:v1:modal:profile',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id: string) => values[id] ?? '' },
      deferReply: async (message: Record<string, unknown>) => {
        defers.push(message);
      },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
    });
    await dispatch(createContext(), interaction);
    expect(defers).toEqual([{ flags: 64 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.example.test/submit/bot/profile');
    expect(calls[0]?.init.headers['X-IVRM-Event-Id']).toBe('mapp-pf-interaction-pf-1');
    const sent = JSON.parse(calls[0]?.init.body ?? '{}') as Record<string, unknown>;
    expect(sent).toEqual({
      discordUserId: 'user-1',
      guildId: 'guild-1',
      profile: {
        displayName: 'テスト太郎',
        slug: 'test-taro',
        birthday: '2000-01-01',
        favoriteGame: '原神',
        shortBio: 'よろしくお願いします。',
      },
    });
    expect(edits).toEqual([{ content: PROFILE_SUCCESS_MESSAGE, allowedMentions: { parse: [] } }]);
    expect(PROFILE_SUCCESS_MESSAGE).toContain('Web ポータルで追記できます');
  });

  it('slug の形式が違えば API を呼ばず、項目名付きのエラーを返す', async () => {
    enableSubmitApi();
    const calls = stubFetch(() => ({ ok: true, status: 200, data: ACCOUNT_OK }));
    const replies: Array<Record<string, unknown>> = [];
    const values: Record<string, string> = {
      displayName: 'テスト太郎',
      slug: 'a--b',
      birthday: '2000-01-01',
      favoriteGame: '原神',
      shortBio: 'よろしく。',
    };
    const interaction = baseInteraction({
      customId: 'herta:member-applications:v1:modal:profile',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id: string) => values[id] ?? '' },
      reply: async (message: Record<string, unknown>) => {
        replies.push(message);
      },
    });
    await dispatch(createContext(), interaction);
    expect(calls).toHaveLength(0);
    expect(replies).toHaveLength(1);
    expect(String(replies[0]?.['content'])).toContain('slug');
  });

  it('アカウント無しのモーダル送信は誘導文＋登録リンクボタンで返す', async () => {
    enableSubmitApi();
    stubFetch(() => ({ ok: false, status: 404, data: { code: 'user_not_registered' } }));
    const edits: Array<Record<string, unknown>> = [];
    const values: Record<string, string> = {
      displayName: 'テスト太郎',
      slug: 'test-taro',
      birthday: '2000-01-01',
      favoriteGame: '原神',
      shortBio: 'よろしく。',
    };
    const interaction = baseInteraction({
      id: 'interaction-pf-2',
      customId: 'herta:member-applications:v1:modal:profile',
      isButton: () => false,
      isModalSubmit: () => true,
      fields: { getTextInputValue: (id: string) => values[id] ?? '' },
      editReply: async (message: Record<string, unknown>) => {
        edits.push(message);
      },
    });
    await dispatch(createContext(), interaction);
    expect(edits).toHaveLength(1);
    expect(edits[0]?.['content']).toBe(MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE);
    const components = (edits[0]?.['components'] ?? []) as Array<{
      components: Array<Record<string, unknown>>;
    }>;
    expect(components[0]?.components[0]).toMatchObject({ style: 5, url: 'https://member.ivrm.jp' });
  });
});
