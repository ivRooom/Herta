import { createHmac, timingSafeEqual } from 'node:crypto';
import { readRequestBodyBytes } from './bounded-request-body.ts';
export const COMMUNITY_GAME_STATS_PATH = '/api/ivrm/community-game-stats/read';
export const COMMUNITY_GAME_STATS_PURPOSE = 'herta-community-game-stats-read-v1';
/**
 * The games list is the guild-wide breakdown Studio already
 * renders: the top 25 by total seconds (the cap of
 * getCommunityGameBreakdown in @herta/db). Only the user
 * ranking paginates, via limit/offset.
 */
export const COMMUNITY_GAME_STATS_GAMES_LIMIT = 25;
export type CommunityGameStatsMode = 'overview' | 'user' | 'game' | 'channel';
/**
 * Contract version negotiated by the signed request body:
 * 1 (or absent) returns exactly the v1 response; 2 adds the
 * `activity` section built from community_activity_daily;
 * 3 adds the `insights` sections and the `game` mode, all
 * built from community_game_activity_daily; 4 adds the
 * overview `channels` section (per-channel breakdowns from
 * community_activity_channel_daily plus the
 * message_char_units view) and `messageCharUnits` on the
 * user activity; 5 unifies games across localized /
 * client-specific activity names (S7): game-bearing
 * sections carry a unified `key` and `applicationId`
 * alongside the display name, and the game mode also
 * accepts `gameApplicationId` / `gameKey` selectors;
 * 6 adds the overview `leaderboards` section (S9): member
 * rankings by distinct unified games played (gameCount),
 * by distinct play days (playDays) and by absolute growth
 * against the previous period (growth), all aggregated
 * from community_game_activity_daily; 7 adds the overview
 * `weeklyChampions` section (S10): the raw per-week leader
 * candidates the relay counts weekly titles from, and the
 * `channel` mode: one channel's member ranking from
 * community_activity_channel_daily, selected by
 * `channelId` / `channelMetric` exactly like the game mode
 * selects one game; 8 returns the v7 responses with
 * `iconUrl` added to every game identity (games, matrix
 * games, momentum, user games, game detail): the Discord
 * CDN icon of the game's representative application,
 * resolved on the supply side and null whenever it cannot
 * be resolved (#1095); 9 returns the v8 responses with an
 * `onlineRanking` added to the overview activity section:
 * members ranked by `online_seconds` over the range,
 * paginated like the voice and message rankings (#1107);
 * 10 returns the v9 responses with a top-level
 * `memberProfiles` section added to every mode: the Discord
 * profiles (display name / avatar) of the discordUserIds
 * appearing in the response, read from the
 * community_member_profiles snapshot the bot maintains
 * (#1111); 11 returns the v10 responses with an
 * `hourSeconds` array (24 entries, JST hour of day) added
 * to the user mode's insights, read from the
 * community_game_activity_hourly_daily rollup the bot
 * accumulates alongside the daily one (#1139). The hourly
 * rollup only exists from the day the collecting bot
 * landed, so older ranges answer with zeroes.
 * 12 returns the v11 responses with three user insights
 * additions and one overview insights addition (#1144):
 * `voiceWeekdaySeconds` (7 entries, Monday first) read
 * from the community_activity_daily voice_seconds rows —
 * recorded since 2026-08-20, so every range answers;
 * `weekdayHourSeconds` (7 arrays of 24 entries, Monday
 * first, JST hour of day) — the weekday × hour cross-tab
 * of play seconds, derived from the same hourly rollup
 * as `hourSeconds`, so it only exists from 2026-12-14
 * onward and earlier ranges answer with zeroes; and
 * `voiceHourSeconds` (24 entries, JST hour of day) read
 * from the community_voice_activity_hourly_daily rollup
 * the bot accumulates alongside the voice daily rows —
 * that rollup only exists from the day the collecting
 * bot landed, so earlier ranges answer with zeroes. The
 * overview insights gain the guild-wide
 * `weekdayHourSeconds` on the same terms; its population
 * (the hourly rollup, 2026-12-14 onward) deliberately
 * differs from the daily-based overview `weekdaySeconds`
 * (all recorded history) and the two must not be
 * conflated.
 * Signing is unchanged across versions
 * (the v1 purpose string stays the key-derivation domain
 * separator).
 */
export type CommunityGameStatsVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
export interface CommunityGameStatsInput {
  guildId: string;
  from: string;
  to: string;
  limit: number;
  offset: number;
  mode: CommunityGameStatsMode;
  discordUserId: string | null;
  gameName: string | null;
  gameApplicationId: string | null;
  gameKey: string | null;
  channelId: string | null;
  channelMetric: CommunityChannelMetric | null;
  version: CommunityGameStatsVersion;
}
/**
 * The v3 overview matrix covers the period's top 15 games
 * (V2: the long tail of one-player games is served by the
 * game mode instead), and momentum looks at the trailing
 * 7 days of the requested range.
 */
export const COMMUNITY_GAME_STATS_MATRIX_GAMES_LIMIT = 15;
export const COMMUNITY_GAME_STATS_MOMENTUM_WINDOW_DAYS = 7;
export interface CommunityGameStatItem {
  name: string;
  totalSeconds: number;
  playerCount: number;
}
export interface CommunityGameRankingItem {
  discordUserId: string;
  totalSeconds: number;
  topGameName: string;
}
export interface CommunityUserGameItem {
  name: string;
  totalSeconds: number;
}
/**
 * Activity metrics supplied by the v2 `activity` section, read
 * from community_activity_daily (metric / value rows). Only
 * these three metrics are part of the contract: reactions are
 * accumulated too sparsely to rank by, and no other metric may
 * leak into the response. `messages` counts only the messages
 * the Activity Rules counted (cooldown-filtered), never the
 * guild's raw message total; `voice_seconds` is stay time in
 * countable voice channels; `online_seconds` is a reference
 * total (presence time inflates while merely online).
 */
export const COMMUNITY_ACTIVITY_METRICS = ['voice_seconds', 'messages', 'online_seconds'] as const;
export type CommunityActivityMetric = (typeof COMMUNITY_ACTIVITY_METRICS)[number];
export interface CommunityActivityTotals {
  voiceSeconds: number;
  messageCount: number;
  onlineSeconds: number;
  voiceMemberCount: number;
  messageMemberCount: number;
}
export interface CommunityActivityVoiceRankingItem {
  discordUserId: string;
  totalSeconds: number;
}
export interface CommunityActivityMessageRankingItem {
  discordUserId: string;
  totalCount: number;
}
/**
 * v9 overview activity addition (#1107): the online_seconds
 * ranking. `online_seconds` stays a reference total
 * (presence time inflates while merely online) — v9 ranks
 * it only because the consumer asked for the breakdown;
 * the item shape matches the voice ranking exactly.
 */
export interface CommunityActivityOnlineRankingItem {
  discordUserId: string;
  totalSeconds: number;
}
export interface CommunityActivityUserTotals {
  voiceSeconds: number;
  messageCount: number;
  onlineSeconds: number;
}
const date = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
/**
 * SUM over the BigInt `value` column crosses the wire as a
 * bigint (or a numeric string, depending on the driver path).
 * Only exact, non-negative, safe integers are accepted; a
 * fractional or overflowing aggregate is a bug, not data to
 * forward.
 */
export function toCommunityGameSeconds(value: unknown): number {
  if (typeof value === 'bigint') {
    if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new Error('InvalidCommunityGameSeconds');
    return Number(value);
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new Error('InvalidCommunityGameSeconds');
}
function gameName(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128)
    throw new Error('InvalidCommunityGameName');
  return value;
}
/**
 * Explicit projections: only the columns the stats queries
 * selected, re-validated field by field. The daily table holds
 * no play content (no Rich Presence details/state), and these
 * projections keep it that way even if a query ever grows — a
 * row carrying extra keys is a bug, not data to forward.
 */
export function projectCommunityGameStatRow(row: {
  name: unknown;
  totalSeconds: unknown;
  playerCount: unknown;
}): CommunityGameStatItem {
  if (
    typeof row.playerCount !== 'number' ||
    !Number.isSafeInteger(row.playerCount) ||
    row.playerCount < 0
  )
    throw new Error('InvalidCommunityGamePlayerCount');
  return {
    name: gameName(row.name),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
    playerCount: row.playerCount,
  };
}
export function projectCommunityGameRankingRow(row: {
  discordUserId: unknown;
  totalSeconds: unknown;
  topGameName: unknown;
}): CommunityGameRankingItem {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return {
    discordUserId: row.discordUserId,
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
    topGameName: gameName(row.topGameName),
  };
}
export function projectCommunityUserGameRow(row: {
  name: unknown;
  totalSeconds: unknown;
}): CommunityUserGameItem {
  return {
    name: gameName(row.name),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
function activityUserId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{17,20}$/.test(value))
    throw new Error('InvalidCommunityActivityUser');
  return value;
}
function activityMemberCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('InvalidCommunityActivityMemberCount');
  return value;
}
/**
 * Activity projections follow the game-side rule: only the
 * selected columns, re-validated field by field. Aggregates
 * cross the wire through toCommunityGameSeconds, so a Decimal
 * leaking from an uncast SUM(value) throws here instead of
 * being forwarded (#1004).
 */
export function projectCommunityActivityVoiceRankingRow(row: {
  discordUserId: unknown;
  totalSeconds: unknown;
}): CommunityActivityVoiceRankingItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
export function projectCommunityActivityMessageRankingRow(row: {
  discordUserId: unknown;
  totalCount: unknown;
}): CommunityActivityMessageRankingItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalCount: toCommunityGameSeconds(row.totalCount),
  };
}
export function projectCommunityActivityOnlineRankingRow(row: {
  discordUserId: unknown;
  totalSeconds: unknown;
}): CommunityActivityOnlineRankingItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
/**
 * v10 memberProfiles (#1111): the Discord profile of one
 * member, projected from the community_member_profiles
 * snapshot the bot maintains. `displayName` prefers the
 * guild nickname, then the global name, then the username,
 * and is null when none of them is known; `avatarUrl` is
 * the Discord CDN avatar at size 64 and null when the user
 * has no avatar hash. The snapshot deliberately survives
 * guild leaves (it is not the membership snapshot), so a
 * profile can exist for a member who already left.
 */
