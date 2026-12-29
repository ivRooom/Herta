import { afterEach, describe, expect, it, vi } from 'vitest';
import { ButtonStyle, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import {
  buildValorantLoginMethodChoiceMessage,
  buildValorantStoreLinkMessage,
  normalizeValorantConfig,
  valorantPlugin,
  VALORANT_STORE_PORTAL_URL,
} from './valorant.js';
import { valorantManifest } from '@herta/plugin-catalog';
import { VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX } from './valorant-notifications-api.js';

vi.mock('./valorant-pick-card.js', () => ({
  renderValorantPickCard: vi.fn(async () => Buffer.from('mock-image')),
}));

function fixture(
  map: string | null = null,
  enabled = true,
  members: Array<{ id: string; bot?: boolean }> = [],
  maxParticipants = 5,
  expiryOverride?: Date,
  vcAutoJoin = false,
  earlyJoiners: string[] | null = null,
) {
  const create = vi.fn().mockResolvedValue({
    id: 'cfc92874-f6ab-4a68-9acf-c5ecc5010a05',
    mode: map ? 'TACTICAL' : 'RANDOM',
    mapId: map,
    guildId: 'guild',
    channelId: 'channel',
    creatorId: 'owner',
    status: 'OPEN',
    maxParticipants: 5,
    participants: [],
    expiresAt: expiryOverride ?? new Date(Date.now() + 10000),
    createdAt: new Date(),
    completedAt: null,
    result: null,
  });
  const memberSlots = Object.fromEntries(members.map((user, i) => [`member${i + 1}`, user]));
  const update = vi.fn().mockResolvedValue({});
  const findUnique = vi.fn().mockResolvedValue({ enabled, config: { enabled, maxParticipants } });
  // Models a member auto-registered after session creation but before the
  // message ID was stored (#1048): the reload after storing the ID sees them.
  const messageEdit = vi.fn().mockResolvedValue({});
  const findFirst =
    earlyJoiners === null
      ? undefined
      : vi.fn().mockResolvedValue({
          id: 'cfc92874-f6ab-4a68-9acf-c5ecc5010a05',
          mode: map ? 'TACTICAL' : 'RANDOM',
          mapId: map,
          guildId: 'guild',
          channelId: 'channel',
          messageId: 'posted-message',
          creatorId: 'owner',
          status: 'OPEN',
          voiceChannelId: '123456789012345678',
          vcAutoJoin: true,
          optedOutUserIds: [],
          trollOffUserIds: [],
          maxParticipants: 5,
          participants: earlyJoiners.map((userId) => ({ userId })),
          expiresAt: expiryOverride ?? new Date(Date.now() + 10000),
          createdAt: new Date(),
          updatedAt: new Date(),
          completedAt: null,
          result: null,
          candidates: [],
        });
  const client =
    earlyJoiners === null
      ? undefined
      : {
          guilds: {
            fetch: vi.fn().mockResolvedValue({
              channels: {
                fetch: vi.fn().mockResolvedValue({
                  isTextBased: () => true,
                  messages: { fetch: vi.fn().mockResolvedValue({ edit: messageEdit }) },
                }),
              },
            }),
          },
        };
  const followUp = vi.fn().mockResolvedValue({ id: 'posted-message' });
  const editReply = vi.fn();
  const deferReply = vi.fn();
  const reply = vi.fn();
  const interaction = {
    guildId: 'guild',
    channelId: 'channel',
    user: { id: 'owner' },
    appPermissions: null,
    options: {
      getSubcommand: () => 'random',
      getString: () => map,
      getBoolean: (name: string) => (name === 'vc_auto_join' ? vcAutoJoin : null),
      getUser: (name: string) => memberSlots[name] ?? null,
      getMember: (name: string) => (memberSlots[name] ? { user: memberSlots[name] } : null),
    },
    deferred: false,
    replied: false,
    deferReply,
    reply,
    editReply,
    followUp,
    client,
  };
  const context = {
    config: { enabled },
    prisma: {
      guildPlugin: { findUnique },
      valorantPickSession: { create, update, findFirst },
      valorantRoster: { findUnique: vi.fn().mockResolvedValue(null) },
    },
    logger: { error: vi.fn(), warn: vi.fn() },
  } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
  return {
    create,
    update,
    findUnique,
    findFirst,
    messageEdit,
    followUp,
    editReply,
    deferReply,
    reply,
    run: async () => {
      const commands = await valorantPlugin.provideCommands!(context);
      await commands[0]!.execute(interaction as unknown as ChatInputCommandInteraction);
    },
  };
}
describe('VALORANT button recruitment slash command', () => {
  it('preserves default legacy candidates and clamps session settings', () => {
    expect(normalizeValorantConfig({}).maxParticipants).toBe(5);
    expect(normalizeValorantConfig({ maxParticipants: 8 }).maxParticipants).toBe(5);
    expect(normalizeValorantConfig({ sessionDurationMinutes: 2 }).sessionDurationMinutes).toBe(5);
    expect(normalizeValorantConfig({ enabledAgents: [] }).enabledAgents).toEqual([]);
  });
  it('creates a DB-backed OPEN session without requiring a VC connection', async () => {
    const f = fixture();
    await f.run();
    expect(f.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ guildId: 'guild', mode: 'RANDOM', mapId: null }),
      }),
    );
    expect(f.followUp).toHaveBeenCalledOnce();
    expect(f.followUp.mock.calls[0]![0].components[0].components).toHaveLength(4);
    expect(f.followUp.mock.calls[0]![0].components[1].components).toHaveLength(2);
    expect(f.followUp.mock.calls[0]![0].components[1].components[0].data.label).toBe(
      '🔊 VC全員参加',
    );
    const createdSession = await f.create.mock.results[0]!.value;
    const expiryUnix = Math.floor(createdSession.expiresAt.getTime() / 1000);
    expect(f.followUp.mock.calls[0]![0].embeds[0].data.description).toContain(
      `募集期限：<t:${expiryUnix}:R>`,
    );
    expect(f.followUp.mock.calls[0]![0].embeds[0].data.description).not.toContain('再抽選期限：');
    expect(f.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { messageId: 'posted-message' },
      }),
    );
  });
  it('fails closed without malformed Discord time tags for an invalid DB expiry', async () => {
    const f = fixture(null, true, [], 5, new Date(Number.NaN));
    await f.run();
    const message = f.followUp.mock.calls[0]![0];
    expect(message.embeds[0].data.description).toContain('状態：期限切れ');
    expect(message.embeds[0].data.description).not.toContain('募集期限：');
    expect(message.embeds[0].data.description).not.toContain('<t:NaN:R>');
    const buttons = message.components[0].components as Array<{ data: { disabled?: boolean } }>;
    expect(buttons.every((button) => button.data.disabled)).toBe(true);
  });

  it('stores the vc_auto_join opt-in on the session and announces it in the reply', async () => {
    const f = fixture(null, true, [], 5, undefined, true);
    await f.run();
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ vcAutoJoin: true }),
      }),
    );
    expect(f.editReply).toHaveBeenCalledWith(expect.stringContaining('自動で参加登録されます'));
  });
  it('defaults vc_auto_join to off when the option is not given', async () => {
    const f = fixture();
    await f.run();
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ vcAutoJoin: false }),
      }),
    );
  });
  it('refreshes the initial post when a member is auto-registered before the message ID is stored', async () => {
    const f = fixture(null, true, [], 5, undefined, true, ['111111111111111111']);
    await f.run();
    expect(f.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { messageId: 'posted-message' } }),
    );
    expect(f.findFirst).toHaveBeenCalled();
    expect(f.messageEdit).toHaveBeenCalledOnce();
    const payload = f.messageEdit.mock.calls[0]![0] as {
      embeds: Array<{ data: { description?: string } }>;
    };
    expect(payload.embeds[0]!.data.description).toContain('参加者：1 / 5');
    expect(payload.embeds[0]!.data.description).toContain('<@111111111111111111>');
  });
  it('leaves the initial post alone when nobody joined before the message ID was stored', async () => {
    const f = fixture(null, true, [], 5, undefined, true, []);
    await f.run();
    expect(f.findFirst).toHaveBeenCalled();
    expect(f.messageEdit).not.toHaveBeenCalled();
  });
  it('uses tactical mode when a map is selected', async () => {
    const f = fixture('Ascent');
    await f.run();
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ mode: 'TACTICAL', mapId: 'Ascent' }),
      }),
    );
  });
  it('registers 5 optional Discord user mention options', () => {
    const random = valorantManifest.commands[0]!.subcommands!.find(({ name }) => name === 'random');
    expect(random?.options?.filter(({ type }) => type === 'user')).toHaveLength(5);
  });
  it('commits @mentioned users directly and shows only the reroll button', async () => {
    const f = fixture(null, true, [{ id: 'alice' }, { id: 'bob' }]);
    // The mock should model the completed row returned by Prisma.
    f.create.mockImplementationOnce(
      async ({
        data,
      }: {
        data: {
          participants: { create: { userId: string }[] };
          result: unknown;
          [key: string]: unknown;
        };
      }) => ({
        ...data,
        id: 'cfc92874-f6ab-4a68-9acf-c5ecc5010a05',
        participants: data.participants.create.map(({ userId }: { userId: string }) => ({
          userId,
        })),
        createdAt: new Date(),
        result: data.result,
      }),
    );
    await f.run();
    expect(f.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'COMPLETED',
          maxParticipants: 2,
          participants: { create: [{ userId: 'alice' }, { userId: 'bob' }] },
        }),
      }),
    );
    const components = f.followUp.mock.calls[0]![0].components[0].components;
    expect(components).toHaveLength(1);
    expect(components[0].data.label).toBe('再抽選');
    const expiresAt = f.create.mock.calls[0]![0].data.expiresAt as Date;
    expect(f.followUp.mock.calls[0]![0].embeds[0].data.description).toContain(
      `再抽選期限：<t:${Math.floor(expiresAt.getTime() / 1000)}:R>`,
    );
    expect(f.followUp.mock.calls[0]![0].embeds[0].data.description).not.toContain('募集期限：');
    expect(f.followUp.mock.calls[0]![0].embeds[0].data.image?.url).toBe(
      'attachment://valorant-pick.png',
    );
    expect(f.followUp.mock.calls[0]![0].files).toHaveLength(1);
    expect(f.editReply).toHaveBeenCalledWith(expect.stringContaining('抽選が完了'));
  });
  it('rejects duplicate @mentions without creating a session', async () => {
    const f = fixture(null, true, [{ id: 'alice' }, { id: 'alice' }]);
    await f.run();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.editReply).toHaveBeenCalledWith(expect.stringContaining('重複'));
  });
  it('honors the Guild participant limit for direct draws', async () => {
    const f = fixture(null, true, [{ id: 'alice' }, { id: 'bob' }], 1);
    await f.run();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.editReply).toHaveBeenCalledWith(expect.stringContaining('上限'));
  });
  it('rejects @mention of bot accounts', async () => {
    const f = fixture(null, true, [{ id: 'bot', bot: true }]);
    await f.run();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.editReply).toHaveBeenCalledWith(expect.stringContaining('Bot'));
  });
  it('fails privately when the plugin is disabled', async () => {
    const f = fixture(null, false);
    await f.run();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.followUp).not.toHaveBeenCalled();
    expect(f.reply).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('無効'),
        flags: MessageFlags.Ephemeral,
      }),
    );
  });
});

