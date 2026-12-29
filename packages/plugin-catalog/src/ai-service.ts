import { createHash, randomUUID } from 'node:crypto';

export const AI_SUPPORTED_PROVIDERS = [
  'openai',
  'anthropic',
  'google',
  'moonshot',
  'xai',
  'deepseek',
  'bedrock',
] as const;
export const AI_MODEL_PROFILES = ['quality', 'balanced', 'economy'] as const;
export const AI_OPENAI_MODELS = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'] as const;
export const AI_ANTHROPIC_MODELS = [
  'claude-opus-5',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001',
] as const;
export const AI_GOOGLE_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
] as const;
export const AI_MOONSHOT_MODELS = ['kimi-k3', 'kimi-k2.6', 'kimi-k2.7-code'] as const;
export const AI_XAI_MODELS = ['grok-4.7', 'grok-4.5', 'grok-4.3'] as const;
export const AI_DEEPSEEK_MODELS = ['deepseek-v4-pro', 'deepseek-v4-flash'] as const;
/**
 * Bedrock model IDs are inference profile IDs, not bare model names. The pilot registers two
 * Sonnet profiles: the Global inference profile for Claude Sonnet 5 (no JP profile exists for
 * Sonnet 5 / Opus 5) and the JP inference profile for Claude Sonnet 4.6, which is the pilot's
 * lead model (see MODEL_BY_PROFILE below). The profile ID is what InvokeModel takes in the URL
 * path and what cost guards key on, so it is the allowlist value here, distinct from the
 * Anthropic API's bare model names such as 'claude-sonnet-5'.
 */
export const AI_BEDROCK_MODELS = [
  'global.anthropic.claude-sonnet-5',
  'jp.anthropic.claude-sonnet-4-6',
] as const;

export type AiProviderName = (typeof AI_SUPPORTED_PROVIDERS)[number];
export type AiModelProfile = (typeof AI_MODEL_PROFILES)[number];
export type AiOpenAiModel = (typeof AI_OPENAI_MODELS)[number];
export type AiAnthropicModel = (typeof AI_ANTHROPIC_MODELS)[number];
export type AiGoogleModel = (typeof AI_GOOGLE_MODELS)[number];
export type AiMoonshotModel = (typeof AI_MOONSHOT_MODELS)[number];
export type AiXaiModel = (typeof AI_XAI_MODELS)[number];
export type AiDeepseekModel = (typeof AI_DEEPSEEK_MODELS)[number];
export type AiBedrockModel = (typeof AI_BEDROCK_MODELS)[number];
export type AiModel =
  | AiOpenAiModel
  | AiAnthropicModel
  | AiGoogleModel
  | AiMoonshotModel
  | AiXaiModel
  | AiDeepseekModel
  | AiBedrockModel;

export type AiFailureCategory =
  | 'disabled'
  | 'unauthorized'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'invalid_input'
  | 'timeout'
  | 'provider_unavailable'
  | 'provider_rejected'
  | 'malformed_response'
  | 'output_too_large'
  | 'internal_error';

export type AiResultCategory = 'success' | 'rejected' | 'failed';

/**
 * Provider/profile -> model resolution is a code-reviewed server allowlist. Client input never
 * selects a model directly; it only selects a provider + profile, which resolves through this
 * map (or the explicit HERTA_AI_MODEL override, itself still validated against the resolved
 * provider's model allowlist below).
 */
const MODEL_BY_PROFILE: Record<AiProviderName, Partial<Record<AiModelProfile, AiModel>>> = {
  openai: {
    quality: 'gpt-5.6-sol',
    balanced: 'gpt-5.6-terra',
    economy: 'gpt-5.6-luna',
  },
  anthropic: {
    quality: 'claude-opus-5',
    balanced: 'claude-sonnet-5',
    economy: 'claude-haiku-4-5-20251001',
  },
  google: {
    // No GA Pro-class Gemini 3.x model exists yet (gemini-3.1-pro-preview is still Preview).
    // Following the same "never hardcode a preview model into a production allowlist"
    // principle used for OpenAI's GPT-6/Astra, quality/balanced map to the two GA Flash-tier
    // models until Google ships a GA Pro-class model. See GOOGLE_STANDARD_PRICING below: this
    // means quality and balanced currently carry identical per-token pricing.
    quality: 'gemini-3.8-flash',
    balanced: 'gemini-3.6-flash',
    economy: 'gemini-3.5-flash-lite',
  },
  moonshot: {
    // No general-purpose "lite" Kimi model exists yet; the two cheaper models
    // (kimi-k2.7-code / kimi-k2.7-code-highspeed) are code-specialized, not general chat models.
    // economy reuses the cheaper of the two (plain kimi-k2.7-code) as a documented compromise,
    // same spirit as Google's quality/balanced pricing-parity note above. Revisit if/when
    // Moonshot ships a general-purpose lite model.
    quality: 'kimi-k3',
    balanced: 'kimi-k2.6',
    economy: 'kimi-k2.7-code',
  },
  xai: {
    quality: 'grok-4.7',
    balanced: 'grok-4.5',
    // grok-4.1-fast (grok-4-1-fast-reasoning/non-reasoning) was retired by xAI on 2026-05-15
    // and redirects to grok-4.3; use grok-4.3 directly rather than a retired slug. No cheaper
    // general-purpose Grok tier was confirmed at implementation time.
    economy: 'grok-4.3',
  },
  deepseek: {
    quality: 'deepseek-v4-pro',
    // No general-purpose "lite" DeepSeek model distinct from v4-flash was confirmed at
    // implementation time; economy reuses the same cheap model as balanced, same documented
    // compromise as Google/Moonshot's quality/balanced and economy notes above.
    balanced: 'deepseek-v4-flash',
    economy: 'deepseek-v4-flash',
  },
  bedrock: {
    // Bedrock pilot (issue #320, stage 1): only the balanced profile is registered. quality /
    // economy stay unregistered on purpose — resolving them for this provider fails the
    // allowlist validation in resolveAiFoundationConfig instead of silently substituting a
    // different model. Registering further profiles is a separate, reviewed step.
    // The balanced profile resolves to Claude Sonnet 4.6 (JP profile), the pilot's lead model:
    // Sonnet 5's InvokeModel path is currently rejected with 403 on the AWS account side even
    // though its agreement and availability are fully AVAILABLE (AWS Sales inquiry pending),
    // while Sonnet 4.6 (JP) has a proven live-call record on the development platform. Sonnet 5
    // stays in AI_BEDROCK_MODELS and in the pricing table below, so it remains selectable via
    // an explicit HERTA_AI_MODEL override once the account-side block clears.
    balanced: 'jp.anthropic.claude-sonnet-4-6',
  },
};

/**
 * OpenAI standard short-context pricing (USD / 1M tokens) captured for deterministic cost guards.
 * This is intentionally code-reviewed rather than fetched at runtime. When prices change,
 * update these values and docs in the same PR.
 */
const OPENAI_STANDARD_PRICING: Record<
  AiOpenAiModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'gpt-5.6-sol': { inputUsdPerMillion: 4, outputUsdPerMillion: 20 },
  'gpt-5.6-terra': { inputUsdPerMillion: 2, outputUsdPerMillion: 12 },
  'gpt-5.6-luna': { inputUsdPerMillion: 0.2, outputUsdPerMillion: 1.2 },
};

/** OpenAI guarantees the current Sol promotional price at least through 2026-11-21. */
const OPENAI_SOL_PROMOTIONAL_PRICING_REVIEW_AFTER_MS = Date.parse('2026-11-22T00:00:00.000Z');

/**
 * Anthropic standard pricing (USD / 1M tokens) captured for deterministic cost guards, same
 * code-reviewed convention as OPENAI_STANDARD_PRICING above.
 */
const ANTHROPIC_STANDARD_PRICING: Record<
  AiAnthropicModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'claude-opus-5': { inputUsdPerMillion: 5, outputUsdPerMillion: 25 },
  'claude-sonnet-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10 },
  'claude-haiku-4-5-20251001': { inputUsdPerMillion: 1, outputUsdPerMillion: 5 },
};

/**
 * Google Gemini standard pricing (USD / 1M tokens) captured for deterministic cost guards, same
 * code-reviewed convention as OPENAI_STANDARD_PRICING/ANTHROPIC_STANDARD_PRICING above. Output
 * pricing includes thinking tokens (Google bills thinking tokens at the output rate).
 */
const GOOGLE_STANDARD_PRICING: Record<
  AiGoogleModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'gemini-3.8-flash': { inputUsdPerMillion: 0.75, outputUsdPerMillion: 3.75 },
  'gemini-3.6-flash': { inputUsdPerMillion: 0.75, outputUsdPerMillion: 3.75 },
  'gemini-3.5-flash-lite': { inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5 },
};

/**
 * Moonshot AI (Kimi) standard pricing (USD / 1M tokens), same code-reviewed convention as the
 * other *_STANDARD_PRICING tables above. Verified against current (non-deprecated) platform.moonshot.ai
 * pricing at implementation time; kimi-k2 / kimi-k2.5 / moonshot-v1-* are deprecated and must never
 * be added here.
 */