export interface CommunityMemberProfile {
  discordUserId: string;
  displayName: string | null;
  avatarUrl: string | null;
}
export interface CommunityMemberProfileSnapshotRow {
  discordUserId: unknown;
  username: unknown;
  globalName: unknown;
  nickname: unknown;
  avatarHash: unknown;
}
function profileName(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error('InvalidCommunityMemberProfileName');
  const trimmed = value.trim();
  return trimmed === '' ? null : value;
}
export function projectCommunityMemberProfileRow(
  row: CommunityMemberProfileSnapshotRow,
): CommunityMemberProfile {
  const discordUserId = activityUserId(row.discordUserId);
  const displayName =
    profileName(row.nickname) ?? profileName(row.globalName) ?? profileName(row.username);
  let avatarUrl: string | null = null;
  if (row.avatarHash !== null && row.avatarHash !== undefined) {
    if (typeof row.avatarHash !== 'string' || row.avatarHash.trim() === '')
      throw new Error('InvalidCommunityMemberProfileAvatar');
    avatarUrl = `https://cdn.discordapp.com/avatars/${discordUserId}/${row.avatarHash}.png?size=64`;
  }
  return { discordUserId, displayName, avatarUrl };
}
/**
 * Collects every discordUserId appearing anywhere in a
 * response payload (rankings, viewers, matrix members,
 * weekly champions, ...), deduplicated in first-seen
 * order. The v10 route scans the built payload instead of
 * enumerating each section, so sections added later are
 * covered automatically.
 */
export function collectCommunityDiscordUserIds(payload: unknown): string[] {
  const seen = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (key === 'discordUserId' && typeof entry === 'string' && /^\d{17,20}$/.test(entry))
          seen.add(entry);
        else visit(entry);
      }
    }
  };
  visit(payload);
  return [...seen];
}
/**
 * Builds the v10 `memberProfiles` section: one profile per
 * discordUserId appearing in the payload, in payload order,
 * carrying only the ids the snapshot actually has (ids
 * without a snapshot row are omitted entirely, per the
 * contract). Rows that fail projection are skipped so one
 * corrupt snapshot row cannot take the section down.
 */
export function buildCommunityMemberProfiles(
  payload: unknown,
  rows: readonly CommunityMemberProfileSnapshotRow[],
): CommunityMemberProfile[] {
  const byId = new Map<string, CommunityMemberProfile>();
  for (const row of rows) {
    try {
      const profile = projectCommunityMemberProfileRow(row);
      if (!byId.has(profile.discordUserId)) byId.set(profile.discordUserId, profile);
    } catch {
      continue;
    }
  }
  return collectCommunityDiscordUserIds(payload)
    .map((id) => byId.get(id))
    .filter((profile): profile is CommunityMemberProfile => profile !== undefined);
}
function activityMetricTotals(
  rows: Array<{ metric: unknown; total: unknown }>,
): Record<CommunityActivityMetric, number> {
  const totals: Record<CommunityActivityMetric, number> = {
    voice_seconds: 0,
    messages: 0,
    online_seconds: 0,
  };
  const seen = new Set<CommunityActivityMetric>();
  for (const row of rows) {
    if (
      typeof row.metric !== 'string' ||
      !(COMMUNITY_ACTIVITY_METRICS as readonly string[]).includes(row.metric)
    )
      throw new Error('InvalidCommunityActivityMetric');
    const metric = row.metric as CommunityActivityMetric;
    if (seen.has(metric)) throw new Error('InvalidCommunityActivityMetric');
    seen.add(metric);
    totals[metric] = toCommunityGameSeconds(row.total);
  }
  return totals;
}
export function projectCommunityActivityTotals(
  rows: Array<{ metric: unknown; total: unknown; memberCount: unknown }>,
): CommunityActivityTotals {
  const totals = activityMetricTotals(rows);
  const memberCounts: Record<CommunityActivityMetric, number> = {
    voice_seconds: 0,
    messages: 0,
    online_seconds: 0,
  };
  for (const row of rows)
    memberCounts[row.metric as CommunityActivityMetric] = activityMemberCount(row.memberCount);
  return {
    voiceSeconds: totals.voice_seconds,
    messageCount: totals.messages,
    onlineSeconds: totals.online_seconds,
    voiceMemberCount: memberCounts.voice_seconds,
    messageMemberCount: memberCounts.messages,
  };
}
export function projectCommunityActivityUserTotals(
  rows: Array<{ metric: unknown; total: unknown }>,
): CommunityActivityUserTotals {
  const totals = activityMetricTotals(rows);
  return {
    voiceSeconds: totals.voice_seconds,
    messageCount: totals.messages,
    onlineSeconds: totals.online_seconds,
  };
}
/**
 * v4 channels shapes (S6, #1054). The per-channel breakdowns
 * come from community_activity_channel_daily, which only
 * holds rows for channels where activity actually happened
 * and only since the guild's channel recording started
 * (recordedFrom) — so channel totals never add up to the
 * activity totals, which reach further back. The lists are
 * capped like the games list (and like
 * getCommunityChannelBreakdown in @herta/db): the guild has
 * a handful of active channels, so 25 is headroom, not a
 * paging surface.
 *
 * `message_char_units` is the bot's character-points metric:
 * one unit per half-width (ASCII) character and two per
 * full-width character, excluding URLs, emoji and
 * whitespace; points are units / 2. The wire carries raw
 * integer units only — the points conversion is a display
 * concern, exactly like seconds.
 */
export const COMMUNITY_CHANNEL_BREAKDOWN_LIMIT = 25;
export interface CommunityChannelVoiceItem {
  channelId: string;
  name: string | null;
  totalSeconds: number;
  memberCount: number;
}
export interface CommunityChannelMessageItem {
  channelId: string;
  name: string | null;
  totalCount: number;
  memberCount: number;
}
export interface CommunityCharUnitsRankingItem {
  discordUserId: string;
  totalUnits: number;
}
export interface CommunityCharUnits {
  totalUnits: number;
  memberCount: number;
  ranking: {
    items: CommunityCharUnitsRankingItem[];
    pagination: { limit: number; offset: number; total: number; hasNext: boolean };
  };
}
export interface CommunityChannelsOverview {
  recordedFrom: string | null;
  voiceChannels: CommunityChannelVoiceItem[];
  messageChannels: CommunityChannelMessageItem[];
  charUnits: CommunityCharUnits;
}
export interface CommunityActivityUserTotalsV4 extends CommunityActivityUserTotals {
  messageCharUnits: number;
}
function channelId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{17,20}$/.test(value))
    throw new Error('InvalidCommunityChannelId');
  return value;
}
function channelMemberCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('InvalidCommunityChannelMemberCount');
  return value;
}
/**
 * Channel projections follow the same rule as the game and
 * activity ones: only the selected columns, re-validated
 * field by field, aggregates through toCommunityGameSeconds
 * so an uncast SUM throws here (#1004). The name is NOT part
 * of the SQL projection — channel names live only in
 * Discord, are resolved separately by the route, and attach
 * through projectCommunityChannelName.
 */
export function projectCommunityChannelVoiceRow(row: {
  channelId: unknown;
  totalSeconds: unknown;
  memberCount: unknown;
}): Omit<CommunityChannelVoiceItem, 'name'> {
  return {
    channelId: channelId(row.channelId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
    memberCount: channelMemberCount(row.memberCount),
  };
}
export function projectCommunityChannelMessageRow(row: {
  channelId: unknown;
  totalCount: unknown;
  memberCount: unknown;
}): Omit<CommunityChannelMessageItem, 'name'> {
  return {
    channelId: channelId(row.channelId),
    totalCount: toCommunityGameSeconds(row.totalCount),
    memberCount: channelMemberCount(row.memberCount),
  };
}
/**
 * A resolved channel name, attached after the guild-options
 * lookup. Anything that is not a plausible current name
 * (missing channel, empty or over-long value) degrades to
 * null instead of failing the section: the display falls
 * back to an id-derived label, and a name is never invented.
 */
export function projectCommunityChannelName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > 100) return null;
  return trimmed;
}
/**
 * The channel-name lookup source (#1106). The bot's guild
 * options carry two channel lists: `channels` is the legacy
 * list and only ever holds text / announcement channels, so
 * the voice, forum and thread channels the channel
 * breakdowns and the channel mode do report never resolve
 * through it. `messageTargets` is the full list (text,
 * announcement, forum, thread, voice). Resolution prefers
 * messageTargets and falls back to channels alone for bot
 * responses that predate the field; an id present in both
 * takes the messageTargets name. Anything unresolved stays
 * null — fail-soft, exactly like projectCommunityChannelName
 * — and the read carrying it never fails over a name.
 */
export interface CommunityChannelNameOptions {
  channels?: ReadonlyArray<{ id: string; name: string }> | null;
  messageTargets?: ReadonlyArray<{ id: string; name: string }> | null;
}
export function buildCommunityChannelNameMap(
  options: CommunityChannelNameOptions | null | undefined,
): Map<string, string> {
  const nameById = new Map<string, string>();
  for (const channel of options?.channels ?? []) nameById.set(channel.id, channel.name);
  for (const channel of options?.messageTargets ?? []) nameById.set(channel.id, channel.name);
  return nameById;
}
export function resolveCommunityChannelName(
  options: CommunityChannelNameOptions | null | undefined,
  channelId: string,
): string | null {
  return projectCommunityChannelName(buildCommunityChannelNameMap(options).get(channelId));
}
export function projectCommunityCharUnitsRankingRow(row: {
  discordUserId: unknown;
  totalUnits: unknown;
}): CommunityCharUnitsRankingItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalUnits: toCommunityGameSeconds(row.totalUnits),
  };
}
export function projectCommunityCharUnitsTotalsRow(row: {
  totalUnits: unknown;
  memberCount: unknown;
}): { totalUnits: number; memberCount: number } {
  return {
    totalUnits: toCommunityGameSeconds(row.totalUnits),
    memberCount: channelMemberCount(row.memberCount),
  };
}
const COMMUNITY_ACTIVITY_USER_METRICS_V4 = [
  ...COMMUNITY_ACTIVITY_METRICS,
  'message_char_units',
] as const;
/**
 * The v4 user activity adds message_char_units to the three
 * v2 metrics. It is a separate projection (not a widened
 * v2 one) so the v2/v3 shape stays pinned: a char-units row
 * in a v2 read, or an unknown metric in a v4 read, throws.
 */
