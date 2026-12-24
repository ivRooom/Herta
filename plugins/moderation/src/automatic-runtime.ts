import type { PluginEventHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import { normalizeModerationConfig, type ModerationConfig } from './config.js';
import { recordModerationDetection } from './detection-history.js';
import { AutomaticModerationDetector, type AutomaticModerationFinding } from './detection.js';
import {
  createSafeBrowsingClientFromEnv,
  evaluateSafeBrowsingFindings,
  type SafeBrowsingClient,
} from './safe-browsing.js';
import {
  isSeverityAtLeast,
  normalizeModerationEnforcementConfig,
  resolveAutomaticEnforcementPolicy,
  type AutomaticEnforcementAction,
  type AutomaticEnforcementPolicy,
  type AutomaticModerationSeverity,
} from './enforcement-config.js';
import {
  getActiveModerationBlacklistEntry,
  getModerationDetectionIdForFinding,
  hasActiveModerationBlacklistEntries,
  recordModerationAutomaticEventAudit,
  upsertModerationBlacklistEntry,
} from './enforcement-service.js';
import {
  createModerationCase,
  type ModerationCaseAction,
  type ModerationPrismaClient,
} from './service.js';
import { evaluateSpamImageFindings, type SpamImageAttachmentInput } from './spam-image.js';
import { listActiveModerationSpamImageHashes } from './spam-image-registry.js';
import {
  normalizeModerationViolationScoreConfig,
  violationScorePointsForKind,
  type ViolationScoreThreshold,
} from './violation-score-config.js';
import { recordModerationViolationScore } from './violation-score-service.js';
import { waitForModerationTargetOperation } from './target-operation-lock.js';
import {
  buildAutomaticAlertEmbed,
  buildAutomaticWarningEmbed,
  type DiscordVisualMessagePayload,
} from './discord-ui.js';

const KICK_MEMBERS_PERMISSION = 2n;
const BAN_MEMBERS_PERMISSION = 4n;
const MANAGE_MESSAGES_PERMISSION = 8192n;
const MANAGE_ROLES_PERMISSION = 268435456n;
const MODERATE_MEMBERS_PERMISSION = 1099511627776n;
const ALERT_EXCERPT_LENGTH = 400;

interface PermissionSet {
  has(permission: bigint): boolean;
}

interface ModerationMessageRoleCache {
  has(roleId: string): boolean;
}

interface ModerationRoleManager {
  cache: ModerationMessageRoleCache;
  highest: { position: number };
  add(roleId: string, reason?: string): Promise<unknown>;
}

interface ModerationAutomaticUser {
  id: string;
  bot: boolean;
  send(options: DiscordVisualMessagePayload): Promise<unknown>;
}

interface ModerationAutomaticMember {
  id: string;
  user: ModerationAutomaticUser;
  roles: ModerationRoleManager;
  communicationDisabledUntil?: Date | null;
  moderatable?: boolean;
  kickable?: boolean;
  bannable?: boolean;
  timeout(durationMs: number, reason?: string): Promise<unknown>;
  kick(reason?: string): Promise<unknown>;
  ban(options?: { reason?: string; deleteMessageSeconds?: number }): Promise<unknown>;
}

interface ModerationTextChannel {
  isTextBased(): boolean;
  permissionsFor?(member: {
    id: string;
    permissions: PermissionSet;
    roles: { highest: { position: number } };
  }): PermissionSet | null;
  send(options: DiscordVisualMessagePayload): Promise<unknown>;
}

interface ModerationGuildRole {
  position: number;
}

interface ModerationAutomaticGuild {
  id: string;
  name: string;
  ownerId: string;
  members: {
    me: {
      id: string;
      permissions: PermissionSet;
      roles: { highest: { position: number } };
    } | null;
  };
  roles: { cache: { get(roleId: string): ModerationGuildRole | undefined } };
  channels: { cache: { get(channelId: string): ModerationTextChannel | undefined } };
}

interface ModerationMessageAttachment {
  contentType: string | null;
  size: number;
  url: string;
}

interface ModerationMessage {
  id: string;
  guildId: string | null;
  guild: ModerationAutomaticGuild | null;
  channelId: string;
  content: string;
  attachments?: {
    values(): IterableIterator<ModerationMessageAttachment>;
  };
  createdTimestamp: number;
  webhookId: string | null;
  system: boolean;
  deletable?: boolean;
  author: ModerationAutomaticUser;
  member: ModerationAutomaticMember | null;
  mentions: {
    users: { size: number };
    roles: { size: number };
    everyone: boolean;
  };
  delete(): Promise<unknown>;
}

interface ModerationGuildMemberJoin {
  id: string;
  guild: ModerationAutomaticGuild;
  user: ModerationAutomaticUser;
  bannable?: boolean;
  ban(options?: { reason?: string; deleteMessageSeconds?: number }): Promise<unknown>;
}

interface ModerationClient {
  user?: { id: string } | null;
}

type ModerationAutomaticRuntimeContext = PluginRuntimeContext<
  ModerationConfig,
  unknown,
  ModerationPrismaClient
>;

type InsertedFinding = {
  finding: AutomaticModerationFinding;
  policy: AutomaticEnforcementPolicy;
  detectionId: string | null;
};

export interface AutomaticDiscordActionResult {
  outcome: 'executed' | 'already_satisfied';
  discordErrorCode: string | number | null;
}

export function isAutomaticActionBlockedForGuildOwner(action: AutomaticEnforcementAction): boolean {
  return (
    action === 'timeout' ||
    action === 'role' ||
    action === 'blacklist' ||
    action === 'kick' ||
    action === 'ban'
  );
}

const detectors = new Map<string, AutomaticModerationDetector>();
let safeBrowsingClient: SafeBrowsingClient | null | undefined;

function getSafeBrowsingClient(): SafeBrowsingClient | null {
  if (safeBrowsingClient === undefined) {
    safeBrowsingClient = createSafeBrowsingClientFromEnv();
  }
  return safeBrowsingClient;
}
// 現在の本番はBot単一プロセス構成。将来shard/複数process化する場合はRedis共有へ移行する。
const alertCooldowns = new Map<string, number>();

export function createModerationAutomaticEvents(
  context: ModerationAutomaticRuntimeContext,
): PluginEventHandler<ModerationConfig, unknown, ModerationPrismaClient>[] {
  const config = normalizeModerationConfig(context.config);
  const events: PluginEventHandler<ModerationConfig, unknown, ModerationPrismaClient>[] = [
    {
      event: 'guildMemberAdd',
      async handler(runtimeContext, ...args) {
        const member = args[0] as ModerationGuildMemberJoin | undefined;
        if (!member || member.guild.id !== runtimeContext.guildId) return;
        await enforceBlacklistOnJoin(runtimeContext, member);
      },
    },
  ];

  if (config.automaticMode === 'observe') {
    events.unshift({
      event: 'messageCreate',
      async handler(runtimeContext, ...args) {
        const message = args[0] as ModerationMessage | undefined;
        if (!message) return;
        await observeAutomaticModeration(runtimeContext, message);
      },
    });
  }

  return events;
}

export function resetModerationAutomaticDetector(guildId: string): void {
  detectors.get(guildId)?.clearGuild(guildId);
  detectors.delete(guildId);
  const prefix = `${guildId}:`;
  for (const key of alertCooldowns.keys()) {
    if (key.startsWith(prefix)) alertCooldowns.delete(key);
  }
}

async function observeAutomaticModeration(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
): Promise<void> {
  const attachments = extractMessageAttachments(message);
  if (
    !message.guildId ||
    !message.guild ||
    message.guildId !== context.guildId ||
    message.author.bot ||
    message.webhookId ||
    message.system ||
    (!message.content && attachments.length === 0)
  ) {
    return;
  }

  const config = normalizeModerationConfig(context.config);
  if (config.automaticMode !== 'observe') return;
  const enforcementConfig = normalizeModerationEnforcementConfig(context.config);

  const detector = getDetector(context.guildId);
  const roleIds = config.autoExemptRoleIds.filter((roleId) =>
    message.member?.roles.cache.has(roleId),
  );
  const snapshot = {
    guildId: context.guildId,
    channelId: message.channelId,
    userId: message.author.id,
    roleIds,
    content: message.content,
    mentionCount:
      message.mentions.users.size +
      message.mentions.roles.size +
      (message.mentions.everyone ? 1 : 0),
    createdAtMs: message.createdTimestamp,
  };
  const findings = detector.evaluate(snapshot, config);
  if (config.autoSafeBrowsingEnabled) {
    const safeBrowsingFindings = await evaluateSafeBrowsingFindings({
      message: snapshot,
      config,
      client: getSafeBrowsingClient(),
      onError: (error) => {
        context.logger.warn(
          { err: error, guildId: context.guildId, messageId: message.id },
          'Safe Browsing照合に失敗したためURL検知をスキップしました',
        );
      },
    });
    findings.push(...safeBrowsingFindings);
  }

  // スパム画像検知（S2）は本文の有無に依存しないため、本文検知とは別に
  // 評価して finding を合流させる。失敗しても本文検知の結果は活かす。
  if (config.autoSpamImageEnabled && attachments.length > 0) {
    try {
      const imageFindings = await evaluateSpamImageFindings(
        {
          guildId: context.guildId,
          channelId: message.channelId,
          userId: message.author.id,
          roleIds,
          messageLength: message.content.length,
          attachments,
        },
        config,
        {
          loadActiveHashes: (guildId) =>
            listActiveModerationSpamImageHashes(context.prisma, guildId),
        },
      );
      findings.push(...imageFindings);
    } catch (error) {
      context.logger.warn(
        { err: error, guildId: context.guildId, messageId: message.id },
        'Moderationスパム画像検知に失敗しました',
      );
    }
  }
  if (findings.length === 0) return;

  const insertedFindings: InsertedFinding[] = [];
  for (const finding of findings) {
    logFinding(context, message, finding);
    try {
      const inserted = await recordModerationDetection(context.prisma, {
        guildId: context.guildId,
        messageId: message.id,
        channelId: message.channelId,
        userId: message.author.id,
        finding,
        occurredAt: new Date(message.createdTimestamp),
      });
      if (!inserted) continue;
      const policy = resolveAutomaticEnforcementPolicy(
        enforcementConfig.autoEnforcementPolicies,
        finding,
      );
      const detectionId = await getModerationDetectionIdForFinding(context.prisma, {
        guildId: context.guildId,
        messageId: message.id,
        finding,
      });
      insertedFindings.push({ finding, policy, detectionId });
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          messageId: message.id,
          detectionKind: finding.kind,
        },
        'Moderation自動検知履歴の保存に失敗しました',
      );
    }
  }

  if (insertedFindings.length === 0) return;

  const alertFinding = selectHighestSeverity(insertedFindings);
  if (
    alertFinding &&
    enforcementConfig.autoAlertChannelId &&
    isSeverityAtLeast(alertFinding.policy.severity, enforcementConfig.autoAlertMinimumSeverity) &&
    shouldSendAlert(
      context.guildId,
      message.author.id,
      alertFinding.policy.selector,
      enforcementConfig.autoAlertCooldownSeconds,
    )
  ) {
    await sendUrgentAlert(context, message, alertFinding, insertedFindings, false).catch(
      (error) => {
        context.logger.warn(
          { err: error, guildId: context.guildId, messageId: message.id },
          'Moderation緊急Alertの送信に失敗しました',
        );
      },
    );
  }

  const enforcement = selectStrongestEnforcement(insertedFindings);
  if (enforcement) {
    const decision = !enforcementConfig.autoEnforcementEnabled
      ? 'disabled'
      : enforcement.policy.action === 'observe'
        ? 'observe'
        : 'execute';
    await recordAutomaticDecisionTrace(context, message, enforcement, decision);
    if (decision === 'execute') {
      await executeAutomaticEnforcement(context, message, enforcement, insertedFindings);
    }
  }

  // 違反点数はルール別処置の実行有無とは独立に、検知の記録をもって加算する。
  // 点数処置は累積が閾値を新たに跨いだ時だけ発火し、同一検知への直接処置とは
  // 役割を分ける（二重処罰の回避）。
  await applyViolationScores(context, message, insertedFindings);
}

