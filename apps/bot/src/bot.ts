import {
  ActivityType,
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildMember,
} from 'discord.js';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import {
  getAllCommunityPointsEntries,
  getPrismaClient,
  reconcileStaleVcRecapSessions,
  recordCommandExecution as persistCommandExecution,
  type CommandExecutionInput,
} from '@herta/db';
import { getEnabledPlugins } from '@herta/plugin-catalog';
import {
  DEFAULT_BOT_PRESENCE_CONFIG,
  HERTA_STUDIO_ROOT_DISCORD_ROLE_ID,
  HERTA_WORKER_HEARTBEAT_KEY,
  type BotPresenceConfig,
  type XpRoleSweepEvent,
} from '@herta/shared';
import type { Logger } from '@herta/logger';
import { pingCommand } from './commands/ping.js';
import { CommandRegistry } from './commands/registry.js';
import { defaultGuildPluginCache } from './plugins/cache.js';
import { GuildPluginLoader } from './plugins/loader.js';
import { createDefaultPluginRegistry } from './plugins/registry.js';
import { PluginRuntimeEventSubscriber } from './plugins/runtime-events.js';
import { BotPresenceEventSubscriber } from './presence/runtime-events.js';
import { loadStoredBotPresence } from './presence/store.js';
import { XpRoleReconciliationSubscriber } from './plugins/xp-role-reconciliation-events.js';
import { XpRoleSweepSubscriber } from './plugins/xp-role-sweep-events.js';
import { sweepGuildXpRewardRoles } from './plugins/xp-role-sweep.js';
import { getXpProfile } from './plugins/xp-level-repository.js';
import { levelForXp, normalizeXpLevelConfig } from './plugins/xp-level.js';
import {
  reconcileXpRewardRoles as reconcileXpRewardRolesForMember,
  type XpRewardRoleReconciliationResult,
} from './plugins/xp-reward-roles.js';
import { normalizeMbtiConfig } from './plugins/mbti.js';
import { normalizeOnboardingConfig } from './plugins/onboarding.js';
import {
  findOnboardingWelcomeTestSendReplay,
  listOnboardingWelcomeChannels,
  sendOnboardingWelcomeTestMessage,
  type OnboardingWelcomeChannelItem,
  type OnboardingWelcomeTestSendResult,
} from './health/onboarding-welcome.js';
import {
  findDailyBonusTestSendReplay,
  listDailyBonusTestChannels,
  sendDailyBonusTestMessage,
  type DailyBonusTestChannelItem,
  type DailyBonusTestSendInput,
  type DailyBonusTestSendResult,
} from './health/daily-bonus-test-send.js';
import { fetchPhoneChatThreadMessages, type PhoneChatThreadMessages } from './health/phone-chat.js';
import { getHertaDailyBonusCardConfigProvider } from './plugins/daily-bonus-card-config.js';
import {
  CONSENT_CUSTOM_ID_PREFIX,
  handleConsentButton,
} from './voice/vc-recap-consent-interaction.js';
import {
  reconcileMbtiRole as reconcileMbtiRoleForMember,
  type MbtiRoleReconciliationResult,
} from './plugins/mbti-roles.js';
import {
  runManualBirthdayDeliveryForGuild,
  type ManualBirthdayDeliveryInput,
  type ManualBirthdayDeliveryResult,
} from './plugins/birthday-role.js';
import { syncGuildCommands } from './plugins/sync.js';
import { forwardRawVoicePacket, initLavalinkBackend } from './music/lavalink-backend.js';
import type { SlashCommand } from './commands/registry.js';
import { DiscordHealthTracker } from './health/discord-state.js';
import {
  loadGuildConfigurationOptions,
  type GuildConfigurationOptions,
} from './health/guild-options.js';
import type { DiscordHealthObservation } from './health/types.js';
import {
  discardGameSessionIfExcluded,
  ensureGameSessionStarted,
  finishGameSession,
  finishPresenceSession,
  finishVoiceSession,
  getCommunityActivityTotals,
  incrementCommunityActivity,
  resetGameSessions,
  resetPresenceSessions,
  resetVoiceSessions,
  startGameSession,
  startPresenceSession,
  startVoiceSession,
  type CommunityActivityMetric,
} from './activity/community-activity.js';
import {
  COMMUNITY_MEMBERSHIP_SYNC_INTERVAL_MS,
  recordCommunityGuildMemberJoined,
  recordCommunityGuildMemberLeft,
  replaceCommunityGuildMembershipSnapshot,
} from './activity/community-membership.js';
import {
  upsertCommunityMemberProfile,
  upsertCommunityMemberProfiles,
  type CommunityMemberProfileSnapshotEntry,
} from './activity/community-member-profiles.js';
import { computeCharScoreUnits } from './activity/char-score.js';
import {
  communityPointsRatesFromConfig,
  gameActivityIdentityKey,
  hasMessageCooldownElapsed,
  normalizeActivityRulesConfig,
  selectPrimaryGameActivity,
  shouldCountCommandPoints,
  shouldCountGamePresence,
  shouldCountLfgPoints,
  shouldCountMessage,
  shouldCountOnlinePresence,
  shouldCountPollPoints,
  shouldCountTeamSplitPoints,
  shouldCountVoice,
  type ActivityRulesConfig,
  type PrimaryGameActivity,
} from './activity/activity-rules.js';
import {
  collectActivityDailyRows,
  pushActivityDailyToIvrmWeb,
  resolveActivityDailySyncConfig,
  type ActivityDailySyncConfig,
} from './plugins/community-activity-daily-ivrm-sync.js';
import {
  collectGameActivityDailyRows,
  pushGameActivityDailyToIvrmWeb,
} from './plugins/community-game-activity-daily-ivrm-sync.js';
import {
  pushActivityStatsToIvrmWeb,
  resolveActivityIvrmSyncConfig,
  type ActivityIvrmSyncConfig,
} from './plugins/community-activity-ivrm-sync.js';
import {
  latestClosedActivityXpWindow,
  resolveActivityXpEmitterConfig,
  sendActivityXpOutboxPayload,
  type ActivityXpEmitterConfig,
} from './plugins/activity-xp-ivrm-emitter.js';
import {
  collectActivityXpPayloads,
  enqueueActivityXpPayloads,
  listDueActivityXpOutboxRows,
  markActivityXpOutboxDropped,
  markActivityXpOutboxRetry,
  markActivityXpOutboxSent,
  touchActivityXpOutboxAuthFailure,
} from './plugins/activity-xp-outbox-repository.js';
import { reportActivityXpEmitterStatus } from './plugins/activity-xp-emitter-status.js';
import { searchGuildMemberOptions, type GuildMemberOption } from './health/guild-members.js';
import type {
  ValorantPortalChannelOption,
  ValorantPortalMemberInfo,
  ValorantPortalVoiceChannelSnapshot,
} from './plugins/valorant-portal-api.js';
import {
  getGuildBotProfile as getDiscordGuildBotProfile,
  updateGuildBotProfile as updateDiscordGuildBotProfile,
  type GuildBotProfile,
  type GuildBotProfileUpdate,
} from './profile/guild-bot-profile.js';

function resolveErrorName(error: unknown): string {
  if (error instanceof Error && error.name.trim()) return error.name;
  return 'UnknownError';
}

function namedError(name: string): Error {
  const error = new Error(name);
  error.name = name;
  return error;
}

function envFlagEnabled(name: string): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  return value === 'true' || value === '1';
}

function messageContentIntentEnabled(): boolean {
  return envFlagEnabled('DISCORD_ENABLE_MESSAGE_CONTENT_INTENT');
}

function guildMembersIntentEnabled(): boolean {
  return envFlagEnabled('DISCORD_ENABLE_GUILD_MEMBERS_INTENT');
}

function presenceIntentEnabled(): boolean {
  return envFlagEnabled('DISCORD_ENABLE_PRESENCE_INTENT');
}

const ACTIVITY_IVRM_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const ACTIVITY_DAILY_SYNC_INTERVAL_MS = 60 * 60 * 1000;
const ACTIVITY_IVRM_SYNC_EPOCH = new Date('1970-01-01T00:00:00.000Z');
const ACTIVITY_XP_EMITTER_INTERVAL_MS = 5 * 60 * 1000;
/** VC スナップショットのメンバー取得をバッチ化する際の同時取得上限。 */
const VOICE_MEMBER_FETCH_BATCH_SIZE = 25;

/** Plugin由来の`onCommunityAction`metric名 -> Activity Rules判定関数。 */
const COMMUNITY_ACTION_GUARDS: Record<
  string,
  (config: ActivityRulesConfig, candidate: { roleIds: string[] }) => boolean
> = {
  lfg_joins: shouldCountLfgPoints,
  team_split_joins: shouldCountTeamSplitPoints,
  poll_votes: shouldCountPollPoints,
};

interface PresenceLike {
  status?: string;
  activities?: ReadonlyArray<{
    type: number;
    name: string;
    applicationId?: string | null;
  }>;
}

/** 'offline'/'invisible'/未取得を全てoffline扱いにする('在席'とみなさない)。 */
function presenceStatus(presence: PresenceLike | null | undefined): 'offline' | 'online' {
  const status = presence?.status;
  if (!status || status === 'offline' || status === 'invisible') return 'offline';
  return 'online';
}

/**
 * 計測対象のゲームを1つだけ返す。activities全件を走査し、種別は
 * Playing優先・Competingをフォールバックとし、除外リスト一致は次点へ進む
 * (優先順位の根拠は @herta/shared の selectPrimaryGameActivity を参照)。
 * community_game_sessions が PK(guildId, userId) で1行しか持てないため、
 * 同時複数ゲームでもセッションは1本に絞る。名前とあわせてapplication_idも
 * 返し、セッション同一性は gameActivityIdentityKey(id優先)で判定する(S7a)。
 */
function primaryGameActivity(
  presence: PresenceLike | null | undefined,
  activityRules: ActivityRulesConfig,
): PrimaryGameActivity | null {
  return selectPrimaryGameActivity(
    presence?.activities,
    activityRules.excludedGameActivityNames,
    activityRules.excludedGameApplicationIds,
  );
}

/**
 * ChatInputCommandInteraction.memberはGuildMember(client cache済み)か、
 * rolesがstring[]の生APIオブジェクト(APIInteractionGuildMember)のいずれかになりうる。
 */
function interactionMemberRoleIds(
  member: { roles: { cache: Map<string, unknown> } | string[] } | null | undefined,
): string[] {
  if (!member) return [];
  const roles = member.roles;
  if (Array.isArray(roles)) return roles;
  if (roles && typeof roles === 'object' && 'cache' in roles) return [...roles.cache.keys()];
  return [];
}

/**
 * discord.jsのGuildMemberからプロフィールスナップショットの
 * エントリを作る(#1111)。表示名の優先順位(ニックネーム >
 * グローバル名 > ユーザー名)はread側の投影が決めるため、ここは
 * 生の値をそのまま運ぶ。
 */