describe('VALORANT store link guidance (#1152)', () => {
  it('registers the store subcommand in the manifest', () => {
    const store = valorantManifest.commands[0]!.subcommands!.find(({ name }) => name === 'store');
    expect(store).toBeDefined();
    expect(store?.description).toContain('デイリーストア');
    expect(store?.options ?? []).toHaveLength(0);
  });

  it('builds a login embed with an extension login link button', () => {
    const message = buildValorantStoreLinkMessage();
    expect(message.embeds).toHaveLength(1);
    const embed = message.embeds[0]!.data;
    expect(embed.title).toBe('Riotアカウントにログイン');
    expect(embed.description).toContain('VALORANTストア連携');
    const fieldText = (embed.fields ?? [])
      .map((field) => `${field.name}\n${field.value}`)
      .join('\n');
    expect(fieldText).toContain('拡張機能でログイン');
    expect(fieldText).toContain('ペアリングコード');
    expect(fieldText).toContain('貼り付け');
    expect(message.components).toHaveLength(1);
    const buttons = message.components[0]!.components;
    expect(buttons).toHaveLength(1);
    const buttonData = buttons[0]!.data as { label?: string; style?: ButtonStyle; url?: string };
    expect(buttonData.label).toBe('拡張機能でログイン');
    expect(buttonData.style).toBe(ButtonStyle.Link);
    expect(buttonData.url).toBe(VALORANT_STORE_PORTAL_URL);
    expect(VALORANT_STORE_PORTAL_URL).toBe('https://member.ivrm.jp/games/valorant');
  });
});

