import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildWelcomeAdminSignature, verifyWelcomeAdminRequest } from './onboarding-admin-auth';
import {
  FetchOnboardingBotGateway,
  type OnboardingBotGateway,
  type OnboardingChannelItem,
  type OnboardingTestSendResult,
} from './onboarding-bot-gateway';
import { OnboardingAdminController } from './onboarding-admin.controller';
import { OnboardingAdminGuard } from './onboarding-admin.guard';
import {
  OnboardingAdminService,
  type OnboardingAdminPrismaClient,
} from './onboarding-admin.service';

const GUILD_ID = '111111111111111111';
const OTHER_GUILD_ID = '222222222222222222';
const CHANNEL_ID = '333333333333333333';
const SECRET = 'test-secret-value-with-32-plus-chars!!';
const NOW = new Date('2026-12-24T12:00:00.000Z');

interface AuditEntry {
  data: Record<string, unknown>;
}

class FakePrisma implements OnboardingAdminPrismaClient {
  pluginConfig: Record<string, unknown> = {
    welcomeEnabled: true,
    welcomeChannelId: CHANNEL_ID,
    welcomeMessage: 'ようこそ {username} さん',
    welcomeCardEnabled: true,
    welcomeCardBackgroundPreset: 'sunset',
    welcomeCardBackgroundUrl: null,
    // 対象外キー (更新で保持されること)
    autoRoleEnabled: true,
    autoRoleIds: ['444444444444444444'],
    goodbyeMessage: 'さようなら',
    mentionNewMember: false,
    customFutureKey: 'keep-me',
  };
  pluginEnabled = true;
  pluginRowExists = true;
  auditEntries: AuditEntry[] = [];
  auditCreateError: Error | null = null;
  auditCreateCalls = 0;
  /** 指定した呼び出し回数 (1始まり) の create だけを失敗させる */
  auditCreateErrorOnCall: number | null = null;

  auditLog = {
    create: async (args: Record<string, unknown>): Promise<unknown> => {
      this.auditCreateCalls += 1;
      if (this.auditCreateError) throw this.auditCreateError;
      if (this.auditCreateErrorOnCall === this.auditCreateCalls) {
        throw new Error('audit write failed');
      }
      this.auditEntries.push(args as unknown as AuditEntry);
      return {};
    },
  };

  async $transaction<T>(callback: (tx: OnboardingAdminPrismaClient) => Promise<T>): Promise<T> {
    return callback(this);
  }

  async $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
    if (query.includes('INSERT INTO guild_plugins')) {
      // 行保証 (ON CONFLICT DO NOTHING): 行が無い場合だけ
      // 無効・空 config の行を作る
      if (!this.pluginRowExists) {
        this.pluginRowExists = true;
        this.pluginEnabled = false;
        this.pluginConfig = {};
      }
      return 1;
    }
    if (query.includes('UPDATE guild_plugins')) {
      this.pluginConfig = JSON.parse(String(values[2])) as Record<string, unknown>;
      return 1;
    }
    // plugins カタログ行の保証 (INSERT INTO plugins) は fake では no-op
    return 0;
  }

  async $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T> {
    if (query.includes('SELECT id FROM guilds')) {
      return (values[0] === GUILD_ID ? [{ id: GUILD_ID }] : []) as T;
    }
    if (query.includes('FROM guild_plugins')) {
      if (!this.pluginRowExists) return [] as T;
      return [{ enabled: this.pluginEnabled, config: this.pluginConfig }] as T;
    }
    throw new Error(`unexpected query: ${query}`);
  }
}

class FakeGateway implements OnboardingBotGateway {
  channels: OnboardingChannelItem[] = [{ id: CHANNEL_ID, name: 'welcome' }];
  testSendResult: OnboardingTestSendResult = {
    messageId: '999999999999999999',
    channelId: CHANNEL_ID,
    cardAttached: true,
  };
  testSendError: Error | null = null;
  lastTestSendChannelId: string | null = null;
  lastTestSendRequestId: string | null = null;

