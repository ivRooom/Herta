import {
  clearAiUserModelPreference,
  getAiUsageAnalytics,
  getAiUserModelPreference,
  recordAiGenerationEvent,
  setAiUserModelPreference,
  type PrismaClient,
} from '@herta/db';
import { createLogger, type Logger } from '@herta/logger';
import { aiManifest } from '@herta/plugin-catalog';
import {
  resolveAiArtifactConfig,
  resolveAiArtifactIntent,
} from '@herta/plugin-catalog/ai-artifact';
import type { AiTelemetryEvent } from '@herta/plugin-catalog/ai-service';
import {
  AI_MODEL_PROFILES,
  AI_SUPPORTED_PROVIDERS,
  isAiModelProfile,
  isAiProvider,
  type AiModelProfile,
  type AiProviderName,
  type AiRuntimeSelectionOverride,
} from '@herta/plugin-catalog/ai-runtime-policy';
import {
  definePlugin,
  type CommandHandler,
  type PluginEventHandler,
  type PluginRuntimeContext,
} from '@herta/plugin-sdk';
import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type Message,
} from 'discord.js';
import { Redis } from 'ioredis';
import { clearAkinatorGuildSessions, createAkinatorCommandHandler } from '../ai/akinator-game.js';
import { AiArtifactRuntime } from '../ai/artifact-runtime.js';
import {
  getVerifiedAiReplyContext,
  isAiArtifactMessageCandidate,
  normalizeAiTriggerRoleId,
  resolveDiscordMentions,
  stripBotMention,
  verifyAiReplyToBot,
  type AiArtifactDiscordMessage,
  type AiMentionDisplayNameKind,
} from '../ai/artifact-message-handler.js';
import {
  EXPLICIT_SOURCE_REQUEST_PATTERN,
  handleAiConversationMessage,
  validateDiscordConversationReply,
} from '../ai/conversation-message-handler.js';
import {
  withAiDirectReplyCodeExecutionContext,
  withAiDirectReplyContext,
  withAiDirectReplyImageGenerationContext,
} from '../ai/direct-reply-context.js';
import { createAiFoundationRuntime } from '../ai/factory.js';
import { withAiJmaWeatherGroundingContext } from '../ai/jma-weather-service.js';
import {
  KnowledgeGatewaySourceStore,
  formatKnowledgeGatewaySources,
  resolveKnowledgeGatewayClient,
  type KnowledgeGatewayClient,
} from '../ai/knowledge-gateway.js';
import type { AiRuntimeGenerationService } from '../ai/runtime-service.js';
import { withAiRuntimeOverrideContext } from '../ai/runtime-override-context.js';
import { startAiTypingIndicator } from '../ai/typing-indicator.js';

export interface AiPluginConfig {
  enabled: boolean;
  triggerRoleId?: string | null;
  imageGenerationEnabled?: boolean;
  codeExecutionEnabled?: boolean;
  weatherGroundingEnabled?: boolean;
  premiumModelRoleId?: string | null;
  mcpEnabled?: boolean;
  /**
   * Knowledge gateway opt-in (#321 / #1298): when true, plain conversation
   * candidates are first offered to the platform gateway, which answers from
   * the guild's past-conversation Memory corpus. The gateway endpoint and
   * shared secret live in the runtime environment
   * (HERTA_KNOWLEDGE_GATEWAY_URL / HERTA_KNOWLEDGE_GATEWAY_SECRET), never in
   * Guild config. Field name is provisional (DESIGN U9), following the
   * mcpEnabled explicit opt-in pattern.
   */
  knowledgeGatewayEnabled?: boolean;
  /**
   * Guild-level runtime pin (provider + optional model profile), managed by server admins.
   * The global ai.runtime setting stays a single server-wide value; this pin is how a
   * provider rollout is limited to one guild (e.g. the Bedrock pilot, issue #320) without a
   * per-guild runtime table. Absent/null means "no pin" (existing behavior).
   */
  providerOverride?: string | null;
  modelProfileOverride?: string | null;
}

export interface NormalizedAiPluginConfig {
  enabled: boolean;
  triggerRoleId: string | null;
  imageGenerationEnabled: boolean;
  codeExecutionEnabled: boolean;
  weatherGroundingEnabled: boolean;
  premiumModelRoleId: string | null;
  mcpEnabled: boolean;
  knowledgeGatewayEnabled: boolean;
  providerOverride: AiProviderName | null;
  modelProfileOverride: AiModelProfile | null;
}

/** 既定は従来どおり全機能有効(`!== false`)。古いGuild configに新フィールドが無くても壊れない。
 * `mcpEnabled`と`knowledgeGatewayEnabled`は新しい外部連携機能のため例外的に既定OFF
 * (`=== true`の明示opt-inのみ)。 */