export function projectCommunityActivityUserTotalsV4(
  rows: Array<{ metric: unknown; total: unknown }>,
): CommunityActivityUserTotalsV4 {
  const totals: Record<(typeof COMMUNITY_ACTIVITY_USER_METRICS_V4)[number], number> = {
    voice_seconds: 0,
    messages: 0,
    online_seconds: 0,
    message_char_units: 0,
  };
  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.metric !== 'string' ||
      !(COMMUNITY_ACTIVITY_USER_METRICS_V4 as readonly string[]).includes(row.metric)
    )
      throw new Error('InvalidCommunityActivityMetric');
    const metric = row.metric as (typeof COMMUNITY_ACTIVITY_USER_METRICS_V4)[number];
    if (seen.has(metric)) throw new Error('InvalidCommunityActivityMetric');
    seen.add(metric);
    totals[metric] = toCommunityGameSeconds(row.total);
  }
  return {
    voiceSeconds: totals.voice_seconds,
    messageCount: totals.messages,
    onlineSeconds: totals.online_seconds,
    messageCharUnits: totals.message_char_units,
  };
}
/**
 * v3 insights shapes (S5, #1041), all aggregated from
 * community_game_activity_daily. Weekday arrays are Monday
 * first (ISO day of week 1..7 mapped to indexes 0..6).
 */
export interface CommunityInsightsOverviewTotals {
  totalSeconds: number;
  playerCount: number;
}
export interface CommunityMatrixMember {
  discordUserId: string;
  secondsByGame: number[];
}
export interface CommunityGameMomentumItem {
  name: string;
  recentSeconds: number;
  newPlayerCount: number;
}
export interface CommunityInsightsOverview {
  totals: CommunityInsightsOverviewTotals;
  matrix: { games: string[]; members: CommunityMatrixMember[] };
  weekdaySeconds: number[];
  momentum: CommunityGameMomentumItem[];
}
export interface CommunityGameDailyPoint {
  date: string;
  totalSeconds: number;
}
export interface CommunityInsightsUser {
  playDays: number;
  longestStreakDays: number;
  currentStreakDays: number;
  lastPlayDate: string | null;
  dailySeries: CommunityGameDailyPoint[];
  weekdaySeconds: number[];
}
/**
 * v11 user insights (#1139): the v3 user insights plus the
 * play seconds per JST hour of day (24 entries, index =
 * hour), read from community_game_activity_hourly_daily.
 * Only version 11 user responses carry the field; v10 and
 * below keep the exact v3 shape.
 */
export interface CommunityInsightsUserV11 extends CommunityInsightsUser {
  hourSeconds: number[];
}
/**
 * v12 user insights (#1144): the v11 user insights plus
 * the voice and cross-tab distributions. Only version 12
 * user responses carry the fields; v11 and below keep the
 * exact earlier shapes.
 * - `voiceWeekdaySeconds`: the user's voice seconds per
 *   weekday (Monday first), read from the
 *   community_activity_daily voice_seconds rows, which
 *   exist for all recorded history (since 2026-08-20).
 * - `weekdayHourSeconds`: the user's play seconds per
 *   weekday × JST hour (7 Monday-first rows of 24),
 *   derived from community_game_activity_hourly_daily —
 *   the same rollup as `hourSeconds`, so it only exists
 *   from 2026-12-14 onward; its row sums equal
 *   `hourSeconds` over collected ranges, never the
 *   daily-based `weekdaySeconds`.
 * - `voiceHourSeconds`: the user's voice seconds per JST
 *   hour of day (24 entries), read from the
 *   community_voice_activity_hourly_daily rollup the bot
 *   accumulates alongside the voice daily rows. The
 *   rollup only exists from the day the collecting bot
 *   landed, so earlier ranges answer with zeroes.
 */
export interface CommunityInsightsUserV12 extends CommunityInsightsUserV11 {
  voiceWeekdaySeconds: number[];
  weekdayHourSeconds: number[][];
  voiceHourSeconds: number[];
}
export interface CommunityGameDetail {
  name: string;
  totalSeconds: number;
  playerCount: number;
  firstPlayDate: string | null;
  lastPlayDate: string | null;
}
export interface CommunityGamePlayerItem {
  discordUserId: string;
  totalSeconds: number;
}
export interface CommunityGameViewer {
  discordUserId: string;
  rank: number | null;
  totalSeconds: number;
}
/**
 * A DATE column crosses the wire as a Date at UTC midnight
 * (or an ISO date string); the earliest-date formatter
 * already validates both, and a daily row may never carry a
 * null date.
 */
export function toCommunityGameDateString(value: unknown): string {
  const formatted = formatCommunityGameEarliestDate(value);
  if (formatted === null) throw new Error('InvalidCommunityGameDate');
  return formatted;
}
export function projectCommunityInsightsTotalsRow(row: {
  totalSeconds: unknown;
  playerCount: unknown;
}): CommunityInsightsOverviewTotals {
  if (
    typeof row.playerCount !== 'number' ||
    !Number.isSafeInteger(row.playerCount) ||
    row.playerCount < 0
  )
    throw new Error('InvalidCommunityGamePlayerCount');
  return {
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
    playerCount: row.playerCount,
  };
}
export function projectCommunityTopGameRow(row: { name: unknown }): string {
  return gameName(row.name);
}
export function projectCommunityMatrixMemberRow(row: { discordUserId: unknown }): {
  discordUserId: string;
} {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return { discordUserId: row.discordUserId };
}
export function projectCommunityMatrixCellRow(row: {
  discordUserId: unknown;
  name: unknown;
  totalSeconds: unknown;
}): CommunityMatrixCell {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return {
    discordUserId: row.discordUserId,
    name: gameName(row.name),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
export interface CommunityMatrixCell {
  discordUserId: string;
  name: string;
  totalSeconds: number;
}
/**
 * Assembles the matrix body: one row per member (in the
 * order the member query returned, period total descending),
 * with seconds aligned to the games array and zero where the
 * member never played that game in the period. Cells for
 * games outside the list or members outside the list are a
 * query bug and are dropped rather than widening the shape.
 */
export function buildCommunityMatrix(
  games: string[],
  members: Array<{ discordUserId: string }>,
  cells: CommunityMatrixCell[],
): CommunityMatrixMember[] {
  const gameIndex = new Map(games.map((name, index) => [name, index]));
  const byMember = new Map<string, number[]>(
    members.map((member) => [member.discordUserId, new Array<number>(games.length).fill(0)]),
  );
  for (const cell of cells) {
    const row = byMember.get(cell.discordUserId);
    const index = gameIndex.get(cell.name);
    if (row && index !== undefined) row[index] = cell.totalSeconds;
  }
  return members.map((member) => ({
    discordUserId: member.discordUserId,
    secondsByGame: byMember.get(member.discordUserId) ?? new Array<number>(games.length).fill(0),
  }));
}
export function projectCommunityWeekdaySecondsRow(row: {
  isoDow: unknown;
  totalSeconds: unknown;
}): { isoDow: number; totalSeconds: number } {
  if (
    typeof row.isoDow !== 'number' ||
    !Number.isSafeInteger(row.isoDow) ||
    row.isoDow < 1 ||
    row.isoDow > 7
  )
    throw new Error('InvalidCommunityWeekday');
  return { isoDow: row.isoDow, totalSeconds: toCommunityGameSeconds(row.totalSeconds) };
}
/**
 * Zero-fills the Monday-first weekday array from the grouped
 * rows; a duplicated weekday is a query bug, not data.
 */
export function buildCommunityWeekdaySeconds(
  rows: Array<{ isoDow: number; totalSeconds: number }>,
): number[] {
  const seconds = [0, 0, 0, 0, 0, 0, 0];
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(row.isoDow)) throw new Error('InvalidCommunityWeekday');
    seen.add(row.isoDow);
    seconds[row.isoDow - 1] = row.totalSeconds;
  }
  return seconds;
}
export function projectCommunityHourSecondsRow(row: { hour: unknown; totalSeconds: unknown }): {
  hour: number;
  totalSeconds: number;
} {
  if (
    typeof row.hour !== 'number' ||
    !Number.isSafeInteger(row.hour) ||
    row.hour < 0 ||
    row.hour > 23
  )
    throw new Error('InvalidCommunityHour');
  return { hour: row.hour, totalSeconds: toCommunityGameSeconds(row.totalSeconds) };
}
/**
 * Zero-fills the 24-entry JST hour array from the grouped
 * rows; a duplicated hour is a query bug, not data. The
 * hourly rollup starts empty, so an all-zero answer is the
 * normal shape for ranges before collection began (#1139).
 */
export function buildCommunityHourSeconds(
  rows: Array<{ hour: number; totalSeconds: number }>,
): number[] {
  const seconds = new Array<number>(24).fill(0);
  const seen = new Set<number>();
  for (const row of rows) {
    if (seen.has(row.hour)) throw new Error('InvalidCommunityHour');
    seen.add(row.hour);
    seconds[row.hour] = row.totalSeconds;
  }
  return seconds;
}
export function projectCommunityWeekdayHourSecondsRow(row: {
  isoDow: unknown;
  hour: unknown;
  totalSeconds: unknown;
}): { isoDow: number; hour: number; totalSeconds: number } {
  const weekday = projectCommunityWeekdaySecondsRow(row);
  const hour = projectCommunityHourSecondsRow(row);
  return { isoDow: weekday.isoDow, hour: hour.hour, totalSeconds: weekday.totalSeconds };
}
/**
 * Zero-fills the Monday-first 7×24 weekday × JST hour
 * matrix from the grouped rows; a duplicated (weekday,
 * hour) pair is a query bug, not data. The matrix is
 * derived from the hourly rollup (#1144), so an all-zero
 * answer is the normal shape for ranges before hourly
 * collection began (2026-12-14), exactly like
 * `hourSeconds`.
 */
