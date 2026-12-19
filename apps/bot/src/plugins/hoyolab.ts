import { createHmac, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@herta/db';
import { hoyolabManifest } from '@herta/plugin-catalog';
import { definePlugin, type CommandHandler } from '@herta/plugin-sdk';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type ChatInputCommandInteraction,
} from 'discord.js';

/**
 * HoYoLAB Check-in (Herta #1178、ivrm-web Epic #2977 の H1):
 * デイリーチェックインの「今すぐ実行」を Discord から行う
 * プラグイン。サーバー側の日次自動実行 (S1) と同じ処理を、
 * 本人の明示操作として即時に発火する。
 *
 * 実行の正本は ivrm-web の HoYoLAB Bot API (W1 #3054 で追加した
 * POST /hoyolab/bot/checkin/run) で、このプラグインは資格情報も
 * 判定も持たない:
 * - 署名形式は deco-gacha と同じ
 *   (`${timestamp}.${eventId}.POST.${pathname}.${body}` の
 *   HMAC-SHA256)。シークレットは専用の HERTA_HOYOLAB_BOT_SECRET
 *   で、他の Bot API 用とは分離する
 * - 送るのはコマンド実行者自身の Discord ID だけで、API 側も
 *   その ID の連携しか引けない (他人の分は構造的に実行できない)
 * - API が未設定・無効・失敗の間は fail-closed (何も受け取らず、
 *   案内文だけを返す)
 * - 冪等性は API 側にある (info 確認→claim、受取済みは正常系)。
 *   ここでは無駄な呼び出しを避けるため、同一ユーザーの実行中
 *   フラグで連打を抑止する
 *
 * 表示文言はメンバー向けのみ: API の outcome / エラーコード等の
 * 内部分類はプラグイン内の対応表で日本語に変換してから出す。
 *
 * /hoyolab-link (M3、ivrm-web #3171 / Herta #1181) は登録状態の
 * 提示とポータル導線だけを行う: Bot API の読み取り専用ルート
 * (POST /hoyolab/bot/link-status) が状態だけを返し、素材
 * (Cookie / authkey) は Discord 経由で一切扱わない。導線先は
 * ポータルの設定ページ (連携管理と2段階ウィザードの同居先) で、
 * かんたん連携のスタレ分だけ祈願履歴ページへのボタンも併記する。
 */

const FETCH_TIMEOUT_MS = 30_000;
const EPHEMERAL_FLAG = 64;
export const HOYOLAB_CHECKIN_PATH = '/hoyolab/bot/checkin/run';
export const HOYOLAB_LINK_URL = 'https://member.ivrm.jp/profile/hoyolab-link';
export const MEMBER_PORTAL_URL = 'https://member.ivrm.jp';

export const HOYOLAB_UNAVAILABLE_MESSAGE =
  'HoYoLAB連携は現在有効化されていません（運営側の設定待ちです）。ポータルでの連携はこちら: ' +
  HOYOLAB_LINK_URL;

export const HOYOLAB_IN_PROGRESS_MESSAGE =
  'チェックインを実行中です。終わってからもう一度お試しください。';

export const HOYOLAB_LINK_STATUS_PATH = '/hoyolab/bot/link-status';
// 連携管理 (ゲームアカウント連携パネル) と M2 の2段階ウィザードは
// ポータルの設定ページに同居する。2段階の入口はここが正。
export const HOYOLAB_SETTINGS_URL = 'https://member.ivrm.jp/settings';
// かんたん連携 (スタレ) の貼り付け先は祈願履歴パネル (gacha-import と同じ)
export const HOYOLAB_STARRAIL_GACHA_URL = 'https://member.ivrm.jp/games/hsr';

export const HOYOLAB_LINK_UNAVAILABLE_MESSAGE =
  'HoYoLAB連携は現在有効化されていません（運営側の設定待ちです）。ポータルの連携ページはこちら: ' +
  HOYOLAB_SETTINGS_URL;

// ---------------------------------------------------------------------------
// Config (Studio プラグイン設定が正本。既定は無効)
// ---------------------------------------------------------------------------

