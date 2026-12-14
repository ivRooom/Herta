import { createHmac, randomUUID } from 'node:crypto';

/**
 * member-applications プラグインのコアロジック (I/O は API 呼び出しのみ)。
 * パネル/モーダルの組み立て・設定正規化・Bot API クライアントを
 * tickets-core / minecraft-status と同型に持ち、単体テストで固定する。
 *
 * WL 申請の提出先は既存の Minecraft Bot API (`POST /minecraft/bot/link/request`)
 * で、署名形式・エラー文面は minecraft-status の precedent と一致させる。
 * デイリー問題の提出先は Submit Bot API (`POST /submit/bot/daily-quiz`) で、
 * 署名形式は同じだが共有鍵は系統別の `HERTA_SUBMIT_BOT_SECRET` を使う。
 * 今日は何の日の提出先は Submit Bot API (`POST /submit/bot/today-history`、
 * ivrm-web #2603 S3) で、署名形式は同じだがシークレットは系統別の
 * `HERTA_SUBMIT_BOT_SECRET` を使う (ivrm-web 側と同名・同値)。
 * プロフィール申請の提出先は Submit Bot API (`POST /submit/bot/profile`、
 * ivrm-web #2604 S4) で、必須5項目のみを送り、任意7群は Web で追記する
 * (K2)。
 * アカウント判定は API 側の認証段 (`users.discord_user_id` を引き、無ければ
 * 404 `user_not_registered`) が担うため、このプラグイン側に判定は持たない。
 */

export const MEMBER_APPLICATIONS_PORTAL_URL = 'https://member.ivrm.jp';
export const MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL = 'https://member.ivrm.jp/minecraft';
export const MEMBER_APPLICATIONS_DAILY_QUIZ_SUBMISSIONS_URL =
  'https://member.ivrm.jp/daily-quiz-submissions';

/** 申請種別。後続スライス (記念日) で追加する。 */
export type MemberApplicationKind = 'minecraft-link' | 'daily-quiz' | 'today-history' | 'profile';

const MEMBER_APPLICATION_KINDS: readonly MemberApplicationKind[] = [
  'minecraft-link',
  'daily-quiz',
  'today-history',
  'profile',
];

export function isMemberApplicationKind(value: unknown): value is MemberApplicationKind {
  return (
    typeof value === 'string' && (MEMBER_APPLICATION_KINDS as readonly string[]).includes(value)
  );
}

export function memberApplicationKindLabel(kind: MemberApplicationKind): string {
  switch (kind) {
    case 'minecraft-link':
      return 'Minecraft連携申請';
    case 'daily-quiz':
      return 'デイリー問題を投稿';
    case 'today-history':
      return '今日は何の日を投稿';
    case 'profile':
      return 'プロフィール申請';
  }
}

export function memberApplicationKindDescription(kind: MemberApplicationKind): string {
  switch (kind) {
    case 'minecraft-link':
      return 'Minecraftアカウントの連携（ホワイトリスト登録）を申請します。承認されると自動でホワイトリストへ反映されます。';
    case 'daily-quiz':
      return `デイリー問題（クイズ／なぞなぞ）を投稿します。運営の審査を経て採用されるとデイリー問題として出題されます。画像・音声・動画ファイルを使った問題を登録したい方は[こちら](${MEMBER_APPLICATIONS_DAILY_QUIZ_SUBMISSIONS_URL})から提出してください。`;
    case 'today-history':
      return '「今日は何の日」に載せたい記念日・出来事を投稿します。運営の審査後に掲載されます。出典URLが必須です。';
    case 'profile':
      return 'プロフィールの新規/更新を申請します。必須5項目（表示名／slug／誕生日／好きなゲーム／自己紹介）のみ Discord から提出でき、任意項目は Web ポータルで追記できます。運営の審査後に公開されます。';
  }
}

export interface MemberApplicationEmbed {
  title?: string;
  description?: string;
  color?: number;
  fields?: Array<{ name: string; value: string; inline?: boolean }>;
  footer?: { text: string };
}

