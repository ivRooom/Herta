import { RuntimeSecretError, type readRuntimeSecret } from '@herta/db';
import { describe, expect, it } from 'vitest';
import { resolveAiBedrockCredential } from './bedrock-credential.js';

const prisma = {} as Parameters<typeof readRuntimeSecret>[0];

describe('resolveAiBedrockCredential', () => {
  it('Runtime Secret Store (aws.bedrock_api_key) が第一優先で、識別子を固定して読む', async () => {
    const names: string[] = [];
    const result = await resolveAiBedrockCredential({
      prisma,
      env: { AWS_BEARER_TOKEN_BEDROCK: 'env-key' },
      readSecret: async (_prisma, name) => {
        names.push(name);
        return 'stored-key';
      },
    });
    expect(names).toEqual(['aws.bedrock_api_key']);
    expect(result).toEqual({ apiKey: 'stored-key', source: 'runtime_secret', failure: null });
  });

  it('Runtime Secret未登録時だけenv fallback (AWS_BEARER_TOKEN_BEDROCK) を使う', async () => {
    const result = await resolveAiBedrockCredential({
      prisma,
      env: { AWS_BEARER_TOKEN_BEDROCK: 'env-key' },
      readSecret: async () => null,
    });
    expect(result).toEqual({ apiKey: 'env-key', source: 'environment', failure: null });
  });

  it('どちらにも無ければmissing_credentialで未解決を返す', async () => {
    const result = await resolveAiBedrockCredential({
      prisma,
      env: {},
      readSecret: async () => null,
    });
    expect(result).toEqual({ apiKey: null, source: null, failure: 'missing_credential' });
  });

  it('Runtime Secret Storeのread失敗はenv fallbackへ逃がさずfail closedする', async () => {
    const result = await resolveAiBedrockCredential({
      prisma,
      env: { AWS_BEARER_TOKEN_BEDROCK: 'env-key' },
      readSecret: async () => {
        throw new RuntimeSecretError('decrypt_failed');
      },
    });
    expect(result).toEqual({ apiKey: null, source: null, failure: 'decrypt_failed' });
  });
});
