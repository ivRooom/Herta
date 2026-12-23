import { createHmac, randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
} from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';
import {
  VALORANT_STORE_EMBED_COLOR,
  buildValorantStorePortalComponents,
} from './valorant-store-api.js';

/**
 * VALORANT ストア連携「Riotモバイルでログイン」の Herta 側モジュール
 * (Herta #1203、ivrm-web S10-26 の Herta 側スライス)。
 *
 * 連携フローの正本は ivrm-web の Bot API (S10-26b、設計書
 * valorant-mobile-login-2026-12-21/DESIGN.md §8):
 *   POST /valorant/bot/store/mobile-login/start
 *   POST /valorant/bot/store/mobile-login/status
 *   POST /valorant/bot/store/mobile-login/qr
 *   POST /valorant/bot/store/mobile-login/cancel
 * サーバー側が Riot の QR セッションを保持し、ポーリングと交換も
 * API 側スイーパが担う。Herta は開始・QR 表示・状態の読み取り・
 * キャンセルだけを行い、Riot へ直接は触れない。QR 画像も API が
 * 生成して base64 で返す (生成の一元化は設計書 §1.6)。
 *
 * 署名とシークレットは既存のストア Bot API と完全共通
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の HMAC-SHA256、
 * HERTA_TROLL_BOT_SECRET)。新規シークレット・新規 Guild 設定は
 * 持たない。有効・無効の正本は API 側フラグ
 * VALORANT_STORE_MOBILE_LOGIN_ENABLED で、OFF の間は API が
 * 404 valorant_store_mobile_login_disabled を返すため、こちらも
 * 「現在利用できません」の fail-soft 案内に倒す。
 *
 * プライバシーは構造的: 送るのは実行者自身の Discord ID と、
 * その本人のセッション ID だけ。状態照会・QR・キャンセルは
 * API 側でも開始者本人に束縛され、他人のセッションは存在
 * しないものとして扱われる (404 mobile_login_session_not_found)。
 * qrlogin URL は bearer 的な鍵なので、表示は ephemeral の
 * メッセージ内に限る (呼び出し側の責務)。
 *
 * 失敗はすべて fail-soft: HTTP エラー・タイムアウト・応答不正は
 * unavailable として返し、呼び出し側は案内文を出す。例外は投げない。
 */

export const VALORANT_MOBILE_LOGIN_START_PATH = '/valorant/bot/store/mobile-login/start';
export const VALORANT_MOBILE_LOGIN_STATUS_PATH = '/valorant/bot/store/mobile-login/status';
export const VALORANT_MOBILE_LOGIN_QR_PATH = '/valorant/bot/store/mobile-login/qr';
export const VALORANT_MOBILE_LOGIN_CANCEL_PATH = '/valorant/bot/store/mobile-login/cancel';

/**
 * この経路専用のタイムアウト。開始は API 側で Riot の QR
 * セッション作成 (clientconfig + ログイン起票) が走るため
 * トロールの 5 秒では足りない。状態照会・QR・キャンセルは
 * API 側の DB と生成済み画像だけで完結するが、開始と揃えて
 * ストア表示と同じ 60 秒に統一する。
 */
export const VALORANT_MOBILE_LOGIN_FETCH_TIMEOUT_MS = 60_000;

/**
 * 状態ポーリングの間隔と上限。保留セッションの TTL は約5分
 * (設計書 §3) で、API 側が期限切れを expired として返すため
 * 通常はそこで止まる。上限は TTL を少し超える安全弁で、
 * 付近では API 側スイーパのポーリング間隔 (約5秒) に合わせる。
 */
export const VALORANT_MOBILE_LOGIN_POLL_INTERVAL_MS = 5_000;
export const VALORANT_MOBILE_LOGIN_MAX_POLLS = 80;

/** ポータルの連携ページ (案内文の導線。#1152 の入口と同じページ) */
export const VALORANT_MOBILE_LOGIN_PORTAL_URL = 'https://member.ivrm.jp/games/valorant';

/** Bot API の接続設定はトロール／ストアと共通 (env 変数・シークレットを共有する) */
export type ValorantMobileLoginApiConfig = ValorantTrollApiConfig;
export const resolveValorantMobileLoginApiConfig = resolveValorantTrollApiConfig;

// ---------------------------------------------------------------------------
// 契約型 (ivrm-web S10-26b の Bot API 応答が正本。設計書 §3・§8)
// ---------------------------------------------------------------------------

