import type { PluginRuntimeContext } from '@herta/plugin-sdk';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeOnboardingConfig,
  onboardingPlugin,
  renderOnboardingMessage,
  type OnboardingConfig,
} from './onboarding.js';

const AVATAR_URL = 'https://cdn.discordapp.com/avatars/223456789012345678/abcdef.png?size=256';

describe('Onboarding v1', () => {
  it('Welcome commandと参加・退出eventを定義する', () => {
    expect(onboardingPlugin.manifest.id).toBe('onboarding');
    expect(onboardingPlugin.manifest.commands[0]?.name).toBe('welcome');
    expect(onboardingPlugin.manifest.commands[0]?.subcommands?.map((item) => item.name)).toEqual([
      'preview',
      'test',
    ]);
    expect(onboardingPlugin.manifest.events).toEqual(['guildMemberAdd', 'guildMemberRemove']);
  });

  it('不足設定を安全な既定値で補完する', () => {
    expect(normalizeOnboardingConfig({})).toMatchObject({
      enabled: true,
      welcomeEnabled: true,
      welcomeChannelId: null,
      goodbyeEnabled: true,
      goodbyeChannelId: null,
      autoRoleEnabled: false,
      autoRoleIds: [],
      mentionNewMember: true,
      welcomeCardEnabled: false,
      welcomeCardBackgroundPreset: 'sky',
      welcomeCardBackgroundUrl: null,
    });
  });

  it('ウェルカムカード設定を正規化する', () => {
    const config = normalizeOnboardingConfig({
      welcomeCardEnabled: true,
      welcomeCardBackgroundPreset: 'night',
      welcomeCardBackgroundUrl: ' https://example.com/bg.png ',
    });
    expect(config.welcomeCardEnabled).toBe(true);
    expect(config.welcomeCardBackgroundPreset).toBe('night');
    expect(config.welcomeCardBackgroundUrl).toBe('https://example.com/bg.png');
  });

  it('タグラインを正規化する (#1277)', () => {
    // 未設定・非文字列は既定文案
    expect(normalizeOnboardingConfig({}).welcomeCardTagline).toBe(
      'ゲーム好きがゆるく集まるコミュニティへようこそ！',
    );
    expect(normalizeOnboardingConfig({ welcomeCardTagline: 42 }).welcomeCardTagline).toBe(
      'ゲーム好きがゆるく集まるコミュニティへようこそ！',
    );
    // 文字列は trim する。空文字は「行を出さない」指定として保持する
    expect(
      normalizeOnboardingConfig({ welcomeCardTagline: '  ようこそ！  ' }).welcomeCardTagline,
    ).toBe('ようこそ！');
    expect(normalizeOnboardingConfig({ welcomeCardTagline: '' }).welcomeCardTagline).toBe('');
    expect(normalizeOnboardingConfig({ welcomeCardTagline: '   ' }).welcomeCardTagline).toBe('');
    // 上限60文字で切り詰める
    expect(
      normalizeOnboardingConfig({ welcomeCardTagline: 'あ'.repeat(80) }).welcomeCardTagline,
    ).toBe('あ'.repeat(60));
    // 上限は Unicode code points で数える: 絵文字 (サロゲートペア) を
    // 途中で切断せず、60 code points ちょうどに切り詰める
    expect(
      normalizeOnboardingConfig({ welcomeCardTagline: '🎮'.repeat(80) }).welcomeCardTagline,
    ).toBe('🎮'.repeat(60));
    expect(
      normalizeOnboardingConfig({ welcomeCardTagline: '🎮'.repeat(60) }).welcomeCardTagline,
    ).toBe('🎮'.repeat(60));
  });

  it('不正な背景プリセットとURLを安全な値へ戻す', () => {
    const config = normalizeOnboardingConfig({
      welcomeCardBackgroundPreset: 'rainbow',
      welcomeCardBackgroundUrl: 'http://example.com/bg.png',
    });
    expect(config.welcomeCardBackgroundPreset).toBe('sky');
    expect(config.welcomeCardBackgroundUrl).toBeNull();
    expect(
      normalizeOnboardingConfig({ welcomeCardBackgroundUrl: 'not a url' }).welcomeCardBackgroundUrl,
    ).toBeNull();
    expect(
      normalizeOnboardingConfig({ welcomeCardBackgroundUrl: 42 }).welcomeCardBackgroundUrl,
    ).toBeNull();
  });

  it('Studio向けmanifestにカード設定と本文の説明がある', () => {
    const properties = onboardingPlugin.manifest.configSchema.properties as Record<
      string,
      { description?: string }
    >;
    expect(properties.welcomeCardEnabled).toBeDefined();
    expect(properties.welcomeCardTagline).toBeDefined();
    expect(properties.welcomeCardBackgroundPreset).toBeDefined();
    expect(properties.welcomeCardBackgroundUrl).toBeDefined();
    expect(properties.welcomeMessage?.description).toContain('{username}');
    expect(properties.welcomeMessage?.description).toContain('<#チャンネルID>');
  });

  it('不正IDと重複Roleを除去し最大10件へ制限する', () => {
    const config = normalizeOnboardingConfig({
      welcomeChannelId: 'abc',
      goodbyeChannelId: '123',
      autoRoleIds: [
        '100',
        '100',
        'bad',
        ...Array.from({ length: 20 }, (_, index) => String(200 + index)),
      ],
    });
    expect(config.welcomeChannelId).toBeNull();
    expect(config.goodbyeChannelId).toBe('123');
    expect(config.autoRoleIds).toHaveLength(10);
    expect(new Set(config.autoRoleIds).size).toBe(config.autoRoleIds.length);
    expect(config.autoRoleIds).not.toContain('bad');
  });

  it('Welcomeテンプレートの予約tokenを展開する', () => {
    expect(
      renderOnboardingMessage('{user} / {username} / {server} / {memberCount}', {
        userId: '123456789',
        username: 'herta-user',
        serverName: 'Herta Guild',
        memberCount: 42,
      }),
    ).toBe('<@123456789> / herta-user / Herta Guild / 42');
  });

  it('未知tokenは保持しメンバー数を0未満にしない', () => {
    expect(
      renderOnboardingMessage('{unknown}:{memberCount}', {
        userId: '1',
        username: 'user',
        serverName: 'Guild',
        memberCount: -5,
      }),
    ).toBe('{unknown}:0');
  });

  it('長すぎるメッセージをDiscord送信用上限へ切り詰める', () => {
    const rendered = renderOnboardingMessage('a'.repeat(2_000), {
      userId: '1',
      username: 'user',
      serverName: 'Guild',
      memberCount: 1,
    });
    expect(rendered).toHaveLength(1_500);
  });
});

