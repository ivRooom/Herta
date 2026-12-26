import {
  AI_ANTHROPIC_MODELS,
  AI_BEDROCK_MODELS,
  AI_DEEPSEEK_MODELS,
  AI_DEFAULTS,
  AI_GOOGLE_MODELS,
  AI_MODEL_PROFILES,
  AI_MOONSHOT_MODELS,
  AI_OPENAI_MODELS,
  AI_SUPPORTED_PROVIDERS,
  AI_XAI_MODELS,
  estimateAnthropicCostMicroUsd,
  estimateBedrockCostMicroUsd,
  estimateDeepseekCostMicroUsd,
  estimateGoogleCostMicroUsd,
  estimateMoonshotCostMicroUsd,
  estimateOpenAiCostMicroUsd,
  estimateXaiCostMicroUsd,
  isValidIanaTimezone,
  type AiAnthropicModel,
  type AiBedrockModel,
  type AiDeepseekModel,
  type AiGoogleModel,
  type AiModel,
  type AiModelProfile,
  type AiMoonshotModel,
  type AiOpenAiModel,
  type AiProviderName,
  type AiXaiModel,
} from './ai-service.js';

export {
  AI_ANTHROPIC_MODELS,
  AI_BEDROCK_MODELS,
  AI_DEEPSEEK_MODELS,
  AI_GOOGLE_MODELS,
  AI_MODEL_PROFILES,
  AI_MOONSHOT_MODELS,
  AI_OPENAI_MODELS,
  AI_SUPPORTED_PROVIDERS,
  AI_XAI_MODELS,
} from './ai-service.js';
export type {
  AiAnthropicModel,
  AiBedrockModel,
  AiDeepseekModel,
  AiGoogleModel,
  AiModel,
  AiModelProfile,
  AiMoonshotModel,
  AiOpenAiModel,
  AiProviderName,
  AiXaiModel,
} from './ai-service.js';

export const AI_REASONING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const AI_PROVIDER_CAPABILITIES = [
  'text',
  'code_interpreter',
  'image_generation',
  'mcp_tools',
] as const;

export type AiReasoningEffort = (typeof AI_REASONING_EFFORTS)[number];
export type AiProviderCapability = (typeof AI_PROVIDER_CAPABILITIES)[number];

export interface AiTokenPricing {
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  reviewAfterIso: string | null;
}

export interface AiRuntimePolicyEntry {
  provider: AiProviderName;
  modelProfile: AiModelProfile;
  model: AiModel;
  supportedReasoningEfforts: readonly AiReasoningEffort[];
  pricing: AiTokenPricing;
}

export interface AiRuntimeSelection {
  provider: AiProviderName;
  modelProfile: AiModelProfile;
  model: AiModel;
  reasoningEffort: AiReasoningEffort;
  pricing: AiTokenPricing;
  /** IANA timezone used to tell the model today's actual date. */
  timezone: string;
}

export interface AiRuntimeStoredValue {
  provider: AiProviderName;
  modelProfile: AiModelProfile;
  reasoningEffort: AiReasoningEffort;
  /** IANA timezone, e.g. "Asia/Tokyo". Case-sensitive; never lowercased. */
  timezone: string;
}

export type AiRuntimePolicyErrorCode =
  | 'invalid_provider'
  | 'invalid_model_profile'
  | 'invalid_reasoning_effort'
  | 'invalid_timezone'
  | 'unsupported_combination'
  | 'invalid_shape';

export class AiRuntimePolicyError extends Error {
  readonly code: AiRuntimePolicyErrorCode;

  constructor(code: AiRuntimePolicyErrorCode) {
    super(`AI runtime policy rejected configuration: ${code}`);
    this.name = 'AiRuntimePolicyError';
    this.code = code;
  }
}

const OPENAI_REASONING_EFFORTS: readonly AiReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/**
 * Anthropic has no 'none' effort value on the wire; the shared 'none' union member is repurposed
 * here to mean "omit output_config.effort entirely" for models that reject the field outright
 * (Claude Haiku 4.5). See AnthropicMessagesProvider in ai-service.ts for where this is applied.
 */
const ANTHROPIC_FULL_REASONING_EFFORTS: readonly AiReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
const ANTHROPIC_NO_EFFORT_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['none'];