async function applyViolationScores(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  insertedFindings: InsertedFinding[],
): Promise<void> {
  const scoreConfig = normalizeModerationViolationScoreConfig(context.config);
  if (!scoreConfig.violationScoreEnabled) return;
  const actorId = getBotActorId(context.client);

  for (const inserted of insertedFindings) {
    if (!inserted.detectionId) continue;
    const points = violationScorePointsForKind(scoreConfig, inserted.finding.kind);
    if (points <= 0) continue;

    try {
      // 閾値の跨ぎ判定と到達記録は、加算と同一トランザクションで確定させる
      // （recordModerationViolationScore の thresholds 引数）。到達記録が
      // 書けた場合だけ処置を実行する。
      const result = await recordModerationViolationScore(context.prisma, {
        guildId: context.guildId,
        userId: message.author.id,
        detectionId: inserted.detectionId,
        detectionKind: inserted.finding.kind,
        points,
        occurredAt: new Date(message.createdTimestamp),
        decayDays: scoreConfig.violationScoreDecayDays,
        thresholds: scoreConfig.violationScoreThresholds,
      });
      if (!result.inserted || !result.event) continue;

      const crossed = result.crossedThreshold;
      if (!crossed || !result.thresholdAction) continue;

      context.logger.info(
        {
          guildId: context.guildId,
          targetUserId: message.author.id,
          detectionKind: inserted.finding.kind,
          points,
          scoreAfter: result.scoreAfter,
          thresholdPoints: crossed.points,
          action: crossed.action,
        },
        'Moderation違反点数が閾値に到達しました',
      );

      if (actorId) {
        await executeViolationScoreThreshold(context, message, {
          threshold: crossed,
          scoreAfter: result.scoreAfter,
          detectionId: inserted.detectionId,
          actorId,
        });
      }
    } catch (error) {
      context.logger.warn(
        {
          err: error,
          guildId: context.guildId,
          messageId: message.id,
          detectionKind: inserted.finding.kind,
        },
        'Moderation違反点数の加算に失敗しました',
      );
    }
  }
}

