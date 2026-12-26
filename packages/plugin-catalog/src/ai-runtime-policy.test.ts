import { describe, expect, it } from 'vitest';
import {
  AI_RUNTIME_SAFE_DEFAULT,
  AiRuntimePolicyError,
  applyAiRuntimeSelectionOverride,
  getAiProviderCapabilities,
  getAiRuntimePolicyMetadata,
  isAiProviderCapabilityEnabled,
  parseAiRuntimeStoredValue,
  resolveAiRuntimeEnvDefault,
  resolveAiRuntimeSelection,
} from './ai-runtime-policy.js';

describe('AI runtime policy', () => {
  it('hard-coded safe defaultはOpenAI balanced/low/Asia-Tokyo', () => {
    expect(AI_RUNTIME_SAFE_DEFAULT).toEqual({
      provider: 'openai',
      modelProfile: 'balanced',
      reasoningEffort: 'low',
      timezone: 'Asia/Tokyo',
    });
    expect(resolveAiRuntimeSelection(AI_RUNTIME_SAFE_DEFAULT)).toMatchObject({
      provider: 'openai',
      modelProfile: 'balanced',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'low',
      timezone: 'Asia/Tokyo',
    });
  });

  it('timezone追加以前に保存された3フィールドのstored valueを後方互換で受け付ける', () => {
    expect(
      parseAiRuntimeStoredValue({
        provider: 'openai',
        modelProfile: 'economy',
        reasoningEffort: 'medium',
      }),
    ).toEqual({
      provider: 'openai',
      modelProfile: 'economy',
      reasoningEffort: 'medium',
      timezone: 'Asia/Tokyo',
    });
  });

  it('arbitrary provider/profile/reasoning/timezoneを拒否する', () => {
    for (const value of [
      { provider: 'other', modelProfile: 'balanced', reasoningEffort: 'low', timezone: 'UTC' },
      { provider: 'openai', modelProfile: 'custom', reasoningEffort: 'low', timezone: 'UTC' },
      { provider: 'openai', modelProfile: 'balanced', reasoningEffort: 'turbo', timezone: 'UTC' },
      {
        provider: 'openai',
        modelProfile: 'balanced',
        reasoningEffort: 'low',
        timezone: 'Not/A_Timezone',
      },
    ]) {
      expect(() => parseAiRuntimeStoredValue(value)).toThrowError(AiRuntimePolicyError);
    }
  });

  it('余分なmodel ID等を含むstored valueを拒否する', () => {
    expect(() =>
      parseAiRuntimeStoredValue({
        provider: 'openai',
        modelProfile: 'balanced',
        reasoningEffort: 'low',
        model: 'client-selected-model',
      }),
    ).toThrowError(
      expect.objectContaining<Partial<AiRuntimePolicyError>>({ code: 'invalid_shape' }),
    );
  });

  it('allowlisted env defaultを解決する', () => {
    expect(
      resolveAiRuntimeEnvDefault({
        HERTA_AI_PROVIDER: ' OPENAI ',
        HERTA_AI_MODEL_PROFILE: 'QUALITY',
        HERTA_AI_REASONING_EFFORT: 'HIGH',
        HERTA_AI_TIMEZONE: ' America/New_York ',
      }),
    ).toEqual({
      provider: 'openai',
      modelProfile: 'quality',
      reasoningEffort: 'high',
      timezone: 'America/New_York',
    });
  });

  it('HERTA_AI_TIMEZONEは大文字小文字を保持する(IANA名はcase-sensitive)', () => {
    expect(resolveAiRuntimeEnvDefault({ HERTA_AI_TIMEZONE: 'Asia/Tokyo' }).timezone).toBe(
      'Asia/Tokyo',
    );
  });

  it('不正なHERTA_AI_TIMEZONEはfail closedする', () => {
    expect(() => resolveAiRuntimeEnvDefault({ HERTA_AI_TIMEZONE: 'Not/A_Timezone' })).toThrowError(
      expect.objectContaining<Partial<AiRuntimePolicyError>>({ code: 'invalid_timezone' }),
    );
  });

  it('env未設定時はhard-coded safe defaultへ解決する', () => {
    expect(resolveAiRuntimeEnvDefault({})).toEqual(AI_RUNTIME_SAFE_DEFAULT);
  });

  it('provider tool capabilityはserver-side allowlistをSoTにする', () => {
    expect(getAiProviderCapabilities('openai')).toEqual([
      'text',
      'code_interpreter',
      'image_generation',
      'mcp_tools',
    ]);
    expect(isAiProviderCapabilityEnabled('openai', 'text')).toBe(true);
    expect(isAiProviderCapabilityEnabled('openai', 'code_interpreter')).toBe(true);
    expect(isAiProviderCapabilityEnabled('openai', 'image_generation')).toBe(true);
    expect(isAiProviderCapabilityEnabled('openai', 'mcp_tools')).toBe(true);

    expect(getAiProviderCapabilities('anthropic')).toEqual(['text']);
    expect(isAiProviderCapabilityEnabled('anthropic', 'text')).toBe(true);
    expect(isAiProviderCapabilityEnabled('anthropic', 'code_interpreter')).toBe(false);
    expect(isAiProviderCapabilityEnabled('anthropic', 'image_generation')).toBe(false);
    expect(isAiProviderCapabilityEnabled('anthropic', 'mcp_tools')).toBe(false);

    expect(getAiProviderCapabilities('google')).toEqual(['text']);
    expect(isAiProviderCapabilityEnabled('google', 'text')).toBe(true);
    expect(isAiProviderCapabilityEnabled('google', 'code_interpreter')).toBe(false);
    expect(isAiProviderCapabilityEnabled('google', 'image_generation')).toBe(false);
  });

  it('metadataはclientへarbitrary model/tool入力欄を作らずserver allowlistを返す', () => {
    expect(getAiRuntimePolicyMetadata()).toEqual([
      {
        provider: 'openai',
        capabilities: ['text', 'code_interpreter', 'image_generation', 'mcp_tools'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'gpt-5.6-sol',
            supportedReasoningEfforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
          }),
          expect.objectContaining({ modelProfile: 'balanced', model: 'gpt-5.6-terra' }),
          expect.objectContaining({ modelProfile: 'economy', model: 'gpt-5.6-luna' }),
        ],
      },
      {
        provider: 'anthropic',
        capabilities: ['text'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'claude-opus-5',
            supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          }),
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'claude-sonnet-5',
            supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          }),
          expect.objectContaining({
            modelProfile: 'economy',
            model: 'claude-haiku-4-5-20251001',
            supportedReasoningEfforts: ['none'],
          }),
        ],
      },
      {
        provider: 'google',
        capabilities: ['text'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'gemini-3.8-flash',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
          }),
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'gemini-3.6-flash',
            supportedReasoningEfforts: ['low', 'medium', 'high'],
          }),
          expect.objectContaining({
            modelProfile: 'economy',
            model: 'gemini-3.5-flash-lite',
            supportedReasoningEfforts: ['none', 'low', 'medium', 'high'],
          }),
        ],
      },
      {
        provider: 'moonshot',
        capabilities: ['text'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'kimi-k3',
            supportedReasoningEfforts: ['low', 'high', 'max'],
          }),
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'kimi-k2.6',
            supportedReasoningEfforts: ['none', 'high'],
          }),
          expect.objectContaining({
            modelProfile: 'economy',
            model: 'kimi-k2.7-code',
            supportedReasoningEfforts: ['none'],
          }),
        ],
      },
      {
        provider: 'xai',
        capabilities: ['text'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'grok-4.7',
            supportedReasoningEfforts: ['none'],
          }),
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'grok-4.5',
            supportedReasoningEfforts: ['none'],
          }),
          expect.objectContaining({
            modelProfile: 'economy',
            model: 'grok-4.3',
            supportedReasoningEfforts: ['none'],
          }),
        ],
      },
      {
        provider: 'deepseek',
        capabilities: ['text'],
        profiles: [
          expect.objectContaining({
            modelProfile: 'quality',
            model: 'deepseek-v4-pro',
            supportedReasoningEfforts: ['none'],
          }),
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'deepseek-v4-flash',
            supportedReasoningEfforts: ['none'],
          }),
          expect.objectContaining({
            modelProfile: 'economy',
            model: 'deepseek-v4-flash',
            supportedReasoningEfforts: ['none'],
          }),
        ],
      },
      {
        provider: 'bedrock',
        capabilities: ['text'],
        // Stage-1 pilot registers the balanced profile only; unregistered profiles are
        // omitted from the metadata (they are not selectable, so they are not displayed).
        profiles: [
          expect.objectContaining({
            modelProfile: 'balanced',
            model: 'jp.anthropic.claude-sonnet-4-6',
            supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
            pricing: { inputUsdPerMillion: 3.3, outputUsdPerMillion: 16.5, reviewAfterIso: null },
          }),
        ],
      },
    ]);
  });

  it('bedrock balancedはJP推論プロファイル(Sonnet 4.6)へ解決し、未登録profileはunsupported_combinationで拒否する', () => {
    expect(
      resolveAiRuntimeSelection({
        provider: 'bedrock',
        modelProfile: 'balanced',
        reasoningEffort: 'high',
        timezone: 'Asia/Tokyo',
      }),
    ).toMatchObject({
      provider: 'bedrock',
      modelProfile: 'balanced',
      model: 'jp.anthropic.claude-sonnet-4-6',
      pricing: { inputUsdPerMillion: 3.3, outputUsdPerMillion: 16.5, reviewAfterIso: null },
    });
    for (const modelProfile of ['quality', 'economy'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'bedrock',
          modelProfile,
          reasoningEffort: 'low',
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
      expect(() =>
        parseAiRuntimeStoredValue({
          provider: 'bedrock',
          modelProfile,
          reasoningEffort: 'low',
          timezone: 'UTC',
        }),
      ).toThrowError(AiRuntimePolicyError);
    }
    expect(
      parseAiRuntimeStoredValue({
        provider: 'bedrock',
        modelProfile: 'balanced',
        reasoningEffort: 'low',
        timezone: 'UTC',
      }),
    ).toEqual({
      provider: 'bedrock',
      modelProfile: 'balanced',
      reasoningEffort: 'low',
      timezone: 'UTC',
    });
  });

  it('bedrockのcapabilityはtextのみ(image/code/mcpは無効)', () => {
    expect(getAiProviderCapabilities('bedrock')).toEqual(['text']);
    expect(isAiProviderCapabilityEnabled('bedrock', 'text')).toBe(true);
    expect(isAiProviderCapabilityEnabled('bedrock', 'image_generation')).toBe(false);
    expect(isAiProviderCapabilityEnabled('bedrock', 'code_interpreter')).toBe(false);
    expect(isAiProviderCapabilityEnabled('bedrock', 'mcp_tools')).toBe(false);
  });

  it('Moonshot quality(kimi-k3)はlow/high/maxのみ許可しnone/mediumを拒否する', () => {
    for (const reasoningEffort of ['none', 'medium', 'xhigh'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'moonshot',
          modelProfile: 'quality',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
    }
    for (const reasoningEffort of ['low', 'high', 'max'] as const) {
      expect(
        resolveAiRuntimeSelection({
          provider: 'moonshot',
          modelProfile: 'quality',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toMatchObject({ model: 'kimi-k3', reasoningEffort });
    }
  });

  it('Moonshot balanced(kimi-k2.6)はnone/highのみ許可する(binary thinking toggle)', () => {
    for (const reasoningEffort of ['low', 'medium', 'xhigh', 'max'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'moonshot',
          modelProfile: 'balanced',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
    }
    for (const reasoningEffort of ['none', 'high'] as const) {
      expect(
        resolveAiRuntimeSelection({
          provider: 'moonshot',
          modelProfile: 'balanced',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toMatchObject({ model: 'kimi-k2.6', reasoningEffort });
    }
  });

  it('Moonshot economy(kimi-k2.7-code)は"none"以外のreasoning effortを拒否する(thinking常時有効)', () => {
    for (const reasoningEffort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'moonshot',
          modelProfile: 'economy',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
    }

    expect(
      resolveAiRuntimeSelection({
        provider: 'moonshot',
        modelProfile: 'economy',
        reasoningEffort: 'none',
        timezone: 'UTC',
      }),
    ).toMatchObject({ model: 'kimi-k2.7-code', reasoningEffort: 'none' });
  });

  it('Anthropic quality/balancedはfull effort rangeをbalanced/economyへ渡さない', () => {
    expect(() =>
      resolveAiRuntimeSelection({
        provider: 'anthropic',
        modelProfile: 'quality',
        reasoningEffort: 'none',
        timezone: 'UTC',
      }),
    ).toThrowError(
      expect.objectContaining<Partial<AiRuntimePolicyError>>({ code: 'unsupported_combination' }),
    );

    expect(
      resolveAiRuntimeSelection({
        provider: 'anthropic',
        modelProfile: 'quality',
        reasoningEffort: 'xhigh',
        timezone: 'UTC',
      }),
    ).toMatchObject({ model: 'claude-opus-5', reasoningEffort: 'xhigh' });
  });

  it('Claude Haiku 4.5 (economy)は"none"以外のreasoning effortを拒否する', () => {
    for (const reasoningEffort of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'anthropic',
          modelProfile: 'economy',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
    }

    expect(
      resolveAiRuntimeSelection({
        provider: 'anthropic',
        modelProfile: 'economy',
        reasoningEffort: 'none',
        timezone: 'UTC',
      }),
    ).toMatchObject({ model: 'claude-haiku-4-5-20251001', reasoningEffort: 'none' });
  });

  it('Google quality/balancedはlow/medium/highのみ許可しnone/xhigh/maxを拒否する', () => {
    for (const modelProfile of ['quality', 'balanced'] as const) {
      for (const reasoningEffort of ['none', 'xhigh', 'max'] as const) {
        expect(() =>
          resolveAiRuntimeSelection({
            provider: 'google',
            modelProfile,
            reasoningEffort,
            timezone: 'UTC',
          }),
        ).toThrowError(
          expect.objectContaining<Partial<AiRuntimePolicyError>>({
            code: 'unsupported_combination',
          }),
        );
      }
      for (const reasoningEffort of ['low', 'medium', 'high'] as const) {
        expect(
          resolveAiRuntimeSelection({
            provider: 'google',
            modelProfile,
            reasoningEffort,
            timezone: 'UTC',
          }),
        ).toMatchObject({ reasoningEffort });
      }
    }
  });

  it('Google economy(gemini-3.5-flash-lite)はnoneを含む4段階を許可しxhigh/maxを拒否する', () => {
    for (const reasoningEffort of ['none', 'low', 'medium', 'high'] as const) {
      expect(
        resolveAiRuntimeSelection({
          provider: 'google',
          modelProfile: 'economy',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toMatchObject({ model: 'gemini-3.5-flash-lite', reasoningEffort });
    }
    for (const reasoningEffort of ['xhigh', 'max'] as const) {
      expect(() =>
        resolveAiRuntimeSelection({
          provider: 'google',
          modelProfile: 'economy',
          reasoningEffort,
          timezone: 'UTC',
        }),
      ).toThrowError(
        expect.objectContaining<Partial<AiRuntimePolicyError>>({
          code: 'unsupported_combination',
        }),
      );
    }
  });

  it('存在しないGoogle model IDをmetadataやselectionへ紛れ込ませない(allowlist外のprovider/profile組み合わせは拒否する)', () => {
    expect(() =>
      parseAiRuntimeStoredValue({
        provider: 'google',
        modelProfile: 'ultra' as never,
        reasoningEffort: 'low',
        timezone: 'UTC',
      }),
    ).toThrowError(AiRuntimePolicyError);
  });
});

describe('applyAiRuntimeSelectionOverride', () => {
  const base = resolveAiRuntimeSelection({
    provider: 'openai',
    modelProfile: 'balanced',
    reasoningEffort: 'low',
    timezone: 'Asia/Tokyo',
  });

  it('overrideが無ければbaseをそのまま返す', () => {
    expect(applyAiRuntimeSelectionOverride(base, undefined)).toBe(base);
  });

  it('provider/modelProfileを差し替え、timezoneはbaseを維持する', () => {
    const result = applyAiRuntimeSelectionOverride(base, {
      provider: 'anthropic',
      modelProfile: 'quality',
    });
    expect(result).toMatchObject({
      provider: 'anthropic',
      modelProfile: 'quality',
      model: 'claude-opus-5',
      timezone: 'Asia/Tokyo',
    });
  });

  it('baseのreasoningEffortがoverride先で未対応なら、override先が対応する最初の値へfallbackする', () => {
    // base reasoningEffort 'low' is not in claude-haiku-4-5's supportedReasoningEfforts (['none']).
    const result = applyAiRuntimeSelectionOverride(base, {
      provider: 'anthropic',
      modelProfile: 'economy',
    });
    expect(result).toMatchObject({
      provider: 'anthropic',
      modelProfile: 'economy',
      model: 'claude-haiku-4-5-20251001',
      reasoningEffort: 'none',
    });
  });

  it('baseのreasoningEffortがoverride先でも対応していればそのまま使う', () => {
    const highBase = resolveAiRuntimeSelection({
      provider: 'openai',
      modelProfile: 'balanced',
      reasoningEffort: 'high',
      timezone: 'UTC',
    });
    const result = applyAiRuntimeSelectionOverride(highBase, {
      provider: 'google',
      modelProfile: 'quality',
    });
    expect(result.reasoningEffort).toBe('high');
  });
});
