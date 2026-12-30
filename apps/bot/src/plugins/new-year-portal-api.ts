import { createHash } from 'node:crypto';
import type { ValorantPortalMemberInfo } from './valorant-portal-api.js';

/**
 * 新春ストーリーまとめ投稿 API (S5b-1、ivrm-web #2627 の Herta 側)。
 *
 * ivrm-web の Admin 投稿操作を起点に、運営がプレビュー確認した
 * まとめ画像 3 種 (表紙 / 抱負ボード / ピックアップ) を受け取り、
 * 固定チャンネルへ 1 メッセージで投稿する。VALORANT ポータル API
 * (S6) と同じ Bot プロセス内リスナーを共有するが、prefix・秘密・
 * フラグは用途別に分離する:
 * - prefix は `/portal/new-year` (リスナーの prefix 一般化、設計 §3)
 * - 署名は S6 と同じ HMAC-SHA256 形式だが、秘密は専用の
 *   `HERTA_NEW_YEAR_POST_SECRET` (S6 の `HERTA_PORTAL_API_SECRET`
 *   とは分ける。失効範囲を投稿権限だけに絞るため)
 * - フラグ `NEW_YEAR_SUMMARY_POST_ENABLED` (既定 OFF)。OFF または
 *   秘密未設定のときは main 側がこのルートを配線せず、サーバー層は
 *   prefix 配下を一律 404 に倒す (fail-closed)
 * - body 上限は当該ルートのみ 8MB (S6 の 8KB は変更しない)。
 *   まとめ画像は base64 同梱で計約 940KB (実測) のため
 *
 * 投稿先チャンネルは固定値 `1042846508309020782` で、リクエストの
 * channelId が一致しなければ拒否する (任意チャンネルへ送れない)。
 * プレビューとの同一性は画像ごとの sha256 照合で担保し、冪等キー
 * は `new-year-summary:{year}:{画像 sha256 連結の sha256}` の形を
 * 検証する (同じ内容の再送は同じキーになり、内容が変われば別
 * 投稿として扱える)。カプセル本文はこの API の型に存在しない。
 *
 * 投稿は Admin のボタン操作起点のみで、定期実行・自動投稿の経路
 * は作らない (盲投稿せず運営確認後、という要件どおり)。
 *
 * S5c (#2799) でテスト送信用の別ルート
 * (`/portal/new-year/summary/test-post`) を追加した。本番当日前に
 * Admin からサンプルデータで通し検証するためのもので、検証は
 * テスト分岐になる: 宛先はテスト専用チャンネル
 * `1520646806961258636` のみ許可し、冪等キーは別名前空間
 * `new-year-summary-test:{year}:{hash}` を必須にする。署名・秘密・
 * 画像検証は本番ルートと共用するが、フラグは
 * `NEW_YEAR_SUMMARY_TEST_ENABLED` で分離し、本番フラグ OFF の
 * ままでもリハーサルだけを開けられる (逆も同じ)。テスト分岐が
 * 閉じている間はテストルート自体を 404 に倒し、本番ルートの
 * 検証には一切手を入れない。
 */

export const NEW_YEAR_PORTAL_API_PREFIX = '/portal/new-year';
export const NEW_YEAR_SUMMARY_POST_PATH = `${NEW_YEAR_PORTAL_API_PREFIX}/summary/post`;
/** テスト送信用ルート (S5c)。テスト分岐が開いている間だけ応答する */
export const NEW_YEAR_SUMMARY_TEST_POST_PATH = `${NEW_YEAR_PORTAL_API_PREFIX}/summary/test-post`;
/** 開幕告知の平文送信用ルート (S10)。告知フラグが開いている間だけ応答する */
export const NEW_YEAR_ANNOUNCE_POST_PATH = `${NEW_YEAR_PORTAL_API_PREFIX}/announce`;
/** 投稿先チャンネル (確定値)。リクエスト側の指定と一致必須 */
export const NEW_YEAR_SUMMARY_POST_CHANNEL_ID = '1042846508309020782';
/** テスト投稿先チャンネル (確定値、Kanata 2026-12-14)。
 * テストモード時のみ許可し、本番モードでは一致必須の対象にしない */