/**
 * Gemini's thinking-level vocabulary has no 'xhigh'/'max'. gemini-3.8-flash/gemini-3.6-flash
 * (quality/balanced) support low/medium/high only; gemini-3.5-flash-lite (economy) additionally
 * supports the shared 'none' union member, which the Gemini adapter (GeminiGenerateContentProvider
 * in ai-service.ts) reinterprets as thinkingLevel "minimal" for that model only — the only Gemini
 * model with a 'minimal' thinking level. This is a third distinct meaning for the shared 'none'
 * member: OpenAI sends it literally, Anthropic omits output_config entirely, Gemini translates it
 * to the string "minimal" on the wire.
 */
const GOOGLE_STANDARD_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['low', 'medium', 'high'];
const GOOGLE_ECONOMY_REASONING_EFFORTS: readonly AiReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
];

/**
 * Moonshot (Kimi) has its own graded vocabulary per model, not a single uniform set: kimi-k3
 * (quality) only exposes low/high/max via `reasoning_effort` (no 'medium', thinking cannot be
 * disabled). kimi-k2.6 (balanced) exposes a binary thinking.type toggle, so the shared 'none'
 * union member is reinterpreted here as "thinking.type: disabled" and 'high' as "enabled" (see
 * MoonshotChatCompletionsProvider in ai-service.ts). kimi-k2.7-code (economy) cannot disable
 * thinking at all, so only 'none' is allowed and the adapter always sends a FIXED
 * thinking:{type:'enabled'} regardless of the resolved value — the FOURTH distinct
 * provider-specific meaning of the shared 'none' member (OpenAI: literal value, Anthropic: omit
 * output_config, Gemini: translate to "minimal", Moonshot economy: send-fixed-enabled).
 */
const MOONSHOT_QUALITY_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['low', 'high', 'max'];
const MOONSHOT_BALANCED_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['none', 'high'];
const MOONSHOT_ECONOMY_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['none'];

/**
 * xAI (Grok) and DeepSeek adapters (XaiChatCompletionsProvider/DeepseekChatCompletionsProvider in
 * ai-service.ts) send no caller-supplied reasoning/thinking parameter at all — every profile is
 * restricted to the single shared 'none' value, which here means "no such field exists on this
 * provider's wire format", a FIFTH distinct per-provider meaning of 'none' alongside OpenAI's
 * literal value, Anthropic's omit-output_config, Gemini's "minimal" translation, and Moonshot
 * economy's send-fixed-enabled.
 */
const XAI_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['none'];
const DEEPSEEK_REASONING_EFFORTS: readonly AiReasoningEffort[] = ['none'];

/**
 * Tool/provider capability routing is code-reviewed server policy. Client input may select neither
 * arbitrary provider IDs nor arbitrary tool names. A capability is available only when it is
 * present in this provider allowlist and the matching server adapter is bootstrapped.
 */
const AI_PROVIDER_CAPABILITY_POLICY: Record<AiProviderName, readonly AiProviderCapability[]> = {
  openai: ['text', 'code_interpreter', 'image_generation', 'mcp_tools'],
  // Anthropic integration is plain-text generation only for issue #340; no code-interpreter or
  // image-generation tool adapter exists for this provider yet.
  anthropic: ['text'],
  // Google/Gemini integration is plain-text generation only for issue #341; no code-interpreter
  // or image-generation tool adapter exists for this provider yet.
  google: ['text'],
  // Moonshot/Kimi integration is plain-text generation only for issue #342; no code-interpreter
  // or image-generation tool adapter exists for this provider yet.
  moonshot: ['text'],
  // xAI/Grok integration is plain-text generation only; no code-interpreter or
  // image-generation tool adapter exists for this provider.
  xai: ['text'],
  // DeepSeek integration is plain-text generation only; no code-interpreter or
  // image-generation tool adapter exists for this provider.
  deepseek: ['text'],
  // Bedrock integration is plain-text generation only (issue #320 stage-1 pilot); no
  // server-side tool adapter exists for this provider.
  bedrock: ['text'],
};

/**
 * Code-reviewed provider/model/reasoning policy.
 * Pricing metadata is derived from the same deterministic cost-guard function used by
 * AiFoundationService so Studio display and preflight/settlement cannot drift apart.
 */
const AI_RUNTIME_POLICY: Record<
  AiProviderName,
  Partial<Record<AiModelProfile, AiRuntimePolicyEntry>>
