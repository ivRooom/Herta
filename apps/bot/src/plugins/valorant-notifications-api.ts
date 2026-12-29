import { createHmac, randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  escapeMarkdown,
} from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';
import {
  VALORANT_STORE_EMBED_COLOR,
  formatValorantVp,
  valorantTierEmbedColor,
} from './valorant-store-api.js';

/**
 * VALORANT ストア通知の Herta 側モジュール (Herta #1202、
 * ivrm-web #2473 S10-5 の Herta 側スライス S10-5d)。
 *
 * 投稿の正本は ivrm-web の Bot API (S10-5c、ivrm-web #3223):
 *   POST /valorant/bot/store/notifications/claim        { limit? }
 *   POST /valorant/bot/store/notifications/ack          { memberId, storeDate, messageId }
 *   POST /valorant/bot/store/notifications/fail         { memberId, storeDate }
 *   POST /valorant/bot/store/notification-settings/get
 *   POST /valorant/bot/store/notification-settings/update
 * API 側の朝の評価 (S10-5a) が台帳へ file した payload を、
 * このモジュールの worker が claim → スレッドへ投稿 → ack する。
 * 設定の読み書きも同じ Bot API 経由で、ポータルと同一の行が
 * 正本になる (二重管理はしない)。
 *
 * 署名とシークレットは既存のストア Bot API と完全共通
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の
 * HMAC-SHA256、HERTA_TROLL_BOT_SECRET)。新規シークレット・
 * 新規フラグは持たず、有効・無効の正本はポータル側フラグ
 * VALORANT_STORE_ENABLED (OFF の間は API が 404
 * valorant_store_disabled を返す)。
 *
 * claim / ack / fail の署名 body に載る discordUserId は投稿
 * worker 自身 (Bot のユーザー ID) で、台帳の行は memberId で
 * 特定する (API 側もその前提で claim 系は invoker を見ない)。
 * 設定 get / update はコマンド実行者本人の ID を送り、API 側も
 * その ID の設定しか読み書きできない (構造的なプライバシー)。
 *
 * 冪等性は台帳側の設計 (設計書 §6): claim リース 10 分と
 * sent 終端で実質一意だが、投稿成功直後に ack が届かない
 * 場合だけ二重投稿がありうる (at-least-once)。worker は
 * claim → 投稿 → ack を間を置かず一連で実行して窓を最小化
 * する。投稿の恒久エラー (スレッド不明・権限なし等) は
 * fail で台帳から外し、一時エラーは ack / fail せずリース
 * 切れの再 claim に委ねる。
 *
 * 失敗はすべて fail-soft: HTTP エラー・タイムアウト・応答
 * 不正は unavailable として返し、例外は投げない (投稿の
 * 恒久エラーだけは呼び出し側が fail へ振り分けられるよう
 * ValorantNotificationPermanentPostError で区別する)。
 */

export const VALORANT_NOTIFICATIONS_CLAIM_PATH = '/valorant/bot/store/notifications/claim';
export const VALORANT_NOTIFICATIONS_ACK_PATH = '/valorant/bot/store/notifications/ack';
export const VALORANT_NOTIFICATIONS_FAIL_PATH = '/valorant/bot/store/notifications/fail';
export const VALORANT_NOTIFICATION_SETTINGS_GET_PATH =
  '/valorant/bot/store/notification-settings/get';
export const VALORANT_NOTIFICATION_SETTINGS_UPDATE_PATH =
  '/valorant/bot/store/notification-settings/update';

/**
 * ナイトマーケット開始の全体告知 (H1、Herta #1315、ivrm-web
 * #3532 W2)。Bot API は告知専用テーブル (migration 0175)
 * の claim / ack / fail で、朝の per-member 台帳とは別物。
 * 署名とシークレットは通知 claim と完全共通。
 */
export const VALORANT_ANNOUNCEMENTS_CLAIM_PATH = '/valorant/bot/store/announcements/claim';
export const VALORANT_ANNOUNCEMENTS_ACK_PATH = '/valorant/bot/store/announcements/ack';
export const VALORANT_ANNOUNCEMENTS_FAIL_PATH = '/valorant/bot/store/announcements/fail';

/**
 * この経路専用のタイムアウト。claim / ack / 設定はいずれも
 * API 側の DB だけで完結するが、開始に Riot 側処理を含む
 * モバイルログインと揃えてストア表示と同じ 60 秒に統一する。
 */
export const VALORANT_NOTIFICATIONS_FETCH_TIMEOUT_MS = 60_000;

/** 1 回の claim で受け取る上限。API 側の既定 (20) と揃える */
export const VALORANT_NOTIFICATIONS_CLAIM_LIMIT = 20;

/** Bot API の接続設定はトロール／ストアと共通 (env 変数・シークレットを共有する) */
export type ValorantNotificationsApiConfig = ValorantTrollApiConfig;
export const resolveValorantNotificationsApiConfig = resolveValorantTrollApiConfig;

// ---------------------------------------------------------------------------
// 契約型 (ivrm-web S10-5a の payload / S10-5c の応答が正本)
// ---------------------------------------------------------------------------

export type ValorantNotificationMode = 'a' | 'b' | 'c';

export interface ValorantNotificationItemView {
  section: 'daily' | 'night_market';
  name: string | null;
  iconUrl: string | null;
  tierName: string | null;
  tierIconUrl: string | null;
  tierColor: string | null;
  costVp: number | null;
  baseCostVp: number | null;
  discountPercent: number | null;
}

/**
 * 評価時点で凍結された投稿内容 (設計書 §6)。名前・アイコン・
 * ティアは評価時点でカタログ解決した値が埋まり、未解決は
 * null (描画側が ID 表示に落とす fail-soft)。動画リンクは
 * payload に含まれないため、通知投稿には付けない。
 */
export interface ValorantNotificationPayloadView {
  version: 1;
  mode: ValorantNotificationMode;
  mention: boolean;
  discordUserId: string;
  riotIdName: string | null;
  riotIdTag: string | null;
  storeDate: string;
  tierThreshold: { uuid: string; name: string | null } | null;
  items: ValorantNotificationItemView[];
}

