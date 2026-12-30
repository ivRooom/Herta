import {
  getPrismaClient,
  pruneAiGenerationEvents,
  pruneCommandExecutionEvents,
  pruneExpiredMbtiWebQuizSessions,
  pruneMbtiResultAccess,
  pruneMbtiStatsEvents,
  pruneServiceHealthSnapshots,
  pruneVoiceConsentAccess,
  recordServiceHealthSnapshot,
  MBTI_STATS_DEFAULT_RETENTION_DAYS,
  type ServiceHealthSnapshotInput,
} from '@herta/db';
import {
  pruneAutoResponseExecutionEvents,
  type AutoResponsePrismaClient,
} from '@herta/plugin-catalog/auto-response-service';
import { createLogger } from '@herta/logger';
import { HERTA_STUDIO_ROOT_DISCORD_ROLE_ID } from '@herta/shared';
import { HertaBot } from './bot.js';
import { scrubExpiredMemberActivityContent } from './plugins/activity-log-repository.js';
import { loadHealthConfig } from './health/config.js';
import { HealthHttpServer } from './health/server.js';
import {
  isValorantPortalApiConfigured,
  loadValorantPortalApiConfig,
  type ValorantPortalDeps,
  type ValorantPortalPrisma,
} from './plugins/valorant-portal-api.js';
import {
  isNewYearAnnouncePostConfigured,
  isNewYearSummaryPostConfigured,
  isNewYearSummaryTestConfigured,
  loadNewYearAnnouncePostConfig,
  loadNewYearSummaryPostConfig,
  resolveNewYearSummaryPostRouteConfig,
} from './plugins/new-year-portal-api.js';
import { createNewYearSummaryPostOperations } from './plugins/new-year-summary-post.js';
import {
  startValorantPortalApiServer,
  type ValorantPortalApiServer,
} from './plugins/valorant-portal-server.js';
import { createValorantPortalDiscordPort } from './plugins/valorant.js';
import { createValorantPortalOperations } from './plugins/valorant-portal-operations.js';
import { createValorantPortalTrollOperations } from './plugins/valorant-portal-troll.js';
import { createValorantPortalWerewolfOperations } from './plugins/valorant-portal-werewolf.js';
import { HertaHealthService } from './health/service.js';
import { RuleProductionRuntime } from './rules/runtime.js';
import { createPrismaRuleRuntimeStore } from './rules/store.js';

const logger = createLogger({
  name: 'herta-bot',
  level: process.env['BOT_LOG_LEVEL'],
});

const healthConfig = loadHealthConfig();
const bot = new HertaBot(logger, healthConfig.heartbeatStaleMs);
const ruleRuntime = process.env['DATABASE_URL']
  ? new RuleProductionRuntime({
      store: createPrismaRuleRuntimeStore(getPrismaClient()),
      memberRoles: {
        addRole: (input) => bot.addRuleMemberRole(input),
      },
      security: {
        authorizeRuleActor: async (guildId, actorId) => {
          const members = await bot.searchGuildMembers(guildId, actorId, 1);
          const actor = members?.find((member) => member.id === actorId);
          return actor?.roleIds.includes(HERTA_STUDIO_ROOT_DISCORD_ROLE_ID) ?? false;
        },
        canCreateRole: async (guildId) => {
          const options = await bot.getGuildConfigurationOptions(guildId);
          return options?.bot.manageRoles ?? false;
        },
        canDeleteRole: async (guildId, roleId) => {
          if (roleId === HERTA_STUDIO_ROOT_DISCORD_ROLE_ID) return false;
          const options = await bot.getGuildConfigurationOptions(guildId);
          if (!options?.bot.manageRoles) return false;
          const role = options.roles.find((candidate) => candidate.id === roleId);
          return Boolean(role && role.editable && !role.managed);
        },
      },
      logger,
    })
  : undefined;

bot.setRuleRuntimeEventSink(
  ruleRuntime ? { memberJoined: (input) => ruleRuntime.dispatchMemberJoined(input) } : undefined,
);