async function executeViolationScoreThreshold(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  input: {
    threshold: ViolationScoreThreshold;
    scoreAfter: number;
    detectionId: string;
    actorId: string;
  },
): Promise<void> {
  const policy: AutomaticEnforcementPolicy = {
    selector: `violation_score:${input.threshold.points}`,
    action: input.threshold.action,
    severity: 'high',
    timeoutMinutes: input.threshold.timeoutMinutes,
    roleId: null,
    warningMessage: null,
    banDeleteMessageSeconds: 0,
  };
  const reason = `違反点数が閾値 ${input.threshold.points} 点に到達（現在 ${input.scoreAfter} 点）`;
  let actionError: unknown;
  const releaseTargetOperation =
    policy.action === 'timeout'
      ? await waitForModerationTargetOperation(context.guildId, message.author.id)
      : null;

  try {
    try {
      assertAutomaticTargetCanBeModerated(message, policy);
      if (policy.action === 'blacklist') {
        await upsertModerationBlacklistEntry(context.prisma, {
          guildId: context.guildId,
          userId: message.author.id,
          reason,
          originDetectionId: input.detectionId,
          createdBy: input.actorId,
        });
      }
      await executeAutomaticDiscordAction(message, policy, reason);
    } catch (error) {
      actionError = error;
    }

    const caseAction = enforcementActionToCaseAction(policy.action);
    if (caseAction) {
      try {
        const durationSeconds = policy.action === 'timeout' ? policy.timeoutMinutes * 60 : null;
        const expiresAt =
          durationSeconds === null ? null : new Date(Date.now() + durationSeconds * 1000);
        await createModerationCase(context.prisma, {
          guildId: context.guildId,
          action: caseAction,
          targetUserId: message.author.id,
          moderatorUserId: input.actorId,
          reason,
          status: actionError ? 'failed' : undefined,
          durationSeconds,
          expiresAt,
          source: 'automatic',
          originDetectionId: input.detectionId,
        });
      } catch (error) {
        context.logger.error(
          { err: error, guildId: context.guildId, detectionId: input.detectionId },
          '違反点数閾値処置のCase記録に失敗しました',
        );
        if (!actionError) actionError = error;
      }
    }
  } finally {
    releaseTargetOperation?.();
  }

  try {
    await recordModerationAutomaticEventAudit(context.prisma, {
      guildId: context.guildId,
      actorId: input.actorId,
      event: actionError
        ? 'moderation.violation_score.threshold_failed'
        : 'moderation.violation_score.threshold_executed',
      targetUserId: message.author.id,
      detectionId: input.detectionId,
      metadata: {
        action: policy.action,
        thresholdPoints: input.threshold.points,
        scoreAfter: input.scoreAfter,
        channelId: message.channelId,
        messageId: message.id,
        actionOutcome: actionError ? 'failed' : 'executed',
        discordErrorCode: actionError ? getDiscordErrorCode(actionError) : null,
        discordHttpStatus: actionError ? getDiscordHttpStatus(actionError) : null,
      },
      severity: actionError ? 'critical' : 'warning',
    });
  } catch (error) {
    context.logger.warn({ err: error }, '違反点数閾値処置のAudit Log保存に失敗しました');
  }

  if (actionError) {
    context.logger.warn(
      {
        err: actionError,
        guildId: context.guildId,
        action: policy.action,
        targetUserId: message.author.id,
      },
      '違反点数閾値処置に失敗しました',
    );
  }
}