describe('VALORANT store view commands (#1153)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;

  function storeInteraction(subcommand: string) {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'owner' },
      appPermissions: null,
      options: {
        getSubcommand: () => subcommand,
        getString: () => null,
        getBoolean: () => null,
        getUser: () => null,
        getMember: () => null,
      },
      deferred: false,
      replied: false,
      deferReply,
      reply,
      editReply,
      followUp: vi.fn().mockResolvedValue({}),
      client: undefined,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
    return { interaction, context, reply, deferReply, editReply };
  }

  async function executeStoreCommand(subcommand: string) {
    const fixture = storeInteraction(subcommand);
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    return fixture;
  }

  it('registers the store / nightmarket / wallet subcommands in the manifest (daily abolished, #1243)', () => {
    const names = (valorantManifest.commands[0]!.subcommands ?? []).map(({ name }) => name);
    expect(names).toContain('store');
    expect(names).not.toContain('daily');
    expect(names).toContain('nightmarket');
    expect(names).toContain('wallet');
    for (const name of ['store', 'nightmarket', 'wallet']) {
      const sub = valorantManifest.commands[0]!.subcommands!.find((entry) => entry.name === name);
      expect(sub?.options ?? []).toHaveLength(0);
    }
  });

  it('fails soft without calling the API while the Bot API env is unset', async () => {
    const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
    for (const key of ENV_KEYS) delete process.env[key];
    try {
      const { reply, deferReply } = await executeStoreCommand('store');
      expect(deferReply).not.toHaveBeenCalled();
      expect(reply).toHaveBeenCalledOnce();
      const payload = reply.mock.calls[0]![0];
      expect(payload.flags).toBe(MessageFlags.Ephemeral);
      expect(payload.content).toContain('利用できません');
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('renders the store embeds for a linked member as a public post (#1243)', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'ok',
            linked: true,
            state: 'active',
            riotIdName: 'Player',
            riotIdTag: 'JP1',
            fetchedAt: '2026-12-17T00:00:00.000Z',
            source: 'live',
            daily: {
              remainingSeconds: 3600,
              offers: [
                {
                  itemLevelUuid: 'level-1',
                  costVp: 1775,
                  name: 'プライム ガーディアン',
                  nameEn: 'Prime Guardian',
                  iconUrl: null,
                  tier: null,
                },
              ],
            },
            featuredBundle: null,
            nightMarket: null,
            wallet: { valorantPoints: 100, kingdomCredits: 200, radianitePoints: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { deferReply, editReply, reply } = await executeStoreCommand('store');
      expect(reply).not.toHaveBeenCalled();
      // #1243: store は公開投稿 (Ephemeral フラグなしで defer する)
      expect(deferReply).toHaveBeenCalledWith({});
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload.embeds).toHaveLength(2);
      expect(payload.embeds[0].data.title).toBe('今日のストア');
      expect(payload.embeds[1].data.title).toBe('プライム ガーディアン');
      const [url, init] = fetchMock.mock.calls[0]! as unknown as [
        string,
        { headers: Record<string, string> },
      ];
      expect(url).toBe('https://api.example.test/valorant/bot/store/today');
      expect(init.headers['X-IVRM-Signature']).toBeTypeOf('string');
    } finally {
      vi.unstubAllGlobals();
      for (const key of ENV_KEYS) delete process.env[key];
    }
  });

  it('keeps the nightmarket reply ephemeral (#1243)', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              status: 'ok',
              linked: true,
              state: 'active',
              riotIdName: 'Player',
              riotIdTag: 'JP1',
              fetchedAt: '2026-12-17T00:00:00.000Z',
              source: 'live',
              daily: { remainingSeconds: 3600, offers: [] },
              featuredBundle: null,
              nightMarket: null,
              wallet: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      ),
    );
    try {
      const { deferReply, editReply } = await executeStoreCommand('nightmarket');
      expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload.embeds[0].data.title).toBe('ナイトマーケット');
    } finally {
      vi.unstubAllGlobals();
      for (const key of ENV_KEYS) delete process.env[key];
    }
  });

  it('guides an unlinked member from /valorant store to the link guidance (#1243)', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'ok', linked: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    try {
      const { editReply } = await executeStoreCommand('store');
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload.embeds[0].data.title).toBe('Riotアカウントにログイン');
      expect(payload.components[0].components[0].data.url).toBe(VALORANT_STORE_PORTAL_URL);
    } finally {
      vi.unstubAllGlobals();
      for (const key of ENV_KEYS) delete process.env[key];
    }
  });

  it('guides an unlinked member to the link entry message', async () => {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'ok', linked: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    try {
      const { editReply } = await executeStoreCommand('wallet');
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload.embeds[0].data.title).toBe('Riotアカウントにログイン');
      expect(payload.components[0].components[0].data.url).toBe(VALORANT_STORE_PORTAL_URL);
    } finally {
      vi.unstubAllGlobals();
      for (const key of ENV_KEYS) delete process.env[key];
    }
  });
});