export interface HoyolabConfig {
  enabled: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeHoyolabConfig(value: unknown): HoyolabConfig {
  const source = isRecord(value) ? value : {};
  return { enabled: source.enabled === true };
}

// ---------------------------------------------------------------------------
// タイトルと結果の表示 (キーは ivrm-web hoyolab-checkin.ts が正本)
// ---------------------------------------------------------------------------

export const HOYOLAB_CHECKIN_GAMES = [
  { code: 'genshin', label: '原神' },
  { code: 'starrail', label: '崩壊：スターレイル' },
  { code: 'zzz', label: 'ゼンレスゾーンゼロ' },
  { code: 'petitplanet', label: 'プチプラネット' },
  { code: 'honkai3rd', label: '崩壊3rd' },
] as const;

export type HoyolabGameCode = (typeof HOYOLAB_CHECKIN_GAMES)[number]['code'];

export function hoyolabGameLabel(code: string): string | null {
  for (const game of HOYOLAB_CHECKIN_GAMES) {
    if (game.code === code) return game.label;
  }
  return null;
}

/** API の outcome をメンバー向けの1行にする。未知の値は汎用の失敗文に倒す */
export const HOYOLAB_OUTCOME_LINES: Record<string, string> = {
  success: '✅ 受け取りました',
  already_done: '☑️ 今日は受け取り済みでした',
  profile_not_found: '⚠️ 連携プロフィールが見つかりませんでした',
  not_logged_in: '❌ 連携の有効期限が切れていました',
  rate_limited: '❌ 混み合っていて受け取れませんでした（時間を置いてお試しください）',
  risk_control: '❌ HoYoLAB公式ページで手動で受け取ってください',
  failed: '❌ 受け取れませんでした',
};

export function hoyolabOutcomeLine(outcome: string): string {
  return HOYOLAB_OUTCOME_LINES[outcome] ?? HOYOLAB_OUTCOME_LINES['failed']!;
}

function isKnownOutcome(outcome: string): boolean {
  return outcome in HOYOLAB_OUTCOME_LINES;
}

// ---------------------------------------------------------------------------
// 前回受け取り (ivrm-web #3193 / Herta #1191): Bot API が返す
// タイトル別の前回試行 (今回より前の直近1件)。経路ラベルは
// API の route 語彙から、結果は outcome の短い語彙で出す。
// 前回が無いタイトルでは行自体を出さない。
// ---------------------------------------------------------------------------

export interface HoyolabCheckinPreviousAttempt {
  occurredAt: string;
  outcome: string;
  route: string | null;
  actorType: string;
}

export const HOYOLAB_PREVIOUS_ROUTE_LABELS: Record<string, string> = {
  server_checkin: 'サーバー自動',
  discord_command: 'Discordコマンド',
};

export const HOYOLAB_PREVIOUS_OUTCOME_LABELS: Record<string, string> = {
  success: '受け取り',
  already_done: '受け取り済み',
  profile_not_found: 'プロフィールなし',
  not_logged_in: '連携切れ',
  rate_limited: '混雑で失敗',
  risk_control: '要手動確認',
  failed: '失敗',
};

const jstDateTimeFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatJstDateTime(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return jstDateTimeFormat.format(date);
}

export function hoyolabPreviousRouteLabel(previous: HoyolabCheckinPreviousAttempt): string | null {
  if (previous.route && HOYOLAB_PREVIOUS_ROUTE_LABELS[previous.route]) {
    return HOYOLAB_PREVIOUS_ROUTE_LABELS[previous.route]!;
  }
  if (previous.actorType === 'member') return 'Discordコマンド';
  if (previous.actorType === 'batch' || previous.actorType === 'system') {
    return 'サーバー自動';
  }
  return null;
}

/** 「前回：12/19 01:01（サーバー自動・受け取り済み）」の1行。日時にできない場合は null */
export function hoyolabPreviousLine(previous: HoyolabCheckinPreviousAttempt): string | null {
  const when = formatJstDateTime(previous.occurredAt);
  if (!when) return null;
  const parts: string[] = [];
  const routeLabel = hoyolabPreviousRouteLabel(previous);
  if (routeLabel) parts.push(routeLabel);
  const outcomeLabel = HOYOLAB_PREVIOUS_OUTCOME_LABELS[previous.outcome];
  if (outcomeLabel) parts.push(outcomeLabel);
  return parts.length > 0 ? `前回：${when}（${parts.join('・')}）` : `前回：${when}`;
}

// ---------------------------------------------------------------------------
// HoYoLAB Bot API クライアント (deco-gacha と同型の HMAC 署名)
// ---------------------------------------------------------------------------

export interface HoyolabApiConfig {
  apiBaseUrl: string;
  // ivrm-web の HERTA_HOYOLAB_BOT_SECRET と対になる HMAC 共有鍵
  secret: string;
}

/** IVRM_WEB_API_BASE_URL / HERTA_HOYOLAB_BOT_SECRET が揃わない場合は null (機能は不活性) */
export function resolveHoyolabApiConfig(
  env: Partial<Record<string, string | undefined>>,
): HoyolabApiConfig | null {
  const rawUrl = env['IVRM_WEB_API_BASE_URL']?.trim();
  const secret = env['HERTA_HOYOLAB_BOT_SECRET']?.trim();
  if (!rawUrl || !secret) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
    return { apiBaseUrl: rawUrl.replace(/\/+$/, ''), secret };
  } catch {
    return null;
  }
}