  async listChannels(): Promise<OnboardingChannelItem[]> {
    return this.channels;
  }

  async testSend(
    _guildId: string,
    channelId: string,
    requestId: string,
  ): Promise<OnboardingTestSendResult> {
    this.lastTestSendChannelId = channelId;
    this.lastTestSendRequestId = requestId;
    if (this.testSendError) throw this.testSendError;
    return { ...this.testSendResult, channelId };
  }
}

function makeService(prisma = new FakePrisma(), gateway = new FakeGateway()) {
  return { service: new OnboardingAdminService(prisma, gateway), prisma, gateway };
}

async function expectErrorCode(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const httpError = error as HttpException;
    expect(httpError.getStatus()).toBe(status);
    expect(httpError.getResponse()).toMatchObject({ status: 'error', code });
    return;
  }
  throw new Error('expected the promise to reject');
}

describe('verifyWelcomeAdminRequest', () => {
  const path = `/api/v1/admin/onboarding/guilds/${GUILD_ID}/config`;

  it('正しい署名を受け付ける', () => {
    const timestamp = NOW.toISOString();
    const signature = buildWelcomeAdminSignature(SECRET, {
      method: 'GET',
      path,
      timestamp,
      body: '',
    });
    expect(
      verifyWelcomeAdminRequest({
        secret: SECRET,
        method: 'GET',
        path,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('ok');
  });

  it('シークレット未設定・短すぎる場合は unavailable (fail-closed)', () => {
    for (const secret of [undefined, '', 'short']) {
      expect(
        verifyWelcomeAdminRequest({
          secret,
          method: 'GET',
          path,
          timestamp: NOW.toISOString(),
          signature: 'x'.repeat(64),
          body: '',
          now: NOW,
        }),
      ).toBe('unavailable');
    }
  });

  it('署名不一致・期限切れ・ヘッダ欠落は unauthorized', () => {
    const timestamp = NOW.toISOString();
    const base = { secret: SECRET, method: 'GET', path, body: '', now: NOW };
    expect(verifyWelcomeAdminRequest({ ...base, timestamp, signature: '0'.repeat(64) })).toBe(
      'unauthorized',
    );
    expect(verifyWelcomeAdminRequest({ ...base, timestamp, signature: undefined })).toBe(
      'unauthorized',
    );
    const stale = new Date(NOW.getTime() - 10 * 60 * 1000).toISOString();
    const staleSignature = buildWelcomeAdminSignature(SECRET, {
      method: 'GET',
      path,
      timestamp: stale,
      body: '',
    });
    expect(
      verifyWelcomeAdminRequest({ ...base, timestamp: stale, signature: staleSignature }),
    ).toBe('unauthorized');
  });
});

describe('OnboardingAdminGuard', () => {
  function makeGuard(secret: string | undefined): OnboardingAdminGuard {
    const configService = { get: (_key: string) => secret } as never;
    return new OnboardingAdminGuard(configService);
  }

  function makeContext(request: Record<string, unknown>) {
    return { switchToHttp: () => ({ getRequest: () => request }) } as never;
  }

  it('シークレット未設定なら 503 welcome_admin_unavailable', () => {
    const guard = makeGuard(undefined);
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'GET',
          url: '/api/v1/admin/onboarding/guilds/1/config',
          headers: {},
        }),
      ),
    ).toThrowError(
      expect.objectContaining({
        response: expect.objectContaining({ code: 'welcome_admin_unavailable' }),
      }),
    );
  });

  it('署名が正しければ通す', () => {
    const guard = makeGuard(SECRET);
    const path = `/api/v1/admin/onboarding/guilds/${GUILD_ID}/config`;
    const timestamp = new Date().toISOString();
    const signature = buildWelcomeAdminSignature(SECRET, {
      method: 'GET',
      path,
      timestamp,
      body: '',
    });
    expect(
      guard.canActivate(
        makeContext({
          method: 'GET',
          url: path,
          headers: { 'x-ivrm-timestamp': timestamp, 'x-ivrm-signature': signature },
        }),
      ),
    ).toBe(true);
  });
});

