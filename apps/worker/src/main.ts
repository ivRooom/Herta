import {
  getPrismaClient,
  cleanDailyBonusHistory,
  anonymizeOldValorantSessions,
  isVcRecapErasureTicketLinkEnabled,
} from '@herta/db';
import { createLogger } from '@herta/logger';
import { HERTA_WORKER_HEARTBEAT_INTERVAL_MS, HERTA_WORKER_HEARTBEAT_KEY } from '@herta/shared';
import { Redis } from 'ioredis';
import { fetchAchievementCardPng, resolveAchievementCardConfig } from './achievement-card-ivrm.js';
import {
  createAchievementNotificationStore,
  startAchievementNotificationRuntime,
  type AchievementNotificationRuntime,
} from './achievement-notifications.js';
import { startCommunitySeasonRuntime, type CommunitySeasonRuntime } from './community-seasons.js';
import { startDailyContentRuntime, type DailyContentRuntime } from './daily-content.js';
import {
  startDiscordRoleOperationRuntime,
  type DiscordRoleOperationRuntime,
} from './discord-role-operations.js';
import { startLfgRuntime, type LfgRuntime } from './lfg.js';
import { startTeamSplitRuntime, type TeamSplitWorkerRuntime } from './team-split.js';
import {
  createTicketDiscordOutboxStore,
  createTicketThreadCreateDeps,
  startTicketDiscordPollerRuntime,
  type TicketDiscordPollerRuntime,
} from './ticket-discord-outbox.js';
import {
  createTicketErasureExecutorDeps,
  createTicketErasureOutboxStore,
  startTicketErasurePollerRuntime,
  type TicketErasurePollerRuntime,
} from './ticket-erasure-outbox.js';
import {
  startVcRecapRetentionRuntime,
  type VcRecapRetentionRuntime,
} from './vc-recap-retention.js';

const logger = createLogger({
  name: 'herta-worker',
  level: process.env['WORKER_LOG_LEVEL'],
});

let redis: Redis | undefined;
let heartbeatTimer: NodeJS.Timeout | undefined;
let dailyRetentionTimer: NodeJS.Timeout | undefined;
let communitySeasonRuntime: CommunitySeasonRuntime | undefined;
let vcRecapRetentionRuntime: VcRecapRetentionRuntime | undefined;
let dailyContentRuntime: DailyContentRuntime | undefined;
let discordRoleOperationRuntime: DiscordRoleOperationRuntime | undefined;
let achievementNotificationRuntime: AchievementNotificationRuntime | undefined;
let ticketDiscordPollerRuntime: TicketDiscordPollerRuntime | undefined;
let ticketErasurePollerRuntime: TicketErasurePollerRuntime | undefined;
let lfgRuntime: LfgRuntime | undefined;
let teamSplitRuntime: TeamSplitWorkerRuntime | undefined;
let shuttingDown = false;

function resolveHeartbeatTtlMs(): number {
  const configured = Number.parseInt(process.env['HEALTH_HEARTBEAT_STALE_MS'] ?? '', 10);
  const staleMs = Number.isFinite(configured) && configured >= 5_000 ? configured : 120_000;
  return Math.max(staleMs * 3, 300_000);
}

async function writeHeartbeat(): Promise<void> {
  if (!redis) return;
  await redis.set(
    HERTA_WORKER_HEARTBEAT_KEY,
    new Date().toISOString(),
    'PX',
    resolveHeartbeatTtlMs(),
  );
}