export const NEW_YEAR_SUMMARY_TEST_CHANNEL_ID = '1520646806961258636';
/** 当該ルートのみの body 上限 (S6 の 8KB とは別に判定する) */
export const NEW_YEAR_PORTAL_MAX_BODY_BYTES = 8 * 1024 * 1024;
/** Discord のメッセージ本文上限 */
export const NEW_YEAR_SUMMARY_POST_CONTENT_MAX_LENGTH = 2_000;
/** Discord の添付上限 (1 メッセージ 10 件) */
export const NEW_YEAR_SUMMARY_POST_MAX_IMAGES = 10;
/** 1 画像のデコード後上限 (Discord のファイル上限に合わせる) */
export const NEW_YEAR_SUMMARY_POST_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const DISCORD_ID_PATTERN = /^\d{17,20}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_KEY_PATTERN = /^new-year-summary:(\d{4}):([0-9a-f]{64})$/;
const TEST_IDEMPOTENCY_KEY_PATTERN = /^new-year-summary-test:(\d{4}):([0-9a-f]{64})$/;
const ANNOUNCE_IDEMPOTENCY_KEY_PATTERN = /^new-year-announce:(\d{4}):([0-9a-f]{64})$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// ---------------------------------------------------------------------------
// 設定 (env)。フラグ既定 OFF で、秘密未設定ならルート自体を配線しない
// ---------------------------------------------------------------------------

export interface NewYearSummaryPostConfig {
  /** `NEW_YEAR_SUMMARY_POST_ENABLED=true` のときだけ true (既定 OFF) */
  enabled: boolean;
  /**
   * `NEW_YEAR_SUMMARY_TEST_ENABLED=true` のときだけ true (既定 OFF)。
   * 本番フラグとは独立で、テストルートの開閉だけを決める (S5c)
   */
  testEnabled: boolean;
  /** 専用 HMAC 秘密。値そのものはコード・ログへ出さない */
  secret: string | null;
  /** 対象 Guild (単一前提)。`IVRM_INTEGRATION_GUILD_ID` から読む */
  guildId: string | null;
}

export function loadNewYearSummaryPostConfig(
  env: NodeJS.ProcessEnv = process.env,
): NewYearSummaryPostConfig {
  const guildId = env['IVRM_INTEGRATION_GUILD_ID']?.trim() ?? '';
  const secret = env['HERTA_NEW_YEAR_POST_SECRET']?.trim() ?? '';
  return {
    enabled: env['NEW_YEAR_SUMMARY_POST_ENABLED']?.trim().toLowerCase() === 'true',
    testEnabled: env['NEW_YEAR_SUMMARY_TEST_ENABLED']?.trim().toLowerCase() === 'true',
    secret: secret.length > 0 ? secret : null,
    guildId: DISCORD_ID_PATTERN.test(guildId) ? guildId : null,
  };
}

/** 本番ルートを配線できる設定か (有効化 + 秘密 + Guild が揃っている) */
export function isNewYearSummaryPostConfigured(
  config: NewYearSummaryPostConfig,
): config is NewYearSummaryPostConfig & { secret: string; guildId: string } {
  return config.enabled && config.secret !== null && config.guildId !== null;
}

/** テストルートを配線できる設定か (テスト有効化 + 秘密 + Guild) */
export function isNewYearSummaryTestConfigured(
  config: NewYearSummaryPostConfig,
): config is NewYearSummaryPostConfig & { secret: string; guildId: string } {
  return config.testEnabled && config.secret !== null && config.guildId !== null;
}