describe('OnboardingAdminService.getConfig', () => {
  it('対象キーだけを正規化して返し、プラグイン有効状態も含める', async () => {
    const { service } = makeService();
    const result = await service.getConfig(GUILD_ID);
    expect(result).toEqual({
      guildId: GUILD_ID,
      enabled: true,
      config: {
        welcomeEnabled: true,
        welcomeChannelId: CHANNEL_ID,
        welcomeMessage: 'ようこそ {username} さん',
        welcomeCardEnabled: true,
        welcomeCardTagline: 'ゲーム好きがゆるく集まるコミュニティへようこそ！',
        welcomeCardBackgroundPreset: 'sunset',
        welcomeCardBackgroundUrl: null,
      },
    });
  });

  it('保存済みタグラインを正規化して返す (#1277)', async () => {
    const prisma = new FakePrisma();
    prisma.pluginConfig.welcomeCardTagline = '  ゆるく集まろう  ';
    const { service } = makeService(prisma);
    const result = await service.getConfig(GUILD_ID);
    expect(result.config.welcomeCardTagline).toBe('ゆるく集まろう');
    prisma.pluginConfig.welcomeCardTagline = '';
    const cleared = await service.getConfig(GUILD_ID);
    expect(cleared.config.welcomeCardTagline).toBe('');
  });

  it('プラグイン行が無ければ enabled=false と既定値を返す', async () => {
    const prisma = new FakePrisma();
    prisma.pluginRowExists = false;
    const { service } = makeService(prisma);
    const result = await service.getConfig(GUILD_ID);
    expect(result.enabled).toBe(false);
    expect(result.config.welcomeEnabled).toBe(true);
    expect(result.config.welcomeChannelId).toBeNull();
    expect(result.config.welcomeCardBackgroundPreset).toBe('sky');
  });

  it('存在しない Guild は 404、形式不正は 400', async () => {
    const { service } = makeService();
    await expectErrorCode(service.getConfig(OTHER_GUILD_ID), 404, 'guild_not_found');
    await expectErrorCode(service.getConfig('abc'), 400, 'validation_failed');
  });
});

