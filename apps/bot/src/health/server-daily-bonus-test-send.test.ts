import { createLogger } from '@herta/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HealthConfig } from './config.js';
import type { DailyBonusTestSendResult } from './daily-bonus-test-send.js';
import { HealthHttpServer, type HealthHttpServerOptions } from './server.js';
import type { HertaHealthResponse } from './types.js';

const logger = createLogger({ name: 'health-http-daily-bonus-test-send-test', level: 'silent' });
const servers: HealthHttpServer[] = [];
const INTERNAL_SECRET = '0123456789abcdef0123456789abcdef';
const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';
const DESIGN = { designId: 'herta-classic', theme: 'herta' as const };

function config(): HealthConfig {
  return {
    enabled: true,
    host: '127.0.0.1',
    port: 0,
    checkTimeoutMs: 50,
    cacheTtlMs: 0,
    heartbeatStaleMs: 120_000,
  };
}

function healthResponse(): HertaHealthResponse {
  return {
    service: { id: 'herta-discord-bot', name: 'Herta', type: 'discord_bot' },
    status: 'operational',
    checked_at: '2026-12-26T01:00:00.000Z',
    uptime_seconds: 100,
    version: '1.0.0',
    guild_count: 3,
    checks: {
      process: { status: 'ok' },
      discord: {
        status: 'ok',
        connected: true,
        ready: true,
        gateway_status: 'ready',
        reconnecting: false,
        last_ready_at: '2026-12-26T00:00:00.000Z',
        last_heartbeat_at: '2026-12-26T00:59:00.000Z',
        last_disconnect_at: null,
        heartbeat_source: 'gateway_status_observation',
      },
      database: { status: 'ok' },
      redis: { status: 'ok' },
      worker: { status: 'ok' },
    },
  };
}

type ExtraOptions = Pick<
  HealthHttpServerOptions,
  'internalApiSecret' | 'runDailyBonusTestSend' | 'getDailyBonusTestChannels'
>;

async function startServer(extraOptions: ExtraOptions = {}) {
  const server = new HealthHttpServer({
    config: config(),
    logger,
    version: '1.0.0',
    getHealth: async () => healthResponse(),
    now: () => new Date('2026-12-26T01:00:00.000Z'),
    uptimeSeconds: () => 100,
    ...extraOptions,
  });
  servers.push(server);
  await server.start();
  const address = server.getAddress();
  if (!address) throw new Error('server address is unavailable');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  await Promise.allSettled(servers.splice(0).map((server) => server.stop()));
});

const SEND_PATH = `/internal/guilds/${GUILD_ID}/daily-bonus/test-send`;
const CHANNELS_PATH = `/internal/guilds/${GUILD_ID}/daily-bonus/channels`;

describe('internal daily bonus test-send API (#1273)', () => {
  it('認証が無ければ 401', async () => {
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      runDailyBonusTestSend: vi.fn(),
    });
    const result = await fetch(`${baseUrl}${SEND_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channelId: CHANNEL_ID, design: DESIGN }),
    });
    expect(result.status).toBe(401);
  });

  it('sent は 201 で結果を返し、deadlineAt が渡る', async () => {
    let captured:
      { channelId: string; deadlineAt?: number; design: { designId: string } } | undefined;
    const run = vi.fn(
      async (
        _guildId: string,
        input: { channelId: string; deadlineAt?: number; design: { designId: string } },
      ): Promise<DailyBonusTestSendResult> => {
        captured = input;
        return {
          status: 'sent',
          messageId: '999999999999999999',
          channelId: CHANNEL_ID,
          characterAttached: false,
        };
      },
    );
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      runDailyBonusTestSend: run,
    });
    const result = await fetch(`${baseUrl}${SEND_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ channelId: CHANNEL_ID, design: DESIGN, requestId: 'req-1' }),
    });
    expect(result.status).toBe(201);
    await expect(result.json()).resolves.toEqual({
      result: {
        messageId: '999999999999999999',
        channelId: CHANNEL_ID,
        characterAttached: false,
      },
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(captured?.channelId).toBe(CHANNEL_ID);
    expect(captured?.design.designId).toBe('herta-classic');
    expect(typeof captured?.deadlineAt).toBe('number');
  });

  it('不正な入力は 400', async () => {
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      runDailyBonusTestSend: vi.fn(),
    });
    const result = await fetch(`${baseUrl}${SEND_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${INTERNAL_SECRET}`,
      },
      body: JSON.stringify({ channelId: CHANNEL_ID, design: { designId: 'x', theme: 'bad' } }),
    });
    expect(result.status).toBe(400);
    await expect(result.json()).resolves.toEqual({ status: 'invalid_test_send_input' });
  });

  it('channels は一覧を返す', async () => {
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      getDailyBonusTestChannels: async () => [{ id: CHANNEL_ID, name: 'general' }],
    });
    const result = await fetch(`${baseUrl}${CHANNELS_PATH}`, {
      headers: { Authorization: `Bearer ${INTERNAL_SECRET}` },
    });
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toEqual({
      items: [{ id: CHANNEL_ID, name: 'general' }],
    });
  });
});