export interface HoyolabApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * ivrm-web 側 herta-hoyolab-service-auth.ts と同じ署名形式で signed
 * request を構築する。ネットワークI/Oを含まないため単体テストで
 * 検証できる。
 */
export function buildHoyolabApiRequest(
  config: HoyolabApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { timestamp?: string; eventId?: string } = {},
): HoyolabApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `hl-${randomUUID()}`;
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

export interface HoyolabApiResult {
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}

async function callHoyolabApi(
  config: HoyolabApiConfig,
  path: string,
  fields: Record<string, unknown>,
): Promise<HoyolabApiResult> {
  const request = buildHoyolabApiRequest(config, path, fields);
  try {
    const response = await fetch(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function apiString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Bot API のエラーコードを Discord 向けの文面にする (コード文字列自体は出さない) */
export function formatHoyolabApiError(result: HoyolabApiResult): string {
  const code = result.data ? apiString(result.data['code']) : null;
  switch (code) {
    case 'bot_api_disabled':
      return HOYOLAB_UNAVAILABLE_MESSAGE;
    case 'server_checkin_disabled':
      return 'サーバー側チェックインは現在停止中です。HoYoLAB公式ページまたはゲーム内から受け取ってください。';
    case 'user_not_registered':
      return `あなたの ivRooom アカウントが見つかりませんでした。先に Web ポータルで登録してください: ${MEMBER_PORTAL_URL}`;
    case 'credential_not_registered':
      return `まだ HoYoLAB 連携が登録されていません。先にポータルで連携してください: ${HOYOLAB_LINK_URL}`;
    case 'invalid_service_auth':
      return '連携の設定に問題があるようです。お手数ですが運営にお知らせください。';
    default:
      break;
  }
  if (result.status === 0) {
    return '連携APIへ接続できませんでした。時間を置いて再度お試しください。';
  }
  if (code && code.endsWith('_unavailable')) {
    return 'サーバー側で処理できませんでした。時間を置いて再度お試しください。';
  }
  return 'エラーが発生しました。時間を置いて再度お試しください。';
}

// ---------------------------------------------------------------------------
// API ペイロードのパース (形が崩れていたら null = fail-closed)
// ---------------------------------------------------------------------------

export interface HoyolabCheckinGameResult {
  gameCode: HoyolabGameCode;
  outcome: string;
  // 前回試行 (ivrm-web #3193 で追加)。旧 API の応答には
  // 無いため、欠けている場合も null として扱う。
  previous: HoyolabCheckinPreviousAttempt | null;
}

function parseHoyolabPreviousAttempt(
  raw: unknown,
): HoyolabCheckinPreviousAttempt | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isRecord(raw)) return undefined;
  const occurredAt = apiString(raw['occurredAt']);
  const outcome = apiString(raw['outcome']);
  const actorType = apiString(raw['actorType']);
  const route = raw['route'];
  if (!occurredAt || !outcome || !isKnownOutcome(outcome) || !actorType) {
    return undefined;
  }
  if (route !== null && typeof route !== 'string') return undefined;
  if (!formatJstDateTime(occurredAt)) return undefined;
  return { occurredAt, outcome, route, actorType };
}

export interface HoyolabCheckinRun {
  dateKey: string;
  results: HoyolabCheckinGameResult[];
}

export function parseHoyolabCheckinRun(
  data: Record<string, unknown> | null,
): HoyolabCheckinRun | null {
  if (!data || data['status'] !== 'ok') return null;
  const dateKey = apiString(data['dateKey']);
  if (!dateKey) return null;
  const rawResults = data['results'];
  if (!Array.isArray(rawResults) || rawResults.length === 0) return null;
  const seen = new Set<string>();
  const results: HoyolabCheckinGameResult[] = [];
  for (const raw of rawResults) {
    if (!isRecord(raw)) return null;
    const gameCode = apiString(raw['gameCode']);
    const outcome = apiString(raw['outcome']);
    if (!gameCode || !hoyolabGameLabel(gameCode) || !outcome || !isKnownOutcome(outcome)) {
      return null;
    }
    if (seen.has(gameCode)) return null;
    seen.add(gameCode);
    const previous = parseHoyolabPreviousAttempt(raw['previous']);
    if (previous === undefined) return null;
    results.push({ gameCode: gameCode as HoyolabGameCode, outcome, previous });
  }
  return { dateKey, results };
}

// ---------------------------------------------------------------------------
// 結果 Embed
// ---------------------------------------------------------------------------

export function buildHoyolabCheckinEmbed(run: HoyolabCheckinRun): EmbedBuilder {
  const byCode = new Map(run.results.map((entry) => [entry.gameCode, entry]));
  const claimed = run.results.filter((entry) => entry.outcome === 'success').length;
  const alreadyDone = run.results.filter((entry) => entry.outcome === 'already_done').length;
  const failed = run.results.length - claimed - alreadyDone;
  const needsRelink = run.results.some((entry) => entry.outcome === 'not_logged_in');
  const summary = [`受け取り ${claimed}件`, `受け取り済み ${alreadyDone}件`];
  if (failed > 0) summary.push(`受け取れなかったもの ${failed}件`);
  const embed = new EmbedBuilder()
    .setTitle('🎁 HoYoLAB デイリーチェックイン')
    .setColor(failed === 0 ? 0x57f287 : 0xf5b942)
    .setDescription(summary.join(' · '))
    .addFields(
      HOYOLAB_CHECKIN_GAMES.filter((game) => byCode.has(game.code)).map((game) => {
        const entry = byCode.get(game.code)!;
        const lines = [hoyolabOutcomeLine(entry.outcome)];
        const previousLine = entry.previous ? hoyolabPreviousLine(entry.previous) : null;
        if (previousLine) lines.push(previousLine);
        return { name: game.label, value: lines.join('\n') };
      }),
    )
    .setFooter({ text: `${run.dateKey} のチェックイン` });
  if (needsRelink) {
    embed.addFields({
      name: '連携の再登録について',
      value: `有効期限が切れているタイトルは、ポータルで連携を更新するとまた受け取れるようになります: ${HOYOLAB_LINK_URL}`,
    });
  }
  return embed;
}

// ---------------------------------------------------------------------------
// 連携状態 (状態の語彙は ivrm-web hoyolab-link-status.ts が正本)
// ---------------------------------------------------------------------------

export type HoyolabFullLinkState = 'registered' | 'not_registered' | 'expired';

export interface HoyolabLinkStatus {
  full: { state: HoyolabFullLinkState; updatedAt: string | null };
  easy: {
    starrail: { state: 'saved' | 'not_saved'; expiresAt: string | null };
  };
}

function isNullableApiString(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0);
}

