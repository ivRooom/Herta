import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  buildDailyBonusAdminSignature,
  verifyDailyBonusAdminRequest,
} from './daily-bonus-admin-auth';
import {
  FetchDailyBonusBotGateway,
  type DailyBonusBotGateway,
  type DailyBonusChannelItem,
  type DailyBonusTestSendResult,
} from './daily-bonus-bot-gateway';
import {
  DailyBonusAdminService,
  type DailyBonusAdminPrismaClient,
} from './daily-bonus-admin.service';

const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';
const SECRET = 'points-secret-for-tests';
const NOW = new Date('2026-12-26T12:00:00.000Z');
const PATH = `/api/v1/admin/daily-bonus/guilds/${GUILD_ID}/test-send`;

function signedInput(
  body: string,
  overrides: Partial<Parameters<typeof verifyDailyBonusAdminRequest>[0]> = {},
) {
  const timestamp = NOW.toISOString();
  const eventId = '123e4567-e89b-42d3-a456-426614174000';
  const signature = buildDailyBonusAdminSignature(SECRET, {
    path: PATH,
    timestamp,
    eventId,
    body,
  });
  return {
    secret: SECRET,
    path: PATH,
    timestamp,
    eventId,
    signature,
    body,
    now: NOW,
    ...overrides,
  };
}

describe('daily bonus admin auth (#1273)', () => {
  it('points 経路と同系統の署名を受け付ける', () => {
    expect(verifyDailyBonusAdminRequest(signedInput('{"actorId":"a1"}'))).toBe('ok');
  });

  it('改ざんされた body は unauthorized', () => {
    const input = signedInput('{"actorId":"a1"}');
    expect(verifyDailyBonusAdminRequest({ ...input, body: '{"actorId":"a2"}' })).toBe(
      'unauthorized',
    );
  });

  it('期限切れの timestamp は unauthorized', () => {
    const input = signedInput('{}', { now: new Date(NOW.getTime() + 10 * 60 * 1000) });
    expect(verifyDailyBonusAdminRequest(input)).toBe('unauthorized');
  });

  it('シークレット未設定は unavailable (fail-closed)', () => {
    const input = signedInput('{}');
    expect(verifyDailyBonusAdminRequest({ ...input, secret: undefined })).toBe('unavailable');
    expect(verifyDailyBonusAdminRequest({ ...input, secret: '  ' })).toBe('unavailable');
  });
});

class FakePrisma implements DailyBonusAdminPrismaClient {
  guildExists = true;
  auditEntries: Record<string, unknown>[] = [];

  async $queryRawUnsafe<T = unknown>(): Promise<T> {
    return (this.guildExists ? [{ id: GUILD_ID }] : []) as T;
  }

  auditLog = {
    create: async (args: Record<string, unknown>) => {
      this.auditEntries.push(args);
      return {};
    },
  };
}

class FakeGateway implements DailyBonusBotGateway {
  channels: DailyBonusChannelItem[] = [{ id: CHANNEL_ID, name: 'general' }];
  result: DailyBonusTestSendResult = {
    messageId: '999999999999999999',
    channelId: CHANNEL_ID,
    characterAttached: false,
  };
  testSendCalls: unknown[] = [];

  async listChannels(): Promise<DailyBonusChannelItem[]> {
    return this.channels;
  }

  async testSend(
    _guildId: string,
    input: { channelId: string; design: never; requestId: string },
  ): Promise<DailyBonusTestSendResult> {
    this.testSendCalls.push(input);
    return this.result;
  }
}

describe('daily bonus admin service (#1273)', () => {
  it('channels は gateway の一覧を返す', async () => {
    const service = new DailyBonusAdminService(new FakePrisma(), new FakeGateway());
    const result = await service.listChannels(GUILD_ID, { actorId: 'admin-1' });
    expect(result.items).toEqual([{ id: CHANNEL_ID, name: 'general' }]);
  });

  it('存在しない Guild は 404', async () => {
    const prisma = new FakePrisma();
    prisma.guildExists = false;
    const service = new DailyBonusAdminService(prisma, new FakeGateway());
    await expect(service.listChannels(GUILD_ID, { actorId: 'admin-1' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('testSend は監査 (attempt + sent) を残して結果を返す', async () => {
    const prisma = new FakePrisma();
    const gateway = new FakeGateway();
    const service = new DailyBonusAdminService(prisma, gateway);
    const result = await service.testSend(GUILD_ID, {
      actorId: 'admin-1',
      channelId: CHANNEL_ID,
      design: { designId: 'herta-classic', theme: 'herta' },
      requestId: 'req-42',
    });
    expect(result).toEqual({
      status: 'sent',
      channelId: CHANNEL_ID,
      messageId: '999999999999999999',
      characterAttached: false,
    });
    expect(gateway.testSendCalls).toHaveLength(1);
    expect(prisma.auditEntries).toHaveLength(2);
    const phases = prisma.auditEntries.map(
      (entry) => (entry.data as { metadata: { phase: string } }).metadata.phase,
    );
    expect(phases).toEqual(['attempt', 'sent']);
  });

  it('不正なデザインは gateway を呼ばずに validation_failed', async () => {
    const gateway = new FakeGateway();
    const service = new DailyBonusAdminService(new FakePrisma(), gateway);
    await expect(
      service.testSend(GUILD_ID, {
        actorId: 'admin-1',
        channelId: CHANNEL_ID,
        design: { designId: 'bad id!', theme: 'herta' },
      }),
    ).rejects.toBeInstanceOf(HttpException);
    expect(gateway.testSendCalls).toHaveLength(0);
  });
});

describe('daily bonus bot gateway (#1273)', () => {
  it('Bot 内部 API の応答を写像する', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        result: { messageId: '999999999999999999', channelId: CHANNEL_ID, characterAttached: true },
      }),
    }));
    const gateway = new FetchDailyBonusBotGateway({
      baseUrl: 'http://bot:3000/healthz',
      secret: 'internal-secret',
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const result = await gateway.testSend(GUILD_ID, {
      channelId: CHANNEL_ID,
      design: { designId: 'herta-classic', theme: 'herta' },
      requestId: 'req-1',
    });
    expect(result.characterAttached).toBe(true);
    const [url, init] = fetchFn.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(url.pathname).toBe(`/internal/guilds/${GUILD_ID}/daily-bonus/test-send`);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer internal-secret');
  });

  it('env 未設定なら unavailable', async () => {
    const gateway = new FetchDailyBonusBotGateway({ baseUrl: undefined, secret: undefined });
    await expect(gateway.listChannels(GUILD_ID)).rejects.toMatchObject({ status: 503 });
  });
});