const version = process.env['HERTA_VERSION']?.trim() || '0.1.0';
const healthService = new HertaHealthService({
  config: healthConfig,
  logger,
  version,
  probes: {
    discord: () => bot.getDiscordHealthObservation(),
    guildCount: () => bot.getGuildCount(),
    ...(process.env['DATABASE_URL'] ? { database: () => bot.probeDatabase() } : {}),
    ...(process.env['REDIS_URL']
      ? {
          redis: () => bot.probeRedis(),
          workerHeartbeat: () => bot.getWorkerHeartbeat(),
        }
      : {}),
  },
});
const healthServer = healthConfig.enabled
  ? new HealthHttpServer({
      config: healthConfig,
      logger,
      version,
      getHealth: () => healthService.getHealth(),
      getGuildOptions: (guildId) => bot.getGuildConfigurationOptions(guildId),
      searchGuildMembers: (guildId, query, limit) => bot.searchGuildMembers(guildId, query, limit),
      getGuildBotProfile: (guildId) => bot.getGuildBotProfile(guildId),
      updateGuildBotProfile: (guildId, input) => bot.updateGuildBotProfile(guildId, input),
      reconcileMbtiRole: (guildId, input) =>
        bot.reconcileMbtiRoleForWebQuiz(guildId, input.discordUserId, input.resultType),
      runManualBirthdayDelivery: (guildId, input) => bot.runManualBirthdayDelivery(guildId, input),
      getOnboardingWelcomeChannels: (guildId) => bot.getOnboardingWelcomeChannels(guildId),
      getPhoneChatMessages: (guildId, threadId, limit, after) =>
        bot.getPhoneChatThreadMessages(guildId, threadId, limit, after),
      runOnboardingWelcomeTestSend: (guildId, input) =>
        bot.runOnboardingWelcomeTestSend(guildId, input),
      getDailyBonusTestChannels: (guildId) => bot.getDailyBonusTestChannels(guildId),
      runDailyBonusTestSend: (guildId, input) => bot.runDailyBonusTestSend(guildId, input),
      internalApiSecret: process.env['BOT_INTERNAL_API_SECRET']?.trim(),
      releaseNotifyEnabled:
        process.env['HERTA_RELEASE_NOTIFY_ENABLED']?.trim().toLowerCase() === 'true',
      releaseNotifySecret: process.env['HERTA_RELEASE_NOTIFY_SECRET']?.trim(),
    })
  : undefined;

// VALORANT ポータル API (S6-H1)。フラグ既定 OFF で、OFF のときは
// リスナーを生成しない。起動失敗でも Bot 本体は継続する (fail-soft)。
// S5b-1 で新春ストーリーまとめ投稿を同じリスナーへ相乗りさせた。
// 秘密・フラグは用途別に分け、どちらか一方だけが有効でもリスナーは
// 起動し、未配線側の prefix はサーバー層が 404 に倒す (fail-closed)。
// S5c で新春側にテスト送信モード (専用フラグ・テスト専用チャンネル)
// を足した: 本番・テストは独立に開閉でき、閉じているモードの
// ルートはハンドラ側で 404 に倒れる。
const valorantPortalConfig = loadValorantPortalApiConfig();
const newYearSummaryPostConfig = loadNewYearSummaryPostConfig();
const newYearAnnouncePostConfig = loadNewYearAnnouncePostConfig();
let valorantPortalServer: ValorantPortalApiServer | null = null;