async function recordAutomaticDecisionTrace(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  selected: InsertedFinding,
  outcome: 'disabled' | 'observe' | 'execute',
): Promise<void> {
  const actorId = getBotActorId(context.client);
  const bot = message.guild?.members.me;
  const channel = message.guild?.channels.cache.get(message.channelId);
  const channelPermissions = bot && channel?.permissionsFor ? channel.permissionsFor(bot) : null;
  const action = selected.policy.action;
  const metadata = {
    outcome,
    action,
    selector: selected.policy.selector,
    severity: selected.policy.severity,
    channelId: message.channelId,
    messageId: message.id,
    messageDeletable: message.deletable ?? null,
    botCanManageMessages: channelPermissions?.has(MANAGE_MESSAGES_PERMISSION) ?? null,
  };

  context.logger.info(
    {
      guildId: context.guildId,
      targetUserId: message.author.id,
      ...metadata,
    },
    'Moderation自動対応ポリシーを選択しました',
  );

  if (!actorId) return;
  try {
    await recordModerationAutomaticEventAudit(context.prisma, {
      guildId: context.guildId,
      actorId,
      event: 'moderation.automatic.decision',
      targetUserId: message.author.id,
      detectionId: selected.detectionId,
      metadata,
      severity: selected.policy.severity === 'critical' ? 'warning' : 'info',
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId, messageId: message.id },
      '自動Moderation Decision Auditの保存に失敗しました',
    );
  }
}