> = {
  openai: {
    quality: {
      provider: 'openai',
      modelProfile: 'quality',
      model: 'gpt-5.6-sol',
      supportedReasoningEfforts: OPENAI_REASONING_EFFORTS,
      pricing: openAiTokenPricing('gpt-5.6-sol', '2026-11-22T00:00:00.000Z'),
    },
    balanced: {
      provider: 'openai',
      modelProfile: 'balanced',
      model: 'gpt-5.6-terra',
      supportedReasoningEfforts: OPENAI_REASONING_EFFORTS,
      pricing: openAiTokenPricing('gpt-5.6-terra', null),
    },
    economy: {
      provider: 'openai',
      modelProfile: 'economy',
      model: 'gpt-5.6-luna',
      supportedReasoningEfforts: OPENAI_REASONING_EFFORTS,
      pricing: openAiTokenPricing('gpt-5.6-luna', null),
    },
  },
  anthropic: {
    quality: {
      provider: 'anthropic',
      modelProfile: 'quality',
      model: 'claude-opus-5',
      supportedReasoningEfforts: ANTHROPIC_FULL_REASONING_EFFORTS,
      pricing: anthropicTokenPricing('claude-opus-5', null),
    },
    balanced: {
      provider: 'anthropic',
      modelProfile: 'balanced',
      model: 'claude-sonnet-5',
      supportedReasoningEfforts: ANTHROPIC_FULL_REASONING_EFFORTS,
      pricing: anthropicTokenPricing('claude-sonnet-5', null),
    },
    economy: {
      provider: 'anthropic',
      modelProfile: 'economy',
      // Claude Haiku 4.5 does not support output_config.effort at all. supportedReasoningEfforts
      // is deliberately restricted to ['none'] here so the shared runtime policy validator
      // (resolveAiRuntimeSelection) rejects any other effort for this specific profile, and
      // 'none' is reinterpreted by the Anthropic adapter as "send no output_config field".
      model: 'claude-haiku-4-5-20251001',
      supportedReasoningEfforts: ANTHROPIC_NO_EFFORT_REASONING_EFFORTS,
      pricing: anthropicTokenPricing('claude-haiku-4-5-20251001', null),
    },
  },
  google: {
    quality: {
      provider: 'google',
      modelProfile: 'quality',
      model: 'gemini-3.8-flash',
      supportedReasoningEfforts: GOOGLE_STANDARD_REASONING_EFFORTS,
      pricing: googleTokenPricing('gemini-3.8-flash', null),
    },
    balanced: {
      provider: 'google',
      modelProfile: 'balanced',
      model: 'gemini-3.6-flash',
      supportedReasoningEfforts: GOOGLE_STANDARD_REASONING_EFFORTS,
      pricing: googleTokenPricing('gemini-3.6-flash', null),
    },
    economy: {
      provider: 'google',
      modelProfile: 'economy',
      // gemini-3.5-flash-lite is the only Gemini model supporting the 'minimal' thinking level,
      // which the shared 'none' reasoning effort union member is reinterpreted as for this
      // profile only (see GOOGLE_ECONOMY_REASONING_EFFORTS above).
      model: 'gemini-3.5-flash-lite',
      supportedReasoningEfforts: GOOGLE_ECONOMY_REASONING_EFFORTS,
      pricing: googleTokenPricing('gemini-3.5-flash-lite', null),
    },
  },
  moonshot: {
    quality: {
      provider: 'moonshot',
      modelProfile: 'quality',
      model: 'kimi-k3',
      supportedReasoningEfforts: MOONSHOT_QUALITY_REASONING_EFFORTS,
      pricing: moonshotTokenPricing('kimi-k3', null),
    },
    balanced: {
      provider: 'moonshot',
      modelProfile: 'balanced',
      model: 'kimi-k2.6',
      supportedReasoningEfforts: MOONSHOT_BALANCED_REASONING_EFFORTS,
      pricing: moonshotTokenPricing('kimi-k2.6', null),
    },
    economy: {
      provider: 'moonshot',
      modelProfile: 'economy',
      // kimi-k2.7-code is a code-specialized model reused for economy since no general-purpose
      // cheap Kimi model currently exists (same documented compromise as Google's quality/
      // balanced pricing-parity note above). Thinking is always enabled and cannot be disabled,
      // so supportedReasoningEfforts is restricted to ['none'] (see
      // MOONSHOT_ECONOMY_REASONING_EFFORTS above).
      model: 'kimi-k2.7-code',
      supportedReasoningEfforts: MOONSHOT_ECONOMY_REASONING_EFFORTS,
      pricing: moonshotTokenPricing('kimi-k2.7-code', null),
    },
  },
  xai: {
    quality: {
      provider: 'xai',
      modelProfile: 'quality',
      model: 'grok-4.7',
      supportedReasoningEfforts: XAI_REASONING_EFFORTS,
      pricing: xaiTokenPricing('grok-4.7', null),
    },
    balanced: {
      provider: 'xai',
      modelProfile: 'balanced',
      model: 'grok-4.5',
      supportedReasoningEfforts: XAI_REASONING_EFFORTS,
      pricing: xaiTokenPricing('grok-4.5', null),
    },
    economy: {
      provider: 'xai',
      modelProfile: 'economy',
      model: 'grok-4.3',
      supportedReasoningEfforts: XAI_REASONING_EFFORTS,
      pricing: xaiTokenPricing('grok-4.3', null),
    },
  },
  deepseek: {
    quality: {
      provider: 'deepseek',
      modelProfile: 'quality',
      model: 'deepseek-v4-pro',
      supportedReasoningEfforts: DEEPSEEK_REASONING_EFFORTS,
      // deepseek-v4-pro pricing is unconfirmed (see DEEPSEEK_STANDARD_PRICING in ai-service.ts);
      // review date flags this for re-verification against api-docs.deepseek.com.
      pricing: deepseekTokenPricing('deepseek-v4-pro', '2026-11-01T00:00:00.000Z'),
    },
    balanced: {
      provider: 'deepseek',
      modelProfile: 'balanced',
      model: 'deepseek-v4-flash',
      supportedReasoningEfforts: DEEPSEEK_REASONING_EFFORTS,
      pricing: deepseekTokenPricing('deepseek-v4-flash', null),
    },
    economy: {
      provider: 'deepseek',
      modelProfile: 'economy',
      // No general-purpose cheap DeepSeek model distinct from v4-flash was confirmed at
      // implementation time; economy reuses the same model as balanced (same documented
      // compromise as Google/Moonshot's quality/balanced and economy notes above).
      model: 'deepseek-v4-flash',
      supportedReasoningEfforts: DEEPSEEK_REASONING_EFFORTS,
      pricing: deepseekTokenPricing('deepseek-v4-flash', null),
    },
  },
  bedrock: {
    // Stage-1 pilot (issue #320): only the balanced profile is registered. quality / economy
    // have no entry, so resolveAiRuntimeSelection rejects them as unsupported_combination
    // instead of substituting another model. The wire model is the JP inference profile ID
    // for Claude Sonnet 4.6, the pilot's lead model (Sonnet 5's Global profile stays in the
    // ai-service allowlist/pricing but is not the runtime resolution target while its
    // InvokeModel path returns 403 on the AWS account side); reasoning efforts mirror the
    // Anthropic API's full-effort entries because Bedrock serves Sonnet 4.6 with the same
    // output_config.effort vocabulary.
    balanced: {
      provider: 'bedrock',
      modelProfile: 'balanced',
      model: 'jp.anthropic.claude-sonnet-4-6',
      supportedReasoningEfforts: ANTHROPIC_FULL_REASONING_EFFORTS,
      pricing: bedrockTokenPricing('jp.anthropic.claude-sonnet-4-6', null),
    },
  },
};

