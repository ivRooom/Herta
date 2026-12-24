import { PrismaClient } from '@herta/db';
import { autoResponseManifest } from '@herta/plugin-auto-response/manifest';
import { dailyContentManifest } from '@herta/plugin-daily-content/manifest';
import { lfgManifest } from '@herta/plugin-lfg/manifest';
import { moderationManifest } from '@herta/plugin-moderation/manifest';
import { quoteManifest } from '@herta/plugin-quote/manifest';
import { teamSplitManifest } from '@herta/plugin-team-split/manifest';
import { xEmbedManifest } from '@herta/plugin-x-embed/manifest';
export { xEmbedManifest } from '@herta/plugin-x-embed/manifest';
import { senryuDetectionManifest } from '@herta/plugin-senryu-detection/manifest';
export { senryuDetectionManifest } from '@herta/plugin-senryu-detection/manifest';
import { ticketsManifest } from './manifests/tickets.js';
export { ticketsManifest } from './manifests/tickets.js';
import type { PluginManifest } from '@herta/shared';
import { achievementsManifest } from './manifests/achievements.js';
import { activityLogManifest } from './manifests/activity-log.js';
import { activityRulesManifest } from './manifests/activity-rules.js';
import { afkManifest } from './manifests/afk.js';
import { aiManifest } from './manifests/ai.js';
import { birthdayRoleManifest } from './manifests/birthday-role.js';
import { channelPolicyManifest } from './manifests/channel-policy.js';
import { communityProfileManifest } from './manifests/community-profile.js';
import { communityChallengeManifest } from './manifests/community-challenge.js';
import { eventRsvpManifest } from './manifests/event-rsvp.js';
import { giveawayManifest } from './manifests/giveaway.js';
import { fortuneManifest } from './manifests/fortune.js';
import { gameAccountsManifest } from './manifests/game-accounts.js';
import { hoyolabManifest } from './manifests/hoyolab.js';
export { hoyolabManifest } from './manifests/hoyolab.js';
import { questBoardManifest } from './manifests/quest-board.js';
import { dailyBonusManifest } from './manifests/daily-bonus.js';
export { dailyBonusManifest } from './manifests/daily-bonus.js';
import { dailyQuizManifest } from './manifests/daily-quiz.js';
export { dailyQuizManifest } from './manifests/daily-quiz.js';
import { decoGachaManifest } from './manifests/deco-gacha.js';
export { decoGachaManifest } from './manifests/deco-gacha.js';
import { mbtiManifest } from './manifests/mbti.js';
import { memberApplicationsManifest } from './manifests/member-applications.js';
export { memberApplicationsManifest } from './manifests/member-applications.js';
import { miniGamesManifest } from './manifests/mini-games.js';
import { minecraftStatusManifest } from './manifests/minecraft-status.js';
import { musicManifest } from './manifests/music.js';
export { musicManifest } from './manifests/music.js';
import { onboardingManifest } from './manifests/onboarding.js';
import { pollManifest } from './manifests/poll.js';
import { reminderManifest } from './manifests/reminder.js';
import { roleManagerManifest } from './manifests/role-manager.js';
import { suggestionManifest } from './manifests/suggestion.js';
import { serverStatsManifest } from './manifests/server-stats.js';
import { submissionReviewManifest } from './manifests/submission-review.js';
import { valorantManifest } from './manifests/valorant.js';
import { vcRecapManifest } from './manifests/vc-recap.js';
import { xpLevelManifest } from './manifests/xp-level.js';

export { achievementsManifest } from './manifests/achievements.js';
export { activityLogManifest } from './manifests/activity-log.js';
export { activityRulesManifest } from './manifests/activity-rules.js';
export { afkManifest } from './manifests/afk.js';
export { aiManifest } from './manifests/ai.js';
export { birthdayRoleManifest } from './manifests/birthday-role.js';
export { channelPolicyManifest } from './manifests/channel-policy.js';
export { communityProfileManifest } from './manifests/community-profile.js';
export { communityChallengeManifest } from './manifests/community-challenge.js';
export { eventRsvpManifest } from './manifests/event-rsvp.js';
export { giveawayManifest } from './manifests/giveaway.js';
export { fortuneManifest } from './manifests/fortune.js';
export { gameAccountsManifest } from './manifests/game-accounts.js';
export { questBoardManifest } from './manifests/quest-board.js';
export { mbtiManifest, MBTI_TYPE_KEYS, mbtiRoleConfigKey } from './manifests/mbti.js';
export { miniGamesManifest } from './manifests/mini-games.js';
export { minecraftStatusManifest } from './manifests/minecraft-status.js';
export { onboardingManifest } from './manifests/onboarding.js';
export { pollManifest } from './manifests/poll.js';
export { reminderManifest } from './manifests/reminder.js';
export { roleManagerManifest } from './manifests/role-manager.js';
export { suggestionManifest } from './manifests/suggestion.js';
export {
  valorantManifest,
  VALORANT_REGIONS,
  VALORANT_AGENTS,
  VALORANT_AGENT_ROLES,
  valorantRoleForAgentId,
  defaultValorantAgents,
  legacyValorantAgents,
  type ValorantRegion,
  type ValorantAgent,
  type ValorantAgentRole,
} from './manifests/valorant.js';
export { serverStatsManifest } from './manifests/server-stats.js';
export { submissionReviewManifest } from './manifests/submission-review.js';
export { vcRecapManifest } from './manifests/vc-recap.js';
export { xpLevelManifest } from './manifests/xp-level.js';

type DiscordPickerWidget = 'discord-channel' | 'discord-role' | 'discord-user' | 'discord-emoji';