describe('OnboardingAdminService.updateConfig', () => {
  it('対象キーだけ更新し、対象外キーと未知キーを保持して監査を残す', async () => {
    const { service, prisma } = makeService();
    const result = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeMessage: '  新しい文面 {user}  ',
      welcomeCardBackgroundPreset: 'night',
    });
    expect(result.config.welcomeMessage).toBe('新しい文面 {user}');
    expect(result.config.welcomeCardBackgroundPreset).toBe('night');
    expect(prisma.pluginConfig.autoRoleEnabled).toBe(true);
    expect(prisma.pluginConfig.autoRoleIds).toEqual(['444444444444444444']);
    expect(prisma.pluginConfig.goodbyeMessage).toBe('さようなら');
    expect(prisma.pluginConfig.mentionNewMember).toBe(false);
    expect(prisma.pluginConfig.customFutureKey).toBe('keep-me');
    expect(prisma.auditEntries).toHaveLength(1);
    expect(prisma.auditEntries[0]?.data).toMatchObject({
      guildId: GUILD_ID,
      actorId: 'admin-1',
      event: 'onboarding.config.update',
      targetType: 'guild_plugin_config',
    });
  });

  it('プラグイン行が無い Guild でも行を作成して更新できる', async () => {
    const prisma = new FakePrisma();
    prisma.pluginRowExists = false;
    prisma.pluginConfig = {};
    const { service } = makeService(prisma);
    const result = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeMessage: 'はじめまして {username} さん',
    });
    expect(result.enabled).toBe(false);
    expect(result.config.welcomeMessage).toBe('はじめまして {username} さん');
    expect(prisma.pluginRowExists).toBe(true);
    expect(prisma.pluginConfig.welcomeMessage).toBe('はじめまして {username} さん');
    expect(prisma.auditEntries).toHaveLength(1);
  });

  it('タグラインを更新でき、空文字で「行を出さない」指定にできる (#1277)', async () => {
    const { service, prisma } = makeService();
    const result = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeCardTagline: '  ゲーム好き集まれ！  ',
    });
    expect(result.config.welcomeCardTagline).toBe('ゲーム好き集まれ！');
    expect(prisma.pluginConfig.welcomeCardTagline).toBe('ゲーム好き集まれ！');

    const cleared = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeCardTagline: '',
    });
    expect(cleared.config.welcomeCardTagline).toBe('');
    expect(prisma.pluginConfig.welcomeCardTagline).toBe('');
  });

  it('タグラインの検証エラー: 61文字超と非文字列', async () => {
    const { service } = makeService();
    await expectErrorCode(
      service.updateConfig(GUILD_ID, {
        actorId: 'admin-1',
        welcomeCardTagline: 'あ'.repeat(61),
      }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, { actorId: 'admin-1', welcomeCardTagline: 42 }),
      400,
      'validation_failed',
    );
  });

  it('タグラインの上限は Unicode code points で数える (#1277)', async () => {
    const { service, prisma } = makeService();
    // 絵文字60個 (UTF-16 では120単位) は上限以内として保存できる
    const result = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeCardTagline: '🎮'.repeat(60),
    });
    expect(result.config.welcomeCardTagline).toBe('🎮'.repeat(60));
    expect(prisma.pluginConfig.welcomeCardTagline).toBe('🎮'.repeat(60));
    // 絵文字61個は上限超で検証エラー
    await expectErrorCode(
      service.updateConfig(GUILD_ID, {
        actorId: 'admin-1',
        welcomeCardTagline: '🎮'.repeat(61),
      }),
      400,
      'validation_failed',
    );
  });

  it('保存済みタグラインの切り詰めも code points で行う (#1277)', async () => {
    const prisma = new FakePrisma();
    prisma.pluginConfig.welcomeCardTagline = '🎮'.repeat(80);
    const { service } = makeService(prisma);
    const result = await service.getConfig(GUILD_ID);
    expect(result.config.welcomeCardTagline).toBe('🎮'.repeat(60));
  });

  it('welcomeChannelId と背景 URL は null で解除できる', async () => {
    const { service, prisma } = makeService();
    const result = await service.updateConfig(GUILD_ID, {
      actorId: 'admin-1',
      welcomeChannelId: null,
      welcomeCardBackgroundUrl: null,
    });
    expect(result.config.welcomeChannelId).toBeNull();
    expect(prisma.pluginConfig.welcomeChannelId).toBeNull();
  });

  it('検証エラー: actorId 欠落、空更新、不正な値', async () => {
    const { service } = makeService();
    await expectErrorCode(
      service.updateConfig(GUILD_ID, { welcomeEnabled: false }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, { actorId: 'admin-1' }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, { actorId: 'admin-1', welcomeMessage: '   ' }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, {
        actorId: 'admin-1',
        welcomeMessage: 'x'.repeat(1501),
      }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, { actorId: 'admin-1', welcomeChannelId: 'abc' }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, {
        actorId: 'admin-1',
        welcomeCardBackgroundPreset: 'rainbow',
      }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.updateConfig(GUILD_ID, {
        actorId: 'admin-1',
        welcomeCardBackgroundUrl: 'http://example.com/bg.png',
      }),
      400,
      'validation_failed',
    );
  });
});