/**
 * リスナーへ渡す新春ルートの設定。本番・テストのどちらか一方でも
 * 配線できるモードがあれば、秘密と Guild を確定させて返す
 * (どちらも閉じていれば null で、サーバー層は prefix 配下を
 * 一律 404 に倒す)。モードごとの開閉は deps 側の
 * productionEnabled / testEnabled が別に担う。
 */
export function resolveNewYearSummaryPostRouteConfig(
  config: NewYearSummaryPostConfig,
): { secret: string; guildId: string } | null {
  if (config.secret === null || config.guildId === null) return null;
  if (!config.enabled && !config.testEnabled) return null;
  return { secret: config.secret, guildId: config.guildId };
}

export interface NewYearAnnouncePostConfig {
  /** `NEW_YEAR_ANNOUNCE_POST_ENABLED=true` のときだけ true (既定 OFF) */
  enabled: boolean;
  /** 専用 HMAC 秘密 (`HERTA_NEW_YEAR_POST_SECRET` を共用)。値はコード・ログへ出さない */
  secret: string | null;
  /** 対象 Guild (単一前提)。`IVRM_INTEGRATION_GUILD_ID` から読む */
  guildId: string | null;
}

export function loadNewYearAnnouncePostConfig(
  env: NodeJS.ProcessEnv = process.env,
): NewYearAnnouncePostConfig {
  const guildId = env['IVRM_INTEGRATION_GUILD_ID']?.trim() ?? '';
  const secret = env['HERTA_NEW_YEAR_POST_SECRET']?.trim() ?? '';
  return {
    enabled: env['NEW_YEAR_ANNOUNCE_POST_ENABLED']?.trim().toLowerCase() === 'true',
    secret: secret.length > 0 ? secret : null,
    guildId: DISCORD_ID_PATTERN.test(guildId) ? guildId : null,
  };
}

/** 開幕告知ルートを配線できる設定か (有効化 + 秘密 + Guild が揃っている) */
export function isNewYearAnnouncePostConfigured(
  config: NewYearAnnouncePostConfig,
): config is NewYearAnnouncePostConfig & { secret: string; guildId: string } {
  return config.enabled && config.secret !== null && config.guildId !== null;
}

// ---------------------------------------------------------------------------
// 依存 (Guild 解決と投稿実体)。Bot 本体が実装し、テストでは fake を差す
// ---------------------------------------------------------------------------

export interface NewYearPortalGuildPort {
  /** Guild メンバーでなければ null (actor の即時拒否に使う) */
  getMember(userId: string): Promise<ValorantPortalMemberInfo | null>;
}

export type NewYearSummaryImageKind = 'cover' | 'board' | 'picks';

export interface NewYearSummaryPostImage {
  kind: NewYearSummaryImageKind;
  /** board のページ番号 (1 始まり)。cover / picks は 1 固定 */
  page: number;
  filename: string;
  /** 検証済みの PNG バイト列 (base64 はハンドラでデコードする) */
  data: Buffer;
  sha256: string;
}

export interface NewYearSummaryPostInput {
  channelId: string;
  year: number;
  idempotencyKey: string;
  content: string;
  images: NewYearSummaryPostImage[];
}

export interface NewYearAnnouncePostInput {
  channelId: string;
  year: number;
  idempotencyKey: string;
  content: string;
}

export type NewYearSummaryPostOutcome =
  | { status: 'ok'; messageId: string; alreadyPosted?: boolean }
  | { status: 'channel_not_found' | 'channel_not_postable' | 'unavailable' };

export interface NewYearSummaryPostOperations {
  postSummary(
    actor: ValorantPortalMemberInfo,
    input: NewYearSummaryPostInput,
  ): Promise<NewYearSummaryPostOutcome>;
  postAnnounce?(
    actor: ValorantPortalMemberInfo,
    input: NewYearAnnouncePostInput,
  ): Promise<NewYearSummaryPostOutcome>;
}