export interface ValorantClaimedNotificationView {
  memberId: string;
  storeDate: string;
  mode: ValorantNotificationMode;
  payload: ValorantNotificationPayloadView;
}

export type ValorantNotificationSettingsMode = 'off' | ValorantNotificationMode;

export interface ValorantNotificationSettingsView {
  mode: ValorantNotificationSettingsMode;
  mention: boolean;
  tierThresholdUuid: string | null;
  excludeNoEffects: boolean;
}

export interface ValorantNotificationTierOption {
  uuid: string;
  name: string;
  rank: number;
}

// ---------------------------------------------------------------------------
// 全体告知の契約型 (ivrm-web W2 の payload / claim 応答が正本)
// ---------------------------------------------------------------------------

/** 全体告知の種別。v1 はナイトマーケット開始のみ */
export type ValorantStoreAnnouncementKind = 'night_market_started';

/**
 * 検知時点で凍結された告知内容。個人データ・オファーの
 * 中身は一切入らず、開始日だけが投稿文に載る。periodKey
 * は `night_market:<開始日>` で、告知テーブルの主キーと
 * 重複防止の鍵を兼ねる。
 */
export interface ValorantStoreAnnouncementPayloadView {
  version: 1;
  kind: ValorantStoreAnnouncementKind;
  periodKey: string;
  storeDate: string;
}

export interface ValorantClaimedAnnouncementView {
  periodKey: string;
  kind: ValorantStoreAnnouncementKind;
  payload: ValorantStoreAnnouncementPayloadView;
}

// ---------------------------------------------------------------------------
// Bot API クライアント (ストア表示と同じ署名形式)
// ---------------------------------------------------------------------------

export interface ValorantNotificationsApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * トロール Bot API と同じ署名形式で signed request を構築する。
 * ネットワーク I/O を含まないため単体テストで検証できる。
 * 経路ごとに pathname が変わるため、署名も pathname 単位で作る。
 */
export function buildValorantNotificationsApiRequest(
  config: ValorantNotificationsApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { timestamp?: string; eventId?: string } = {},
): ValorantNotificationsApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `vnt-${randomUUID()}`;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${path}.${body}`)
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${path}`,
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-IVRM-Timestamp': timestamp,
        'X-IVRM-Event-Id': eventId,
        'X-IVRM-Signature': signature,
      },
      body,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function asBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

export type ValorantNotificationsUnavailable = {
  status: 'unavailable';
  httpStatus: number;
  code: string | null;
};

function unavailable(httpStatus: number, code: string | null): ValorantNotificationsUnavailable {
  return { status: 'unavailable', httpStatus, code };
}

function errorCode(data: Record<string, unknown> | null): string | null {
  return data && typeof data['code'] === 'string' ? (data['code'] as string) : null;
}

function isStoreDisabled(httpStatus: number, data: Record<string, unknown> | null): boolean {
  return httpStatus === 404 && errorCode(data) === 'valorant_store_disabled';
}

