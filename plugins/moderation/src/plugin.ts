import { definePlugin } from '@herta/plugin-sdk';
import type { CommandHandler, PluginRuntimeContext } from '@herta/plugin-sdk';
import { normalizeEditableModerationCaseStatus } from './case-lifecycle.js';
import {
  ModerationValidationError,
  normalizeDeleteMessageSeconds,
  normalizeModerationConfig,
  normalizeModerationReason,
  normalizeTimeoutMinutes,
  type ModerationConfig,
} from './config.js';
import {
  actionLabel,
  buildModerationCaseEmbed,
  buildModerationHistoryEmbed,
  buildModerationStatusEmbed,
  type DiscordEmbedPayload,
  type DiscordVisualMessagePayload,
} from './discord-ui.js';
import { moderationManifest } from './manifest.js';
import {
  computeSpamImageHash,
  fetchSpamImageBytes,
  isSpamImageCandidateAttachment,
} from './spam-image.js';
import {
  normalizeSpamImageHashNote,
  registerModerationSpamImageHash,
} from './spam-image-registry.js';
import {
  createModerationCase,
  getModerationCase,
  listModerationCases,
  updateModerationCase,
  type ModerationAction,
  type ModerationCaseRecord,
  type ModerationPrismaClient,
} from './service.js';
import { beginModerationTargetOperation } from './target-operation-lock.js';

const EPHEMERAL_FLAG = 64;
const KICK_MEMBERS_PERMISSION = 2n;
const BAN_MEMBERS_PERMISSION = 4n;
const MANAGE_MESSAGES_PERMISSION = 8192n;
const MODERATE_MEMBERS_PERMISSION = 1099511627776n;
const HISTORY_PAGE_SIZE = 5;

interface PermissionSet {
  has(permission: bigint): boolean;
}

interface RoleCache {
  has(roleId: string): boolean;
}

interface ModerationUser {
  id: string;
  username: string;
  globalName?: string | null;
  bot?: boolean;
  send(options: ModerationReplyOptions): Promise<unknown>;
}

interface ModerationMember {
  id: string;
  user: ModerationUser;
  permissions: PermissionSet;
  roles: {
    highest: { position: number };
    cache: RoleCache;
  };
  moderatable?: boolean;
  kickable?: boolean;
  bannable?: boolean;
  timeout(durationMs: number | null, reason?: string): Promise<unknown>;
  kick(reason?: string): Promise<unknown>;
  ban(options?: { reason?: string; deleteMessageSeconds?: number }): Promise<unknown>;
}

interface TextChannel {
  isTextBased(): boolean;
  send(options: ModerationReplyOptions): Promise<unknown>;
}

interface ModerationGuild {
  ownerId: string;
  members: { me: ModerationMember | null };
  channels: { cache: { get(channelId: string): TextChannel | undefined } };
}

interface ModerationCommandAttachment {
  url: string;
  contentType: string | null;
  size: number;
  name: string | null;
}

interface ModerationCommandOptions {
  getSubcommand(): string;
  getString(name: string, required?: boolean): string | null;
  getInteger(name: string, required?: boolean): number | null;
  getMember(name: string): ModerationMember | null;
  getUser(name: string, required?: boolean): ModerationUser | null;
  getAttachment(name: string, required?: boolean): ModerationCommandAttachment | null;
}

interface ModerationCommandInteraction {
  guildId: string | null;
  guild: ModerationGuild | null;
  user: ModerationUser;
  member: ModerationMember | null;
  memberPermissions: PermissionSet | null;
  options: ModerationCommandOptions;
  replied: boolean;
  deferred: boolean;
  reply(options: ModerationReplyOptions): Promise<unknown>;
  followUp(options: ModerationReplyOptions): Promise<unknown>;
}

type ModerationReplyOptions = DiscordVisualMessagePayload;

type ModerationRuntimeContext = PluginRuntimeContext<
  ModerationConfig,
  unknown,
  ModerationPrismaClient
>;

