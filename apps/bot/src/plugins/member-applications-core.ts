import { createHmac, randomUUID } from 'node:crypto';

/**
 * member-applications プラグインのコアロジック (I/O は API 呼び出しのみ)。
 * パネル/モーダルの組み立て・設定正規化・Bot API クライアントを
 * tickets-core / minecraft-status と同型に持ち、単体テストで固定する。
 *
 * WL 申請の提出先は既存の Minecraft Bot API (`POST /minecraft/bot/link/request`)
 * で、署名形式・エラー文面は minecraft-status の precedent と一致させる。
 * アカウント判定は API 側の認証段 (`users.discord_user_id` を引き、無ければ
 * 404 `user_not_registered`) が担うため、このプラグイン側に判定は持たない。
 */

export const MEMBER_APPLICATIONS_PORTAL_URL = 'https://member.ivrm.jp';
export const MEMBER_APPLICATIONS_MINECRAFT_PORTAL_URL = 'https://member.ivrm.jp/minecraft';

/** 申請種別。後続スライス (デイリー問題/今日は何の日/プロフィール/記念日) で追加する。 */
export type MemberApplicationKind = 'minecraft-link';

const MEMBER_APPLICATION_KINDS: readonly MemberApplicationKind[] = ['minecraft-link'];

export function isMemberApplicationKind(value: unknown): value is MemberApplicationKind {
  return (
    typeof value === 'string' && (MEMBER_APPLICATION_KINDS as readonly string[]).includes(value)
  );
}

export function memberApplicationKindLabel(kind: MemberApplicationKind): string {
  switch (kind) {
    case 'minecraft-link':
      return 'Minecraft連携申請';
  }
}

export function memberApplicationKindDescription(kind: MemberApplicationKind): string {
  switch (kind) {
    case 'minecraft-link':
      return 'Minecraftアカウントの連携（ホワイトリスト登録）を申請します。承認されると自動でホワイトリストへ反映されます。';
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
  options: { timestamp?: string; eventId?: string } = {},
): MemberApplicationsApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `mapp-${randomUUID()}`;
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
): Promise<MemberApplicationsApiResult> {
  const request = buildMemberApplicationsApiRequest(config, path, fields);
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
