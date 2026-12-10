import { createHmac, timingSafeEqual } from 'node:crypto';
import { aggregateValorantStats, type DrawSample } from './valorant-stats.js';
import { VALORANT_MAPS } from './valorant-maps.js';
import type { WerewolfPersonalView } from './valorant-werewolf-api.js';
import type { WerewolfSecretForUser } from './valorant-werewolf-repository.js';

/**
 * VALORANT ポータル向け Herta 側サービス API (S6-H1、Herta #1050)。
 *
 * ivrm-web のメンバー API が actor (Discord ID) を確定し、この API が
 * セッションの読み取りと統計を返す。方向は S1 (Herta → ivrm-web の
 * Bot API) と逆だが、認証は S1 と同じ HMAC 方式に揃える:
 * - ヘッダ `X-IVRM-Timestamp` / `X-IVRM-Event-Id` / `X-IVRM-Signature`
 * - 署名対象 `${timestamp}.${eventId}.${method}.${pathname}.${body}`
 *   の HMAC-SHA256 (hex)
 * - 時計ずれ ±5 分、body 上限 8KB (S1 と同水準)
 * - 秘密は S6 専用の `HERTA_PORTAL_API_SECRET` で、S1 の
 *   `HERTA_TROLL_BOT_SECRET` とは分ける (署名方向が逆のため)
 *
 * actor の Discord ID は署名済み body の一部としてのみ信頼する。
 * `isAdmin` は呼び出し側に申告させず、Guild メンバーの権限
 * (Administrator || ManageGuild) から Herta 側で算出する。
 * 対象 Guild は単一前提でリクエストでは受けず、Herta 側設定
 * (`IVRM_INTEGRATION_GUILD_ID`、既存の ivrm 連携プラグインと同じ
 * env) で固定する。
 *
 * 読み取りも POST で統一する: 署名対象に method / pathname / body を
 * 含める S1 の検証形式をそのまま再利用でき、actor を body で渡す
 * 読み取り (履歴など) と形式が揃うため。
 *
 * 応答形式は S1 と揃える: 成功 `{ status: "ok", ... }`、エラーは
 * HTTP ステータス + `{ status: "error", error: <code> }`。
 * エラー応答には内部情報 (例外内容・スタック等) を含めない。
 *
 * S6-H1 の範囲は読み取り系のみ。mutation (create / join / draw 等) は
 * S6-H2 で同じ transport へ追加した。人狼 (WEREWOLF) セッションは
 * 通常セッションの一覧・詳細・履歴・統計からは引き続き除外し、
 * S6-W-H で追加した人狼専用ルート (`/werewolf/*`) と一覧応答の
 * 分離フィールド (`werewolfSessions`) でのみポータルへ出す。
 *
 * S9-2 (Herta #1122) で VC スナップショット (`/voice-members`) を
 * 追加した。ポータルの単独ガチャが「いま VC にいる人」を参加者と
 * して取り込むための読み取りで、応答はサーバー間専用 (Discord ID
 * を含む。ブラウザへは ivrm-web の BFF が変換する)。VC 取得は
 * client ベース (Bot の Discord client) で行い、取得に失敗したら
 * 部分データを返さず `unavailable` に倒す (fail-closed)。
 *
 * S9-3 (Herta #1127) で縛りガチャ結果の投稿 (`/troll/post-result`)
 * を追加した。抽選の実行・記録は ivrm-web 側の責務で、ここでは
 * 記録済み結果の assignments を受け取り Embed 投稿だけを行う。
 * 二重投稿防止は冪等キーのみ (実体は valorant-portal-troll.ts の
 * メモリ上の短期保持で、DB 変更なし)。
 */

export const VALORANT_PORTAL_API_PREFIX = '/portal/valorant';
export const VALORANT_PORTAL_MAX_BODY_BYTES = 8 * 1024;
export const VALORANT_PORTAL_SIGNATURE_WINDOW_MS = 5 * 60 * 1_000;
export const VALORANT_PORTAL_STATS_MAX_DRAWS = 5_000;
export const VALORANT_PORTAL_STATS_RETENTION_DAYS = 90;
export const VALORANT_PORTAL_HISTORY_DEFAULT_LIMIT = 20;
export const VALORANT_PORTAL_HISTORY_MAX_LIMIT = 50;
export const VALORANT_PORTAL_ACTOR_SESSIONS_LIMIT = 20;

const DISCORD_ID_PATTERN = /^\d{17,20}$/;

// ---------------------------------------------------------------------------
// 設定 (env)。リスナーは既定 OFF で、ON のときだけ起動する
// ---------------------------------------------------------------------------

export interface ValorantPortalApiConfig {
  /** `VALORANT_PORTAL_API_ENABLED=true` のときだけ true (既定 OFF) */
  enabled: boolean;
  host: string;
  port: number;
  /** S6 専用 HMAC 秘密。値そのものはコード・ログへ出さない */
  secret: string | null;
  /** 対象 Guild (単一前提)。`IVRM_INTEGRATION_GUILD_ID` から読む */
  guildId: string | null;
}

export const VALORANT_PORTAL_API_DEFAULT_PORT = 3_100;

function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return VALORANT_PORTAL_API_DEFAULT_PORT;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65_535) {
    return VALORANT_PORTAL_API_DEFAULT_PORT;
  }
  return parsed;
}

export function loadValorantPortalApiConfig(
  env: NodeJS.ProcessEnv = process.env,
): ValorantPortalApiConfig {
  const guildId = env['IVRM_INTEGRATION_GUILD_ID']?.trim() ?? '';
  const secret = env['HERTA_PORTAL_API_SECRET']?.trim() ?? '';
  return {
    enabled: env['VALORANT_PORTAL_API_ENABLED']?.trim().toLowerCase() === 'true',
    host: env['VALORANT_PORTAL_API_HOST']?.trim() || '127.0.0.1',
    port: parsePort(env['VALORANT_PORTAL_API_PORT']),
    secret: secret.length > 0 ? secret : null,
    guildId: DISCORD_ID_PATTERN.test(guildId) ? guildId : null,
  };
}