export const moderationPlugin = definePlugin<ModerationConfig, unknown, ModerationPrismaClient>({
  manifest: moderationManifest,

  async onEnable(context) {
    context.logger.info('Moderation Plugin v1を有効化しました');
  },

  async onDisable(context) {
    context.logger.info('Moderation Plugin v1を無効化しました');
  },

  provideCommands(context) {
    const command: CommandHandler<ModerationCommandInteraction> = {
      definition: moderationManifest.commands[0]!,
      async execute(interaction) {
        await executeModerationCommand(context, interaction);
      },
    };
    return [command];
  },
});

async function executeModerationCommand(
  context: ModerationRuntimeContext,
  interaction: ModerationCommandInteraction,
): Promise<void> {
  const guildId = interaction.guildId;
  const guild = interaction.guild;
  if (!guildId || !guild || !interaction.member) {
    await respond(interaction, 'このコマンドはサーバー内でのみ利用できます', true);
    return;
  }

  const config = normalizeModerationConfig(context.config);
  const subcommand = interaction.options.getSubcommand();

  try {
    assertAllowedModerator(interaction, config);

    if (subcommand === 'case') {
      assertAnyPermission(interaction, [MANAGE_MESSAGES_PERMISSION, MODERATE_MEMBERS_PERMISSION]);
      const caseNumber = requiredInteger(interaction, 'number');
      const moderationCase = await getModerationCase(context.prisma, guildId, caseNumber);
      await respond(
        interaction,
        moderationCase
          ? buildModerationCaseEmbed(moderationCase)
          : buildModerationStatusEmbed({
              title: 'Caseが見つかりません',
              description: `Case #${caseNumber} は見つかりません。`,
              variant: 'warning',
            }),
        config.defaultResponseEphemeral,
      );
      return;
    }

    if (subcommand === 'case-status') {
      assertAnyPermission(interaction, [MANAGE_MESSAGES_PERMISSION, MODERATE_MEMBERS_PERMISSION]);
      const caseNumber = requiredInteger(interaction, 'number');
      const status = normalizeEditableModerationCaseStatus(
        interaction.options.getString('status', true),
      );
      const rawReason = interaction.options.getString('reason');
      const reason =
        rawReason === null
          ? undefined
          : normalizeModerationReason(rawReason, { ...config, requireReason: false });
      const updated = await updateModerationCase(context.prisma, {
        guildId,
        caseNumber,
        actorId: interaction.user.id,
        source: 'discord',
        status,
        ...(reason !== undefined ? { reason } : {}),
      });

      if (!updated) {
        await respond(
          interaction,
          buildModerationStatusEmbed({
            title: 'Caseが見つかりません',
            description: `Case #${caseNumber} は見つかりません。`,
            variant: 'warning',
          }),
          true,
        );
        return;
      }

      if (config.logChannelId) {
        await sendModerationLog(context, guild, config.logChannelId, updated);
      }
      await respond(
        interaction,
        buildModerationCaseEmbed(updated),
        config.defaultResponseEphemeral,
      );
      return;
    }

    if (subcommand === 'history') {
      assertAnyPermission(interaction, [MANAGE_MESSAGES_PERMISSION, MODERATE_MEMBERS_PERMISSION]);
      const target = requiredUser(interaction, 'user');
      const result = await listModerationCases(context.prisma, {
        guildId,
        targetUserId: target.id,
        page: interaction.options.getInteger('page') ?? 1,
        pageSize: HISTORY_PAGE_SIZE,
      });
      await respond(
        interaction,
        buildModerationHistoryEmbed({
          targetUserId: target.id,
          items: result.items,
          page: result.page,
          totalPages: result.totalPages,
        }),
        config.defaultResponseEphemeral,
      );
      return;
    }

    if (subcommand === 'untimeout') {
      assertAnyPermission(interaction, [MODERATE_MEMBERS_PERMISSION]);
      const target = requiredMember(interaction, 'user');
      assertTargetCanBeModerated(interaction, guild, target, 'timeout');
      const reason = normalizeModerationReason(interaction.options.getString('reason'), config);
      const releaseTargetOperation = beginModerationTargetOperation(guildId, target.id);

      try {
        let activeTimeout: ModerationCaseRecord | null = null;
        try {
          const activeTimeouts = await listModerationCases(context.prisma, {
            guildId,
            targetUserId: target.id,
            action: 'timeout',
            status: 'active',
            page: 1,
            pageSize: 1,
          });
          activeTimeout = activeTimeouts.items[0] ?? null;
        } catch (error) {
          context.logger.error(
            { err: error, guildId, targetUserId: target.id },
            'タイムアウト解除対象Caseの事前取得に失敗しました',
          );
          await respond(
            interaction,
            buildModerationStatusEmbed({
              title: '❌ Case確認に失敗',
              description:
                'Herta Caseを確認できなかったため、安全のためDiscord上のTimeoutは変更していません。',
              variant: 'failed',
            }),
            true,
          );
          return;
        }

        try {
          await target.timeout(null, reason ?? undefined);
        } catch (error) {
          context.logger.warn(
            { err: error, guildId, targetUserId: target.id },
            'Discordタイムアウト解除に失敗しました',
          );
          await respond(
            interaction,
            buildModerationStatusEmbed({
              title: '❌ タイムアウト解除に失敗',
              description: 'Bot権限・ロール階層・対象ユーザーの状態を確認してください。',
              variant: 'failed',
            }),
            true,
          );
          return;
        }

        let revoked: ModerationCaseRecord | null = null;
        if (activeTimeout) {
          try {
            revoked = await updateModerationCase(context.prisma, {
              guildId,
              caseNumber: activeTimeout.caseNumber,
              actorId: interaction.user.id,
              source: 'discord',
              status: 'revoked',
            });
            if (!revoked) throw new Error('BoundTimeoutCaseDisappeared');
          } catch (error) {
            context.logger.error(
              {
                err: error,
                guildId,
                targetUserId: target.id,
                caseNumber: activeTimeout.caseNumber,
              },
              'Discordタイムアウト解除後のCase同期に失敗しました',
            );
            await respond(
              interaction,
              buildModerationStatusEmbed({
                title: '⚠️ Timeout解除済み・Case同期失敗',
                description:
                  'Discord上のTimeoutは解除済みですが、Herta Caseの状態更新に失敗しました。Case履歴を確認し、必要に応じてcase-statusで更新してください。',
                variant: 'warning',
              }),
              true,
            );
            return;
          }
        }

        if (revoked) {
          if (config.dmTarget) {
            await notifyTarget(context, target.user, revoked);
          }
          if (config.logChannelId) {
            await sendModerationLog(context, guild, config.logChannelId, revoked);
          }
        }

        await respond(
          interaction,
          buildModerationStatusEmbed({
            title: '✅ タイムアウトを解除しました',
            description: revoked
              ? `対象ユーザーのTimeoutを解除し、Case #${revoked.caseNumber} を「解除済み」へ更新しました。`
              : '対象ユーザーのTimeoutを解除しました。Herta内にActiveなTimeout Caseはありませんでした。',
            variant: 'case',
          }),
          config.defaultResponseEphemeral,
        );
        return;
      } finally {
        releaseTargetOperation();
      }
    }

    if (subcommand === 'spam-image-add') {
      assertAnyPermission(interaction, [MANAGE_MESSAGES_PERMISSION, MODERATE_MEMBERS_PERMISSION]);
      const attachment = requiredAttachment(interaction, 'image');
      if (
        !isSpamImageCandidateAttachment(
          { contentType: attachment.contentType, size: attachment.size, url: attachment.url },
          config,
        )
      ) {
        throw new ModerationValidationError(
          '登録できるのはサイズ上限以内の静止画（GIF・動画を除く）だけです',
        );
      }
      const buffer = await fetchSpamImageBytes(attachment.url, config.autoSpamImageMaxBytes);
      if (!buffer) {
        throw new ModerationValidationError('画像を取得できませんでした');
      }
      const hashValue = await computeSpamImageHash(buffer);
      if (!hashValue) {
        throw new ModerationValidationError(
          '画像を解析できませんでした（アニメーション画像は登録できません）',
        );
      }
      const note = normalizeSpamImageHashNote(interaction.options.getString('note'));
      const record = await registerModerationSpamImageHash(context.prisma, {
        guildId,
        hashValue,
        createdBy: interaction.user.id,
        note,
        source: 'discord',
      });
      await respond(
        interaction,
        buildModerationStatusEmbed({
          title: '✅ スパム画像ハッシュを登録しました',
          description:
            `ハッシュ \`${record.hashValue}\` を登録簿へ追加しました。` +
            'スパム画像検知が有効な場合、この画像と類似した投稿が検知対象になります。' +
            '（画像そのものは保存していません）',
          variant: 'case',
        }),
        config.defaultResponseEphemeral,
      );
      return;
    }

    const action = normalizeAction(subcommand);
    assertActionPermission(interaction, action);
    const target = requiredMember(interaction, 'user');
    assertTargetCanBeModerated(interaction, guild, target, action);
    const reason = normalizeModerationReason(interaction.options.getString('reason'), config);

    const durationMinutes =
      action === 'timeout'
        ? normalizeTimeoutMinutes(requiredInteger(interaction, 'duration'))
        : null;
    const durationSeconds = durationMinutes === null ? null : durationMinutes * 60;
    const expiresAt =
      durationSeconds === null ? null : new Date(Date.now() + durationSeconds * 1000);
    const deleteMessageSeconds =
      action === 'ban'
        ? normalizeDeleteMessageSeconds(interaction.options.getInteger('delete_message_seconds'))
        : 0;
    const releaseTargetOperation = beginModerationTargetOperation(guildId, target.id);

    try {
      try {
        await executeDiscordAction(action, target, reason, durationMinutes, deleteMessageSeconds);
      } catch (error) {
        await recordFailedCase(context, {
          guildId,
          action,
          target,
          moderatorUserId: interaction.user.id,
          reason,
          durationSeconds,
          expiresAt,
        });
        context.logger.warn(
          { err: error, guildId, action, targetUserId: target.id },
          'Discordモデレーション操作に失敗しました',
        );
        await respond(
          interaction,
          buildModerationStatusEmbed({
            title: '❌ Discord上の操作に失敗',
            description: 'Bot権限・ロール階層・対象ユーザーの状態を確認してください。',
            variant: 'failed',
          }),
          true,
        );
        return;
      }

      const moderationCase = await createModerationCase(context.prisma, {
        guildId,
        action,
        targetUserId: target.id,
        moderatorUserId: interaction.user.id,
        reason,
        durationSeconds,
        expiresAt,
        source: 'discord',
      });

      if (config.dmTarget) {
        await notifyTarget(context, target.user, moderationCase);
      }
      if (config.logChannelId) {
        await sendModerationLog(context, guild, config.logChannelId, moderationCase);
      }

      await respond(
        interaction,
        buildModerationStatusEmbed({
          title: '✅ Moderation操作を記録しました',
          description: `Case #${moderationCase.caseNumber} として「${actionLabel(action)}」を記録しました。`,
          variant: 'case',
        }),
        config.defaultResponseEphemeral,
      );
      return;
    } finally {
      releaseTargetOperation();
    }
  } catch (error) {
    if (error instanceof ModerationValidationError) {
      await respond(
        interaction,
        buildModerationStatusEmbed({
          title: '⚠️ 操作を実行できません',
          description: error.message,
          variant: 'warning',
        }),
        true,
      );
      return;
    }

    context.logger.error(
      { err: error, guildId, userId: interaction.user.id, subcommand },
      'Moderation Commandの実行に失敗しました',
    );
    await respond(
      interaction,
      buildModerationStatusEmbed({
        title: '❌ Moderationエラー',
        description: 'Moderation Commandの実行中にエラーが発生しました。',
        variant: 'failed',
      }),
      true,
    );
  }
}