const MOONSHOT_STANDARD_PRICING: Record<
  AiMoonshotModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'kimi-k3': { inputUsdPerMillion: 3, outputUsdPerMillion: 15 },
  'kimi-k2.6': { inputUsdPerMillion: 0.95, outputUsdPerMillion: 4 },
  'kimi-k2.7-code': { inputUsdPerMillion: 0.95, outputUsdPerMillion: 4 },
};

/**
 * xAI (Grok) standard pricing (USD / 1M tokens), same code-reviewed convention as the other
 * *_STANDARD_PRICING tables above. Sourced from third-party aggregators at implementation time
 * (no official docs.x.ai page was reachable); treat as an estimate and re-verify against
 * docs.x.ai before relying on it for billing-critical decisions.
 */
const XAI_STANDARD_PRICING: Record<
  AiXaiModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'grok-4.7': { inputUsdPerMillion: 2, outputUsdPerMillion: 6 },
  'grok-4.5': { inputUsdPerMillion: 2, outputUsdPerMillion: 6 },
  'grok-4.3': { inputUsdPerMillion: 1.25, outputUsdPerMillion: 2.5 },
};

/**
 * DeepSeek standard pricing (USD / 1M tokens), same code-reviewed convention as the other
 * *_STANDARD_PRICING tables above. deepseek-v4-flash pricing was corroborated across multiple
 * sources at implementation time; deepseek-v4-pro pricing is UNCONFIRMED (sources ranged from
 * $0.30/$0.50 to $1.74/$3.48 per 1M tokens) — re-verify against api-docs.deepseek.com before
 * relying on this for billing-critical decisions.
 */
const DEEPSEEK_STANDARD_PRICING: Record<
  AiDeepseekModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'deepseek-v4-pro': { inputUsdPerMillion: 1.74, outputUsdPerMillion: 3.48 },
  'deepseek-v4-flash': { inputUsdPerMillion: 0.14, outputUsdPerMillion: 0.28 },
};

/**
 * Amazon Bedrock pricing (USD / 1M tokens), same code-reviewed convention as the other
 * *_STANDARD_PRICING tables above. Claude Sonnet 5 Global pricing was confirmed against AWS's
 * primary pricing data in ivrm-platform PR #322 (which registered the same $2.00 / $10.00
 * values in the development platform's Bedrock price catalog). Claude Sonnet 4.6 JP (Geo)
 * pricing is $3.30 / $16.50, the same values as the development platform catalog's
 * sonnet_4_6_jp_price() (the JP Geo price, distinct from Sonnet 4.6's Global price). Bedrock
 * is a separate provider entry from the Anthropic API above even though the underlying models
 * overlap: the billing source (AWS) and the preflight pricing source must stay distinct.
 */
const BEDROCK_STANDARD_PRICING: Record<
  AiBedrockModel,
  { inputUsdPerMillion: number; outputUsdPerMillion: number }
> = {
  'global.anthropic.claude-sonnet-5': { inputUsdPerMillion: 2, outputUsdPerMillion: 10 },
  'jp.anthropic.claude-sonnet-4-6': { inputUsdPerMillion: 3.3, outputUsdPerMillion: 16.5 },
};

export const AI_DEFAULTS = {
  enabled: false,
  killSwitch: false,
  provider: 'openai' as AiProviderName,
  modelProfile: 'balanced' as AiModelProfile,
  maxInputChars: 8_000,
  maxInputBytes: 24_000,
  maxOutputTokens: 800,
  maxOutputChars: 6_000,
  timezone: 'Asia/Tokyo',
  timeoutMs: 30_000,
  providerResponseMaxBytes: 512 * 1024,
  userRateLimit: 6,
  guildRateLimit: 30,
  rateWindowMs: 60_000,
  guildQuotaMicroUsd: 1_000_000,
  quotaWindowMs: 24 * 60 * 60 * 1_000,
  globalConcurrency: 4,
  perRequestCostLimitMicroUsd: 120_000,
} as const;

export interface AiFoundationConfig {
  enabled: boolean;
  killSwitch: boolean;
  provider: AiProviderName;
  modelProfile: AiModelProfile;
  model: AiModel;
  maxInputChars: number;
  maxInputBytes: number;
  maxOutputTokens: number;
  maxOutputChars: number;
  /** IANA timezone used to tell the model today's actual date. Default: Asia/Tokyo (JST). */
  timezone: string;
  timeoutMs: number;
  providerResponseMaxBytes: number;
  userRateLimit: number;
  guildRateLimit: number;
  rateWindowMs: number;
  guildQuotaMicroUsd: number;
  quotaWindowMs: number;
  globalConcurrency: number;
  perRequestCostLimitMicroUsd: number;
}

export type AiConfigurationErrorCode = 'invalid_provider' | 'invalid_model' | 'invalid_value';

export class AiConfigurationError extends Error {
  readonly code: AiConfigurationErrorCode;

  constructor(code: AiConfigurationErrorCode, field: string) {
    super(`AI configuration is invalid: ${field}`);
    this.name = 'AiConfigurationError';
    this.code = code;
  }
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

const WEB_SEARCH_MICRO_USD = 10_000;
const WEB_SEARCH_RATE_LIMIT = 5;
const WEB_SEARCH_WINDOW_MS = 10 * 60_000;

export interface AiCitation {
  url: string;
  title: string;
}

export interface AiProviderResult {
  citations?: AiCitation[];
  webSearchCalls?: number;
  text: string;
  usage: AiUsage;
}

export interface AiProviderRequest {
  webSearchEnabled?: boolean;
  requestId: string;
  model: AiModel;
  input: string;
  maxOutputTokens: number;
  timeoutMs: number;
  maxResponseBytes: number;
}

export interface AiGenerationProvider {
  generate(request: AiProviderRequest): Promise<AiProviderResult>;
}

export interface AiRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

export interface AiQuotaReservationResult {
  allowed: boolean;
  retryAfterMs: number;
}

/**
 * Production implementation must be shared across replicas. RedisAiGuardStore is the
 * production adapter; tests may inject deterministic in-memory fakes.
 */
export interface AiGuardStore {
  consumeRateLimit(key: string, limit: number, windowMs: number): Promise<AiRateLimitResult>;
  reserveGuildQuota(
    guildKey: string,
    requestId: string,
    amountMicroUsd: number,
    limitMicroUsd: number,
    windowMs: number,
  ): Promise<AiQuotaReservationResult>;
  settleGuildQuota(guildKey: string, requestId: string, actualMicroUsd: number): Promise<number>;
  acquireConcurrency(requestId: string, limit: number, leaseMs: number): Promise<boolean>;
  releaseConcurrency(requestId: string): Promise<void>;
}

export interface AiGenerationRequest {
  webSearchEnabled?: boolean;
  feature: string;
  input: string;
  guildId: string;
  /** Guild-bound runtime scope. A mismatch is rejected before any provider call. */
  scopeGuildId: string;
  userId: string;
  authorized: boolean;
  pluginEnabled: boolean;
  guildOptIn: boolean;
}

export interface AiGenerationResponse {
  citations?: AiCitation[];
  requestId: string;
  provider: AiProviderName;
  model: AiModel;
  text: string;
  usage: AiUsage;
  estimatedCost: number;
}

export interface AiTelemetryEvent {
  requestId: string;
  feature: string;
  /** Raw Discord Guild ID for per-Guild usage analytics, same precedent as command_execution_events. */
  guildId: string;
  provider: AiProviderName;
  model: AiModel;
  modelProfile: AiModelProfile;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCost: number;
  resultCategory: AiResultCategory;
  errorCategory: AiFailureCategory | null;
}

export type AiTelemetrySink = (event: AiTelemetryEvent) => void | Promise<void>;

const USER_MESSAGES: Record<AiFailureCategory, string> = {
  disabled: 'AI機能は現在利用できません。',
  unauthorized: 'このAI機能を利用する権限がありません。',
  rate_limited: 'AI機能の利用が集中しています。時間をおいて再度お試しください。',
  quota_exceeded: 'このサーバーのAI利用上限に達しました。',
  invalid_input: '入力内容を確認してください。',
  timeout: 'AIの応答がタイムアウトしました。',
  provider_unavailable: 'AIサービスへ一時的に接続できません。',
  provider_rejected: 'AIサービスがリクエストを受け付けませんでした。',
  malformed_response: 'AIサービスから正常な応答を取得できませんでした。',
  output_too_large: 'AIの応答が許容サイズを超えました。',
  internal_error: 'AI機能の処理中にエラーが発生しました。',
};

export class AiFoundationError extends Error {
  readonly category: AiFailureCategory;
  readonly userMessage: string;
  readonly retryAfterMs: number | undefined;
  /**
   * providerへのリクエストが送信された可能性があるエラーか(=実コストが発生した可能性がある)。
   * 既定はtrue(安全側): provider実装(6プロバイダ共通)内で発生するエラー(timeout・
   * provider_unavailable・provider_rejected・malformed_response等)は、dispatchedを明示的に
   * falseへ設定していないため、既定のtrueのまま扱われる。一部のカテゴリ(特に'quota_exceeded')
   * はAiFoundationService.generate()内でprovider呼び出しの前後どちらでも発生しうるため、
   * カテゴリ名だけでは判別できない。provider呼び出しに到達する前に確実に失敗すると断定できる
   * 箇所(kill-switch・認可・rate limit・事前quotaチェック)でのみ、呼び出し元
   * (AiFoundationService.generate())が明示的にdispatched:falseを設定する。
   */
  readonly dispatched: boolean;

