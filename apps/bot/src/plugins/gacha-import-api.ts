import { createHmac, randomUUID } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';

/**
 * 祈願履歴取り込みの Herta 側モジュール (Herta #1163、
 * ivrm-web Epic #1940 の Discord コマンド取り込み)。
 *
 * データの入口は ivrm-web の Bot API `POST /hoyolab/bot/gacha-import`
 * (ivrm-web #3128)。ポータルのワンボタン取り込み (#2842) と同じ
 * サーバー側処理を、コマンド実行者自身の Discord ID で実行する。
 * 署名とシークレットはトロール／ストア Bot API と完全共通
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の HMAC-SHA256、
 * HERTA_TROLL_BOT_SECRET)。新規シークレット・新規 env は持たず、
 * 有効・無効の正本はポータル側フラグ HOYOLAB_GACHA_IMPORT_ENABLED
 * (OFF の間は API が 404 gacha_import_disabled を返す)。
 *
 * プライバシーは構造的: 送るのはコマンド実行者自身の Discord ID
 * だけで、API 側もその ID の連携しか引けない。他人の履歴は
 * このモジュールからも取り込めない。
 *
 * スタレの保存キー再実行 (ivrm-web #3067、S-A3): スタレの
 * リクエストには `savedKeyRerun: true` を宣言として添える。
 * ポータルで検証・保存された authkey (#3065) が有効な間は
 * API が保存キーで取り込み、結果は通常の imported 形に
 * `keySource: "saved"` が付いて返る。保存キーが無い／期限
 * 切れのときは専用状態 `saved_key_unavailable` が返る。
 * 宣言はキーでも URL でもなく、能力の表明だけ: 旧 API は
 * このフィールドを無視して従来の auto_unsupported を返し、
 * 新 API も宣言の無い旧 Bot には新状態を返さない (旧 Bot は
 * 従来表示に落ちる)。有効化は API 側のフラグ
 * (HOYOLAB_GACHA_AUTHKEY_STORE_ENABLED) が正本で、この
 * モジュール側に新規フラグ・env は持たない。
 *
 * 失敗はすべて fail-soft: HTTP エラー・タイムアウト・応答不正は
 * unavailable として返し、呼び出し側は案内文を出す。例外は投げない。
 */

export const GACHA_IMPORT_PATH = '/hoyolab/bot/gacha-import';

/**
 * このエンドポイント専用のタイムアウト。取り込みは API 側で
 * HoYoLAB へページ単位 (1秒間隔) に歩くため、通常の増分でも
 * 数十秒、初回 backfill はページ予算上限まで歩くと数分かかる。
 * ストアの 60 秒では足りないため、予算上限の1タイトル分を
 * 覆う 240 秒とした。1リクエスト1タイトルに絞ってあるので、
 * 「全部」の場合はタイトルごとに呼び直す。
 */
export const GACHA_IMPORT_FETCH_TIMEOUT_MS = 240_000;

/** HoYoLAB連携 (Cookie登録・再登録) の入口となるポータルのプロフィール */
export const GACHA_IMPORT_PORTAL_PROFILE_URL = 'https://member.ivrm.jp/profile';
/** 崩壊：スターレイルの祈願履歴ページ (貼り付け取り込みの入口) */
export const GACHA_IMPORT_PORTAL_STARRAIL_URL = 'https://member.ivrm.jp/games/hsr';

export const GACHA_IMPORT_EMBED_COLOR = 0xf5b942;

export type GachaImportGameCode = 'genshin' | 'starrail' | 'zzz';

export const GACHA_IMPORT_GAME_NAMES: Record<GachaImportGameCode, string> = {
  genshin: '原神',
  starrail: '崩壊：スターレイル',
  zzz: 'ゼンレスゾーンゼロ',
};

/** Bot API の接続設定はトロール／ストアと共通 (env 変数・シークレットを共有する) */
export type GachaImportApiConfig = ValorantTrollApiConfig;
export const resolveGachaImportApiConfig = resolveValorantTrollApiConfig;