async function postNotificationsApi(
  config: ValorantNotificationsApiConfig,
  path: string,
  fields: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<{ httpStatus: number; data: Record<string, unknown> | null }> {
  const request = buildValorantNotificationsApiRequest(config, path, fields);
  const response = await fetcher(request.url, {
    ...request.init,
    signal: AbortSignal.timeout(VALORANT_NOTIFICATIONS_FETCH_TIMEOUT_MS),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { httpStatus: response.status, data };
}

// ---------------------------------------------------------------------------
// claim / ack / fail (投稿 worker の台帳操作)
// ---------------------------------------------------------------------------

function parseNotificationItem(value: unknown): ValorantNotificationItemView | null {
  if (!isRecord(value)) return null;
  const section = value['section'];
  if (section !== 'daily' && section !== 'night_market') return null;
  return {
    section,
    name: asStringOrNull(value['name']),
    iconUrl: asStringOrNull(value['iconUrl']),
    tierName: asStringOrNull(value['tierName']),
    tierIconUrl: asStringOrNull(value['tierIconUrl']),
    tierColor: asStringOrNull(value['tierColor']),
    costVp: asNumberOrNull(value['costVp']),
    baseCostVp: asNumberOrNull(value['baseCostVp']),
    discountPercent: asNumberOrNull(value['discountPercent']),
  };
}

function parseNotificationPayload(value: unknown): ValorantNotificationPayloadView | null {
  if (!isRecord(value)) return null;
  if (value['version'] !== 1) return null;
  const mode = value['mode'];
  if (mode !== 'a' && mode !== 'b' && mode !== 'c') return null;
  const mention = asBoolean(value['mention']);
  const discordUserId = asNonEmptyString(value['discordUserId']);
  const storeDate = asNonEmptyString(value['storeDate']);
  if (mention === null || !discordUserId || !storeDate) return null;
  if (!Array.isArray(value['items'])) return null;
  const items: ValorantNotificationItemView[] = [];
  for (const entry of value['items']) {
    const item = parseNotificationItem(entry);
    if (!item) return null;
    items.push(item);
  }
  let tierThreshold: ValorantNotificationPayloadView['tierThreshold'] = null;
  const rawThreshold = value['tierThreshold'];
  if (rawThreshold !== null && rawThreshold !== undefined) {
    if (!isRecord(rawThreshold)) return null;
    const uuid = asNonEmptyString(rawThreshold['uuid']);
    if (!uuid) return null;
    tierThreshold = { uuid, name: asStringOrNull(rawThreshold['name']) };
  }
  return {
    version: 1,
    mode,
    mention,
    discordUserId,
    riotIdName: asStringOrNull(value['riotIdName']),
    riotIdTag: asStringOrNull(value['riotIdTag']),
    storeDate,
    tierThreshold,
    items,
  };
}

function parseClaimedNotification(value: unknown): ValorantClaimedNotificationView | null {
  if (!isRecord(value)) return null;
  const memberId = asNonEmptyString(value['memberId']);
  const storeDate = asNonEmptyString(value['storeDate']);
  const mode = value['mode'];
  if (!memberId || !storeDate) return null;
  if (mode !== 'a' && mode !== 'b' && mode !== 'c') return null;
  const payload = parseNotificationPayload(value['payload']);
  if (!payload) return null;
  return { memberId, storeDate, mode, payload };
}

export interface ValorantNotificationClaimResult {
  notifications: ValorantClaimedNotificationView[];
  /** 形が崩れていて読み飛ばした件数 (台帳側ではリース切れ後に再 claim される) */
  skipped: number;
}

/**
 * claim の 200 応答を検証する。エンベロープ自体が崩れて
 * いたら null (= fail-soft 対象)。個別の行が崩れている
 * 場合はその行だけ読み飛ばす: 1 件の不正でその朝の全員分
 * が止まらないようにするためで、読み飛ばした行は台帳側で
 * claimed のまま残り、リース切れ後に再 claim される。
 */
export function parseValorantNotificationClaimResponse(
  data: Record<string, unknown> | null,
): ValorantNotificationClaimResult | null {
  if (!data || data['status'] !== 'ok') return null;
  if (!Array.isArray(data['notifications'])) return null;
  const notifications: ValorantClaimedNotificationView[] = [];
  let skipped = 0;
  for (const entry of data['notifications']) {
    const parsed = parseClaimedNotification(entry);
    if (parsed) notifications.push(parsed);
    else skipped += 1;
  }
  return { notifications, skipped };
}

export type ValorantNotificationClaimFetchResult =
  | { status: 'ok'; claim: ValorantNotificationClaimResult }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 台帳の pending (とリース切れ claimed) を claim する。
 * identity は投稿 worker 自身の ID で、API 側は claim の
 * 対象行を memberId で特定する。ここでは例外を投げない。
 */
export async function claimValorantStoreNotifications(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string; limit?: number },
  fetcher: typeof fetch = fetch,
): Promise<ValorantNotificationClaimFetchResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_NOTIFICATIONS_CLAIM_PATH,
      {
        discordUserId: input.discordUserId,
        guildId: input.guildId,
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  const claim = parseValorantNotificationClaimResponse(posted.data);
  if (!claim) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', claim };
}

export type ValorantNotificationAckResult =
  | { status: 'ok'; alreadySent: boolean }
  | { status: 'not_claimed' }
  | { status: 'not_found' }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 投稿完了を台帳へ記録する。冪等な再送は alreadySent の
 * 成功として返る (投稿は記録済みという意味で成功)。
 * ここでは例外を投げない。
 */
export async function ackValorantStoreNotification(
  config: ValorantNotificationsApiConfig,
  input: {
    discordUserId: string;
    guildId: string;
    memberId: string;
    storeDate: string;
    messageId: string;
  },
  fetcher: typeof fetch = fetch,
): Promise<ValorantNotificationAckResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_NOTIFICATIONS_ACK_PATH,
      {
        discordUserId: input.discordUserId,
        guildId: input.guildId,
        memberId: input.memberId,
        storeDate: input.storeDate,
        messageId: input.messageId,
      },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    const code = errorCode(posted.data);
    if (posted.httpStatus === 409 && code === 'notification_not_claimed')
      return { status: 'not_claimed' };
    if (posted.httpStatus === 404 && code === 'notification_not_found')
      return { status: 'not_found' };
    return unavailable(posted.httpStatus, code);
  }
  if (!posted.data || posted.data['status'] !== 'ok' || posted.data['state'] !== 'sent')
    return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', alreadySent: posted.data['alreadySent'] === true };
}

export type ValorantNotificationFailResult =
  | { status: 'ok'; alreadyFailed: boolean }
  | { status: 'already_sent' }
  | { status: 'not_claimed' }
  | { status: 'not_found' }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 恒久的に届けられない claim を台帳の failed へ落とす。
 * 一時エラーの報告には使わない (そちらはリース切れの
 * 再 claim に委ねる)。ここでは例外を投げない。
 */
export async function failValorantStoreNotification(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string; memberId: string; storeDate: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantNotificationFailResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_NOTIFICATIONS_FAIL_PATH,
      {
        discordUserId: input.discordUserId,
        guildId: input.guildId,
        memberId: input.memberId,
        storeDate: input.storeDate,
      },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    const code = errorCode(posted.data);
    if (posted.httpStatus === 409 && code === 'notification_already_sent')
      return { status: 'already_sent' };
    if (posted.httpStatus === 409 && code === 'notification_not_claimed')
      return { status: 'not_claimed' };
    if (posted.httpStatus === 404 && code === 'notification_not_found')
      return { status: 'not_found' };
    return unavailable(posted.httpStatus, code);
  }
  if (!posted.data || posted.data['status'] !== 'ok' || posted.data['state'] !== 'failed')
    return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', alreadyFailed: posted.data['alreadyFailed'] === true };
}

// ---------------------------------------------------------------------------
// 全体告知の claim / ack / fail (告知投稿 worker の台帳操作)
// ---------------------------------------------------------------------------

const VALORANT_ANNOUNCEMENT_PERIOD_KEY_PATTERN = /^night_market:\d{4}-\d{2}-\d{2}$/;

function parseAnnouncementPayload(value: unknown): ValorantStoreAnnouncementPayloadView | null {
  if (!isRecord(value)) return null;
  if (value['version'] !== 1) return null;
  if (value['kind'] !== 'night_market_started') return null;
  const periodKey = asNonEmptyString(value['periodKey']);
  const storeDate = asNonEmptyString(value['storeDate']);
  if (!periodKey || !storeDate) return null;
  // 期間キーと開始日は一致しなければならず、キー自体も
  // API 側と同じ `night_market:YYYY-MM-DD` 形に限る。
  if (!VALORANT_ANNOUNCEMENT_PERIOD_KEY_PATTERN.test(periodKey)) return null;
  if (periodKey !== `night_market:${storeDate}`) return null;
  return { version: 1, kind: 'night_market_started', periodKey, storeDate };
}

function parseClaimedAnnouncement(value: unknown): ValorantClaimedAnnouncementView | null {
  if (!isRecord(value)) return null;
  const periodKey = asNonEmptyString(value['periodKey']);
  const kind = value['kind'];
  if (!periodKey || kind !== 'night_market_started') return null;
  const payload = parseAnnouncementPayload(value['payload']);
  if (!payload) return null;
  if (payload.periodKey !== periodKey) return null;
  return { periodKey, kind: 'night_market_started', payload };
}