export function buildCommunityWeekdayHourSeconds(
  rows: Array<{ isoDow: number; hour: number; totalSeconds: number }>,
): number[][] {
  const seconds = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  const seen = new Set<string>();
  for (const row of rows) {
    const key = `${row.isoDow}:${row.hour}`;
    if (seen.has(key)) throw new Error('InvalidCommunityWeekdayHour');
    seen.add(key);
    seconds[row.isoDow - 1][row.hour] = row.totalSeconds;
  }
  return seconds;
}
export function projectCommunityMomentumRecentRow(row: { name: unknown; recentSeconds: unknown }): {
  name: string;
  recentSeconds: number;
} {
  return { name: gameName(row.name), recentSeconds: toCommunityGameSeconds(row.recentSeconds) };
}
export function projectCommunityMomentumNewPlayersRow(row: {
  name: unknown;
  newPlayerCount: unknown;
}): { name: string; newPlayerCount: number } {
  if (
    typeof row.newPlayerCount !== 'number' ||
    !Number.isSafeInteger(row.newPlayerCount) ||
    row.newPlayerCount < 0
  )
    throw new Error('InvalidCommunityGamePlayerCount');
  return { name: gameName(row.name), newPlayerCount: row.newPlayerCount };
}
/**
 * Merges the two momentum queries in top-games order; a game
 * missing from either result zero-fills instead of dropping
 * out of the list.
 */