async function executeDiscordAction(
  action: ModerationAction,
  target: ModerationMember,
  reason: string | null,
  durationMinutes: number | null,
  deleteMessageSeconds: number,
): Promise<void> {
  switch (action) {
    case 'warn':
      return;
    case 'timeout':
      await target.timeout((durationMinutes ?? 0) * 60 * 1000, reason ?? undefined);
      return;
    case 'kick':
      await target.kick(reason ?? undefined);
      return;
    case 'ban':
      await target.ban({
        reason: reason ?? undefined,
        deleteMessageSeconds,
      });
  }
}

async function recordFailedCase(
  context: ModerationRuntimeContext,
  input: {
    guildId: string;
    action: ModerationAction;
    target: ModerationMember;
    moderatorUserId: string;
    reason: string | null;
    durationSeconds: number | null;
    expiresAt: Date | null;
  },
): Promise<void> {
  try {
    await createModerationCase(context.prisma, {
      guildId: input.guildId,
      action: input.action,
      targetUserId: input.target.id,
      moderatorUserId: input.moderatorUserId,
      reason: input.reason,
      status: 'failed',
      durationSeconds: input.durationSeconds,
      expiresAt: input.expiresAt,
      source: 'discord',
    });
  } catch (error) {
    context.logger.error(
      { err: error, guildId: input.guildId, action: input.action },
      '失敗したモデレーション操作のケース記録にも失敗しました',
    );
  }
}