export function normalizeAiPluginConfig(value: AiPluginConfig): NormalizedAiPluginConfig {
  return {
    enabled: value.enabled === true,
    triggerRoleId: normalizeAiTriggerRoleId(value.triggerRoleId ?? null),
    imageGenerationEnabled: value.imageGenerationEnabled !== false,
    codeExecutionEnabled: value.codeExecutionEnabled !== false,
    weatherGroundingEnabled: value.weatherGroundingEnabled !== false,
    premiumModelRoleId: normalizeAiTriggerRoleId(value.premiumModelRoleId ?? null),
    mcpEnabled: value.mcpEnabled === true,
    knowledgeGatewayEnabled: value.knowledgeGatewayEnabled === true,
    // Guild runtime pin: validated against the same provider/profile allowlists as the
    // per-user preference below. An unrecognized value means "no pin" rather than a hard
    // failure, mirroring resolveUserRuntimeOverride's fail-soft handling of stale rows.
    providerOverride:
      typeof value.providerOverride === 'string' && isAiProvider(value.providerOverride)
        ? value.providerOverride
        : null,
    modelProfileOverride:
      typeof value.modelProfileOverride === 'string' && isAiModelProfile(value.modelProfileOverride)
        ? value.modelProfileOverride
        : null,
  };
}

/**
 * Resolves the guild-level runtime pin to a selection override, or null when the guild has
 * no pin. A pin names a provider; the profile defaults to 'balanced' when the pin does not
 * name one (balanced is the middle profile and the only profile the Bedrock pilot registers).
 * Selection-time validation still applies downstream: pinning an unregistered combination
 * (e.g. bedrock + quality) fails closed in resolveAiRuntimeSelection.
 */
export function resolveGuildRuntimeOverride(
  config: NormalizedAiPluginConfig,
): AiRuntimeSelectionOverride | null {
  if (!config.providerOverride) return null;
  return {
    provider: config.providerOverride,
    modelProfile: config.modelProfileOverride ?? 'balanced',
  };
}

type AiPluginRuntimeContext = PluginRuntimeContext<AiPluginConfig, Client, PrismaClient>;

interface AiArtifactFeatureOverrides {
  imageGenerationEnabled?: boolean;
  codeExecutionEnabled?: boolean;
}

interface AiPluginSharedRuntime {
  artifactRuntime: AiArtifactRuntime;
  createArtifactRuntime(
    generationService: AiRuntimeGenerationService,
    directReplyContext?: string | null,
    featureOverrides?: AiArtifactFeatureOverrides,
  ): AiArtifactRuntime;
  generationService: AiRuntimeGenerationService;
}

let sharedRuntimePromise: Promise<AiPluginSharedRuntime | null> | undefined;
let sharedRedis: Redis | undefined;
let sharedRuntimeLogger: Logger | undefined;
const enabledGuilds = new Set<string>();

export const aiPlugin = definePlugin<AiPluginConfig, Client, PrismaClient>({
  manifest: aiManifest,
  async onEnable(context) {
    enabledGuilds.add(context.guildId);

    const triggerRoleId = normalizeAiTriggerRoleId(context.config.triggerRoleId);
    if (triggerRoleId && !messageContentIntentEnabled()) {
      context.logger.warn(
        { guildId: context.guildId, triggerRoleConfigured: true },
        'AI Role mention triggerにはDISCORD_ENABLE_MESSAGE_CONTENT_INTENT=trueが必要です',
      );
    }
  },
  async onDisable(context) {
    enabledGuilds.delete(context.guildId);
    clearAkinatorGuildSessions(context.guildId);
    if (enabledGuilds.size === 0) await closeSharedRuntime();
  },
  provideCommands(context) {
    const akinator = createAkinatorCommandHandler(aiManifest.commands[0]!, async () => {
      const runtime = await getSharedRuntime(context);
      return runtime?.generationService ?? null;
    });
    const ai: CommandHandler<ChatInputCommandInteraction> = {
      definition: aiManifest.commands[1]!,
      async execute(interaction) {
        await executeAiCommand(context as AiPluginRuntimeContext, interaction);
      },
    };
    return [akinator, ai];
  },
  provideEvents() {
    return [
      {
        event: 'messageCreate',
        async handler(context, ...args) {
          await handleAiMessage(
            context as AiPluginRuntimeContext,
            args[0] as AiArtifactDiscordMessage | undefined,
          );
        },
      },
    ] as PluginEventHandler<AiPluginConfig, Client, PrismaClient>[];
  },
});