export const MEMBER_APPLICATIONS_EMBED_COLOR = 0x5865f2;

export interface MemberApplicationsConfig {
  enabled: boolean;
  panelChannelId: string | null;
  staffRoleIds: string[];
  enabledKinds: MemberApplicationKind[];
}

const SNOWFLAKE_PATTERN = /^\d+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function snowflakeOrNull(value: unknown): string | null {
  return typeof value === 'string' && SNOWFLAKE_PATTERN.test(value) ? value : null;
}

export function normalizeMemberApplicationsConfig(value: unknown): MemberApplicationsConfig {
  const source = isRecord(value) ? value : {};
  const kindFlags: Array<[MemberApplicationKind, unknown, boolean]> = [
    ['minecraft-link', source.minecraftLinkEnabled, true],
    ['daily-quiz', source.dailyQuizEnabled, true],
    // 今日は何の日は Submit Bot API 側の配線 (シークレット共有と
    // TODAY_IN_HISTORY_ENABLED) が前提のため、Studio 設定で明示的に
    // 有効化するまでボタンを出さない (opt-in)。
    ['today-history', source.todayHistoryEnabled, false],
    // プロフィールも Submit Bot API 側の配線 (シークレット共有と
    // API 側の profile 受け口) が前提のため、今日は何の日と同じく
    // Studio 設定で明示的に有効化するまでボタンを出さない (opt-in)。
    ['profile', source.profileEnabled, false],
  ];
  return {
    enabled: source.enabled === undefined ? true : source.enabled === true,
    panelChannelId: snowflakeOrNull(source.panelChannelId),
    staffRoleIds: Array.isArray(source.staffRoleIds)
      ? [
          ...new Set(
            source.staffRoleIds.filter(
              (id): id is string => typeof id === 'string' && SNOWFLAKE_PATTERN.test(id),
            ),
          ),
        ].slice(0, 10)
      : [],
    enabledKinds: kindFlags
      .filter(([, flag, fallback]) => (flag === undefined ? fallback : flag === true))
      .map(([kind]) => kind),
  };
}