  constructor(
    category: AiFailureCategory,
    options: { retryAfterMs?: number; dispatched?: boolean; webSearchFailed?: boolean } = {},
  ) {
    super(`AI request failed: ${category}`);
    this.name = 'AiFoundationError';
    this.category = category;
    this.userMessage = options.webSearchFailed
      ? 'Web検索で現在は確認できません。'
      : USER_MESSAGES[category];
    this.retryAfterMs = options.retryAfterMs;
    this.dispatched = options.dispatched ?? true;
  }
}

export function toSafeAiFoundationError(error: unknown): AiFoundationError {
  return error instanceof AiFoundationError ? error : new AiFoundationError('internal_error');
}

/**
 * Guild単位の月次累積AI予算上限(USD)。既存のguildQuotaMicroUsd(短期バーストガード、
 * デフォルト24時間窓)とは別軸の、より長期(暦月)の累積コスト上限(Issue #519)。
 * 0(未設定)は上限なしを意味し、既存デプロイのデフォルト挙動を変えない。実際のenforcement
 * は呼び出し側(apps/bot)が`@herta/db`のgetGuildMonthlyAiSpendUsdと組み合わせて行う
 * (AiFoundationServiceはDBアクセスを持たないため、ここでは値の解決のみ提供する)。
 */
export function resolveAiGuildMonthlyBudgetUsd(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env['HERTA_AI_GUILD_MONTHLY_BUDGET_USD']?.trim();
  if (!raw) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new AiConfigurationError('invalid_value', 'HERTA_AI_GUILD_MONTHLY_BUDGET_USD');
  }
  return value;
}

export function resolveAiFoundationConfig(
  env: Record<string, string | undefined> = process.env,
): AiFoundationConfig {
  const providerValue = (env['HERTA_AI_PROVIDER']?.trim().toLowerCase() ||
    AI_DEFAULTS.provider) as string;
  if (!isAiProvider(providerValue))
    throw new AiConfigurationError('invalid_provider', 'HERTA_AI_PROVIDER');

  const profileValue = (env['HERTA_AI_MODEL_PROFILE']?.trim().toLowerCase() ||
    AI_DEFAULTS.modelProfile) as string;
  if (!isAiModelProfile(profileValue)) {
    throw new AiConfigurationError('invalid_model', 'HERTA_AI_MODEL_PROFILE');
  }

  const configuredModel = env['HERTA_AI_MODEL']?.trim();
  const modelValue = configuredModel || MODEL_BY_PROFILE[providerValue][profileValue];
  // A provider/profile pair with no registered allowlist entry (e.g. bedrock quality/economy
  // during the stage-1 pilot) resolves to no model and is rejected here rather than falling
  // back to another provider's model.
  if (!modelValue || !isAiModelForProvider(providerValue, modelValue)) {
    throw new AiConfigurationError('invalid_model', 'HERTA_AI_MODEL');
  }

  const timezoneValue = env['HERTA_AI_TIMEZONE']?.trim() || AI_DEFAULTS.timezone;
  if (!isValidIanaTimezone(timezoneValue)) {
    throw new AiConfigurationError('invalid_value', 'HERTA_AI_TIMEZONE');
  }

  return {
    enabled: envFlag(env['HERTA_AI_ENABLED'], AI_DEFAULTS.enabled),
    killSwitch: envFlag(env['HERTA_AI_KILL_SWITCH'], AI_DEFAULTS.killSwitch),
    provider: providerValue,
    modelProfile: profileValue,
    model: modelValue,
    maxInputChars: boundedInteger(
      env,
      'HERTA_AI_MAX_INPUT_CHARS',
      AI_DEFAULTS.maxInputChars,
      1,
      16_000,
    ),
    maxInputBytes: boundedInteger(
      env,
      'HERTA_AI_MAX_INPUT_BYTES',
      AI_DEFAULTS.maxInputBytes,
      1,
      64_000,
    ),
    maxOutputTokens: boundedInteger(
      env,
      'HERTA_AI_MAX_OUTPUT_TOKENS',
      AI_DEFAULTS.maxOutputTokens,
      1,
      2_048,
    ),
    maxOutputChars: boundedInteger(
      env,
      'HERTA_AI_MAX_OUTPUT_CHARS',
      AI_DEFAULTS.maxOutputChars,
      1,
      12_000,
    ),
    timezone: timezoneValue,
    timeoutMs: boundedInteger(env, 'HERTA_AI_TIMEOUT_MS', AI_DEFAULTS.timeoutMs, 1_000, 30_000),
    providerResponseMaxBytes: boundedInteger(
      env,
      'HERTA_AI_PROVIDER_RESPONSE_MAX_BYTES',
      AI_DEFAULTS.providerResponseMaxBytes,
      16 * 1024,
      2 * 1024 * 1024,
    ),
    userRateLimit: boundedInteger(
      env,
      'HERTA_AI_USER_RATE_LIMIT',
      AI_DEFAULTS.userRateLimit,
      1,
      120,
    ),
    guildRateLimit: boundedInteger(
      env,
      'HERTA_AI_GUILD_RATE_LIMIT',
      AI_DEFAULTS.guildRateLimit,
      1,
      600,
    ),
    rateWindowMs: boundedInteger(
      env,
      'HERTA_AI_RATE_WINDOW_MS',
      AI_DEFAULTS.rateWindowMs,
      1_000,
      60 * 60 * 1_000,
    ),
    guildQuotaMicroUsd: boundedInteger(
      env,
      'HERTA_AI_GUILD_QUOTA_MICRO_USD',
      AI_DEFAULTS.guildQuotaMicroUsd,
      1_000,
      100_000_000,
    ),
    quotaWindowMs: boundedInteger(
      env,
      'HERTA_AI_QUOTA_WINDOW_MS',
      AI_DEFAULTS.quotaWindowMs,
      60_000,
      31 * 24 * 60 * 60 * 1_000,
    ),
    globalConcurrency: boundedInteger(
      env,
      'HERTA_AI_GLOBAL_CONCURRENCY',
      AI_DEFAULTS.globalConcurrency,
      1,
      64,
    ),
    perRequestCostLimitMicroUsd: boundedInteger(
      env,
      'HERTA_AI_PER_REQUEST_COST_LIMIT_MICRO_USD',
      AI_DEFAULTS.perRequestCostLimitMicroUsd,
      100,
      10_000_000,
    ),
  };
}

export interface AiFoundationServiceOptions {
  config: AiFoundationConfig;
  provider: AiGenerationProvider;
  guardStore: AiGuardStore;
  telemetry?: AiTelemetrySink;
  now?: () => number;
  requestId?: () => string;
}

export class AiFoundationService {
  private readonly config: AiFoundationConfig;
  private readonly provider: AiGenerationProvider;
  private readonly guardStore: AiGuardStore;
  private readonly telemetry: AiTelemetrySink | undefined;
  private readonly now: () => number;
  private readonly requestId: () => string;

  constructor(options: AiFoundationServiceOptions) {
    this.config = options.config;
    this.provider = options.provider;
    this.guardStore = options.guardStore;
    this.telemetry = options.telemetry;
    this.now = options.now ?? Date.now;
    this.requestId = options.requestId ?? randomUUID;
  }