async function handleAiMessage(
  context: AiPluginRuntimeContext,
  message: AiArtifactDiscordMessage | undefined,
): Promise<void> {
  const config = normalizeAiPluginConfig(context.config);
  if (!config.enabled) return;

  const botUserId = context.client.user?.id ?? null;
  if (!message || !botUserId || message.guildId !== context.guildId) return;

  const triggerRoleId = config.triggerRoleId;
  const wasCandidateBeforeReplyVerification = isAiArtifactMessageCandidate(
    message,
    botUserId,
    triggerRoleId,
  );
  if (message.reference?.messageId) {
    await verifyAiReplyToBot(message, botUserId);
  }
  if (
    !wasCandidateBeforeReplyVerification &&
    !isAiArtifactMessageCandidate(message, botUserId, triggerRoleId)
  ) {
    return;
  }

  const typingIndicator = startAiTypingIndicator(message, botUserId, context.logger, triggerRoleId);
  const handlerMessage = withDiscordMentionResolver(
    normalizeConfiguredRoleTriggerMessage(message, botUserId, triggerRoleId),
    (message as unknown as Message).guild ?? null,
  );
  try {
    // Knowledge gateway pre-route (#321 / #1298 S1): only runs when the Guild
    // explicitly opted in AND the gateway is configured in the environment.
    // With the flag OFF (the default) this returns 'continue' immediately and
    // the legacy composition below runs exactly as before.
    if (
      (await tryKnowledgeGatewayRoute(context, config, handlerMessage, botUserId)) === 'handled'
    ) {
      return;
    }
    const runtime = await getSharedRuntime(context);
    const directReplyContext = getVerifiedAiReplyContext(message);
    // Guild pin wins over the per-user preference: the pin is how an admin confines a
    // provider rollout to one guild (e.g. the Bedrock pilot), so a personal preference
    // must not bypass it. Guilds without a pin keep the per-user behavior unchanged.
    const runtimeOverride =
      resolveGuildRuntimeOverride(config) ??
      (await resolveUserRuntimeOverride(context, message.author.id));
    const baseGenerationService = runtime?.generationService
      ? withAiDirectReplyContext(runtime.generationService, directReplyContext)
      : null;
    const weatherWrapped =
      baseGenerationService && config.weatherGroundingEnabled
        ? withAiJmaWeatherGroundingContext(baseGenerationService, {
            onLookupFailed: ({ areaDisplayName, errorName }) =>
              context.logger.warn(
                {
                  guildId: context.guildId,
                  areaDisplayName,
                  errorName,
                  result: 'jma_lookup_failed',
                },
                'JMA天気データの取得に失敗しました',
              ),
          })
        : baseGenerationService;
    const generationService = weatherWrapped
      ? withAiRuntimeOverrideContext(weatherWrapped, runtimeOverride)
      : weatherWrapped;
    let artifactRuntime = runtime?.artifactRuntime ?? null;
    const needsScopedArtifactRuntime =
      Boolean(directReplyContext) ||
      Boolean(runtimeOverride) ||
      !config.imageGenerationEnabled ||
      !config.codeExecutionEnabled;
    if (runtime && generationService && needsScopedArtifactRuntime) {
      artifactRuntime = runtime.createArtifactRuntime(generationService, directReplyContext, {
        imageGenerationEnabled: config.imageGenerationEnabled,
        codeExecutionEnabled: config.codeExecutionEnabled,
      });
    }
    const result = await handleAiConversationMessage(handlerMessage, {
      runtime: artifactRuntime,
      generationService,
      botUserId,
      getAiPluginConfig: async (guildId) =>
        guildId === context.guildId
          ? ({ enabled: config.enabled, mcpEnabled: config.mcpEnabled } as Record<string, unknown>)
          : null,
    });

    if (result.status === 'handled') {
      context.logger.info(
        {
          guildId: context.guildId,
          intent: result.intent,
          responseMode: result.responseMode ?? null,
          groundingState: result.groundingState ?? null,
          result: 'handled',
        },
        'AI Discord requestを処理しました',
      );
    } else if (result.status === 'failed') {
      context.logger.warn(
        { guildId: context.guildId, category: result.category, result: 'failed' },
        'AI Discord requestを安全に処理できませんでした',
      );
    }
  } catch (error) {
    // Discord SDK errors can carry request payload details. Never pass the raw error object to
    // structured logging because conversation text or attachment bytes can be retained there.
    context.logger.warn(
      {
        guildId: context.guildId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        result: 'delivery_failed',
      },
      'AI Discord deliveryに失敗しました',
    );
  } finally {
    typingIndicator.stop();
  }
}

let knowledgeGatewayClientCache: KnowledgeGatewayClient | null | undefined;
const knowledgeGatewaySourceStore = new KnowledgeGatewaySourceStore();

function getKnowledgeGatewayClient(): KnowledgeGatewayClient | null {
  knowledgeGatewayClientCache ??= resolveKnowledgeGatewayClient(process.env);
  return knowledgeGatewayClientCache;
}

/**
 * Knowledge gateway pre-route (#321 / #1298 S1, DESIGN §2).
 *
 * Runs only for Guilds that opted in via `knowledgeGatewayEnabled`; every
 * failure mode (gateway unconfigured, `status: "fallback"`, transport error,
 * unresolvable channel permissions) returns 'continue' so the legacy
 * generation path answers instead — member-facing replies never stop here.
 * Sources from a gateway answer are kept internally (never attached to the
 * answer) and are shown only when a later turn explicitly asks for them,
 * reusing the conversation handler's source-request detection.
 */
