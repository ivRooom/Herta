import { BEDROCK_API_KEY_RUNTIME_SECRET, RuntimeSecretError, readRuntimeSecret } from '@herta/db';
import type { AiCredentialResolution } from './factory.js';

type RuntimeSecretPrisma = Parameters<typeof readRuntimeSecret>[0];
type RuntimeSecretReader = typeof readRuntimeSecret;

export interface AiBedrockCredentialOptions {
  prisma: RuntimeSecretPrisma;
  env?: Record<string, string | undefined>;
  readSecret?: RuntimeSecretReader;
}

/**
 * Amazon Bedrock API key (long-term, Bearer) counterpart to the resolveAi*Credential functions
 * in factory.ts, split into its own module following the aws-transcribe-credential.ts
 * precedent. Same fail-closed contract: the Runtime Secret Store (`aws.bedrock_api_key`) is
 * first priority, the AWS-conventional `AWS_BEARER_TOKEN_BEDROCK` env var is only a fallback
 * while no console credential is registered, and a Runtime Secret Store read/decrypt failure
 * never falls through to the env fallback.
 */
export async function resolveAiBedrockCredential(
  options: AiBedrockCredentialOptions,
): Promise<AiCredentialResolution> {
  const env = options.env ?? process.env;
  const readSecret = options.readSecret ?? readRuntimeSecret;
  try {
    const stored = await readSecret(options.prisma, BEDROCK_API_KEY_RUNTIME_SECRET, env);
    if (stored) return { apiKey: stored, source: 'runtime_secret', failure: null };
  } catch (error) {
    const failure = error instanceof RuntimeSecretError ? error.code : 'runtime_secret_unavailable';
    return { apiKey: null, source: null, failure };
  }

  const fallback = env['AWS_BEARER_TOKEN_BEDROCK']?.trim();
  return fallback
    ? { apiKey: fallback, source: 'environment', failure: null }
    : { apiKey: null, source: null, failure: 'missing_credential' };
}