/**
 * announcements claim の 200 応答を検証する。エンベロープ
 * 自体が崩れていたら null (= fail-soft 対象)。告知は
 * 1 期間に 1 件しか claim しないため、行単位のスキップは
 * ない: 形が崩れていたら全体を無効としてリース切れの
 * 再 claim に委ねる。
 */
export function parseValorantAnnouncementClaimResponse(
  data: Record<string, unknown> | null,
): { announcement: ValorantClaimedAnnouncementView | null } | null {
  if (!data || data['status'] !== 'ok') return null;
  if (!('announcement' in data)) return null;
  const raw = data['announcement'];
  if (raw === null) return { announcement: null };
  const parsed = parseClaimedAnnouncement(raw);
  if (!parsed) return null;
  return { announcement: parsed };
}

export type ValorantAnnouncementClaimFetchResult =
  | { status: 'ok'; announcement: ValorantClaimedAnnouncementView | null }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 未投稿の告知を最古 1 件だけ claim する。業務入力はなく、
 * 署名 body には通知 claim と同じく worker 自身の ID を
 * 載せる (API 側は claim の対象行を periodKey で特定する)。
 * ここでは例外を投げない。
 */
export async function claimValorantStoreAnnouncement(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantAnnouncementClaimFetchResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_ANNOUNCEMENTS_CLAIM_PATH,
      { discordUserId: input.discordUserId, guildId: input.guildId },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  const claim = parseValorantAnnouncementClaimResponse(posted.data);
  if (!claim) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', announcement: claim.announcement };
}

export type ValorantAnnouncementAckResult =
  | { status: 'ok'; alreadySent: boolean }
  | { status: 'not_claimed' }
  | { status: 'not_found' }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 告知の投稿完了を台帳へ記録する。冪等な再送は alreadySent
 * の成功として返る。ここでは例外を投げない。
 */
export async function ackValorantStoreAnnouncement(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string; periodKey: string; messageId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantAnnouncementAckResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_ANNOUNCEMENTS_ACK_PATH,
      {
        discordUserId: input.discordUserId,
        guildId: input.guildId,
        periodKey: input.periodKey,
        messageId: input.messageId,
      },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    const code = errorCode(posted.data);
    if (posted.httpStatus === 409 && code === 'announcement_not_claimed')
      return { status: 'not_claimed' };
    if (posted.httpStatus === 404 && code === 'announcement_not_found')
      return { status: 'not_found' };
    return unavailable(posted.httpStatus, code);
  }
  if (!posted.data || posted.data['status'] !== 'ok' || posted.data['state'] !== 'sent')
    return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', alreadySent: posted.data['alreadySent'] === true };
}

export type ValorantAnnouncementFailResult =
  | { status: 'ok'; alreadyFailed: boolean }
  | { status: 'already_sent' }
  | { status: 'not_claimed' }
  | { status: 'not_found' }
  | { status: 'disabled' }
  | ValorantNotificationsUnavailable;

/**
 * 恒久的に届けられない claim を台帳の failed へ落とす。
 * 一時エラーの報告には使わない (そちらはリース切れの
 * 再 claim に委ねる)。ここでは例外を投げない。
 */
export async function failValorantStoreAnnouncement(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string; periodKey: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantAnnouncementFailResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_ANNOUNCEMENTS_FAIL_PATH,
      {
        discordUserId: input.discordUserId,
        guildId: input.guildId,
        periodKey: input.periodKey,
      },
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    const code = errorCode(posted.data);
    if (posted.httpStatus === 409 && code === 'announcement_already_sent')
      return { status: 'already_sent' };
    if (posted.httpStatus === 409 && code === 'announcement_not_claimed')
      return { status: 'not_claimed' };
    if (posted.httpStatus === 404 && code === 'announcement_not_found')
      return { status: 'not_found' };
    return unavailable(posted.httpStatus, code);
  }
  if (!posted.data || posted.data['status'] !== 'ok' || posted.data['state'] !== 'failed')
    return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', alreadyFailed: posted.data['alreadyFailed'] === true };
}

// ---------------------------------------------------------------------------
// 設定 get / update (/valorant notify 用)
// ---------------------------------------------------------------------------

function parseNotificationSettings(value: unknown): ValorantNotificationSettingsView | null {
  if (!isRecord(value)) return null;
  const mode = value['mode'];
  if (mode !== 'off' && mode !== 'a' && mode !== 'b' && mode !== 'c') return null;
  const mention = asBoolean(value['mention']);
  const excludeNoEffects = asBoolean(value['excludeNoEffects']);
  if (mention === null || excludeNoEffects === null) return null;
  const tierThresholdUuid = value['tierThresholdUuid'];
  if (tierThresholdUuid !== null && typeof tierThresholdUuid !== 'string') return null;
  return { mode, mention, tierThresholdUuid, excludeNoEffects };
}

function parseNotificationTiers(value: unknown): ValorantNotificationTierOption[] | null {
  if (!Array.isArray(value)) return null;
  const tiers: ValorantNotificationTierOption[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const uuid = asNonEmptyString(entry['uuid']);
    const name = asNonEmptyString(entry['name']);
    const rank = entry['rank'];
    if (!uuid || !name || typeof rank !== 'number' || !Number.isInteger(rank)) return null;
    tiers.push({ uuid, name, rank });
  }
  return tiers.sort((a, b) => a.rank - b.rank);
}

export type ValorantNotificationSettingsFetchResult =
  | {
      status: 'ok';
      settings: ValorantNotificationSettingsView;
      tiers: ValorantNotificationTierOption[];
    }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | ValorantNotificationsUnavailable;

