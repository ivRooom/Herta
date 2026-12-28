import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildPhoneChatSignature, verifyPhoneChatRequest } from './phone-chat-relay-auth';
import {
  FetchPhoneChatBotGateway,
  type PhoneChatBotGateway,
  type PhoneChatThreadMessages,
} from './phone-chat-bot-gateway';
import {
  PHONE_CHAT_DEFAULT_GUILD_ID,
  PHONE_CHAT_DEFAULT_THREAD_ID,
  resolvePhoneChatTarget,
} from './phone-chat-relay-config';
import { PhoneChatError } from './phone-chat-relay.errors';
import { PhoneChatRelayGuard } from './phone-chat-relay.guard';
import { normalizeAfter, normalizeLimit, PhoneChatRelayService } from './phone-chat-relay.service';

const SECRET = 'test-secret-value-with-32-plus-chars!!';
const PATH = '/api/v1/phone-chat/messages';
const NOW = new Date('2026-12-28T03:00:00.000Z'); // JST 12:00

function signedHeaders(timestamp: string, secret: string = SECRET) {
  return {
    'x-ivrm-timestamp': timestamp,
    'x-ivrm-signature': buildPhoneChatSignature(secret, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    }),
  };
}

describe('verifyPhoneChatRequest', () => {
  it('正規署名を受け付ける', () => {
    const timestamp = NOW.toISOString();
    const signature = buildPhoneChatSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      verifyPhoneChatRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('ok');
  });

  it('改ざんされた署名を拒否する', () => {
    const timestamp = NOW.toISOString();
    expect(
      verifyPhoneChatRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature: '0'.repeat(64),
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('別パス向けの署名を拒否する', () => {
    const timestamp = NOW.toISOString();
    const signature = buildPhoneChatSignature(SECRET, {
      method: 'GET',
      path: '/api/v1/phone-chat/other',
      timestamp,
      body: '',
    });
    expect(
      verifyPhoneChatRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('±5分窓を超えた timestamp を拒否する', () => {
    const timestamp = new Date(NOW.getTime() - 6 * 60 * 1000).toISOString();
    const signature = buildPhoneChatSignature(SECRET, {
      method: 'GET',
      path: PATH,
      timestamp,
      body: '',
    });
    expect(
      verifyPhoneChatRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp,
        signature,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('ヘッダ欠落を拒否する', () => {
    expect(
      verifyPhoneChatRequest({
        secret: SECRET,
        method: 'GET',
        path: PATH,
        timestamp: undefined,
        signature: undefined,
        body: '',
        now: NOW,
      }),
    ).toBe('unauthorized');
  });

  it('シークレット未設定・短すぎる場合は unavailable (fail-closed)', () => {
    const timestamp = NOW.toISOString();
    for (const secret of [undefined, '', 'short']) {
      expect(
        verifyPhoneChatRequest({
          secret,
          method: 'GET',
          path: PATH,
          timestamp,
          signature: '0'.repeat(64),
          body: '',
          now: NOW,
        }),
      ).toBe('unavailable');
    }
  });
});

describe('PhoneChatRelayGuard', () => {
  function guardWith(secret: string | undefined): PhoneChatRelayGuard {
    return new PhoneChatRelayGuard({ get: () => secret } as never);
  }

  function contextFor(headers: Record<string, string>) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'GET',
          originalUrl: `${PATH}?limit=50`,
          url: `${PATH}?limit=50`,
          headers,
          rawBody: Buffer.alloc(0),
          body: undefined,
        }),
      }),
    } as never;
  }

  it('シークレット未設定なら 503 で全拒否する', () => {
    try {
      guardWith(undefined).canActivate(contextFor({}));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(503);
    }
  });

  it('署名が無ければ 401', () => {
    try {
      guardWith(SECRET).canActivate(contextFor({}));
      expect.unreachable();
    } catch (error) {
      expect((error as HttpException).getStatus()).toBe(401);
    }
  });

  it('正規署名を通す (クエリは署名対象外)', () => {
    const headers = signedHeaders(new Date().toISOString());
    expect(guardWith(SECRET).canActivate(contextFor(headers))).toBe(true);
  });
});

describe('resolvePhoneChatTarget (スコープロック設定)', () => {
  it('未設定なら本番の確定値を既定にする', () => {
    expect(resolvePhoneChatTarget({})).toEqual({
      guildId: PHONE_CHAT_DEFAULT_GUILD_ID,
      threadId: PHONE_CHAT_DEFAULT_THREAD_ID,
    });
  });

  it('env 上書きを採用する', () => {
    expect(
      resolvePhoneChatTarget({
        guildId: '100000000000000001',
        threadId: '100000000000000002',
      }),
    ).toEqual({ guildId: '100000000000000001', threadId: '100000000000000002' });
  });

  it('形式不正な値は設定ミスとして null', () => {
    expect(resolvePhoneChatTarget({ guildId: 'not-a-snowflake' })).toBeNull();
    expect(resolvePhoneChatTarget({ threadId: '123' })).toBeNull();
  });
});

describe('normalizeLimit / normalizeAfter', () => {
  it('limit は既定 50・上限 50 にクランプする', () => {
    expect(normalizeLimit(undefined)).toBe(50);
    expect(normalizeLimit('10')).toBe(10);
    expect(normalizeLimit('100')).toBe(50);
    expect(normalizeLimit('0')).toBe(1);
    expect(normalizeLimit(30)).toBe(30);
  });

  it('limit の形式不正は 400', () => {
    expect(() => normalizeLimit('abc')).toThrowError(PhoneChatError);
  });

  it('after は snowflake のみ通す', () => {
    expect(normalizeAfter(undefined)).toBeUndefined();
    expect(normalizeAfter('100000000000000003')).toBe('100000000000000003');
    expect(() => normalizeAfter('12345')).toThrowError(PhoneChatError);
    expect(() => normalizeAfter(42)).toThrowError(PhoneChatError);
  });
});

class FakeGateway implements PhoneChatBotGateway {
  calls: Array<{ guildId: string; threadId: string; limit: number; after?: string }> = [];
  page: PhoneChatThreadMessages = {
    thread: { id: PHONE_CHAT_DEFAULT_THREAD_ID, name: '🧱│Minecraft' },
    messages: [],
  };

  async fetchMessages(
    guildId: string,
    threadId: string,
    limit: number,
    after?: string,
  ): Promise<PhoneChatThreadMessages> {
    this.calls.push({ guildId, threadId, limit, after });
    return this.page;
  }
}

describe('PhoneChatRelayService', () => {
  it('対象 guild / thread は設定値で固定され、クエリで変えられない', async () => {
    const gateway = new FakeGateway();
    const service = new PhoneChatRelayService(gateway, resolvePhoneChatTarget({}));
    const result = await service.getMessages({ limit: '100', after: '100000000000000003' });
    expect(gateway.calls).toEqual([
      {
        guildId: PHONE_CHAT_DEFAULT_GUILD_ID,
        threadId: PHONE_CHAT_DEFAULT_THREAD_ID,
        limit: 50,
        after: '100000000000000003',
      },
    ]);
    expect(result.threadId).toBe(PHONE_CHAT_DEFAULT_THREAD_ID);
    expect(result.messages).toEqual([]);
    expect(typeof result.fetchedAt).toBe('string');
  });

  it('設定が解決できない場合は 503 (fail-closed)', async () => {
    const service = new PhoneChatRelayService(new FakeGateway(), null);
    await expect(service.getMessages({})).rejects.toMatchObject({ status: 503 });
  });
});

describe('FetchPhoneChatBotGateway', () => {
  const MESSAGE = {
    id: '100000000000000010',
    authorName: 'テスト太郎',
    authorAvatarUrl: 'https://cdn.discordapp.com/avatars/1/2.png',
    authorIsBot: false,
    webhook: false,
    content: 'こんにちは',
    createdAt: '2026-12-28T03:00:00.000Z',
    editedAt: null,
    attachments: [{ name: 'image.png', contentType: 'image/png' }],
  };

  function gatewayWith(fetchFn: typeof fetch) {
    return new FetchPhoneChatBotGateway({
      baseUrl: 'http://bot:3000/healthz',
      secret: 'internal-secret-value-with-32-chars!',
      fetchFn,
    });
  }

  it('内部 API の URL・認証・クエリを組み立て、応答を DTO へ写像する', async () => {
    let requestedUrl: URL | undefined;
    let requestedInit: RequestInit | undefined;
    const fetchFn = (async (url: URL, init: RequestInit) => {
      requestedUrl = url;
      requestedInit = init;
      return new Response(
        JSON.stringify({
          thread: { id: PHONE_CHAT_DEFAULT_THREAD_ID, name: '🧱│Minecraft' },
          messages: [MESSAGE],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const page = await gatewayWith(fetchFn).fetchMessages(
      PHONE_CHAT_DEFAULT_GUILD_ID,
      PHONE_CHAT_DEFAULT_THREAD_ID,
      50,
      '100000000000000003',
    );
    expect(requestedUrl?.pathname).toBe(
      `/internal/guilds/${PHONE_CHAT_DEFAULT_GUILD_ID}/phone-chat/messages`,
    );
    expect(requestedUrl?.searchParams.get('threadId')).toBe(PHONE_CHAT_DEFAULT_THREAD_ID);
    expect(requestedUrl?.searchParams.get('limit')).toBe('50');
    expect(requestedUrl?.searchParams.get('after')).toBe('100000000000000003');
    expect((requestedInit?.headers as Record<string, string>).Authorization).toBe(
      'Bearer internal-secret-value-with-32-chars!',
    );
    expect(page.messages).toEqual([MESSAGE]);
  });

  it('Bot 側の guild_not_found / thread_not_found を写像する', async () => {
    const fetch404 = (async () =>
      new Response(JSON.stringify({ status: 'guild_not_found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    await expect(
      gatewayWith(fetch404).fetchMessages(
        PHONE_CHAT_DEFAULT_GUILD_ID,
        PHONE_CHAT_DEFAULT_THREAD_ID,
        50,
      ),
    ).rejects.toMatchObject({ status: 404, response: { code: 'guild_not_found' } });

    const fetchThread404 = (async () =>
      new Response(JSON.stringify({ status: 'thread_not_found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    await expect(
      gatewayWith(fetchThread404).fetchMessages(
        PHONE_CHAT_DEFAULT_GUILD_ID,
        PHONE_CHAT_DEFAULT_THREAD_ID,
        50,
      ),
    ).rejects.toMatchObject({ status: 404, response: { code: 'thread_not_found' } });
  });

  it('env 未設定なら fetch せず 503', async () => {
    const gateway = new FetchPhoneChatBotGateway({
      baseUrl: undefined,
      secret: undefined,
      fetchFn: (async () => {
        throw new Error('must not be called');
      }) as unknown as typeof fetch,
    });
    await expect(
      gateway.fetchMessages(PHONE_CHAT_DEFAULT_GUILD_ID, PHONE_CHAT_DEFAULT_THREAD_ID, 50),
    ).rejects.toMatchObject({ status: 503 });
  });
});