export function parseHoyolabLinkStatus(
  data: Record<string, unknown> | null,
): HoyolabLinkStatus | null {
  if (!data || data['status'] !== 'ok') return null;
  const full = data['full'];
  const easy = data['easy'];
  if (!isRecord(full) || !isRecord(easy)) return null;
  const fullState = full['state'];
  if (fullState !== 'registered' && fullState !== 'not_registered' && fullState !== 'expired') {
    return null;
  }
  const updatedAt = full['updatedAt'];
  if (!isNullableApiString(updatedAt)) return null;
  const starrail = easy['starrail'];
  if (!isRecord(starrail)) return null;
  const easyState = starrail['state'];
  if (easyState !== 'saved' && easyState !== 'not_saved') return null;
  const expiresAt = starrail['expiresAt'];
  if (!isNullableApiString(expiresAt)) return null;
  return {
    full: { state: fullState, updatedAt },
    easy: { starrail: { state: easyState, expiresAt } },
  };
}

const jstDateFormat = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

function formatJstDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return jstDateFormat.format(date);
}

export function hoyolabFullLinkLine(status: HoyolabLinkStatus): string {
  switch (status.full.state) {
    case 'registered': {
      const date = status.full.updatedAt ? formatJstDate(status.full.updatedAt) : null;
      return date ? `✅ 登録済みです（最終登録: ${date}）` : '✅ 登録済みです';
    }
    case 'expired':
      return '⚠️ 登録した連携の有効期限が切れています（再登録が必要です）';
    default:
      return '❌ まだ登録されていません';
  }
}