async function tryKnowledgeGatewayRoute(
  context: AiPluginRuntimeContext,
  config: NormalizedAiPluginConfig,
  message: AiArtifactDiscordMessage,
  botUserId: string,
): Promise<'handled' | 'continue'> {
  if (!config.knowledgeGatewayEnabled) return 'continue';
  try {
    const client = getKnowledgeGatewayClient();
    if (!client) return 'continue';

    const text = (
      await resolveDiscordMentions(stripBotMention(message.content, botUserId), message)
    ).trim();
    if (!text) return 'continue';

    // Source-request turn: present the stored sources for the referenced
    // gateway answer without a new model call (DESIGN §2.4). When nothing is
    // stored, fall through to the legacy path rather than inventing sources.
    const referencedMessageId = message.reference?.messageId ?? null;
    if (referencedMessageId && EXPLICIT_SOURCE_REQUEST_PATTERN.test(text)) {
      const sources = knowledgeGatewaySourceStore.get(referencedMessageId);
      if (sources) {
        await message.reply({
          content: formatKnowledgeGatewaySources(sources, (channelId) => {
            const channel = context.client.channels.cache.get(channelId);
            return channel && 'name' in channel && typeof channel.name === 'string'
              ? channel.name
              : null;
          }),
          allowedMentions: { parse: [] },
        });
        return 'handled';
      }
    }

    // Provisional (DESIGN U7): artifact / image / code-execution candidates
    // stay on the legacy path; only plain conversation goes to the gateway.
    if (resolveAiArtifactIntent(text) !== 'chat') return 'continue';

    const guildId = message.guildId;
    const channelId = message.channelId ?? null;
    if (!guildId || !channelId) return 'continue';

    const accessibleChannelIds = computeAccessibleChannelIds(
      context.client,
      guildId,
      message.author.id,
    );
    if (!accessibleChannelIds) {
      // Fail-closed (DESIGN §2.5): an unresolvable permission set must not
      // be sent as an empty list — the legacy path answers instead.
      context.logger.warn(
        { guildId: context.guildId, result: 'knowledge_gateway_channels_unresolved' },
        '知識ゲートウェイ用の閲覧可能チャンネルを計算できなかったため従来経路で生成します',
      );
      return 'continue';
    }

    const result = await client.ask({
      guildId,
      channelId,
      askerDiscordId: message.author.id,
      text,
      accessibleChannelIds,
      hasCodeBlock: text.includes('```'),
      // Provisional (DESIGN U6/U8): the current message abstraction does
      // not expose attachments, thread depth or an admin-channel marker,
      // so these stay at the contract defaults in S1.
      hasAttachment: false,
      threadDepth: 0,
      inAdminChannel: false,
      dissatisfiedWithPrevious: false,
    });
    if (result.kind === 'fallback') {
      context.logger.info(
        {
          guildId: context.guildId,
          route: 'knowledge_gateway',
          gatewayReason: result.gatewayReason ?? null,
          reason: result.reason,
          result: 'fallback',
        },
        '知識ゲートウェイがfallbackのため従来経路で生成します',
      );
      return 'continue';
    }

    const sent = await message.reply({
      content: validateDiscordConversationReply(result.answer),
      allowedMentions: { parse: [] },
    });
    const sentId = (sent as { id?: unknown } | null)?.id;
    if (typeof sentId === 'string') {
      knowledgeGatewaySourceStore.set(sentId, result.sources);
    }
    context.logger.info(
      {
        guildId: context.guildId,
        route: 'knowledge_gateway',
        tier: result.tier,
        escalated: result.escalated,
        result: 'handled',
      },
      '知識ゲートウェイ経由で回答しました',
    );
    return 'handled';
  } catch (error) {
    context.logger.warn(
      {
        guildId: context.guildId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        result: 'knowledge_gateway_error',
      },
      '知識ゲートウェイ試行に失敗したため従来経路で生成します',
    );
    return 'continue';
  }
}

/**
 * Computes the channels the asker may view, using Discord's own permission
 * resolution (roles + channel overwrites) via discord.js `permissionsFor`.
 * Returns null when the set cannot be computed — the guild is not cached,
 * or nothing resolves (e.g. the member is not cached) — so the caller can
 * distinguish "cannot compute" from a genuinely empty set (DESIGN §2.5).
 * Provisional (DESIGN U5): computed per request, no cache yet.
 */
function computeAccessibleChannelIds(
  client: Client,
  guildId: string,
  askerId: string,
): string[] | null {
  const guild = client.guilds.cache.get(guildId);
  if (!guild) return null;
  const channelIds: string[] = [];
  for (const channel of guild.channels.cache.values()) {
    try {
      if (channel.permissionsFor(askerId)?.has(PermissionFlagsBits.ViewChannel)) {
        channelIds.push(channel.id);
      }
    } catch {
      // Channel kinds without permission overwrites are not corpus channels.
    }
  }
  return channelIds.length > 0 ? channelIds : null;
}

