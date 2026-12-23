import { createHmac, randomUUID } from 'node:crypto';

/**
 * ポータル「あとで見る」Bot API クライアント (ivrm-web Epic #3228 の S3)。
 *
 * 展開メッセージの「あとで見るに保存」ボタンから、押した本人の
 * ポータルライブラリへリンクを保存する。保存の正本は ivrm-web の
 * Bot API (S1 #3229 で追加した POST /saved-links/bot/save) で、
 * このプラグインは資格情報もメンバー判定も持たない:
 * - 署名形式は HoYoLAB チェックイン (apps/bot の hoyolab) と同じ
 *   (`${timestamp}.${eventId}.POST.${pathname}.${body}` の
 *   HMAC-SHA256)。シークレットは専用の HERTA_SAVED_LINKS_BOT_SECRET
 *   で、他の Bot API 用とは分離する
 * - 送るのはボタンを押した本人の Discord ID だけで、API 側も
 *   その ID のメンバー行しか引けない (他人のライブラリへは
 *   構造的に保存できない)
 * - env (IVRM_WEB_API_BASE_URL / HERTA_SAVED_LINKS_BOT_SECRET) が
 *   揃わない間はボタン自体を表示しない (inert)。API 側も
 *   SAVED_LINKS_BOT_API_ENABLED フラグが立つまでは 401 を返すため、
 *   押下できても fail-soft に案内だけを返す
 * - 保存は API 側で (メンバー × URL) 冪等で、再押下は
 *   already_saved として返る (メンバーの編集は上書きされない)
 *
 * 表示文言はメンバー向けのみ: API の outcome / エラーコード等の
 * 内部分類はこのモジュール内の対応表で日本語に変換してから出す。
 */

export const SAVED_LINKS_SAVE_PATH = '/saved-links/bot/save';
export const SAVED_LINKS_LIST_URL = 'https://member.ivrm.jp/saved-links';
export const MEMBER_PORTAL_URL = 'https://member.ivrm.jp';
export const SAVED_LINKS_API_TIMEOUT_MS = 10_000;

export interface SavedLinksApiConfig {
  apiBaseUrl: string;
  // ivrm-web の HERTA_SAVED_LINKS_BOT_SECRET と対になる HMAC 共有鍵
  secret: string;
}

/** IVRM_WEB_API_BASE_URL / HERTA_SAVED_LINKS_BOT_SECRET が揃わない場合は null (機能は不活性) */
export function resolveSavedLinksApiConfig(
  env: Partial<Record<string, string | undefined>>,
): SavedLinksApiConfig | null {
  const rawUrl = env['IVRM_WEB_API_BASE_URL']?.trim();
  const secret = env['HERTA_SAVED_LINKS_BOT_SECRET']?.trim();
  if (!rawUrl || !secret) return null;
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
    // 末尾スラッシュの除去は正規表現を使わず線形走査で行う
    // (CodeQL: polynomial regular expression on uncontrolled data の回避)
    let end = rawUrl.length;
    while (end > 0 && rawUrl[end - 1] === '/') end -= 1;
    return { apiBaseUrl: rawUrl.slice(0, end), secret };
  } catch {
    return null;
  }
}

export interface SaveLinkInput {
  /** ボタンを押した本人の Discord ユーザー ID (保存先はこの人のライブラリ) */
  discordUserId: string;
  guildId: string;
  /** 保存対象の URL (展開 Embed の URL) */
  url: string;
  /** 展開時に判明しているタイトル。無ければ送らない (ポータルでは URL が表示される) */
  title?: string | null;
  /** 元メッセージ (リンク投稿) のチャンネル ID。「元のメッセージを見る」導線用 */
  channelId?: string | null;
  /** 元メッセージ (リンク投稿) の ID */
  messageId?: string | null;
}

export interface SavedLinksApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * ivrm-web 側 herta-saved-links-service-auth.ts と同じ署名形式で signed
 * request を構築する。ネットワークI/Oを含まないため単体テストで
 * 検証できる。body のキーは API 側の許可リスト (discordUserId /
 * guildId / url / title / channelId / messageId) だけに限定し、
 * 値が無い任意項目はキーごと送らない。
 */