  async generate(request: AiGenerationRequest): Promise<AiGenerationResponse> {
    const requestId = this.requestId();
    const startedAt = this.now();
    let usage: AiUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
    let estimatedCostMicroUsd = 0;
    let resultCategory: AiResultCategory = 'failed';
    let errorCategory: AiFailureCategory | null = null;
    let quotaReserved = false;
    let concurrencyAcquired = false;
    const feature = normalizeFeature(request.feature);

    try {
      if (!this.config.enabled || this.config.killSwitch) {
        throw new AiFoundationError('disabled', { dispatched: false });
      }
      if (!request.authorized || request.scopeGuildId !== request.guildId) {
        throw new AiFoundationError('unauthorized', { dispatched: false });
      }
      if (!request.pluginEnabled || !request.guildOptIn) {
        throw new AiFoundationError('disabled', { dispatched: false });
      }
      assertProviderPricingGuardCurrent(this.config.provider, this.config.model, startedAt);

      const input = validateAndNormalizeInput(request.input, this.config);
      const userKey = privacyKey('user', request.guildId, request.userId);
      const guildKey = privacyKey('guild', request.guildId);

      const userRate = await this.guardStore.consumeRateLimit(
        userKey,
        this.config.userRateLimit,
        this.config.rateWindowMs,
      );
      if (!userRate.allowed) {
        throw new AiFoundationError('rate_limited', {
          retryAfterMs: userRate.retryAfterMs,
          dispatched: false,
        });
      }

      const guildRate = await this.guardStore.consumeRateLimit(
        guildKey,
        this.config.guildRateLimit,
        this.config.rateWindowMs,
      );
      if (!guildRate.allowed) {
        throw new AiFoundationError('rate_limited', {
          retryAfterMs: guildRate.retryAfterMs,
          dispatched: false,
        });
      }

      const search = this.config.provider === 'openai' && request.webSearchEnabled === true;
      // Hosted tools execute before we see output. Limit eligible turns, including no-call turns.
      if (search) {
        const rate = await this.guardStore.consumeRateLimit(
          'web-search:' + userKey,
          WEB_SEARCH_RATE_LIMIT,
          WEB_SEARCH_WINDOW_MS,
        );
        if (!rate.allowed)
          throw new AiFoundationError('rate_limited', {
            dispatched: false,
            retryAfterMs: rate.retryAfterMs,
          });
      }
      const estimatedInputTokens = estimateInputTokens(input);
      const reservationMicroUsd =
        estimateProviderCostMicroUsd(
          this.config.provider,
          this.config.model,
          estimatedInputTokens,
          this.config.maxOutputTokens,
        ) + (search ? WEB_SEARCH_MICRO_USD : 0);
      if (reservationMicroUsd > this.config.perRequestCostLimitMicroUsd) {
        throw new AiFoundationError('quota_exceeded', { dispatched: false });
      }

      const quota = await this.guardStore.reserveGuildQuota(
        guildKey,
        requestId,
        reservationMicroUsd,
        this.config.guildQuotaMicroUsd,
        this.config.quotaWindowMs,
      );
      if (!quota.allowed) {
        throw new AiFoundationError('quota_exceeded', {
          retryAfterMs: quota.retryAfterMs,
          dispatched: false,
        });
      }
      quotaReserved = true;

      concurrencyAcquired = await this.guardStore.acquireConcurrency(
        requestId,
        this.config.globalConcurrency,
        this.config.timeoutMs + 5_000,
      );
      if (!concurrencyAcquired) {
        await this.guardStore.settleGuildQuota(guildKey, requestId, 0);
        quotaReserved = false;
        throw new AiFoundationError('rate_limited', { retryAfterMs: 1_000, dispatched: false });
      }

      const providerResult = await this.provider.generate({
        ...(search && { webSearchEnabled: true }),
        requestId,
        model: this.config.model,
        input,
        maxOutputTokens: this.config.maxOutputTokens,
        timeoutMs: this.config.timeoutMs,
        maxResponseBytes: this.config.providerResponseMaxBytes,
      });
      usage = providerResult.usage;
      estimatedCostMicroUsd =
        estimateProviderCostMicroUsd(
          this.config.provider,
          this.config.model,
          usage.inputTokens,
          usage.outputTokens,
        ) +
        (providerResult.webSearchCalls ?? 0) * WEB_SEARCH_MICRO_USD;

      const settledTotal = await this.guardStore.settleGuildQuota(
        guildKey,
        requestId,
        estimatedCostMicroUsd,
      );
      quotaReserved = false;

      if (estimatedCostMicroUsd > this.config.perRequestCostLimitMicroUsd) {
        // dispatched指定なし=既定のtrue(provider呼び出し後なので課金有無が不明)。
        throw new AiFoundationError('quota_exceeded');
      }
      if (settledTotal > this.config.guildQuotaMicroUsd) {
        throw new AiFoundationError('quota_exceeded');
      }
      if (characterLength(providerResult.text) > this.config.maxOutputChars) {
        throw new AiFoundationError('output_too_large');
      }

      resultCategory = 'success';
      return {
        requestId,
        provider: this.config.provider,
        model: this.config.model,
        text: providerResult.text,
        ...(providerResult.citations && { citations: providerResult.citations }),
        usage,
        estimatedCost: microUsdToUsd(estimatedCostMicroUsd),
      };
    } catch (error) {
      const safeError = toSafeAiFoundationError(error);
      errorCategory = safeError.category;
      resultCategory = isRejectedCategory(safeError.category) ? 'rejected' : 'failed';
      throw safeError;
    } finally {
      if (concurrencyAcquired) {
        await this.guardStore.releaseConcurrency(requestId).catch(() => undefined);
      }
      // If a provider call failed after reservation, keep the conservative reservation until
      // the quota window expires. This avoids under-counting requests whose billing outcome
      // is unknown after timeout/malformed responses.
      void quotaReserved;
      emitTelemetrySafely(this.telemetry, {
        requestId,
        feature,
        guildId: request.guildId,
        provider: this.config.provider,
        model: this.config.model,
        modelProfile: this.config.modelProfile,
        latencyMs: Math.max(0, this.now() - startedAt),
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        estimatedCost: microUsdToUsd(estimatedCostMicroUsd),
        resultCategory,
        errorCategory,
      });
    }
  }
}

export interface OpenAiResponsesProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

export class OpenAiResponsesProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: OpenAiResponsesProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'OPENAI_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? 'https://api.openai.com/v1/responses';
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiOpenAiModel(request.model)) throw new AiConfigurationError('invalid_model', 'model');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: request.model,
          input: request.input,
          max_output_tokens: request.maxOutputTokens,
          reasoning: { effort: 'low' },
          ...(request.webSearchEnabled && {
            tools: [{ type: 'web_search', search_context_size: 'medium' }],
            tool_choice: 'auto',
            max_tool_calls: 1,
          }),
          store: false,
          truncation: 'disabled',
        }),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        if (
          response.status === 408 ||
          response.status === 409 ||
          response.status === 429 ||
          response.status >= 500
        ) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseOpenAiResponse(payload);
    } catch (error) {
      // No retry or ungrounded fallback on a search-capable provider failure.
      if (request.webSearchEnabled) {
        const cause =
          error instanceof AiFoundationError
            ? error
            : new AiFoundationError(controller.signal.aborted ? 'timeout' : 'provider_unavailable');
        throw new AiFoundationError(cause.category, {
          webSearchFailed: true,
          dispatched: cause.dispatched,
          retryAfterMs: cause.retryAfterMs,
        });
      }
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const ANTHROPIC_API_VERSION = '2023-06-01';

/**
 * Claude Haiku 4.5 rejects `output_config.effort` outright. Every other model in
 * AI_ANTHROPIC_MODELS supports the full low/medium/high/xhigh/max range. This is tracked as a
 * per-model attribute (not per-profile) so a future model swap in MODEL_BY_PROFILE keeps the
 * right behavior automatically.
 */
const ANTHROPIC_MODELS_WITHOUT_EFFORT_SUPPORT: ReadonlySet<AiAnthropicModel> = new Set([
  'claude-haiku-4-5-20251001',
]);

export interface AnthropicMessagesProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

export class AnthropicMessagesProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: AnthropicMessagesProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'ANTHROPIC_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? 'https://api.anthropic.com/v1/messages';
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiAnthropicModel(request.model)) {
      throw new AiConfigurationError('invalid_model', 'model');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.input }],
      };
      // Divergence from OpenAI's 'none' semantics: Anthropic's effort vocabulary has no 'none'
      // value at all (only low/medium/high/xhigh/max, default 'high'). This base adapter has no
      // caller-supplied effort input yet (mirrors OpenAiResponsesProvider's hardcoded default
      // below, which the runtime layer overrides via a wrapped fetchImpl) — it only decides
      // whether to send output_config at all. The runtime layer
      // (apps/bot/src/ai/runtime-service.ts) is what maps the shared AiReasoningEffort union's
      // 'none' member to "omit output_config entirely" for this provider, which is a
      // provider-specific reinterpretation of 'none' distinct from OpenAI's, where 'none' is a
      // literal accepted effort value sent on the wire.
      if (!ANTHROPIC_MODELS_WITHOUT_EFFORT_SUPPORT.has(request.model)) {
        body['output_config'] = { effort: 'high' };
      }

      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          'x-api-key': this.apiKey,
          'anthropic-version': ANTHROPIC_API_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // Anthropic error taxonomy -> shared category, mirroring OpenAiResponsesProvider's
        // status-code bucketing above: 429/5xx (rate_limit_error/api_error/timeout_error/
        // overloaded_error) are transient provider-side conditions; everything else
        // (400/401/402/403/404/409/413) is a rejected request that must not be retried or
        // silently fall back to another provider. The raw Anthropic error body/message is never
        // read or logged here.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseAnthropicResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const BEDROCK_RUNTIME_BASE_URL = 'https://bedrock-runtime.ap-northeast-1.amazonaws.com';
const BEDROCK_ANTHROPIC_VERSION = 'bedrock-2023-05-31';