// ---------------------------------------------------------------------------
// Bot API クライアント (トロール／ストアの署名形式を踏襲)
// ---------------------------------------------------------------------------

export interface GachaImportApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * トロール Bot API と同じ署名形式で signed request を構築する。
 * ネットワーク I/O を含まないため単体テストで検証できる。
 */
export function buildGachaImportApiRequest(
  config: GachaImportApiConfig,
  fields: {
    discordUserId: string;
    guildId: string;
    gameCode: GachaImportGameCode;
    /**
     * 保存キー再実行 (#3067) の能力宣言。true のときだけ
     * API は新状態 saved_key_unavailable と keySource
     * マーカーを返してよい。キー・URL は決して載せない。
     */
    savedKeyRerun?: boolean;
  },
  options: { timestamp?: string; eventId?: string } = {},
): GachaImportApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `gi-${randomUUID()}`;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${GACHA_IMPORT_PATH}.${body}`)
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${GACHA_IMPORT_PATH}`,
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

function asGameCode(value: unknown): GachaImportGameCode | null {
  return value === 'genshin' || value === 'starrail' || value === 'zzz' ? value : null;
}

function asCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

export type GachaImportResult =
  | {
      status: 'imported';
      gameCode: GachaImportGameCode;
      importStatus: string;
      addedCount: number;
      fetchedCount: number;
      backfillComplete: boolean;
      /**
       * 取り込みに使われたキーの出どころ (#3067)。API は
       * 保存キー再実行のときだけ "saved" を付け、それ以外
       * (旧 API・Cookie 発行) では付けない。文言の出し分け
       * (保存リンクの期限切れ案内) にだけ使う。
       */
      keySource?: 'saved';
    }
  | { status: 'account_not_found'; gameCode: GachaImportGameCode }
  | { status: 'credential_not_registered' }
  | { status: 'credential_expired' }
  | { status: 'auto_unsupported'; gameCode: GachaImportGameCode }
  | { status: 'saved_key_unavailable'; gameCode: GachaImportGameCode }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | { status: 'unavailable'; httpStatus: number; code: string | null };

/**
 * Bot API の 200 応答を検証する。状態の判別は status / state の組で
 * 決まり、形が崩れていたら null (= fail-soft 対象)。
 */
export function parseGachaImportResponse(
  data: Record<string, unknown> | null,
): GachaImportResult | null {
  if (!data || data['status'] !== 'ok') return null;
  const state = data['state'];
  if (state === 'credential_not_registered') return { status: 'credential_not_registered' };
  if (state === 'credential_expired') return { status: 'credential_expired' };
  if (
    state === 'account_not_found' ||
    state === 'auto_unsupported' ||
    state === 'saved_key_unavailable'
  ) {
    const gameCode = asGameCode(data['gameCode']);
    if (!gameCode) return null;
    return state === 'account_not_found'
      ? { status: 'account_not_found', gameCode }
      : state === 'auto_unsupported'
        ? { status: 'auto_unsupported', gameCode }
        : { status: 'saved_key_unavailable', gameCode };
  }
  if (state !== undefined) return null;
  const gameCode = asGameCode(data['gameCode']);
  const importStatus = data['importStatus'];
  const addedCount = asCount(data['addedCount']);
  const fetchedCount = asCount(data['fetchedCount']);
  if (
    !gameCode ||
    typeof importStatus !== 'string' ||
    importStatus.length === 0 ||
    addedCount === null ||
    fetchedCount === null ||
    typeof data['backfillComplete'] !== 'boolean'
  ) {
    return null;
  }
  return {
    status: 'imported',
    gameCode,
    importStatus,
    addedCount,
    fetchedCount,
    backfillComplete: data['backfillComplete'],
    // #3067: "saved" 以外の値・欠落は「出どころ不明」とし
    // て落とす (旧 API はこのフィールド自体を返さない)。
    ...(data['keySource'] === 'saved' ? { keySource: 'saved' as const } : {}),
  };
}