async function startValorantPortalApi(): Promise<void> {
  if (
    !valorantPortalConfig.enabled &&
    !newYearSummaryPostConfig.enabled &&
    !newYearSummaryPostConfig.testEnabled &&
    !newYearAnnouncePostConfig.enabled
  )
    return;
  const valorantReady = isValorantPortalApiConfigured(valorantPortalConfig);
  const newYearReady = isNewYearSummaryPostConfigured(newYearSummaryPostConfig);
  const newYearTestReady = isNewYearSummaryTestConfigured(newYearSummaryPostConfig);
  const newYearAnnounceReady = isNewYearAnnouncePostConfigured(newYearAnnouncePostConfig);
  // 新春ルートはまとめ・テスト・開幕告知のいずれか一つでも配線できれば開き、
  // モードごとの開閉は deps の productionEnabled / testEnabled / announceEnabled で
  // ハンドラ側に伝える (閉じているモードは 404 に倒れる)
  const newYearRoute =
    resolveNewYearSummaryPostRouteConfig(newYearSummaryPostConfig) ??
    (newYearAnnounceReady
      ? { secret: newYearAnnouncePostConfig.secret, guildId: newYearAnnouncePostConfig.guildId }
      : null);
  if (valorantPortalConfig.enabled && !valorantReady) {
    logger.warn(
      'VALORANT portal API は有効ですが、HERTA_PORTAL_API_SECRET または IVRM_INTEGRATION_GUILD_ID が不足しているため起動しません',
    );
  }
  if (newYearSummaryPostConfig.enabled && !newYearReady) {
    logger.warn(
      '新春ストーリーまとめ投稿は有効ですが、HERTA_NEW_YEAR_POST_SECRET または IVRM_INTEGRATION_GUILD_ID が不足しているためルートを無効化します',
    );
  }
  if (newYearSummaryPostConfig.testEnabled && !newYearTestReady) {
    logger.warn(
      '新春ストーリーまとめ テスト送信は有効ですが、HERTA_NEW_YEAR_POST_SECRET または IVRM_INTEGRATION_GUILD_ID が不足しているためテストルートを無効化します',
    );
  }
  if (newYearAnnouncePostConfig.enabled && !newYearAnnounceReady) {
    logger.warn(
      '新春ストーリー開幕告知は有効ですが、HERTA_NEW_YEAR_POST_SECRET または IVRM_INTEGRATION_GUILD_ID が不足しているため告知ルートを無効化します',
    );
  }
  if (!valorantReady && !newYearRoute) return;
  // VALORANT 側の deps は Prisma を使うため DATABASE_URL が必須。
  // 新春側だけが有効な場合は VALORANT 側を未配線 (404) で起動する
  const valorantDepsReady = valorantReady && Boolean(process.env['DATABASE_URL']);
  if (valorantReady && !valorantDepsReady) {
    logger.warn('VALORANT portal API は DATABASE_URL が無いため起動しません');
  }
  if (!valorantDepsReady && !newYearRoute) return;
  const guildId = valorantReady ? valorantPortalConfig.guildId : (newYearRoute?.guildId ?? null);
  if (!guildId) return;

  let portalDeps: ValorantPortalDeps | null = null;
  if (valorantDepsReady) {
    const portalPrisma = getPrismaClient();
    // Discord port は通常操作系と人狼操作系 (S6-W-H) で共有する
    const portalDiscordPort = createValorantPortalDiscordPort(
      bot.getValorantPortalDiscordClient(),
      portalPrisma,
      logger,
    );
    portalDeps = {
      prisma: portalPrisma as unknown as ValorantPortalPrisma,
      guildId,
      guild: {
        getMember: (userId) => bot.getValorantPortalMember(guildId, userId),
        listPostableTextChannels: async () =>
          bot.listValorantPortalChannels(guildId)?.textChannels ?? [],
        listVoiceChannels: async () => bot.listValorantPortalChannels(guildId)?.voiceChannels ?? [],
        listVoiceChannelMembers: () => bot.listValorantPortalVoiceMembers(guildId),
        resolveDisplayNames: (userIds) => bot.resolveValorantPortalDisplayNames(guildId, userIds),
      },
      // S6-H2: 操作系の実体と、操作主体の記録 + 冪等キーの保存先
      operations: createValorantPortalOperations({
        prisma: portalPrisma,
        guildId,
        logger,
        discord: portalDiscordPort,
      }),
      // S6-W-H: 人狼操作系の実体
      werewolf: createValorantPortalWerewolfOperations({
        prisma: portalPrisma,
        guildId,
        logger,
        discord: portalDiscordPort,
        resolveDisplayNames: (userIds) => bot.resolveValorantPortalDisplayNames(guildId, userIds),
      }),
      // S9-3: 縛りガチャ結果の Discord 投稿 (冪等キーはメモリ保持)
      troll: createValorantPortalTrollOperations({
        client: bot.getValorantPortalDiscordClient(),
        guildId,
        logger,
      }),
      actions: {
        findSessionIdByIdempotencyKey: async (key) => {
          const row = await portalPrisma.valorantPickSessionAction.findUnique({
            where: { idempotencyKey: key },
            select: { sessionId: true },
          });
          return row?.sessionId ?? null;
        },
        recordAction: async (record) => {
          await portalPrisma.valorantPickSessionAction.create({
            data: {
              sessionId: record.sessionId,
              actorUserId: record.actorUserId,
              source: 'portal',
              action: record.action,
              idempotencyKey: record.idempotencyKey ?? null,
            },
          });
        },
      },
      logger: {
        warn: (fields, message) => logger.warn(fields, message),
      },
    };
  }

  valorantPortalServer = await startValorantPortalApiServer({
    config: valorantPortalConfig,
    secret: valorantReady ? valorantPortalConfig.secret : '',
    logger,
    deps: portalDeps,
    // S5b-1: 新春ストーリーまとめ投稿 (専用秘密・専用フラグ。
    // 未配線の間はサーバー層が /portal/new-year 配下を 404 に倒す)。
    // S5c: テスト送信だけが有効な場合もルートを開き、本番モードの
    // 開閉は productionEnabled でハンドラへ伝える
    newYearSummaryPost: newYearRoute
      ? {
          secret: newYearRoute.secret,
          deps: {
            guildId,
            guild: {
              getMember: (userId) => bot.getValorantPortalMember(guildId, userId),
            },
            operations: createNewYearSummaryPostOperations({
              client: bot.getValorantPortalDiscordClient(),
              guildId,
              logger,
            }),
            logger: {
              warn: (fields, message) => logger.warn(fields, message),
            },
            productionEnabled: newYearReady,
            testEnabled: newYearTestReady,
            announceEnabled: newYearAnnounceReady,
          },
        }
      : null,
  });
}