export interface NewYearPortalDeps {
  guild: NewYearPortalGuildPort;
  guildId: string;
  /** 投稿実体。未配線の間は投稿ルートが 503 を返す */
  operations?: NewYearSummaryPostOperations;
  logger?: {
    warn: (fields: Record<string, unknown>, message: string) => void;
  };
  /**
   * 本番まとめ投稿を許可するか (main が本番フラグの配線状態から渡す)。
   * false の間は本番ルートを 404 に倒す。未指定は true (既存の
   * 呼び出し・テスト互換)
   */
  productionEnabled?: boolean;
  /**
   * テスト投稿を許可するか (main がテストフラグの配線状態から渡す)。
   * 未指定は false: テストルートは明示的に有効化された配線でのみ開く
   */
  testEnabled?: boolean;
  /**
   * 開幕告知の平文投稿を許可するか (main が告知フラグの配線状態から渡す)。
   * 未指定は false: 告知ルートは明示的に有効化された配線でのみ開く (fail-closed)
   */
  announceEnabled?: boolean;
}

// ---------------------------------------------------------------------------
// ハンドラ。署名検証はサーバー層 (valorant-portal-server.ts) が
// 当該ルート専用の秘密で先に行う前提で、ここでは body の検証と
// actor の Guild 所属確認だけを行う。応答形式は S6 と揃える:
// 成功 `{ status: "ok", ... }`、エラーは HTTP ステータス +
// `{ status: "error", error: <code> }` で内部情報は出さない。
// ---------------------------------------------------------------------------

export interface NewYearPortalResponse {
  httpStatus: number;
  payload: Record<string, unknown>;
}

function ok(payload: Record<string, unknown>): NewYearPortalResponse {
  return { httpStatus: 200, payload: { status: 'ok', ...payload } };
}

function error(httpStatus: number, code: string): NewYearPortalResponse {
  return { httpStatus, payload: { status: 'error', error: code } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isImageKind(value: unknown): value is NewYearSummaryImageKind {
  return value === 'cover' || value === 'board' || value === 'picks';
}

/**
 * base64 を厳密にデコードする。`Buffer.from(..., 'base64')` は不正な
 * 文字を黙って捨てるため、再エンコードとの一致で検証する。
 */
function decodeBase64Strict(value: string): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === 0 || decoded.toString('base64') !== value) return null;
  return decoded;
}

type ParsedImages =
  { status: 'ok'; images: NewYearSummaryPostImage[] } | { status: 'invalid' | 'checksum_mismatch' };

/**
 * 画像配列を検証する。構成は cover (先頭・1 枚) → board (ページ
 * 昇順) → picks (末尾・1 枚) の順序を必須とし、各画像は PNG で
 * あることと、申告 sha256 が実バイト列と一致することを確認する
 * (プレビューと違う画像は投稿されない)。
 */
function parseImages(value: unknown): ParsedImages {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > NEW_YEAR_SUMMARY_POST_MAX_IMAGES
  ) {
    return { status: 'invalid' };
  }
  const images: NewYearSummaryPostImage[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return { status: 'invalid' };
    const kind = entry['kind'];
    const page = entry['page'];
    const filename = entry['filename'];
    const pngBase64 = entry['pngBase64'];
    const sha256 = entry['sha256'];
    if (!isImageKind(kind)) return { status: 'invalid' };
    if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) {
      return { status: 'invalid' };
    }
    if (
      typeof filename !== 'string' ||
      filename.length === 0 ||
      filename.length > 100 ||
      !/^[a-z0-9][a-z0-9-]*\.png$/.test(filename)
    ) {
      return { status: 'invalid' };
    }
    if (
      typeof pngBase64 !== 'string' ||
      typeof sha256 !== 'string' ||
      !SHA256_HEX_PATTERN.test(sha256)
    ) {
      return { status: 'invalid' };
    }
    const data = decodeBase64Strict(pngBase64);
    if (!data || data.length > NEW_YEAR_SUMMARY_POST_MAX_IMAGE_BYTES) return { status: 'invalid' };
    if (
      data.length < PNG_SIGNATURE.length ||
      !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    ) {
      return { status: 'invalid' };
    }
    if (createHash('sha256').update(data).digest('hex') !== sha256) {
      return { status: 'checksum_mismatch' };
    }
    images.push({ kind, page, filename, data, sha256 });
  }
  // 構成の検証: cover は先頭に 1 枚、picks は末尾に 1 枚、
  // board はその間でページ 1..n の昇順 (欠番・重複は不可)
  if (images[0]?.kind !== 'cover' || images[0].page !== 1) return { status: 'invalid' };
  const last = images[images.length - 1];
  if (!last || last.kind !== 'picks' || last.page !== 1) return { status: 'invalid' };
  const boards = images.slice(1, -1);
  for (const [index, image] of boards.entries()) {
    if (image.kind !== 'board' || image.page !== index + 1) return { status: 'invalid' };
  }
  return { status: 'ok', images };
}