function communityMemberProfileEntry(member: {
  id: string;
  nickname: string | null;
  user: {
    username: string;
    globalName: string | null;
    avatar: string | null;
  };
}): CommunityMemberProfileSnapshotEntry {
  return {
    userId: member.id,
    username: member.user.username,
    globalName: member.user.globalName,
    nickname: member.nickname,
    avatarHash: member.user.avatar,
  };
}

export interface RuleRuntimeEventSink {
  memberJoined(input: { guildId: string; userId: string; joinedAt: Date }): Promise<void>;
}

const BOT_ACTIVITY_TYPE_MAP: Record<BotPresenceConfig['activityType'], ActivityType> = {
  playing: ActivityType.Playing,
  listening: ActivityType.Listening,
  watching: ActivityType.Watching,
  competing: ActivityType.Competing,
};

function resolveGatewayIntents(logger: Logger): GatewayIntentBits[] {
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    // 絵文字登録等のGuild Expressionsイベント。特権Intentではないため常時有効化する。
    GatewayIntentBits.GuildExpressions,
    // BAN/BAN解除のイベント用。特権Intentではないため常時有効化する。
    GatewayIntentBits.GuildModeration,
    // 招待作成イベント用。特権Intentではないため常時有効化する。
    GatewayIntentBits.GuildInvites,
  ];
  if (messageContentIntentEnabled()) {
    intents.push(GatewayIntentBits.MessageContent);
    logger.info('Auto Response / Moderation用Message Content Intentを有効化します');
  } else {
    logger.warn(
      'DISCORD_ENABLE_MESSAGE_CONTENT_INTENTが無効なためメッセージ系Pluginは実行されません',
    );
  }
  if (guildMembersIntentEnabled()) {
    intents.push(GatewayIntentBits.GuildMembers);
    logger.info('Moderation / member.joined Rule用Guild Members Intentを有効化します');
  } else {
    logger.warn(
      'DISCORD_ENABLE_GUILD_MEMBERS_INTENTが無効なためブラックリスト再参加BAN / member.joined Ruleは実行されません',
    );
  }
  if (presenceIntentEnabled()) {
    intents.push(GatewayIntentBits.GuildPresences);
    logger.info('オンライン時間・プレイ中ゲーム集計用Presence Intentを有効化します');
  } else {
    logger.warn(
      'DISCORD_ENABLE_PRESENCE_INTENTが無効なためオンライン時間・プレイ中ゲームの集計は実行されません',
    );
  }
  return intents;
}

/** Herta Bot クライアント */
export class HertaBot {
  private client: Client;
  private registry: CommandRegistry;
  private readonly prisma = getPrismaClient();
  private readonly pluginCache = defaultGuildPluginCache;
  private readonly pluginLoader: GuildPluginLoader;
  private readonly pluginCommands = new Map<string, SlashCommand[]>();
  private readonly runtimeEvents: PluginRuntimeEventSubscriber;
  private readonly presenceEvents: BotPresenceEventSubscriber;
  private readonly xpRoleReconciliation: XpRoleReconciliationSubscriber;
  private readonly xpRoleSweep: XpRoleSweepSubscriber;
  private readonly discordHealth = new DiscordHealthTracker();
  private readonly gatewayObservationIntervalMs: number;
  private gatewayObservationTimer?: NodeJS.Timeout;
  private activityIvrmSyncTimer?: NodeJS.Timeout;
  private activityIvrmSyncInFlight = false;
  private activityDailySyncTimer?: NodeJS.Timeout;
  private activityDailySyncInFlight = false;
  private activityXpEmitterTimer?: NodeJS.Timeout;
  private activityXpEmitterInFlight = false;
  private membershipSyncTimer?: NodeJS.Timeout;
  private membershipSyncInFlight = false;
  /** 401/403 を受けたらプロセス再起動まで送信を止める (設定異常のため再送しても直らない)。 */
  private activityXpEmitterAuthHalted = false;
  /** 最後に集計済みの窓の開始時刻 (ISO)。起動直後は未設定で、その場合は集計せずに現在地だけ記録する。 */
  private activityXpEmitterLastWindowStart?: string;
  private healthRedis?: Redis;
  private readonly activityMessageLastCountedAt = new Map<string, number>();
  private ruleRuntimeEvents?: RuleRuntimeEventSink;

  constructor(
    private logger: Logger,
    heartbeatStaleMs = 120_000,
  ) {
    this.gatewayObservationIntervalMs = Math.max(
      5_000,
      Math.min(30_000, Math.floor(heartbeatStaleMs / 3)),
    );
    this.client = new Client({
      intents: resolveGatewayIntents(this.logger),
      partials: [Partials.Message, Partials.Reaction, Partials.User],
    });
    this.registry = new CommandRegistry(this.logger);
    this.registry.register(pingCommand);

    const pluginRegistry = createDefaultPluginRegistry({
      client: this.client,
      prisma: this.prisma,
      logger: this.logger,
      onCommunityAction: (guildId, metric, userId) =>
        this.handlePluginCommunityAction(guildId, metric, userId),
    });
    this.pluginLoader = new GuildPluginLoader({
      registry: pluginRegistry,
      cache: this.pluginCache,
      logger: this.logger,
      coreCommandNames: this.registry.getAll().map((command) => command.definition.name),
      fetchEnabledPlugins: async (guildId) => {
        if (!process.env['DATABASE_URL']) {
          this.logger.warn({ guildId }, 'DATABASE_URLが未設定のためPlugin取得をスキップします');
          return [];
        }
        return getEnabledPlugins(this.prisma, guildId);
      },
    });
    this.runtimeEvents = new PluginRuntimeEventSubscriber(
      (guildId) => this.resyncGuild(guildId),
      this.logger,
    );
    this.presenceEvents = new BotPresenceEventSubscriber(
      (config) => this.applyBotPresence(config),
      this.logger,
    );
    this.xpRoleReconciliation = new XpRoleReconciliationSubscriber(async (guildId, userId) => {
      await this.reconcileXpRewardRoles(guildId, userId);
    }, this.logger);
    this.xpRoleSweep = new XpRoleSweepSubscriber(async (event) => {
      await this.reconcileGuildXpRewardRoles(event);
    }, this.logger);
    pluginRegistry.validateAll(this.logger);
    pluginRegistry.validateAgainstCatalog(this.logger);

    this.setupEventHandlers();
  }

  setRuleRuntimeEventSink(sink: RuleRuntimeEventSink | undefined): void {
    this.ruleRuntimeEvents = sink;
  }