const RETENTION_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const EXECUTION_ANALYTICS_RETENTION_DAYS = 90;
const HEALTH_SNAPSHOT_RETENTION_DAYS = 31;
// LLMの学習・分析用途で蓄積するため、他のoperational telemetryより長く保持する。
// Studioダッシュボードの表示ラベルとも一致させるため、@herta/dbの共有定数を使う。
const MBTI_STATS_RETENTION_DAYS = MBTI_STATS_DEFAULT_RETENTION_DAYS;
// Activity Logのevent自体(誰が・いつ・何を)は保持期間を設けない。本文(編集前/削除時の
// スナップショット)だけをこの期間でscrubし、個人情報の蓄積を抑える。
const ACTIVITY_LOG_CONTENT_RETENTION_DAYS = 180;
// セッション自体は60分で失効するが、行(discordUserId・全回答を含む)は作成からこの日数で削除する。
const MBTI_WEB_QUIZ_SESSION_RETENTION_DAYS = 7;
const HEALTH_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1_000;
const HEALTH_SNAPSHOT_BUFFER_LIMIT = Math.ceil(
  (HEALTH_SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1_000) / HEALTH_SNAPSHOT_INTERVAL_MS,
);

let shuttingDown = false;
let retentionPruneInFlight = false;
let retentionPruneTimer: NodeJS.Timeout | undefined;
let healthSnapshotTimer: NodeJS.Timeout | undefined;
let healthSnapshotRun: Promise<void> | undefined;
let healthSnapshotCollectionActive = false;
const pendingHealthSnapshots: ServiceHealthSnapshotInput[] = [];