/** 実行者本人の現在の通知設定とティア選択肢を取る。ここでは例外を投げない */
export async function fetchValorantNotificationSettings(
  config: ValorantNotificationsApiConfig,
  input: { discordUserId: string; guildId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantNotificationSettingsFetchResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_NOTIFICATION_SETTINGS_GET_PATH,
      input,
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    if (posted.httpStatus === 404 && errorCode(posted.data) === 'member_not_found')
      return { status: 'member_not_found' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  if (!posted.data || posted.data['status'] !== 'ok')
    return unavailable(posted.httpStatus, 'invalid_response');
  const settings = parseNotificationSettings(posted.data['settings']);
  const tiers = parseNotificationTiers(posted.data['tiers']);
  if (!settings || !tiers) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', settings, tiers };
}

export type ValorantNotificationSettingsUpdateResult =
  | { status: 'ok'; settings: ValorantNotificationSettingsView }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | { status: 'invalid' }
  | ValorantNotificationsUnavailable;

/**
 * 実行者本人の通知設定を部分更新する。送るのは patch に
 * 実際に存在するキーだけ (API 側は未知キーを 422 で拒否
 * するため、余分なキーは混ぜない)。tierThresholdUuid の
 * null は「未設定に戻す」の意味でそのまま送る。
 * ここでは例外を投げない。
 */
export async function updateValorantNotificationSettings(
  config: ValorantNotificationsApiConfig,
  input: {
    discordUserId: string;
    guildId: string;
    patch: Partial<ValorantNotificationSettingsView>;
  },
  fetcher: typeof fetch = fetch,
): Promise<ValorantNotificationSettingsUpdateResult> {
  const fields: Record<string, unknown> = {
    discordUserId: input.discordUserId,
    guildId: input.guildId,
  };
  if (input.patch.mode !== undefined) fields['mode'] = input.patch.mode;
  if (input.patch.mention !== undefined) fields['mention'] = input.patch.mention;
  if (input.patch.tierThresholdUuid !== undefined)
    fields['tierThresholdUuid'] = input.patch.tierThresholdUuid;
  if (input.patch.excludeNoEffects !== undefined)
    fields['excludeNoEffects'] = input.patch.excludeNoEffects;
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postNotificationsApi(
      config,
      VALORANT_NOTIFICATION_SETTINGS_UPDATE_PATH,
      fields,
      fetcher,
    );
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    if (isStoreDisabled(posted.httpStatus, posted.data)) return { status: 'disabled' };
    if (posted.httpStatus === 404 && errorCode(posted.data) === 'member_not_found')
      return { status: 'member_not_found' };
    if (posted.httpStatus === 422 && errorCode(posted.data) === 'invalid_request')
      return { status: 'invalid' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  if (!posted.data || posted.data['status'] !== 'ok')
    return unavailable(posted.httpStatus, 'invalid_response');
  const settings = parseNotificationSettings(posted.data['settings']);
  if (!settings) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', settings };
}

// ---------------------------------------------------------------------------
// 投稿の組み立て (payload → Discord メッセージ)
// ---------------------------------------------------------------------------

/** worker がスレッドへ送る 1 通分。content が空の通は Embed のみで送る */
export interface ValorantNotificationMessage {
  content: string;
  embeds: EmbedBuilder[];
  allowedMentions: { users: string[] };
}

/** storeDate (YYYY-MM-DD) を「M/D」表記にする。読めなければそのまま返す */
export function formatValorantStoreDateLabel(storeDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(storeDate);
  if (!match) return storeDate;
  return `${Number(match[2])}/${Number(match[3])}`;
}

function notificationSubject(payload: ValorantNotificationPayloadView): string {
  if (payload.mention) return `<@${payload.discordUserId}> さん`;
  if (payload.riotIdName)
    return `\`${escapeMarkdown(payload.riotIdName)}#${escapeMarkdown(payload.riotIdTag ?? '')}\` さん`;
  return 'メンバー';
}

function buildNotificationItemEmbed(
  item: ValorantNotificationItemView,
  options: { showSection: boolean },
): EmbedBuilder {
  const embed = new EmbedBuilder().setTitle(escapeMarkdown(item.name ?? '名称未取得のアイテム'));
  embed.setColor(
    valorantTierEmbedColor({
      name: item.tierName,
      iconUrl: item.tierIconUrl,
      highlightColor: item.tierColor,
    }),
  );
  if (item.iconUrl) embed.setImage(item.iconUrl);
  if (item.tierIconUrl) embed.setThumbnail(item.tierIconUrl);
  const lines: string[] = [];
  if (options.showSection)
    lines.push(item.section === 'daily' ? 'デイリーストア' : 'ナイトマーケット');
  if (item.tierName) lines.push(item.tierName);
  if (item.discountPercent !== null) lines.push(`**-${item.discountPercent}%**`);
  let price = `**${formatValorantVp(item.costVp)}**`;
  if (item.baseCostVp !== null && item.baseCostVp !== item.costVp)
    price += `（定価 ${formatValorantVp(item.baseCostVp)}）`;
  lines.push(price);
  embed.setDescription(lines.join('\n'));
  return embed;
}

/**
 * claim した 1 件を投稿メッセージ列に組み立てる。通常は
 * 1 通で、モード A でナイトマーケットがある場合だけ
 * 「ヘッダー＋デイリー」と「ナイトマーケット」の 2 通に
 * 分ける (Embed の上限 10 件/通に収めるため。デイリー 4 件
 * ＋ヘッダーでも、ナイトマーケット 6 件を同じ通には
 * 収めきれない)。メンションは payload の mention が
 * true のときだけ付け、許可リストもその通にだけ載せる。
 */
export function buildValorantNotificationMessages(
  claimed: ValorantClaimedNotificationView,
): ValorantNotificationMessage[] {
  const payload = claimed.payload;
  const dateLabel = formatValorantStoreDateLabel(payload.storeDate);
  const subject = notificationSubject(payload);
  const mentionUsers = payload.mention ? [payload.discordUserId] : [];
  if (payload.mode === 'a') {
    const dailyItems = payload.items.filter((item) => item.section === 'daily');
    const nightMarketItems = payload.items.filter((item) => item.section === 'night_market');
    const headerLines: string[] = [];
    if (payload.riotIdName)
      headerLines.push(
        `Riot ID: \`${escapeMarkdown(payload.riotIdName)}#${escapeMarkdown(payload.riotIdTag ?? '')}\``,
      );
    const header = new EmbedBuilder()
      .setColor(VALORANT_STORE_EMBED_COLOR)
      .setTitle('今日のストア')
      .setDescription(headerLines.join('\n') || '今日のオファー')
      .setFooter({
        text: '本人の通知設定（モードA）により投稿されています。設定の確認・変更は /valorant notify から',
      });
    const messages: ValorantNotificationMessage[] = [
      {
        content: `${subject}の今日のストア（${dateLabel}）`,
        embeds: [
          header,
          ...dailyItems.map((item) => buildNotificationItemEmbed(item, { showSection: false })),
        ],
        allowedMentions: { users: mentionUsers },
      },
    ];
    if (nightMarketItems.length > 0) {
      const nightHeader = new EmbedBuilder()
        .setColor(VALORANT_STORE_EMBED_COLOR)
        .setTitle('ナイトマーケット')
        .setDescription('開催中のオファー');
      messages.push({
        content: '',
        embeds: [
          nightHeader,
          ...nightMarketItems.map((item) =>
            buildNotificationItemEmbed(item, { showSection: false }),
          ),
        ],
        allowedMentions: { users: [] },
      });
    }
    return messages;
  }
  const content =
    payload.mode === 'b'
      ? `${subject}のほしいものリストのスキンが出ました（${dateLabel}）`
      : `${subject}のストアに${payload.tierThreshold?.name ?? '設定したティア'}以上のスキンが出ました（${dateLabel}）`;
  return [
    {
      content,
      embeds: payload.items.map((item) => buildNotificationItemEmbed(item, { showSection: true })),
      allowedMentions: { users: mentionUsers },
    },
  ];
}

// ---------------------------------------------------------------------------
// 全体告知の投稿の組み立て (H1、#1315)
// ---------------------------------------------------------------------------

/**
 * 告知メッセージのボタン customId プレフィックス。ストア
 * 表示 (`herta:valorant:store:v1:`、owner-only) とも
 * notify (`herta:valorant:notify:v1:`) とも競合しない。
 * 告知は誰のものでもないため customId に所有者を埋めず、
 * 誰が押しても押下者本人の NM を見る (owner 制限なし)。
 */
export const VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX =
  'herta:valorant:nightmarket-announce:v1:';

/** 告知のボタン。customId は固定で、押下者を特定しない */
export function buildValorantNightMarketAnnounceButton(): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`${VALORANT_NIGHT_MARKET_ANNOUNCE_BUTTON_PREFIX}show`)
    .setLabel('ナイトマーケットを見る')
    .setStyle(ButtonStyle.Primary);
}

/** worker がスレッドへ送る告知 1 通分。メンションはしない */
export interface ValorantNightMarketAnnouncementMessage {
  content: string;
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  allowedMentions: { users: string[] };
}

/**
 * claim した告知をスレッド投稿用の 1 通に組み立てる。
 * 載せるのは開始日だけで、オファーの中身 (スキン名・価格)
 * は一切載せない (ボタン押下でのみ押下者本人に見える、
 * が仕様の核)。メンションは付けない。
 */
export function buildValorantNightMarketAnnouncementMessage(
  announcement: ValorantClaimedAnnouncementView,
): ValorantNightMarketAnnouncementMessage {
  const dateLabel = formatValorantStoreDateLabel(announcement.payload.storeDate);
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('ナイトマーケットが開始されました')
    .setDescription(
      `ナイトマーケットが開始されました（${dateLabel}）。\n下のボタンから、自分のナイトマーケットを確認できます。`,
    )
    .setFooter({ text: 'オファーの内容はボタンを押した本人にだけ表示されます' });
  return {
    content: `🎴 ナイトマーケットが開始されました（${dateLabel}）`,
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(buildValorantNightMarketAnnounceButton()),
    ],
    allowedMentions: { users: [] },
  };
}