export interface BedrockInvokeModelProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** Base URL of the bedrock-runtime endpoint (no trailing path). Region is fixed per deployment. */
  endpoint?: string;
}

/**
 * Amazon Bedrock InvokeModel adapter for Anthropic models (issue #320 stage-1 pilot).
 *
 * The wire shape is Anthropic's Messages format with three Bedrock-specific differences from
 * AnthropicMessagesProvider above: the model (an inference profile ID) moves from the body
 * into the URL path (`/model/{profileId}/invoke`), the body carries
 * `anthropic_version: "bedrock-2023-05-31"` instead of a `model` field, and authentication is
 * a Bedrock API key sent as `Authorization: Bearer` (not Anthropic's `x-api-key`). The response
 * is the native Anthropic Messages payload, so parsing reuses parseAnthropicResponse and the
 * shared AiUsage contract (including its cache-token simplification, issue #340) is unchanged.
 */
export class BedrockInvokeModelProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: BedrockInvokeModelProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'AWS_BEARER_TOKEN_BEDROCK');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    let endpoint = options.endpoint ?? BEDROCK_RUNTIME_BASE_URL;
    while (endpoint.endsWith('/')) {
      endpoint = endpoint.slice(0, -1);
    }
    this.endpoint = endpoint;
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiBedrockModel(request.model)) {
      throw new AiConfigurationError('invalid_model', 'model');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        anthropic_version: BEDROCK_ANTHROPIC_VERSION,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.input }],
        // Mirrors AnthropicMessagesProvider's base-adapter default: both bedrock allowlist
        // models (Claude Sonnet 5 and Claude Sonnet 4.6) support output_config.effort, and
        // the runtime layer overrides this via a wrapped fetchImpl. If a future bedrock model
        // rejects the field outright (the Haiku 4.5 case on the Anthropic API), track it
        // per-model here the same way ANTHROPIC_MODELS_WITHOUT_EFFORT_SUPPORT does.
        output_config: { effort: 'high' },
      };

      const response = await this.fetchImpl(
        `${this.endpoint}/model/${encodeURIComponent(request.model)}/invoke`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          cache: 'no-store',
          signal: controller.signal,
        },
      );

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // Bedrock error taxonomy -> shared category, mirroring AnthropicMessagesProvider's
        // status bucketing: 429 (ThrottlingException) and 5xx are transient provider-side
        // conditions; everything else (400 validation, 403 access denied, 404) is a rejected
        // request that must not be retried or silently fall back to another provider. The raw
        // Bedrock error body/message is never read or logged here.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseAnthropicResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

/**
 * Gemini has no 'none' thinking level. The shared AiReasoningEffort union's 'none' member is
 * reinterpreted by ai-runtime-policy.ts as Gemini's 'minimal' thinking level, but only for the
 * economy profile (gemini-3.5-flash-lite), which is the only Gemini model that supports
 * 'minimal'. This base adapter has no caller-supplied effort input yet (mirrors
 * AnthropicMessagesProvider's hardcoded default below, which the runtime layer overrides via a
 * wrapped fetchImpl in apps/bot/src/ai/runtime-service.ts) — it only decides the default
 * thinkingLevel to send when no runtime override is threaded through. This is now the THIRD
 * distinct provider-specific reinterpretation of the shared 'none' member: OpenAI sends it as a
 * literal accepted effort value, Anthropic's adapter omits output_config entirely when it sees
 * 'none', and Gemini's adapter translates 'none' to the literal string "minimal" on the wire.
 */
const GEMINI_MODELS_WITH_MINIMAL_THINKING: ReadonlySet<AiGoogleModel> = new Set([
  'gemini-3.5-flash-lite',
]);

export interface GeminiGenerateContentProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