describe('VALORANT store display enhancements (#1159)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;

  function storeBody() {
    return {
      status: 'ok',
      linked: true,
      state: 'active',
      riotIdName: 'Player',
      riotIdTag: 'JP1',
      fetchedAt: '2026-12-17T00:00:00.000Z',
      source: 'live',
      daily: {
        remainingSeconds: 3600,
        offers: [
          {
            itemLevelUuid: 'level-1',
            costVp: 1775,
            name: 'プライム ガーディアン',
            nameEn: 'Prime Guardian',
            iconUrl: null,
            tier: null,
            videos: null,
          },
        ],
      },
      featuredBundle: {
        bundleUuid: 'bundle-1',
        name: 'プライム バンドル',
        nameEn: 'Prime Bundle',
        iconUrl: null,
        totalBaseCostVp: 12625,
        totalDiscountedCostVp: 7100,
        discountPercent: 44,
        durationRemainingSeconds: 3600,
        items: [],
      },
      nightMarket: null,
      accessory: {
        remainingSeconds: 3600,
        offers: [
          {
            itemUuid: 'buddy-1',
            itemKind: 'buddy',
            costKc: 2500,
            name: 'プライム バディー',
            nameEn: 'Prime Buddy',
            iconUrl: null,
          },
        ],
      },
      wallet: { valorantPoints: 100, kingdomCredits: 200, radianitePoints: 3 },
    };
  }

  function stubStoreFetch() {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(storeBody()), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function enableStoreApi(): void {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) delete process.env[key];
  });

  it('attaches only the accessory button to the store reply, with no bundle embed or button (#1243)', async () => {
    enableStoreApi();
    stubStoreFetch();
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'owner' },
      appPermissions: null,
      options: {
        getSubcommand: () => 'store',
        getString: () => null,
        getBoolean: () => null,
        getUser: () => null,
        getMember: () => null,
      },
      deferred: false,
      replied: false,
      deferReply,
      reply,
      editReply,
      followUp: vi.fn().mockResolvedValue({}),
      client: undefined,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
    const commands = await valorantPlugin.provideCommands!(context);
    await commands[0]!.execute(interaction as unknown as ChatInputCommandInteraction);
    // #1243: store は公開投稿 (Ephemeral フラグなしで defer する)
    expect(deferReply).toHaveBeenCalledWith({});
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    // バンドルの埋め込み表示は廃止 (応答に featuredBundle があっても出さない)
    expect(payload.embeds.map((embed: { data: { title?: string } }) => embed.data.title)).toEqual([
      '今日のストア',
      'プライム ガーディアン',
    ]);
    // #1200: ボタン行の末尾にはポータルへのリンクボタン (custom_id を持たない) が常時付く。
    // リンクボタンは URL で識別し、ボタン行全体の構成を検証する。
    const buttonKeys = (payload.components ?? []).flatMap((row: { components: unknown[] }) =>
      row.components.map((button) => {
        const data = (button as { data: { custom_id?: string; url?: string } }).data;
        return data.custom_id ?? data.url;
      }),
    );
    expect(buttonKeys).toEqual([
      'herta:valorant:store:v1:accessory:owner',
      // #1200 のポータル URL は #store アンカー付き (valorant-store-api 側の定数。
      // このファイルが import している #1152 の VALORANT_STORE_PORTAL_URL とは別)
      'https://member.ivrm.jp/games/valorant#store',
    ]);
    // ウォレット行が store のヘッダーに入る
    expect(payload.embeds[0].data.description).toContain('ウォレット: VP 100・RP 3・KC 200');
  });

  async function dispatchButton(customId: string, userId: string) {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      customId,
      guildId: 'guild',
      channelId: 'channel',
      user: { id: userId },
      isButton: () => true,
      isStringSelectMenu: () => false,
      deferReply,
      reply,
      editReply,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    };
    const events = valorantPlugin.provideEvents?.(context as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
    return { reply, deferReply, editReply };
  }

  it('opens the accessory store publicly for the owner behind the button (#1243)', async () => {
    enableStoreApi();
    const fetchMock = stubStoreFetch();
    const { deferReply, editReply, reply } = await dispatchButton(
      'herta:valorant:store:v1:accessory:owner',
      'owner',
    );
    expect(reply).not.toHaveBeenCalled();
    // #1243: アクセサリー表示も公開投稿 (Ephemeral フラグなしで defer する)
    expect(deferReply).toHaveBeenCalledWith({});
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('アクセサリーストア');
    expect(payload.embeds[1].data.title).toBe('プライム バディー');
  });

  it('still opens the bundle list behind a legacy bundle button', async () => {
    enableStoreApi();
    stubStoreFetch();
    const { editReply } = await dispatchButton('herta:valorant:store:v1:bundles:owner', 'owner');
    const payload = editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('プライム バンドル');
  });

  it('refuses other users without fetching their store', async () => {
    enableStoreApi();
    const fetchMock = stubStoreFetch();
    const { reply, deferReply, editReply } = await dispatchButton(
      'herta:valorant:store:v1:accessory:owner',
      'someone-else',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deferReply).not.toHaveBeenCalled();
    expect(editReply).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    const payload = reply.mock.calls[0]![0];
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    expect(payload.content).toContain('本人だけが使えます');
    expect(payload.content).toContain('/valorant store');
  });
});