export const AI_RUNTIME_SAFE_DEFAULT: AiRuntimeStoredValue = {
  provider: 'openai',
  modelProfile: 'balanced',
  reasoningEffort: 'low',
  timezone: AI_DEFAULTS.timezone,
};

export interface AiRuntimeSelectionOverride {
  provider: AiProviderName;
  modelProfile: AiModelProfile;
}

/**
 * Per-request self-service override of provider/modelProfile (e.g. from `/ai model`), layered on
 * top of the console/env-resolved base selection. reasoningEffort and timezone always come from
 * the base selection; if the base reasoningEffort isn't supported by the override's model, the
 * override model's first supported effort is used instead rather than failing the request closed.
 */
export function applyAiRuntimeSelectionOverride(
  base: AiRuntimeSelection,
  override: AiRuntimeSelectionOverride | undefined,
): AiRuntimeSelection {
  if (!override) return base;
  const entry = getAiRuntimePolicyEntry(override.provider, override.modelProfile);
  const reasoningEffort = entry.supportedReasoningEfforts.includes(base.reasoningEffort)
    ? base.reasoningEffort
    : entry.supportedReasoningEfforts[0]!;
  return resolveAiRuntimeSelection({
    provider: override.provider,
    modelProfile: override.modelProfile,
    reasoningEffort,
    timezone: base.timezone,
  });
}