export function buildSavedLinksApiRequest(
  config: SavedLinksApiConfig,
  input: SaveLinkInput,
  options: { timestamp?: string; eventId?: string } = {},
): SavedLinksApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `sl-${randomUUID()}`;
  const fields: Record<string, unknown> = {
    discordUserId: input.discordUserId,
    guildId: input.guildId,
    url: input.url,
  };
  if (input.title) fields['title'] = input.title;
  if (input.channelId) fields['channelId'] = input.channelId;
  if (input.messageId) fields['messageId'] = input.messageId;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${SAVED_LINKS_SAVE_PATH}.${body}`)
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${SAVED_LINKS_SAVE_PATH}`,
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

export type SaveLinkStatus =
  | 'created'
  | 'already_saved'
  | 'not_registered'
  | 'disabled'
  | 'auth_error'
  | 'unavailable'
  | 'failed';

export interface SaveLinkResult {
  status: SaveLinkStatus;
}

export interface SaveLinkFetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export type SaveLinkFetchLike = (
  url: string,
  init: SavedLinksApiRequest['init'] & { signal?: AbortSignal },
) => Promise<SaveLinkFetchResponseLike>;

/** Bot API を叩いて保存する。失敗は例外にせず status へ畳む (fail-soft) */
export async function saveLinkViaBotApi(
  config: SavedLinksApiConfig,
  input: SaveLinkInput,
  options: { fetchFn?: SaveLinkFetchLike; timeoutMs?: number } = {},
): Promise<SaveLinkResult> {
  const request = buildSavedLinksApiRequest(config, input);
  const fetchFn: SaveLinkFetchLike =
    options.fetchFn ?? ((url, init) => fetch(url, init) as Promise<SaveLinkFetchResponseLike>);
  let status = 0;
  let data: Record<string, unknown> | null = null;
  try {
    const response = await fetchFn(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(options.timeoutMs ?? SAVED_LINKS_API_TIMEOUT_MS),
    });
    status = response.status;
    const parsed: unknown = await response.json().catch(() => null);
    data = isRecord(parsed) ? parsed : null;
  } catch {
    return { status: 'unavailable' };
  }

  const outcome = data && typeof data['outcome'] === 'string' ? data['outcome'] : null;
  if (status === 201 && outcome === 'created') return { status: 'created' };
  if (status === 200 && outcome === 'already_saved') return { status: 'already_saved' };

  // API のエラー応答は code と error の両方に同じコードを持つ。片方だけの
  // 応答にも耐えるよう両方を見る
  const code =
    data && typeof data['code'] === 'string'
      ? data['code']
      : data && typeof data['error'] === 'string'
        ? data['error']
        : null;
  switch (code) {
    case 'user_not_registered':
      return { status: 'not_registered' };
    case 'bot_api_disabled':
      return { status: 'disabled' };
    case 'invalid_service_auth':
      return { status: 'auth_error' };
    default:
      break;
  }
  if (status === 503 || (code !== null && code.endsWith('_unavailable'))) {
    return { status: 'unavailable' };
  }
  return { status: 'failed' };
}

/** 保存結果をメンバー向けの1文にする (API の内部分類は出さない) */
export function formatSaveLinkMessage(result: SaveLinkResult): string {
  switch (result.status) {
    case 'created':
      return `🔖 あとで見るに保存しました。保存したリンクはこちら: ${SAVED_LINKS_LIST_URL}`;
    case 'already_saved':
      return `☑️ このリンクはすでに「あとで見る」に保存されています。保存したリンクはこちら: ${SAVED_LINKS_LIST_URL}`;
    case 'not_registered':
      return `あなたの ivRooom アカウントが見つかりませんでした。先に Web ポータルで登録してください: ${MEMBER_PORTAL_URL}`;
    case 'disabled':
      return '「あとで見る」は現在有効化されていません（運営側の設定待ちです）。';
    case 'auth_error':
      return '連携の設定に問題があるようです。お手数ですが運営にお知らせください。';
    case 'unavailable':
    case 'failed':
      return '保存できませんでした。時間を置いて再度お試しください。';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