describe('VALORANT ranking command (#1199)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;

  function rankingInteraction(options: { metric?: string | null; period?: number | null } = {}) {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'owner' },
      appPermissions: null,
      options: {
        getSubcommand: () => 'ranking',
        getString: (name: string) => (name === 'metric' ? (options.metric ?? null) : null),
        getInteger: (name: string) => (name === 'period' ? (options.period ?? null) : null),
        getBoolean: () => null,
        getUser: () => null,
        getMember: () => null,
      },
      deferred: false,
      replied: false,
      deferReply,
      reply,
      editReply,
      followUp: vi.fn().mockResolvedValue({}),
      client: undefined,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
    return { interaction, context, reply, deferReply, editReply };
  }

  async function executeRanking(options: { metric?: string | null; period?: number | null } = {}) {
    const fixture = rankingInteraction(options);
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    return fixture;
  }

  function enableRankingApi() {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
  }

  function clearEnv() {
    for (const key of ENV_KEYS) delete process.env[key];
  }

  it('registers the ranking subcommand with the metric and period choices', () => {
    const sub = valorantManifest.commands[0]!.subcommands!.find(
      (entry) => entry.name === 'ranking',
    );
    expect(sub).toBeDefined();
    const metric = sub!.options!.find((option) => option.name === 'metric');
    expect(metric?.choices?.map((choice) => choice.value)).toEqual([
      'valorant_kills',
      'valorant_winrate',
      'valorant_assists',
      'valorant_matches',
      'valorant_win_streak',
    ]);
    const period = sub!.options!.find((option) => option.name === 'period');
    expect(period?.choices?.map((choice) => Number(choice.value))).toEqual([30, 90, 365]);
  });

  it('fails soft without calling the API while the Bot API env is unset', async () => {
    const saved = ENV_KEYS.map((key) => [key, process.env[key]] as const);
    clearEnv();
    try {
      const { reply, deferReply } = await executeRanking();
      expect(deferReply).not.toHaveBeenCalled();
      expect(reply).toHaveBeenCalledOnce();
      const payload = reply.mock.calls[0]![0];
      expect(payload.flags).toBe(MessageFlags.Ephemeral);
      expect(payload.content).toContain('利用できません');
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it('posts the board publicly and forwards the chosen metric and period', async () => {
    enableRankingApi();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            status: 'ok',
            game: 'valorant',
            metric: { key: 'valorant_win_streak', label: '連勝数', days: 30 },
            metrics: [{ key: 'valorant_win_streak', label: '連勝数', available: true }],
            populationSize: 3,
            rankedCount: 3,
            entries: [
              {
                rank: 1,
                memberName: 'プレイヤー01',
                value: 125,
                displayValue: '125',
                detail: null,
                details: [],
                isSelf: false,
              },
            ],
            self: {
              rank: 1,
              memberName: 'プレイヤー01',
              value: 125,
              displayValue: '125',
              detail: null,
              details: [],
              isSelf: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const { deferReply, editReply, reply } = await executeRanking({
        metric: 'valorant_win_streak',
        period: 30,
      });
      expect(reply).not.toHaveBeenCalled();
      // Public reply: the ranking is community data, not an ephemeral one.
      expect(deferReply).toHaveBeenCalledWith();
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload.embeds[0].data.title).toBe('VALORANT ランキング — 連勝数');
      const [url, init] = fetchMock.mock.calls[0]! as unknown as [
        string,
        { body: string; headers: Record<string, string> },
      ];
      expect(url).toBe('https://api.example.test/valorant/bot/ranking');
      expect(JSON.parse(init.body)).toEqual({
        discordUserId: 'owner',
        guildId: 'guild',
        metric: 'valorant_win_streak',
        days: 30,
      });
      expect(init.headers['X-IVRM-Signature']).toBeTypeOf('string');
    } finally {
      vi.unstubAllGlobals();
      clearEnv();
    }
  });

  it('guides a caller with no portal member to the portal', async () => {
    enableRankingApi();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'error', code: 'member_not_found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    try {
      const { editReply } = await executeRanking();
      expect(editReply).toHaveBeenCalledOnce();
      const payload = editReply.mock.calls[0]![0];
      expect(payload).toContain('メンバー登録が見つかりませんでした');
      expect(payload).toContain('https://member.ivrm.jp/games/valorant');
    } finally {
      vi.unstubAllGlobals();
      clearEnv();
    }
  });
});