export class GeminiGenerateContentProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string | null;

  constructor(options: GeminiGenerateContentProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'GEMINI_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? null;
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiGoogleModel(request.model)) throw new AiConfigurationError('invalid_model', 'model');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const defaultThinkingLevel = GEMINI_MODELS_WITH_MINIMAL_THINKING.has(request.model)
        ? 'minimal'
        : 'medium';
      const body: Record<string, unknown> = {
        contents: [{ role: 'user', parts: [{ text: request.input }] }],
        generationConfig: {
          maxOutputTokens: request.maxOutputTokens,
          thinkingConfig: { thinkingLevel: defaultThinkingLevel },
        },
      };

      // The API key is a URL query parameter for Gemini's REST API (unlike OpenAI's Authorization
      // header or Anthropic's x-api-key header). Never log the constructed URL: only the path/
      // model may ever be logged, never the full URL with the key embedded in the query string.
      const url = `${this.endpoint ?? GEMINI_API_BASE_URL}/${encodeURIComponent(
        request.model,
      )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // Gemini error taxonomy -> shared category, dispatched purely on HTTP status (never on
        // any error.status/error.message body field), mirroring OpenAiResponsesProvider/
        // AnthropicMessagesProvider above: 429/5xx (rate_limit_exceeded/api_error/
        // service_unavailable/deadline_exceeded) are transient provider-side conditions;
        // everything else (400/401/403/404) is a rejected request that must not be retried or
        // silently fall back to another provider. The raw Gemini error body/message (which may
        // include Google's "Your API key was reported as leaked" text) is never read or logged.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseGeminiResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const MOONSHOT_API_BASE_URL = 'https://api.moonshot.ai/v1/chat/completions';

/**
 * Moonshot (Kimi) has a THIRD distinct reasoning vocabulary, and it isn't uniform across its own
 * model lineup:
 *  - kimi-k3 exposes a graded `reasoning_effort` field (low/high/max, no 'medium', thinking
 *    always on and cannot be disabled).
 *  - kimi-k2.6 exposes a binary `thinking.type` toggle (enabled/disabled).
 *  - kimi-k2.7-code (used for the 'economy' profile) has thinking always enabled and offers no
 *    way to disable or grade it at all - the field is simply omitted/fixed.
 * This base adapter has no caller-supplied effort input yet (mirrors AnthropicMessagesProvider/
 * GeminiGenerateContentProvider above, whose runtime overrides are threaded through a wrapped
 * fetchImpl in apps/bot/src/ai/runtime-service.ts) - it only decides the default to send when no
 * runtime override is present. This is the FOURTH distinct provider-specific reinterpretation of
 * the shared AiReasoningEffort union's 'none' member: OpenAI sends it literally, Anthropic omits
 * output_config, Gemini translates it to "minimal", and Moonshot's economy tier (kimi-k2.7-code)
 * always sends a FIXED thinking:{type:'enabled'} regardless of the nominally resolved value -
 * the opposite mechanism from Anthropic (send-fixed vs omit) but the same "only one value is ever
 * meaningfully valid" pattern.
 */
const MOONSHOT_MODELS_WITH_THINKING_TOGGLE: ReadonlySet<AiMoonshotModel> = new Set(['kimi-k2.6']);

export interface MoonshotChatCompletionsProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

export class MoonshotChatCompletionsProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: MoonshotChatCompletionsProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'MOONSHOT_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? MOONSHOT_API_BASE_URL;
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiMoonshotModel(request.model)) {
      throw new AiConfigurationError('invalid_model', 'model');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.input }],
      };
      if (request.model === 'kimi-k3') {
        body['reasoning_effort'] = 'high';
      } else if (MOONSHOT_MODELS_WITH_THINKING_TOGGLE.has(request.model)) {
        body['thinking'] = { type: 'enabled' };
      } else {
        // kimi-k2.7-code: thinking is always enabled and cannot be toggled off, so the field is
        // sent fixed rather than being derived from any resolved reasoning effort.
        body['thinking'] = { type: 'enabled' };
      }

      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // Moonshot's Chat Completions API is OpenAI-compatible; error taxonomy -> shared category
        // dispatched purely on HTTP status (never on any error body field), mirroring the other
        // adapters above: 429/5xx are transient provider-side conditions; everything else
        // (400/401/403/404) is a rejected request that must not be retried or silently fall back
        // to another provider. The raw Moonshot error body/message is never read or logged here.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseMoonshotResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const XAI_API_BASE_URL = 'https://api.x.ai/v1/chat/completions';

export interface XaiChatCompletionsProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

/**
 * xAI (Grok) counterpart to MoonshotChatCompletionsProvider above. xAI documents its Chat
 * Completions endpoint as OpenAI-compatible, including a standard system/user message pair and
 * no caller-supplied reasoning-effort field (unlike OpenAI/Anthropic/Google/Moonshot above, this
 * provider sends no reasoning/thinking parameter at all — see XAI_REASONING_EFFORTS in
 * ai-runtime-policy.ts, which restricts every xai profile to the single 'none' value for exactly
 * this reason).
 */
export class XaiChatCompletionsProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: XaiChatCompletionsProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'XAI_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? XAI_API_BASE_URL;
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiXaiModel(request.model)) {
      throw new AiConfigurationError('invalid_model', 'model');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.input }],
      };

      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // xAI's Chat Completions API is OpenAI-compatible; error taxonomy -> shared category
        // dispatched purely on HTTP status (never on any error body field), mirroring the other
        // adapters above: 429/5xx are transient provider-side conditions; everything else
        // (400/401/403/404) is a rejected request that must not be retried or silently fall back
        // to another provider. The raw xAI error body/message is never read or logged here.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseXaiResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

const DEEPSEEK_API_BASE_URL = 'https://api.deepseek.com/v1/chat/completions';

export interface DeepseekChatCompletionsProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

/**
 * DeepSeek counterpart to XaiChatCompletionsProvider/MoonshotChatCompletionsProvider above.
 * DeepSeek documents its API as OpenAI-compatible at api.deepseek.com. Same no-reasoning-field
 * contract as xAI above (see DEEPSEEK_REASONING_EFFORTS in ai-runtime-policy.ts).
 */
export class DeepseekChatCompletionsProvider implements AiGenerationProvider {
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly endpoint: string;

  constructor(options: DeepseekChatCompletionsProviderOptions) {
    const apiKey = options.apiKey.trim();
    if (!apiKey) throw new AiConfigurationError('invalid_value', 'DEEPSEEK_API_KEY');
    this.apiKey = apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.endpoint = options.endpoint ?? DEEPSEEK_API_BASE_URL;
  }

  async generate(request: AiProviderRequest): Promise<AiProviderResult> {
    if (!isAiDeepseekModel(request.model)) {
      throw new AiConfigurationError('invalid_model', 'model');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const body: Record<string, unknown> = {
        model: request.model,
        max_tokens: request.maxOutputTokens,
        messages: [{ role: 'user', content: request.input }],
      };

      const response = await this.fetchImpl(this.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        // DeepSeek's API is OpenAI-compatible; error taxonomy -> shared category dispatched
        // purely on HTTP status (never on any error body field), mirroring the other adapters
        // above: 429/5xx are transient provider-side conditions; everything else (400/401/403/
        // 404) is a rejected request that must not be retried or silently fall back to another
        // provider. The raw DeepSeek error body/message is never read or logged here.
        if (response.status === 429 || response.status >= 500) {
          throw new AiFoundationError('provider_unavailable');
        }
        throw new AiFoundationError('provider_rejected');
      }

      const payload = await readBoundedJson(response, request.maxResponseBytes);
      return parseDeepseekResponse(payload);
    } catch (error) {
      if (error instanceof AiFoundationError) throw error;
      if (controller.signal.aborted) throw new AiFoundationError('timeout');
      throw new AiFoundationError('provider_unavailable');
    } finally {
      clearTimeout(timeout);
    }
  }
}

/**
 * Preflight billing guards must not underestimate token usage. UTF-8 byte length is used as
 * a deliberately conservative upper bound instead of a compression-ratio heuristic; actual
 * provider usage is still settled from the authoritative response usage after generation.
 */
export function estimateInputTokens(input: string): number {
  return Math.max(1, new TextEncoder().encode(input).byteLength);
}

export function estimateOpenAiCostMicroUsd(
  model: AiOpenAiModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = OPENAI_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateAnthropicCostMicroUsd(
  model: AiAnthropicModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = ANTHROPIC_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateGoogleCostMicroUsd(
  model: AiGoogleModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = GOOGLE_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateMoonshotCostMicroUsd(
  model: AiMoonshotModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = MOONSHOT_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateXaiCostMicroUsd(
  model: AiXaiModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = XAI_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateDeepseekCostMicroUsd(
  model: AiDeepseekModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = DEEPSEEK_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

export function estimateBedrockCostMicroUsd(
  model: AiBedrockModel,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = BEDROCK_STANDARD_PRICING[model];
  return Math.max(
    0,
    Math.ceil(
      Math.max(0, inputTokens) * pricing.inputUsdPerMillion +
        Math.max(0, outputTokens) * pricing.outputUsdPerMillion,
    ),
  );
}

function estimateProviderCostMicroUsd(
  provider: AiProviderName,
  model: AiModel,
  inputTokens: number,
  outputTokens: number,
): number {
  if (provider === 'openai') {
    return estimateOpenAiCostMicroUsd(model as AiOpenAiModel, inputTokens, outputTokens);
  }
  if (provider === 'google') {
    return estimateGoogleCostMicroUsd(model as AiGoogleModel, inputTokens, outputTokens);
  }
  if (provider === 'moonshot') {
    return estimateMoonshotCostMicroUsd(model as AiMoonshotModel, inputTokens, outputTokens);
  }
  if (provider === 'xai') {
    return estimateXaiCostMicroUsd(model as AiXaiModel, inputTokens, outputTokens);
  }
  if (provider === 'deepseek') {
    return estimateDeepseekCostMicroUsd(model as AiDeepseekModel, inputTokens, outputTokens);
  }
  if (provider === 'bedrock') {
    return estimateBedrockCostMicroUsd(model as AiBedrockModel, inputTokens, outputTokens);
  }
  return estimateAnthropicCostMicroUsd(model as AiAnthropicModel, inputTokens, outputTokens);
}

// Assume flat Responses url_citation annotations. Ignore offsets for a source footer.
function readCitation(value: unknown): AiCitation | null {
  if (!isRecord(value) || value['type'] !== 'url_citation') return null;
  const { url, title } = value;
  if (
    typeof url !== 'string' ||
    typeof title !== 'string' ||
    !title.trim() ||
    !/^https?:\/\//i.test(url) ||
    /[\s<>\\]/.test(url)
  )
    return null;
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) return null;
    return { url, title: title.trim() };
  } catch {
    return null;
  }
}

function parseOpenAiResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const status = value['status'];
  if (status === 'incomplete') {
    const incompleteDetails = value['incomplete_details'];
    if (
      isRecord(incompleteDetails) &&
      (incompleteDetails['reason'] === 'max_output_tokens' ||
        incompleteDetails['reason'] === 'max_tokens')
    ) {
      throw new AiFoundationError('output_too_large');
    }
    throw new AiFoundationError('provider_rejected');
  }
  if (status !== 'completed') {
    throw new AiFoundationError('provider_rejected');
  }

  const usageValue = value['usage'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const inputTokens = safeNonNegativeInteger(usageValue['input_tokens']);
  const outputTokens = safeNonNegativeInteger(usageValue['output_tokens']);
  const totalTokens = safeNonNegativeInteger(usageValue['total_tokens']);
  if (inputTokens === null || outputTokens === null || totalTokens === null) {
    throw new AiFoundationError('malformed_response');
  }
  if (totalTokens < inputTokens || totalTokens < outputTokens) {
    throw new AiFoundationError('malformed_response');
  }

  const output = value['output'];
  if (!Array.isArray(output)) throw new AiFoundationError('malformed_response');
  const texts: string[] = [];
  let refused = false;
  let webSearchCalls = 0;
  const citations = new Map<string, AiCitation>();

  for (const item of output) {
    // Assume search/open_page/find_in_page are server-side actions of web_search_call.
    if (isRecord(item) && item['type'] === 'web_search_call') {
      webSearchCalls++;
      if (item['status'] !== 'completed') throw new AiFoundationError('provider_rejected');
      continue;
    }
    if (!isRecord(item) || item['type'] !== 'message') continue;
    const content = item['content'];
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part['type'] === 'output_text' && typeof part['text'] === 'string') {
        texts.push(part['text']);
        if (Array.isArray(part['annotations'])) {
          for (const annotation of part['annotations']) {
            const citation = readCitation(annotation);
            if (citation && !citations.has(citation.url)) citations.set(citation.url, citation);
          }
        }
      }
      if (part['type'] === 'refusal') refused = true;
    }
  }

  const text = texts.join('').trim();
  // A search without both an answer and usable sources cannot support a claim.
  if (webSearchCalls && (!text || !citations.size || refused))
    throw new AiFoundationError('provider_rejected');
  if (!text) {
    if (refused) throw new AiFoundationError('provider_rejected');
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    ...(webSearchCalls && { webSearchCalls }),
    ...(citations.size && { citations: [...citations.values()] }),
    usage: { inputTokens, outputTokens, totalTokens },
  };
}

function parseAnthropicResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const stopReason = value['stop_reason'];
  if (stopReason === 'max_tokens') throw new AiFoundationError('output_too_large');

  const usageValue = value['usage'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const inputTokens = safeNonNegativeInteger(usageValue['input_tokens']);
  const outputTokens = safeNonNegativeInteger(usageValue['output_tokens']);
  if (inputTokens === null || outputTokens === null) {
    throw new AiFoundationError('malformed_response');
  }
  // Anthropic's usage object has no single total_tokens field. cache_creation_input_tokens /
  // cache_read_input_tokens are intentionally excluded from this normalized total: they are not
  // part of the shared AiUsage contract used for billing today. This is a known simplification
  // (issue #340) — a follow-up can fold cache token accounting into cost estimation once the
  // shared AiUsage shape is extended.
  const totalTokens = inputTokens + outputTokens;

  const content = value['content'];
  if (!Array.isArray(content)) throw new AiFoundationError('malformed_response');
  const texts: string[] = [];
  for (const part of content) {
    if (!isRecord(part)) continue;
    if (part['type'] === 'text' && typeof part['text'] === 'string') {
      texts.push(part['text']);
    }
    // thinking / redacted_thinking / tool_use blocks are intentionally ignored: Herta's
    // Anthropic integration is plain-text generation only (issue #340 scope).
  }

  const text = texts.join('').trim();
  if (!text) {
    if (stopReason === 'refusal') throw new AiFoundationError('provider_rejected');
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    usage: { inputTokens, outputTokens, totalTokens },
  };
}

function parseGeminiResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const usageValue = value['usageMetadata'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const promptTokenCount = safeNonNegativeInteger(usageValue['promptTokenCount']);
  const candidatesTokenCount = safeNonNegativeInteger(usageValue['candidatesTokenCount']);
  // thoughtsTokenCount may be absent when the model produced no thinking tokens; treat missing
  // as 0 rather than rejecting, but a present-and-invalid value is still malformed.
  const thoughtsTokenCountRaw = usageValue['thoughtsTokenCount'];
  const thoughtsTokenCount =
    thoughtsTokenCountRaw === undefined ? 0 : safeNonNegativeInteger(thoughtsTokenCountRaw);
  const totalTokenCount = safeNonNegativeInteger(usageValue['totalTokenCount']);
  if (
    promptTokenCount === null ||
    candidatesTokenCount === null ||
    thoughtsTokenCount === null ||
    totalTokenCount === null
  ) {
    throw new AiFoundationError('malformed_response');
  }

  // Thinking tokens are billed at the output rate and totalTokenCount already includes prompt +
  // thoughts + candidates per Google's docs, so outputTokens folds thoughtsTokenCount in for the
  // cost guard. Defensive internal-consistency validation mirrors the OpenAI/Anthropic parsers:
  // never silently clamp or guess when the provider's own numbers don't add up.
  const outputTokens = candidatesTokenCount + thoughtsTokenCount;
  if (totalTokenCount < promptTokenCount || totalTokenCount < outputTokens) {
    throw new AiFoundationError('malformed_response');
  }

  const candidates = value['candidates'];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw new AiFoundationError('malformed_response');
  }
  const primaryCandidate = candidates[0];
  if (!isRecord(primaryCandidate)) throw new AiFoundationError('malformed_response');

  const finishReason = primaryCandidate['finishReason'];
  if (finishReason === 'MAX_TOKENS') throw new AiFoundationError('output_too_large');

  const content = primaryCandidate['content'];
  const texts: string[] = [];
  if (isRecord(content) && Array.isArray(content['parts'])) {
    for (const part of content['parts']) {
      if (isRecord(part) && typeof part['text'] === 'string') {
        texts.push(part['text']);
      }
    }
  }

  const text = texts.join('').trim();
  if (!text) {
    const isBlockReason =
      finishReason === 'SAFETY' || finishReason === 'RECITATION' || finishReason === 'OTHER';
    if (isBlockReason) throw new AiFoundationError('provider_rejected');
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    usage: {
      inputTokens: promptTokenCount,
      outputTokens,
      totalTokens: totalTokenCount,
    },
  };
}

function parseMoonshotResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const usageValue = value['usage'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const promptTokens = safeNonNegativeInteger(usageValue['prompt_tokens']);
  const completionTokens = safeNonNegativeInteger(usageValue['completion_tokens']);
  const totalTokens = safeNonNegativeInteger(usageValue['total_tokens']);
  if (promptTokens === null || completionTokens === null || totalTokens === null) {
    throw new AiFoundationError('malformed_response');
  }
  // Defensive internal-consistency validation, same convention as the OpenAI/Anthropic/Gemini
  // parsers above: never silently clamp or guess when the provider's own numbers don't add up.
  if (totalTokens < promptTokens || totalTokens < completionTokens) {
    throw new AiFoundationError('malformed_response');
  }

  const choices = value['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AiFoundationError('malformed_response');
  }
  const primaryChoice = choices[0];
  if (!isRecord(primaryChoice)) throw new AiFoundationError('malformed_response');

  if (primaryChoice['finish_reason'] === 'length') {
    throw new AiFoundationError('output_too_large');
  }

  const message = primaryChoice['message'];
  const text =
    isRecord(message) && typeof message['content'] === 'string' ? message['content'].trim() : '';
  if (!text) {
    if (primaryChoice['finish_reason'] === 'content_filter') {
      throw new AiFoundationError('provider_rejected');
    }
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    usage: {
      inputTokens: promptTokens,
      outputTokens: completionTokens,
      totalTokens,
    },
  };
}

/** Same OpenAI-compatible Chat Completions response shape as parseMoonshotResponse above. */
function parseXaiResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const usageValue = value['usage'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const promptTokens = safeNonNegativeInteger(usageValue['prompt_tokens']);
  const completionTokens = safeNonNegativeInteger(usageValue['completion_tokens']);
  const totalTokens = safeNonNegativeInteger(usageValue['total_tokens']);
  if (promptTokens === null || completionTokens === null || totalTokens === null) {
    throw new AiFoundationError('malformed_response');
  }
  if (totalTokens < promptTokens || totalTokens < completionTokens) {
    throw new AiFoundationError('malformed_response');
  }

  const choices = value['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AiFoundationError('malformed_response');
  }
  const primaryChoice = choices[0];
  if (!isRecord(primaryChoice)) throw new AiFoundationError('malformed_response');

  if (primaryChoice['finish_reason'] === 'length') {
    throw new AiFoundationError('output_too_large');
  }

  const message = primaryChoice['message'];
  const text =
    isRecord(message) && typeof message['content'] === 'string' ? message['content'].trim() : '';
  if (!text) {
    if (primaryChoice['finish_reason'] === 'content_filter') {
      throw new AiFoundationError('provider_rejected');
    }
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    usage: {
      inputTokens: promptTokens,
      outputTokens: completionTokens,
      totalTokens,
    },
  };
}

/** Same OpenAI-compatible Chat Completions response shape as parseMoonshotResponse above. */
function parseDeepseekResponse(value: unknown): AiProviderResult {
  if (!isRecord(value)) throw new AiFoundationError('malformed_response');

  const usageValue = value['usage'];
  if (!isRecord(usageValue)) throw new AiFoundationError('malformed_response');
  const promptTokens = safeNonNegativeInteger(usageValue['prompt_tokens']);
  const completionTokens = safeNonNegativeInteger(usageValue['completion_tokens']);
  const totalTokens = safeNonNegativeInteger(usageValue['total_tokens']);
  if (promptTokens === null || completionTokens === null || totalTokens === null) {
    throw new AiFoundationError('malformed_response');
  }
  if (totalTokens < promptTokens || totalTokens < completionTokens) {
    throw new AiFoundationError('malformed_response');
  }

  const choices = value['choices'];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new AiFoundationError('malformed_response');
  }
  const primaryChoice = choices[0];
  if (!isRecord(primaryChoice)) throw new AiFoundationError('malformed_response');

  if (primaryChoice['finish_reason'] === 'length') {
    throw new AiFoundationError('output_too_large');
  }

  const message = primaryChoice['message'];
  const text =
    isRecord(message) && typeof message['content'] === 'string' ? message['content'].trim() : '';
  if (!text) {
    if (primaryChoice['finish_reason'] === 'content_filter') {
      throw new AiFoundationError('provider_rejected');
    }
    throw new AiFoundationError('malformed_response');
  }

  return {
    text,
    usage: {
      inputTokens: promptTokens,
      outputTokens: completionTokens,
      totalTokens,
    },
  };
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new AiFoundationError('malformed_response');
  }
  if (!response.body) throw new AiFoundationError('malformed_response');

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AiFoundationError('malformed_response');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new AiFoundationError('malformed_response');
  }
}

function validateAndNormalizeInput(input: string, config: AiFoundationConfig): string {
  if (typeof input !== 'string')
    throw new AiFoundationError('invalid_input', { dispatched: false });
  const normalized = input.trim();
  const chars = characterLength(normalized);
  if (chars < 1 || chars > config.maxInputChars) {
    throw new AiFoundationError('invalid_input', { dispatched: false });
  }
  const bytes = new TextEncoder().encode(normalized).byteLength;
  if (bytes > config.maxInputBytes)
    throw new AiFoundationError('invalid_input', { dispatched: false });
  return normalized;
}

function normalizeFeature(feature: string): string {
  const normalized = typeof feature === 'string' ? feature.trim() : '';
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(normalized)) return 'unknown';
  return normalized;
}

function privacyKey(kind: 'user' | 'guild', ...values: string[]): string {
  const digest = createHash('sha256').update(values.join('\u0000')).digest('hex').slice(0, 32);
  return `${kind}:${digest}`;
}

function isRejectedCategory(category: AiFailureCategory): boolean {
  return (
    category === 'disabled' ||
    category === 'unauthorized' ||
    category === 'rate_limited' ||
    category === 'quota_exceeded' ||
    category === 'invalid_input'
  );
}

function characterLength(value: string): number {
  return Array.from(value).length;
}

function microUsdToUsd(value: number): number {
  return Math.round(Math.max(0, value)) / 1_000_000;
}

function assertProviderPricingGuardCurrent(
  provider: AiProviderName,
  model: AiModel,
  nowMs: number,
): void {
  if (!Number.isFinite(nowMs)) throw new AiFoundationError('internal_error', { dispatched: false });
  if (
    provider === 'openai' &&
    model === 'gpt-5.6-sol' &&
    nowMs >= OPENAI_SOL_PROMOTIONAL_PRICING_REVIEW_AFTER_MS
  ) {
    throw new AiFoundationError('disabled', { dispatched: false });
  }
}

function emitTelemetrySafely(sink: AiTelemetrySink | undefined, event: AiTelemetryEvent): void {
  if (!sink) return;
  setTimeout(() => {
    try {
      const pending = sink(event);
      void Promise.resolve(pending).catch(() => undefined);
    } catch {
      // Telemetry must never change the user-facing AI result or expose raw content via fallback logs.
    }
  }, 0);
}

function isAiProvider(value: string): value is AiProviderName {
  return (AI_SUPPORTED_PROVIDERS as readonly string[]).includes(value);
}

function isAiModelProfile(value: string): value is AiModelProfile {
  return (AI_MODEL_PROFILES as readonly string[]).includes(value);
}

function isAiOpenAiModel(value: string): value is AiOpenAiModel {
  return (AI_OPENAI_MODELS as readonly string[]).includes(value);
}

function isAiAnthropicModel(value: string): value is AiAnthropicModel {
  return (AI_ANTHROPIC_MODELS as readonly string[]).includes(value);
}

function isAiGoogleModel(value: string): value is AiGoogleModel {
  return (AI_GOOGLE_MODELS as readonly string[]).includes(value);
}

function isAiMoonshotModel(value: string): value is AiMoonshotModel {
  return (AI_MOONSHOT_MODELS as readonly string[]).includes(value);
}

function isAiXaiModel(value: string): value is AiXaiModel {
  return (AI_XAI_MODELS as readonly string[]).includes(value);
}

function isAiDeepseekModel(value: string): value is AiDeepseekModel {
  return (AI_DEEPSEEK_MODELS as readonly string[]).includes(value);
}

function isAiBedrockModel(value: string): value is AiBedrockModel {
  return (AI_BEDROCK_MODELS as readonly string[]).includes(value);
}

function isAiModelForProvider(provider: AiProviderName, value: string): value is AiModel {
  if (provider === 'openai') return isAiOpenAiModel(value);
  if (provider === 'google') return isAiGoogleModel(value);
  if (provider === 'moonshot') return isAiMoonshotModel(value);
  if (provider === 'xai') return isAiXaiModel(value);
  if (provider === 'deepseek') return isAiDeepseekModel(value);
  if (provider === 'bedrock') return isAiBedrockModel(value);
  return isAiAnthropicModel(value);
}

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new AiConfigurationError('invalid_value', 'boolean');
}

export function isValidIanaTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function boundedInteger(
  env: Record<string, string | undefined>,
  field: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[field]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AiConfigurationError('invalid_value', field);
  }
  return value;
}

function safeNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface RedisEvalClient {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

const RATE_LIMIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then ttl = tonumber(ARGV[1]) end
return {count, ttl}
`;