export function resolveAiRuntimeSelection(value: AiRuntimeStoredValue): AiRuntimeSelection {
  if (!isAiProvider(value.provider)) throw new AiRuntimePolicyError('invalid_provider');
  if (!isAiModelProfile(value.modelProfile)) {
    throw new AiRuntimePolicyError('invalid_model_profile');
  }
  if (!isAiReasoningEffort(value.reasoningEffort)) {
    throw new AiRuntimePolicyError('invalid_reasoning_effort');
  }
  if (typeof value.timezone !== 'string' || !isValidIanaTimezone(value.timezone)) {
    throw new AiRuntimePolicyError('invalid_timezone');
  }

  const entry = AI_RUNTIME_POLICY[value.provider][value.modelProfile];
  // A provider/profile pair with no registered policy entry (e.g. bedrock quality/economy
  // during the stage-1 pilot) is an unsupported combination, never a silent substitution.
  if (!entry || !entry.supportedReasoningEfforts.includes(value.reasoningEffort)) {
    throw new AiRuntimePolicyError('unsupported_combination');
  }

  return {
    provider: entry.provider,
    modelProfile: entry.modelProfile,
    model: entry.model,
    reasoningEffort: value.reasoningEffort,
    pricing: entry.pricing,
    timezone: value.timezone,
  };
}

export function parseAiRuntimeStoredValue(value: unknown): AiRuntimeStoredValue {
  if (!isRecord(value)) throw new AiRuntimePolicyError('invalid_shape');
  const keys = Object.keys(value);
  // timezoneはこの後に追加したフィールドなので、既存保存済みの3フィールド値(provider/
  // modelProfile/reasoningEffortのみ)も後方互換で受け付け、その場合はsafe defaultへ
  // fallbackする。timezoneキーが存在する場合は依然として厳格に検証する。
  const hasTimezone = keys.includes('timezone');
  if (
    keys.length !== (hasTimezone ? 4 : 3) ||
    !keys.includes('provider') ||
    !keys.includes('modelProfile') ||
    !keys.includes('reasoningEffort')
  ) {
    throw new AiRuntimePolicyError('invalid_shape');
  }

  const provider = value['provider'];
  const modelProfile = value['modelProfile'];
  const reasoningEffort = value['reasoningEffort'];
  const timezone = hasTimezone ? value['timezone'] : AI_RUNTIME_SAFE_DEFAULT.timezone;
  if (typeof provider !== 'string' || !isAiProvider(provider)) {
    throw new AiRuntimePolicyError('invalid_provider');
  }
  if (typeof modelProfile !== 'string' || !isAiModelProfile(modelProfile)) {
    throw new AiRuntimePolicyError('invalid_model_profile');
  }
  if (typeof reasoningEffort !== 'string' || !isAiReasoningEffort(reasoningEffort)) {
    throw new AiRuntimePolicyError('invalid_reasoning_effort');
  }
  if (typeof timezone !== 'string' || !isValidIanaTimezone(timezone)) {
    throw new AiRuntimePolicyError('invalid_timezone');
  }

  const parsed = { provider, modelProfile, reasoningEffort, timezone };
  resolveAiRuntimeSelection(parsed);
  return parsed;
}

export function resolveAiRuntimeEnvDefault(
  env: Record<string, string | undefined> = process.env,
): AiRuntimeStoredValue {
  const provider = normalizeOrDefault(env['HERTA_AI_PROVIDER'], AI_RUNTIME_SAFE_DEFAULT.provider);
  const modelProfile = normalizeOrDefault(
    env['HERTA_AI_MODEL_PROFILE'],
    AI_RUNTIME_SAFE_DEFAULT.modelProfile,
  );
  const reasoningEffort = normalizeOrDefault(
    env['HERTA_AI_REASONING_EFFORT'],
    AI_RUNTIME_SAFE_DEFAULT.reasoningEffort,
  );
  // IANA timezone identifiers are case-sensitive (e.g. "Asia/Tokyo"); never lowercase them.
  const timezone = env['HERTA_AI_TIMEZONE']?.trim() || AI_RUNTIME_SAFE_DEFAULT.timezone;

  const parsed = parseAiRuntimeStoredValue({ provider, modelProfile, reasoningEffort, timezone });
  resolveAiRuntimeSelection(parsed);
  return parsed;
}