// ---------------------------------------------------------------------------
// 投稿 worker の 1 サイクル (claim → 投稿 → ack / fail)
// ---------------------------------------------------------------------------

/**
 * 投稿先の都合で二度と届かない投稿エラー (スレッドが無い・
 * 権限が無い・入力が不正)。呼び出し側 (valorant.ts の
 * poster 実装) が Discord のエラーコードから判定して投げ、
 * worker はこれだけを fail に振り分ける。それ以外の投稿
 * エラーは一時的なものとして台帳に触れない。
 */
export class ValorantNotificationPermanentPostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValorantNotificationPermanentPostError';
  }
}

/** スレッドへの投稿の抽象 (テストでは fake に差し替える) */
export interface ValorantNotificationPoster {
  /** メッセージ列を順に投稿し、1 通目の Discord メッセージ ID を返す */
  post(messages: ValorantNotificationMessage[]): Promise<string>;
}

export interface ValorantNotificationCycleSummary {
  claimed: number;
  posted: number;
  failed: number;
  /** 一時エラーで台帳に触れず、リース切れ再 claim に委ねた件数 */
  deferred: number;
  /** claim 応答のうち形が崩れていて読み飛ばした件数 */
  skipped: number;
}

interface ValorantNotificationCycleLogger {
  info?: (fields: Record<string, unknown>, message: string) => void;
  warn?: (fields: Record<string, unknown>, message: string) => void;
}

/**
 * 投稿 worker の 1 サイクル。claim した全件について
 * 投稿 → ack を間を置かず一連で実行する。フラグ OFF
 * (disabled) と claim の失敗は静かに空振りする (次の
 * tick で再試行)。投稿が成功したのに ack が届かなかった
 * 件は台帳側のリースで再 claim されうる (at-least-once の
 * 窓。設計書 §6) ため、ここでは posted として数え警告だけ
 * 残す。
 */