async function pruneRetainedData(): Promise<void> {
  if (!process.env['DATABASE_URL'] || retentionPruneInFlight) return;

  retentionPruneInFlight = true;
  try {
    const prisma = getPrismaClient();
    const [
      commandDeleted,
      autoResponseDeleted,
      healthSnapshotDeleted,
      aiGenerationDeleted,
      mbtiStatsDeleted,
      activityLogContentScrubbed,
      mbtiWebQuizSessionDeleted,
    ] = await Promise.all([
      pruneCommandExecutionEvents(prisma, EXECUTION_ANALYTICS_RETENTION_DAYS),
      pruneAutoResponseExecutionEvents(
        prisma as unknown as AutoResponsePrismaClient,
        EXECUTION_ANALYTICS_RETENTION_DAYS,
      ),
      pruneServiceHealthSnapshots(prisma, HEALTH_SNAPSHOT_RETENTION_DAYS),
      pruneAiGenerationEvents(prisma, EXECUTION_ANALYTICS_RETENTION_DAYS),
      pruneMbtiStatsEvents(prisma, MBTI_STATS_RETENTION_DAYS),
      scrubExpiredMemberActivityContent(prisma, ACTIVITY_LOG_CONTENT_RETENTION_DAYS),
      pruneExpiredMbtiWebQuizSessions(prisma, {
        olderThanDays: MBTI_WEB_QUIZ_SESSION_RETENTION_DAYS,
      }),
    ]);
    await pruneMbtiResultAccess(prisma);
    await pruneVoiceConsentAccess(prisma);
    if (commandDeleted > 0) {
      logger.info(
        { deleted: commandDeleted, retentionDays: EXECUTION_ANALYTICS_RETENTION_DAYS },
        '古いコマンド実行履歴を削除しました',
      );
    }
    if (autoResponseDeleted > 0) {
      logger.info(
        { deleted: autoResponseDeleted, retentionDays: EXECUTION_ANALYTICS_RETENTION_DAYS },
        '古いAuto Response実行履歴を削除しました',
      );
    }
    if (healthSnapshotDeleted > 0) {
      logger.info(
        { deleted: healthSnapshotDeleted, retentionDays: HEALTH_SNAPSHOT_RETENTION_DAYS },
        '古いHealth Snapshotを削除しました',
      );
    }
    if (aiGenerationDeleted > 0) {
      logger.info(
        { deleted: aiGenerationDeleted, retentionDays: EXECUTION_ANALYTICS_RETENTION_DAYS },
        '古いAI利用状況履歴を削除しました',
      );
    }
    if (mbtiStatsDeleted > 0) {
      logger.info(
        { deleted: mbtiStatsDeleted, retentionDays: MBTI_STATS_RETENTION_DAYS },
        '古いMBTI診断統計を削除しました',
      );
    }
    if (activityLogContentScrubbed > 0) {
      logger.info(
        {
          scrubbed: activityLogContentScrubbed,
          retentionDays: ACTIVITY_LOG_CONTENT_RETENTION_DAYS,
        },
        '古いActivity Logの本文をscrubしました',
      );
    }
    if (mbtiWebQuizSessionDeleted > 0) {
      logger.info(
        {
          deleted: mbtiWebQuizSessionDeleted,
          retentionDays: MBTI_WEB_QUIZ_SESSION_RETENTION_DAYS,
        },
        '古いMBTI Web診断セッションを削除しました',
      );
    }
  } catch (error) {
    logger.warn({ err: error }, '古いTelemetryデータの整理に失敗しました');
  } finally {
    retentionPruneInFlight = false;
  }
}

function startRetentionPruning(): void {
  if (!process.env['DATABASE_URL'] || retentionPruneTimer) return;

  retentionPruneTimer = setInterval(() => {
    void pruneRetainedData();
  }, RETENTION_PRUNE_INTERVAL_MS);
  retentionPruneTimer.unref();
}

function stopRetentionPruning(): void {
  if (!retentionPruneTimer) return;
  clearInterval(retentionPruneTimer);
  retentionPruneTimer = undefined;
}

function bufferHealthSnapshot(snapshot: ServiceHealthSnapshotInput): void {
  if (pendingHealthSnapshots.length >= HEALTH_SNAPSHOT_BUFFER_LIMIT) {
    pendingHealthSnapshots.shift();
    logger.warn(
      { limit: HEALTH_SNAPSHOT_BUFFER_LIMIT },
      'Health Snapshot一時バッファが上限に達したため最古の記録を破棄しました',
    );
  }
  pendingHealthSnapshots.push(snapshot);
}

async function persistHealthSnapshot(snapshot: ServiceHealthSnapshotInput): Promise<void> {
  const prisma = getPrismaClient();
  while (healthSnapshotCollectionActive && pendingHealthSnapshots.length > 0) {
    await recordServiceHealthSnapshot(prisma, pendingHealthSnapshots[0]!);
    pendingHealthSnapshots.shift();
  }
  if (!healthSnapshotCollectionActive) return;
  await recordServiceHealthSnapshot(prisma, snapshot);
}