/** 保留セッション開始の応答 (設計書 §8 の Bot 経路 start) */
export interface ValorantMobileLoginStartedSession {
  sessionId: string;
  /** Riot Mobile の承認画面を開く qrlogin URL (bearer 的な鍵。共有しない) */
  qrUrl: string;
  /** 有効期限 (ISO 8601)。TTL は約5分 */
  expiresAt: string;
}

/** 保留セッションの状態 (設計書 §3 の status 列の語彙) */
export type ValorantMobileLoginSessionState =
  'pending' | 'approved' | 'completed' | 'expired' | 'failed';

export interface ValorantMobileLoginSessionStatus {
  state: ValorantMobileLoginSessionState;
  /** state が failed のときの理由コード (設計書 §3)。メンバー向け文言への変換は表示側で行う */
  failureReason: string | null;
  /** completed のときに連携された Riot ID。それ以外は null */
  riotIdName: string | null;
  riotIdTag: string | null;
  expiresAt: string | null;
}

const VALORANT_MOBILE_LOGIN_SESSION_STATES: readonly string[] = [
  'pending',
  'approved',
  'completed',
  'expired',
  'failed',
];

// ---------------------------------------------------------------------------
// Bot API クライアント (ストア表示と同じ署名形式)
// ---------------------------------------------------------------------------

export interface ValorantMobileLoginApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * トロール Bot API と同じ署名形式で signed request を構築する。
 * ネットワーク I/O を含まないため単体テストで検証できる。
 * 経路ごとに pathname が変わるため、署名も pathname 単位で作る。
 */
export function buildValorantMobileLoginApiRequest(
  config: ValorantMobileLoginApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { timestamp?: string; eventId?: string } = {},
): ValorantMobileLoginApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `vml-${randomUUID()}`;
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

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export type ValorantMobileLoginUnavailable = {
  status: 'unavailable';
  httpStatus: number;
  code: string | null;
};

function unavailable(httpStatus: number, code: string | null): ValorantMobileLoginUnavailable {
  return { status: 'unavailable', httpStatus, code };
}

/**
 * Bot API のエラー応答を、呼び出し側が出し分けられる状態へ
 * 変換する。フラグ OFF (404 valorant_store_mobile_login_disabled)
 * とメンバー不在 (404 member_not_found)、セッション不在
 * (404 mobile_login_session_not_found。他人のセッションもここに落ちる) だけを
 * 専用状態にし、それ以外は unavailable に丸める。
 */
function mapMobileLoginError(
  httpStatus: number,
  data: Record<string, unknown> | null,
  context: 'start' | 'session',
): 'disabled' | 'member_not_found' | 'not_found' | null {
  const code = data && typeof data['code'] === 'string' ? (data['code'] as string) : null;
  if (httpStatus === 404 && code === 'valorant_store_mobile_login_disabled') return 'disabled';
  if (context === 'start' && httpStatus === 404 && code === 'member_not_found')
    return 'member_not_found';
  if (context === 'session' && httpStatus === 404) return 'not_found';
  return null;
}