async function executeAutomaticEnforcement(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  selected: InsertedFinding,
  allFindings: InsertedFinding[],
): Promise<void> {
  const actorId = getBotActorId(context.client);
  if (!actorId) {
    context.logger.error(
      { guildId: context.guildId },
      'Bot User IDを取得できず自動対応を中止しました',
    );
    return;
  }

  const reason = `自動検知ルール ${selected.policy.selector} に一致（危険度: ${selected.policy.severity}）`;
  const action = selected.policy.action;
  let actionError: unknown;
  let actionResult: AutomaticDiscordActionResult | null = null;
  const releaseTargetOperation =
    action === 'timeout'
      ? await waitForModerationTargetOperation(context.guildId, message.author.id)
      : null;

  try {
    try {
      assertAutomaticTargetCanBeModerated(message, selected.policy);
      if (action === 'blacklist') {
        await upsertModerationBlacklistEntry(context.prisma, {
          guildId: context.guildId,
          userId: message.author.id,
          reason,
          originDetectionId: selected.detectionId,
          createdBy: actorId,
        });
      }
      actionResult = await executeAutomaticDiscordAction(message, selected.policy, reason);
      context.logger.info(
        {
          guildId: context.guildId,
          messageId: message.id,
          targetUserId: message.author.id,
          action,
          selector: selected.policy.selector,
          severity: selected.policy.severity,
          actionOutcome: actionResult.outcome,
          discordErrorCode: actionResult.discordErrorCode,
        },
        '自動Moderation Discord操作を実行しました',
      );
    } catch (error) {
      actionError = error;
    }

    const caseAction = enforcementActionToCaseAction(action);
    if (caseAction) {
      try {
        const durationSeconds = action === 'timeout' ? selected.policy.timeoutMinutes * 60 : null;
        const expiresAt =
          durationSeconds === null ? null : new Date(Date.now() + durationSeconds * 1000);
        await createModerationCase(context.prisma, {
          guildId: context.guildId,
          action: caseAction,
          targetUserId: message.author.id,
          moderatorUserId: actorId,
          reason,
          status: actionError ? 'failed' : undefined,
          durationSeconds,
          expiresAt,
          source: 'automatic',
          originDetectionId: selected.detectionId,
        });
      } catch (error) {
        context.logger.error(
          {
            err: error,
            guildId: context.guildId,
            action,
            detectionId: selected.detectionId,
          },
          '自動Moderation Caseの記録に失敗しました',
        );
        if (!actionError) actionError = error;
      }
    }
  } finally {
    releaseTargetOperation?.();
  }

  try {
    await recordModerationAutomaticEventAudit(context.prisma, {
      guildId: context.guildId,
      actorId,
      event: actionError ? 'moderation.automatic.failed' : 'moderation.automatic.executed',
      targetUserId: message.author.id,
      detectionId: selected.detectionId,
      metadata: {
        action,
        selector: selected.policy.selector,
        severity: selected.policy.severity,
        channelId: message.channelId,
        messageId: message.id,
        actionOutcome: actionError ? 'failed' : (actionResult?.outcome ?? 'executed'),
        discordErrorCode: actionError
          ? getDiscordErrorCode(actionError)
          : (actionResult?.discordErrorCode ?? null),
        discordHttpStatus: actionError ? getDiscordHttpStatus(actionError) : null,
      },
      severity: actionError || selected.policy.severity === 'critical' ? 'critical' : 'warning',
    });
  } catch (error) {
    context.logger.warn({ err: error }, '自動Moderation Audit Logの保存に失敗しました');
  }

  if (actionError) {
    context.logger.warn(
      {
        err: actionError,
        guildId: context.guildId,
        action,
        targetUserId: message.author.id,
      },
      '自動Moderation操作に失敗しました',
    );
    const enforcementConfig = normalizeModerationEnforcementConfig(context.config);
    if (
      enforcementConfig.autoAlertChannelId &&
      shouldSendAlert(
        context.guildId,
        message.author.id,
        `failed:${selected.policy.selector}`,
        enforcementConfig.autoAlertCooldownSeconds,
      )
    ) {
      await sendUrgentAlert(context, message, selected, allFindings, true, actionError).catch(
        (error) => {
          context.logger.warn({ err: error }, '自動Moderation失敗Alertの送信に失敗しました');
        },
      );
    }
  }
}