const DISCORD_ENTITY_FIELDS: Array<{ pattern: RegExp; widget: DiscordPickerWidget }> = [
  { pattern: /channelIds?$/i, widget: 'discord-channel' },
  { pattern: /roleIds?$/i, widget: 'discord-role' },
  { pattern: /userIds?$/i, widget: 'discord-user' },
  { pattern: /emojiIds?$/i, widget: 'discord-emoji' },
];

/**
 * 公式PluginのSnowflake設定は、Manifest側でUI metadataを明示し忘れても
 * Config Studioでは生ID入力へ退行させずDiscord Entity Pickerへ正規化する。
 * 明示済みのx-herta-uiは常に優先し、Message Target配下は親Widgetへ委譲する。
 */
function applyDiscordPickerMetadata(schema: unknown, insideMessageTarget = false): unknown {
  if (!isRecord(schema)) return schema;

  const ui = isRecord(schema['x-herta-ui']) ? schema['x-herta-ui'] : undefined;
  const messageTarget = insideMessageTarget || ui?.widget === 'discord-message-target';
  const normalized: Record<string, unknown> = { ...schema };

  if (isRecord(schema.properties)) {
    normalized.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, property]) => {
        if (!isRecord(property)) return [key, property];

        const expected = DISCORD_ENTITY_FIELDS.find(({ pattern }) => pattern.test(key));
        const propertyUi = isRecord(property['x-herta-ui']) ? property['x-herta-ui'] : undefined;
        const shouldInfer =
          expected && !propertyUi?.widget && !(messageTarget && /^channelId$/i.test(key));
        const withPicker = shouldInfer
          ? {
              ...property,
              'x-herta-ui': {
                ...(propertyUi ?? {}),
                widget: expected.widget,
              },
            }
          : property;

        return [key, applyDiscordPickerMetadata(withPicker, messageTarget)];
      }),
    );
  }

  if (schema.items !== undefined) {
    normalized.items = Array.isArray(schema.items)
      ? schema.items.map((item) => applyDiscordPickerMetadata(item, messageTarget))
      : applyDiscordPickerMetadata(schema.items, messageTarget);
  }

  for (const keyword of ['oneOf', 'anyOf', 'allOf'] as const) {
    const branches = schema[keyword];
    if (Array.isArray(branches)) {
      normalized[keyword] = branches.map((branch) =>
        applyDiscordPickerMetadata(branch, messageTarget),
      );
    }
  }

  for (const keyword of ['if', 'then', 'else'] as const) {
    if (schema[keyword] !== undefined) {
      normalized[keyword] = applyDiscordPickerMetadata(schema[keyword], messageTarget);
    }
  }

  return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const rawPluginManifests: PluginManifest[] = [
  achievementsManifest,
  activityLogManifest,
  activityRulesManifest,
  afkManifest,
  aiManifest,
  autoResponseManifest,
  birthdayRoleManifest,
  channelPolicyManifest,
  communityProfileManifest,
  communityChallengeManifest,
  dailyContentManifest,
  eventRsvpManifest,
  giveawayManifest,
  lfgManifest,
  mbtiManifest,
  fortuneManifest,
  gameAccountsManifest,
  hoyolabManifest,
  questBoardManifest,
  dailyBonusManifest,
  dailyQuizManifest,
  decoGachaManifest,
  memberApplicationsManifest,
  miniGamesManifest,
  minecraftStatusManifest,
  moderationManifest,
  musicManifest,
  onboardingManifest,
  pollManifest,
  reminderManifest,
  quoteManifest,
  roleManagerManifest,
  suggestionManifest,
  senryuDetectionManifest,
  serverStatsManifest,
  submissionReviewManifest,
  teamSplitManifest,
  ticketsManifest,
  valorantManifest,
  vcRecapManifest,
  xEmbedManifest,
  xpLevelManifest,
];

const pluginManifests: PluginManifest[] = rawPluginManifests.map((manifest) => ({
  ...manifest,
  configSchema: applyDiscordPickerMetadata(manifest.configSchema) as PluginManifest['configSchema'],
}));

const pluginManifestMap = new Map(pluginManifests.map((manifest) => [manifest.id, manifest]));

export function getPluginManifest(id: string): PluginManifest | undefined {
  return pluginManifestMap.get(id);
}

export function getAllPluginManifests(): PluginManifest[] {
  return [...pluginManifests];
}

export interface EnabledPlugin {
  manifest: PluginManifest;
  config: Record<string, unknown>;
  configVersion: number;
}

/**
 * Runtimeでも永続configのbackground source discriminatorを保持する。
 * Asset Libraryとlegacy customはBot側で明示的に分岐し、意味を潰さない。
 */
export function normalizeRuntimePluginConfig(
  _pluginId: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  return config;
}

/**
 * Guildで有効な公式Pluginと検証済み設定を返す。
 * RuntimeはDB内のコードやpackage名を評価せず、静的Registryだけから実装を解決する。
 */
export async function getEnabledPlugins(
  prisma: PrismaClient,
  guildId: string,
): Promise<EnabledPlugin[]> {
  const rows = await prisma.guildPlugin.findMany({
    where: { guildId, enabled: true },
    include: { plugin: true },
  });

  return rows.flatMap((row: (typeof rows)[number]) => {
    const manifest = getPluginManifest(row.pluginId);
    if (!manifest) return [];

    const config = isRecord(row.config) ? row.config : {};
    return [
      {
        manifest,
        config: normalizeRuntimePluginConfig(row.pluginId, config),
        configVersion: row.configVersion,
      },
    ];
  });
}