export async function runValorantNotificationCycle(deps: {
  config: ValorantNotificationsApiConfig;
  identity: { discordUserId: string; guildId: string };
  poster: ValorantNotificationPoster;
  limit?: number;
  fetcher?: typeof fetch;
  logger?: ValorantNotificationCycleLogger;
}): Promise<ValorantNotificationCycleSummary> {
  const summary: ValorantNotificationCycleSummary = {
    claimed: 0,
    posted: 0,
    failed: 0,
    deferred: 0,
    skipped: 0,
  };
  const fetcher = deps.fetcher ?? fetch;
  const claim = await claimValorantStoreNotifications(
    deps.config,
    {
      discordUserId: deps.identity.discordUserId,
      guildId: deps.identity.guildId,
      limit: deps.limit ?? VALORANT_NOTIFICATIONS_CLAIM_LIMIT,
    },
    fetcher,
  );
  if (claim.status === 'disabled') return summary;
  if (claim.status !== 'ok') {
    deps.logger?.warn?.(
      { httpStatus: claim.httpStatus, code: claim.code },
      'VALORANTストア通知のclaimに失敗しました',
    );
    return summary;
  }
  summary.claimed = claim.claim.notifications.length;
  summary.skipped = claim.claim.skipped;
  if (claim.claim.skipped > 0) {
    deps.logger?.warn?.(
      { skipped: claim.claim.skipped },
      'VALORANTストア通知のclaim応答に読めない行がありました',
    );
  }
  for (const notification of claim.claim.notifications) {
    const key = {
      discordUserId: deps.identity.discordUserId,
      guildId: deps.identity.guildId,
      memberId: notification.memberId,
      storeDate: notification.storeDate,
    };
    let messageId: string;
    try {
      messageId = await deps.poster.post(buildValorantNotificationMessages(notification));
    } catch (error) {
      if (error instanceof ValorantNotificationPermanentPostError) {
        const outcome = await failValorantStoreNotification(deps.config, key, fetcher);
        summary.failed += 1;
        if (outcome.status !== 'ok') {
          deps.logger?.warn?.(
            { memberId: notification.memberId, storeDate: notification.storeDate },
            'VALORANTストア通知のfail記録に失敗しました',
          );
        }
      } else {
        summary.deferred += 1;
        deps.logger?.warn?.(
          {
            memberId: notification.memberId,
            storeDate: notification.storeDate,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          },
          'VALORANTストア通知の投稿に失敗しました（再claimに委ねます）',
        );
      }
      continue;
    }
    const ack = await ackValorantStoreNotification(deps.config, { ...key, messageId }, fetcher);
    summary.posted += 1;
    if (ack.status !== 'ok') {
      deps.logger?.warn?.(
        {
          memberId: notification.memberId,
          storeDate: notification.storeDate,
          ackStatus: ack.status,
        },
        'VALORANTストア通知は投稿しましたがackを記録できませんでした',
      );
    }
  }
  return summary;
}

// ---------------------------------------------------------------------------
// 全体告知の投稿 worker の 1 サイクル (claim → 投稿 → ack / fail)
// ---------------------------------------------------------------------------

/** 告知 1 通の投稿の抽象 (テストでは fake に差し替える) */
export interface ValorantAnnouncementPoster {
  /** 告知メッセージを投稿し、Discord メッセージ ID を返す */
  postAnnouncement(message: ValorantNightMarketAnnouncementMessage): Promise<string>;
}

export interface ValorantAnnouncementCycleSummary {
  /** claim した告知の件数 (1 サイクルは最大 1 件) */
  claimed: number;
  posted: number;
  failed: number;
  /** 一時エラーで台帳に触れず、リース切れ再 claim に委ねた件数 */
  deferred: number;
}

/**
 * 告知投稿 worker の 1 サイクル。朝の通知サイクルと
 * 同じ tick で回り、claim した告知があれば 1 件だけ
 * スレッドへ投稿して ack する。フラグ OFF (disabled)・
 * 告知なし・claim の失敗は静かに空振りする (次の tick
 * で再試行)。投稿が成功したのに ack が届かなかった件は
 * 台帳側のリースで再 claim されうる (at-least-once の
 * 窓。設計書 §5) ため、ここでは posted として数え警告
 * だけ残す。
 */
export async function runValorantAnnouncementCycle(deps: {
  config: ValorantNotificationsApiConfig;
  identity: { discordUserId: string; guildId: string };
  poster: ValorantAnnouncementPoster;
  fetcher?: typeof fetch;
  logger?: ValorantNotificationCycleLogger;
}): Promise<ValorantAnnouncementCycleSummary> {
  const summary: ValorantAnnouncementCycleSummary = {
    claimed: 0,
    posted: 0,
    failed: 0,
    deferred: 0,
  };
  const fetcher = deps.fetcher ?? fetch;
  const claim = await claimValorantStoreAnnouncement(
    deps.config,
    { discordUserId: deps.identity.discordUserId, guildId: deps.identity.guildId },
    fetcher,
  );
  if (claim.status === 'disabled') return summary;
  if (claim.status !== 'ok') {
    deps.logger?.warn?.(
      { httpStatus: claim.httpStatus, code: claim.code },
      'VALORANTナイトマーケット告知のclaimに失敗しました',
    );
    return summary;
  }
  if (!claim.announcement) return summary;
  const announcement = claim.announcement;
  summary.claimed = 1;
  const key = {
    discordUserId: deps.identity.discordUserId,
    guildId: deps.identity.guildId,
    periodKey: announcement.periodKey,
  };
  let messageId: string;
  try {
    messageId = await deps.poster.postAnnouncement(
      buildValorantNightMarketAnnouncementMessage(announcement),
    );
  } catch (error) {
    if (error instanceof ValorantNotificationPermanentPostError) {
      const outcome = await failValorantStoreAnnouncement(deps.config, key, fetcher);
      summary.failed += 1;
      if (outcome.status !== 'ok') {
        deps.logger?.warn?.(
          { periodKey: announcement.periodKey },
          'VALORANTナイトマーケット告知のfail記録に失敗しました',
        );
      }
    } else {
      summary.deferred += 1;
      deps.logger?.warn?.(
        {
          periodKey: announcement.periodKey,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        },
        'VALORANTナイトマーケット告知の投稿に失敗しました（再claimに委ねます）',
      );
    }
    return summary;
  }
  const ack = await ackValorantStoreAnnouncement(deps.config, { ...key, messageId }, fetcher);
  summary.posted += 1;
  if (ack.status !== 'ok') {
    deps.logger?.warn?.(
      { periodKey: announcement.periodKey, ackStatus: ack.status },
      'VALORANTナイトマーケット告知は投稿しましたがackを記録できませんでした',
    );
  }
  return summary;
}