export function buildCommunityMomentum(
  games: string[],
  recent: Array<{ name: string; recentSeconds: number }>,
  fresh: Array<{ name: string; newPlayerCount: number }>,
): CommunityGameMomentumItem[] {
  const recentByName = new Map(recent.map((row) => [row.name, row.recentSeconds]));
  const freshByName = new Map(fresh.map((row) => [row.name, row.newPlayerCount]));
  return games.map((name) => ({
    name,
    recentSeconds: recentByName.get(name) ?? 0,
    newPlayerCount: freshByName.get(name) ?? 0,
  }));
}
export function projectCommunityGameDailyPointRow(row: {
  date: unknown;
  totalSeconds: unknown;
}): CommunityGameDailyPoint {
  return {
    date: toCommunityGameDateString(row.date),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
/**
 * Streaks over the user's observed play dates (the full
 * history up to the range end, per the S5 design): the
 * longest run of consecutive days, and the run that ends on
 * the most recent play date. Observation gaps break a streak
 * exactly like a day without play does — the board only ever
 * claims what Discord presence observed.
 */
export function summarizeCommunityPlayDates(dates: string[]): {
  longestStreakDays: number;
  currentStreakDays: number;
  lastPlayDate: string | null;
} {
  const unique = [...new Set(dates)].sort();
  for (const day of unique) if (!date(day)) throw new Error('InvalidCommunityGameDate');
  if (unique.length === 0)
    return { longestStreakDays: 0, currentStreakDays: 0, lastPlayDate: null };
  let longest = 1;
  let run = 1;
  for (let index = 1; index < unique.length; index += 1) {
    const previous = Date.parse(`${unique[index - 1]}T00:00:00Z`);
    const current = Date.parse(`${unique[index]}T00:00:00Z`);
    run = current - previous === 86_400_000 ? run + 1 : 1;
    if (run > longest) longest = run;
  }
  return {
    longestStreakDays: longest,
    currentStreakDays: run,
    lastPlayDate: unique[unique.length - 1] as string,
  };
}
export function projectCommunityGameDetailRow(row: {
  name: unknown;
  totalSeconds: unknown;
  playerCount: unknown;
  firstPlayDate: unknown;
  lastPlayDate: unknown;
}): CommunityGameDetail {
  if (
    typeof row.playerCount !== 'number' ||
    !Number.isSafeInteger(row.playerCount) ||
    row.playerCount < 0
  )
    throw new Error('InvalidCommunityGamePlayerCount');
  return {
    name: gameName(row.name),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
    playerCount: row.playerCount,
    firstPlayDate: formatCommunityGameEarliestDate(row.firstPlayDate),
    lastPlayDate: formatCommunityGameEarliestDate(row.lastPlayDate),
  };
}
export function projectCommunityGamePlayerRow(row: {
  discordUserId: unknown;
  totalSeconds: unknown;
}): CommunityGamePlayerItem {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return {
    discordUserId: row.discordUserId,
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
/**
 * MIN(activity_date) of the guild: the day observation
 * started. The column is a DATE, so the driver hands back a
 * Date at UTC midnight (or an ISO date string); anything else
 * is rejected rather than reformatted blindly.
 */
export function formatCommunityGameEarliestDate(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const formatted = value.toISOString().slice(0, 10);
    if (date(formatted)) return formatted;
    throw new Error('InvalidCommunityGameEarliestDate');
  }
  if (date(value)) return value;
  throw new Error('InvalidCommunityGameEarliestDate');
}
/**
 * v5 game identity (S7b, #1060). Since S7a the daily rows
 * carry the Discord application_id next to the activity
 * name ('' when the presence had none — which covers every
 * row recorded before S7a). The same game still appears
 * under several names (localized clients, Rich Presence
 * variants), so v5 unifies rows into game groups at read
 * time:
 *
 *   1. a row whose application_id is listed in a mapping
 *      belongs to that mapping's canonical game;
 *   2. a row whose name is listed in a mapping (as an
 *      alias or as the canonical name itself) belongs to
 *      that canonical game — for id-less rows this is
 *      what unifies the pre-S7a history, and since #1094
 *      it also claims rows whose application_id is not
 *      registered in any mapping (localized clients and
 *      link-bot presences whose ids were never listed,
 *      e.g. the 原神 rows carrying the Katheryne app id);
 *   3. any other row with an application_id groups by id;
 *   4. anything else groups by its recorded name.
 *
 * Since #1094 the grouping additionally merges groups
 * whose display names are exactly equal (see
 * mergeCommunityGameGroupsByDisplayName): an unmapped
 * game recorded both before and after S7a, or under two
 * unregistered app ids, otherwise splits into a name
 * group and an app group that render as duplicate
 * columns under the very same name.
 *
 * A group's key is `app:<applicationId>` when the group
 * has an id (for a mapped game, the mapping's first id)
 * and `name:<activityName>` otherwise. The display name
 * is the mapping's canonical name when mapped, else the
 * name under which the group accumulated the most seconds
 * in the period (W7; ties break to the smaller name so
 * the choice is deterministic). Mappings live in the
 * guild's Activity Rules config (W3) and are applied
 * only here, on the supply side (W2); stored rows are
 * never rewritten (W5).
 */
export interface CommunityGameIdentityMapping {
  canonicalName: string;
  applicationIds: string[];
  activityNames: string[];
}
export interface CommunityGameIdentity {
  key: string;
  name: string;
  applicationId: string | null;
}
export interface CommunityGameStatItemV5 extends CommunityGameIdentity {
  totalSeconds: number;
  playerCount: number;
}
export interface CommunityGameRankingItemV5 {
  discordUserId: string;
  totalSeconds: number;
  topGameName: string;
  topGameKey: string;
}
export interface CommunityUserGameItemV5 extends CommunityGameIdentity {
  totalSeconds: number;
}
export interface CommunityGameMomentumItemV5 extends CommunityGameIdentity {
  recentSeconds: number;
  newPlayerCount: number;
}
export interface CommunityInsightsOverviewV5 {
  totals: CommunityInsightsOverviewTotals;
  matrix: { games: CommunityGameIdentity[]; members: CommunityMatrixMember[] };
  weekdaySeconds: number[];
  momentum: CommunityGameMomentumItemV5[];
}
/**
 * v12 overview insights (#1144): the v5 overview insights
 * plus the guild-wide weekday × hour cross-tab of play
 * seconds (7 Monday-first rows of 24 JST hours), derived
 * from community_game_activity_hourly_daily summed over
 * all members. Only version 12 overview responses carry
 * the field. Its population deliberately differs from the
 * daily-based `weekdaySeconds` above: the hourly rollup
 * only exists from 2026-12-14 onward, so earlier ranges
 * answer with zeroes and the row sums never reproduce
 * `weekdaySeconds` over ranges reaching before then.
 */
export interface CommunityInsightsOverviewV12 extends CommunityInsightsOverviewV5 {
  weekdayHourSeconds: number[][];
}
export interface CommunityGameDetailV5 extends CommunityGameIdentity {
  totalSeconds: number;
  playerCount: number;
  firstPlayDate: string | null;
  lastPlayDate: string | null;
}
/**
 * v8 game identity (#1095): the v5 identity plus the
 * Discord CDN icon URL of the representative application
 * (`iconUrl: null` when the game has no application id or
 * the icon cannot be resolved — see
 * community-game-icons.ts). Only version 8 responses
 * carry the field; v5–v7 identities stay exactly as they
 * were, which is why this is a new contract version and
 * not an in-place widening.
 */
export interface CommunityGameIdentityV8 extends CommunityGameIdentity {
  iconUrl: string | null;
}
export interface CommunityGameStatItemV8 extends CommunityGameIdentityV8 {
  totalSeconds: number;
  playerCount: number;
}
export interface CommunityUserGameItemV8 extends CommunityGameIdentityV8 {
  totalSeconds: number;
}
export interface CommunityGameMomentumItemV8 extends CommunityGameIdentityV8 {
  recentSeconds: number;
  newPlayerCount: number;
}
export interface CommunityInsightsOverviewV8 {
  totals: CommunityInsightsOverviewTotals;
  matrix: { games: CommunityGameIdentityV8[]; members: CommunityMatrixMember[] };
  weekdaySeconds: number[];
  momentum: CommunityGameMomentumItemV8[];
}
export interface CommunityGameDetailV8 extends CommunityGameIdentityV8 {
  totalSeconds: number;
  playerCount: number;
  firstPlayDate: string | null;
  lastPlayDate: string | null;
}
export interface CommunityGameResolution {
  key: string;
  canonicalName: string | null;
  applicationId: string | null;
}
function communityGameMappingKey(mapping: CommunityGameIdentityMapping): string {
  return mapping.applicationIds.length > 0
    ? `app:${mapping.applicationIds[0]}`
    : `name:${mapping.canonicalName}`;
}
export function findCommunityGameMappingByApplicationId(
  mappings: readonly CommunityGameIdentityMapping[],
  applicationId: string,
): CommunityGameIdentityMapping | null {
  return mappings.find((mapping) => mapping.applicationIds.includes(applicationId)) ?? null;
}
export function findCommunityGameMappingByName(
  mappings: readonly CommunityGameIdentityMapping[],
  name: string,
): CommunityGameIdentityMapping | null {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;
  return (
    mappings.find(
      (mapping) =>
        mapping.canonicalName.trim().toLowerCase() === normalized ||
        mapping.activityNames.some((alias) => alias.trim().toLowerCase() === normalized),
    ) ?? null
  );
}
/**
 * Resolves one recorded (name, applicationId) pair to its
 * unified game, following the decision order documented
 * above. Name matching follows the exclusion-list rule
 * (trimmed, case-insensitive exact match).
 */
export function resolveCommunityGame(
  name: string,
  applicationId: string | null,
  mappings: readonly CommunityGameIdentityMapping[],
): CommunityGameResolution {
  if (applicationId) {
    const byId = findCommunityGameMappingByApplicationId(mappings, applicationId);
    if (byId)
      return {
        key: communityGameMappingKey(byId),
        canonicalName: byId.canonicalName,
        applicationId: byId.applicationIds[0] ?? applicationId,
      };
    // An unregistered id does not end the search (#1094):
    // when the recorded name itself is a mapped canonical
    // name or alias, the row belongs to that mapping's
    // game. Localized clients and link-bot presences
    // carry ids nobody registered, but their names are
    // already known to the mapping table.
    const byName = findCommunityGameMappingByName(mappings, name);
    if (byName)
      return {
        key: communityGameMappingKey(byName),
        canonicalName: byName.canonicalName,
        applicationId: byName.applicationIds[0] ?? null,
      };
    return { key: `app:${applicationId}`, canonicalName: null, applicationId };
  }
  const byName = findCommunityGameMappingByName(mappings, name);
  if (byName)
    return {
      key: communityGameMappingKey(byName),
      canonicalName: byName.canonicalName,
      applicationId: byName.applicationIds[0] ?? null,
    };
  return { key: `name:${name}`, canonicalName: null, applicationId: null };
}
/**
 * A unified game key as carried on the wire: `app:` plus a
 * snowflake, or `name:` plus the recorded activity name
 * (1–128 chars, not blank). Keys are produced by
 * resolveCommunityGame; this only validates the shape of
 * a key handed back in a game-mode request.
 */
export function isCommunityGameKey(value: string): boolean {
  if (value.startsWith('app:')) return /^\d{17,20}$/.test(value.slice(4));
  if (value.startsWith('name:')) {
    const name = value.slice(5);
    return name.trim() !== '' && name.length <= 128;
  }
  return false;
}
/**
 * One (name, application_id) aggregate row of the daily
 * table. The id column is TEXT NOT NULL with '' as the
 * unknown sentinel (the PK cannot hold NULL), so '' — and
 * only '' — projects to null; any other non-snowflake
 * value is a bug, not data to forward.
 */
export interface CommunityGameSourceRow {
  name: string;
  applicationId: string | null;
  totalSeconds: number;
}
function gameApplicationId(value: unknown): string | null {
  if (typeof value !== 'string') throw new Error('InvalidCommunityGameApplicationId');
  if (value === '') return null;
  if (!/^\d+$/.test(value)) throw new Error('InvalidCommunityGameApplicationId');
  return value;
}
export function projectCommunityGameSourceRow(row: {
  name: unknown;
  applicationId: unknown;
  totalSeconds: unknown;
}): CommunityGameSourceRow {
  return {
    name: gameName(row.name),
    applicationId: gameApplicationId(row.applicationId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
export interface CommunityGameUserSourceRow extends CommunityGameSourceRow {
  discordUserId: string;
}
export function projectCommunityGameUserSourceRow(row: {
  discordUserId: unknown;
  name: unknown;
  applicationId: unknown;
  totalSeconds: unknown;
}): CommunityGameUserSourceRow {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return { discordUserId: row.discordUserId, ...projectCommunityGameSourceRow(row) };
}
export interface CommunityGameGroup {
  key: string;
  canonicalName: string | null;
  applicationId: string | null;
  totalSeconds: number;
  secondsByName: Map<string, number>;
}
export function communityGameGroupDisplayName(group: CommunityGameGroup): string {
  if (group.canonicalName) return group.canonicalName;
  let best: string | null = null;
  let bestSeconds = -1;
  for (const [name, seconds] of group.secondsByName) {
    if (seconds > bestSeconds || (seconds === bestSeconds && best !== null && name < best)) {
      best = name;
      bestSeconds = seconds;
    }
  }
  return best ?? group.key;
}
export function communityGameGroupIdentity(group: CommunityGameGroup): CommunityGameIdentity {
  return {
    key: group.key,
    name: communityGameGroupDisplayName(group),
    applicationId: group.applicationId,
  };
}
function compareCommunityGameGroups(a: CommunityGameGroup, b: CommunityGameGroup): number {
  if (a.totalSeconds !== b.totalSeconds) return b.totalSeconds - a.totalSeconds;
  const byName = communityGameGroupDisplayName(a).localeCompare(communityGameGroupDisplayName(b));
  return byName !== 0 ? byName : a.key.localeCompare(b.key);
}
/**
 * Survivor precedence for the same-display-name merge
 * (#1094): the group that accumulated the most seconds
 * survives — its key and representative applicationId
 * become the merged game's, so the identity consumers
 * already address stays the busiest one. Ties break to a
 * canonical (mapped) group first, then to an app group
 * over a name group (an id is the stronger identity),
 * then to the smaller key, so the choice is total and
 * deterministic.
 */
function compareCommunityGameGroupSurvivors(a: CommunityGameGroup, b: CommunityGameGroup): number {
  if (a.totalSeconds !== b.totalSeconds) return b.totalSeconds - a.totalSeconds;
  const aCanonical = a.canonicalName !== null ? 0 : 1;
  const bCanonical = b.canonicalName !== null ? 0 : 1;
  if (aCanonical !== bCanonical) return aCanonical - bCanonical;
  const aApp = a.key.startsWith('app:') ? 0 : 1;
  const bApp = b.key.startsWith('app:') ? 0 : 1;
  if (aApp !== bApp) return aApp - bApp;
  return a.key.localeCompare(b.key);
}
/**
 * Merges groups whose display names are exactly equal
 * (#1094). Resolution alone cannot prevent every split:
 * a game with no mapping at all still lands in a name
 * group for its pre-S7a rows and in one app group per
 * unregistered id afterwards, all rendering under the
 * same name (the Persona 3 Reload / VALORANT splits
 * measured in production). After this merge a display
 * name names exactly one group, so duplicate columns
 * cannot reappear whatever ids show up next.
 *
 * The merged group keeps the survivor's key and
 * representative applicationId (see the precedence
 * above); when the survivor carries no canonical name
 * but an absorbed group does, the canonical name is
 * adopted so the merged game keeps the mapped name.
 * Seconds and the per-name breakdown are summed, and
 * keyRemap records every absorbed key → survivor key so
 * per-row consumers (matrix cells, momentum, per-user
 * totals) can follow the merge instead of dropping the
 * absorbed groups' rows.
 */
export function mergeCommunityGameGroupsByDisplayName(groups: readonly CommunityGameGroup[]): {
  groups: CommunityGameGroup[];
  keyRemap: Map<string, string>;
} {
  const buckets = new Map<string, CommunityGameGroup[]>();
  for (const group of groups) {
    const displayName = communityGameGroupDisplayName(group);
    const bucket = buckets.get(displayName);
    if (bucket) bucket.push(group);
    else buckets.set(displayName, [group]);
  }
  const keyRemap = new Map<string, string>();
  const merged: CommunityGameGroup[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length === 1) {
      merged.push(bucket[0] as CommunityGameGroup);
      continue;
    }
    const ordered = [...bucket].sort(compareCommunityGameGroupSurvivors);
    const survivor = ordered[0] as CommunityGameGroup;
    const secondsByName = new Map<string, number>();
    let totalSeconds = 0;
    for (const group of ordered) {
      totalSeconds += group.totalSeconds;
      for (const [name, seconds] of group.secondsByName)
        secondsByName.set(name, (secondsByName.get(name) ?? 0) + seconds);
      if (group !== survivor) keyRemap.set(group.key, survivor.key);
    }
    merged.push({
      key: survivor.key,
      canonicalName:
        survivor.canonicalName ??
        ordered.find((group) => group.canonicalName !== null)?.canonicalName ??
        null,
      applicationId: survivor.applicationId,
      totalSeconds,
      secondsByName,
    });
  }
  return { groups: merged.sort(compareCommunityGameGroups), keyRemap };
}
/**
 * Groups (name, applicationId) aggregate rows into unified
 * games — resolution first, then the same-display-name
 * merge — and reports the merge's key remap alongside.
 * Ordered like the v1–v4 games list (total seconds
 * descending) with the display name / key as deterministic
 * tie-breaks.
 */
export function groupCommunityGameRowsWithRemap(
  rows: readonly CommunityGameSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
): { groups: CommunityGameGroup[]; keyRemap: Map<string, string> } {
  const groups = new Map<string, CommunityGameGroup>();
  for (const row of rows) {
    const resolution = resolveCommunityGame(row.name, row.applicationId, mappings);
    let group = groups.get(resolution.key);
    if (!group) {
      group = {
        key: resolution.key,
        canonicalName: resolution.canonicalName,
        applicationId: resolution.applicationId,
        totalSeconds: 0,
        secondsByName: new Map(),
      };
      groups.set(resolution.key, group);
    }
    group.totalSeconds += row.totalSeconds;
    group.secondsByName.set(row.name, (group.secondsByName.get(row.name) ?? 0) + row.totalSeconds);
  }
  return mergeCommunityGameGroupsByDisplayName([...groups.values()]);
}
export function groupCommunityGameRows(
  rows: readonly CommunityGameSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
): CommunityGameGroup[] {
  return groupCommunityGameRowsWithRemap(rows, mappings).groups;
}
/**
 * Follows a same-display-name merge: the key a row or a
 * subset grouping resolved to, rewritten to the survivor
 * key when its group was absorbed. Keys the merge never
 * touched pass through unchanged.
 */
export function remapCommunityGameKey(
  keyRemap: ReadonlyMap<string, string> | undefined,
  key: string,
): string {
  return keyRemap?.get(key) ?? key;
}
/**
 * The v5 overview aggregation over per-user source rows:
 * the unified games with exact distinct player counts
 * (merging per-name counts would double-count members who
 * played under two names), and every user's total with
 * their top unified game. Users order by total descending
 * with the id as tie-break, exactly like the v1–v4 SQL.
 */
export function aggregateCommunityGamesOverviewV5(
  rows: readonly CommunityGameUserSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
): {
  games: Array<{ identity: CommunityGameIdentity; totalSeconds: number; playerCount: number }>;
  users: Array<{
    discordUserId: string;
    totalSeconds: number;
    topGame: CommunityGameIdentity;
  }>;
} {
  const { groups, keyRemap } = groupCommunityGameRowsWithRemap(rows, mappings);
  const identityByKey = new Map(
    groups.map((group) => [group.key, communityGameGroupIdentity(group)]),
  );
  const playersByKey = new Map<string, Set<string>>();
  const totalsByUser = new Map<string, number>();
  const secondsByUserKey = new Map<string, Map<string, number>>();
  for (const row of rows) {
    // Per-user figures follow the same-display-name merge
    // (#1094): a row resolving to an absorbed key counts
    // toward the survivor, never toward a dropped group.
    const key = remapCommunityGameKey(
      keyRemap,
      resolveCommunityGame(row.name, row.applicationId, mappings).key,
    );
    let players = playersByKey.get(key);
    if (!players) {
      players = new Set();
      playersByKey.set(key, players);
    }
    players.add(row.discordUserId);
    totalsByUser.set(
      row.discordUserId,
      (totalsByUser.get(row.discordUserId) ?? 0) + row.totalSeconds,
    );
    let byKey = secondsByUserKey.get(row.discordUserId);
    if (!byKey) {
      byKey = new Map();
      secondsByUserKey.set(row.discordUserId, byKey);
    }
    byKey.set(key, (byKey.get(key) ?? 0) + row.totalSeconds);
  }
  const users = [...totalsByUser.entries()]
    .map(([discordUserId, totalSeconds]) => {
      let topKey: string | null = null;
      let topSeconds = -1;
      for (const [key, seconds] of secondsByUserKey.get(discordUserId) ?? []) {
        const identity = identityByKey.get(key);
        if (!identity) continue;
        const topIdentity = topKey ? identityByKey.get(topKey) : undefined;
        if (
          seconds > topSeconds ||
          (seconds === topSeconds &&
            topIdentity &&
            (identity.name.localeCompare(topIdentity.name) < 0 ||
              (identity.name === topIdentity.name &&
                identity.key.localeCompare(topKey as string) < 0)))
        ) {
          topKey = key;
          topSeconds = seconds;
        }
      }
      return {
        discordUserId,
        totalSeconds,
        topGame: identityByKey.get(topKey as string) as CommunityGameIdentity,
      };
    })
    .sort(
      (a, b) => b.totalSeconds - a.totalSeconds || a.discordUserId.localeCompare(b.discordUserId),
    );
  return {
    games: groups.map((group) => ({
      identity: communityGameGroupIdentity(group),
      totalSeconds: group.totalSeconds,
      playerCount: playersByKey.get(group.key)?.size ?? 0,
    })),
    users,
  };
}
/**
 * The v5 matrix body: members ordered by their period
 * total (descending, id tie-break — the v3 member order),
 * with seconds summed across every source row of each
 * listed game. Rows for games outside the list are dropped,
 * never widen the shape (the v3 builder's rule).
 */
export function buildCommunityMatrixV5(
  games: readonly CommunityGameIdentity[],
  rows: readonly CommunityGameUserSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
  keyRemap?: ReadonlyMap<string, string>,
): CommunityMatrixMember[] {
  const gameIndex = new Map(games.map((game, index) => [game.key, index]));
  // The games list comes from the period grouping, whose
  // same-display-name merge (#1094) the cells must follow:
  // the caller passes that grouping's remap (the matrix
  // rows may be a filtered subset whose own merge would
  // pick a different survivor); without one, the remap of
  // the rows at hand is used.
  const remap = keyRemap ?? groupCommunityGameRowsWithRemap(rows, mappings).keyRemap;
  const totalsByUser = new Map<string, number>();
  const cellsByUser = new Map<string, number[]>();
  for (const row of rows) {
    totalsByUser.set(
      row.discordUserId,
      (totalsByUser.get(row.discordUserId) ?? 0) + row.totalSeconds,
    );
    const key = remapCommunityGameKey(
      remap,
      resolveCommunityGame(row.name, row.applicationId, mappings).key,
    );
    const index = gameIndex.get(key);
    if (index === undefined) continue;
    let cells = cellsByUser.get(row.discordUserId);
    if (!cells) {
      cells = new Array<number>(games.length).fill(0);
      cellsByUser.set(row.discordUserId, cells);
    }
    cells[index] = (cells[index] ?? 0) + row.totalSeconds;
  }
  return [...totalsByUser.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([discordUserId]) => ({
      discordUserId,
      secondsByGame: cellsByUser.get(discordUserId) ?? new Array<number>(games.length).fill(0),
    }));
}
export interface CommunityGameFirstPlayRow {
  discordUserId: string;
  name: string;
  applicationId: string | null;
  firstDate: string;
}
export function projectCommunityGameFirstPlayRow(row: {
  discordUserId: unknown;
  name: unknown;
  applicationId: unknown;
  firstDate: unknown;
}): CommunityGameFirstPlayRow {
  if (typeof row.discordUserId !== 'string' || !/^\d{17,20}$/.test(row.discordUserId))
    throw new Error('InvalidCommunityGameUser');
  return {
    discordUserId: row.discordUserId,
    name: gameName(row.name),
    applicationId: gameApplicationId(row.applicationId),
    firstDate: toCommunityGameDateString(row.firstDate),
  };
}
/**
 * The v5 momentum merge: trailing-window seconds per
 * unified game, plus the members whose first observed
 * play of the game (over the whole history up to the
 * range end, resolved through the same unification) falls
 * inside the period. Aligned to the top-games order and
 * zero-filled, like the v3 merge.
 */
export function buildCommunityMomentumV5(
  games: readonly CommunityGameIdentity[],
  recentRows: readonly CommunityGameSourceRow[],
  firstPlays: readonly CommunityGameFirstPlayRow[],
  mappings: readonly CommunityGameIdentityMapping[],
  range: { from: string; to: string },
  keyRemap?: ReadonlyMap<string, string>,
): CommunityGameMomentumItemV5[] {
  // Recent seconds and first plays follow the period
  // grouping's same-display-name merge (#1094) through the
  // caller's remap, like the matrix cells; the recent
  // window's own grouping merge runs first, then the
  // period remap rewrites any key it absorbed.
  const recentByKey = new Map<string, number>();
  for (const group of groupCommunityGameRows(recentRows, mappings)) {
    const key = remapCommunityGameKey(keyRemap, group.key);
    recentByKey.set(key, (recentByKey.get(key) ?? 0) + group.totalSeconds);
  }
  const firstByUserKey = new Map<string, Map<string, string>>();
  for (const row of firstPlays) {
    const key = remapCommunityGameKey(
      keyRemap,
      resolveCommunityGame(row.name, row.applicationId, mappings).key,
    );
    let byKey = firstByUserKey.get(row.discordUserId);
    if (!byKey) {
      byKey = new Map();
      firstByUserKey.set(row.discordUserId, byKey);
    }
    const known = byKey.get(key);
    if (known === undefined || row.firstDate < known) byKey.set(key, row.firstDate);
  }
  const newPlayersByKey = new Map<string, number>();
  for (const byKey of firstByUserKey.values()) {
    for (const [key, firstDate] of byKey) {
      if (firstDate < range.from || firstDate > range.to) continue;
      newPlayersByKey.set(key, (newPlayersByKey.get(key) ?? 0) + 1);
    }
  }
  return games.map((game) => ({
    ...game,
    recentSeconds: recentByKey.get(game.key) ?? 0,
    newPlayerCount: newPlayersByKey.get(game.key) ?? 0,
  }));
}
export interface CommunityGameDetailSourceRow extends CommunityGameUserSourceRow {
  firstPlayDate: string;
  lastPlayDate: string;
}
export function projectCommunityGameDetailSourceRow(row: {
  discordUserId: unknown;
  name: unknown;
  applicationId: unknown;
  totalSeconds: unknown;
  firstPlayDate: unknown;
  lastPlayDate: unknown;
}): CommunityGameDetailSourceRow {
  return {
    ...projectCommunityGameUserSourceRow(row),
    firstPlayDate: toCommunityGameDateString(row.firstPlayDate),
    lastPlayDate: toCommunityGameDateString(row.lastPlayDate),
  };
}
/**
 * The v5 user games list: the member's own rows unified
 * and ordered like the overview games list.
 */
export function buildCommunityUserGamesV5(
  rows: readonly CommunityGameSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
): CommunityUserGameItemV5[] {
  return groupCommunityGameRows(rows, mappings).map((group) => ({
    ...communityGameGroupIdentity(group),
    totalSeconds: group.totalSeconds,
  }));
}
/**
 * v6 leaderboards shapes (S9, #1081), all aggregated from
 * community_game_activity_daily. The three boards widen the
 * ranking axes beyond raw volume: gameCount is breadth (how
 * many distinct unified games a member played), playDays is
 * continuity (on how many distinct dates they played — the
 * user insights playDays figure, ranked; streaks stay
 * personal-panel data and are never ranked, per the S5
 * decision), and growth is change (the absolute increase of
 * total play seconds against the previous period).
 *
 * The previous period of a range is the window of the same
 * length immediately before it — the same definition the
 * period comparison (G7) uses: this week against last week,
 * this month against last month. Growth only lists members
 * whose previous-period total reaches one hour and whose
 * increase is positive: with almost no previous record the
 * increase is noise (a first week always "grows"), and a
 * ranking of decreases is not a leaderboard. A range whose
 * previous period precedes observation — the cumulative
 * range starting at the first observed date — therefore
 * yields an empty growth ranking rather than fabricated
 * growth.
 *
 * gameCount counts unified games (the v5 identity), so a
 * game played under two names or ids counts once. Because
 * application_id recording only started with S7a, rows
 * before that unify by name only; counts over ranges
 * reaching back mix the two, which the contract states.
 */
export const COMMUNITY_LEADERBOARD_GROWTH_MIN_PREVIOUS_SECONDS = 3600;
export interface CommunityLeaderboardGameCountItem {
  discordUserId: string;
  gameCount: number;
}
export interface CommunityLeaderboardPlayDaysItem {
  discordUserId: string;
  playDays: number;
}
export interface CommunityLeaderboardGrowthItem {
  discordUserId: string;
  currentSeconds: number;
  previousSeconds: number;
  growthSeconds: number;
}
export interface CommunityLeaderboardPagination {
  limit: number;
  offset: number;
  total: number;
  hasNext: boolean;
}
export interface CommunityLeaderboardsOverview {
  gameCount: {
    items: CommunityLeaderboardGameCountItem[];
    pagination: CommunityLeaderboardPagination;
  };
  playDays: {
    items: CommunityLeaderboardPlayDaysItem[];
    pagination: CommunityLeaderboardPagination;
  };
  growth: {
    items: CommunityLeaderboardGrowthItem[];
    pagination: CommunityLeaderboardPagination;
    previousRange: { from: string; to: string };
  };
}
function leaderboardUserId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{17,20}$/.test(value))
    throw new Error('InvalidCommunityLeaderboardUser');
  return value;
}
function leaderboardCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('InvalidCommunityLeaderboardCount');
  return value;
}
/**
 * Leaderboard projections follow the same rule as the game
 * and activity ones: only the selected columns, re-validated
 * field by field, aggregates through toCommunityGameSeconds
 * so an uncast SUM throws here (#1004). The growth
 * projection derives growthSeconds from the two totals; it
 * may be zero or negative — eligibility is the builder's
 * call, not the projection's.
 */
export function projectCommunityLeaderboardPlayDaysRow(row: {
  discordUserId: unknown;
  playDays: unknown;
}): CommunityLeaderboardPlayDaysItem {
  return {
    discordUserId: leaderboardUserId(row.discordUserId),
    playDays: leaderboardCount(row.playDays),
  };
}
export function projectCommunityLeaderboardGrowthRow(row: {
  discordUserId: unknown;
  currentSeconds: unknown;
  previousSeconds: unknown;
}): CommunityLeaderboardGrowthItem {
  const currentSeconds = toCommunityGameSeconds(row.currentSeconds);
  const previousSeconds = toCommunityGameSeconds(row.previousSeconds);
  return {
    discordUserId: leaderboardUserId(row.discordUserId),
    currentSeconds,
    previousSeconds,
    growthSeconds: currentSeconds - previousSeconds,
  };
}
/**
 * The window of the same length immediately before a
 * range: for a 7-day range the 7 days before it, for a
 * month range the same number of days before it. Pure date
 * arithmetic on the validated range; anything else is a
 * caller bug.
 */
export function communityGamePreviousRange(range: { from: string; to: string }): {
  from: string;
  to: string;
} {
  if (!date(range.from) || !date(range.to) || range.from > range.to)
    throw new Error('InvalidCommunityGameRange');
  const dayMs = 86_400_000;
  const fromMs = Date.parse(`${range.from}T00:00:00Z`);
  const toMs = Date.parse(`${range.to}T00:00:00Z`);
  const lengthDays = Math.round((toMs - fromMs) / dayMs) + 1;
  return {
    from: new Date(fromMs - lengthDays * dayMs).toISOString().slice(0, 10),
    to: new Date(fromMs - dayMs).toISOString().slice(0, 10),
  };
}
/**
 * The gameCount board: per member, the number of distinct
 * unified games among their source rows. Ordered by count
 * descending with the id as tie-break, like every other
 * ranking. Members without a row in the range never appear
 * (a zero-game entry is not data the daily table holds).
 */
export function buildCommunityLeaderboardGameCounts(
  rows: readonly CommunityGameUserSourceRow[],
  mappings: readonly CommunityGameIdentityMapping[],
): CommunityLeaderboardGameCountItem[] {
  // The board's rows are the period's per-user source
  // rows, so their own grouping remap is the period
  // remap: a game split by the same-display-name merge
  // (#1094) counts once, under the survivor key.
  const { keyRemap } = groupCommunityGameRowsWithRemap(rows, mappings);
  const keysByUser = new Map<string, Set<string>>();
  for (const row of rows) {
    const key = remapCommunityGameKey(
      keyRemap,
      resolveCommunityGame(row.name, row.applicationId, mappings).key,
    );
    let keys = keysByUser.get(row.discordUserId);
    if (!keys) {
      keys = new Set();
      keysByUser.set(row.discordUserId, keys);
    }
    keys.add(key);
  }
  return [...keysByUser.entries()]
    .map(([discordUserId, keys]) => ({ discordUserId, gameCount: keys.size }))
    .sort((a, b) => b.gameCount - a.gameCount || a.discordUserId.localeCompare(b.discordUserId));
}
/**
 * The growth board: only members whose previous-period
 * total reaches the one-hour floor and whose seconds grew.
 * Ordered by the increase descending; ties break to the
 * larger current total (the bigger presence behind the
 * same growth), then to the id, so the order is total.
 */
export function buildCommunityLeaderboardGrowth(
  rows: readonly CommunityLeaderboardGrowthItem[],
): CommunityLeaderboardGrowthItem[] {
  return rows
    .filter(
      (row) =>
        row.previousSeconds >= COMMUNITY_LEADERBOARD_GROWTH_MIN_PREVIOUS_SECONDS &&
        row.growthSeconds > 0,
    )
    .sort(
      (a, b) =>
        b.growthSeconds - a.growthSeconds ||
        b.currentSeconds - a.currentSeconds ||
        a.discordUserId.localeCompare(b.discordUserId),
    );
}
/**
 * v7 channel mode shapes (S10, #1082): one channel's
 * member ranking from community_activity_channel_daily,
 * selected by channelId and metric exactly like the game
 * mode selects one game. The wire metric is `voice`
 * (voice_seconds stay) or `messages` (the cooldown-filtered
 * message count); the stored metric names stay a database
 * concern of the route. Items and the viewer carry the
 * metric's own field (totalSeconds / totalCount), like the
 * v2 activity rankings do. Channel names are resolved by
 * the route through the same guild-options lookup as the
 * v4 channels section and degrade to null.
 */
export const COMMUNITY_CHANNEL_METRICS = ['voice', 'messages'] as const;
export type CommunityChannelMetric = (typeof COMMUNITY_CHANNEL_METRICS)[number];
export interface CommunityChannelVoiceMemberItem {
  discordUserId: string;
  totalSeconds: number;
}
export interface CommunityChannelMessageMemberItem {
  discordUserId: string;
  totalCount: number;
}
export interface CommunityChannelViewer {
  discordUserId: string;
  rank: number | null;
  totalSeconds: number;
}
export interface CommunityChannelMessageViewer {
  discordUserId: string;
  rank: number | null;
  totalCount: number;
}
/**
 * Channel ranking projections follow the same rule as the
 * activity ones: only the selected columns, re-validated
 * field by field, aggregates through toCommunityGameSeconds
 * so an uncast SUM throws here (#1004).
 */
export function projectCommunityChannelVoiceMemberRow(row: {
  discordUserId: unknown;
  totalSeconds: unknown;
}): CommunityChannelVoiceMemberItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
export function projectCommunityChannelMessageMemberRow(row: {
  discordUserId: unknown;
  totalCount: unknown;
}): CommunityChannelMessageMemberItem {
  return {
    discordUserId: activityUserId(row.discordUserId),
    totalCount: toCommunityGameSeconds(row.totalCount),
  };
}
/**
 * v7 weekly champions shapes (S10, #1082): for every
 * Monday-start week the range touches, the week's leader
 * candidates by total play seconds from
 * community_game_activity_daily. The supply deliberately
 * returns this raw list and nothing derived from it: the
 * relay counts weekly titles (the hall of fame) from the
 * candidates, promoting the next one when a week's leader
 * is opted out — a supply-side count could never be
 * corrected that way, so no counts and no fixed champion
 * are ever baked in here. The candidate list is capped so
 * the relay has runner-ups to promote; five is headroom
 * over the handful of opt-outs the board has ever seen,
 * not a paging surface. weekStart is the week's Monday
 * and weekEnd its Sunday (JST calendar dates): the first
 * and last weeks may extend beyond the requested range,
 * and the candidates are ranked over the days inside the
 * range only. Weeks with no play inside the range are
 * omitted.
 */
export const COMMUNITY_WEEKLY_CHAMPION_LEADERS_LIMIT = 5;
export interface CommunityWeeklyChampionLeader {
  discordUserId: string;
  totalSeconds: number;
}
export interface CommunityWeeklyChampionWeek {
  weekStart: string;
  weekEnd: string;
  leaders: CommunityWeeklyChampionLeader[];
}
export interface CommunityWeeklyChampionsOverview {
  weeks: CommunityWeeklyChampionWeek[];
}
export interface CommunityWeeklyChampionRow {
  weekStart: string;
  discordUserId: string;
  totalSeconds: number;
}
export function projectCommunityWeeklyChampionRow(row: {
  weekStart: unknown;
  discordUserId: unknown;
  totalSeconds: unknown;
}): CommunityWeeklyChampionRow {
  return {
    weekStart: toCommunityGameDateString(row.weekStart),
    discordUserId: leaderboardUserId(row.discordUserId),
    totalSeconds: toCommunityGameSeconds(row.totalSeconds),
  };
}
function communityGameWeekEnd(weekStart: string): string {
  if (!date(weekStart)) throw new Error('InvalidCommunityGameDate');
  return new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
}
/**
 * Assembles the weekly champions section from per-week,
 * per-member totals (the route groups by
 * date_trunc('week', activity_date), whose Monday is the
 * weekStart): weeks ascending, candidates by seconds
 * descending with the id as tie-break — the order every
 * ranking in this contract uses — capped at the leaders
 * limit. The builder re-sorts rather than trusting the
 * query order, like the growth builder.
 */
export function buildCommunityWeeklyChampions(
  rows: readonly CommunityWeeklyChampionRow[],
): CommunityWeeklyChampionWeek[] {
  const leadersByWeek = new Map<string, CommunityWeeklyChampionLeader[]>();
  for (const row of rows) {
    let leaders = leadersByWeek.get(row.weekStart);
    if (!leaders) {
      leaders = [];
      leadersByWeek.set(row.weekStart, leaders);
    }
    leaders.push({ discordUserId: row.discordUserId, totalSeconds: row.totalSeconds });
  }
  return [...leadersByWeek.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([weekStart, leaders]) => ({
      weekStart,
      weekEnd: communityGameWeekEnd(weekStart),
      leaders: leaders
        .sort(
          (a, b) =>
            b.totalSeconds - a.totalSeconds || a.discordUserId.localeCompare(b.discordUserId),
        )
        .slice(0, COMMUNITY_WEEKLY_CHAMPION_LEADERS_LIMIT),
    }));
}
export async function authorizeCommunityGameStatsRead(
  request: Request,
  environment: Record<string, string | undefined> = process.env,
  now = Date.now(),
): Promise<CommunityGameStatsInput | Response> {
  const fail = (status: number, error: string) =>
    Response.json({ error }, { status, headers: { 'Cache-Control': 'private, no-store' } });
  const secret = environment.IVRM_INTEGRATION_TOKEN,
    guild = environment.IVRM_INTEGRATION_GUILD_ID;
  if (!secret || secret.length < 32 || !guild || !/^\d{17,20}$/.test(guild))
    return fail(503, 'unconfigured');
  if (
    request.method !== 'POST' ||
    new URL(request.url).pathname !== COMMUNITY_GAME_STATS_PATH ||
    new URL(request.url).search
  )
    return fail(422, 'invalid_request');
  const timestamp = request.headers.get('X-IVRM-Timestamp') ?? '',
    event = request.headers.get('X-IVRM-Event-Id') ?? '',
    signature = request.headers.get('X-IVRM-Signature') ?? '';
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp)) ||
    Math.abs(now - Date.parse(timestamp)) > 300000 ||
    !/^([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(event) ||
    !/^[a-f0-9]{64}$/.test(signature)
  )
    return fail(401, 'invalid_service_auth');
  let bytes: Uint8Array;
  try {
    bytes = await readRequestBodyBytes(request, 8192);
  } catch {
    return fail(413, 'body_too_large');
  }
  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail(422, 'invalid_request');
  }
  const key = createHmac('sha256', secret).update(COMMUNITY_GAME_STATS_PURPOSE).digest();
  const expected = createHmac('sha256', key)
    .update(`${timestamp}.${event}.POST.${COMMUNITY_GAME_STATS_PATH}.${body}`)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
    return fail(401, 'invalid_service_auth');
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(body);
  } catch {
    return fail(422, 'invalid_request');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail(422, 'invalid_request');
  const keys = Object.keys(value).sort();
  const allowed = [
    'channelId',
    'channelMetric',
    'discordUserId',
    'from',
    'gameApplicationId',
    'gameKey',
    'gameName',
    'guildId',
    'limit',
    'mode',
    'offset',
    'to',
    'version',
  ];
  if (
    keys.some((key) => !allowed.includes(key)) ||
    !['from', 'guildId', 'limit', 'offset', 'to'].every((key) => keys.includes(key))
  )
    return fail(422, 'invalid_request');
  const version = value.version === undefined ? 1 : value.version;
  if (
    version !== 1 &&
    version !== 2 &&
    version !== 3 &&
    version !== 4 &&
    version !== 5 &&
    version !== 6 &&
    version !== 7 &&
    version !== 8 &&
    version !== 9 &&
    version !== 10 &&
    version !== 11 &&
    version !== 12
  )
    return fail(422, 'invalid_request');
  const mode = value.mode === undefined ? 'overview' : value.mode;
  if (mode !== 'overview' && mode !== 'user' && mode !== 'game' && mode !== 'channel')
    return fail(422, 'invalid_request');
  const discordUserId = value.discordUserId === undefined ? null : value.discordUserId;
  if (mode === 'overview' && discordUserId !== null) return fail(422, 'invalid_request');
  if (mode === 'user' && (typeof discordUserId !== 'string' || !/^\d{17,20}$/.test(discordUserId)))
    return fail(422, 'invalid_request');
  const gameName = value.gameName === undefined ? null : value.gameName;
  const gameApplicationId = value.gameApplicationId === undefined ? null : value.gameApplicationId;
  const gameKey = value.gameKey === undefined ? null : value.gameKey;
  const channelId = value.channelId === undefined ? null : value.channelId;
  const channelMetric = value.channelMetric === undefined ? null : value.channelMetric;
  if (mode === 'game') {
    // The game mode exists only in contract v3 and later,
    // names the one game to detail, and takes discordUserId
    // as an optional viewer whose rank is reported alongside
    // the players. v3/v4 select by exact gameName only; v5
    // adds the gameApplicationId / gameKey selectors for the
    // unified identity (S7b), and exactly one of the three
    // selectors must be present. v6 and v7 keep the v5
    // selectors and game shape unchanged; v8 adds only
    // the detail's iconUrl (#1095), v9 keeps the v8 shape,
    // v10 adds only the top-level memberProfiles section
    // (#1111), v11 keeps the game shape and adds only
    // the user insights' hourSeconds (#1139), and v12
    // keeps the game shape and adds only the v12 user /
    // overview insights fields (#1144).
    if (
      version !== 3 &&
      version !== 4 &&
      version !== 5 &&
      version !== 6 &&
      version !== 7 &&
      version !== 8 &&
      version !== 9 &&
      version !== 10 &&
      version !== 11 &&
      version !== 12
    )
      return fail(422, 'invalid_request');
    if (channelId !== null || channelMetric !== null) return fail(422, 'invalid_request');
    if (
      discordUserId !== null &&
      (typeof discordUserId !== 'string' || !/^\d{17,20}$/.test(discordUserId))
    )
      return fail(422, 'invalid_request');
    const selectors = [gameName, gameApplicationId, gameKey].filter((entry) => entry !== null);
    if (selectors.length !== 1) return fail(422, 'invalid_request');
    if (
      gameName !== null &&
      (typeof gameName !== 'string' || gameName.trim() === '' || gameName.length > 128)
    )
      return fail(422, 'invalid_request');
    if (
      gameApplicationId !== null &&
      ((version !== 5 &&
        version !== 6 &&
        version !== 7 &&
        version !== 8 &&
        version !== 9 &&
        version !== 10 &&
        version !== 11 &&
        version !== 12) ||
        typeof gameApplicationId !== 'string' ||
        !/^\d{17,20}$/.test(gameApplicationId))
    )
      return fail(422, 'invalid_request');
    if (
      gameKey !== null &&
      ((version !== 5 &&
        version !== 6 &&
        version !== 7 &&
        version !== 8 &&
        version !== 9 &&
        version !== 10 &&
        version !== 11 &&
        version !== 12) ||
        typeof gameKey !== 'string' ||
        !isCommunityGameKey(gameKey))
    )
      return fail(422, 'invalid_request');
  } else if (mode === 'channel') {
    // The channel mode exists only in contract v7 (S10),
    // names the one channel and metric to rank, and takes
    // discordUserId as an optional viewer like the game
    // mode. Both selectors must be present; the game
    // selectors belong to the game mode only. v8 and v9
    // keep the mode unchanged (it carries no game identity);
    // v10 adds only the top-level memberProfiles section
    // (#1111), v11 keeps the channel shape unchanged, and
    // v12 adds only the v12 user / overview insights
    // fields (#1144).
    if (
      version !== 7 &&
      version !== 8 &&
      version !== 9 &&
      version !== 10 &&
      version !== 11 &&
      version !== 12
    )
      return fail(422, 'invalid_request');
    if (typeof channelId !== 'string' || !/^\d{17,20}$/.test(channelId))
      return fail(422, 'invalid_request');
    if (
      typeof channelMetric !== 'string' ||
      !(COMMUNITY_CHANNEL_METRICS as readonly string[]).includes(channelMetric)
    )
      return fail(422, 'invalid_request');
    if (
      discordUserId !== null &&
      (typeof discordUserId !== 'string' || !/^\d{17,20}$/.test(discordUserId))
    )
      return fail(422, 'invalid_request');
    if (gameName !== null || gameApplicationId !== null || gameKey !== null)
      return fail(422, 'invalid_request');
  } else if (
    gameName !== null ||
    gameApplicationId !== null ||
    gameKey !== null ||
    channelId !== null ||
    channelMetric !== null
  )
    return fail(422, 'invalid_request');
  if (
    value.guildId !== guild ||
    !date(value.from) ||
    !date(value.to) ||
    value.from > value.to ||
    !Number.isSafeInteger(value.limit) ||
    Number(value.limit) < 1 ||
    Number(value.limit) > 100 ||
    !Number.isSafeInteger(value.offset) ||
    Number(value.offset) < 0 ||
    Number(value.offset) > 100000
  )
    return fail(422, 'invalid_request');
  return {
    guildId: value.guildId as string,
    from: value.from as string,
    to: value.to as string,
    limit: value.limit as number,
    offset: value.offset as number,
    mode,
    discordUserId: discordUserId as string | null,
    gameName: gameName as string | null,
    gameApplicationId: gameApplicationId as string | null,
    gameKey: gameKey as string | null,
    channelId: channelId as string | null,
    channelMetric: channelMetric as CommunityChannelMetric | null,
    version: version as CommunityGameStatsVersion,
  };
}