async function postMobileLogin(
  config: ValorantMobileLoginApiConfig,
  path: string,
  fields: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<{ httpStatus: number; data: Record<string, unknown> | null }> {
  const request = buildValorantMobileLoginApiRequest(config, path, fields);
  const response = await fetcher(request.url, {
    ...request.init,
    signal: AbortSignal.timeout(VALORANT_MOBILE_LOGIN_FETCH_TIMEOUT_MS),
  });
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { httpStatus: response.status, data };
}

function errorCode(data: Record<string, unknown> | null): string | null {
  return data && typeof data['code'] === 'string' ? (data['code'] as string) : null;
}

// ---------------------------------------------------------------------------
// 開始
// ---------------------------------------------------------------------------

export type ValorantMobileLoginStartResult =
  | { status: 'ok'; session: ValorantMobileLoginStartedSession }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | ValorantMobileLoginUnavailable;

/** start の 200 応答を検証する。形が崩れていたら null (= fail-soft 対象) */
export function parseValorantMobileLoginStartResponse(
  data: Record<string, unknown> | null,
): ValorantMobileLoginStartedSession | null {
  if (!data || data['status'] !== 'ok') return null;
  const sessionId = asNonEmptyString(data['sessionId']);
  const qrUrl = asNonEmptyString(data['qrUrl']);
  const expiresAt = asNonEmptyString(data['expiresAt']);
  if (!sessionId || !qrUrl || !expiresAt) return null;
  return { sessionId, qrUrl, expiresAt };
}

/**
 * 実行者本人の保留セッションを開始する。開始は API 側で
 * メンバーに束縛され、クライアント供給の identity は一切
 * 受けない (送るのは署名 body の discordUserId のみ)。
 * ここでは例外を投げない。
 */
export async function startValorantMobileLogin(
  config: ValorantMobileLoginApiConfig,
  input: { discordUserId: string; guildId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantMobileLoginStartResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postMobileLogin(config, VALORANT_MOBILE_LOGIN_START_PATH, input, fetcher);
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    const mapped = mapMobileLoginError(posted.httpStatus, posted.data, 'start');
    if (mapped === 'disabled') return { status: 'disabled' };
    if (mapped === 'member_not_found') return { status: 'member_not_found' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  const session = parseValorantMobileLoginStartResponse(posted.data);
  if (!session) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', session };
}

// ---------------------------------------------------------------------------
// 状態照会
// ---------------------------------------------------------------------------

export type ValorantMobileLoginStatusResult =
  | { status: 'ok'; session: ValorantMobileLoginSessionStatus }
  | { status: 'disabled' }
  | { status: 'not_found' }
  | ValorantMobileLoginUnavailable;

/**
 * status の 200 応答を検証する。未知の state は null (= fail-soft 対象)。
 * セッション状態の wire フィールド名は `loginStatus` (26b 実装が正本。
 * 応答エンベロープの `status: "ok"` と衝突するため `status` は使えない)。
 */
export function parseValorantMobileLoginStatusResponse(
  data: Record<string, unknown> | null,
): ValorantMobileLoginSessionStatus | null {
  if (!data || data['status'] !== 'ok') return null;
  const state = data['loginStatus'];
  if (typeof state !== 'string' || !VALORANT_MOBILE_LOGIN_SESSION_STATES.includes(state))
    return null;
  return {
    state: state as ValorantMobileLoginSessionState,
    failureReason: asStringOrNull(data['failureReason']),
    riotIdName: asStringOrNull(data['riotIdName']),
    riotIdTag: asStringOrNull(data['riotIdTag']),
    expiresAt: asStringOrNull(data['expiresAt']),
  };
}

/** 開始者本人のセッションの状態を照会する。ここでは例外を投げない */
export async function fetchValorantMobileLoginStatus(
  config: ValorantMobileLoginApiConfig,
  input: { discordUserId: string; guildId: string; sessionId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantMobileLoginStatusResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postMobileLogin(config, VALORANT_MOBILE_LOGIN_STATUS_PATH, input, fetcher);
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    const mapped = mapMobileLoginError(posted.httpStatus, posted.data, 'session');
    if (mapped === 'disabled') return { status: 'disabled' };
    if (mapped === 'not_found') return { status: 'not_found' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  const session = parseValorantMobileLoginStatusResponse(posted.data);
  if (!session) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', session };
}

// ---------------------------------------------------------------------------
// QR 画像
// ---------------------------------------------------------------------------

export type ValorantMobileLoginQrResult =
  | { status: 'ok'; png: Buffer }
  | { status: 'disabled' }
  | { status: 'not_found' }
  | ValorantMobileLoginUnavailable;

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/**
 * qr の 200 応答 (base64 の PNG) を検証する。PNG でなければ null。
 * wire フィールド名は `qrPngBase64` (26b 実装が正本)。
 */
export function parseValorantMobileLoginQrResponse(
  data: Record<string, unknown> | null,
): Buffer | null {
  if (!data || data['status'] !== 'ok') return null;
  const pngBase64 = asNonEmptyString(data['qrPngBase64']);
  if (!pngBase64) return null;
  const png = Buffer.from(pngBase64, 'base64');
  if (png.length <= PNG_MAGIC.length) return null;
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (png[i] !== PNG_MAGIC[i]) return null;
  }
  return png;
}

/**
 * QR PNG を Bot API から受け取る。画像の生成は API 側の一元化
 * (設計書 §1.6) で、Herta は受け取ったバイト列を添付するだけ。
 * ここでは例外を投げない。
 */
export async function fetchValorantMobileLoginQr(
  config: ValorantMobileLoginApiConfig,
  input: { discordUserId: string; guildId: string; sessionId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantMobileLoginQrResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postMobileLogin(config, VALORANT_MOBILE_LOGIN_QR_PATH, input, fetcher);
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    const mapped = mapMobileLoginError(posted.httpStatus, posted.data, 'session');
    if (mapped === 'disabled') return { status: 'disabled' };
    if (mapped === 'not_found') return { status: 'not_found' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  const png = parseValorantMobileLoginQrResponse(posted.data);
  if (!png) return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok', png };
}

// ---------------------------------------------------------------------------
// キャンセル
// ---------------------------------------------------------------------------

export type ValorantMobileLoginCancelResult =
  | { status: 'ok' }
  | { status: 'disabled' }
  | { status: 'not_found' }
  | ValorantMobileLoginUnavailable;

/**
 * 保留セッションをキャンセルする (API 側で即 expired になり、
 * Riot 側状態は消去される)。結果はベストエフォートでよく、
 * 失敗しても呼び出し側は案内を出して終われる。例外は投げない。
 */
export async function cancelValorantMobileLogin(
  config: ValorantMobileLoginApiConfig,
  input: { discordUserId: string; guildId: string; sessionId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantMobileLoginCancelResult> {
  let posted: { httpStatus: number; data: Record<string, unknown> | null };
  try {
    posted = await postMobileLogin(config, VALORANT_MOBILE_LOGIN_CANCEL_PATH, input, fetcher);
  } catch {
    return unavailable(0, null);
  }
  if (posted.httpStatus < 200 || posted.httpStatus >= 300) {
    const mapped = mapMobileLoginError(posted.httpStatus, posted.data, 'session');
    if (mapped === 'disabled') return { status: 'disabled' };
    if (mapped === 'not_found') return { status: 'not_found' };
    return unavailable(posted.httpStatus, errorCode(posted.data));
  }
  if (!posted.data || posted.data['status'] !== 'ok')
    return unavailable(posted.httpStatus, 'invalid_response');
  return { status: 'ok' };
}

// ---------------------------------------------------------------------------
// 状態ポーリング (表示の進捗編集は呼び出し側のフックで行う)
// ---------------------------------------------------------------------------

export type ValorantMobileLoginPollResult =
  | { status: 'ok'; session: ValorantMobileLoginSessionStatus }
  | { status: 'disabled' }
  | { status: 'not_found' }
  | { status: 'stopped' }
  | ValorantMobileLoginUnavailable;

function isTerminalMobileLoginState(state: ValorantMobileLoginSessionState): boolean {
  return state === 'completed' || state === 'expired' || state === 'failed';
}

const MAX_CONSECUTIVE_POLL_FAILURES = 3;

/**
 * セッションが終端状態 (completed / expired / failed) になる
 * まで状態を照会し続ける。状態が進んだときだけ onProgress を
 * 呼び、表示の編集は呼び出し側に任せる。一時的な取得失敗は
 * 3回まで許容し、shouldStop が true を返したら静かに止まる
 * (キャンセルボタン側が表示を締める)。上限回数を使い切った
 * 場合は最後に得た状態をそのまま返し、呼び出し側が
 * 非終端として扱えるようにする。
 */
export async function pollValorantMobileLoginSession(
  config: ValorantMobileLoginApiConfig,
  input: { discordUserId: string; guildId: string; sessionId: string },
  hooks: {
    onProgress?: (session: ValorantMobileLoginSessionStatus) => void | Promise<void>;
    shouldStop?: () => boolean;
    sleep?: (ms: number) => Promise<void>;
    intervalMs?: number;
    maxPolls?: number;
    fetcher?: typeof fetch;
  } = {},
): Promise<ValorantMobileLoginPollResult> {
  const sleep =
    hooks.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));
  const intervalMs = hooks.intervalMs ?? VALORANT_MOBILE_LOGIN_POLL_INTERVAL_MS;
  const maxPolls = hooks.maxPolls ?? VALORANT_MOBILE_LOGIN_MAX_POLLS;
  const fetcher = hooks.fetcher ?? fetch;
  let lastState: ValorantMobileLoginSessionState | null = null;
  let lastSession: ValorantMobileLoginSessionStatus | null = null;
  let consecutiveFailures = 0;
  for (let attempt = 0; attempt < maxPolls; attempt++) {
    if (hooks.shouldStop?.()) return { status: 'stopped' };
    const result = await fetchValorantMobileLoginStatus(config, input, fetcher);
    if (result.status === 'disabled') return { status: 'disabled' };
    if (result.status === 'not_found') return { status: 'not_found' };
    if (result.status === 'unavailable') {
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_POLL_FAILURES) return result;
    } else {
      consecutiveFailures = 0;
      lastSession = result.session;
      if (isTerminalMobileLoginState(result.session.state)) {
        return { status: 'ok', session: result.session };
      }
      if (result.session.state !== lastState) {
        lastState = result.session.state;
        await hooks.onProgress?.(result.session);
      }
    }
    if (hooks.shouldStop?.()) return { status: 'stopped' };
    if (attempt + 1 < maxPolls) await sleep(intervalMs);
  }
  if (lastSession) return { status: 'ok', session: lastSession };
  return unavailable(0, 'poll_exhausted');
}

// ---------------------------------------------------------------------------
// ボタン (開始は連携案内から、キャンセルは進行中メッセージから)
// ---------------------------------------------------------------------------

/**
 * モバイルログインボタンの customId プレフィックス。ストア表示
 * (`herta:valorant:store:v1:`) ともピック用セッションとも
 * 競合しない。customId には所有者 (Discord ユーザー ID) を
 * 埋め込み、他人のクリックでは開始もキャンセルも案内切替もしない
 * (API 側も開始者本人に束縛されるため二重の守りになる)。
 * キャンセルは対象セッション ID も埋め込む。連携方法の選択画面
 * (#1227) の「拡張機能でログイン」もこの体系に載せる。
 */
export const VALORANT_MOBILE_LOGIN_BUTTON_PREFIX = 'herta:valorant:mobile-login:v1:';

export type ValorantMobileLoginButtonAction = 'start' | 'cancel' | 'extension';

/** 連携案内メッセージに付ける「Riotモバイルでログイン」ボタン */
export function buildValorantMobileLoginStartButton(ownerId: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`${VALORANT_MOBILE_LOGIN_BUTTON_PREFIX}start:${ownerId}`)
    .setLabel('Riotモバイルでログイン')
    .setStyle(ButtonStyle.Primary);
}

/**
 * 連携方法の選択画面 (#1227) に付ける「拡張機能でログイン」ボタン。
 * 押すと選択画面を拡張機能での連携案内に切り替える (valorant.ts 側)。
 * モバイルの開始ボタンと並べるため、customId は同じプレフィックスと
 * 所有者チェックの体系に載せる (アクションだけが異なる)。
 */
export function buildValorantLoginExtensionButton(ownerId: string): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`${VALORANT_MOBILE_LOGIN_BUTTON_PREFIX}extension:${ownerId}`)
    .setLabel('拡張機能でログイン')
    .setStyle(ButtonStyle.Primary);
}

/** 進行中メッセージに付ける「キャンセル」ボタン */
export function buildValorantMobileLoginCancelButton(
  ownerId: string,
  sessionId: string,
): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(`${VALORANT_MOBILE_LOGIN_BUTTON_PREFIX}cancel:${ownerId}:${sessionId}`)
    .setLabel('キャンセル')
    .setStyle(ButtonStyle.Secondary);
}

export function parseValorantMobileLoginButton(
  customId: string,
): { action: ValorantMobileLoginButtonAction; ownerId: string; sessionId: string | null } | null {
  if (!customId.startsWith(VALORANT_MOBILE_LOGIN_BUTTON_PREFIX)) return null;
  const rest = customId.slice(VALORANT_MOBILE_LOGIN_BUTTON_PREFIX.length);
  const parts = rest.split(':');
  const action = parts[0];
  if (action === 'start' || action === 'extension') {
    const ownerId = parts[1];
    if (parts.length !== 2 || !ownerId) return null;
    return { action, ownerId, sessionId: null };
  }
  if (action === 'cancel') {
    const ownerId = parts[1];
    const sessionId = parts[2];
    if (parts.length !== 3 || !ownerId || !sessionId) return null;
    return { action, ownerId, sessionId };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 表示 (Embed 化。色はストア表示と VALORANT 公式色で統一)
// ---------------------------------------------------------------------------

export const VALORANT_MOBILE_LOGIN_QR_FILENAME = 'riot-mobile-login-qr.png';

function expiryText(expiresAt: string | null): string {
  const parsed = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  if (Number.isFinite(parsed)) {
    return `有効期限: <t:${Math.floor(parsed / 1000)}:R>（約5分）`;
  }
  return '有効期限: 約5分';
}

/**
 * 承認前の案内 (設計書 §10 の必須要素をすべて含む)。QR 画像が
 * 取れた場合は添付して Embed に表示し、取れなかった場合は
 * リンクボタンだけでも進められる形にする (fail-soft)。
 */
export function buildValorantMobileLoginPendingMessage(input: {
  session: ValorantMobileLoginStartedSession;
  qrPng: Buffer | null;
  ownerId: string;
}): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  files: AttachmentBuilder[];
} {
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('Riotモバイルでログイン');
  const lines = [
    'Riot Mobile アプリで QR コードを読み取り（または下のリンクを開き）、表示される「Riot Client へのサインイン」を承認してください。',
    '',
    '・承認画面には当サーバーの所在地が表示されます。これは連携のための正規の表示です',
    '・パスワードが当方に渡ることはありません（承認は Riot Mobile の中で完結します）',
    '・身に覚えのない承認は絶対にしないでください',
    '・この QR・リンクは他人に共有しないでください。承認した Riot アカウントがあなたのポータルに連携されます',
    '',
    expiryText(input.session.expiresAt),
  ];
  const files: AttachmentBuilder[] = [];
  if (input.qrPng) {
    files.push(new AttachmentBuilder(input.qrPng, { name: VALORANT_MOBILE_LOGIN_QR_FILENAME }));
    embed.setImage(`attachment://${VALORANT_MOBILE_LOGIN_QR_FILENAME}`);
  } else {
    lines.push('※ QR 画像を表示できませんでした。下のリンクボタンから開いてください。');
  }
  embed.setDescription(lines.join('\n'));
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('スマホでリンクを開く')
      .setURL(input.session.qrUrl),
    buildValorantMobileLoginCancelButton(input.ownerId, input.session.sessionId),
  );
  return { embeds: [embed], components: [row], files };
}

/** 承認検知後 (交換・検証の処理中) の進捗表示 */
export function buildValorantMobileLoginApprovedEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('承認を確認しました')
    .setDescription('連携の処理を進めています。そのままお待ちください。');
}