export async function executeAutomaticDiscordAction(
  message: ModerationMessage,
  policy: AutomaticEnforcementPolicy,
  reason: string,
): Promise<AutomaticDiscordActionResult> {
  const member = message.member;
  switch (policy.action) {
    case 'observe':
      return executedActionResult();
    case 'warn':
      await sendAutomaticWarning(message, policy);
      return executedActionResult();
    case 'delete':
      return deleteModerationMessage(message);
    case 'warn_delete': {
      const deleteResult = await deleteModerationMessage(message);
      await sendAutomaticWarning(message, policy);
      return deleteResult;
    }
    case 'timeout': {
      if (!member) throw new Error('対象Guild Memberを取得できません');
      const requestedMs = policy.timeoutMinutes * 60 * 1000;
      // 既に科されているタイムアウトの期限が要求より後なら短縮しない。
      // ルール別処置と点数処置が同一メッセージで続けて発火する際に、後続の
      // 短いタイムアウトが先行の長いタイムアウトを上書きしてしまうため。
      // 呼び出し側はいずれも対象操作ロック保持中に実行する。
      const existingUntil = member.communicationDisabledUntil?.getTime() ?? null;
      const remainingMs = existingUntil === null ? 0 : Math.max(existingUntil - Date.now(), 0);
      await member.timeout(Math.max(requestedMs, remainingMs), reason);
      return executedActionResult();
    }
    case 'role':
      if (!member || !policy.roleId) throw new Error('付与対象ロールを取得できません');
      await member.roles.add(policy.roleId, reason);
      return executedActionResult();
    case 'blacklist':
      if (!member) throw new Error('対象Guild Memberを取得できません');
      await member.ban({ reason, deleteMessageSeconds: policy.banDeleteMessageSeconds });
      return executedActionResult();
    case 'kick':
      if (!member) throw new Error('対象Guild Memberを取得できません');
      await member.kick(reason);
      return executedActionResult();
    case 'ban':
      if (!member) throw new Error('対象Guild Memberを取得できません');
      await member.ban({ reason, deleteMessageSeconds: policy.banDeleteMessageSeconds });
      return executedActionResult();
  }
}

async function deleteModerationMessage(
  message: ModerationMessage,
): Promise<AutomaticDiscordActionResult> {
  try {
    await message.delete();
    return executedActionResult();
  } catch (error) {
    if (isDiscordUnknownMessageError(error)) {
      return { outcome: 'already_satisfied', discordErrorCode: 10008 };
    }
    throw error;
  }
}

function executedActionResult(): AutomaticDiscordActionResult {
  return { outcome: 'executed', discordErrorCode: null };
}

function isDiscordUnknownMessageError(error: unknown): boolean {
  const code = getDiscordErrorCode(error);
  return code === 10008 || code === '10008';
}

function getDiscordErrorCode(error: unknown): string | number | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' || typeof code === 'number' ? code : null;
}

function getDiscordHttpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('status' in error)) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

async function sendAutomaticWarning(
  message: ModerationMessage,
  policy: AutomaticEnforcementPolicy,
): Promise<void> {
  const content =
    policy.warningMessage ??
    'このサーバーでルール違反の可能性があるメッセージを検知しました。詳細はサーバーのモデレーターへお問い合わせください。';
  await message.author.send({
    embeds: [buildAutomaticWarningEmbed(policy, content)],
    allowedMentions: { parse: [] },
  });
}