const QUOTA_RESERVE_SCRIPT = `
if redis.call('HEXISTS', KEYS[2], ARGV[1]) == 1 then
  local current = tonumber(redis.call('GET', KEYS[1]) or '0')
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[4])
    ttl = tonumber(ARGV[4])
  end
  local reservationsTtl = redis.call('PTTL', KEYS[2])
  if reservationsTtl < 0 or reservationsTtl > ttl then redis.call('PEXPIRE', KEYS[2], ttl) end
  return {1, current, ttl}
end
local startsNewWindow = redis.call('EXISTS', KEYS[1]) == 0
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local amount = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
if current + amount > limit then
  local ttl = redis.call('PTTL', KEYS[1])
  if ttl < 0 then ttl = tonumber(ARGV[4]) end
  return {0, current, ttl}
end
local total = redis.call('INCRBY', KEYS[1], amount)
if startsNewWindow then redis.call('PEXPIRE', KEYS[1], ARGV[4]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[4])
  ttl = tonumber(ARGV[4])
end
redis.call('HSET', KEYS[2], ARGV[1], amount)
redis.call('PEXPIRE', KEYS[2], ttl)
return {1, total, ttl}
`;

const QUOTA_SETTLE_SCRIPT = `
local reserved = redis.call('HGET', KEYS[2], ARGV[1])
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if not reserved then return current end
local delta = tonumber(ARGV[2]) - tonumber(reserved)
local total = redis.call('INCRBY', KEYS[1], delta)
if total < 0 then redis.call('SET', KEYS[1], 0, 'KEEPTTL'); total = 0 end
redis.call('HDEL', KEYS[2], ARGV[1])
return total
`;