async function main() {
  logger.info('Herta Worker を起動しています...');

  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

  try {
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 3, lazyConnect: true });
    redis.on('error', () => {
      logger.error('Redis エラー');
    });
    redis.on('ready', () => {
      logger.info('Redis 接続準備完了');
    });
    await redis.connect();
    logger.info('Redis 接続成功');
    await writeHeartbeat();
    heartbeatTimer = setInterval(() => {
      void writeHeartbeat().catch(() => {
        logger.warn('Worker heartbeat の更新に失敗しました');
      });
    }, HERTA_WORKER_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'Redis 接続に失敗しました。REDIS_URL を確認してください。docker compose up -d で Redis を起動できます',
    );
    process.exit(1);
  }

  const discordBotToken = process.env['DISCORD_BOT_TOKEN']?.trim();
  const databaseConfigured = Boolean(process.env['DATABASE_URL']);
  if (!databaseConfigured) {
    logger.warn('DATABASE_URLが未設定のためPlugin WorkerとSeason Snapshot Workerを開始しません');
  } else {
    {
      const cleanup = () => {
        void cleanDailyBonusHistory(getPrismaClient()).catch(() =>
          logger.warn('Daily bonus retention cleanup failed'),
        );
        const drain = async () => {
          let processed: number;
          do {
            processed = await anonymizeOldValorantSessions(getPrismaClient());
          } while (processed === 50);
        };
        void drain().catch(() => logger.warn('VALORANT participant-ID retention cleanup failed'));
      };
      cleanup();
      dailyRetentionTimer = setInterval(cleanup, 60 * 60 * 1000);
      dailyRetentionTimer.unref();
    }
    try {
      communitySeasonRuntime = await startCommunitySeasonRuntime({
        prisma: getPrismaClient(),
        logger,
      });
      logger.info('Community Season Snapshot Workerを開始しました');
    } catch (error) {
      logger.error(
        { errorName: resolveErrorName(error) },
        'Community Season Snapshot Workerの開始に失敗しました',
      );
      process.exit(1);
    }

    vcRecapRetentionRuntime = await startVcRecapRetentionRuntime({
      prisma: getPrismaClient(),
      logger,
    });
    logger.info('VC Recap文字起こし本文の保持期間Workerを開始しました');

    const botHealthUrl = process.env['BOT_HEALTH_URL']?.trim();
    const botInternalApiSecret = process.env['BOT_INTERNAL_API_SECRET']?.trim();
    if (!botHealthUrl || !botInternalApiSecret || botInternalApiSecret.length < 32) {
      logger.warn(
        'BOT_HEALTH_URLまたはBOT_INTERNAL_API_SECRETが未設定のためDiscord Role Operation Workerを開始しません',
      );
    } else {
      try {
        const configuredInterval = Number.parseInt(
          process.env['DISCORD_ROLE_OPERATION_SCAN_INTERVAL_SECONDS'] ?? '',
          10,
        );
        discordRoleOperationRuntime = await startDiscordRoleOperationRuntime({
          prisma: getPrismaClient(),
          logger,
          botHealthUrl,
          internalApiSecret: botInternalApiSecret,
          scanIntervalSeconds: Number.isFinite(configuredInterval) ? configuredInterval : undefined,
        });
        logger.info('Discord Role Operation Workerを開始しました');
      } catch (error) {
        logger.error(
          { errorName: resolveErrorName(error) },
          'Discord Role Operation Workerの開始に失敗しました',
        );
        process.exit(1);
      }
    }

    // アチーブメント解除通知 (Herta #925): 既定は無効。専用ロールの
    // IVRM_API_DATABASE_URL と IVRM_INTEGRATION_GUILD_ID が揃った場合のみ開始する。
    // 通知先チャンネルは env が優先、無ければ Studio の GuildSettings
    // (settingsJson.achievementNotificationChannelId) を cycle ごとに解決する。
    // 未設定の間は outbox を一切触らない。
    const achievementNotificationsEnabled =
      process.env['ACHIEVEMENT_NOTIFICATIONS_ENABLED']?.trim() === 'true';
    const ivrmApiDatabaseUrl = process.env['IVRM_API_DATABASE_URL']?.trim();
    const ivrmIntegrationGuildId = process.env['IVRM_INTEGRATION_GUILD_ID']?.trim();
    if (!achievementNotificationsEnabled) {
      logger.info(
        'ACHIEVEMENT_NOTIFICATIONS_ENABLEDが有効でないためアチーブメント通知Workerを開始しません',
      );
    } else if (!ivrmApiDatabaseUrl || !ivrmIntegrationGuildId || !discordBotToken) {
      logger.warn(
        'IVRM_API_DATABASE_URL / IVRM_INTEGRATION_GUILD_ID / DISCORD_BOT_TOKEN のいずれかが未設定のためアチーブメント通知Workerを開始しません',
      );
    } else {
      try {
        const configuredScanInterval = Number.parseInt(
          process.env['ACHIEVEMENT_NOTIFICATION_SCAN_INTERVAL_SECONDS'] ?? '',
          10,
        );
        const envChannelId = process.env['ACHIEVEMENT_NOTIFICATION_CHANNEL_ID']?.trim();
        // 画像カード (Herta #965): Bot の quest-board と同じ env
        // (IVRM_WEB_API_BASE_URL / HERTA_MBTI_SYNC_SECRET) が揃えば有効化する。
        // 未設定なら従来どおりテキスト Embed のみで送信する。
        const achievementCardConfig = resolveAchievementCardConfig(process.env);
        if (achievementCardConfig) {
          logger.info('アチーブメント通知の画像カードを有効化しました');
        }
        achievementNotificationRuntime = await startAchievementNotificationRuntime({
          logger,
          store: createAchievementNotificationStore(ivrmApiDatabaseUrl),
          discordBotToken,
          guildId: ivrmIntegrationGuildId,
          fetchCardPng: achievementCardConfig
            ? (input) => fetchAchievementCardPng(input, achievementCardConfig)
            : undefined,
          scanIntervalSeconds: Number.isFinite(configuredScanInterval)
            ? configuredScanInterval
            : undefined,
          resolveChannelId: async () => {
            if (envChannelId) return envChannelId;
            const settings = await getPrismaClient().guildSettings.findUnique({
              where: { guildId: ivrmIntegrationGuildId },
              select: { settingsJson: true },
            });
            const json = settings?.settingsJson;
            if (typeof json === 'object' && json !== null && !Array.isArray(json)) {
              const value = (json as Record<string, unknown>)['achievementNotificationChannelId'];
              return typeof value === 'string' && value.trim() ? value.trim() : null;
            }
            return null;
          },
        });
        logger.info('アチーブメント通知Workerを開始しました');
      } catch (error) {
        logger.error(
          { errorName: resolveErrorName(error) },
          'アチーブメント通知Workerの開始に失敗しました (Worker 自体は継続します)',
        );
      }
    }

    if (!discordBotToken) {
      logger.warn('DISCORD_BOT_TOKENが未設定のためDiscord依存Plugin Workerを開始しません');
    } else {
      try {
        dailyContentRuntime = await startDailyContentRuntime({
          redisUrl,
          prisma: getPrismaClient(),
          logger,
          discordBotToken,
        });
        logger.info('Daily Content Workerを開始しました');
      } catch (error) {
        logger.error(
          { errorName: resolveErrorName(error) },
          'Daily Content Workerの開始に失敗しました',
        );
        process.exit(1);
      }

      const componentSecret = process.env['LFG_COMPONENT_SECRET']?.trim();
      if (!componentSecret || componentSecret.length < 32) {
        logger.warn('LFG_COMPONENT_SECRETが未設定または短いためLFG Workerを開始しません');
      } else {
        try {
          lfgRuntime = await startLfgRuntime({
            prisma: getPrismaClient(),
            logger,
            discordBotToken,
            componentSecret,
          });
          logger.info('LFG Workerを開始しました');
        } catch (error) {
          logger.error({ errorName: resolveErrorName(error) }, 'LFG Workerの開始に失敗しました');
          process.exit(1);
        }
      }

      const teamSplitSecret = process.env['TEAM_SPLIT_SECRET']?.trim();
      if (!teamSplitSecret || teamSplitSecret.length < 32) {
        logger.warn('TEAM_SPLIT_SECRETが未設定または短いためTeam Split Workerを開始しません');
      } else {
        try {
          teamSplitRuntime = await startTeamSplitRuntime({
            prisma: getPrismaClient(),
            logger,
            discordBotToken,
            secret: teamSplitSecret,
          });
          logger.info('Team Split Workerを開始しました');
        } catch (error) {
          logger.error(
            { errorName: resolveErrorName(error) },
            'Team Split Workerの開始に失敗しました',
          );
          process.exit(1);
        }
      }
    }
  }

  // チケット Web→Discord 配送 (ivrm-web #823 S4): 既定は無効。
  // ivrm_services への専用接続 IVRM_SERVICES_DATABASE_URL と
  // DISCORD_BOT_TOKEN が揃った場合のみ開始する。claim / ack は
  // services 側の SECURITY DEFINER 関数経由 (直接 UPDATE はしない)。
  // Herta DB (DATABASE_URL) には依存しないため上記の分岐の外で開始する。
  const ticketDiscordPollerEnabled =
    process.env['TICKET_DISCORD_POLLER_ENABLED']?.trim() === 'true';
  const ivrmServicesDatabaseUrl = process.env['IVRM_SERVICES_DATABASE_URL']?.trim();
  if (!ticketDiscordPollerEnabled) {
    logger.info('TICKET_DISCORD_POLLER_ENABLEDが有効でないためチケット配送Pollerを開始しません');
  } else if (!ivrmServicesDatabaseUrl || !discordBotToken) {
    logger.warn(
      'IVRM_SERVICES_DATABASE_URL / DISCORD_BOT_TOKEN のいずれかが未設定のためチケット配送Pollerを開始しません',
    );
  } else {
    try {
      const configuredTicketScanInterval = Number.parseInt(
        process.env['TICKET_DISCORD_POLLER_SCAN_INTERVAL_SECONDS'] ?? '',
        10,
      );
      // 添付取得ブリッジ (第2段 (b)): bot と同じ env が揃う場合のみ有効。
      // 欠ければ poller は添付をプレースホルダ表示に倒す (fail-closed)。
      const ticketAttachmentApiBaseUrl = process.env['IVRM_WEB_API_BASE_URL']?.trim();
      const ticketAttachmentSecret = process.env['HERTA_TICKET_SECRET']?.trim();
      ticketDiscordPollerRuntime = await startTicketDiscordPollerRuntime({
        logger,
        store: createTicketDiscordOutboxStore(ivrmServicesDatabaseUrl),
        discordBotToken,
        scanIntervalSeconds: Number.isFinite(configuredTicketScanInterval)
          ? configuredTicketScanInterval
          : undefined,
        attachmentBridge:
          ticketAttachmentApiBaseUrl && ticketAttachmentSecret
            ? {
                apiBaseUrl: ticketAttachmentApiBaseUrl.replace(/\/+$/, ''),
                secret: ticketAttachmentSecret,
              }
            : null,
        // thread_create (ivrm-web #2098 WC-S4): Web 起票チケットの Discord
        // スレッド作成には Herta DB (guild_plugins / TicketThreadLink) と
        // /thread 署名ブリッジが要る。どちらか欠けたまま thread_create 行が
        // 来ると、poller 側で恒久 failed になる (Admin の再送で復旧可能)。
        threadCreate:
          databaseConfigured && ticketAttachmentApiBaseUrl && ticketAttachmentSecret
            ? createTicketThreadCreateDeps({
                prisma: getPrismaClient(),
                bridge: {
                  apiBaseUrl: ticketAttachmentApiBaseUrl.replace(/\/+$/, ''),
                  secret: ticketAttachmentSecret,
                },
              })
            : null,
      });
      logger.info('チケット配送Pollerを開始しました');
    } catch (error) {
      logger.error(
        { errorName: resolveErrorName(error) },
        'チケット配送Pollerの開始に失敗しました (Worker 自体は継続します)',
      );
    }
  }

  // #750 T3: erasure 承認ポーリング (services の erasure_decided 行)。
  // T2 のフラグ VC_RECAP_ERASURE_TICKET_LINK_ENABLED 配下でのみ起動し、
  // フラグ OFF の間は erasure 行を一切 claim しない (Discord poller の
  // claim からも services 0008 で除外済み)。Discord Bot トークンは不要で、
  // services DB (claim / 結果記録) と Herta DB (ケース) だけを使う。
  if (!isVcRecapErasureTicketLinkEnabled(process.env)) {
    logger.info(
      'VC_RECAP_ERASURE_TICKET_LINK_ENABLEDが有効でないため erasure 承認Pollerを開始しません',
    );
  } else if (!ivrmServicesDatabaseUrl || !databaseConfigured) {
    logger.warn(
      'IVRM_SERVICES_DATABASE_URL / DATABASE_URL のいずれかが未設定のため erasure 承認Pollerを開始しません',
    );
  } else {
    const configuredErasureScanInterval = Number.parseInt(
      process.env['TICKET_DISCORD_POLLER_SCAN_INTERVAL_SECONDS'] ?? '',
      10,
    );
    ticketErasurePollerRuntime = startTicketErasurePollerRuntime({
      logger,
      store: createTicketErasureOutboxStore(ivrmServicesDatabaseUrl),
      deps: createTicketErasureExecutorDeps(),
      scanIntervalSeconds: Number.isFinite(configuredErasureScanInterval)
        ? configuredErasureScanInterval
        : 30,
    });
    logger.info('erasure 承認Pollerを開始しました');
  }

  logger.info('Herta Worker を起動しました');
}

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  if (dailyRetentionTimer) clearInterval(dailyRetentionTimer);
  logger.info({ signal }, 'Worker をシャットダウン中...');

  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }

  try {
    await teamSplitRuntime?.close();
    teamSplitRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'Team Split Workerの終了処理に失敗しました',
    );
  }

  try {
    await lfgRuntime?.close();
    lfgRuntime = undefined;
  } catch (error) {
    logger.error({ errorName: resolveErrorName(error) }, 'LFG Workerの終了処理に失敗しました');
  }

  try {
    await dailyContentRuntime?.close();
    dailyContentRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'Daily Content Workerの終了処理に失敗しました',
    );
  }

  try {
    await discordRoleOperationRuntime?.close();
    discordRoleOperationRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'Discord Role Operation Workerの終了処理に失敗しました',
    );
  }

  try {
    await achievementNotificationRuntime?.close();
    achievementNotificationRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'アチーブメント通知Workerの終了処理に失敗しました',
    );
  }

  try {
    await ticketDiscordPollerRuntime?.close();
    ticketDiscordPollerRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'チケット配送Pollerの終了処理に失敗しました',
    );
  }

  try {
    await ticketErasurePollerRuntime?.close();
    ticketErasurePollerRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'erasure 承認Pollerの終了処理に失敗しました',
    );
  }

  try {
    await vcRecapRetentionRuntime?.close();
    vcRecapRetentionRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'VC Recap文字起こし本文の保持期間Workerの終了処理に失敗しました',
    );
  }

  try {
    await communitySeasonRuntime?.close();
    communitySeasonRuntime = undefined;
  } catch (error) {
    logger.error(
      { errorName: resolveErrorName(error) },
      'Community Season Snapshot Workerの終了処理に失敗しました',
    );
  }

  try {
    await redis?.del(HERTA_WORKER_HEARTBEAT_KEY);
    await redis?.quit();
  } catch (error) {
    logger.error({ errorName: resolveErrorName(error) }, 'Redis の終了処理に失敗しました');
  }

  process.exit(0);
}

function resolveErrorName(error: unknown): string {
  if (!(error instanceof Error)) return 'UnknownError';
  if (error.name.trim() && error.name !== 'Error') return error.name.slice(0, 120);
  return (error.message.trim() || 'Error').slice(0, 120);
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

void main();