export function hoyolabEasyLinkLine(status: HoyolabLinkStatus, now: Date = new Date()): string {
  const notSaved = '❌ スターレのキーは保存されていません（キーの有効期限は約24時間です）';
  const expiresAt = status.easy.starrail.expiresAt;
  if (status.easy.starrail.state !== 'saved' || !expiresAt) return notSaved;
  const remainingMs = new Date(expiresAt).getTime() - now.getTime();
  if (Number.isNaN(remainingMs) || remainingMs <= 0) return notSaved;
  const hours = Math.max(1, Math.round(remainingMs / 3_600_000));
  return `✅ スターレのキーが保存されています（あと約${hours}時間）`;
}

export function buildHoyolabLinkStatusEmbed(
  status: HoyolabLinkStatus,
  now: Date = new Date(),
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle('🔗 HoYoLAB 連携の状態')
    .setColor(status.full.state === 'registered' ? 0x57f287 : 0xf5b942)
    .addFields(
      {
        name: 'フル連携（チェックイン・定期取り込みなど）',
        value: hoyolabFullLinkLine(status),
      },
      {
        name: 'かんたん連携（スタレの祈願履歴）',
        value: hoyolabEasyLinkLine(status, now),
      },
    );
  if (status.full.state !== 'registered') {
    embed.addFields({
      name: '連携・再登録の方法',
      value: `ポータルの連携ページで登録・再登録できます。PCでは画面の案内に沿って進めてください。スマホの方は下の「かんたん連携」が使えます: ${HOYOLAB_SETTINGS_URL}`,
    });
  }
  if (status.easy.starrail.state !== 'saved') {
    embed.addFields({
      name: 'かんたん連携について',
      value: `スマホでも連携できます。ゲーム内で祈願履歴のページを開いてリンクをコピーし、スタレの祈願履歴ページに貼り付けてください: ${HOYOLAB_STARRAIL_GACHA_URL}`,
    });
  }
  return embed;
}

export function buildHoyolabLinkStatusComponents(
  status: HoyolabLinkStatus,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons = [
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('ポータルで連携する')
      .setURL(HOYOLAB_SETTINGS_URL),
  ];
  if (status.easy.starrail.state !== 'saved') {
    buttons.push(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('スタレの祈願履歴ページ')
        .setURL(HOYOLAB_STARRAIL_GACHA_URL),
    );
  }
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)];
}

/** link-status 用のエラー文面 (導線先が異なる bot_api_disabled だけ差し替える) */
export function formatHoyolabLinkApiError(result: HoyolabApiResult): string {
  const code = result.data ? apiString(result.data['code']) : null;
  if (code === 'bot_api_disabled') return HOYOLAB_LINK_UNAVAILABLE_MESSAGE;
  return formatHoyolabApiError(result);
}

// ---------------------------------------------------------------------------
// 連打抑止 (同一ユーザーの実行中フラグ)
// ---------------------------------------------------------------------------

const inFlight = new Set<string>();

/** 実行を開始できたら true、既に実行中なら false を返す */
export function beginHoyolabCheckin(key: string): boolean {
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  return true;
}

export function endHoyolabCheckin(key: string): void {
  inFlight.delete(key);
}

export function isHoyolabCheckinInFlight(key: string): boolean {
  return inFlight.has(key);
}

// ---------------------------------------------------------------------------
// コマンド実行
// ---------------------------------------------------------------------------

type HoyolabContext = {
  config: HoyolabConfig;
  guildId: string;
  logger: { error: (obj: unknown, msg: string) => void };
};

interface HoyolabCommandInteraction {
  guildId: string | null;
  user: { id: string };
  reply(options: { content: string; flags?: number }): Promise<unknown>;
  deferReply(options?: { flags?: number }): Promise<unknown>;
  editReply(
    options:
      | string
      | {
          embeds?: EmbedBuilder[];
          components?: ActionRowBuilder<ButtonBuilder>[];
        },
  ): Promise<unknown>;
}

