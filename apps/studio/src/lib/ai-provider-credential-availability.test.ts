import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resolveAnthropicProviderCredentialAvailability,
  resolveBedrockProviderCredentialAvailability,
  resolveDeepseekProviderCredentialAvailability,
  resolveGoogleProviderCredentialAvailability,
  resolveMoonshotProviderCredentialAvailability,
  resolveOpenAiProviderCredentialAvailability,
  resolveXaiProviderCredentialAvailability,
} from './ai-provider-credential-availability.ts';

test('readable Runtime Secret makes OpenAI available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveOpenAiProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'openai',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveOpenAiProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'openai',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveOpenAiProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'openai',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('OpenAI is unavailable when neither credential source is usable', async () => {
  const result = await resolveOpenAiProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'openai',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes Anthropic available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveAnthropicProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'anthropic',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing Anthropic Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveAnthropicProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'anthropic',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('Anthropic Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveAnthropicProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'anthropic',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('Anthropic is unavailable when neither credential source is usable', async () => {
  const result = await resolveAnthropicProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'anthropic',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes Google available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveGoogleProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'google',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing Google Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveGoogleProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'google',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('Google Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveGoogleProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'google',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('Google is unavailable when neither credential source is usable', async () => {
  const result = await resolveGoogleProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'google',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes Moonshot available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveMoonshotProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'moonshot',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing Moonshot Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveMoonshotProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'moonshot',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('Moonshot Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveMoonshotProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'moonshot',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('Moonshot is unavailable when neither credential source is usable', async () => {
  const result = await resolveMoonshotProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'moonshot',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes xAI available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveXaiProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'xai',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing xAI Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveXaiProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'xai',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('xAI Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveXaiProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'xai',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('xAI is unavailable when neither credential source is usable', async () => {
  const result = await resolveXaiProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'xai',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes DeepSeek available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveDeepseekProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'deepseek',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing DeepSeek Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveDeepseekProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'deepseek',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('DeepSeek Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveDeepseekProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'deepseek',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('DeepSeek is unavailable when neither credential source is usable', async () => {
  const result = await resolveDeepseekProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'deepseek',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});

test('readable Runtime Secret makes Bedrock available without using env fallback', async () => {
  let reads = 0;
  const result = await resolveBedrockProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      reads += 1;
      return 'runtime-secret-value';
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.equal(reads, 1);
  assert.deepEqual(result, {
    provider: 'bedrock',
    available: true,
    source: 'runtime_secret',
    status: 'ready',
  });
});

test('missing Bedrock Runtime Secret can use the legacy environment fallback', async () => {
  const result = await resolveBedrockProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: ' environment-secret-value ',
  });

  assert.deepEqual(result, {
    provider: 'bedrock',
    available: true,
    source: 'environment',
    status: 'ready',
  });
});

test('Bedrock Runtime Secret Store failure stays fail closed even when env fallback exists', async () => {
  const result = await resolveBedrockProviderCredentialAvailability({
    readRuntimeCredential: async () => {
      throw new Error('store unavailable');
    },
    environmentCredential: 'environment-secret-value',
  });

  assert.deepEqual(result, {
    provider: 'bedrock',
    available: false,
    source: null,
    status: 'credential_store_unavailable',
  });
});

test('Bedrock is unavailable when neither credential source is usable', async () => {
  const result = await resolveBedrockProviderCredentialAvailability({
    readRuntimeCredential: async () => null,
    environmentCredential: '   ',
  });

  assert.deepEqual(result, {
    provider: 'bedrock',
    available: false,
    source: null,
    status: 'missing_credential',
  });
});