describe('OnboardingAdminService.listChannels / testSend', () => {
  it('channels は Bot 内部 API の一覧をそのまま返す', async () => {
    const { service } = makeService();
    await expect(service.listChannels(GUILD_ID)).resolves.toEqual({
      items: [{ id: CHANNEL_ID, name: 'welcome' }],
    });
  });

  it('testSend は config の welcomeChannelId を既定の投稿先にし、監査を残す', async () => {
    const { service, prisma, gateway } = makeService();
    let auditCountAtSend = -1;
    const originalTestSend = gateway.testSend.bind(gateway);
    gateway.testSend = async (guildId: string, channelId: string, requestId: string) => {
      auditCountAtSend = prisma.auditEntries.length;
      return originalTestSend(guildId, channelId, requestId);
    };
    const result = await service.testSend(GUILD_ID, { actorId: 'admin-1' });
    expect(result).toEqual({
      status: 'sent',
      channelId: CHANNEL_ID,
      messageId: '999999999999999999',
      cardAttached: true,
    });
    expect(gateway.lastTestSendChannelId).toBe(CHANNEL_ID);
    // 冪等キーは生成されて Bot へ伝播し、両方の監査行にも残る
    expect(gateway.lastTestSendRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    // attempt 監査は Bot へ依頼する前に書かれ、結果は follow-up 行に残る
    expect(auditCountAtSend).toBe(1);
    expect(prisma.auditEntries).toHaveLength(2);
    expect(prisma.auditEntries[0]?.data).toMatchObject({
      event: 'onboarding.welcome.test_send',
      actorId: 'admin-1',
      metadata: {
        channelId: CHANNEL_ID,
        outcome: 'attempted',
        requestId: gateway.lastTestSendRequestId,
      },
    });
    expect(prisma.auditEntries[1]?.data).toMatchObject({
      event: 'onboarding.welcome.test_send',
      actorId: 'admin-1',
      metadata: {
        channelId: CHANNEL_ID,
        messageId: '999999999999999999',
        cardAttached: true,
        outcome: 'sent',
        requestId: gateway.lastTestSendRequestId,
      },
    });
  });

  it('testSend は呼び出し側の requestId をそのまま Bot へ伝播する', async () => {
    const { service, gateway } = makeService();
    await service.testSend(GUILD_ID, { actorId: 'admin-1', requestId: 'retry-key-123' });
    expect(gateway.lastTestSendRequestId).toBe('retry-key-123');
  });

  it('testSend は形式の不正な requestId を 400 で拒否する', async () => {
    const { service, gateway } = makeService();
    await expectErrorCode(
      service.testSend(GUILD_ID, { actorId: 'admin-1', requestId: 'bad key!' }),
      400,
      'validation_failed',
    );
    await expectErrorCode(
      service.testSend(GUILD_ID, { actorId: 'admin-1', requestId: 42 }),
      400,
      'validation_failed',
    );
    expect(gateway.lastTestSendRequestId).toBeNull();
  });

  it('testSend は結果監査の記録が失敗しても送信結果を返す', async () => {
    const prisma = new FakePrisma();
    prisma.auditCreateErrorOnCall = 2; // attempt は成功し、follow-up で失敗
    const { service, gateway } = makeService(prisma);
    const result = await service.testSend(GUILD_ID, { actorId: 'admin-1' });
    expect(result).toEqual({
      status: 'sent',
      channelId: CHANNEL_ID,
      messageId: '999999999999999999',
      cardAttached: true,
    });
    expect(gateway.lastTestSendChannelId).toBe(CHANNEL_ID);
    expect(prisma.auditEntries).toHaveLength(1);
    expect(prisma.auditEntries[0]?.data).toMatchObject({
      metadata: { outcome: 'attempted' },
    });
  });

  it('testSend は監査の attempt 記録が失敗したら Bot へ依頼しない', async () => {
    const prisma = new FakePrisma();
    prisma.auditCreateError = new Error('db down');
    const gateway = new FakeGateway();
    const { service } = makeService(prisma, gateway);
    await expect(service.testSend(GUILD_ID, { actorId: 'admin-1' })).rejects.toThrow('db down');
    expect(gateway.lastTestSendChannelId).toBeNull();
  });

  it('testSend は明示 channelId を優先する', async () => {
    const { service, gateway } = makeService();
    await service.testSend(GUILD_ID, { actorId: 'admin-1', channelId: '555555555555555555' });
    expect(gateway.lastTestSendChannelId).toBe('555555555555555555');
  });

  it('testSend は明示 channelId の場合、プラグイン無効でも判定を Bot へ委ねる', async () => {
    // 同じ requestId のリトライでは Bot が保持した送信結果をゲート
    // より先に返すため、API 側の事前チェックで弾いてはいけない。
    // 新規送信の可否は Bot の plugin_not_enabled が決める。
    const prisma = new FakePrisma();
    prisma.pluginEnabled = false;
    const { service, gateway } = makeService(prisma);
    const result = await service.testSend(GUILD_ID, {
      actorId: 'admin-1',
      channelId: '555555555555555555',
      requestId: 'retry-key-replay',
    });
    expect(result).toMatchObject({ status: 'sent', channelId: '555555555555555555' });
    expect(gateway.lastTestSendChannelId).toBe('555555555555555555');
    expect(gateway.lastTestSendRequestId).toBe('retry-key-replay');
  });

  it('投稿先が未設定なら 400、プラグイン無効なら 400', async () => {
    const prisma = new FakePrisma();
    prisma.pluginConfig = { ...prisma.pluginConfig, welcomeChannelId: null };
    const { service } = makeService(prisma);
    await expectErrorCode(
      service.testSend(GUILD_ID, { actorId: 'admin-1' }),
      400,
      'validation_failed',
    );

    const disabled = new FakePrisma();
    disabled.pluginEnabled = false;
    const { service: disabledService } = makeService(disabled);
    await expectErrorCode(
      disabledService.testSend(GUILD_ID, { actorId: 'admin-1' }),
      400,
      'validation_failed',
    );
  });
});

describe('FetchOnboardingBotGateway', () => {
  function makeGateway(baseUrl: string, captured: { url?: string }) {
    const fetchFn = async (input: unknown) => {
      captured.url = String(input);
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [] }),
      } as unknown as Response;
    };
    return new FetchOnboardingBotGateway({
      baseUrl,
      secret: SECRET,
      fetchFn: fetchFn as typeof fetch,
    });
  }

  it('BOT_HEALTH_URL のパス (/healthz) を内部ルートへ差し替える', async () => {
    const captured: { url?: string } = {};
    const gateway = makeGateway('http://bot:3000/healthz', captured);
    await expect(gateway.listChannels(GUILD_ID)).resolves.toEqual([]);
    expect(captured.url).toBe(`http://bot:3000/internal/guilds/${GUILD_ID}/onboarding/channels`);
  });

  it('origin のみの URL や末尾スラッシュでも内部ルートになる', async () => {
    const captured: { url?: string } = {};
    const gateway = makeGateway('http://bot:3000/', captured);
    await gateway.listChannels(GUILD_ID);
    expect(captured.url).toBe(`http://bot:3000/internal/guilds/${GUILD_ID}/onboarding/channels`);
  });

  it('Bot の channel_conflict は検証エラーへ写像する', async () => {
    const fetchFn = async () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({ status: 'channel_conflict' }),
      }) as unknown as Response;
    const gateway = new FetchOnboardingBotGateway({
      baseUrl: 'http://bot:3000/healthz',
      secret: SECRET,
      fetchFn: fetchFn as typeof fetch,
    });
    await expectErrorCode(
      gateway.testSend(GUILD_ID, CHANNEL_ID, 'retry-key-123'),
      400,
      'validation_failed',
    );
  });
});

describe('OnboardingAdminController', () => {
  it('各ルートが service の対応メソッドへ委譲する', async () => {
    const { service } = makeService();
    const controller = new OnboardingAdminController(service);
    await expect(controller.config(GUILD_ID)).resolves.toMatchObject({ guildId: GUILD_ID });
    await expect(controller.channels(GUILD_ID)).resolves.toEqual({
      items: [{ id: CHANNEL_ID, name: 'welcome' }],
    });
    await expect(controller.testSend(GUILD_ID, { actorId: 'admin-1' })).resolves.toMatchObject({
      status: 'sent',
    });
  });
});
