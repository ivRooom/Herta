import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  buildKnowledgeGatewayRequestBody,
  formatKnowledgeGatewaySources,
  KnowledgeGatewayClient,
  KnowledgeGatewaySourceStore,
  parseKnowledgeGatewayResponse,
  resolveKnowledgeGatewayClient,
  signKnowledgeGatewayBody,
  type KnowledgeGatewayTransport,
} from './knowledge-gateway.js';

const SECRET = 'test-secret';

function expectedSignature(body: string): string {
  return createHmac('sha256', SECRET).update(body, 'utf8').digest('hex');
}

const baseInput = {
  guildId: 'guild-1',
  channelId: 'channel-1',
  askerDiscordId: 'user-1',
  text: '昨日のマイクラの話って何だっけ？',
  accessibleChannelIds: ['channel-1', 'channel-2'],
};

function okResponseBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    status: 'ok',
    request_id: 'req-1',
    answer: '昨日のマイクラでは拠点の場所を決めていました。',
    tier: 'luna',
    model_id: 'model-luna',
    rule: 'default',
    decided_by: 'rules',
    escalated: false,
    sources: [{ external_id: 'discord/guild-1/channel-1/2026-12-26', title: 'マイクラ拠点の相談' }],
    ...overrides,
  });
}

describe('signKnowledgeGatewayBody', () => {
  it('gateway.pyのsign()と同じHMAC-SHA256 hexを返す', () => {
    const body = '{"request_id":"r1","text":"こんにちは"}';
    expect(signKnowledgeGatewayBody(SECRET, body)).toBe(expectedSignature(body));
    expect(signKnowledgeGatewayBody(SECRET, body)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('bodyが変われば署名も変わる', () => {
    expect(signKnowledgeGatewayBody(SECRET, '{"a":1}')).not.toBe(
      signKnowledgeGatewayBody(SECRET, '{"a":2}'),
    );
  });
});

describe('buildKnowledgeGatewayRequestBody', () => {
  it('契約フィールドへ写像し、任意項目は既定値に倒す', () => {
    const body = buildKnowledgeGatewayRequestBody(baseInput, {
      requestId: 'req-9',
      timestampSeconds: 1_767_000_000,
    });
    expect(body).toEqual({
      request_id: 'req-9',
      timestamp: 1_767_000_000,
      guild_id: 'guild-1',
      channel_id: 'channel-1',
      asker_discord_id: 'user-1',
      text: '昨日のマイクラの話って何だっけ？',
      accessible_channel_ids: ['channel-1', 'channel-2'],
      has_code_block: false,
      has_attachment: false,
      thread_depth: 0,
      in_admin_channel: false,
      dissatisfied_with_previous: false,
    });
  });

  it('accessible_channel_idsは呼び出し側の配列を複製する', () => {
    const ids = ['channel-1'];
    const body = buildKnowledgeGatewayRequestBody(
      { ...baseInput, accessibleChannelIds: ids },
      { requestId: 'r', timestampSeconds: 0 },
    );
    ids.push('channel-x');
    expect(body.accessible_channel_ids).toEqual(['channel-1']);
  });
});

describe('KnowledgeGatewayClient', () => {
  it('署名付きbodyを送り、ok応答のanswerとsourcesを返す', async () => {
    const transport = vi.fn<KnowledgeGatewayTransport>(async () => ({
      status: 200,
      bodyText: okResponseBody(),
    }));
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport,
      now: () => 1_767_000_000_000,
      createRequestId: () => 'req-1',
    });

    const result = await client.ask(baseInput);

    expect(result.kind).toBe('ok');
    if (result.kind !== 'ok') throw new Error('unreachable');
    expect(result.answer).toContain('マイクラ');
    expect(result.sources).toEqual([
      { externalId: 'discord/guild-1/channel-1/2026-12-26', title: 'マイクラ拠点の相談' },
    ]);
    expect(result.tier).toBe('luna');
    expect(result.escalated).toBe(false);

    expect(transport).toHaveBeenCalledTimes(1);
    const sent = transport.mock.calls[0]![0];
    expect(sent.url).toBe('https://gateway.example.test/knowledge');
    expect(sent.signature).toBe(expectedSignature(sent.body));
    const parsed = JSON.parse(sent.body) as Record<string, unknown>;
    expect(parsed['request_id']).toBe('req-1');
    expect(parsed['timestamp']).toBe(1_767_000_000);
    expect(parsed['accessible_channel_ids']).toEqual(['channel-1', 'channel-2']);
  });

  it('gatewayのstatus=fallbackはfallback結果に倒し、理由を引き継ぐ', async () => {
    const transport = vi.fn<KnowledgeGatewayTransport>(async () => ({
      status: 200,
      bodyText: JSON.stringify({
        status: 'fallback',
        request_id: 'req-1',
        fallback_reason: 'budget_denied_or_provider_error',
      }),
    }));
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport,
      createRequestId: () => 'req-1',
    });

    const result = await client.ask(baseInput);
    expect(result).toEqual({
      kind: 'fallback',
      requestId: 'req-1',
      reason: 'gateway_fallback',
      gatewayReason: 'budget_denied_or_provider_error',
    });
  });

  it('HTTPエラーはhttp_errorに倒す', async () => {
    const transport = vi.fn<KnowledgeGatewayTransport>(async () => ({
      status: 503,
      bodyText: 'unavailable',
    }));
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport,
      createRequestId: () => 'req-1',
    });
    const result = await client.ask(baseInput);
    expect(result).toMatchObject({ kind: 'fallback', reason: 'http_error' });
  });

  it('通信例外はtransport_error、タイムアウトはtimeoutに倒す', async () => {
    const failing = vi.fn<KnowledgeGatewayTransport>(async () => {
      throw new Error('ECONNREFUSED');
    });
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport: failing,
      createRequestId: () => 'req-1',
    });
    expect(await client.ask(baseInput)).toMatchObject({
      kind: 'fallback',
      reason: 'transport_error',
    });

    const timeoutError = new Error('timed out');
    timeoutError.name = 'TimeoutError';
    const timingOut = vi.fn<KnowledgeGatewayTransport>(async () => {
      throw timeoutError;
    });
    const timeoutClient = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport: timingOut,
      createRequestId: () => 'req-1',
    });
    expect(await timeoutClient.ask(baseInput)).toMatchObject({
      kind: 'fallback',
      reason: 'timeout',
    });
  });

  it('壊れた応答はinvalid_responseに倒す', async () => {
    const transport = vi.fn<KnowledgeGatewayTransport>(async () => ({
      status: 200,
      bodyText: 'not json',
    }));
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport,
      createRequestId: () => 'req-1',
    });
    expect(await client.ask(baseInput)).toMatchObject({
      kind: 'fallback',
      reason: 'invalid_response',
    });
  });

  it('必須フィールドが空なら呼び出し側のバグとしてthrowする', async () => {
    const client = new KnowledgeGatewayClient({
      endpointUrl: 'https://gateway.example.test/knowledge',
      secret: SECRET,
      transport: vi.fn<KnowledgeGatewayTransport>(),
    });
    await expect(client.ask({ ...baseInput, text: '' })).rejects.toThrow(/text/);
  });
});