describe('ウェルカムカード添付 (#511 S2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function fakeContext(config: Record<string, unknown>): PluginRuntimeContext<OnboardingConfig> {
    return {
      config,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as PluginRuntimeContext<OnboardingConfig>;
  }

  type SendCallOptions = {
    content: string;
    files?: Array<{ attachment: Buffer; name: string }>;
  };

  function createSend() {
    return vi.fn<(options: SendCallOptions) => Promise<void>>(async () => undefined);
  }

  function fakeGuild(send: ReturnType<typeof createSend>) {
    const channel = { isTextBased: () => true, send };
    return {
      id: '123456789012345678',
      name: 'ivRooom',
      memberCount: 65,
      members: { me: null },
      roles: { fetch: async () => null },
      channels: { fetch: async () => channel },
    };
  }

  function fakeMember(send: ReturnType<typeof createSend>) {
    return {
      id: '223456789012345678',
      user: { id: '223456789012345678', username: 'kouki0394', bot: false },
      displayAvatarURL: () => AVATAR_URL,
      guild: fakeGuild(send),
      roles: { add: async () => undefined },
    };
  }

  async function runMemberAdd(
    config: Record<string, unknown>,
    send: ReturnType<typeof createSend>,
  ): Promise<void> {
    const events = onboardingPlugin.provideEvents?.(fakeContext(config)) ?? [];
    const addHandler = events.find((item) => item.event === 'guildMemberAdd');
    await addHandler?.handler(fakeContext(config), fakeMember(send));
  }

  async function stubAvatarFetch(): Promise<void> {
    const png = await sharp({
      create: {
        width: 96,
        height: 96,
        channels: 4,
        background: { r: 214, g: 48, b: 84, alpha: 1 },
      },
    })
      .png()
      .toBuffer();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new Uint8Array(png).buffer as ArrayBuffer,
      })),
    );
  }

  it('カード有効時は参加メッセージへPNGを添付する', async () => {
    await stubAvatarFetch();
    const send = createSend();
    await runMemberAdd(
      { welcomeEnabled: true, welcomeChannelId: '111222333', welcomeCardEnabled: true },
      send,
    );
    expect(send).toHaveBeenCalledTimes(1);
    const options = send.mock.calls[0]![0];
    expect(options.content).toContain('<@223456789012345678>');
    expect(options.files).toHaveLength(1);
    expect(options.files?.[0]?.name).toBe('welcome-card.png');
    expect(Buffer.isBuffer(options.files?.[0]?.attachment)).toBe(true);
    // PNG signature
    expect(options.files?.[0]?.attachment.subarray(0, 2).toString('hex')).toBe('8950');
  });

  it('カード無効時は従来どおりテキストのみ投稿する', async () => {
    const send = createSend();
    await runMemberAdd({ welcomeEnabled: true, welcomeChannelId: '111222333' }, send);
    expect(send).toHaveBeenCalledTimes(1);
    const options = send.mock.calls[0]![0];
    expect(options.files).toBeUndefined();
  });

  it('アバター取得に失敗してもカード添付を継続する', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down');
      }),
    );
    const send = createSend();
    await runMemberAdd(
      { welcomeEnabled: true, welcomeChannelId: '111222333', welcomeCardEnabled: true },
      send,
    );
    const options = send.mock.calls[0]![0];
    expect(options.files).toHaveLength(1);
  });

  it('/welcome test でもカード付きでテスト投稿する', async () => {
    await stubAvatarFetch();
    const send = createSend();
    const config = { welcomeCardEnabled: true };
    const [command] = onboardingPlugin.provideCommands?.(fakeContext(config)) ?? [];
    const interaction = {
      guildId: '123456789012345678',
      guild: fakeGuild(send),
      channel: { isTextBased: () => true, send },
      memberPermissions: { has: () => true },
      user: {
        id: '999999999999999999',
        username: 'admin-user',
        displayAvatarURL: () => AVATAR_URL,
      },
      options: { getSubcommand: () => 'test' },
      reply: vi.fn(async () => undefined),
    };
    await command?.execute(interaction as never);
    expect(send).toHaveBeenCalledTimes(1);
    const options = send.mock.calls[0]![0];
    expect(options.content).toContain('現在のメンバー数は65人です');
    expect(options.files).toHaveLength(1);
  });
});