function assertAllowedModerator(
  interaction: ModerationCommandInteraction,
  config: ModerationConfig,
): void {
  if (config.allowedModeratorRoleIds.length === 0) return;
  const member = interaction.member;
  if (!member || !config.allowedModeratorRoleIds.some((roleId) => member.roles.cache.has(roleId))) {
    throw new ModerationValidationError('このコマンドを実行できるロールがありません');
  }
}

function assertActionPermission(
  interaction: ModerationCommandInteraction,
  action: ModerationAction,
): void {
  switch (action) {
    case 'warn':
      assertAnyPermission(interaction, [MANAGE_MESSAGES_PERMISSION, MODERATE_MEMBERS_PERMISSION]);
      return;
    case 'timeout':
      assertAnyPermission(interaction, [MODERATE_MEMBERS_PERMISSION]);
      return;
    case 'kick':
      assertAnyPermission(interaction, [KICK_MEMBERS_PERMISSION]);
      return;
    case 'ban':
      assertAnyPermission(interaction, [BAN_MEMBERS_PERMISSION]);
  }
}

function assertAnyPermission(
  interaction: ModerationCommandInteraction,
  permissions: bigint[],
): void {
  if (
    !interaction.memberPermissions ||
    !permissions.some((value) => interaction.memberPermissions!.has(value))
  ) {
    throw new ModerationValidationError('この操作を実行するDiscord権限がありません');
  }
}