const OUTCOME_HTTP: Record<string, number> = {
  channel_not_found: 404,
  channel_not_postable: 403,
  unavailable: 503,
};

async function handleSummaryPost(
  deps: NewYearPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
  testMode: boolean,
): Promise<NewYearPortalResponse> {
  if (!deps.operations) return error(503, 'unavailable');
  // 宛先の固定値検証はモードごとに分ける: 本番は本番チャンネル
  // のみ、テストはテスト専用チャンネルのみ (相互に受け付けない)
  const expectedChannelId = testMode
    ? NEW_YEAR_SUMMARY_TEST_CHANNEL_ID
    : NEW_YEAR_SUMMARY_POST_CHANNEL_ID;
  const channelId = body['channelId'];
  if (
    typeof channelId !== 'string' ||
    !DISCORD_ID_PATTERN.test(channelId) ||
    channelId !== expectedChannelId
  ) {
    return error(400, 'invalid_request');
  }
  const year = body['year'];
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
    return error(400, 'invalid_request');
  }
  const content = body['content'];
  if (
    typeof content !== 'string' ||
    content.trim().length === 0 ||
    content.length > NEW_YEAR_SUMMARY_POST_CONTENT_MAX_LENGTH
  ) {
    return error(400, 'invalid_request');
  }
  const parsed = parseImages(body['images']);
  if (parsed.status === 'checksum_mismatch') return error(400, 'image_checksum_mismatch');
  if (parsed.status !== 'ok') return error(400, 'invalid_request');
  // 冪等キーは設計どおり `new-year-summary:{year}:{画像 sha256
  // 連結の sha256}` の形を必須とし、year と画像集合の両方に
  // 結合させる (別内容・別年へのキーの使い回しを防ぐ)。
  // テストモードは別名前空間 `new-year-summary-test:` を必須に
  // し、本番キーとの相互流用をどちらの向きでも拒否する
  const idempotencyKey = body['idempotencyKey'];
  const keyPattern = testMode ? TEST_IDEMPOTENCY_KEY_PATTERN : IDEMPOTENCY_KEY_PATTERN;
  const keyMatch = typeof idempotencyKey === 'string' ? keyPattern.exec(idempotencyKey) : null;
  if (!keyMatch || keyMatch[1] !== String(year)) return error(400, 'invalid_request');
  const expectedKeyHash = createHash('sha256')
    .update(parsed.images.map((image) => image.sha256).join(''))
    .digest('hex');
  if (keyMatch[2] !== expectedKeyHash) return error(400, 'invalid_request');

  const outcome = await deps.operations.postSummary(actor, {
    channelId,
    year,
    idempotencyKey: idempotencyKey as string,
    content,
    images: parsed.images,
  });
  if (outcome.status !== 'ok') {
    return error(OUTCOME_HTTP[outcome.status] ?? 503, outcome.status);
  }
  return ok({
    channelId,
    messageId: outcome.messageId,
    ...(outcome.alreadyPosted ? { alreadyPosted: true } : {}),
  });
}