/** リスナーを起動できる設定か (有効化 + 秘密 + Guild が揃っている) */
export function isValorantPortalApiConfigured(
  config: ValorantPortalApiConfig,
): config is ValorantPortalApiConfig & { secret: string; guildId: string } {
  return config.enabled && config.secret !== null && config.guildId !== null;
}

// ---------------------------------------------------------------------------
// HMAC 認証 (S1 の herta-troll-service-auth と同じ署名形式)
// ---------------------------------------------------------------------------

export interface ValorantPortalSignatureInput {
  secret: string;
  timestamp: string;
  eventId: string;
  method: string;
  pathname: string;
  body: string;
}

export function computeValorantPortalSignature(input: ValorantPortalSignatureInput): string {
  return createHmac('sha256', input.secret)
    .update(`${input.timestamp}.${input.eventId}.${input.method}.${input.pathname}.${input.body}`)
    .digest('hex');
}

export interface ValorantPortalAuthHeaders {
  timestamp: string | undefined;
  eventId: string | undefined;
  signature: string | undefined;
}

/**
 * 署名を検証する。ヘッダ欠落・形式不正・時計ずれ超過・署名不一致は
 * すべて false (呼び出し側は理由を区別せず一律 401 で拒否する)。
 */
export function verifyValorantPortalRequest(input: {
  secret: string;
  method: string;
  pathname: string;
  body: string;
  headers: ValorantPortalAuthHeaders;
  nowMs?: number;
}): boolean {
  const { headers } = input;
  if (!headers.timestamp || !headers.eventId || !headers.signature) return false;
  if (!/^\d{1,20}$/.test(headers.timestamp)) return false;
  const timestampMs = Number(headers.timestamp);
  if (!Number.isFinite(timestampMs)) return false;
  const nowMs = input.nowMs ?? Date.now();
  if (Math.abs(nowMs - timestampMs) > VALORANT_PORTAL_SIGNATURE_WINDOW_MS) return false;
  if (!/^[0-9a-f]{64}$/.test(headers.signature)) return false;
  const expected = computeValorantPortalSignature({
    secret: input.secret,
    timestamp: headers.timestamp,
    eventId: headers.eventId,
    method: input.method,
    pathname: input.pathname,
    body: input.body,
  });
  const actualBytes = Buffer.from(headers.signature);
  const expectedBytes = Buffer.from(expected);
  if (actualBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(actualBytes, expectedBytes);
}

// ---------------------------------------------------------------------------
// 依存 (Guild 解決と DB)。Bot 本体が実装し、テストでは fake を差す
// ---------------------------------------------------------------------------

export interface ValorantPortalMemberInfo {
  userId: string;
  displayName: string;
  /** Administrator || ManageGuild を Herta 側で算出した結果 */
  isAdmin: boolean;
}

export interface ValorantPortalChannelOption {
  id: string;
  name: string;
}

export interface ValorantPortalVoiceMember {
  userId: string;
  displayName: string;
}

/** S9-2: 1 チャンネル分の VC スナップショット (在室者のみを含む) */
export interface ValorantPortalVoiceChannelSnapshot {
  id: string;
  name: string;
  members: ValorantPortalVoiceMember[];
}

export interface ValorantPortalGuildPort {
  /** Guild メンバーでなければ null (actor の即時拒否に使う) */
  getMember(userId: string): Promise<ValorantPortalMemberInfo | null>;
  /** Bot が投稿できるテキストチャンネル候補 */
  listPostableTextChannels(): Promise<readonly ValorantPortalChannelOption[]>;
  listVoiceChannels(): Promise<readonly ValorantPortalChannelOption[]>;
  /**
   * S9-2: VC スナップショット。在室者 (Bot を除く) がいるチャンネル
   * だけを返す。取得に失敗した場合は例外にする (fail-closed:
   * 部分データを返さず、ハンドラ側が 503 `unavailable` に倒す)
   */
  listVoiceChannelMembers(): Promise<readonly ValorantPortalVoiceChannelSnapshot[]>;
  /** 表示名の解決。解決できない ID は Map に含めない */
  resolveDisplayNames(userIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface ValorantPortalSessionParticipantRow {
  sessionId: string;
  userId: string;
  joinedAt: Date;
}

export interface ValorantPortalSessionRow {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  creatorId: string;
  status: string;
  mode: string;
  mapId: string | null;
  voiceChannelId: string | null;
  trollOffUserIds: string[];
  vcAutoJoin: boolean;
  maxParticipants: number;
  expiresAt: Date;
  completedAt: Date | null;
  candidates: unknown;
  result: unknown;
  createdAt: Date;
  updatedAt: Date;
  participants: ValorantPortalSessionParticipantRow[];
}

/** Bot の PrismaClient が満たす最小インターフェース (テスト fake 用) */
export interface ValorantPortalPrisma {
  valorantPickSession: {
    findMany(args: unknown): Promise<ValorantPortalSessionRow[]>;
    findFirst(args: unknown): Promise<ValorantPortalSessionRow | null>;
  };
}

export interface ValorantPortalDeps {
  prisma: ValorantPortalPrisma;
  guild: ValorantPortalGuildPort;
  guildId: string;
  /** S6-H2 の操作系。未配線の間は mutation ルートが 503 を返す */
  operations?: ValorantPortalOperations;
  /** S6-W-H の人狼操作系。未配線の間は人狼ルートが 503 を返す */
  werewolf?: ValorantPortalWerewolfOperations;
  /** S9-3 の縛りガチャ結果投稿。未配線の間は投稿ルートが 503 を返す */
  troll?: ValorantPortalTrollOperations;
  /** S6-H2 の操作主体の記録 + create/reroll 冪等キーの保存先 */
  actions?: ValorantPortalActionStore;
  logger?: {
    warn: (fields: Record<string, unknown>, message: string) => void;
  };
}

// ---------------------------------------------------------------------------
// S6-H2: 操作系 (mutation) の依存
// ---------------------------------------------------------------------------

export interface ValorantPortalCreateInput {
  mode: 'RANDOM' | 'TACTICAL' | 'WEREWOLF';
  mapId: string | null;
  channelId: string;
  voiceChannelId: string | null;
  vcAutoJoin: boolean;
  /** 作成者の縛りオフ初期値 (S2 の trollOffUserIds へ種として入れる) */
  trollOff: boolean;
}

/**
 * 操作系の結果。`status` は repository の戻り値
 * (`missing / closed / forbidden / full / not_joined / empty /
 * insufficient / invalid`) に `ok` と、基盤側の失敗を表す
 * `unavailable` を加えたもの。そのままエラーコードへ写像する。
 */
export interface ValorantPortalMutationOutcome {
  status: string;
  session?: ValorantPortalSessionRow;
}

export interface ValorantPortalOperations {
  createSession(
    actor: ValorantPortalMemberInfo,
    input: ValorantPortalCreateInput,
  ): Promise<ValorantPortalMutationOutcome>;
  joinSession(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  leaveSession(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  toggleTrollOff(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  manageParticipants(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
    action: 'add' | 'remove',
    targetUserId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  drawSession(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  rerollSession(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
  cancelSession(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalMutationOutcome>;
}

/**
 * S6-W-H の人狼操作系の結果。成功時は本人用 view を返すが、view に
 * 秘密の縛りは含めない (縛り文は secret ルートの応答でのみ返す)。
 * `assignmentFailed` は開始の秘密抽選が fail-closed で保留された
 * 状態 (開始リトライ可能)、`expired` は投票が期限切れで締め切られ
 * その投票が反映されなかったことを示す。
 */
export type ValorantPortalWerewolfOutcome =
  | {
      status: 'ok';
      view: WerewolfPersonalView;
      assignmentFailed?: boolean;
      assignmentCode?: string;
      expired?: boolean;
    }
  | {
      status:
        | 'werewolf_disabled'
        | 'missing'
        | 'forbidden'
        | 'closed'
        | 'wrong_phase'
        | 'not_voting'
        | 'stale_round'
        | 'not_participant'
        | 'not_candidate'
        | 'self_vote'
        | 'not_pending'
        | 'insufficient'
        | 'invalid'
        | 'unavailable';
    };

export type ValorantPortalWerewolfSecretOutcome =
  { status: 'ok'; secret: WerewolfSecretForUser } | { status: 'werewolf_disabled' | 'missing' };

export interface ValorantPortalWerewolfOperations {
  /** Guild 設定 `trollWerewolfEnabled` (と土台の有効化) が揃っているか */
  isEnabled(): Promise<boolean>;
  /** 募集中 + actor が関係する人狼部屋の本人用 view (秘密は含めない) */
  listRooms(actor: ValorantPortalMemberInfo): Promise<WerewolfPersonalView[]>;
  getRoom(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
  /** 秘密の縛りの取得。repository が本人性を検証し、人狼のときだけ縛り文が入る */
  getSecret(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfSecretOutcome>;
  start(actor: ValorantPortalMemberInfo, sessionId: string): Promise<ValorantPortalWerewolfOutcome>;
  openVote(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
  castVote(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
    targetUserId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
  closeRoom(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
  abortRoom(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
  retryPunishment(
    actor: ValorantPortalMemberInfo,
    sessionId: string,
  ): Promise<ValorantPortalWerewolfOutcome>;
}

export interface ValorantPortalActionRecord {
  sessionId: string;
  actorUserId: string;
  action: string;
  idempotencyKey?: string;
}

/**
 * `valorant_pick_session_actions` への最小インターフェース。
 * 冪等キーはこのテーブルの unique 制約に相乗りする (S6-PLAN §3.5)。
 */
export interface ValorantPortalActionStore {
  findSessionIdByIdempotencyKey(key: string): Promise<string | null>;
  recordAction(record: ValorantPortalActionRecord): Promise<void>;
}

// ---------------------------------------------------------------------------
// S9-3: 縛りガチャ結果の投稿
//
// 値域は ivrm-web の抽選エンジン (valorant-troll-core) と揃える。
// 抽選結果の DTO は assignments (参加者ごとに最大 1 件の縛り、
// 縛りオフは troll: null) で、記録済みの結果だけが呼び出し側から
// 渡される前提 (再抽選はしない)。
// ---------------------------------------------------------------------------

export type ValorantPortalTrollRarity = 'normal' | 'rare' | 'super_rare' | 'ultra_rare';

export type ValorantPortalTrollCategory = 'troll' | 'punishment' | 'settings' | 'custom';

export interface ValorantPortalTrollAssignment {
  participantName: string;
  troll: {
    text: string;
    rarity: ValorantPortalTrollRarity;
    category: ValorantPortalTrollCategory;
  } | null;
}

export interface ValorantPortalTrollPostInput {
  channelId: string;
  idempotencyKey: string;
  assignments: ValorantPortalTrollAssignment[];
}

export type ValorantPortalTrollPostOutcome =
  | { status: 'ok'; messageId: string; alreadyPosted?: boolean }
  | { status: 'channel_not_found' | 'channel_not_postable' | 'unavailable' };

export interface ValorantPortalTrollOperations {
  postResult(
    actor: ValorantPortalMemberInfo,
    input: ValorantPortalTrollPostInput,
  ): Promise<ValorantPortalTrollPostOutcome>;
}

// ---------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------

export interface ValorantPortalSessionDto {
  id: string;
  status: string;
  mode: string;
  mapId: string | null;
  channelId: string;
  messageId: string | null;
  voiceChannelId: string | null;
  vcAutoJoin: boolean;
  creatorId: string;
  creatorDisplayName: string | null;
  maxParticipants: number;
  expiresAt: string;
  completedAt: string | null;
  createdAt: string;
  participants: { userId: string; displayName: string | null; joinedAt: string }[];
  result: unknown;
  trollOffUserIds: string[];
  /**
   * actor から見た権限ヒント。表示専用であり、最終判定は mutation 側
   * (S6-H2 以降は repository) が行う。ここでの値を根拠に操作を許可
   * してはならない。
   */
  permissions: {
    isCreator: boolean;
    isAdmin: boolean;
    isParticipant: boolean;
    canDraw: boolean;
    canCancel: boolean;
    canJoin: boolean;
    canLeave: boolean;
  };
}

function buildSessionDto(
  row: ValorantPortalSessionRow,
  actor: ValorantPortalMemberInfo,
  displayNames: ReadonlyMap<string, string>,
): ValorantPortalSessionDto {
  const isCreator = row.creatorId === actor.userId;
  const isParticipant = row.participants.some((p) => p.userId === actor.userId);
  const isOpen = row.status === 'OPEN';
  const canManage = isCreator || actor.isAdmin;
  return {
    id: row.id,
    status: row.status,
    mode: row.mode,
    mapId: row.mapId,
    channelId: row.channelId,
    messageId: row.messageId,
    voiceChannelId: row.voiceChannelId,
    vcAutoJoin: row.vcAutoJoin,
    creatorId: row.creatorId,
    creatorDisplayName: displayNames.get(row.creatorId) ?? null,
    maxParticipants: row.maxParticipants,
    expiresAt: row.expiresAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    participants: row.participants.map((p) => ({
      userId: p.userId,
      displayName: displayNames.get(p.userId) ?? null,
      joinedAt: p.joinedAt.toISOString(),
    })),
    result: row.result ?? null,
    trollOffUserIds: [...row.trollOffUserIds],
    permissions: {
      isCreator,
      isAdmin: actor.isAdmin,
      isParticipant,
      canDraw: isOpen && canManage,
      canCancel: isOpen && canManage,
      canJoin: isOpen && !isParticipant && row.participants.length < row.maxParticipants,
      canLeave: isOpen && isParticipant,
    },
  };
}

async function buildSessionDtos(
  deps: ValorantPortalDeps,
  rows: readonly ValorantPortalSessionRow[],
  actor: ValorantPortalMemberInfo,
): Promise<ValorantPortalSessionDto[]> {
  const userIds = new Set<string>();
  for (const row of rows) {
    userIds.add(row.creatorId);
    for (const participant of row.participants) userIds.add(participant.userId);
  }
  const displayNames = await deps.guild.resolveDisplayNames([...userIds]);
  return rows.map((row) => buildSessionDto(row, actor, displayNames));
}

// ---------------------------------------------------------------------------
// ハンドラ
// ---------------------------------------------------------------------------

export interface ValorantPortalResponse {
  httpStatus: number;
  payload: Record<string, unknown>;
}

function ok(payload: Record<string, unknown>): ValorantPortalResponse {
  return { httpStatus: 200, payload: { status: 'ok', ...payload } };
}

function error(httpStatus: number, code: string): ValorantPortalResponse {
  return { httpStatus, payload: { status: 'error', error: code } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return VALORANT_PORTAL_HISTORY_DEFAULT_LIMIT;
  }
  return Math.max(1, Math.min(VALORANT_PORTAL_HISTORY_MAX_LIMIT, Math.floor(value)));
}

const PARTICIPANT_ORDER = [{ joinedAt: 'asc' }, { userId: 'asc' }] as const;

async function handleChannels(deps: ValorantPortalDeps): Promise<ValorantPortalResponse> {
  const [textChannels, voiceChannels] = await Promise.all([
    deps.guild.listPostableTextChannels(),
    deps.guild.listVoiceChannels(),
  ]);
  return ok({
    textChannels: textChannels.map((channel) => ({ id: channel.id, name: channel.name })),
    voiceChannels: voiceChannels.map((channel) => ({ id: channel.id, name: channel.name })),
  });
}

/**
 * S9-2: VC スナップショット。ポータルの単独ガチャが「いま VC に
 * いる人」を参加者として取り込むための読み取り。Guild ポート側の
 * 取得が失敗したら例外が伝播し、外側の catch が 503 `unavailable`
 * に倒す (fail-closed: 部分データや捏造は返さない)。応答は
 * サーバー間専用で Discord ID を含む。
 */
async function handleVoiceMembers(deps: ValorantPortalDeps): Promise<ValorantPortalResponse> {
  const channels = await deps.guild.listVoiceChannelMembers();
  return ok({
    voiceChannels: channels.map((channel) => ({
      id: channel.id,
      name: channel.name,
      members: channel.members.map((member) => ({
        userId: member.userId,
        displayName: member.displayName,
      })),
    })),
  });
}

async function handleSessionsList(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
): Promise<ValorantPortalResponse> {
  const [openSessions, actorSessions] = await Promise.all([
    deps.prisma.valorantPickSession.findMany({
      where: { guildId: deps.guildId, status: 'OPEN', mode: { not: 'WEREWOLF' } },
      orderBy: [{ expiresAt: 'asc' }],
      include: { participants: { orderBy: PARTICIPANT_ORDER } },
    }),
    deps.prisma.valorantPickSession.findMany({
      where: {
        guildId: deps.guildId,
        mode: { not: 'WEREWOLF' },
        OR: [{ creatorId: actor.userId }, { participants: { some: { userId: actor.userId } } }],
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: VALORANT_PORTAL_ACTOR_SESSIONS_LIMIT,
      include: { participants: { orderBy: PARTICIPANT_ORDER } },
    }),
  ]);
  const openIds = new Set(openSessions.map((row) => row.id));
  const related = actorSessions.filter((row) => !openIds.has(row.id));
  const [open, relatedDtos] = await Promise.all([
    buildSessionDtos(deps, openSessions, actor),
    buildSessionDtos(deps, related, actor),
  ]);
  // 人狼部屋は通常セッションの配列へ混ぜず、分離フィールドで返す
  // (S6-W-H)。OFF の間は werewolfEnabled=false + 空配列で、ポータルは
  // 現行の案内表示のままになる
  let werewolfEnabled = false;
  let werewolfSessions: WerewolfPersonalView[] = [];
  if (deps.werewolf) {
    werewolfEnabled = await deps.werewolf.isEnabled();
    if (werewolfEnabled) {
      werewolfSessions = await deps.werewolf.listRooms(actor);
    }
  }
  return ok({ openSessions: open, actorSessions: relatedDtos, werewolfEnabled, werewolfSessions });
}

async function handleSessionsGet(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  const sessionId = body['sessionId'];
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    return error(400, 'invalid_request');
  }
  const row = await deps.prisma.valorantPickSession.findFirst({
    where: { id: sessionId, guildId: deps.guildId },
    include: { participants: { orderBy: PARTICIPANT_ORDER } },
  });
  // 人狼セッションは S6-W までポータルへ出さない (存在自体を伏せる)
  if (!row || row.mode === 'WEREWOLF') return error(404, 'not_found');
  const [session] = await buildSessionDtos(deps, [row], actor);
  return ok({ session });
}

async function handleStats(deps: ValorantPortalDeps): Promise<ValorantPortalResponse> {
  // Studio の stats route と同じ読み取り条件に揃える
  const draws = await deps.prisma.valorantPickSession.findMany({
    where: { guildId: deps.guildId, status: 'COMPLETED', mode: { not: 'WEREWOLF' } },
    orderBy: { completedAt: 'desc' },
    take: VALORANT_PORTAL_STATS_MAX_DRAWS + 1,
    select: {
      id: true,
      mode: true,
      mapId: true,
      completedAt: true,
      candidates: true,
      result: true,
    },
  });
  const samples: DrawSample[] = draws.slice(0, VALORANT_PORTAL_STATS_MAX_DRAWS).map((row) => ({
    id: row.id,
    mode: row.mode,
    mapId: row.mapId,
    completedAt: row.completedAt,
    candidates: row.candidates,
    result: row.result,
  }));
  return ok({
    stats: {
      ...aggregateValorantStats(samples),
      truncated: draws.length > VALORANT_PORTAL_STATS_MAX_DRAWS,
      retentionDays: VALORANT_PORTAL_STATS_RETENTION_DAYS,
    },
  });
}

async function handleHistory(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  const limit = parseLimit(body['limit']);
  const rows = await deps.prisma.valorantPickSession.findMany({
    where: {
      guildId: deps.guildId,
      status: 'COMPLETED',
      mode: { not: 'WEREWOLF' },
      participants: { some: { userId: actor.userId } },
    },
    orderBy: [{ completedAt: 'desc' }],
    take: limit,
    include: { participants: { orderBy: PARTICIPANT_ORDER } },
  });
  const sessions = await buildSessionDtos(deps, rows, actor);
  return ok({ sessions, retentionDays: VALORANT_PORTAL_STATS_RETENTION_DAYS });
}

// ---------------------------------------------------------------------------
// S6-H2: 操作系ハンドラ
//
// 認可の最終判定は repository (行ロック + 状態再検査 + 作成者/isAdmin)
// が行う。ここでは入力検証、人狼セッションの秘匿、repository 戻り値の
// HTTP 写像、操作主体の記録 (source=portal) と冪等キーの解決だけを行う。
// ---------------------------------------------------------------------------

const MUTATION_ERROR_HTTP: Record<string, number> = {
  missing: 404,
  forbidden: 403,
  closed: 409,
  full: 409,
  not_joined: 409,
  empty: 409,
  insufficient: 409,
  invalid: 400,
  unavailable: 503,
  // S6-W-H の人狼操作系
  werewolf_disabled: 403,
  wrong_phase: 409,
  not_voting: 409,
  stale_round: 409,
  not_pending: 409,
  not_participant: 403,
  not_candidate: 400,
  self_vote: 400,
  // S9-3 の結果投稿
  channel_not_found: 404,
  channel_not_postable: 403,
};

function mutationError(status: string): ValorantPortalResponse {
  return error(MUTATION_ERROR_HTTP[status] ?? 503, status);
}

function parseSessionId(body: Record<string, unknown>): string | null {
  const sessionId = body['sessionId'];
  return typeof sessionId === 'string' && sessionId.length > 0 && sessionId.length <= 64
    ? sessionId
    : null;
}

function parseIdempotencyKey(body: Record<string, unknown>): string | null {
  const key = body['idempotencyKey'];
  return typeof key === 'string' && key.length >= 8 && key.length <= 128 ? key : null;
}

async function fetchPortalSessionRow(
  deps: ValorantPortalDeps,
  sessionId: string,
  allowWerewolf = false,
): Promise<ValorantPortalSessionRow | null> {
  const row = await deps.prisma.valorantPickSession.findFirst({
    where: { id: sessionId, guildId: deps.guildId },
    include: { participants: { orderBy: PARTICIPANT_ORDER } },
  });
  if (!row) return null;
  // 人狼セッションは原則として存在自体を伏せる。募集フェーズの
  // join / leave / manage / cancel だけは S6-W-H で人狼部屋にも開く
  // (mutation 側が OPEN 状態を再検査する)
  if (row.mode === 'WEREWOLF' && !allowWerewolf) return null;
  return row;
}

async function sessionResponse(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  row: ValorantPortalSessionRow,
  extra: Record<string, unknown> = {},
): Promise<ValorantPortalResponse> {
  const [session] = await buildSessionDtos(deps, [row], actor);
  return ok({ session, ...extra });
}

/** 操作主体の記録は fail-soft: セッション側の操作成否を記録失敗で覆さない */
async function recordPortalAction(
  deps: ValorantPortalDeps,
  record: ValorantPortalActionRecord,
): Promise<void> {
  if (!deps.actions) return;
  try {
    await deps.actions.recordAction(record);
  } catch {
    deps.logger?.warn(
      { sessionId: record.sessionId, action: record.action },
      'VALORANTポータル操作の記録に失敗しました',
    );
  }
}

async function replayByIdempotencyKey(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  key: string,
  extra: Record<string, unknown> = {},
): Promise<ValorantPortalResponse | null> {
  if (!deps.actions) return null;
  const sessionId = await deps.actions.findSessionIdByIdempotencyKey(key);
  if (!sessionId) return null;
  // 作成の冪等リプレイは人狼部屋でも成立させる (二重作成の防止)
  const row = await fetchPortalSessionRow(deps, sessionId, true);
  if (!row) return null;
  return sessionResponse(deps, actor, row, { idempotentReplay: true, ...extra });
}

async function runSessionMutation(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
  action: string,
  invoke: (
    operations: ValorantPortalOperations,
    sessionId: string,
  ) => Promise<ValorantPortalMutationOutcome>,
  extra: (outcome: ValorantPortalMutationOutcome) => Record<string, unknown> = () => ({}),
  options: { allowWerewolf?: boolean } = {},
): Promise<ValorantPortalResponse> {
  if (!deps.operations) return error(503, 'unavailable');
  const sessionId = parseSessionId(body);
  if (!sessionId) return error(400, 'invalid_request');
  const existing = await fetchPortalSessionRow(deps, sessionId, options.allowWerewolf === true);
  if (!existing) return error(404, 'not_found');
  const outcome = await invoke(deps.operations, sessionId);
  if (outcome.status !== 'ok' || !outcome.session) return mutationError(outcome.status);
  await recordPortalAction(deps, {
    sessionId: outcome.session.id,
    actorUserId: actor.userId,
    action,
  });
  return sessionResponse(deps, actor, outcome.session, extra(outcome));
}

async function handleCreate(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  if (!deps.operations) return error(503, 'unavailable');
  const idempotencyKey = parseIdempotencyKey(body);
  if (!idempotencyKey) return error(400, 'invalid_request');
  const replay = await replayByIdempotencyKey(deps, actor, idempotencyKey);
  if (replay) return replay;

  const channelId = body['channelId'];
  if (typeof channelId !== 'string' || !DISCORD_ID_PATTERN.test(channelId)) {
    return error(400, 'invalid_request');
  }
  const voiceChannelId = body['voiceChannelId'] ?? null;
  if (
    voiceChannelId !== null &&
    (typeof voiceChannelId !== 'string' || !DISCORD_ID_PATTERN.test(voiceChannelId))
  ) {
    return error(400, 'invalid_request');
  }
  const mapId = body['mapId'] ?? null;
  if (
    mapId !== null &&
    (typeof mapId !== 'string' || !VALORANT_MAPS.some(([id]) => id === mapId))
  ) {
    return error(400, 'invalid_request');
  }
  const mode = body['mode'] ?? 'RANDOM';
  if (mode !== 'RANDOM' && mode !== 'TACTICAL' && mode !== 'WEREWOLF') {
    return error(400, 'invalid_request');
  }
  // 人狼部屋にマップは無い (Discord 作成と同じ)。マップ付きは弾く
  if (mode === 'WEREWOLF' && mapId !== null) return error(400, 'invalid_request');

  const outcome = await deps.operations.createSession(actor, {
    mode,
    mapId: mapId as string | null,
    channelId,
    voiceChannelId: voiceChannelId as string | null,
    vcAutoJoin: body['vcAutoJoin'] === true,
    trollOff: body['trollOff'] === true,
  });
  if (outcome.status !== 'ok' || !outcome.session) return mutationError(outcome.status);
  await recordPortalAction(deps, {
    sessionId: outcome.session.id,
    actorUserId: actor.userId,
    action: 'create',
    idempotencyKey,
  });
  return sessionResponse(deps, actor, outcome.session);
}

async function handleManage(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  const action = body['action'];
  const targetUserId = body['targetUserId'];
  if (
    (action !== 'add' && action !== 'remove') ||
    typeof targetUserId !== 'string' ||
    !DISCORD_ID_PATTERN.test(targetUserId)
  ) {
    return error(400, 'invalid_request');
  }
  // VC 在室者の一括追加は初版対象外 (推奨セット⑦)。個別追加・削除のみ。
  const target = await deps.guild.getMember(targetUserId).catch(() => null);
  if (!target) return error(400, 'target_not_in_guild');
  return runSessionMutation(
    deps,
    actor,
    body,
    `manage_${action}`,
    (operations, sessionId) =>
      operations.manageParticipants(actor, sessionId, action, targetUserId),
    () => ({}),
    { allowWerewolf: true },
  );
}

async function handleReroll(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  if (!deps.operations) return error(503, 'unavailable');
  const idempotencyKey = parseIdempotencyKey(body);
  if (!idempotencyKey) return error(400, 'invalid_request');
  const sessionId = parseSessionId(body);
  if (!sessionId) return error(400, 'invalid_request');
  if (deps.actions) {
    const replayedSessionId = await deps.actions.findSessionIdByIdempotencyKey(idempotencyKey);
    if (replayedSessionId) {
      const row = await fetchPortalSessionRow(deps, replayedSessionId);
      if (row) {
        return sessionResponse(deps, actor, row, {
          idempotentReplay: true,
          newSessionId: row.id,
          previousSessionId: sessionId,
        });
      }
    }
  }
  const existing = await fetchPortalSessionRow(deps, sessionId);
  if (!existing) return error(404, 'not_found');
  const outcome = await deps.operations.rerollSession(actor, sessionId);
  if (outcome.status !== 'ok' || !outcome.session) return mutationError(outcome.status);
  await recordPortalAction(deps, {
    sessionId: outcome.session.id,
    actorUserId: actor.userId,
    action: 'reroll',
    idempotencyKey,
  });
  return sessionResponse(deps, actor, outcome.session, {
    newSessionId: outcome.session.id,
    previousSessionId: sessionId,
  });
}

// ---------------------------------------------------------------------------
// S6-W-H: 人狼ハンドラ
//
// 人狼の状態・認可・秘匿は人狼 operations (valorant-portal-werewolf.ts)
// と S4 の repository / サービスが担保する。ここでは入力検証、戻り値の
// HTTP 写像、操作主体の記録だけを行う。部屋 view を返す応答には秘密の
// 縛りを含めない (secret ルートだけが、本人検証を通過したときに
// 縛り文を返す)。
// ---------------------------------------------------------------------------

async function runWerewolfMutation(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
  action: string,
  invoke: (
    werewolf: ValorantPortalWerewolfOperations,
    sessionId: string,
  ) => Promise<ValorantPortalWerewolfOutcome>,
): Promise<ValorantPortalResponse> {
  if (!deps.werewolf) return error(503, 'unavailable');
  const sessionId = parseSessionId(body);
  if (!sessionId) return error(400, 'invalid_request');
  const outcome = await invoke(deps.werewolf, sessionId);
  if (outcome.status !== 'ok') return mutationError(outcome.status);
  await recordPortalAction(deps, {
    sessionId,
    actorUserId: actor.userId,
    action,
  });
  return ok({
    werewolfEnabled: true,
    view: outcome.view,
    ...(outcome.assignmentFailed
      ? { assignmentFailed: true, assignmentCode: outcome.assignmentCode ?? null }
      : {}),
    ...(outcome.expired ? { expired: true } : {}),
  });
}

async function handleWerewolfGet(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  if (!deps.werewolf) return error(503, 'unavailable');
  const sessionId = parseSessionId(body);
  if (!sessionId) return error(400, 'invalid_request');
  const outcome = await deps.werewolf.getRoom(actor, sessionId);
  if (outcome.status !== 'ok') return mutationError(outcome.status);
  return ok({ werewolfEnabled: true, view: outcome.view });
}

async function handleWerewolfSecret(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  if (!deps.werewolf) return error(503, 'unavailable');
  const sessionId = parseSessionId(body);
  if (!sessionId) return error(400, 'invalid_request');
  const outcome = await deps.werewolf.getSecret(actor, sessionId);
  if (outcome.status !== 'ok') return mutationError(outcome.status);
  return ok({ werewolfEnabled: true, secret: outcome.secret });
}

async function handleWerewolfVote(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  const targetUserId = body['targetUserId'];
  if (typeof targetUserId !== 'string' || !DISCORD_ID_PATTERN.test(targetUserId)) {
    return error(400, 'invalid_request');
  }
  return runWerewolfMutation(deps, actor, body, 'werewolf_vote', (werewolf, sessionId) =>
    werewolf.castVote(actor, sessionId, targetUserId),
  );
}

// ---------------------------------------------------------------------------
// S9-3: 縛りガチャ結果の投稿ハンドラ
//
// 入力検証と戻り値の HTTP 写像だけを行い、Embed の組み立て・
// チャンネルの投稿可否・冪等キーの保持は実体
// (valorant-portal-troll.ts) が担う。検証上限は ivrm-web 側の
// 正本 (参加者最大 5、項目文最大 100 字) に揃える。
// ---------------------------------------------------------------------------

/** 抽選の参加者上限 (ivrm-web の TROLL_MAX_PARTICIPANTS と同じ) */
export const VALORANT_PORTAL_TROLL_MAX_ASSIGNMENTS = 5;
/** トロール文の上限 (ivrm-web の項目マスタ上限と同じ) */
export const VALORANT_PORTAL_TROLL_TEXT_MAX_LENGTH = 100;
/** 参加者名の上限 (表示名・ゲスト名の実用上限) */
export const VALORANT_PORTAL_TROLL_NAME_MAX_LENGTH = 100;

function isTrollRarity(value: unknown): value is ValorantPortalTrollRarity {
  return value === 'normal' || value === 'rare' || value === 'super_rare' || value === 'ultra_rare';
}

function isTrollCategory(value: unknown): value is ValorantPortalTrollCategory {
  return value === 'troll' || value === 'punishment' || value === 'settings' || value === 'custom';
}

function parseTrollAssignments(value: unknown): ValorantPortalTrollAssignment[] | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > VALORANT_PORTAL_TROLL_MAX_ASSIGNMENTS
  ) {
    return null;
  }
  const assignments: ValorantPortalTrollAssignment[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const participantName = entry['participantName'];
    if (
      typeof participantName !== 'string' ||
      participantName.trim().length === 0 ||
      participantName.length > VALORANT_PORTAL_TROLL_NAME_MAX_LENGTH
    ) {
      return null;
    }
    const trollRaw = entry['troll'];
    if (trollRaw === null) {
      assignments.push({ participantName, troll: null });
      continue;
    }
    if (!isRecord(trollRaw)) return null;
    const text = trollRaw['text'];
    const rarity = trollRaw['rarity'];
    const category = trollRaw['category'];
    if (
      typeof text !== 'string' ||
      text.trim().length === 0 ||
      text.length > VALORANT_PORTAL_TROLL_TEXT_MAX_LENGTH ||
      !isTrollRarity(rarity) ||
      !isTrollCategory(category)
    ) {
      return null;
    }
    assignments.push({ participantName, troll: { text, rarity, category } });
  }
  return assignments;
}

async function handleTrollPostResult(
  deps: ValorantPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<ValorantPortalResponse> {
  if (!deps.troll) return error(503, 'unavailable');
  const channelId = body['channelId'];
  if (typeof channelId !== 'string' || !DISCORD_ID_PATTERN.test(channelId)) {
    return error(400, 'invalid_request');
  }
  const idempotencyKey = parseIdempotencyKey(body);
  if (!idempotencyKey) return error(400, 'invalid_request');
  const assignments = parseTrollAssignments(body['assignments']);
  if (!assignments) return error(400, 'invalid_request');
  const outcome = await deps.troll.postResult(actor, { channelId, idempotencyKey, assignments });
  if (outcome.status !== 'ok') return mutationError(outcome.status);
  return ok({
    channelId,
    messageId: outcome.messageId,
    ...(outcome.alreadyPosted ? { alreadyPosted: true } : {}),
  });
}

export const VALORANT_PORTAL_ROUTES = [
  `${VALORANT_PORTAL_API_PREFIX}/channels`,
  `${VALORANT_PORTAL_API_PREFIX}/voice-members`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/list`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/get`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/create`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/join`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/leave`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/troll-off`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/manage`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/draw`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/reroll`,
  `${VALORANT_PORTAL_API_PREFIX}/sessions/cancel`,
  `${VALORANT_PORTAL_API_PREFIX}/stats`,
  `${VALORANT_PORTAL_API_PREFIX}/history`,
  `${VALORANT_PORTAL_API_PREFIX}/troll/post-result`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/get`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/secret`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/start`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/vote-open`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/vote`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/close`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/abort`,
  `${VALORANT_PORTAL_API_PREFIX}/werewolf/punishment-retry`,
] as const;

/**
 * 認証済みリクエストの処理本体。署名検証はサーバー層
 * (`valorant-portal-server.ts`) が先に行う前提で、ここでは body の
 * actor を検証し、Guild メンバーでない actor を即時拒否する。
 * 例外は投げず、内部エラーは `unavailable` に倒す (詳細は出さない)。
 */
export async function handleValorantPortalRequest(
  deps: ValorantPortalDeps,
  pathname: string,
  body: unknown,
): Promise<ValorantPortalResponse> {
  if (!isRecord(body)) return error(400, 'invalid_request');
  const actorId = body['actorDiscordUserId'];
  if (typeof actorId !== 'string' || !DISCORD_ID_PATTERN.test(actorId)) {
    return error(400, 'invalid_request');
  }
  let actor: ValorantPortalMemberInfo | null;
  try {
    actor = await deps.guild.getMember(actorId);
  } catch {
    return error(503, 'unavailable');
  }
  if (!actor) return error(403, 'actor_not_in_guild');
  try {
    switch (pathname) {
      case `${VALORANT_PORTAL_API_PREFIX}/channels`:
        return await handleChannels(deps);
      case `${VALORANT_PORTAL_API_PREFIX}/voice-members`:
        return await handleVoiceMembers(deps);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/list`:
        return await handleSessionsList(deps, actor);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/get`:
        return await handleSessionsGet(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/stats`:
        return await handleStats(deps);
      case `${VALORANT_PORTAL_API_PREFIX}/history`:
        return await handleHistory(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/troll/post-result`:
        return await handleTrollPostResult(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/create`:
        return await handleCreate(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/join`:
        return await runSessionMutation(
          deps,
          actor,
          body,
          'join',
          (ops, id) => ops.joinSession(actor, id),
          () => ({}),
          { allowWerewolf: true },
        );
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/leave`:
        return await runSessionMutation(
          deps,
          actor,
          body,
          'leave',
          (ops, id) => ops.leaveSession(actor, id),
          () => ({}),
          { allowWerewolf: true },
        );
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/troll-off`:
        return await runSessionMutation(deps, actor, body, 'troll_off', (ops, id) =>
          ops.toggleTrollOff(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/manage`:
        return await handleManage(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/draw`:
        return await runSessionMutation(deps, actor, body, 'draw', (ops, id) =>
          ops.drawSession(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/reroll`:
        return await handleReroll(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/sessions/cancel`:
        return await runSessionMutation(
          deps,
          actor,
          body,
          'cancel',
          (ops, id) => ops.cancelSession(actor, id),
          () => ({}),
          { allowWerewolf: true },
        );
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/get`:
        return await handleWerewolfGet(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/secret`:
        return await handleWerewolfSecret(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/start`:
        return await runWerewolfMutation(deps, actor, body, 'werewolf_start', (ww, id) =>
          ww.start(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/vote-open`:
        return await runWerewolfMutation(deps, actor, body, 'werewolf_vote_open', (ww, id) =>
          ww.openVote(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/vote`:
        return await handleWerewolfVote(deps, actor, body);
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/close`:
        return await runWerewolfMutation(deps, actor, body, 'werewolf_close', (ww, id) =>
          ww.closeRoom(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/abort`:
        return await runWerewolfMutation(deps, actor, body, 'werewolf_abort', (ww, id) =>
          ww.abortRoom(actor, id),
        );
      case `${VALORANT_PORTAL_API_PREFIX}/werewolf/punishment-retry`:
        return await runWerewolfMutation(deps, actor, body, 'werewolf_punishment_retry', (ww, id) =>
          ww.retryPunishment(actor, id),
        );
      default:
        return error(404, 'not_found');
    }
  } catch {
    return error(503, 'unavailable');
  }
}