function assertTargetCanBeModerated(
  interaction: ModerationCommandInteraction,
  guild: ModerationGuild,
  target: ModerationMember,
  action: ModerationAction,
): void {
  const actor = interaction.member;
  const bot = guild.members.me;
  if (!actor || !bot) throw new ModerationValidationError('BotのGuildメンバー情報を取得できません');
  if (target.id === guild.ownerId)
    throw new ModerationValidationError('Guild Ownerは対象にできません');
  if (target.id === interaction.user.id)
    throw new ModerationValidationError('自分自身は対象にできません');
  if (target.id === bot.id) throw new ModerationValidationError('Herta Bot自身は対象にできません');
  if (target.user.bot) throw new ModerationValidationError('Botアカウントは対象にできません');
  if (actor.roles.highest.position <= target.roles.highest.position) {
    throw new ModerationValidationError('自分と同等以上のロールを持つユーザーは対象にできません');
  }
  if (bot.roles.highest.position <= target.roles.highest.position) {
    throw new ModerationValidationError('Botより上位のロールを持つユーザーは対象にできません');
  }

  const botPermission = permissionForAction(action);
  if (botPermission !== null && !bot.permissions.has(botPermission)) {
    throw new ModerationValidationError('Botに必要なDiscord権限がありません');
  }
  if (action === 'timeout' && target.moderatable === false) {
    throw new ModerationValidationError('対象ユーザーをタイムアウトできません');
  }
  if (action === 'kick' && target.kickable === false) {
    throw new ModerationValidationError('対象ユーザーをKickできません');
  }
  if (action === 'ban' && target.bannable === false) {
    throw new ModerationValidationError('対象ユーザーをBANできません');
  }
}