describe('parseKnowledgeGatewayResponse', () => {
  it('ok応答の任意フィールド欠落はnullに倒す', () => {
    const parsed = parseKnowledgeGatewayResponse(JSON.stringify({ status: 'ok', answer: '回答' }));
    expect(parsed).toMatchObject({ kind: 'ok', answer: '回答', sources: [], tier: null });
  });

  it('answerが空のok応答は契約違反としてnullを返す', () => {
    expect(
      parseKnowledgeGatewayResponse(JSON.stringify({ status: 'ok', answer: '  ' })),
    ).toBeNull();
  });

  it('sourcesの形が壊れていればnullを返す', () => {
    expect(
      parseKnowledgeGatewayResponse(
        JSON.stringify({ status: 'ok', answer: '回答', sources: [{ title: 'x' }] }),
      ),
    ).toBeNull();
  });

  it('未知のstatusはnullを返す', () => {
    expect(parseKnowledgeGatewayResponse(JSON.stringify({ status: 'unknown' }))).toBeNull();
  });
});

describe('resolveKnowledgeGatewayClient', () => {
  it('URLかsecretが未設定ならnull(未構成として従来経路に倒す)', () => {
    expect(resolveKnowledgeGatewayClient({})).toBeNull();
    expect(
      resolveKnowledgeGatewayClient({ HERTA_KNOWLEDGE_GATEWAY_URL: 'https://example.test' }),
    ).toBeNull();
    expect(resolveKnowledgeGatewayClient({ HERTA_KNOWLEDGE_GATEWAY_SECRET: 's' })).toBeNull();
  });

  it('両方あればクライアントを返す', () => {
    const client = resolveKnowledgeGatewayClient({
      HERTA_KNOWLEDGE_GATEWAY_URL: 'https://example.test/knowledge',
      HERTA_KNOWLEDGE_GATEWAY_SECRET: 'secret',
      HERTA_KNOWLEDGE_GATEWAY_TIMEOUT_MS: '45000',
    });
    expect(client).toBeInstanceOf(KnowledgeGatewayClient);
  });
});

describe('KnowledgeGatewaySourceStore', () => {
  it('保存した出典をメッセージIDで引ける', () => {
    const store = new KnowledgeGatewaySourceStore({ now: () => 1_000 });
    store.set('msg-1', [{ externalId: 'discord/g/c/2026-12-26', title: 't' }]);
    expect(store.get('msg-1')).toEqual([{ externalId: 'discord/g/c/2026-12-26', title: 't' }]);
    expect(store.get('msg-unknown')).toBeNull();
  });

  it('TTLを過ぎた出典は保持していないものとして扱う', () => {
    let now = 0;
    const store = new KnowledgeGatewaySourceStore({ ttlMs: 100, now: () => now });
    store.set('msg-1', [{ externalId: 'x', title: 't' }]);
    now = 101;
    expect(store.get('msg-1')).toBeNull();
  });

  it('出典が空なら保存しない', () => {
    const store = new KnowledgeGatewaySourceStore();
    store.set('msg-1', []);
    expect(store.get('msg-1')).toBeNull();
  });
});

describe('formatKnowledgeGatewaySources', () => {
  it('Discord由来はチャンネル名と日付で示し、生のexternal_idは出さない', () => {
    const text = formatKnowledgeGatewaySources(
      [{ externalId: 'discord/guild-1/1234567890/2026-12-26', title: 'マイクラ拠点の相談' }],
      (channelId) => (channelId === '1234567890' ? 'マイクラ-general' : null),
    );
    expect(text).toContain('#マイクラ-general（2026-12-26）');
    expect(text).not.toContain('discord/guild-1');
  });

  it('チャンネル名が解決できなければ日付だけで示す', () => {
    const text = formatKnowledgeGatewaySources(
      [{ externalId: 'discord/guild-1/999/2026-12-20', title: '' }],
      () => null,
    );
    expect(text).toContain('2026-12-20 の会話');
  });

  it('Discord由来でなければタイトルで示す', () => {
    const text = formatKnowledgeGatewaySources(
      [{ externalId: 'repository/herta-dev-memory', title: '開発メモ' }],
      () => null,
    );
    expect(text).toContain('開発メモ');
  });
});