function assertAutomaticTargetCanBeModerated(
  message: ModerationMessage,
  policy: AutomaticEnforcementPolicy,
): void {
  const guild = message.guild;
  if (!guild) throw new Error('Guild情報を取得できません');
  const action = policy.action;
  if (message.author.id === guild.ownerId && isAutomaticActionBlockedForGuildOwner(action)) {
    throw new Error('Guild Ownerにはメンバー状態を変更する自動対応を実行できません');
  }
  if (message.author.bot) throw new Error('Botアカウントは自動対応対象にできません');

  const bot = guild.members.me;
  if (!bot) throw new Error('BotのGuild Member情報を取得できません');
  if (message.author.id === bot.id) throw new Error('Herta Bot自身は自動対応対象にできません');

  if (
    (action === 'delete' || action === 'warn_delete') &&
    !bot.permissions.has(MANAGE_MESSAGES_PERMISSION)
  ) {
    throw new Error('Botにメッセージ管理権限がありません');
  }
  if ((action === 'delete' || action === 'warn_delete') && message.deletable === false) {
    throw new Error('対象メッセージを削除できません');
  }
  if (
    action === 'warn' ||
    action === 'delete' ||
    action === 'warn_delete' ||
    action === 'observe'
  ) {
    return;
  }

  const member = message.member;
  if (!member) throw new Error('対象Guild Memberを取得できません');
  if (bot.roles.highest.position <= member.roles.highest.position) {
    throw new Error('対象ユーザーのロールがBot以上のため自動対応できません');
  }

  if (action === 'timeout') {
    if (!bot.permissions.has(MODERATE_MEMBERS_PERMISSION) || member.moderatable === false) {
      throw new Error('対象ユーザーをTimeoutできません');
    }
    return;
  }
  if (action === 'kick') {
    if (!bot.permissions.has(KICK_MEMBERS_PERMISSION) || member.kickable === false) {
      throw new Error('対象ユーザーをKickできません');
    }
    return;
  }
  if (action === 'ban' || action === 'blacklist') {
    if (!bot.permissions.has(BAN_MEMBERS_PERMISSION) || member.bannable === false) {
      throw new Error('対象ユーザーをBANできません');
    }
    return;
  }
  if (action === 'role') {
    if (!bot.permissions.has(MANAGE_ROLES_PERMISSION))
      throw new Error('Botにロール管理権限がありません');
    if (!policy.roleId) throw new Error('付与ロールIDが未設定です');
    const role = guild.roles.cache.get(policy.roleId);
    if (!role) throw new Error('付与ロールが見つかりません');
    if (bot.roles.highest.position <= role.position) {
      throw new Error('Bot以上のロールは自動付与できません');
    }
  }
}

async function sendUrgentAlert(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  selected: InsertedFinding,
  findings: InsertedFinding[],
  failure: boolean,
  error?: unknown,
): Promise<void> {
  const config = normalizeModerationEnforcementConfig(context.config);
  const channelId = config.autoAlertChannelId;
  if (!channelId || !message.guild) return;
  const channel = message.guild.channels.cache.get(channelId);
  if (!channel?.isTextBased()) throw new Error('緊急Alertチャンネルが見つかりません');

  const jumpUrl = `https://discord.com/channels/${context.guildId}/${message.channelId}/${message.id}`;
  const mentionPrefix = config.autoAlertMentionRoleIds.map((roleId) => `<@&${roleId}>`).join(' ');
  const embed = buildAutomaticAlertEmbed({
    severity: selected.policy.severity,
    action: selected.policy.action,
    targetUserId: message.author.id,
    channelId: message.channelId,
    matchedSelectors: findings.map((item) => item.policy.selector),
    jumpUrl,
    createdTimestamp: message.createdTimestamp,
    excerpt: config.autoAlertIncludeExcerpt ? sanitizeExcerpt(message.content) : null,
    failure,
    errorMessage: failure ? formatError(error) : null,
  });

  await channel.send({
    ...(mentionPrefix ? { content: mentionPrefix } : {}),
    embeds: [embed],
    allowedMentions: { parse: [], roles: config.autoAlertMentionRoleIds },
  });
}

async function enforceBlacklistOnJoin(
  context: ModerationAutomaticRuntimeContext,
  member: ModerationGuildMemberJoin,
): Promise<void> {
  if (member.user.bot) return;
  if (!(await hasActiveModerationBlacklistEntries(context.prisma, context.guildId))) return;
  const entry = await getActiveModerationBlacklistEntry(context.prisma, context.guildId, member.id);
  if (!entry) return;
  const actorId = getBotActorId(context.client);
  if (!actorId) {
    context.logger.error(
      { guildId: context.guildId, targetUserId: member.id },
      'Bot User IDを取得できずブラックリスト再参加BANを中止しました',
    );
    return;
  }
  const reason = entry.reason ?? 'Hertaブラックリストに登録されています';
  try {
    if (member.bannable === false) throw new Error('対象ユーザーをBANできません');
    await member.ban({ reason });
  } catch (error) {
    context.logger.error(
      { err: error, guildId: context.guildId, targetUserId: member.id },
      'ブラックリスト対象ユーザーの再参加BANに失敗しました',
    );
    return;
  }

  try {
    await recordModerationAutomaticEventAudit(context.prisma, {
      guildId: context.guildId,
      actorId,
      event: 'moderation.blacklist.rejoin_ban',
      targetUserId: member.id,
      detectionId: entry.originDetectionId,
      metadata: { blacklistCreatedAt: entry.createdAt.toISOString() },
      severity: 'critical',
    });
  } catch (error) {
    context.logger.warn(
      { err: error, guildId: context.guildId, targetUserId: member.id },
      '再参加BANのAudit Log保存に失敗しました',
    );
  }
}