export function getAiRuntimePolicyMetadata() {
  return AI_SUPPORTED_PROVIDERS.map((provider) => ({
    provider,
    capabilities: [...AI_PROVIDER_CAPABILITY_POLICY[provider]],
    // Profiles with no registered policy entry (e.g. bedrock quality/economy during the
    // stage-1 pilot) are omitted: they are not selectable, so they are not displayed either.
    profiles: AI_MODEL_PROFILES.flatMap((modelProfile) => {
      const entry = AI_RUNTIME_POLICY[provider][modelProfile];
      if (!entry) return [];
      return [
        {
          modelProfile,
          model: entry.model,
          supportedReasoningEfforts: [...entry.supportedReasoningEfforts],
          pricing: { ...entry.pricing },
        },
      ];
    }),
  }));
}

export function getAiProviderCapabilities(
  provider: AiProviderName,
): readonly AiProviderCapability[] {
  return AI_PROVIDER_CAPABILITY_POLICY[provider];
}

export function isAiProviderCapabilityEnabled(
  provider: AiProviderName,
  capability: AiProviderCapability,
): boolean {
  return AI_PROVIDER_CAPABILITY_POLICY[provider].includes(capability);
}

export function getAiRuntimePolicyEntry(
  provider: AiProviderName,
  modelProfile: AiModelProfile,
): AiRuntimePolicyEntry {
  const entry = AI_RUNTIME_POLICY[provider][modelProfile];
  if (!entry) throw new AiRuntimePolicyError('unsupported_combination');
  return entry;
}

export function getOpenAiRuntimePolicyEntryByModel(model: AiOpenAiModel): AiRuntimePolicyEntry {
  for (const modelProfile of AI_MODEL_PROFILES) {
    const entry = AI_RUNTIME_POLICY.openai[modelProfile];
    if (entry && entry.model === model) return entry;
  }
  throw new AiRuntimePolicyError('invalid_model_profile');
}

export function isAiProvider(value: string): value is AiProviderName {
  return (AI_SUPPORTED_PROVIDERS as readonly string[]).includes(value);
}

export function isAiModelProfile(value: string): value is AiModelProfile {
  return (AI_MODEL_PROFILES as readonly string[]).includes(value);
}

export function isAiOpenAiModel(value: string): value is AiOpenAiModel {
  return (AI_OPENAI_MODELS as readonly string[]).includes(value);
}

export function isAiAnthropicModel(value: string): value is AiAnthropicModel {
  return (AI_ANTHROPIC_MODELS as readonly string[]).includes(value);
}

export function isAiGoogleModel(value: string): value is AiGoogleModel {
  return (AI_GOOGLE_MODELS as readonly string[]).includes(value);
}

export function isAiMoonshotModel(value: string): value is AiMoonshotModel {
  return (AI_MOONSHOT_MODELS as readonly string[]).includes(value);
}

export function isAiXaiModel(value: string): value is AiXaiModel {
  return (AI_XAI_MODELS as readonly string[]).includes(value);
}

export function isAiDeepseekModel(value: string): value is AiDeepseekModel {
  return (AI_DEEPSEEK_MODELS as readonly string[]).includes(value);
}

export function isAiBedrockModel(value: string): value is AiBedrockModel {
  return (AI_BEDROCK_MODELS as readonly string[]).includes(value);
}

export function isAiReasoningEffort(value: string): value is AiReasoningEffort {
  return (AI_REASONING_EFFORTS as readonly string[]).includes(value);
}

function openAiTokenPricing(model: AiOpenAiModel, reviewAfterIso: string | null): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateOpenAiCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateOpenAiCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function anthropicTokenPricing(
  model: AiAnthropicModel,
  reviewAfterIso: string | null,
): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateAnthropicCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateAnthropicCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function googleTokenPricing(model: AiGoogleModel, reviewAfterIso: string | null): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateGoogleCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateGoogleCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function moonshotTokenPricing(
  model: AiMoonshotModel,
  reviewAfterIso: string | null,
): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateMoonshotCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateMoonshotCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function xaiTokenPricing(model: AiXaiModel, reviewAfterIso: string | null): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateXaiCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateXaiCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function deepseekTokenPricing(
  model: AiDeepseekModel,
  reviewAfterIso: string | null,
): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateDeepseekCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateDeepseekCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function bedrockTokenPricing(model: AiBedrockModel, reviewAfterIso: string | null): AiTokenPricing {
  return {
    inputUsdPerMillion: estimateBedrockCostMicroUsd(model, 1_000_000, 0) / 1_000_000,
    outputUsdPerMillion: estimateBedrockCostMicroUsd(model, 0, 1_000_000) / 1_000_000,
    reviewAfterIso,
  };
}

function normalizeOrDefault(value: string | undefined, fallback: string): string {
  const normalized = value?.trim().toLowerCase();
  return normalized || fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