function permissionForAction(action: ModerationAction): bigint | null {
  if (action === 'timeout') return MODERATE_MEMBERS_PERMISSION;
  if (action === 'kick') return KICK_MEMBERS_PERMISSION;
  if (action === 'ban') return BAN_MEMBERS_PERMISSION;
  return null;
}

async function notifyTarget(
  context: ModerationRuntimeContext,
  user: ModerationUser,
  moderationCase: ModerationCaseRecord,
): Promise<void> {
  try {
    await user.send({
      embeds: [buildModerationCaseEmbed(moderationCase, { targetNotification: true })],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    context.logger.info(
      { err: error, caseNumber: moderationCase.caseNumber, targetUserId: user.id },
      '対象ユーザーへのDM通知をスキップしました',
    );
  }
}

async function sendModerationLog(
  context: ModerationRuntimeContext,
  guild: ModerationGuild,
  channelId: string,
  moderationCase: ModerationCaseRecord,
): Promise<void> {
  try {
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isTextBased()) throw new Error('ログチャンネルが見つかりません');
    await channel.send({
      embeds: [buildModerationCaseEmbed(moderationCase)],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    context.logger.warn(
      { err: error, caseNumber: moderationCase.caseNumber, channelId },
      'モデレーションログの送信に失敗しました',
    );
  }
}

function normalizeAction(value: string): ModerationAction {
  if (value === 'warn' || value === 'timeout' || value === 'kick' || value === 'ban') return value;
  throw new ModerationValidationError('指定されたサブコマンドは利用できません');
}

function requiredMember(interaction: ModerationCommandInteraction, name: string): ModerationMember {
  const member = interaction.options.getMember(name);
  if (!member) throw new ModerationValidationError('対象ユーザーがサーバー内に見つかりません');
  return member;
}

function requiredUser(interaction: ModerationCommandInteraction, name: string): ModerationUser {
  const user = interaction.options.getUser(name, true);
  if (!user) throw new ModerationValidationError('対象ユーザーを指定してください');
  return user;
}

function requiredAttachment(
  interaction: ModerationCommandInteraction,
  name: string,
): ModerationCommandAttachment {
  const attachment = interaction.options.getAttachment(name, true);
  if (!attachment) throw new ModerationValidationError('画像を添付してください');
  return attachment;
}

function requiredInteger(interaction: ModerationCommandInteraction, name: string): number {
  const value = interaction.options.getInteger(name, true);
  if (value === null) throw new ModerationValidationError(`${name}を入力してください`);
  return value;
}

async function respond(
  interaction: ModerationCommandInteraction,
  message: string | DiscordEmbedPayload,
  ephemeral: boolean,
): Promise<void> {
  const embed =
    typeof message === 'string'
      ? buildModerationStatusEmbed({
          title: 'Herta Moderation',
          description: message,
          variant: 'info',
        })
      : message;
  const options: ModerationReplyOptions = {
    embeds: [embed],
    allowedMentions: { parse: [] },
    ...(ephemeral ? { flags: EPHEMERAL_FLAG } : {}),
  };
  if (interaction.replied || interaction.deferred) {
    await interaction.followUp(options);
    return;
  }
  await interaction.reply(options);
}

export default moderationPlugin;