  private setupEventHandlers(): void {
    // 音楽再生 (Lavalink) は voice の raw パケット転送が必須。プラグインの
    // イベント配信は raw を扱わないため、ここで直接転送する (未初期化時は no-op)。
    this.client.on(Events.Raw, (packet) => {
      forwardRawVoicePacket(packet);
    });

    this.client.once(Events.ClientReady, async (client) => {
      this.discordHealth.markReady();
      this.logger.info(
        { username: client.user.tag, guilds: client.guilds.cache.size },
        'Herta Bot がログインしました',
      );

      try {
        await initLavalinkBackend(client, this.logger);
      } catch (error) {
        this.logger.warn({ err: error }, 'Lavalink 音楽再生基盤の初期化に失敗しました');
      }

      const guildIds = this.resolveInitialSyncGuildIds(client);
      if (guildIds.length === 0) {
        this.logger.warn('同期対象のGuildがないため、Guild Commandの登録をスキップします');
        return;
      }

      for (const guildId of guildIds) {
        await this.syncGuild(client, guildId);
        try {
          await resetVoiceSessions(this.prisma, guildId);
          const guild = client.guilds.cache.get(guildId);
          if (guild) {
            const activityRules = await this.getActivityRules(guildId);
            for (const state of guild.voiceStates.cache.values()) {
              if (state.member?.user.bot || !this.isCountableVoiceState(state, activityRules))
                continue;
              await startVoiceSession(this.prisma, guildId, state.id, state.channelId!);
            }
          }
        } catch (error) {
          this.logger.warn({ err: error, guildId }, 'VCセッション初期化に失敗しました');
        }

        try {
          await resetPresenceSessions(this.prisma, guildId);
          await resetGameSessions(this.prisma, guildId);
          const guild = client.guilds.cache.get(guildId);
          if (guild) {
            const activityRules = await this.getActivityRules(guildId);
            for (const presence of guild.presences.cache.values()) {
              if (presence.member?.user.bot) continue;
              const roleIds = presence.member ? [...presence.member.roles.cache.keys()] : [];
              if (
                shouldCountOnlinePresence(activityRules, { roleIds }) &&
                presenceStatus(presence) === 'online'
              ) {
                await startPresenceSession(this.prisma, guildId, presence.userId);
              }
              if (shouldCountGamePresence(activityRules, { roleIds })) {
                const game = primaryGameActivity(presence, activityRules);
                if (game)
                  await startGameSession(
                    this.prisma,
                    guildId,
                    presence.userId,
                    game.name,
                    new Date(),
                    game.applicationId,
                  );
              }
            }
          }
        } catch (error) {
          this.logger.warn({ err: error, guildId }, 'プレゼンスセッション初期化に失敗しました');
        }

        // 在籍スナップショットの起動時フル同期(#1091、U-L4)。Bot停止中に
        // 起きた参加・脱退もここで回復する。
        try {
          await this.syncGuildMembershipSnapshot(guildId);
        } catch (error) {
          this.logger.warn({ err: error, guildId }, '在籍スナップショットの初期同期に失敗しました');
        }
      }
    });

    this.client.on(Events.ShardReady, () => {
      this.discordHealth.markResumed();
    });
    this.client.on(Events.ShardResume, () => {
      this.discordHealth.markResumed();
    });
    this.client.on(Events.ShardReconnecting, () => {
      this.discordHealth.markReconnecting();
    });
    this.client.on(Events.ShardDisconnect, () => {
      this.discordHealth.markDisconnected();
    });

    this.client.on(Events.GuildCreate, async (guild) => {
      this.logger.info({ guildId: guild.id, guildName: guild.name }, '新しいGuildへ参加しました');
      await this.syncGuild(this.client, guild.id);
    });

    this.client.on(Events.GuildDelete, async (guild) => {
      this.logger.info({ guildId: guild.id, guildName: guild.name }, 'Guildから退出しました');
      await this.pluginLoader.disableGuildPlugins(guild.id);
      this.pluginCache.invalidate(guild.id);
      this.pluginCommands.delete(guild.id);
      for (const key of this.activityMessageLastCountedAt.keys()) {
        if (key.startsWith(`${guild.id}:`)) this.activityMessageLastCountedAt.delete(key);
      }
    });

    this.client.on(Events.GuildMemberAdd, async (member) => {
      await this.dispatchGuildPluginEvent(member.guild.id, Events.GuildMemberAdd, member);
      // 在籍スナップショット(community_guild_members)のイベント駆動更新
      // (#1091)。失敗してもプラグイン処理は止めない。フル同期の完了記録
      // には触れない(recordCommunityGuildMemberJoinedの前提)。
      if (!member.user.bot) {
        try {
          await recordCommunityGuildMemberJoined(
            this.prisma,
            member.guild.id,
            member.id,
            member.joinedAt,
          );
        } catch (error) {
          this.logger.error(
            { err: error, guildId: member.guild.id, userId: member.id },
            '在籍スナップショットへの参加記録に失敗しました',
          );
        }
        // Discordプロフィールスナップショット(community_member_profiles)
        // の更新(#1111)。失敗しても参加処理は止めない。
        try {
          await upsertCommunityMemberProfile(
            this.prisma,
            member.guild.id,
            communityMemberProfileEntry(member),
          );
        } catch (error) {
          this.logger.error(
            { err: error, guildId: member.guild.id, userId: member.id },
            'プロフィールスナップショットへの参加記録に失敗しました',
          );
        }
      }
      if (member.user.bot || !this.ruleRuntimeEvents) return;
      if (member.joinedTimestamp === null) {
        this.logger.warn(
          { guildId: member.guild.id, userId: member.id },
          'member.joined Ruleの安定したexecution IDを作れないため実行をスキップしました',
        );
        return;
      }
      try {
        await this.ruleRuntimeEvents.memberJoined({
          guildId: member.guild.id,
          userId: member.id,
          joinedAt: new Date(member.joinedTimestamp),
        });
      } catch (error) {
        this.logger.error(
          { err: error, guildId: member.guild.id, userId: member.id },
          'member.joined Ruleの実行に失敗しました',
        );
      }
    });

    this.client.on(Events.GuildMemberRemove, async (member) => {
      await this.dispatchGuildPluginEvent(member.guild.id, Events.GuildMemberRemove, member);
      // 在籍スナップショットからの除外(#1091)。蓄積データは消さず、
      // ランキング表示からだけ外す。再参加で自動的に戻る。
      try {
        await recordCommunityGuildMemberLeft(this.prisma, member.guild.id, member.id);
      } catch (error) {
        this.logger.error(
          { err: error, guildId: member.guild.id, userId: member.id },
          '在籍スナップショットからの脱退記録に失敗しました',
        );
      }
      // プロフィールは脱退でも削除せず、イベントの最終既知情報で
      // upsertする(#1111)。部分オブジェクトでuserが引けない場合は
      // スキップする(次回フル同期・再参加で回復する)。
      if (member.user && !member.user.bot) {
        try {
          await upsertCommunityMemberProfile(this.prisma, member.guild.id, {
            userId: member.id,
            username: member.user.username ?? null,
            globalName: member.user.globalName ?? null,
            nickname: 'nickname' in member ? (member.nickname ?? null) : null,
            avatarHash: member.user.avatar ?? null,
          });
        } catch (error) {
          this.logger.error(
            { err: error, guildId: member.guild.id, userId: member.id },
            'プロフィールスナップショットへの脱退時記録に失敗しました',
          );
        }
      }
    });

    this.client.on(Events.GuildEmojiCreate, async (emoji) => {
      if (!emoji.guild) return;
      await this.dispatchGuildPluginEvent(emoji.guild.id, Events.GuildEmojiCreate, emoji);
    });

    this.client.on(Events.GuildEmojiUpdate, async (oldEmoji, newEmoji) => {
      if (!newEmoji.guild) return;
      await this.dispatchGuildPluginEvent(
        newEmoji.guild.id,
        Events.GuildEmojiUpdate,
        oldEmoji,
        newEmoji,
      );
    });

    this.client.on(Events.GuildEmojiDelete, async (emoji) => {
      if (!emoji.guild) return;
      await this.dispatchGuildPluginEvent(emoji.guild.id, Events.GuildEmojiDelete, emoji);
    });

    this.client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
      await this.dispatchGuildPluginEvent(
        newMember.guild.id,
        Events.GuildMemberUpdate,
        oldMember,
        newMember,
      );
      // ニックネーム等の変更をプロフィールスナップショットへ反映
      // する(#1111)。失敗してもプラグイン処理は止めない。
      if (!newMember.user.bot) {
        try {
          await upsertCommunityMemberProfile(
            this.prisma,
            newMember.guild.id,
            communityMemberProfileEntry(newMember),
          );
        } catch (error) {
          this.logger.error(
            { err: error, guildId: newMember.guild.id, userId: newMember.id },
            'プロフィールスナップショットの更新記録に失敗しました',
          );
        }
      }
    });

    this.client.on(Events.GuildUpdate, async (oldGuild, newGuild) => {
      await this.dispatchGuildPluginEvent(newGuild.id, Events.GuildUpdate, oldGuild, newGuild);
    });

    // UserUpdateはguildを跨いだグローバルイベントのため、Botと共有しているguildそれぞれへ
    // 個別にdispatchする(memberキャッシュに存在するguildのみ・ベストエフォート)。
    this.client.on(Events.UserUpdate, async (oldUser, newUser) => {
      if (newUser.bot) return;
      if (
        oldUser.avatar === newUser.avatar &&
        oldUser.username === newUser.username &&
        oldUser.globalName === newUser.globalName
      ) {
        return;
      }
      const guildIds = this.client.guilds.cache
        .filter((guild) => guild.members.cache.has(newUser.id))
        .map((guild) => guild.id);
      for (const guildId of guildIds) {
        await this.dispatchGuildPluginEvent(guildId, 'userProfileUpdate', oldUser, newUser);
      }
    });

    this.client.on(Events.ChannelCreate, async (channel) => {
      if (!('guild' in channel) || !channel.guild) return;
      await this.dispatchGuildPluginEvent(channel.guild.id, Events.ChannelCreate, channel);
    });

    this.client.on(Events.ChannelDelete, async (channel) => {
      if (!('guild' in channel) || !channel.guild) return;
      await this.dispatchGuildPluginEvent(channel.guild.id, Events.ChannelDelete, channel);
    });

    this.client.on(Events.ChannelUpdate, async (oldChannel, newChannel) => {
      if (!('guild' in newChannel) || !newChannel.guild) return;
      await this.dispatchGuildPluginEvent(
        newChannel.guild.id,
        Events.ChannelUpdate,
        oldChannel,
        newChannel,
      );
    });

    this.client.on(Events.GuildRoleCreate, async (role) => {
      await this.dispatchGuildPluginEvent(role.guild.id, Events.GuildRoleCreate, role);
    });

    this.client.on(Events.GuildRoleUpdate, async (oldRole, newRole) => {
      await this.dispatchGuildPluginEvent(
        newRole.guild.id,
        Events.GuildRoleUpdate,
        oldRole,
        newRole,
      );
    });

    this.client.on(Events.GuildRoleDelete, async (role) => {
      await this.dispatchGuildPluginEvent(role.guild.id, Events.GuildRoleDelete, role);
    });

    this.client.on(Events.GuildBanAdd, async (ban) => {
      await this.dispatchGuildPluginEvent(ban.guild.id, Events.GuildBanAdd, ban);
    });

    this.client.on(Events.GuildBanRemove, async (ban) => {
      await this.dispatchGuildPluginEvent(ban.guild.id, Events.GuildBanRemove, ban);
    });

    this.client.on(Events.InviteCreate, async (invite) => {
      if (!invite.guild) return;
      await this.dispatchGuildPluginEvent(invite.guild.id, Events.InviteCreate, invite);
    });

    // Audit Logエントリの作成通知。現時点で購読するPluginはactivity-log
    // (チャンネル権限上書きの収集、#1040) のみ。
    this.client.on(Events.GuildAuditLogEntryCreate, async (auditLog, guild) => {
      await this.dispatchGuildPluginEvent(
        guild.id,
        Events.GuildAuditLogEntryCreate,
        auditLog,
        guild,
      );
    });

    this.client.on(Events.MessageCreate, async (message) => {
      if (!message.guildId) return;
      if (!message.author.bot && !message.webhookId) {
        try {
          const activityRules = await this.getActivityRules(message.guildId);
          const now = Date.now();
          const cooldownKey = `${message.guildId}:${message.author.id}`;
          const roleIds = message.member ? [...message.member.roles.cache.keys()] : [];
          if (
            shouldCountMessage(activityRules, {
              channelId: message.channelId,
              roleIds,
              contentAvailable: messageContentIntentEnabled(),
              content: message.content,
              contentLength: message.content.length,
            }) &&
            hasMessageCooldownElapsed(
              activityRules,
              this.activityMessageLastCountedAt.get(cooldownKey),
              now,
            )
          ) {
            await incrementCommunityActivity(
              this.prisma,
              message.guildId,
              message.author.id,
              'messages',
              1,
              new Date(),
              message.channelId,
            );
            this.activityMessageLastCountedAt.set(cooldownKey, now);
          }
        } catch (error) {
          this.logger.warn(
            { err: error, guildId: message.guildId, userId: message.author.id },
            '発言数の記録に失敗しました',
          );
        }

        // 文字数ポイントはactivity rules(channel除外・cooldown)の対象外とし、
        // 「これまで送信した文字数」を正確に積算する(ポイント経済ではなく可視化目的のため)。
        if (messageContentIntentEnabled()) {
          try {
            const units = computeCharScoreUnits(message.content);
            if (units > 0) {
              await incrementCommunityActivity(
                this.prisma,
                message.guildId,
                message.author.id,
                'message_char_units',
                units,
                new Date(),
                message.channelId,
              );
            }
          } catch (error) {
            this.logger.warn(
              { err: error, guildId: message.guildId, userId: message.author.id },
              '文字数ポイントの記録に失敗しました',
            );
          }
        }
      }

      let events: Awaited<ReturnType<typeof this.pluginLoader.getGuildEvents>>;
      try {
        events = await this.pluginLoader.getGuildEvents(message.guildId);
      } catch (error) {
        this.logger.error(
          { err: error, guildId: message.guildId, channelId: message.channelId },
          'Guild Plugin Eventの取得に失敗しました',
        );
        return;
      }

      const handlers = events.filter((event) => event.event === Events.MessageCreate);
      for (const event of handlers) {
        try {
          await event.handler(message);
        } catch (error) {
          this.logger.error(
            {
              err: error,
              guildId: message.guildId,
              channelId: message.channelId,
              event: event.event,
            },
            'Plugin Event Handlerの実行に失敗しました',
          );
        }
      }
    });

    this.client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
      let updatedMessage = newMessage;
      if (newMessage.partial) {
        try {
          updatedMessage = await newMessage.fetch();
        } catch (error) {
          this.logger.warn(
            { err: error, messageId: newMessage.id, channelId: newMessage.channelId },
            '編集メッセージの取得に失敗したためPlugin再判定をスキップします',
          );
          return;
        }
      }

      const guildId = updatedMessage.guildId ?? oldMessage.guildId;
      if (!guildId) return;
      await this.dispatchGuildPluginEvent(
        guildId,
        Events.MessageUpdate,
        oldMessage,
        updatedMessage,
      );
    });

    this.client.on(Events.MessageDelete, async (message) => {
      if (!message.guildId) return;
      await this.dispatchGuildPluginEvent(message.guildId, Events.MessageDelete, message);
    });

    this.client.on('error', (error) => {
      this.logger.error(error, 'Discord クライアントエラー');
    });

    this.client.on(Events.MessageReactionAdd, async (reaction, user) => {
      if (user.bot) return;
      let resolvedReaction;
      try {
        resolvedReaction = reaction.partial ? await reaction.fetch() : reaction;
        const resolvedMessage = resolvedReaction.message.partial
          ? await resolvedReaction.message.fetch()
          : resolvedReaction.message;
        const guildId = resolvedMessage.guildId;
        if (!guildId) return;

        try {
          const activityRules = await this.getActivityRules(guildId);
          const giver = resolvedMessage.guild?.members.cache.get(user.id);
          const giverAllowed = shouldCountMessage(activityRules, {
            channelId: resolvedMessage.channelId,
            roleIds: giver ? [...giver.roles.cache.keys()] : [],
            contentAvailable: false,
          });
          if (giverAllowed && activityRules.countReactionsGiven) {
            await incrementCommunityActivity(
              this.prisma,
              guildId,
              user.id,
              'reactions_given',
              1,
              new Date(),
              resolvedMessage.channelId,
            );
          }

          const receiver = resolvedMessage.author;
          const receiverAllowed = shouldCountMessage(activityRules, {
            channelId: resolvedMessage.channelId,
            roleIds: resolvedMessage.member ? [...resolvedMessage.member.roles.cache.keys()] : [],
            contentAvailable: false,
          });
          if (
            receiverAllowed &&
            activityRules.countReactionsReceived &&
            receiver &&
            !receiver.bot &&
            receiver.id !== user.id
          ) {
            await incrementCommunityActivity(
              this.prisma,
              guildId,
              receiver.id,
              'reactions_received',
              1,
              new Date(),
              resolvedMessage.channelId,
            );
          }
        } catch (error) {
          this.logger.warn(
            { err: error, guildId, userId: user.id },
            'リアクション活動の記録に失敗しました',
          );
        }

        await this.dispatchGuildPluginEvent(
          guildId,
          Events.MessageReactionAdd,
          resolvedReaction,
          user,
        );
      } catch (error) {
        this.logger.warn({ err: error, userId: user.id }, 'リアクションの取得に失敗しました');
      }
    });

    // リアクション削除はコミュニティ活動カウントの対象外(付与時のみ加算する
    // 既存設計)のため、Add側のような集計は行わず、partial解決のうえで
    // プラグインへ配送するだけにする(Activity Logのreaction_remove記録用)。
    this.client.on(Events.MessageReactionRemove, async (reaction, user) => {
      if (user.bot) return;
      try {
        const resolvedReaction = reaction.partial ? await reaction.fetch() : reaction;
        const resolvedMessage = resolvedReaction.message.partial
          ? await resolvedReaction.message.fetch()
          : resolvedReaction.message;
        const guildId = resolvedMessage.guildId;
        if (!guildId) return;

        await this.dispatchGuildPluginEvent(
          guildId,
          Events.MessageReactionRemove,
          resolvedReaction,
          user,
        );
      } catch (error) {
        this.logger.warn({ err: error, userId: user.id }, 'リアクション削除の取得に失敗しました');
      }
    });

    this.client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
      const guildId = newState.guild.id;
      const userId = newState.id;
      if (newState.member?.user.bot ?? oldState.member?.user.bot) return;

      try {
        const activityRules = await this.getActivityRules(guildId);
        const oldEligible = this.isCountableVoiceState(oldState, activityRules);
        const newEligible = this.isCountableVoiceState(newState, activityRules);
        const channelChanged = oldState.channelId !== newState.channelId;

        if (oldEligible && (!newEligible || channelChanged)) {
          await finishVoiceSession(this.prisma, guildId, userId);
        }
        if (newEligible && (!oldEligible || channelChanged)) {
          await startVoiceSession(this.prisma, guildId, userId, newState.channelId!);
        }
      } catch (error) {
        this.logger.warn({ err: error, guildId, userId }, 'VC滞在時間の記録に失敗しました');
      }

      await this.dispatchGuildPluginEvent(guildId, Events.VoiceStateUpdate, oldState, newState);
    });

    this.client.on(Events.PresenceUpdate, async (oldPresence, newPresence) => {
      const guildId = newPresence?.guild?.id ?? oldPresence?.guild?.id;
      const userId = newPresence?.userId ?? oldPresence?.userId;
      if (!guildId || !userId) return;
      if (newPresence?.member?.user.bot ?? oldPresence?.member?.user.bot) return;

      try {
        const activityRules = await this.getActivityRules(guildId);
        const roleIds = newPresence?.member
          ? [...newPresence.member.roles.cache.keys()]
          : oldPresence?.member
            ? [...oldPresence.member.roles.cache.keys()]
            : [];

        if (shouldCountOnlinePresence(activityRules, { roleIds })) {
          const wasOnline = presenceStatus(oldPresence) !== 'offline';
          const isOnline = presenceStatus(newPresence) !== 'offline';
          if (wasOnline && !isOnline) {
            await finishPresenceSession(this.prisma, guildId, userId);
          } else if (!wasOnline && isOnline) {
            await startPresenceSession(this.prisma, guildId, userId);
          }
        }

        if (shouldCountGamePresence(activityRules, { roleIds })) {
          // 除外リストは旧・新presenceの両方へ同じ設定で適用する。
          const previousGame = primaryGameActivity(oldPresence, activityRules);
          const currentGame = primaryGameActivity(newPresence, activityRules);
          // セッション同一性はapplication_id優先で判定する。同じアプリの
          // 表示名だけが変わった(ローカライズ名・改名)場合は同一とみなし、
          // セッションを切り替えない。
          const previousKey = previousGame ? gameActivityIdentityKey(previousGame) : null;
          const currentKey = currentGame ? gameActivityIdentityKey(currentGame) : null;
          // 保存済みセッションは開始時のゲーム名を保持するため、開始後に
          // そのゲームが除外リストへ追加されると、旧・新presenceは両方とも
          // 除外適用後の名前へ解決されて差分なしと判定され、セッションが
          // 残り続ける。そのまま終了すると除外後の時間まで加算されてしまう
          // ため、保存済みセッションを現在の除外リストと照合し、除外対象
          // なら加算せずに破棄する(計測対象ゲームが残っていない場合も含む)。
          // 破棄した場合は現在のゲームのセッションをここから開始する。
          const discardedExcludedSession = await discardGameSessionIfExcluded(
            this.prisma,
            guildId,
            userId,
            activityRules.excludedGameActivityNames,
            activityRules.excludedGameApplicationIds,
          );
          if (discardedExcludedSession) {
            if (currentGame)
              await startGameSession(
                this.prisma,
                guildId,
                userId,
                currentGame.name,
                new Date(),
                currentGame.applicationId,
              );
          } else if (previousKey !== currentKey) {
            if (previousGame) await finishGameSession(this.prisma, guildId, userId);
            if (currentGame)
              await startGameSession(
                this.prisma,
                guildId,
                userId,
                currentGame.name,
                new Date(),
                currentGame.applicationId,
              );
          } else if (currentGame) {
            // 除外リストから外れたゲームがプレイ中のままの場合など、差分が
            // 無くてもセッションが存在しないことがある。その場合は開始を
            // 救済する(既存セッションがあればstartedAtごと保持される)。
            await ensureGameSessionStarted(
              this.prisma,
              guildId,
              userId,
              currentGame.name,
              new Date(),
              currentGame.applicationId,
            );
          }
        }
      } catch (error) {
        this.logger.warn({ err: error, guildId, userId }, 'プレゼンスの記録に失敗しました');
      }
    });

    this.client.on(Events.InteractionCreate, async (interaction) => {
      // Acknowledge before ANY Plugin dispatch can perform a cold Runtime/DB lookup.
      if (
        interaction.isChatInputCommand() &&
        interaction.commandName === 'valorant' &&
        interaction.options.getSubcommand(false) === 'random'
      ) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      }
      // 無関係なPlugin側のinteractionCreateハンドラの失敗・遅延に同意ボタンの処理が
      // 影響されないよう、guild plugin dispatchより前に処理する。
      if (interaction.isButton() && interaction.customId.startsWith(CONSENT_CUSTOM_ID_PREFIX)) {
        try {
          await handleConsentButton(interaction, this.prisma, this.logger);
        } catch (error) {
          this.logger.error(
            { err: error },
            'VC Recap同意ボタンの処理で未捕捉のエラーが発生しました',
          );
          if (interaction.isRepliable() && interaction.deferred && !interaction.replied) {
            await interaction
              .editReply({ content: '処理中にエラーが発生しました' })
              .catch(() => undefined);
          } else if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
            await interaction
              .reply({ content: '処理中にエラーが発生しました', flags: MessageFlags.Ephemeral })
              .catch(() => undefined);
          }
        }
        return;
      }

      if (interaction.guildId) {
        const dispatch = await this.dispatchGuildPluginEvent(
          interaction.guildId,
          Events.InteractionCreate,
          interaction,
        );
        if (
          dispatch.failed &&
          !interaction.isChatInputCommand() &&
          interaction.isRepliable() &&
          !interaction.replied &&
          !interaction.deferred
        ) {
          await interaction.reply({
            content: 'Plugin操作の処理中にエラーが発生しました',
            flags: MessageFlags.Ephemeral,
          });
          return;
        }
      }

      if (!interaction.isChatInputCommand()) return;

      let command = this.registry.get(interaction.commandName);

      // Plugin CommandはGuild単位設定を参照する。キャッシュTTL経過後の無効化・設定変更を
      // 実行時にも反映できるよう、GuildごとのRuntimeから再取得する。
      if (!command && interaction.guildId) {
        const commands = await this.pluginLoader
          .getGuildCommands(interaction.guildId)
          .catch((error: unknown) => {
            this.logger.error(
              {
                errorName: error instanceof Error ? error.name : 'UnknownError',
                guildId: interaction.guildId,
              },
              'Guild Plugin Commandの取得に失敗しました',
            );
            return [];
          });
        this.pluginCommands.set(interaction.guildId, commands);
        command = commands.find(
          (candidate) => candidate.definition.name === interaction.commandName,
        );
      }

      if (!command) {
        this.logger.warn(
          {
            commandName: interaction.commandName,
            userId: interaction.user.id,
            guildId: interaction.guildId,
          },
          '不明または無効な Slash Command が実行されました',
        );
        await this.replyEphemeral(interaction, 'このコマンドは現在利用できません');
        return;
      }

      const startedAt = Date.now();
      let status: CommandExecutionInput['status'] = 'success';
      let errorName: string | null = null;

      try {
        await command.execute(interaction);
        if (interaction.guildId && !interaction.user.bot) {
          try {
            const activityRules = await this.getActivityRules(interaction.guildId);
            const roleIds = interactionMemberRoleIds(interaction.member);
            if (shouldCountCommandPoints(activityRules, { roleIds })) {
              await incrementCommunityActivity(
                this.prisma,
                interaction.guildId,
                interaction.user.id,
                'commands',
              );
            }
          } catch (error) {
            this.logger.warn(
              { err: error, guildId: interaction.guildId, userId: interaction.user.id },
              'コマンド使用ポイントの記録に失敗しました',
            );
          }
        }
      } catch (error) {
        status = 'failure';
        errorName = resolveErrorName(error);
        this.logger.error(
          {
            err: error,
            commandName: interaction.commandName,
            userId: interaction.user.id,
            guildId: interaction.guildId,
          },
          'Slash Command の実行に失敗しました',
        );
        await this.replyEphemeral(interaction, 'コマンドの実行中にエラーが発生しました');
      } finally {
        await this.recordCommandExecution({
          guildId: interaction.guildId,
          userId: interaction.user.id,
          commandName: interaction.commandName,
          status,
          durationMs: Date.now() - startedAt,
          errorName,
        });
      }
    });
  }

  private async getActivityRules(guildId: string): Promise<ActivityRulesConfig> {
    return normalizeActivityRulesConfig(
      await this.pluginLoader.getGuildPluginConfig(guildId, 'activity-rules'),
    );
  }

  /**
   * lfg/team-split等のPluginが提供する`onCommunityAction`hookの実装。PluginはDBアクセスを
   * 持たない設計のため、Activity Rulesの判定(有効/無効・除外Role)とDB書き込みはここで行う。
   * bot起動シーケンス・Plugin本来の処理を止めないよう、失敗時はログのみ。
   */
  private async handlePluginCommunityAction(
    guildId: string,
    metric: string,
    userId: string,
  ): Promise<void> {
    try {
      const guard = COMMUNITY_ACTION_GUARDS[metric];
      if (!guard) return;

      const activityRules = await this.getActivityRules(guildId);
      const member = this.client.guilds.cache.get(guildId)?.members.cache.get(userId);
      const roleIds = interactionMemberRoleIds(member ?? null);
      if (!guard(activityRules, { roleIds })) return;

      await incrementCommunityActivity(
        this.prisma,
        guildId,
        userId,
        metric as CommunityActivityMetric,
      );
    } catch (error) {
      this.logger.warn(
        { err: error, guildId, userId, metric },
        'Plugin由来のCommunity Points加点に失敗しました',
      );
    }
  }

  private isCountableVoiceState(
    state: {
      channelId: string | null;
      selfMute?: boolean | null;
      serverMute?: boolean | null;
      selfDeaf?: boolean | null;
      serverDeaf?: boolean | null;
      member?: { roles: { cache: Map<string, unknown> } } | null;
    },
    config: ActivityRulesConfig,
  ): boolean {
    return shouldCountVoice(config, {
      channelId: state.channelId,
      roleIds: state.member ? [...state.member.roles.cache.keys()] : [],
      selfMute: state.selfMute,
      serverMute: state.serverMute,
      selfDeaf: state.selfDeaf,
      serverDeaf: state.serverDeaf,
    });
  }

  private async dispatchGuildPluginEvent(
    guildId: string,
    eventName: string,
    ...payloads: unknown[]
  ): Promise<{ matched: number; failed: boolean }> {
    try {
      const events = await this.pluginLoader.getGuildEvents(guildId);
      const handlers = events.filter((candidate) => candidate.event === eventName);
      let failed = false;
      for (const event of handlers) {
        try {
          await event.handler(...payloads);
        } catch (error) {
          failed = true;
          this.logger.error(
            { err: error, guildId, event: eventName },
            'Plugin Event Handlerの実行に失敗しました',
          );
        }
      }
      return { matched: handlers.length, failed };
    } catch (error) {
      this.logger.error(
        { err: error, guildId, event: eventName },
        'Guild Plugin Eventの取得に失敗しました',
      );
      return { matched: 0, failed: true };
    }
  }

  private async recordCommandExecution(input: CommandExecutionInput): Promise<void> {
    try {
      await persistCommandExecution(this.prisma, input);
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          guildId: input.guildId,
          commandName: input.commandName,
          status: input.status,
        },
        'コマンド利用状況の記録に失敗しました',
      );
    }
  }

  private resolveInitialSyncGuildIds(client: Client): string[] {
    const cachedGuildIds = [...client.guilds.cache.keys()];
    const devGuildId = process.env['DISCORD_GUILD_ID_DEV'];

    if (process.env.NODE_ENV !== 'production' && devGuildId) {
      return [devGuildId];
    }

    return cachedGuildIds;
  }

  private async syncGuild(client: Client, guildId: string): Promise<void> {
    const pluginCommands = await this.pluginLoader.getGuildCommands(guildId);
    this.pluginCommands.set(guildId, pluginCommands);
    await syncGuildCommands(client, guildId, this.registry.getAll(), pluginCommands, this.logger);
  }

  private async replyEphemeral(
    interaction: ChatInputCommandInteraction,
    content: string,
  ): Promise<void> {
    if (interaction.replied || interaction.deferred) {
      await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.reply({ content, flags: MessageFlags.Ephemeral });
  }

  /** Bot を起動する */
  async start(): Promise<void> {
    const token = process.env['DISCORD_BOT_TOKEN'];
    if (!token) {
      throw new Error('DISCORD_BOT_TOKEN が設定されていません');
    }

    // client.login完了後はinteractionを受信できるため、/vc-recap startで新しいactive
    // セッションが作られる可能性がある。後始末は必ずlogin前に行い、起動直後に作られた
    // セッションを誤ってfailed扱いにしないようにする。
    try {
      const purged = await reconcileStaleVcRecapSessions(this.prisma);
      if (purged > 0) {
        this.logger.warn(
          { purged },
          '再起動前に進行中だったVC Recapセッションをfailed扱いにして本文を削除しました',
        );
      }
    } catch (error) {
      this.logger.error({ err: error }, 'VC Recapの再起動時後始末に失敗しました');
    }

    await this.client.login(token);
    this.applyBotPresence(DEFAULT_BOT_PRESENCE_CONFIG);
    try {
      this.applyBotPresence(await loadStoredBotPresence(this.prisma));
    } catch (error) {
      this.logger.warn({ err: error }, '保存済みBot Presence設定のDB読み込みに失敗しました');
    }

    this.discordHealth.observe(this.client);
    this.gatewayObservationTimer = setInterval(() => {
      this.discordHealth.observe(this.client);
    }, this.gatewayObservationIntervalMs);
    this.gatewayObservationTimer.unref();

    this.startActivityIvrmSync();
    this.startActivityDailySync();
    this.startActivityXpEmitter();
    this.startMembershipSync();

    const redisUrl = process.env['REDIS_URL'];
    if (!redisUrl) {
      this.logger.warn('REDIS_URLが未設定のためPlugin Runtimeイベント購読を無効化します');
      return;
    }

    this.healthRedis = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
    });
    this.healthRedis.on('error', () => {
      this.logger.warn('ヘルスチェック用Redis接続でエラーが発生しました');
    });
    try {
      await this.healthRedis.connect();
    } catch {
      this.logger.warn('ヘルスチェック用Redisの初期接続に失敗しました');
    }

    try {
      await this.runtimeEvents.start(redisUrl);
    } catch (error) {
      this.logger.error(
        { err: error },
        'Plugin Runtimeイベント購読の開始に失敗しました。TTL同期で継続します',
      );
    }

    try {
      await this.presenceEvents.start(redisUrl);
    } catch (error) {
      this.logger.error(
        { err: error },
        'Bot Presenceイベント購読の開始に失敗しました。保存済みPresenceで継続します',
      );
    }

    try {
      await this.xpRoleReconciliation.start(redisUrl);
    } catch (error) {
      this.logger.error(
        { err: error },
        'XP報酬Role再同期イベント購読の開始に失敗しました。XP更新自体は継続します',
      );
    }

    try {
      await this.xpRoleSweep.start(redisUrl);
    } catch (error) {
      this.logger.error({ err: error }, 'XP報酬Role一括修復イベント購読の開始に失敗しました');
    }
  }

  private applyBotPresence(config: BotPresenceConfig): void {
    const user = this.client.user;
    if (!user) {
      this.logger.warn('Discord ClientがReadyではないためBot Presenceを適用できません');
      return;
    }

    user.setPresence({
      status: config.status,
      activities: [
        {
          name: config.activityText,
          type: BOT_ACTIVITY_TYPE_MAP[config.activityType],
        },
      ],
    });
    this.logger.info(
      { status: config.status, activityType: config.activityType },
      'Bot Presenceを更新しました',
    );
  }

  async getGuildBotProfile(guildId: string): Promise<GuildBotProfile | null> {
    return getDiscordGuildBotProfile(this.client, guildId);
  }

  async updateGuildBotProfile(
    guildId: string,
    input: GuildBotProfileUpdate,
  ): Promise<GuildBotProfile | null> {
    return updateDiscordGuildBotProfile(this.client, guildId, input);
  }

  async getGuildConfigurationOptions(guildId: string): Promise<GuildConfigurationOptions | null> {
    return loadGuildConfigurationOptions(this.client, guildId);
  }

  async searchGuildMembers(
    guildId: string,
    query: string,
    limit: number,
  ): Promise<GuildMemberOption[] | null> {
    return searchGuildMemberOptions(this.client, guildId, query, limit);
  }

  /**
   * VALORANT ポータル API (S6-H1) 用: actor の Guild メンバー情報を
   * 返す。権限 (Administrator || ManageGuild) はここで算出し、
   * 呼び出し側からの申告は受けない。メンバーでなければ null。
   * 権限の鮮度のためキャッシュに無ければ REST で取得する。
   */
  /** VALORANT ポータル API (S6-H2) の Discord 反映ポート用クライアント */
  getValorantPortalDiscordClient(): unknown {
    return this.client;
  }

  async getValorantPortalMember(
    guildId: string,
    userId: string,
  ): Promise<ValorantPortalMemberInfo | null> {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return null;
    const member =
      guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
    if (!member) return null;
    return {
      userId,
      displayName: member.displayName,
      isAdmin:
        member.permissions.has(PermissionFlagsBits.Administrator) ||
        member.permissions.has(PermissionFlagsBits.ManageGuild),
    };
  }

  /** VALORANT ポータル API 用: 投稿先チャンネルと VC の候補 (Guild キャッシュから) */
  listValorantPortalChannels(guildId: string): {
    textChannels: ValorantPortalChannelOption[];
    voiceChannels: ValorantPortalChannelOption[];
  } | null {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return null;
    const me = guild.members.me;
    const textChannels: (ValorantPortalChannelOption & { position: number })[] = [];
    const voiceChannels: (ValorantPortalChannelOption & { position: number })[] = [];
    for (const channel of guild.channels.cache.values()) {
      if (
        channel.type === ChannelType.GuildText ||
        channel.type === ChannelType.GuildAnnouncement
      ) {
        const permissions = me ? channel.permissionsFor(me) : null;
        if (permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
          textChannels.push({ id: channel.id, name: channel.name, position: channel.position });
        }
      } else if (channel.type === ChannelType.GuildVoice) {
        voiceChannels.push({ id: channel.id, name: channel.name, position: channel.position });
      }
    }
    const byPosition = (
      a: ValorantPortalChannelOption & { position: number },
      b: ValorantPortalChannelOption & { position: number },
    ) => a.position - b.position || a.name.localeCompare(b.name);
    const strip = ({ id, name }: ValorantPortalChannelOption) => ({ id, name });
    return {
      textChannels: textChannels.sort(byPosition).map(strip),
      voiceChannels: voiceChannels.sort(byPosition).map(strip),
    };
  }

  /**
   * VALORANT ポータル API (S9-2) 用: 対象 Guild の VC スナップショット
   * を Bot の Discord client から取得する。S3 の
   * `currentValorantVoiceMembers` は interaction 前提のため流用せず、
   * こちらは client (キャッシュ + REST) から辿る。fail-closed の
   * 性質は S3 と同じで、メンバー取得の REST エラーでは部分データを
   * 返さず例外にする (ポータル側が 503 `unavailable` に倒す)。
   * Bot ユーザーは除外し、在室者がいないチャンネルは含めない。
   * シャード未接続時と unavailable な Guild では古いキャッシュを
   * 返さず同じく例外にする。メンバー取得は同時実行数を絞った
   * バッチで行い、大規模チャンネルでも全体を落とさない
   * (取得自体の失敗は従来どおり例外のまま)。
   * GuildVoiceStates intent は bot.ts で有効化済み。
   */
  async listValorantPortalVoiceMembers(
    guildId: string,
  ): Promise<ValorantPortalVoiceChannelSnapshot[]> {
    if (!this.discordHealth.snapshot(this.client).connected) {
      throw new Error('guild unavailable');
    }
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild || !guild.available) throw new Error('guild unavailable');
    const voiceIdsByChannel = new Map<string, string[]>();
    for (const voice of guild.voiceStates.cache.values()) {
      if (!voice.channelId) continue;
      const ids = voiceIdsByChannel.get(voice.channelId) ?? [];
      ids.push(voice.id);
      voiceIdsByChannel.set(voice.channelId, ids);
    }
    const snapshots: (ValorantPortalVoiceChannelSnapshot & { position: number })[] = [];
    for (const [channelId, voiceIds] of voiceIdsByChannel) {
      const channel = guild.channels.cache.get(channelId);
      if (
        !channel ||
        !channel.isVoiceBased() ||
        (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)
      ) {
        continue;
      }
      const members: GuildMember[] = [];
      for (let offset = 0; offset < voiceIds.length; offset += VOICE_MEMBER_FETCH_BATCH_SIZE) {
        const batchIds = voiceIds.slice(offset, offset + VOICE_MEMBER_FETCH_BATCH_SIZE);
        members.push(...(await Promise.all(batchIds.map((id) => guild.members.fetch(id)))));
      }
      const occupants = members
        .filter((member) => !member.user.bot && member.voice.channelId === channelId)
        .map((member) => ({ userId: member.id, displayName: member.displayName }))
        .sort((a, b) => a.userId.localeCompare(b.userId));
      if (occupants.length === 0) continue;
      snapshots.push({
        id: channel.id,
        name: channel.name,
        position: channel.position,
        members: occupants,
      });
    }
    snapshots.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    return snapshots.map(({ id, name, members }) => ({ id, name, members }));
  }

  /** VALORANT ポータル API 用: 参加者等の表示名を Guild メンバーから解決する */
  async resolveValorantPortalDisplayNames(
    guildId: string,
    userIds: readonly string[],
  ): Promise<Map<string, string>> {
    const resolved = new Map<string, string>();
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return resolved;
    await Promise.all(
      userIds.map(async (userId) => {
        const member =
          guild.members.cache.get(userId) ?? (await guild.members.fetch(userId).catch(() => null));
        if (member) resolved.set(userId, member.displayName);
      }),
    );
    return resolved;
  }

  async addRuleMemberRole(input: {
    guildId: string;
    userId: string;
    roleId: string;
    actorId: string;
    ruleId: string;
    triggerExecutionId: string;
  }): Promise<{ status: 'added' | 'already-present'; auditRecorded: boolean }> {
    if (input.roleId === HERTA_STUDIO_ROOT_DISCORD_ROLE_ID) {
      throw namedError('DiscordMemberRoleRootProtected');
    }

    const guild = this.client.guilds.cache.get(input.guildId);
    if (!guild) throw namedError('DiscordGuildNotAvailable');

    let botMember = guild.members.me;
    if (!botMember) {
      try {
        botMember = await guild.members.fetchMe();
      } catch (error) {
        this.logger.warn(
          { err: error, guildId: input.guildId },
          'Bot member状態を取得できませんでした',
        );
        throw namedError('DiscordBotMemberNotAvailable');
      }
    }
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
      throw namedError('DiscordManageRolesPermissionMissing');
    }

    let role;
    try {
      role = await guild.roles.fetch(input.roleId);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId: input.guildId, roleId: input.roleId },
        'Rule Role付与対象の取得に失敗しました',
      );
      throw namedError('DiscordRoleNotAvailable');
    }
    if (!role) throw namedError('DiscordRoleNotAvailable');
    if (role.managed || !role.editable) throw namedError('DiscordRoleNotAssignable');

    let member;
    try {
      member = await guild.members.fetch(input.userId);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId: input.guildId, userId: input.userId },
        'Rule Role付与対象memberの取得に失敗しました',
      );
      throw namedError('DiscordMemberNotAvailable');
    }
    if (member.user.bot) throw namedError('DiscordBotMemberRoleAssignmentDenied');
    if (member.roles.cache.has(input.roleId)) {
      return { status: 'already-present', auditRecorded: true };
    }
    if (!member.manageable) throw namedError('DiscordMemberNotManageable');

    try {
      await member.roles.add(role, `Herta Rule ${input.ruleId}`);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId: input.guildId, userId: input.userId, roleId: input.roleId },
        'RuleからDiscord Roleを付与できませんでした',
      );
      throw namedError('DiscordMemberRoleAddFailed');
    }

    let auditRecorded = true;
    try {
      await this.prisma.auditLog.create({
        data: {
          guildId: input.guildId,
          actorId: input.actorId,
          event: 'rule.member_role_added',
          targetType: 'member',
          targetId: input.userId,
          changes: { roleId: input.roleId, status: 'added' },
          severity: 'warning',
          metadata: {
            ruleId: input.ruleId,
            triggerExecutionId: input.triggerExecutionId,
            operationSource: 'rule-engine',
            securitySensitive: true,
          },
        },
      });
    } catch (error) {
      auditRecorded = false;
      this.logger.error(
        {
          err: error,
          guildId: input.guildId,
          userId: input.userId,
          roleId: input.roleId,
          ruleId: input.ruleId,
        },
        'Rule Role付与のAudit Log保存に失敗しました',
      );
    }

    return { status: 'added', auditRecorded };
  }

  async reconcileXpRewardRoles(
    guildId: string,
    userId: string,
  ): Promise<XpRewardRoleReconciliationResult | null> {
    const rawConfig = await this.pluginLoader.getGuildPluginConfig(guildId, 'xp-level');
    if (!rawConfig) {
      this.logger.debug(
        { guildId, userId },
        'XP / Level Pluginが無効なため報酬Role再同期をスキップします',
      );
      return null;
    }

    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) {
      this.logger.warn(
        { guildId, userId },
        'GuildがBot cacheにないためXP報酬Role再同期をスキップします',
      );
      return null;
    }

    let member;
    try {
      member = await guild.members.fetch(userId);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId, userId },
        '対象メンバーを取得できないためXP報酬Role再同期をスキップします',
      );
      return null;
    }

    const profile = await getXpProfile(this.prisma, guildId, userId);
    const level = levelForXp(profile?.xp ?? 0);
    const result = await reconcileXpRewardRolesForMember({
      member,
      config: normalizeXpLevelConfig(rawConfig),
      level,
      logger: this.logger,
    });
    this.logger.info(
      {
        guildId,
        userId,
        level,
        added: result.addedRoleIds.length,
        removed: result.removedRoleIds.length,
        skipped: result.skippedRoleIds.length,
        failed: result.failedRoleIds.length,
      },
      'XP報酬Roleの再同期を完了しました',
    );
    return result;
  }

  /**
   * ブラウザ(apps/studio)でMBTI診断を完了した場合のRole付与。StudioはBotトークンを
   * 持たないため、内部API(health/server.tsの/internal/guilds/:guildId/mbti/role-reconciliation)
   * 経由でこのメソッドが呼ばれる。Discordボタンでの回答(mbti.ts内のtryAssignMbtiRole)と
   * 同じreconcileMbtiRole()を使い、Role付与の判定ロジック自体は重複させない。
   */
  async reconcileMbtiRoleForWebQuiz(
    guildId: string,
    discordUserId: string,
    resultType: string,
  ): Promise<MbtiRoleReconciliationResult | null> {
    const rawConfig = await this.pluginLoader.getGuildPluginConfig(guildId, 'mbti');
    if (!rawConfig) {
      this.logger.debug(
        { guildId, discordUserId },
        'MBTI Pluginが無効なためWeb診断のRole付与をスキップします',
      );
      return null;
    }

    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) {
      this.logger.warn(
        { guildId, discordUserId },
        'GuildがBot cacheにないためMBTI Web診断のRole付与をスキップします',
      );
      return null;
    }

    let member;
    try {
      member = await guild.members.fetch(discordUserId);
    } catch (error) {
      this.logger.warn(
        { err: error, guildId, discordUserId },
        '対象メンバーを取得できないためMBTI Web診断のRole付与をスキップします',
      );
      return null;
    }

    const config = normalizeMbtiConfig(rawConfig);
    return reconcileMbtiRoleForMember({
      member,
      roleMap: config.mbtiRoles,
      resultType,
      logger: this.logger,
    });
  }

  /**
   * 誕生日の手動配信(#1062)。StudioはBotトークンを持たないため、内部API
   * (health/server.tsの/internal/guilds/:guildId/birthday/manual-delivery)
   * 経由でこのメソッドが呼ばれる。実行本体はBirthday Roleプラグインの
   * runManualBirthdayDeliveryで、通常サイクルと同じ配信処理・冪等キーを
   * 共有する。プラグインが有効化されていないGuildでは、プラグイン側が
   * 理由コード plugin_not_enabled を結果として返す。
   */
  async runManualBirthdayDelivery(
    guildId: string,
    input: ManualBirthdayDeliveryInput,
  ): Promise<ManualBirthdayDeliveryResult> {
    return runManualBirthdayDeliveryForGuild(guildId, input);
  }

  /**
   * Onboarding ウェルカム設定の内部 API (Herta #1250) 用:
   * Admin のチャンネル picker へ、Bot が閲覧・投稿できる
   * テキストチャンネル一覧を返す。
   */
  async getOnboardingWelcomeChannels(
    guildId: string,
  ): Promise<OnboardingWelcomeChannelItem[] | null> {
    return listOnboardingWelcomeChannels(this.client, guildId);
  }

  /**
   * スマホチャット中継の内部 API (Herta #1291) 用:
   * 対象スレッドの最新メッセージを都度 Discord から取得する。
   * 履歴は保存しない (Bot 側にもキャッシュを置かない)。
   */
  async getPhoneChatThreadMessages(
    guildId: string,
    threadId: string,
    limit: number,
    after?: string,
  ): Promise<PhoneChatThreadMessages | null> {
    return fetchPhoneChatThreadMessages(this.client, guildId, threadId, limit, after);
  }

  /**
   * Onboarding ウェルカム設定の内部 API (Herta #1250) 用:
   * 現在保存されている設定でテスト送信する。プラグインが有効化
   * されていない Guild (config が引けない) では理由コード
   * plugin_not_enabled を結果として返す (誕生日手動配信と同じ流儀)。
   */
  async runOnboardingWelcomeTestSend(
    guildId: string,
    input: { channelId: string; deadlineAt?: number; requestId?: string },
  ): Promise<OnboardingWelcomeTestSendResult> {
    // 冪等リプレイは保存済み設定のゲートより先に解決する。送信後に
    // プラグインが無効化されたり DB 読込が失敗したりしても、投稿
    // 済みメッセージの結果をリトライへ返せるようにするため (ゲート
    // を先に通すと、投稿済みなのに plugin_not_enabled や 503 が返り、
    // 呼び出し側の監査に sent が残らない)。
    if (input.requestId) {
      const replay = await findOnboardingWelcomeTestSendReplay(
        guildId,
        input.requestId,
        input.channelId,
      );
      if (replay) return replay;
    }
    // テスト送信は「いま保存した設定」で送るのが前提なので、Plugin
    // 設定キャッシュ (TTL 60秒) を経由せず DB から直接読む
    // (xp-level の sweep と同じ方式)。loader 経由だと DB 読込エラーが
    // 握り潰されて plugin_not_enabled に化けるため、ここではエラーを
    // そのまま伝播させ、route 側で 503 に倒す。
    const plugin = await this.prisma.guildPlugin.findUnique({
      where: { guildId_pluginId: { guildId, pluginId: 'onboarding' } },
      select: { enabled: true, config: true },
    });
    if (!plugin?.enabled) return { status: 'plugin_not_enabled' };
    const config = normalizeOnboardingConfig(plugin.config);
    if (!config.enabled) return { status: 'plugin_not_enabled' };
    return sendOnboardingWelcomeTestMessage(this.client, guildId, {
      channelId: input.channelId,
      config,
      ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    });
  }

  /**
   * ログインボーナスカードの Admin テスト送信 (Herta #1273) 用:
   * Admin のチャンネル picker へ、Bot が閲覧・投稿できる
   * テキストチャンネル一覧を返す (welcome と同じ規則)。
   */
  async getDailyBonusTestChannels(guildId: string): Promise<DailyBonusTestChannelItem[] | null> {
    return listDailyBonusTestChannels(this.client, guildId);
  }

  /**
   * ログインボーナスカードの Admin テスト送信 (Herta #1273) 用:
   * 呼び出し側 (apps/api) が解決したデザインと合成データで描画し、
   * 指定チャンネルへ投稿する。実受取・台帳には一切触れない。
   * キャラ素材は既存の config provider の media 取得経路で引く
   * (署名主体は Bot 自身)。公開中 revision が参照する素材のみ
   * 取得できるため、下書きデザインではキャラなしになる場合が
   * あり、その場合は結果の characterAttached が false になる。
   */
  async runDailyBonusTestSend(
    guildId: string,
    input: DailyBonusTestSendInput,
  ): Promise<DailyBonusTestSendResult> {
    // 冪等リプレイは他のゲートより先に解決する (welcome と同じ理由:
    // 投稿済みなのに失敗を返すと呼び出し側の監査に sent が残らない)。
    if (input.requestId) {
      const replay = await findDailyBonusTestSendReplay(guildId, input.requestId, input.channelId);
      if (replay) return replay;
    }
    const botUserId = this.client.user?.id;
    return sendDailyBonusTestMessage(this.client, guildId, input, {
      fetchCharacterImage: botUserId
        ? (candidate) =>
            getHertaDailyBonusCardConfigProvider({
              guildId,
              userId: botUserId,
            }).fetchCharacterImage(candidate)
        : undefined,
    });
  }

  async reconcileGuildXpRewardRoles(event: XpRoleSweepEvent): Promise<void> {
    const { guildId, requestId } = event;
    const fail = async (failureCode: string): Promise<void> => {
      await this.prisma.auditLog.create({
        data: {
          guildId,
          actorId: event.actorId,
          event: 'leaderboard.xp_role_sweep_failed',
          targetType: 'guild',
          targetId: guildId,
          severity: 'warning',
          metadata: {
            requestId,
            reason: event.reason,
            operationSource: 'bot',
            failureCode,
          },
        },
      });
    };

    if (!guildMembersIntentEnabled()) {
      this.logger.warn(
        { guildId, requestId },
        'Guild Members Intentが無効なためXP報酬Role一括修復を実行できません',
      );
      await fail('guild_members_intent_disabled');
      return;
    }

    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) {
      await fail('guild_not_cached');
      return;
    }

    const plugin = await this.prisma.guildPlugin.findUnique({
      where: { guildId_pluginId: { guildId, pluginId: 'xp-level' } },
      select: { enabled: true, config: true },
    });
    if (!plugin?.enabled) {
      await fail('xp_level_plugin_disabled');
      return;
    }

    try {
      const result = await sweepGuildXpRewardRoles({
        guild,
        prisma: this.prisma,
        config: normalizeXpLevelConfig(plugin.config),
        logger: this.logger,
      });
      await this.prisma.auditLog.create({
        data: {
          guildId,
          actorId: event.actorId,
          event: 'leaderboard.xp_role_sweep_completed',
          targetType: 'guild',
          targetId: guildId,
          severity: result.failedRoles > 0 ? 'warning' : 'info',
          changes: result,
          metadata: {
            requestId,
            reason: event.reason,
            operationSource: 'bot',
            result,
          },
        },
      });
      this.logger.info({ guildId, requestId, ...result }, 'XP報酬Role一括修復を完了しました');
    } catch (error) {
      this.logger.error(
        { err: error, guildId, requestId },
        'XP報酬Role一括修復の実行に失敗しました',
      );
      await fail('sweep_execution_failed');
    }
  }

  getDiscordHealthObservation(): DiscordHealthObservation {
    return this.discordHealth.snapshot(this.client);
  }

  getGuildCount(): number {
    return this.client.guilds.cache.size;
  }

  getGuildIds(): string[] {
    return [...this.client.guilds.cache.keys()];
  }

  /**
   * ivrm-web (member.ivrm.jp) 側への活動統計fire-and-forget同期を開始する。
   * `IVRM_WEB_API_BASE_URL` / `HERTA_ACTIVITY_SYNC_SECRET` 未設定時は何もしない
   * (この機能はivrm-web連携が任意のため、Community Points等の既存挙動には影響しない)。
   */
  private startActivityIvrmSync(): void {
    const config = resolveActivityIvrmSyncConfig(process.env);
    if (!config) return;

    void this.runActivityIvrmSync(config);
    this.activityIvrmSyncTimer = setInterval(() => {
      void this.runActivityIvrmSync(config);
    }, ACTIVITY_IVRM_SYNC_INTERVAL_MS);
    this.activityIvrmSyncTimer.unref();
  }

  private async runActivityIvrmSync(config: ActivityIvrmSyncConfig): Promise<void> {
    // 同期対象を25人上限からguild全ユーザーへ拡大したことで、1回あたりの所要時間が
    // guildの規模次第で同期間隔(6時間)に近づく・超える可能性がある。setIntervalは
    // 前回の完了を待たないため、single-flightガードで多重実行を防ぐ。
    if (this.activityIvrmSyncInFlight) {
      this.logger.warn('前回のivrm-web活動統計同期がまだ完了していないためスキップします');
      return;
    }
    this.activityIvrmSyncInFlight = true;
    try {
      for (const guildId of this.getGuildIds()) {
        try {
          await this.syncGuildActivityToIvrmWeb(guildId, config);
        } catch (error) {
          this.logger.warn({ err: error, guildId }, 'ivrm-webへの活動統計同期に失敗しました');
        }
      }
    } finally {
      this.activityIvrmSyncInFlight = false;
    }
  }

  /**
   * ポイントが1以上あるguild全メンバーを対象にmember.ivrm.jpへ活動統計スナップショットを
   * 同期する。以前はCommunity Points上位25人(表示用leaderboardクエリの上限)に限定して
   * いたが、それ以外のメンバーがivrm-web側で永久に未同期のままになる(本人のPoint表示が
   * 古いまま更新されない)問題があったため、表示用の上限を適用しないgetAllCommunityPointsEntries
   * を使う。
   */
  private async syncGuildActivityToIvrmWeb(
    guildId: string,
    config: ActivityIvrmSyncConfig,
  ): Promise<void> {
    const activityRules = await this.getActivityRules(guildId);
    const rates = communityPointsRatesFromConfig(activityRules);
    const leaderboard = await getAllCommunityPointsEntries(this.prisma, {
      guildId,
      start: ACTIVITY_IVRM_SYNC_EPOCH,
      end: new Date(),
      rates,
    });
    if (leaderboard.length === 0) return;

    const occurredAt = new Date().toISOString();
    for (const entry of leaderboard) {
      const totals = await getCommunityActivityTotals(this.prisma, guildId, entry.userId, 'all');
      await pushActivityStatsToIvrmWeb(
        config,
        {
          eventId: randomUUID(),
          discordUserId: entry.userId,
          messagesTotal: totals.messages,
          voiceSecondsTotal: totals.voiceSeconds,
          pointsTotal: entry.points,
          occurredAt,
        },
        this.logger,
      );
    }
  }

  /**
   * クエストボード B7e 向けの日次活動集計 (reactions_given / commands) の
   * ivrm-web への push を開始する。`HERTA_ACTIVITY_DAILY_SYNC_ENABLED=true`
   * かつ必須envが揃っている場合のみ開始する (既定OFF)。失敗しても Bot の
   * 他機能には影響せず、次回 cycle で同じ窓を再送する (置換 upsert で冪等)。
   */
  private startActivityDailySync(): void {
    const config = resolveActivityDailySyncConfig(process.env);
    if (!config) return;

    void this.runActivityDailySync(config);
    this.activityDailySyncTimer = setInterval(() => {
      void this.runActivityDailySync(config);
    }, ACTIVITY_DAILY_SYNC_INTERVAL_MS);
    this.activityDailySyncTimer.unref();
  }

  private async runActivityDailySync(config: ActivityDailySyncConfig): Promise<void> {
    // setInterval は前回の完了を待たないため、single-flight ガードで多重実行を防ぐ。
    if (this.activityDailySyncInFlight) {
      this.logger.warn('前回のivrm-web日次活動集計同期がまだ完了していないためスキップします');
      return;
    }
    this.activityDailySyncInFlight = true;
    try {
      const rows = await collectActivityDailyRows(this.prisma, config.guildId, new Date());
      await pushActivityDailyToIvrmWeb(config, rows, this.logger);
      // Year Recap 向けのゲーム別日次も同じ cycle・同じ窓で送る。
      // 失敗しても日次集計側には影響させない (fail-soft、次回 cycle で再送)。
      try {
        const gameRows = await collectGameActivityDailyRows(
          this.prisma,
          config.guildId,
          new Date(),
        );
        await pushGameActivityDailyToIvrmWeb(config, gameRows, this.logger);
      } catch (error) {
        this.logger.warn(
          { err: error, guildId: config.guildId },
          'ivrm-webへのゲーム別日次活動同期に失敗しました',
        );
      }
    } catch (error) {
      this.logger.warn(
        { err: error, guildId: config.guildId },
        'ivrm-webへの日次活動集計同期に失敗しました',
      );
    } finally {
      this.activityDailySyncInFlight = false;
    }
  }

  /**
   * guildの現在メンバーで在籍スナップショットをフル同期する(#1091)。
   * Botアカウントは活動収集の対象外のためスナップショットにも含めない。
   * 取得はdaily-bonusの人口取得と同じくタイムアウト付きのfetchを使う。
   */
  private async syncGuildMembershipSnapshot(guildId: string): Promise<void> {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) return;
    const members = await guild.members.fetch({ time: 30_000 });
    const humanMembers = [...members.values()].filter((member) => !member.user.bot);
    const snapshot = humanMembers.map((member) => ({
      userId: member.id,
      joinedAt: member.joinedAt,
    }));
    await replaceCommunityGuildMembershipSnapshot(this.prisma, guildId, snapshot);
    // プロフィールスナップショットも同じ取得結果で一括upsertする
    // (#1111、在籍同期と同タイミング)。プロフィール側の失敗で
    // 在籍同期まで失敗扱いにしないよう、ここで握る。
    try {
      const { failedUserIds } = await upsertCommunityMemberProfiles(
        this.prisma,
        guildId,
        humanMembers.map((member) => communityMemberProfileEntry(member)),
      );
      if (failedUserIds.length > 0) {
        this.logger.warn(
          { guildId, failedUserIds },
          'プロフィールスナップショットの一部upsertに失敗しました',
        );
      }
    } catch (error) {
      this.logger.warn(
        { err: error, guildId },
        'プロフィールスナップショットのフル同期に失敗しました',
      );
    }
  }

  /**
   * 在籍スナップショットの日次フル同期を開始する(#1091、U-L4)。
   * 外部送信を伴わない内部同期のためenvゲートは無く常時動く。起動時
   * フル同期(ClientReady)とイベント駆動更新の取りこぼしを日次で回復
   * する。開始直後にも1回実行し、起動時同期と競合しても全量置換の
   * 冪等性とsingle-flightガードで安全。
   */
  private startMembershipSync(): void {
    void this.runMembershipSync();
    this.membershipSyncTimer = setInterval(() => {
      void this.runMembershipSync();
    }, COMMUNITY_MEMBERSHIP_SYNC_INTERVAL_MS);
    this.membershipSyncTimer.unref();
  }

  private async runMembershipSync(): Promise<void> {
    // setInterval は前回の完了を待たないため、single-flight ガードで多重実行を防ぐ。
    if (this.membershipSyncInFlight) {
      this.logger.warn('前回の在籍スナップショット同期がまだ完了していないためスキップします');
      return;
    }
    this.membershipSyncInFlight = true;
    try {
      for (const guildId of this.client.guilds.cache.keys()) {
        try {
          await this.syncGuildMembershipSnapshot(guildId);
        } catch (error) {
          this.logger.warn(
            { err: error, guildId },
            '在籍スナップショットの日次フル同期に失敗しました',
          );
        }
      }
    } finally {
      this.membershipSyncInFlight = false;
    }
  }

  /**
   * ivrm-web Points v3 Activity XP 取込 (#877) への送信を開始する。
   * `HERTA_XP_EMITTER_ENABLED=true` かつ必須envが揃っている場合のみ開始する
   * (既定OFF)。Guild XP・ランキング・Role・Community Points には一切触れない。
   */
  private startActivityXpEmitter(): void {
    const config = resolveActivityXpEmitterConfig(process.env);
    if (!config) return;

    void this.runActivityXpEmitterTick(config);
    this.activityXpEmitterTimer = setInterval(() => {
      void this.runActivityXpEmitterTick(config);
    }, ACTIVITY_XP_EMITTER_INTERVAL_MS);
    this.activityXpEmitterTimer.unref();
  }

  private async runActivityXpEmitterTick(config: ActivityXpEmitterConfig): Promise<void> {
    // setInterval は前回の完了を待たないため、single-flight ガードで多重実行を防ぐ。
    // 401/403 を受けた後は設定異常として、プロセス再起動まで送信しない。
    if (this.activityXpEmitterInFlight || this.activityXpEmitterAuthHalted) return;
    this.activityXpEmitterInFlight = true;
    try {
      const now = new Date();
      const counters = { enqueued: 0, sent: 0, dropped: 0, retried: 0, failed: 0 };

      // 直近に閉じた1時間窓を集計して outbox に積む。起動直後の最初の tick では
      // 集計せず窓位置だけを記録する。Bot が止まっていた時間分の窓は送信されず、
      // 遡及付与はしない (XP は Bot 稼働中の活動からだけ貯まる)。
      const { start, end } = latestClosedActivityXpWindow(now);
      const windowStartIso = start.toISOString();
      if (this.activityXpEmitterLastWindowStart === undefined) {
        this.activityXpEmitterLastWindowStart = windowStartIso;
      } else if (this.activityXpEmitterLastWindowStart !== windowStartIso) {
        const payloads = await collectActivityXpPayloads(this.prisma, config.guildId, start, end);
        counters.enqueued = await enqueueActivityXpPayloads(this.prisma, payloads);
        this.activityXpEmitterLastWindowStart = windowStartIso;
      }

      const rows = await listDueActivityXpOutboxRows(this.prisma, now);
      for (const row of rows) {
        if (row.guildId !== config.guildId) continue;
        const result = await sendActivityXpOutboxPayload(config, row, this.logger);
        if (result.outcome === 'sent') {
          await markActivityXpOutboxSent(this.prisma, row.id, result.status ?? 200, new Date());
          counters.sent += 1;
        } else if (result.outcome === 'dropped') {
          // 409 (未連携/競合)・422 (ポリシー外/上限超過) は恒久扱い。再送しない。
          await markActivityXpOutboxDropped(this.prisma, row.id, result.status ?? 0);
          counters.dropped += 1;
          this.logger.warn(
            { sourceEventId: row.sourceEventId, status: result.status },
            'Activity XPイベントがivrm-web側で恒久扱いとなり破棄されました (未連携またはポリシー外/上限超過)',
          );
        } else if (result.outcome === 'auth_failure') {
          await touchActivityXpOutboxAuthFailure(this.prisma, row.id, result.status ?? 0);
          this.activityXpEmitterAuthHalted = true;
          this.logger.error(
            { sourceEventId: row.sourceEventId, status: result.status },
            'Activity XP送信が認証エラーとなったため送信を停止します。HERTA_POINTS_SECRET と IVRM_INTEGRATION_GUILD_ID の設定を確認してください (再開にはBotの再起動が必要です)',
          );
          break;
        } else {
          const failed = await markActivityXpOutboxRetry(
            this.prisma,
            row,
            { status: result.status, error: result.error },
            new Date(),
          );
          if (failed) {
            counters.failed += 1;
            this.logger.error(
              { sourceEventId: row.sourceEventId },
              'Activity XPイベントが再送上限に達したためfailedになりました',
            );
          } else {
            counters.retried += 1;
          }
        }
      }

      if (
        counters.enqueued > 0 ||
        counters.sent > 0 ||
        counters.dropped > 0 ||
        counters.failed > 0
      ) {
        this.logger.info(counters, 'Activity XP送信tickの結果');
      }

      // 運用可視化 (ivrm-web #1646): outbox の状態スナップショットを ivrm_api へ
      // push し、Admin で送信状態を見られるようにする。IVRM_API_DATABASE_URL が
      // 無ければ何もせず、失敗しても送信サイクルに影響しない (fail-soft)。
      await reportActivityXpEmitterStatus({
        prisma: this.prisma,
        guildId: config.guildId,
        env: process.env,
        logger: this.logger,
      });
    } catch (error) {
      this.logger.warn({ err: error }, 'Activity XP送信tickに失敗しました');
    } finally {
      this.activityXpEmitterInFlight = false;
    }
  }

  async probeDatabase(): Promise<void> {
    await this.prisma.$queryRaw`SELECT 1`;
  }

  async probeRedis(): Promise<void> {
    if (!this.healthRedis) throw new Error('Redis is not configured');
    await this.healthRedis.ping();
  }

  async getWorkerHeartbeat(): Promise<string | null> {
    if (!this.healthRedis) throw new Error('Redis is not configured');
    return this.healthRedis.get(HERTA_WORKER_HEARTBEAT_KEY);
  }

  /** Bot を停止する */
  async stop(): Promise<void> {
    if (this.gatewayObservationTimer) {
      clearInterval(this.gatewayObservationTimer);
      this.gatewayObservationTimer = undefined;
    }
    if (this.activityIvrmSyncTimer) {
      clearInterval(this.activityIvrmSyncTimer);
      this.activityIvrmSyncTimer = undefined;
    }
    if (this.activityDailySyncTimer) {
      clearInterval(this.activityDailySyncTimer);
      this.activityDailySyncTimer = undefined;
    }
    if (this.activityXpEmitterTimer) {
      clearInterval(this.activityXpEmitterTimer);
      this.activityXpEmitterTimer = undefined;
    }

    await Promise.allSettled([
      this.runtimeEvents.stop(),
      this.presenceEvents.stop(),
      this.xpRoleReconciliation.stop(),
      this.xpRoleSweep.stop(),
    ]);
    const guildIds = [...this.client.guilds.cache.keys()];
    const results = await Promise.allSettled(
      guildIds.map((guildId) => this.pluginLoader.disableGuildPlugins(guildId)),
    );
    const rejected = results.filter((result) => result.status === 'rejected').length;
    if (rejected > 0) {
      this.logger.warn({ rejected }, '停止時に一部Pluginの無効化処理が失敗しました');
    }

    this.pluginCache.invalidateAll();
    this.pluginCommands.clear();

    const healthRedis = this.healthRedis;
    this.healthRedis = undefined;
    if (healthRedis) {
      await healthRedis.quit().catch(() => healthRedis.disconnect());
    }
    await this.prisma.$disconnect().catch(() => undefined);

    this.client.destroy();
    this.discordHealth.markDisconnected();
    this.logger.info('Bot を停止しました');
  }

  /** Plugin設定変更時にGuildのCommand一覧を再構築する。 */
  async resyncGuild(guildId: string): Promise<void> {
    await this.pluginLoader.disableGuildPlugins(guildId);
    this.pluginCache.invalidate(guildId);
    await this.syncGuild(this.client, guildId);
  }
}