describe('VALORANT mobile login (#1203, #1227)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;
  const PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const QR_URL = 'https://qrlogin.riotgames.com/riotmobile?cluster=uw2&suuid=abc';

  function enableMobileLoginApi() {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
  }

  function clearEnv() {
    for (const key of ENV_KEYS) delete process.env[key];
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    clearEnv();
  });

  function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  /** start → qr → status (terminal を即返す) の Bot API を URL で振り分ける */
  function stubMobileLoginFetch(options: { startStatus?: number; state?: string } = {}) {
    const fetchMock = vi.fn(async (url: unknown) => {
      const path = String(url);
      if (path.endsWith('/mobile-login/start')) {
        if (options.startStatus === 404) {
          return json({ status: 'error', code: 'valorant_store_mobile_login_disabled' }, 404);
        }
        return json({
          status: 'ok',
          sessionId: 'session-1',
          qrUrl: QR_URL,
          expiresAt: '2027-01-01T00:05:00.000Z',
        });
      }
      if (path.endsWith('/mobile-login/qr')) {
        return json({ status: 'ok', qrPngBase64: PNG_BASE64 });
      }
      if (path.endsWith('/mobile-login/status')) {
        const state = options.state ?? 'completed';
        return json({
          status: 'ok',
          loginStatus: state,
          failureReason: state === 'failed' ? 'exchange_failed' : null,
          riotIdName: state === 'completed' ? 'Player' : null,
          riotIdTag: state === 'completed' ? 'JP1' : null,
          expiresAt: '2027-01-01T00:05:00.000Z',
        });
      }
      if (path.endsWith('/mobile-login/cancel')) return json({ status: 'ok' });
      throw new Error(`unexpected url: ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  function commandInteraction(subcommand: string) {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'owner' },
      appPermissions: null,
      options: {
        getSubcommand: () => subcommand,
        getString: () => null,
        getBoolean: () => null,
        getUser: () => null,
        getMember: () => null,
      },
      deferred: false,
      replied: false,
      deferReply,
      reply,
      editReply,
      followUp: vi.fn().mockResolvedValue({}),
      client: undefined,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
    return { interaction, context, reply, deferReply, editReply };
  }

  async function executeCommand(subcommand: string) {
    const fixture = commandInteraction(subcommand);
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    return fixture;
  }

  async function dispatchMobileButton(customId: string, userId: string) {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const update = vi.fn().mockResolvedValue({});
    const interaction = {
      customId,
      guildId: 'guild',
      channelId: 'channel',
      user: { id: userId },
      isButton: () => true,
      isStringSelectMenu: () => false,
      isUserSelectMenu: () => false,
      isChannelSelectMenu: () => false,
      deferReply,
      reply,
      editReply,
      update,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn() },
    };
    const events = valorantPlugin.provideEvents?.(context as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
    return { reply, deferReply, editReply, update };
  }

  it('registers the login subcommand in the manifest', () => {
    const login = valorantManifest.commands[0]!.subcommands!.find(({ name }) => name === 'login');
    expect(login).toBeDefined();
    expect(login?.options ?? []).toHaveLength(0);
  });

  it('keeps the link message unchanged without an owner id', () => {
    const message = buildValorantStoreLinkMessage();
    const buttons = message.components[0]!.components;
    expect(buttons).toHaveLength(1);
    const fieldText = (message.embeds[0]!.data.fields ?? []).map((field) => field.name).join('\n');
    expect(fieldText).not.toContain('Riotモバイル');
  });

  it('adds the mobile login field and start button when an owner id is given', () => {
    const message = buildValorantStoreLinkMessage('owner');
    const fieldText = (message.embeds[0]!.data.fields ?? [])
      .map((field) => `${field.name}\n${field.value}`)
      .join('\n');
    expect(fieldText).toContain('Riotモバイルでログイン');
    expect(fieldText).toContain('Riot Mobile');
    const buttons = message.components[0]!.components.map(
      (button) =>
        (button.data as { custom_id?: string; url?: string }).custom_id ??
        (button.data as { url?: string }).url,
    );
    expect(buttons).toEqual([
      VALORANT_STORE_PORTAL_URL,
      'herta:valorant:mobile-login:v1:start:owner',
    ]);
  });

  it('builds the login method choice with both method buttons (#1227)', () => {
    const message = buildValorantLoginMethodChoiceMessage('owner');
    const embed = message.embeds[0]!;
    expect(embed.data.title).toBe('Riotアカウントにログイン');
    expect(embed.data.description).toContain('連携方法を選んでください');
    const fieldText = (embed.data.fields ?? [])
      .map((field) => `${field.name}\n${field.value}`)
      .join('\n');
    expect(fieldText).toContain('拡張機能でログイン');
    expect(fieldText).toContain('Riotモバイルでログイン');
    const buttons = message.components[0]!.components.map(
      (button) => (button.data as { custom_id?: string }).custom_id,
    );
    expect(buttons).toEqual([
      'herta:valorant:mobile-login:v1:extension:owner',
      'herta:valorant:mobile-login:v1:start:owner',
    ]);
  });

  it('shows the method choice on the login command without calling the API (#1227)', async () => {
    clearEnv();
    const fetchMock = stubMobileLoginFetch();
    const { reply, deferReply } = await executeCommand('login');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deferReply).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    const payload = reply.mock.calls[0]![0];
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    expect(payload.embeds[0].data.description).toContain('連携方法を選んでください');
    const buttons = payload.components[0].components.map(
      (button: { data: { custom_id?: string } }) => button.data.custom_id,
    );
    expect(buttons).toEqual([
      'herta:valorant:mobile-login:v1:extension:owner',
      'herta:valorant:mobile-login:v1:start:owner',
    ]);
  });

  it('fails soft from the start button without calling the API while the Bot API env is unset', async () => {
    clearEnv();
    const fetchMock = stubMobileLoginFetch();
    const { reply, deferReply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'owner',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deferReply).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    const payload = reply.mock.calls[0]![0];
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    expect(payload.content).toContain('利用できません');
  });

  it('switches to the extension guidance from the choice screen (#1227)', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { update, reply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:extension:owner',
      'owner',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
    const payload = update.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('Riotアカウントにログイン');
    const buttons = payload.components[0].components.map(
      (button: { data: { custom_id?: string; url?: string } }) =>
        button.data.custom_id ?? button.data.url,
    );
    expect(buttons).toEqual([
      VALORANT_STORE_PORTAL_URL,
      'herta:valorant:mobile-login:v1:start:owner',
    ]);
  });

  it('switches to the extension guidance even while the Bot API env is unset (#1227)', async () => {
    clearEnv();
    const { update } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:extension:owner',
      'owner',
    );
    expect(update).toHaveBeenCalledOnce();
    expect(update.mock.calls[0]![0].embeds[0].data.title).toBe('Riotアカウントにログイン');
  });

  it('refuses the extension button for other users (#1227)', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { reply, update } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:extension:owner',
      'someone-else',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    expect(reply.mock.calls[0]![0].content).toContain('本人だけが使えます');
  });

  it('runs the login flow to completion with the QR attached', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { deferReply, editReply, reply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'owner',
    );
    expect(reply).not.toHaveBeenCalled();
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(editReply).toHaveBeenCalledTimes(2);
    const pending = editReply.mock.calls[0]![0];
    expect(pending.embeds[0].data.title).toBe('Riotモバイルでログイン');
    expect(pending.embeds[0].data.description).toContain('Riot Client へのサインイン');
    expect(pending.files).toHaveLength(1);
    const pendingButtons = (pending.components ?? []).flatMap(
      (row: { components: Array<{ data: { custom_id?: string; url?: string } }> }) =>
        row.components.map((button) => button.data.custom_id ?? button.data.url),
    );
    expect(pendingButtons).toEqual([
      QR_URL,
      'herta:valorant:mobile-login:v1:cancel:owner:session-1',
    ]);
    const completed = editReply.mock.calls[1]![0];
    expect(completed.embeds[0].data.title).toBe('連携が完了しました');
    expect(completed.embeds[0].data.description).toContain('Player#JP1');
    expect(completed.attachments).toEqual([]);
    const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([url]) => url);
    expect(urls).toEqual([
      'https://api.example.test/valorant/bot/store/mobile-login/start',
      'https://api.example.test/valorant/bot/store/mobile-login/qr',
      'https://api.example.test/valorant/bot/store/mobile-login/status',
    ]);
  });

  it('guides to a fresh start when the session expires', async () => {
    enableMobileLoginApi();
    stubMobileLoginFetch({ state: 'expired' });
    const { editReply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'owner',
    );
    const last = editReply.mock.calls[editReply.mock.calls.length - 1]![0];
    expect(last.embeds[0].data.title).toBe('有効期限が切れました');
    expect(last.attachments).toEqual([]);
  });

  it('shows the member-facing failure reason without internal codes', async () => {
    enableMobileLoginApi();
    stubMobileLoginFetch({ state: 'failed' });
    const { editReply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'owner',
    );
    const last = editReply.mock.calls[editReply.mock.calls.length - 1]![0];
    expect(last.embeds[0].data.title).toBe('連携できませんでした');
    expect(last.embeds[0].data.description).toContain('承認は確認できましたが');
    expect(last.embeds[0].data.description).not.toContain('exchange_failed');
  });

  it('answers that mobile login is unavailable while the flag is off', async () => {
    enableMobileLoginApi();
    stubMobileLoginFetch({ startStatus: 404 });
    const { editReply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'owner',
    );
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    expect(payload.content).toContain('モバイルログインは現在利用できません');
  });

  it('refuses the start button for other users without calling the API', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { reply, deferReply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:start:owner',
      'someone-else',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deferReply).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    const payload = reply.mock.calls[0]![0];
    expect(payload.flags).toBe(MessageFlags.Ephemeral);
    expect(payload.content).toContain('本人だけが使えます');
  });

  it('cancels through the API and closes the message for the owner', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { update, reply } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:cancel:owner:session-1',
      'owner',
    );
    expect(reply).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledOnce();
    const payload = update.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('キャンセルしました');
    expect(payload.components).toEqual([]);
    expect(payload.attachments).toEqual([]);
    const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(([url]) => url);
    expect(urls).toEqual(['https://api.example.test/valorant/bot/store/mobile-login/cancel']);
  });

  it('refuses the cancel button for other users', async () => {
    enableMobileLoginApi();
    const fetchMock = stubMobileLoginFetch();
    const { reply, update } = await dispatchMobileButton(
      'herta:valorant:mobile-login:v1:cancel:owner:session-1',
      'someone-else',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    expect(reply.mock.calls[0]![0].content).toContain('本人だけが使えます');
  });
});

describe('VALORANT store notifications (#1202)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;

  const tiers = [
    { uuid: 'tier-select', name: 'セレクトエディション', rank: 0 },
    { uuid: 'tier-premium', name: 'プレミアムエディション', rank: 2 },
  ];

  function settingsResponse(settings: Record<string, unknown>) {
    return new Response(JSON.stringify({ status: 'ok', settings, tiers }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  function enableNotifyApi(): void {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) delete process.env[key];
  });

  it('registers the notify subcommand in the manifest', () => {
    const names = (valorantManifest.commands[0]!.subcommands ?? []).map(({ name }) => name);
    expect(names).toContain('notify');
  });

  it('normalizes the notification thread id config', () => {
    expect(normalizeValorantConfig({}).storeNotificationThreadId).toBe('');
    expect(
      normalizeValorantConfig({ storeNotificationThreadId: ' 1113037039030517770 ' })
        .storeNotificationThreadId,
    ).toBe('1113037039030517770');
    expect(
      normalizeValorantConfig({ storeNotificationThreadId: 42 }).storeNotificationThreadId,
    ).toBe('');
  });

  function notifyInteraction() {
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'owner' },
      appPermissions: null,
      options: {
        getSubcommand: () => 'notify',
        getString: () => null,
        getBoolean: () => null,
        getUser: () => null,
        getMember: () => null,
      },
      deferred: false,
      replied: false,
      deferReply,
      reply,
      editReply,
      followUp: vi.fn().mockResolvedValue({}),
      client: undefined,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    } as unknown as Parameters<NonNullable<typeof valorantPlugin.provideCommands>>[0];
    return { interaction, context, reply, deferReply, editReply };
  }

  it('shows the current settings with the settings UI', async () => {
    enableNotifyApi();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        settingsResponse({
          mode: 'b',
          mention: true,
          tierThresholdUuid: null,
          excludeNoEffects: false,
        }),
      ),
    );
    const fixture = notifyInteraction();
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    expect(fixture.deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(fixture.editReply).toHaveBeenCalledOnce();
    const payload = fixture.editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('ストア通知の設定');
    expect(payload.embeds[0].data.description).toContain('B（ほしいものリスト）');
    expect(payload.components).toHaveLength(3);
  });

  it('guides a caller with no portal member to the portal', async () => {
    enableNotifyApi();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ status: 'error', code: 'member_not_found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    );
    const fixture = notifyInteraction();
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    expect(fixture.editReply).toHaveBeenCalledOnce();
    expect(fixture.editReply.mock.calls[0]![0]).toContain('メンバー登録が見つかりませんでした');
  });

  it('fails soft without calling the API while the Bot API env is unset', async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    const fixture = notifyInteraction();
    const commands = await valorantPlugin.provideCommands!(fixture.context);
    await commands[0]!.execute(fixture.interaction as unknown as ChatInputCommandInteraction);
    expect(fixture.deferReply).not.toHaveBeenCalled();
    expect(fixture.reply).toHaveBeenCalledOnce();
    expect(fixture.reply.mock.calls[0]![0].content).toContain('利用できません');
  });

  async function dispatchNotifyComponent(
    customId: string,
    userId: string,
    extra: Record<string, unknown>,
  ) {
    const reply = vi.fn().mockResolvedValue({});
    const update = vi.fn().mockResolvedValue({});
    const interaction = {
      customId,
      guildId: 'guild',
      channelId: 'channel',
      user: { id: userId },
      reply,
      update,
      ...extra,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    };
    const events = valorantPlugin.provideEvents?.(context as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
    return { reply, update };
  }

  function routingFetch(initial: Record<string, unknown>) {
    let current = { ...initial };
    const bodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (url: unknown, init?: { body?: string }) => {
      const path = String(url).replace('https://api.example.test', '');
      const body = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      bodies.push(body);
      if (path === '/valorant/bot/store/notification-settings/get')
        return settingsResponse(current);
      if (path === '/valorant/bot/store/notification-settings/update') {
        const { discordUserId: _d, guildId: _g, ...patch } = body;
        current = { ...current, ...patch };
        return new Response(JSON.stringify({ status: 'ok', settings: current }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`unexpected path ${path}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, bodies, current: () => current };
  }

  it('updates the mode through the select menu and rebuilds the message', async () => {
    enableNotifyApi();
    const api = routingFetch({
      mode: 'off',
      mention: true,
      tierThresholdUuid: null,
      excludeNoEffects: false,
    });
    const { update } = await dispatchNotifyComponent(
      'herta:valorant:notify:v1:mode:owner',
      'owner',
      {
        isButton: () => false,
        isStringSelectMenu: () => true,
        values: ['a'],
      },
    );
    const updateBody = api.bodies.find((body) => body['mode'] === 'a');
    expect(updateBody).toBeDefined();
    expect(api.current().mode).toBe('a');
    expect(update).toHaveBeenCalledOnce();
    const payload = update.mock.calls[0]![0];
    expect(payload.embeds[0].data.description).toContain('A（ストア全体）');
  });

  it('toggles the mention setting through the button', async () => {
    enableNotifyApi();
    const api = routingFetch({
      mode: 'b',
      mention: true,
      tierThresholdUuid: null,
      excludeNoEffects: false,
    });
    const { update } = await dispatchNotifyComponent(
      'herta:valorant:notify:v1:mention:owner',
      'owner',
      {
        isButton: () => true,
        isStringSelectMenu: () => false,
      },
    );
    expect(api.current().mention).toBe(false);
    expect(update).toHaveBeenCalledOnce();
    const payload = update.mock.calls[0]![0];
    expect(payload.embeds[0].data.description).toContain('メンション: **OFF**');
  });

  it('refuses other users without calling the API', async () => {
    enableNotifyApi();
    const api = routingFetch({
      mode: 'off',
      mention: true,
      tierThresholdUuid: null,
      excludeNoEffects: false,
    });
    const { reply, update } = await dispatchNotifyComponent(
      'herta:valorant:notify:v1:mode:owner',
      'someone-else',
      {
        isButton: () => false,
        isStringSelectMenu: () => true,
        values: ['a'],
      },
    );
    expect(api.fetchMock).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(reply).toHaveBeenCalledOnce();
    expect(reply.mock.calls[0]![0].content).toContain('本人だけが変更できます');
    expect(api.current().mode).toBe('off');
  });
});