function selectHighestSeverity(findings: InsertedFinding[]): InsertedFinding | null {
  return (
    [...findings].sort(
      (a, b) => severityRank(b.policy.severity) - severityRank(a.policy.severity),
    )[0] ?? null
  );
}

function selectStrongestEnforcement(findings: InsertedFinding[]): InsertedFinding | null {
  return (
    [...findings].sort((a, b) => {
      const actionDifference = actionRank(b.policy.action) - actionRank(a.policy.action);
      if (actionDifference !== 0) return actionDifference;
      return severityRank(b.policy.severity) - severityRank(a.policy.severity);
    })[0] ?? null
  );
}

function actionRank(action: AutomaticEnforcementAction): number {
  return {
    observe: 0,
    warn: 1,
    delete: 2,
    warn_delete: 3,
    role: 4,
    timeout: 5,
    kick: 6,
    ban: 7,
    blacklist: 8,
  }[action];
}

function severityRank(severity: AutomaticModerationSeverity): number {
  return { low: 0, medium: 1, high: 2, critical: 3 }[severity];
}

function enforcementActionToCaseAction(
  action: AutomaticEnforcementAction,
): ModerationCaseAction | null {
  return action === 'observe' ? null : action;
}

function shouldSendAlert(
  guildId: string,
  userId: string,
  selector: string,
  cooldownSeconds: number,
): boolean {
  if (cooldownSeconds <= 0) return true;
  const key = `${guildId}:${userId}:${selector}`;
  const now = Date.now();
  const previous = alertCooldowns.get(key) ?? 0;
  if (now - previous < cooldownSeconds * 1000) return false;
  alertCooldowns.set(key, now);
  if (alertCooldowns.size > 10_000) {
    const threshold = now - Math.max(cooldownSeconds, 60) * 1000;
    for (const [candidate, at] of alertCooldowns) {
      if (at < threshold) alertCooldowns.delete(candidate);
    }
    while (alertCooldowns.size > 10_000) {
      const oldestKey = alertCooldowns.keys().next().value as string | undefined;
      if (!oldestKey) break;
      alertCooldowns.delete(oldestKey);
    }
  }
  return true;
}

function extractMessageAttachments(message: ModerationMessage): SpamImageAttachmentInput[] {
  if (!message.attachments) return [];
  try {
    return [...message.attachments.values()].map((attachment) => ({
      contentType: attachment.contentType ?? null,
      size: attachment.size,
      url: attachment.url,
    }));
  } catch {
    return [];
  }
}

function getDetector(guildId: string): AutomaticModerationDetector {
  const existing = detectors.get(guildId);
  if (existing) return existing;
  const detector = new AutomaticModerationDetector();
  detectors.set(guildId, detector);
  return detector;
}

function logFinding(
  context: ModerationAutomaticRuntimeContext,
  message: ModerationMessage,
  finding: AutomaticModerationFinding,
): void {
  context.logger.info(
    {
      guildId: context.guildId,
      channelId: message.channelId,
      userId: message.author.id,
      mode: 'observe',
      detectionKind: finding.kind,
      messageLength: finding.messageLength,
      observedCount: finding.observedCount,
      threshold: finding.threshold,
      ruleIndex: finding.ruleIndex,
    },
    'Moderation自動検知のobserveイベントを記録しました',
  );
}

function getBotActorId(client: unknown): string | null {
  if (typeof client !== 'object' || client === null || !('user' in client)) return null;
  const user = (client as ModerationClient).user;
  return typeof user?.id === 'string' && /^\d+$/.test(user.id) ? user.id : null;
}

function sanitizeExcerpt(content: string): string {
  return content.replace(/```/gu, "''' ").slice(0, ALERT_EXCERPT_LENGTH);
}

function formatError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`.slice(0, 300);
  return String(error ?? 'UnknownError').slice(0, 300);
}