const CONCURRENCY_ACQUIRE_SCRIPT = `
local now = tonumber(ARGV[1])
local expires = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= limit then return 0 end
redis.call('ZADD', KEYS[1], expires, ARGV[4])
redis.call('PEXPIRE', KEYS[1], math.max(1, expires - now))
return 1
`;

const CONCURRENCY_RELEASE_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[1])
return 1
`;

export interface RedisAiGuardStoreOptions {
  redis: RedisEvalClient;
  prefix?: string;
  now?: () => number;
}

/** Shared Redis-backed guard store for multi-instance production deployments. */
export class RedisAiGuardStore implements AiGuardStore {
  private readonly redis: RedisEvalClient;
  private readonly prefix: string;
  private readonly now: () => number;

  constructor(options: RedisAiGuardStoreOptions) {
    this.redis = options.redis;
    this.prefix = options.prefix ?? 'herta:ai';
    this.now = options.now ?? Date.now;
  }

  async consumeRateLimit(key: string, limit: number, windowMs: number): Promise<AiRateLimitResult> {
    const result = await this.redis.eval(
      RATE_LIMIT_SCRIPT,
      1,
      `${this.prefix}:rate:${key}`,
      windowMs,
    );
    const [count, ttl] = numericTuple(result, 2);
    return { allowed: count <= limit, retryAfterMs: count <= limit ? 0 : Math.max(1, ttl) };
  }

  async reserveGuildQuota(
    guildKey: string,
    requestId: string,
    amountMicroUsd: number,
    limitMicroUsd: number,
    windowMs: number,
  ): Promise<AiQuotaReservationResult> {
    const base = `${this.prefix}:quota:${guildKey}`;
    const result = await this.redis.eval(
      QUOTA_RESERVE_SCRIPT,
      2,
      `${base}:total`,
      `${base}:reservations`,
      requestId,
      amountMicroUsd,
      limitMicroUsd,
      windowMs,
    );
    const [allowed, _total, ttl] = numericTuple(result, 3);
    return { allowed: allowed === 1, retryAfterMs: allowed === 1 ? 0 : Math.max(1, ttl) };
  }

  async settleGuildQuota(
    guildKey: string,
    requestId: string,
    actualMicroUsd: number,
  ): Promise<number> {
    const base = `${this.prefix}:quota:${guildKey}`;
    const result = await this.redis.eval(
      QUOTA_SETTLE_SCRIPT,
      2,
      `${base}:total`,
      `${base}:reservations`,
      requestId,
      Math.max(0, Math.ceil(actualMicroUsd)),
    );
    return numericScalar(result);
  }

  async acquireConcurrency(requestId: string, limit: number, leaseMs: number): Promise<boolean> {
    const now = this.now();
    const result = await this.redis.eval(
      CONCURRENCY_ACQUIRE_SCRIPT,
      1,
      `${this.prefix}:concurrency`,
      now,
      now + leaseMs,
      limit,
      requestId,
    );
    return numericScalar(result) === 1;
  }

  async releaseConcurrency(requestId: string): Promise<void> {
    await this.redis.eval(CONCURRENCY_RELEASE_SCRIPT, 1, `${this.prefix}:concurrency`, requestId);
  }
}

function numericTuple(value: unknown, length: 2): [number, number];
function numericTuple(value: unknown, length: 3): [number, number, number];
function numericTuple(value: unknown, length: 2 | 3): [number, number] | [number, number, number] {
  if (!Array.isArray(value) || value.length < length) {
    throw new AiFoundationError('internal_error');
  }
  if (length === 2) return [numericScalar(value[0]), numericScalar(value[1])];
  return [numericScalar(value[0]), numericScalar(value[1]), numericScalar(value[2])];
}

function numericScalar(value: unknown): number {
  const numberValue =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(numberValue)) throw new AiFoundationError('internal_error');
  return numberValue;
}