// ---------------------------------------------------------------------------
// /valorant notify の設定 UI (ephemeral。所有者だけが操作できる)
// ---------------------------------------------------------------------------

/**
 * 設定 UI のコンポーネント customId プレフィックス。ストア
 * 表示 (`herta:valorant:store:v1:`) ともモバイルログイン
 * とも競合しない。customId には表示の所有者 (Discord
 * ユーザー ID) を埋め込み、他人の操作では更新しない
 * (Bot API は本人の設定しか書けないため二重の守りになる)。
 */
export const VALORANT_NOTIFY_COMPONENT_PREFIX = 'herta:valorant:notify:v1:';

export type ValorantNotifyComponentKind = 'mode' | 'tier' | 'mention' | 'exclude';

export function parseValorantNotifyComponent(
  customId: string,
): { kind: ValorantNotifyComponentKind; ownerId: string } | null {
  if (!customId.startsWith(VALORANT_NOTIFY_COMPONENT_PREFIX)) return null;
  const rest = customId.slice(VALORANT_NOTIFY_COMPONENT_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator < 0) return null;
  const kind = rest.slice(0, separator);
  const ownerId = rest.slice(separator + 1);
  if (
    (kind !== 'mode' && kind !== 'tier' && kind !== 'mention' && kind !== 'exclude') ||
    ownerId.length === 0
  )
    return null;
  return { kind, ownerId };
}

const VALORANT_NOTIFICATION_MODE_LABELS: Record<ValorantNotificationSettingsMode, string> = {
  off: 'OFF（通知しない）',
  a: 'A（ストア全体）',
  b: 'B（ほしいものリスト）',
  c: 'C（ティア以上）',
};

/** ティア未設定を表すセレクト値 (UUID とは衝突しない固定文字列) */
export const VALORANT_NOTIFY_TIER_NONE_VALUE = 'none';

/**
 * `/valorant notify` の設定表示＋操作部品。現在の設定を
 * Embed に要約し、モードとティアはセレクト、メンションと
 * エフェクト除外はトグルボタンで変更する。モード A では
 * 本人のストアがスレッド参加者全員に見えることを、設定
 * 画面の時点で明記する (Issue #1202 の注意)。
 */
export function buildValorantNotifySettingsMessage(
  settings: ValorantNotificationSettingsView,
  tiers: ValorantNotificationTierOption[],
  ownerId: string,
): {
  embeds: EmbedBuilder[];
  components: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>)[];
} {
  const thresholdName =
    tiers.find((tier) => tier.uuid === settings.tierThresholdUuid)?.name ?? null;
  const lines: string[] = [
    `モード: **${VALORANT_NOTIFICATION_MODE_LABELS[settings.mode]}**`,
    `メンション: **${settings.mention ? 'ON' : 'OFF'}**`,
    `モードCの対象ティア: **${thresholdName ?? '未設定'}**`,
    `エフェクト無しのスキンを除外: **${settings.excludeNoEffects ? 'ON' : 'OFF'}**`,
    '',
    '毎朝のストア更新に合わせて、通知用スレッドへ投稿します。',
    'モードAでは、あなたのその日のストアがスレッドの参加者全員に見える形で投稿されます。',
    'モードCは対象ティアが未設定の間は通知されません。',
    'ほしいものリストの編集はポータルから行えます。',
  ];
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('ストア通知の設定')
    .setDescription(lines.join('\n'));

  const modeSelect = new StringSelectMenuBuilder()
    .setCustomId(`${VALORANT_NOTIFY_COMPONENT_PREFIX}mode:${ownerId}`)
    .setPlaceholder('通知モードを選ぶ')
    .addOptions(
      {
        label: 'OFF',
        value: 'off',
        description: '通知しません',
        default: settings.mode === 'off',
      },
      {
        label: 'A: ストア全体',
        value: 'a',
        description: '毎朝ストア全体をスレッドへ投稿します（参加者全員に見えます）',
        default: settings.mode === 'a',
      },
      {
        label: 'B: ほしいものリスト',
        value: 'b',
        description: 'ほしいものリストのスキンが出た日だけ通知します',
        default: settings.mode === 'b',
      },
      {
        label: 'C: ティア以上',
        value: 'c',
        description: '設定したティア以上のスキンが出た日だけ通知します',
        default: settings.mode === 'c',
      },
    );

  const tierSelect = new StringSelectMenuBuilder()
    .setCustomId(`${VALORANT_NOTIFY_COMPONENT_PREFIX}tier:${ownerId}`)
    .setPlaceholder('モードCの対象ティアを選ぶ')
    .addOptions(
      {
        label: '未設定',
        value: VALORANT_NOTIFY_TIER_NONE_VALUE,
        description: 'モードCでは通知されません',
        default: settings.tierThresholdUuid === null,
      },
      ...tiers.map((tier) => ({
        label: tier.name,
        value: tier.uuid,
        description: 'このティア以上が対象です',
        default: settings.tierThresholdUuid === tier.uuid,
      })),
    );

  const mentionButton = new ButtonBuilder()
    .setCustomId(`${VALORANT_NOTIFY_COMPONENT_PREFIX}mention:${ownerId}`)
    .setLabel(`メンション: ${settings.mention ? 'ON' : 'OFF'}`)
    .setStyle(settings.mention ? ButtonStyle.Success : ButtonStyle.Secondary);
  const excludeButton = new ButtonBuilder()
    .setCustomId(`${VALORANT_NOTIFY_COMPONENT_PREFIX}exclude:${ownerId}`)
    .setLabel(`エフェクト無しを除外: ${settings.excludeNoEffects ? 'ON' : 'OFF'}`)
    .setStyle(settings.excludeNoEffects ? ButtonStyle.Success : ButtonStyle.Secondary);

  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(modeSelect),
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(tierSelect),
      new ActionRowBuilder<ButtonBuilder>().addComponents(mentionButton, excludeButton),
    ],
  };
}