export async function executeHoyolabCheckinCommand(
  context: HoyolabContext,
  interaction: HoyolabCommandInteraction,
  env: Partial<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const api = resolveHoyolabApiConfig(env);
  if (!api) {
    await interaction.reply({
      content: HOYOLAB_UNAVAILABLE_MESSAGE,
      flags: EPHEMERAL_FLAG,
    });
    return;
  }
  const key = `${context.guildId}:${interaction.user.id}`;
  if (!beginHoyolabCheckin(key)) {
    await interaction.reply({
      content: HOYOLAB_IN_PROGRESS_MESSAGE,
      flags: EPHEMERAL_FLAG,
    });
    return;
  }
  try {
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callHoyolabApi(api, HOYOLAB_CHECKIN_PATH, {
      discordUserId: interaction.user.id,
      guildId: context.guildId,
    });
    if (!result.ok) {
      await interaction.editReply(formatHoyolabApiError(result));
      return;
    }
    const parsed = parseHoyolabCheckinRun(result.data);
    if (!parsed) {
      await interaction.editReply(
        'チェックインの結果を取得できませんでした。時間を置いて再度お試しください。',
      );
      return;
    }
    await interaction.editReply({ embeds: [buildHoyolabCheckinEmbed(parsed)] });
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Hoyolab checkin command failed',
    );
    await interaction
      .editReply('チェックインを実行できませんでした。少し待ってからお試しください。')
      .catch(() => undefined);
  } finally {
    endHoyolabCheckin(key);
  }
}

export async function executeHoyolabLinkCommand(
  context: HoyolabContext,
  interaction: HoyolabCommandInteraction,
  env: Partial<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const api = resolveHoyolabApiConfig(env);
  if (!api) {
    await interaction.reply({
      content: HOYOLAB_LINK_UNAVAILABLE_MESSAGE,
      flags: EPHEMERAL_FLAG,
    });
    return;
  }
  try {
    await interaction.deferReply({ flags: EPHEMERAL_FLAG });
    const result = await callHoyolabApi(api, HOYOLAB_LINK_STATUS_PATH, {
      discordUserId: interaction.user.id,
      guildId: context.guildId,
    });
    if (!result.ok) {
      await interaction.editReply(formatHoyolabLinkApiError(result));
      return;
    }
    const parsed = parseHoyolabLinkStatus(result.data);
    if (!parsed) {
      await interaction.editReply(
        '連携の状態を取得できませんでした。時間を置いて再度お試しください。',
      );
      return;
    }
    await interaction.editReply({
      embeds: [buildHoyolabLinkStatusEmbed(parsed)],
      components: buildHoyolabLinkStatusComponents(parsed),
    });
  } catch (error) {
    context.logger.error(
      { error: error instanceof Error ? error.name : 'UnknownError' },
      'Hoyolab link command failed',
    );
    await interaction
      .editReply('連携の状態を確認できませんでした。少し待ってからお試しください。')
      .catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Plugin 定義
// ---------------------------------------------------------------------------

export const hoyolabPlugin = definePlugin<HoyolabConfig, unknown, PrismaClient>({
  manifest: hoyolabManifest,
  provideCommands(context) {
    const checkin: CommandHandler<ChatInputCommandInteraction> = {
      definition: hoyolabManifest.commands[0]!,
      async execute(interaction) {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'このコマンドはDiscordサーバー内でのみ利用できます。',
            flags: EPHEMERAL_FLAG,
          });
          return;
        }
        const config = normalizeHoyolabConfig(context.config);
        if (!config.enabled) {
          await interaction.reply({
            content: 'HoYoLAB連携は現在無効です。',
            flags: EPHEMERAL_FLAG,
          });
          return;
        }
        await executeHoyolabCheckinCommand(
          { config, guildId: context.guildId, logger: context.logger },
          interaction,
        );
      },
    };
    const link: CommandHandler<ChatInputCommandInteraction> = {
      definition: hoyolabManifest.commands[1]!,
      async execute(interaction) {
        if (!interaction.guildId) {
          await interaction.reply({
            content: 'このコマンドはDiscordサーバー内でのみ利用できます。',
            flags: EPHEMERAL_FLAG,
          });
          return;
        }
        const config = normalizeHoyolabConfig(context.config);
        if (!config.enabled) {
          await interaction.reply({
            content: 'HoYoLAB連携は現在無効です。',
            flags: EPHEMERAL_FLAG,
          });
          return;
        }
        await executeHoyolabLinkCommand(
          { config, guildId: context.guildId, logger: context.logger },
          interaction,
        );
      },
    };
    return [checkin, link];
  },
});