/** 保存済みの個人設定を読み、provider/modelProfileとして依然有効な場合だけoverrideとして返す。 */
async function resolveUserRuntimeOverride(
  context: AiPluginRuntimeContext,
  userId: string,
): Promise<AiRuntimeSelectionOverride | null> {
  try {
    const preference = await getAiUserModelPreference(context.prisma, context.guildId, userId);
    if (!preference) return null;
    if (!isAiProvider(preference.provider) || !isAiModelProfile(preference.modelProfile)) {
      return null;
    }
    return { provider: preference.provider, modelProfile: preference.modelProfile };
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId, userId, result: 'preference_lookup_failed' },
      'AIモデル個人設定の取得に失敗しました',
    );
    return null;
  }
}

const AI_PROVIDER_LABELS: Record<AiProviderName, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
  google: 'Google (Gemini)',
  moonshot: 'Moonshot (Kimi)',
  xai: 'xAI (Grok)',
  deepseek: 'DeepSeek',
  bedrock: 'Amazon Bedrock (Claude)',
};

const AI_MODEL_PROFILE_LABELS: Record<AiModelProfile, string> = {
  quality: '高品質 (quality)',
  balanced: 'バランス (balanced)',
  economy: '経済的 (economy)',
};

async function executeAiModelCommand(
  context: AiPluginRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guildId || interaction.guildId !== context.guildId) {
    await interaction.reply({
      content: 'サーバー内でのみ利用できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const config = normalizeAiPluginConfig(context.config);
  if (!config.enabled) {
    await interaction.reply({
      content: 'Herta AIは現在このサーバーで無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const action = interaction.options.getString('action', true);

  if (action === 'show') {
    const preference = await getAiUserModelPreference(
      context.prisma,
      context.guildId,
      interaction.user.id,
    );
    const content = preference
      ? `現在の個人設定: **${AI_PROVIDER_LABELS[preference.provider as AiProviderName] ?? preference.provider}** / **${AI_MODEL_PROFILE_LABELS[preference.modelProfile as AiModelProfile] ?? preference.modelProfile}**`
      : '個人設定は未設定です（サーバー既定のモデルを使用しています）。';
    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    return;
  }

  if (action === 'clear') {
    const cleared = await clearAiUserModelPreference(
      context.prisma,
      context.guildId,
      interaction.user.id,
    );
    await interaction.reply({
      content: cleared
        ? '個人設定を解除しました。サーバー既定のモデルに戻ります。'
        : '個人設定は元々ありません。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // action === 'set'
  const providerInput = interaction.options.getString('provider');
  const profileInput = interaction.options.getString('profile');
  if (!providerInput || !profileInput) {
    await interaction.reply({
      content: 'action:setではproviderとprofileの両方を指定してください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  if (!isAiProvider(providerInput) || !isAiModelProfile(profileInput)) {
    await interaction.reply({
      content: `providerは${AI_SUPPORTED_PROVIDERS.join('/')}、profileは${AI_MODEL_PROFILES.join('/')}から選択してください。`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (profileInput === 'quality') {
    const hasPremiumRole =
      Boolean(config.premiumModelRoleId) &&
      (Array.isArray(interaction.member?.roles)
        ? interaction.member.roles.includes(config.premiumModelRoleId!)
        : (interaction.member?.roles?.cache?.has(config.premiumModelRoleId!) ?? false));
    if (!hasPremiumRole) {
      await interaction.reply({
        content: config.premiumModelRoleId
          ? '高品質 (quality) モデルの利用には専用Roleが必要です。'
          : '高品質 (quality) モデルは現在このサーバーで誰も利用できません（管理者がRole未設定のため）。',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
  }

  await setAiUserModelPreference(context.prisma, {
    guildId: context.guildId,
    userId: interaction.user.id,
    provider: providerInput,
    modelProfile: profileInput,
  });
  await interaction.reply({
    content: `個人設定を更新しました: **${AI_PROVIDER_LABELS[providerInput]}** / **${AI_MODEL_PROFILE_LABELS[profileInput]}**`,
    flags: MessageFlags.Ephemeral,
  });
}

async function executeAiCommand(
  context: AiPluginRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'model') {
    await executeAiModelCommand(context, interaction);
    return;
  }
  if (subcommand === 'usage') {
    await executeAiUsageCommand(context, interaction);
    return;
  }
  await executeAiAskCommand(context, interaction);
}

function formatUsdMicro(estimatedCostUsd: number): string {
  return `$${estimatedCostUsd.toFixed(estimatedCostUsd < 1 ? 4 : 2)}`;
}

function formatSuccessRate(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

async function executeAiUsageCommand(
  context: AiPluginRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guildId || interaction.guildId !== context.guildId) {
    await interaction.reply({
      content: 'サーバー内でのみ利用できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const hasPermission =
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
  if (!hasPermission) {
    await interaction.reply({
      content: 'このコマンドは「サーバーの管理」権限を持つユーザーだけが利用できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const days = interaction.options.getInteger('days') ?? 7;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const analytics = await getAiUsageAnalytics(context.prisma, {
      days,
      guildIds: [context.guildId],
    });

    const embed = new EmbedBuilder()
      .setTitle('📊 Herta AI Usage')
      .setColor(0x7c6df2)
      .addFields(
        {
          name: '今日',
          value: `${analytics.today.total.toLocaleString('ja-JP')}件（成功${analytics.today.succeeded.toLocaleString('ja-JP')} / 失敗${analytics.today.failed.toLocaleString('ja-JP')}）`,
          inline: true,
        },
        {
          name: '直近7日',
          value: `${analytics.last7Days.total.toLocaleString('ja-JP')}件（成功率${formatSuccessRate(analytics.last7Days.successRate)}）`,
          inline: true,
        },
        {
          name: `指定期間（${analytics.rangeDays}日）`,
          value: `${analytics.range.total.toLocaleString('ja-JP')}件・成功率${formatSuccessRate(analytics.range.successRate)}\n推定コスト: **${formatUsdMicro(analytics.range.estimatedCostUsd)}**`,
          inline: false,
        },
      );

    if (analytics.byProvider.length > 0) {
      const lines = analytics.byProvider.map(
        (provider) =>
          `**${provider.provider}** — ${provider.total.toLocaleString('ja-JP')}件・成功率${formatSuccessRate(provider.successRate)}・${formatUsdMicro(provider.estimatedCostUsd)}\n` +
          `  入力${provider.inputTokens.toLocaleString('ja-JP')} / 出力${provider.outputTokens.toLocaleString('ja-JP')} tokens`,
      );
      embed.addFields({ name: 'プロバイダ別', value: lines.join('\n'), inline: false });
    }

    if (analytics.errors.length > 0) {
      const lines = analytics.errors
        .slice(0, 5)
        .map((error) => `\`${error.errorCategory}\` — ${error.total.toLocaleString('ja-JP')}件`);
      embed.addFields({ name: 'エラー上位', value: lines.join('\n'), inline: false });
    }

    embed.setFooter({
      text: `${analytics.timeZone} · ${new Date(analytics.generatedAt).toLocaleString('ja-JP')}時点`,
    });

    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    context.logger.warn(
      {
        guildId: context.guildId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        result: 'usage_query_failed',
      },
      'AI利用状況の取得に失敗しました',
    );
    await interaction
      .editReply({ content: '利用状況の取得に失敗しました。しばらくしてから再度お試しください。' })
      .catch(() => undefined);
  }
}

/**
 * `/ai ask`はmention無しでメッセージ会話経路を呼び出す入り口。既存のcandidate判定・strip処理を
 * そのまま再利用するため、実在のmentionメッセージと同じ形（botへのmention token入りcontent、
 * mentions.users.has(botUserId) === true）の合成messageを組み立てて同じhandlerへ渡す。
 */
async function executeAiAskCommand(
  context: AiPluginRuntimeContext,
  interaction: ChatInputCommandInteraction,
): Promise<void> {
  if (!interaction.guildId || interaction.guildId !== context.guildId) {
    await interaction.reply({
      content: 'サーバー内でのみ利用できます。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const config = normalizeAiPluginConfig(context.config);
  if (!config.enabled) {
    await interaction.reply({
      content: 'Herta AIは現在このサーバーで無効です。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const botUserId = context.client.user?.id ?? null;
  if (!botUserId) {
    await interaction.reply({
      content: '現在Herta AIを利用できません。しばらくしてから再度お試しください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const prompt = interaction.options.getString('prompt', true).trim();
  if (!prompt) {
    await interaction.reply({
      content: 'promptを入力してください。',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  const guildId = interaction.guildId;
  const syntheticMessage: AiArtifactDiscordMessage = {
    guildId,
    channelId: interaction.channelId,
    content: `<@${botUserId}> ${prompt}`,
    webhookId: null,
    author: { id: interaction.user.id, bot: false },
    member: interaction.member ?? null,
    mentions: {
      users: { has: (userId: string) => userId === botUserId },
      roles: { has: () => false },
    },
    reference: null,
    resolveMentionDisplayName: createDiscordMentionResolver(interaction.guild),
    async reply(options) {
      return interaction.editReply(options as Parameters<typeof interaction.editReply>[0]);
    },
  };

  try {
    const runtime = await getSharedRuntime(context);
    if (!runtime?.generationService) {
      await interaction.editReply({
        content: '現在Herta AIを利用できません。しばらくしてから再度お試しください。',
      });
      return;
    }

    // Same precedence as handleAiMessage: a guild pin overrides the per-user preference.
    const runtimeOverride =
      resolveGuildRuntimeOverride(config) ??
      (await resolveUserRuntimeOverride(context, interaction.user.id));
    const weatherWrapped = config.weatherGroundingEnabled
      ? withAiJmaWeatherGroundingContext(runtime.generationService, {
          onLookupFailed: ({ areaDisplayName, errorName }) =>
            context.logger.warn(
              { guildId, areaDisplayName, errorName, result: 'jma_lookup_failed' },
              'JMA天気データの取得に失敗しました',
            ),
        })
      : runtime.generationService;
    const generationService = withAiRuntimeOverrideContext(weatherWrapped, runtimeOverride);
    const artifactRuntime = runtime.createArtifactRuntime(generationService, null, {
      imageGenerationEnabled: config.imageGenerationEnabled,
      codeExecutionEnabled: config.codeExecutionEnabled,
    });

    const result = await handleAiConversationMessage(syntheticMessage, {
      runtime: artifactRuntime,
      generationService,
      botUserId,
      getAiPluginConfig: async (lookupGuildId) =>
        lookupGuildId === context.guildId
          ? ({ enabled: config.enabled, mcpEnabled: config.mcpEnabled } as Record<string, unknown>)
          : null,
    });

    if (result.status === 'ignored') {
      await interaction.editReply({ content: '現在Herta AIを利用できません。' });
    } else if (result.status === 'handled') {
      context.logger.info(
        { guildId: context.guildId, intent: result.intent, result: 'handled', source: 'ai.ask' },
        'AI Discord requestを処理しました',
      );
    }
  } catch (error) {
    context.logger.warn(
      {
        guildId: context.guildId,
        errorName: error instanceof Error ? error.name : 'UnknownError',
        result: 'delivery_failed',
        source: 'ai.ask',
      },
      'AI Discord deliveryに失敗しました',
    );
    await interaction
      .editReply({ content: 'AIの応答中にエラーが発生しました。' })
      .catch(() => undefined);
  }
}

/**
 * #1318: メッセージの Guild から mention の表示名を解決する resolver を付与する。
 * `AiArtifactDiscordMessage` は Discord 本体から切り離された抽象化のため、表示名の
 * 解決経路はこのアダプタ層でだけ持つ。同一メッセージ内の同一 ID は1回だけ解決する。
 */
function withDiscordMentionResolver(
  message: AiArtifactDiscordMessage,
  guild: Guild | null | undefined,
): AiArtifactDiscordMessage {
  return {
    ...message,
    resolveMentionDisplayName: createDiscordMentionResolver(guild),
  };
}

function createDiscordMentionResolver(
  guild: Guild | null | undefined,
): (kind: AiMentionDisplayNameKind, id: string) => Promise<string | null> {
  const pendingByKey = new Map<string, Promise<string | null>>();
  return (kind, id) => {
    const key = `${kind}:${id}`;
    const pending = pendingByKey.get(key);
    if (pending) return pending;
    const next = resolveDiscordMentionDisplayName(guild, kind, id);
    pendingByKey.set(key, next);
    return next;
  };
}

async function resolveDiscordMentionDisplayName(
  guild: Guild | null | undefined,
  kind: AiMentionDisplayNameKind,
  id: string,
): Promise<string | null> {
  if (!guild) return null;
  try {
    if (kind === 'user') {
      const member =
        guild.members.cache.get(id) ?? (await guild.members.fetch(id).catch(() => null));
      return member?.displayName ?? null;
    }
    if (kind === 'role') {
      const role = guild.roles.cache.get(id) ?? (await guild.roles.fetch(id).catch(() => null));
      return role?.name ?? null;
    }
    const channel =
      guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
    return channel && 'name' in channel && typeof channel.name === 'string' ? channel.name : null;
  } catch {
    return null;
  }
}

/**
 * Existing conversation/artifact handlers intentionally keep Herta user-mention semantics as
 * their internal contract. After the configured Role mention has been server-side verified, adapt
 * only that trusted trigger token into the same internal form. Arbitrary Role text never reaches
 * this adapter because candidate verification requires both Discord mention metadata and `<@&id>`.
 */
function normalizeConfiguredRoleTriggerMessage(
  message: AiArtifactDiscordMessage,
  botUserId: string,
  triggerRoleId: string | null,
): AiArtifactDiscordMessage {
  if (
    !triggerRoleId ||
    !message.mentions.roles?.has(triggerRoleId) ||
    !message.content.includes(`<@&${triggerRoleId}>`)
  ) {
    return message;
  }

  const content = message.content.replace(
    new RegExp(`<@&${triggerRoleId}>`, 'g'),
    `<@${botUserId}>`,
  );
  return {
    guildId: message.guildId,
    channelId: message.channelId,
    content,
    webhookId: message.webhookId,
    author: message.author,
    member: message.member,
    mentions: {
      users: {
        has: (userId: string) => userId === botUserId || message.mentions.users.has(userId),
      },
      roles: message.mentions.roles,
    },
    reference: message.reference,
    fetchReference: message.fetchReference ? message.fetchReference.bind(message) : undefined,
    reply: message.reply.bind(message),
  };
}

function messageContentIntentEnabled(): boolean {
  const value = process.env['DISCORD_ENABLE_MESSAGE_CONTENT_INTENT']?.trim().toLowerCase();
  return value === 'true' || value === '1';
}

async function getSharedRuntime(
  context: AiPluginRuntimeContext,
): Promise<AiPluginSharedRuntime | null> {
  if (!sharedRuntimePromise) {
    const pending = createSharedRuntime(context).catch((error: unknown) => {
      getSharedRuntimeLogger().warn(
        {
          initializingGuildId: context.guildId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'AI runtimeの初期化に失敗しました',
      );
      return null;
    });
    sharedRuntimePromise = pending;
    const runtime = await pending;
    if (!runtime && sharedRuntimePromise === pending) sharedRuntimePromise = undefined;
    return runtime;
  }
  return sharedRuntimePromise;
}

async function recordAiUsageAnalytics(
  prisma: PrismaClient,
  logger: Logger,
  event: AiTelemetryEvent,
): Promise<void> {
  try {
    await recordAiGenerationEvent(prisma, {
      guildId: event.guildId,
      provider: event.provider,
      model: event.model,
      modelProfile: event.modelProfile,
      feature: event.feature,
      resultCategory: event.resultCategory,
      errorCategory: event.errorCategory,
      inputTokens: event.inputTokens,
      outputTokens: event.outputTokens,
      totalTokens: event.totalTokens,
      estimatedCostUsd: event.estimatedCost,
      durationMs: event.latencyMs,
    });
  } catch (error) {
    logger.warn(
      {
        err: error,
        provider: event.provider,
        feature: event.feature,
      },
      'AI利用状況の記録に失敗しました',
    );
  }
}

async function createSharedRuntime(
  context: AiPluginRuntimeContext,
): Promise<AiPluginSharedRuntime | null> {
  const logger = getSharedRuntimeLogger();
  const redisUrl = process.env['REDIS_URL']?.trim();
  if (!redisUrl) {
    logger.warn(
      { initializingGuildId: context.guildId },
      'REDIS_URLが未設定のためAI runtimeを有効化できません',
    );
    return null;
  }

  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableReadyCheck: true,
  });
  redis.on('error', () => {
    logger.warn('AI guard用Redis接続でエラーが発生しました');
  });

  const bootstrap = await createAiFoundationRuntime({
    prisma: context.prisma,
    redis,
    env: process.env,
    telemetry: (event) => {
      // The Foundation runtime is process-wide. Never use a Guild-scoped Plugin logger here,
      // otherwise the first Guild that initializes the runtime would be attached to all events.
      logger.info(event, 'AI Foundation telemetry');
      void recordAiUsageAnalytics(context.prisma, logger, event);
    },
  });
  if (!bootstrap.service) {
    redis.disconnect();
    logger.info(
      { status: bootstrap.status, credentialSource: bootstrap.credentialSource },
      'AI runtimeはserver-side gateにより無効です',
    );
    return null;
  }
  if (enabledGuilds.size === 0) {
    redis.disconnect();
    return null;
  }

  let artifactConfig;
  try {
    artifactConfig = resolveAiArtifactConfig(process.env);
  } catch (error) {
    redis.disconnect();
    throw error;
  }
  if (enabledGuilds.size === 0) {
    redis.disconnect();
    return null;
  }

  sharedRedis = redis;
  logger.info(
    {
      status: bootstrap.status,
      credentialSource: bootstrap.credentialSource,
      artifactMaxBytes: artifactConfig.maxBytes,
      artifactMaxFiles: artifactConfig.maxFiles,
      executionAvailable: Boolean(bootstrap.executionService),
      imageGenerationAvailable: Boolean(bootstrap.imageGenerationService),
    },
    'AI runtimeを初期化しました',
  );

  const createArtifactRuntime = (
    generationService: AiRuntimeGenerationService,
    directReplyContext: string | null = null,
    featureOverrides: AiArtifactFeatureOverrides = {},
  ) =>
    new AiArtifactRuntime({
      generationService,
      executionService:
        featureOverrides.codeExecutionEnabled === false
          ? undefined
          : withAiDirectReplyCodeExecutionContext(
              bootstrap.executionService ?? undefined,
              directReplyContext,
            ),
      imageGenerationService:
        featureOverrides.imageGenerationEnabled === false
          ? undefined
          : withAiDirectReplyImageGenerationContext(
              bootstrap.imageGenerationService ?? undefined,
              directReplyContext,
            ),
      artifactConfig,
      telemetry: (event) => {
        // Artifact runtime is shared for the same reason as Foundation runtime telemetry.
        logger.info(event, 'AI Artifact telemetry');
      },
    });
  const artifactRuntime = createArtifactRuntime(bootstrap.service);

  return {
    artifactRuntime,
    createArtifactRuntime,
    generationService: bootstrap.service,
  };
}

function getSharedRuntimeLogger(): Logger {
  sharedRuntimeLogger ??= createLogger({
    name: 'herta-bot-ai-runtime',
    level: process.env['BOT_LOG_LEVEL'],
  });
  return sharedRuntimeLogger;
}

async function closeSharedRuntime(): Promise<void> {
  sharedRuntimePromise = undefined;
  const redis = sharedRedis;
  sharedRedis = undefined;
  if (redis) await redis.quit().catch(() => redis.disconnect());
}