/** パネル Embed。末尾にポータル未登録者向けの登録リンクを常設する (K3)。 */
export function buildMemberApplicationsPanelEmbed(
  config: MemberApplicationsConfig,
): MemberApplicationEmbed {
  return {
    title: '📮 ポータル申請',
    description:
      'メンバーポータルの申請を Discord から提出できます。\n申請には ivRooom ポータルアカウントが必要です（あなたの Discord アカウントと連携済みのポータルアカウントで申請されます）。',
    color: MEMBER_APPLICATIONS_EMBED_COLOR,
    fields: [
      ...config.enabledKinds.map((kind) => ({
        name: memberApplicationKindLabel(kind),
        value: memberApplicationKindDescription(kind),
      })),
      {
        name: 'ポータル未登録の方',
        value: `先に Web ポータルで登録してください: ${MEMBER_APPLICATIONS_PORTAL_URL}`,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Minecraft Bot API クライアント (minecraft-status と同じ署名形式・共有鍵)
// ---------------------------------------------------------------------------

export interface MemberApplicationsApiConfig {
  apiBaseUrl: string;
  // ivrm-web の HERTA_MINECRAFT_SYNC_SECRET と対になる HMAC 共有鍵
  secret: string;
}

/** IVRM_WEB_API_BASE_URL / HERTA_MINECRAFT_SYNC_SECRET が揃わない場合は null (機能は不活性) */
export function resolveMemberApplicationsApiConfig(
  env: Partial<Record<string, string | undefined>>,
): MemberApplicationsApiConfig | null {
  const rawUrl = env['IVRM_WEB_API_BASE_URL']?.trim();
  const secret = env['HERTA_MINECRAFT_SYNC_SECRET']?.trim();
  if (!rawUrl || !secret) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
    return { apiBaseUrl: rawUrl.replace(/\/+$/, ''), secret };
  } catch {
    return null;
  }
}

export interface MemberApplicationsApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * ivrm-web 側 herta-minecraft-service-auth.ts と同じ署名形式
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の HMAC-SHA256) で
 * signed request を構築する。ネットワークI/Oを含まないため単体テストで検証できる。
 */
export function buildMemberApplicationsApiRequest(
  config: MemberApplicationsApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { timestamp?: string; eventId?: string; idempotencyKey?: string } = {},
): MemberApplicationsApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `mapp-${randomUUID()}`;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${path}.${body}`)
    .digest('hex');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-IVRM-Timestamp': timestamp,
    'X-IVRM-Event-Id': eventId,
    'X-IVRM-Signature': signature,
  };
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
  return {
    url: `${config.apiBaseUrl}${path}`,
    init: {
      method: 'POST',
      headers,
      body,
    },
  };
}

export interface MemberApplicationsApiResult {
  ok: boolean;
  status: number;
  data: Record<string, unknown> | null;
}

const FETCH_TIMEOUT_MS = 5_000;

export async function callMemberApplicationsApi(
  config: MemberApplicationsApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { idempotencyKey?: string } = {},
): Promise<MemberApplicationsApiResult> {
  const request = buildMemberApplicationsApiRequest(config, path, fields, options);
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

export function memberApplicationApiErrorCode(result: MemberApplicationsApiResult): string | null {
  const code = result.data?.['code'];
  return typeof code === 'string' && code.length > 0 ? code : null;
}

export function isUserNotRegisteredResult(result: MemberApplicationsApiResult): boolean {
  return memberApplicationApiErrorCode(result) === 'user_not_registered';
}

/** アカウント無しユーザーへの誘導文 (minecraft-status の precedent と同一文面)。 */
export const MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE =
  'ivRooomアカウントが見つかりませんでした。先に Web ポータルで登録してください: https://member.ivrm.jp';

export const MEMBER_APPLICATIONS_UNAVAILABLE_MESSAGE =
  'Minecraft連携機能は現在利用できません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp/minecraft';

export const MINECRAFT_LINK_SUCCESS_MESSAGE = `連携申請を受け付けました。審査が終わると自動でホワイトリストへ反映されます。状態は Web ポータル（${MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL}）で確認できます（/mc link の status でも確認できます）。`;

/** Bot API のエラーコードを Discord 向けの文面にする (minecraft-status の precedent と同文面) */
export function formatMemberApplicationApiError(result: MemberApplicationsApiResult): string {
  const code = memberApplicationApiErrorCode(result);
  switch (code) {
    case 'user_not_registered':
      return MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE;
    case 'bot_api_disabled':
      return 'Bot連携は現在有効化されていません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp/minecraft';
    case 'approved_user_link_exists':
      return 'すでにMinecraftアカウントと連携済みです。';
    case 'pending_user_request_exists':
    case 'pending_request_exists':
      return `すでに連携申請中です。状態は Web ポータル（${MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL}）で確認できます（/mc link の status でも確認できます）。`;
    case 'approved_uuid_link_exists':
      return 'そのMinecraftアカウントは別のユーザーに連携済みです。';
    case 'pending_uuid_request_exists':
      return 'そのMinecraftアカウントは別の申請で審査中です。';
    case 'minecraft_profile_not_found':
      return 'Minecraftユーザーが見つかりませんでした。ユーザー名を確認してください。';
    case 'minecraft_profile_unavailable':
      return 'Minecraftプロフィールの確認に失敗しました。時間を置いて再度お試しください。';
    default:
      break;
  }
  if (result.status === 0) {
    return '連携APIへ接続できませんでした。時間を置いて再度お試しください。';
  }
  return `エラーが発生しました（${code ?? `HTTP ${result.status}`}）。時間を置いて再度お試しください。`;
}

// ---------------------------------------------------------------------------
// Submit Bot API クライアント (デイリー問題・今日は何の日。署名形式は
// Minecraft 系と同じだが、共有鍵は系統別の HERTA_SUBMIT_BOT_SECRET を使う)
// ---------------------------------------------------------------------------

/** IVRM_WEB_API_BASE_URL / HERTA_SUBMIT_BOT_SECRET が揃わない場合は null (機能は不活性) */
export function resolveMemberApplicationsSubmitApiConfig(
  env: Partial<Record<string, string | undefined>>,
): MemberApplicationsApiConfig | null {
  const rawUrl = env['IVRM_WEB_API_BASE_URL']?.trim();
  const secret = env['HERTA_SUBMIT_BOT_SECRET']?.trim();
  if (!rawUrl || !secret) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
    return { apiBaseUrl: rawUrl.replace(/\/+$/, ''), secret };
  } catch {
    return null;
  }
}

/**
 * Submit Bot API 呼び出し。eventId を呼び出し側 (interaction id 由来) で
 * 指定できるのが Minecraft 系との違いで、API 側はこの event id を
 * 冪等キーとして使うため、同じ interaction の再配送では二重提出に
 * ならない。
 */
export async function callMemberApplicationsSubmitApi(
  config: MemberApplicationsApiConfig,
  path: string,
  fields: Record<string, unknown>,
  options: { eventId?: string } = {},
): Promise<MemberApplicationsApiResult> {
  const request = buildMemberApplicationsApiRequest(config, path, fields, options);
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

export const MEMBER_APPLICATIONS_SUBMIT_UNAVAILABLE_MESSAGE =
  'その申請機能は現在利用できません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp';

export const DAILY_QUIZ_SUCCESS_MESSAGE =
  'デイリー問題を受け付けました。運営の審査を経て、採用されるとデイリー問題として出題されます。';

export const DAILY_QUIZ_NOT_ENABLED_MESSAGE =
  'デイリー問題の投稿は現在受け付けていません。Web ポータルから提出できます: https://member.ivrm.jp';

/** /submit/bot/account の応答からデイリー問題の有効化状態を読む。不明な形なら null。 */
export function parseSubmitBotDailyQuizEnabled(
  data: Record<string, unknown> | null,
): boolean | null {
  if (!data || data['registered'] !== true) return null;
  const submissions = data['submissions'];
  if (typeof submissions !== 'object' || submissions === null || Array.isArray(submissions)) {
    return null;
  }
  const dailyQuiz = (submissions as Record<string, unknown>)['dailyQuiz'];
  return typeof dailyQuiz === 'boolean' ? dailyQuiz : null;
}

/** Submit Bot API のエラーコードを Discord 向けの文面にする */
export function formatMemberApplicationSubmitApiError(result: MemberApplicationsApiResult): string {
  const code = memberApplicationApiErrorCode(result);
  switch (code) {
    case 'user_not_registered':
      return MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE;
    case 'bot_api_disabled':
      return 'Bot連携は現在有効化されていません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp';
    case 'submissions_not_enabled':
      return DAILY_QUIZ_NOT_ENABLED_MESSAGE;
    case 'invalid_quiz':
      return '問題の内容を確認してください。問題文（300字まで）／選択肢は4つ（各80字まで・重複なし）／正解番号は1〜4／解説（300字まで）／カテゴリは quiz（クイズ）または riddle（なぞなぞ）です。';
    case 'media_requires_web':
      return '画像付きの問題は Discord から提出できません。Web ポータルから提出してください: https://member.ivrm.jp';
    case 'duplicate_submission':
      return '同じ内容の申請がすでにあります。時間を置いて再度お試しください。';
    default:
      break;
  }
  if (result.status === 0) {
    return '申請APIへ接続できませんでした。時間を置いて再度お試しください。';
  }
  return `エラーが発生しました（${code ?? `HTTP ${result.status}`}）。時間を置いて再度お試しください。`;
}

// ---------------------------------------------------------------------------
// デイリー問題モーダルの入力整形 (K6 案A: 選択肢は改行区切り1欄)
// ---------------------------------------------------------------------------

export interface DailyQuizModalInput {
  question: string;
  choicesText: string;
  correctAnswer: string;
  explanation: string;
  category: string;
}

export type DailyQuizSubmissionFields =
  | {
      ok: true;
      fields: {
        question: string;
        choices: string[];
        correctChoiceIndex: number;
        explanation: string;
        category: 'quiz' | 'riddle';
      };
    }
  | { ok: false; error: string };

const FULLWIDTH_DIGITS = '１２３４５６７８９０';

function normalizeAnswerNumber(raw: string): string {
  return raw
    .trim()
    .replace(/[１-９０]/g, (char) => String((FULLWIDTH_DIGITS.indexOf(char) + 1) % 10))
    .replace(/\s+/g, '');
}

/**
 * モーダルの5欄を API の下書き形へ整形する。構造の問題 (選択肢の数・
 * 正解番号・カテゴリ) は項目名を明示してここで弾き、内容の検証
 * (文字数・重複など) は API 側の共有検証に委ねる。
 */
export function buildDailyQuizSubmissionFields(
  input: DailyQuizModalInput,
): DailyQuizSubmissionFields {
  const question = input.question.trim();
  if (!question) return { ok: false, error: '問題文を入力してください。' };
  const choices = input.choicesText
    .split(/\r?\n/)
    .map((choice) => choice.trim())
    .filter((choice) => choice.length > 0);
  if (choices.length !== 4) {
    return {
      ok: false,
      error: `選択肢は4つを改行で区切って入力してください（現在 ${choices.length} 個です）。`,
    };
  }
  const answer = normalizeAnswerNumber(input.correctAnswer);
  if (!/^[1-4]$/.test(answer)) {
    return { ok: false, error: '正解番号は1〜4で入力してください。' };
  }
  const categoryRaw = input.category.trim().toLowerCase();
  const category =
    categoryRaw === 'quiz' || categoryRaw === 'クイズ'
      ? 'quiz'
      : categoryRaw === 'riddle' || categoryRaw === 'なぞなぞ'
        ? 'riddle'
        : null;
  if (!category) {
    return {
      ok: false,
      error: 'カテゴリは quiz（クイズ）または riddle（なぞなぞ）で入力してください。',
    };
  }
  return {
    ok: true,
    fields: {
      question,
      choices,
      correctChoiceIndex: Number(answer) - 1,
      explanation: input.explanation.trim(),
      category,
    },
  };
}

// ---------------------------------------------------------------------------
// 今日は何の日 (Submit Bot API `POST /submit/bot/today-history`、#2603 S3)
// ---------------------------------------------------------------------------

export const TODAY_HISTORY_SUBMIT_PATH = '/submit/bot/today-history';

export const TODAY_HISTORY_SUCCESS_MESSAGE =
  '今日は何の日の投稿を受け付けました。運営の審査後に「今日は何の日」へ掲載されます。';

export const TODAY_HISTORY_DUPLICATE_MESSAGE =
  'その投稿は既に受け付け済みです（再送信として処理されました）。運営の審査後に「今日は何の日」へ掲載されます。';

export const TODAY_HISTORY_UNAVAILABLE_MESSAGE =
  '今日は何の日の投稿は現在利用できません（運営側の設定待ちです）。Web ポータルから投稿できます: https://member.ivrm.jp';

export const TODAY_HISTORY_DATE_FORMAT_MESSAGE =
  '日付は MM-DD（毎年）または YYYY-MM-DD（単発）の形式で入力してください（例: 12-25 / 2026-12-25）。';

export type TodayHistoryDateInput =
  | { recurrence: 'annual'; monthDay: string; exactDate: null }
  | { recurrence: 'once'; monthDay: null; exactDate: string };

const MONTH_DAY_PATTERN = /^(\d{2})-(\d{2})$/;
const EXACT_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// 2月は29日まで許す (うるう年に発火する記念日。Web 側 isValidMonthDay と同じ前提)
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isRealMonthDay(month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= (DAYS_IN_MONTH[month - 1] ?? 0);
}

function isRealDate(year: number, month: number, day: number): boolean {
  if (!isRealMonthDay(month, day)) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * モーダルの日付欄を API の recurrence 形へ変換する (Issue #2603 の
 * 「recurrence は日付形式から推定する」)。MM-DD は毎年、YYYY-MM-DD は
 * 単発。実在しない日付や形式違いは null を返し、呼び出し側が形式
 * エラーを返す。最終検証は API 側 (Web と同じ検証) が担う。
 */
export function parseTodayHistoryDateInput(value: string): TodayHistoryDateInput | null {
  const trimmed = value.trim();
  const monthDay = MONTH_DAY_PATTERN.exec(trimmed);
  if (monthDay) {
    if (!isRealMonthDay(Number(monthDay[1]), Number(monthDay[2]))) return null;
    return { recurrence: 'annual', monthDay: trimmed, exactDate: null };
  }
  const exactDate = EXACT_DATE_PATTERN.exec(trimmed);
  if (exactDate) {
    if (!isRealDate(Number(exactDate[1]), Number(exactDate[2]), Number(exactDate[3]))) {
      return null;
    }
    return { recurrence: 'once', monthDay: null, exactDate: trimmed };
  }
  return null;
}

const TODAY_HISTORY_FIELD_LABELS: Record<string, string> = {
  entry: '入力内容',
  title: 'タイトル',
  summary: '概要',
  category: 'カテゴリ',
  sourceUrl: '出典URL',
  recurrence: '日付',
  monthDay: '日付',
  exactDate: '日付',
  originYear: '年代',
  sourceLabel: '出典名',
  seriesKey: 'シリーズ',
  tagNames: 'タグ',
};

/**
 * API の検証エラー (invalid_entry の details.errors) から、該当項目を
 * 日本語ラベルで明示する文面を作る (再入力の促進が目的。API 側の
 * メッセージ自体は英語のため載せない)。
 */
export function formatTodayHistoryValidationError(result: MemberApplicationsApiResult): string {
  const details = result.data?.['details'];
  const errors =
    typeof details === 'object' && details !== null && !Array.isArray(details)
      ? (details as Record<string, unknown>)['errors']
      : undefined;
  const labels: string[] = [];
  if (Array.isArray(errors)) {
    for (const error of errors) {
      if (typeof error !== 'object' || error === null) continue;
      const field = (error as Record<string, unknown>)['field'];
      if (typeof field !== 'string') continue;
      const label = TODAY_HISTORY_FIELD_LABELS[field] ?? field;
      if (!labels.includes(label)) labels.push(label);
    }
  }
  if (labels.length === 0) {
    return '入力内容に問題があります。内容を確認してもう一度お試しください。';
  }
  return `入力内容を確認してください：${labels.join('、')}\n出典URLは https:// で始まるURLが必須です。修正してもう一度お試しください。`;
}

/** Submit Bot API のエラーコードを今日は何の日向けの文面にする */
export function formatTodayHistoryApiError(result: MemberApplicationsApiResult): string {
  const code = memberApplicationApiErrorCode(result);
  switch (code) {
    case 'user_not_registered':
      return MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE;
    case 'bot_api_disabled':
      return 'Bot連携は現在有効化されていません（運営側の設定待ちです）。Web ポータルから投稿できます: https://member.ivrm.jp';
    case 'today_history_unavailable':
      return TODAY_HISTORY_UNAVAILABLE_MESSAGE;
    case 'invalid_entry':
      return formatTodayHistoryValidationError(result);
    case 'today_history_transition_conflict':
      return 'その投稿は既に処理中です。少し待ってから再度お試しください。';
    default:
      break;
  }
  if (result.status === 0) {
    return '投稿APIへ接続できませんでした。時間を置いて再度お試しください。';
  }
  return `エラーが発生しました（${code ?? `HTTP ${result.status}`}）。時間を置いて再度お試しください。`;
}

export function isTodayHistoryDuplicateResult(result: MemberApplicationsApiResult): boolean {
  return result.data?.['duplicate'] === true;
}

// ---------------------------------------------------------------------------
// プロフィール申請 (Submit Bot API `POST /submit/bot/profile`、#2604 S4)
// ---------------------------------------------------------------------------

export const PROFILE_SUBMIT_PATH = '/submit/bot/profile';

/** 任意7群の Web 追記案内 (K2)。提出完了時に必ず添える。 */
export const PROFILE_OPTIONAL_FIELDS_NOTICE =
  '任意項目（好きな音楽・ジャンル・タグ・プレイスタイル・活動時間・使用デバイス・SNSアカウント）は Discord からは入力できません。提出後に Web ポータルで追記できます: https://member.ivrm.jp';

export const PROFILE_SUCCESS_MESSAGE = `プロフィール申請を受け付けました。運営の審査後にプロフィールが公開されます。\n${PROFILE_OPTIONAL_FIELDS_NOTICE}`;

export const PROFILE_NOT_ENABLED_MESSAGE =
  'プロフィール申請は現在受け付けていません。Web ポータルから申請できます: https://member.ivrm.jp';

export const PROFILE_UNAVAILABLE_MESSAGE =
  'プロフィール申請は現在利用できません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp';

/** /submit/bot/account の応答からプロフィール申請の有効化状態を読む。不明な形なら null。 */
export function parseSubmitBotProfileEnabled(data: Record<string, unknown> | null): boolean | null {
  if (!data || data['registered'] !== true) return null;
  const submissions = data['submissions'];
  if (typeof submissions !== 'object' || submissions === null || Array.isArray(submissions)) {
    return null;
  }
  const profile = (submissions as Record<string, unknown>)['profile'];
  return typeof profile === 'boolean' ? profile : null;
}

export interface ProfileModalInput {
  displayName: string;
  slug: string;
  birthday: string;
  favoriteGame: string;
  shortBio: string;
}

export type ProfileSubmissionFields =
  | {
      ok: true;
      fields: {
        displayName: string;
        slug: string;
        birthday: string;
        favoriteGame: string;
        shortBio: string;
      };
    }
  | { ok: false; error: string };

/** Web 側 validateMemberProfileDraft と同じ slug 形式 (小文字化してから判定する) */
const PROFILE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROFILE_BIRTHDAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export const PROFILE_SLUG_MESSAGE =
  'slug は3〜40文字の小文字英数字とハイフンで入力してください（ハイフンの連続・先頭・末尾は不可）。';

export const PROFILE_BIRTHDAY_MESSAGE =
  '誕生日は YYYY-MM-DD の形式で、未来でない実在する日付を入力してください（例: 2000-01-01）。';

/**
 * モーダルの必須5欄を API の下書き形へ整形する。slug と誕生日は形式
 * ミスが起きやすいため項目名を明示してここで弾き、文字数や予約語など
 * 内容の最終検証は API 側 (Web と同じ validateMemberProfileDraft) に
 * 委ねる。slug は Web と同じく小文字化して送る。
 */
export function buildProfileSubmissionFields(input: ProfileModalInput): ProfileSubmissionFields {
  const displayName = input.displayName.trim();
  if (!displayName) return { ok: false, error: '表示名を入力してください。' };
  const slug = input.slug.trim().toLowerCase();
  if (slug.length < 3 || slug.length > 40 || !PROFILE_SLUG_PATTERN.test(slug)) {
    return { ok: false, error: PROFILE_SLUG_MESSAGE };
  }
  const birthday = input.birthday.trim();
  const birthdayMatch = PROFILE_BIRTHDAY_PATTERN.exec(birthday);
  if (
    !birthdayMatch ||
    !isRealDate(Number(birthdayMatch[1]), Number(birthdayMatch[2]), Number(birthdayMatch[3])) ||
    birthday > new Date().toISOString().slice(0, 10)
  ) {
    return { ok: false, error: PROFILE_BIRTHDAY_MESSAGE };
  }
  const favoriteGame = input.favoriteGame.trim();
  if (!favoriteGame) return { ok: false, error: '好きなゲームを入力してください。' };
  const shortBio = input.shortBio.trim();
  if (!shortBio) return { ok: false, error: '自己紹介を入力してください。' };
  return { ok: true, fields: { displayName, slug, birthday, favoriteGame, shortBio } };
}

const PROFILE_FIELD_LABELS: Record<string, string> = {
  body: '入力内容',
  displayName: '表示名',
  slug: 'slug',
  birthday: '誕生日',
  favoriteGame: '好きなゲーム',
  shortBio: '自己紹介',
};

/**
 * API の検証エラー (details.errors) から、該当項目を日本語ラベルで
 * 明示する文面を作る (今日は何の日と同じ作法。API 側の英語メッセージ
 * 自体は載せない)。
 */
export function formatProfileValidationError(result: MemberApplicationsApiResult): string {
  const details = result.data?.['details'];
  const errors =
    typeof details === 'object' && details !== null && !Array.isArray(details)
      ? (details as Record<string, unknown>)['errors']
      : undefined;
  const labels: string[] = [];
  if (Array.isArray(errors)) {
    for (const error of errors) {
      if (typeof error !== 'object' || error === null) continue;
      const field = (error as Record<string, unknown>)['field'];
      if (typeof field !== 'string') continue;
      const label = PROFILE_FIELD_LABELS[field] ?? field;
      if (!labels.includes(label)) labels.push(label);
    }
  }
  if (labels.length === 0) {
    return '入力内容に問題があります。内容を確認してもう一度お試しください。';
  }
  return `入力内容を確認してください：${labels.join('、')}\n表示名（80字まで）／slug（3〜40文字の小文字英数字とハイフン）／誕生日（YYYY-MM-DD・未来不可）／好きなゲーム（100字まで）／自己紹介（500字まで）です。修正してもう一度お試しください。`;
}

/** Submit Bot API のエラーコードをプロフィール申請向けの文面にする */
export function formatProfileApiError(result: MemberApplicationsApiResult): string {
  const code = memberApplicationApiErrorCode(result);
  switch (code) {
    case 'user_not_registered':
      return MEMBER_APPLICATIONS_NOT_REGISTERED_MESSAGE;
    case 'bot_api_disabled':
      return 'Bot連携は現在有効化されていません（運営側の設定待ちです）。Web ポータルから申請できます: https://member.ivrm.jp';
    case 'submissions_not_enabled':
      return PROFILE_NOT_ENABLED_MESSAGE;
    case 'profile_unavailable':
      return PROFILE_UNAVAILABLE_MESSAGE;
    case 'invalid_profile':
    case 'invalid_draft':
      return formatProfileValidationError(result);
    default:
      break;
  }
  if (result.status === 0) {
    return '申請APIへ接続できませんでした。時間を置いて再度お試しください。';
  }
  return `エラーが発生しました（${code ?? `HTTP ${result.status}`}）。時間を置いて再度お試しください。`;
}

// ---------------------------------------------------------------------------
// Minecraft ユーザー名の検証と、二重送信の抑止
// ---------------------------------------------------------------------------

/** Minecraft ユーザー名は 3〜16 文字の英数字とアンダースコア (Web 側の作成コアと同じ前提)。 */
export const MINECRAFT_USERNAME_PATTERN = /^[A-Za-z0-9_]{3,16}$/;

export function isValidMinecraftUsername(value: string): boolean {
  return MINECRAFT_USERNAME_PATTERN.test(value);
}

export function memberApplicationSubmissionKey(
  guildId: string,
  userId: string,
  kind: MemberApplicationKind,
): string {
  return `${guildId}:${userId}:${kind}`;
}

/**
 * interaction 単位の二重送信抑止。モーダル送信の処理中は同じ
 * (guild, user, kind) の再送信を受け付けない。API 側にも pending 重複の
 * 409 があるため、これは多重防御の Herta 側の一段目。
 */
export class MemberApplicationSubmissionGuard {
  private readonly inFlight = new Set<string>();

  tryAcquire(key: string): boolean {
    if (this.inFlight.has(key)) return false;
    this.inFlight.add(key);
    return true;
  }

  release(key: string): void {
    this.inFlight.delete(key);
  }

  isInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }
}
