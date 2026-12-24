import { createLogger } from '@herta/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HealthConfig } from './config.js';
import type { OnboardingWelcomeTestSendResult } from './onboarding-welcome.js';
import { HealthHttpServer, type HealthHttpServerOptions } from './server.js';
import type { HertaHealthResponse } from './types.js';

const logger = createLogger({ name: 'health-http-onboarding-test-send-test', level: 'silent' });
const servers: HealthHttpServer[] = [];
const INTERNAL_SECRET = '0123456789abcdef0123456789abcdef';
const GUILD_ID = '111111111111111111';
const CHANNEL_ID = '333333333333333333';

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
    checked_at: '2026-11-22T01:00:00.000Z',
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
        last_ready_at: '2026-11-22T00:00:00.000Z',
        last_heartbeat_at: '2026-11-22T00:59:00.000Z',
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
  'internalApiSecret' | 'runOnboardingWelcomeTestSend'
>;

async function startServer(extraOptions: ExtraOptions = {}) {
  const server = new HealthHttpServer({
    config: config(),
    logger,
    version: '1.0.0',
    getHealth: async () => healthResponse(),
    now: () => new Date('2026-11-22T01:00:00.000Z'),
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

const PATH = `/internal/guilds/${GUILD_ID}/onboarding/test-send`;

function post(baseUrl: string, body: unknown, secret?: string) {
  return fetch(`${baseUrl}${PATH}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(secret === undefined ? {} : { Authorization: `Bearer ${secret}` }),
    },
    body: JSON.stringify(body),
  });
}

describe('internal onboarding welcome test-send API (#1250)', () => {
  it('channel_conflict は 409 で返す', async () => {
    const run = vi.fn(async (): Promise<OnboardingWelcomeTestSendResult> => ({
      status: 'channel_conflict',
    }));
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      runOnboardingWelcomeTestSend: run,
    });
    const result = await post(
      baseUrl,
      { channelId: CHANNEL_ID, requestId: 'retry-key-123' },
      INTERNAL_SECRET,
    );
    expect(result.status).toBe(409);
    await expect(result.json()).resolves.toEqual({ status: 'channel_conflict' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('sent は 201 で結果を返す', async () => {
    const run = vi.fn(async (): Promise<OnboardingWelcomeTestSendResult> => ({
      status: 'sent',
      messageId: '999999999999999999',
      channelId: CHANNEL_ID,
      cardAttached: true,
    }));
    const baseUrl = await startServer({
      internalApiSecret: INTERNAL_SECRET,
      runOnboardingWelcomeTestSend: run,
    });
    const result = await post(baseUrl, { channelId: CHANNEL_ID }, INTERNAL_SECRET);
    expect(result.status).toBe(201);
    await expect(result.json()).resolves.toEqual({
      result: { messageId: '999999999999999999', channelId: CHANNEL_ID, cardAttached: true },
    });
  });
});