/**
 * 実行者自身の1タイトル分の祈願履歴取り込みを Bot API へ依頼する。
 * フラグ OFF (404 gacha_import_disabled) とメンバー不在
 * (404 member_not_found) は呼び出し側が案内を出し分けられるよう
 * 専用の状態で返し、それ以外の失敗は unavailable に丸める。
 * ここでは例外を投げない。
 */
export async function fetchGachaImport(
  config: GachaImportApiConfig,
  input: { discordUserId: string; guildId: string; gameCode: GachaImportGameCode },
  fetcher: typeof fetch = fetch,
): Promise<GachaImportResult> {
  // #3067: 保存キー再実行の宣言はスタレのリクエストにだけ
  // 添える。他タイトルの本文は従来と1バイトも変えない。
  const request = buildGachaImportApiRequest(config, {
    ...input,
    ...(input.gameCode === 'starrail' ? { savedKeyRerun: true } : {}),
  });
  let response: Response;
  try {
    response = await fetcher(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(GACHA_IMPORT_FETCH_TIMEOUT_MS),
    });
  } catch {
    return { status: 'unavailable', httpStatus: 0, code: null };
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const code = data && typeof data['code'] === 'string' ? (data['code'] as string) : null;
    if (response.status === 404 && code === 'gacha_import_disabled') return { status: 'disabled' };
    if (response.status === 404 && code === 'member_not_found')
      return { status: 'member_not_found' };
    return { status: 'unavailable', httpStatus: response.status, code };
  }
  const parsed = parseGachaImportResponse(data);
  if (!parsed)
    return { status: 'unavailable', httpStatus: response.status, code: 'invalid_response' };
  return parsed;
}

// ---------------------------------------------------------------------------
// 表示 (Embed 化。文言はメンバー向けのみ、内部の状態名は出さない)
// ---------------------------------------------------------------------------

function portalProfileButton(label: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setLabel(label)
      .setStyle(ButtonStyle.Link)
      .setURL(GACHA_IMPORT_PORTAL_PROFILE_URL),
  );
}

/** ポータル未登録・HoYoLAB連携が未登録のときの案内 */
export function buildGachaImportLinkMessage(): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = new EmbedBuilder()
    .setColor(GACHA_IMPORT_EMBED_COLOR)
    .setTitle('祈願履歴の取り込みには連携が必要です')
    .setDescription(
      [
        'ポータルのHoYoLAB連携が見つかりませんでした。',
        '',
        '下のボタンからポータルを開いて、プロフィールの「HoYoLAB連携」で連携を登録してください。登録が終わったら、もう一度このコマンドを実行すると取り込めます。',
      ].join('\n'),
    );
  return { embeds: [embed], components: [portalProfileButton('ポータルで連携する')] };
}

/**
 * 連携の有効期限切れの案内。何が起きたか・何をすればいいか・
 * 再登録画面への直リンクの3点を必ずそろえる (Kanata 決定
 * 2026-12-18 の再連携案内の基準)。
 */
export function buildGachaImportRelinkMessage(): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = new EmbedBuilder()
    .setColor(GACHA_IMPORT_EMBED_COLOR)
    .setTitle('HoYoLAB連携の有効期限が切れています')
    .setDescription(
      [
        '保存されている連携の有効期限が切れているため、取り込めませんでした。',
        '',
        '下のボタンからポータルを開いて、プロフィールの「HoYoLAB連携」で新しいCookieを登録し直してください。再登録が終わったら、もう一度このコマンドを実行すると取り込めます。',
      ].join('\n'),
    );
  return { embeds: [embed], components: [portalProfileButton('ポータルで再登録する')] };
}