/** 完了表示。連携された Riot ID を必ず明示する (設計書 §10) */
export function buildValorantMobileLoginCompletedEmbed(session: {
  riotIdName: string | null;
  riotIdTag: string | null;
}): EmbedBuilder {
  const lines: string[] = ['VALORANT ストア連携が完了しました。'];
  if (session.riotIdName) {
    lines.push(
      `連携された Riot アカウント: \`${escapeMarkdown(session.riotIdName)}#${escapeMarkdown(session.riotIdTag ?? '')}\``,
    );
  }
  lines.push(
    '違うアカウントが連携された場合は、ポータルからすぐに解除できます。',
    `/valorant daily などでストアを確認できます。`,
  );
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('連携が完了しました')
    .setDescription(lines.join('\n'));
}

/** 期限切れ表示。再発行はコマンドの再実行で案内する */
export function buildValorantMobileLoginExpiredEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('有効期限が切れました')
    .setDescription(
      '承認の有効期限（約5分）が切れました。もう一度 /valorant login から開始してください。',
    );
}

/** キャンセル表示 */
export function buildValorantMobileLoginCancelledEmbed(): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('キャンセルしました')
    .setDescription('モバイルログインをキャンセルしました。連携は行われていません。');
}

/**
 * 失敗理由コードをメンバー向けの言葉に置き換える (設計書 §10:
 * 内部コードや変数名は見せない)。未知のコードは一般の文言に倒す。
 */