async function handleAnnouncePost(
  deps: NewYearPortalDeps,
  actor: ValorantPortalMemberInfo,
  body: Record<string, unknown>,
): Promise<NewYearPortalResponse> {
  if (!deps.operations?.postAnnounce) return error(503, 'unavailable');
  const channelId = body['channelId'];
  if (
    typeof channelId !== 'string' ||
    !DISCORD_ID_PATTERN.test(channelId) ||
    channelId !== NEW_YEAR_SUMMARY_POST_CHANNEL_ID
  ) {
    return error(400, 'invalid_request');
  }
  const year = body['year'];
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
    return error(400, 'invalid_request');
  }
  const content = body['content'];
  if (
    typeof content !== 'string' ||
    content.trim().length === 0 ||
    content.length > NEW_YEAR_SUMMARY_POST_CONTENT_MAX_LENGTH
  ) {
    return error(400, 'invalid_request');
  }
  // 冪等キーは `new-year-announce:{year}:{sha256(content)}` の専用名前空間を必須とする
  const idempotencyKey = body['idempotencyKey'];
  const keyMatch =
    typeof idempotencyKey === 'string'
      ? ANNOUNCE_IDEMPOTENCY_KEY_PATTERN.exec(idempotencyKey)
      : null;
  if (!keyMatch || keyMatch[1] !== String(year)) return error(400, 'invalid_request');
  const expectedKeyHash = createHash('sha256').update(content).digest('hex');
  if (keyMatch[2] !== expectedKeyHash) return error(400, 'invalid_request');

  const outcome = await deps.operations.postAnnounce(actor, {
    channelId,
    year,
    idempotencyKey: idempotencyKey as string,
    content,
  });
  if (outcome.status !== 'ok') {
    return error(OUTCOME_HTTP[outcome.status] ?? 503, outcome.status);
  }
  return ok({
    channelId,
    messageId: outcome.messageId,
    ...(outcome.alreadyPosted ? { alreadyPosted: true } : {}),
  });
}

export const NEW_YEAR_PORTAL_ROUTES = [
  NEW_YEAR_SUMMARY_POST_PATH,
  NEW_YEAR_SUMMARY_TEST_POST_PATH,
  NEW_YEAR_ANNOUNCE_POST_PATH,
] as const;

/**
 * 認証済みリクエストの処理本体 (当該 prefix 用)。例外は投げず、
 * 内部エラーは `unavailable` に倒す (詳細は出さない)。
 * モードが閉じているルートは存在自体を伏せて 404 に倒す
 * (fail-closed): テストルートは deps.testEnabled が true の
 * 配線でのみ、告知ルートは deps.announceEnabled が true の
 * 配線でのみ、本番まとめルートは deps.productionEnabled が false
 * でない配線でのみ応答する。
 */
export async function handleNewYearPortalRequest(
  deps: NewYearPortalDeps,
  pathname: string,
  body: unknown,
): Promise<NewYearPortalResponse> {
  const testMode = pathname === NEW_YEAR_SUMMARY_TEST_POST_PATH;
  const announceMode = pathname === NEW_YEAR_ANNOUNCE_POST_PATH;
  if (pathname !== NEW_YEAR_SUMMARY_POST_PATH && !testMode && !announceMode) {
    return error(404, 'not_found');
  }
  if (testMode && deps.testEnabled !== true) return error(404, 'not_found');
  if (announceMode && deps.announceEnabled !== true) return error(404, 'not_found');
  if (!testMode && !announceMode && deps.productionEnabled === false) {
    return error(404, 'not_found');
  }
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
    if (announceMode) {
      return await handleAnnouncePost(deps, actor, body);
    }
    return await handleSummaryPost(deps, actor, body, testMode);
  } catch {
    return error(503, 'unavailable');
  }
}