function importedLine(result: Extract<GachaImportResult, { status: 'imported' }>): string {
  const name = GACHA_IMPORT_GAME_NAMES[result.gameCode];
  // #3067: 保存キーが取り込み中に失効・無効化された場合は
  // そのキーが削除され再利用が止まっている。汎用の失敗文
  // ではなく、開き直して貼り直す案内を出す。
  if (result.keySource === 'saved' && result.importStatus === 'authkey_expired') {
    return `${name}: 保存したリンクの期限が切れました。ゲームで跳躍履歴を開き直し、新しいリンクをポータルで貼ってください。`;
  }
  if (result.keySource === 'saved' && result.importStatus === 'authkey_invalid') {
    return `${name}: 保存したリンクが使えなくなりました。ゲームで跳躍履歴を開き直し、新しいリンクをポータルで貼ってください。`;
  }
  if (result.importStatus === 'ok') {
    const base = `${name}: ${result.fetchedCount}件取り込みました（新しく${result.addedCount}件）`;
    return result.backfillComplete
      ? base
      : `${base}\n　古い履歴の続きは、次回の取り込みで自動的に続きから取り込みます。`;
  }
  if (result.importStatus === 'rate_limited') {
    return `${name}: 混み合っていたため、途中まで取り込みました（新しく${result.addedCount}件）。時間をおいてもう一度お試しください。`;
  }
  if (result.importStatus === 'partial') {
    return `${name}: 途中まで取り込みました（新しく${result.addedCount}件）。続きは次回の取り込みで自動的に続きから取り込みます。`;
  }
  return `${name}: 今回は取り込めませんでした。時間をおいてもう一度お試しください。`;
}

/**
 * タイトルごとの結果を1つの Embed に集約する。連携そのものの
 * 問題 (未登録・期限切れ) はタイトル共通なので、呼び出し側が
 * 専用案内 (buildGachaImportLinkMessage /
 * buildGachaImportRelinkMessage) に寄せる前提で、ここでは
 * それらを含まない結果だけを受け取る。
 */
export function buildGachaImportSummaryEmbed(results: GachaImportResult[]): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const lines: string[] = [];
  let starrailGuidance = false;
  let savedKeyGuidance = false;
  for (const result of results) {
    switch (result.status) {
      case 'imported':
        lines.push(importedLine(result));
        if (
          result.keySource === 'saved' &&
          (result.importStatus === 'authkey_expired' || result.importStatus === 'authkey_invalid')
        ) {
          savedKeyGuidance = true;
        }
        break;
      case 'account_not_found':
        lines.push(
          `${GACHA_IMPORT_GAME_NAMES[result.gameCode]}: ゲームアカウントが未登録です。\`/game link\` でUIDを登録してからお試しください。`,
        );
        break;
      case 'auto_unsupported':
        starrailGuidance = true;
        lines.push(
          `${GACHA_IMPORT_GAME_NAMES[result.gameCode]}: Discordからは取り込めません。ポータルの祈願履歴にある「URLを貼り付けて取り込む」をご利用ください。`,
        );
        break;
      case 'saved_key_unavailable':
        savedKeyGuidance = true;
        lines.push(
          `${GACHA_IMPORT_GAME_NAMES[result.gameCode]}: 保存したリンクがありません。最初にポータルで跳躍履歴のリンクを貼ってください。保存したリンクが有効な間は、ここから再実行できます。`,
        );
        break;
      case 'disabled':
        lines.push('祈願履歴の取り込みは現在利用できません。');
        break;
      case 'unavailable':
        lines.push('取り込みに失敗しました。時間をおいてもう一度お試しください。');
        break;
      default:
        break;
    }
  }
  const embed = new EmbedBuilder()
    .setColor(GACHA_IMPORT_EMBED_COLOR)
    .setTitle('祈願履歴の取り込み結果')
    .setDescription(lines.join('\n') || '取り込める履歴がありませんでした。');
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (starrailGuidance || savedKeyGuidance) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel(savedKeyGuidance ? 'ポータルでリンクを貼る' : 'ポータルで貼り付けて取り込む')
          .setStyle(ButtonStyle.Link)
          .setURL(GACHA_IMPORT_PORTAL_STARRAIL_URL),
      ),
    );
  }
  return { embeds: [embed], components };
}