export function valorantMobileLoginFailureMessage(failureReason: string | null): string {
  switch (failureReason) {
    case 'exchange_failed':
      return '承認は確認できましたが、連携の処理に失敗しました。時間をおいてもう一度お試しください。';
    case 'riot_unavailable':
      return 'Riot のサーバーへ接続できませんでした。時間をおいてもう一度お試しください。';
    case 'puuid_conflict':
      return 'その Riot アカウントは、すでに別のメンバーに連携されています。';
    case 'account_limit':
      return '連携できるアカウントは5件までです。ポータルで不要なアカウントを解除してからお試しください。';
    case 'session_expired':
      return '承認の有効期限が切れました。もう一度 /valorant login から開始してください。';
    default:
      return '連携に失敗しました。時間をおいてもう一度お試しください。';
  }
}

/** 失敗表示。理由別の文言＋ポータルへの導線 */
export function buildValorantMobileLoginFailedEmbed(failureReason: string | null): EmbedBuilder {
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('連携できませんでした')
    .setDescription(
      `${valorantMobileLoginFailureMessage(failureReason)}\nポータルからも連携できます: ${VALORANT_MOBILE_LOGIN_PORTAL_URL}`,
    );
}

/** 完了・失敗時の共通の締め (ポータルへの導線だけを残す) */
export function buildValorantMobileLoginPortalComponents(): ActionRowBuilder<ButtonBuilder>[] {
  return buildValorantStorePortalComponents();
}