async function collectHealthSnapshot(): Promise<void> {
  const health = await healthService.getHealth();
  if (!healthSnapshotCollectionActive) return;

  const snapshot: ServiceHealthSnapshotInput = {
    serviceId: health.service.id,
    version: health.version,
    status: health.status,
    discordStatus: health.checks.discord.status,
    databaseStatus: health.checks.database.status,
    redisStatus: health.checks.redis.status,
    workerStatus: health.checks.worker.status,
    databaseLatencyMs: health.checks.database.latency_ms ?? null,
    redisLatencyMs: health.checks.redis.latency_ms ?? null,
    workerLatencyMs: health.checks.worker.latency_ms ?? null,
    guildCount: health.guild_count,
    uptimeSeconds: health.uptime_seconds,
    checkedAt: new Date(health.checked_at),
  };

  try {
    await persistHealthSnapshot(snapshot);
  } catch (error) {
    if (healthSnapshotCollectionActive) bufferHealthSnapshot(snapshot);
    logger.warn(
      { err: error, buffered: pendingHealthSnapshots.length },
      'Health Snapshotの保存に失敗したため一時バッファへ保持しました',
    );
  }
}

async function recordHealthSnapshot(): Promise<void> {
  if (!process.env['DATABASE_URL'] || !healthSnapshotCollectionActive || healthSnapshotRun) {
    return;
  }

  const run = collectHealthSnapshot();
  healthSnapshotRun = run;
  try {
    await run;
  } finally {
    if (healthSnapshotRun === run) healthSnapshotRun = undefined;
  }
}

function startHealthSnapshotCollection(): void {
  if (!process.env['DATABASE_URL'] || healthSnapshotCollectionActive) return;
  healthSnapshotCollectionActive = true;
  void recordHealthSnapshot();
  healthSnapshotTimer = setInterval(() => {
    void recordHealthSnapshot();
  }, HEALTH_SNAPSHOT_INTERVAL_MS);
  healthSnapshotTimer.unref();
}

async function stopHealthSnapshotCollection(): Promise<void> {
  healthSnapshotCollectionActive = false;
  if (healthSnapshotTimer) {
    clearInterval(healthSnapshotTimer);
    healthSnapshotTimer = undefined;
  }
  await healthSnapshotRun?.catch(() => undefined);
}

async function main(): Promise<void> {
  logger.info('Herta Bot を起動しています...');
  try {
    await pruneRetainedData();
    await healthServer?.start();
    await bot.start();
    await startValorantPortalApi();
    if (ruleRuntime) {
      try {
        await ruleRuntime.start();
      } catch (error) {
        logger.error(
          { err: error },
          'Rule Engine production runtimeの開始に失敗しました。Bot本体は継続します',
        );
      }
    }
    startRetentionPruning();
    startHealthSnapshotCollection();
  } catch (error) {
    stopRetentionPruning();
    await stopHealthSnapshotCollection();
    await ruleRuntime?.close().catch(() => undefined);
    await valorantPortalServer?.stop().catch(() => undefined);
    await healthServer?.stop().catch(() => undefined);
    logger.fatal(error, 'Bot の起動に失敗しました');
    process.exitCode = 1;
  }
}

async function shutdown(signal: 'SIGINT' | 'SIGTERM'): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  stopRetentionPruning();
  await stopHealthSnapshotCollection();
  logger.info({ signal }, 'シャットダウン中...');

  const results = await Promise.allSettled([
    ruleRuntime?.close(),
    valorantPortalServer?.stop(),
    healthServer?.stop(),
    bot.stop(),
  ]);
  const rejected = results.filter((result) => result.status === 'rejected').length;
  if (rejected > 0) {
    logger.error({ rejected }, 'シャットダウン処理の一部が失敗しました');
    process.exitCode = 1;
    return;
  }
  process.exitCode = 0;
}

process.once('SIGINT', () => {
  void shutdown('SIGINT');
});
process.once('SIGTERM', () => {
  void shutdown('SIGTERM');
});

void main();