describe('VALORANT night market announcement button (#1315)', () => {
  const ENV_KEYS = ['IVRM_WEB_API_BASE_URL', 'HERTA_TROLL_BOT_SECRET'] as const;

  function storeTodayBody(overrides: Record<string, unknown> = {}) {
    return {
      status: 'ok',
      linked: true,
      state: 'active',
      riotIdName: 'Player',
      riotIdTag: 'JP1',
      fetchedAt: '2026-12-29T00:00:00.000Z',
      source: 'live',
      daily: { remainingSeconds: 3600, offers: [] },
      featuredBundle: null,
      nightMarket: {
        remainingSeconds: 86400,
        offers: [
          {
            itemLevelUuid: 'level-nm-1',
            discountPercent: 40,
            baseCostVp: 1750,
            discountedCostVp: 1050,
            name: 'グリッチポップ オペレーター',
            nameEn: 'Glitchpop Operator',
            iconUrl: null,
            tier: null,
            videos: null,
          },
        ],
      },
      accessory: null,
      wallet: null,
      ...overrides,
    };
  }

  async function dispatchAnnounceButton(
    userId: string,
    fetchBody: Record<string, unknown>,
    fetchStatus = 200,
  ) {
    process.env['IVRM_WEB_API_BASE_URL'] = 'https://api.example.test';
    process.env['HERTA_TROLL_BOT_SECRET'] = 'test-secret';
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(fetchBody), {
          status: fetchStatus,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const reply = vi.fn().mockResolvedValue({});
    const deferReply = vi.fn().mockResolvedValue({});
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      customId: `${VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX}show`,
      guildId: 'guild',
      channelId: 'channel',
      user: { id: userId },
      reply,
      deferReply,
      editReply,
      isButton: () => true,
      isStringSelectMenu: () => false,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    };
    const events = valorantPlugin.provideEvents?.(context as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
    return { reply, deferReply, editReply, fetchMock };
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) delete process.env[key];
  });

  it('shows the presser’s own night market ephemerally', async () => {
    const { deferReply, editReply, fetchMock } = await dispatchAnnounceButton(
      'presser',
      storeTodayBody(),
    );
    expect(deferReply).toHaveBeenCalledWith({ flags: MessageFlags.Ephemeral });
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('ナイトマーケット');
    expect(payload.embeds[1].data.title).toBe('グリッチポップ オペレーター');
    const [url, init] = fetchMock.mock.calls[0]! as unknown as [
      string,
      { body: string; headers: Record<string, string> },
    ];
    expect(url).toBe('https://api.example.test/valorant/bot/store/today');
    expect(JSON.parse(init.body).discordUserId).toBe('presser');
    expect(init.headers['X-IVRM-Signature']).toBeTypeOf('string');
  });

  it('shows the not-running notice when no night market is active', async () => {
    const { editReply } = await dispatchAnnounceButton(
      'presser',
      storeTodayBody({ nightMarket: null }),
    );
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('ナイトマーケット');
    expect(payload.embeds[0].data.description).toContain('開催されていません');
  });

  it('guides an unlinked presser to the link guidance', async () => {
    const { editReply } = await dispatchAnnounceButton('presser', {
      status: 'ok',
      linked: false,
    });
    expect(editReply).toHaveBeenCalledOnce();
    const payload = editReply.mock.calls[0]![0];
    expect(payload.embeds[0].data.title).toBe('Riotアカウントにログイン');
  });

  it('has no owner restriction: anyone can press and see their own night market', async () => {
    const first = await dispatchAnnounceButton('alice', storeTodayBody());
    expect(first.fetchMock).toHaveBeenCalledOnce();
    const [, firstInit] = first.fetchMock.mock.calls[0]! as unknown as [string, { body: string }];
    expect(JSON.parse(firstInit.body).discordUserId).toBe('alice');
    vi.unstubAllGlobals();
    const second = await dispatchAnnounceButton('bob', storeTodayBody());
    expect(second.fetchMock).toHaveBeenCalledOnce();
    const [, secondInit] = second.fetchMock.mock.calls[0]! as unknown as [string, { body: string }];
    expect(JSON.parse(secondInit.body).discordUserId).toBe('bob');
    expect(second.editReply).toHaveBeenCalledOnce();
  });

  it('fails soft without calling the API while the Bot API env is unset', async () => {
    for (const key of ENV_KEYS) delete process.env[key];
    const reply = vi.fn().mockResolvedValue({});
    const interaction = {
      customId: `${VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX}show`,
      guildId: 'guild',
      channelId: 'channel',
      user: { id: 'presser' },
      reply,
      deferReply: vi.fn().mockResolvedValue({}),
      editReply: vi.fn().mockResolvedValue({}),
      isButton: () => true,
      isStringSelectMenu: () => false,
    };
    const context = {
      config: { enabled: true },
      prisma: {},
      logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
    };
    const events = valorantPlugin.provideEvents?.(context as never) ?? [];
    const entry = events.find((event) => event.event === 'interactionCreate')!;
    await entry.handler(context as never, interaction as never);
    expect(reply).toHaveBeenCalledOnce();
    expect(reply.mock.calls[0]![0].content).toContain('利用できません');
  });
});
