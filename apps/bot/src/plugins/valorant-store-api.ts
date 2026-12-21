import { createHmac, randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  escapeMarkdown,
} from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';

/**
 * VALORANT ストア Discord 内表示の Herta 側モジュール
 * (#1153、ivrm-web Epic #2010 の S10-11。表示強化は #1159 /
 * ivrm-web S10-19 #3103)。
 *
 * データの正本は ivrm-web の Bot API `POST /valorant/bot/store/today`
 * (ivrm-web #2923)。ポータルと同じビュー (デイリー／バンドル／
 * ナイトマーケット／ウォレット) を返し、このモジュールは署名付き
 * リクエスト・応答検証・Embed 化だけを持つ。ポータルと Discord で
 * 表示がずれないよう、価格や割引率は API の値をそのまま使う。
 *
 * 署名とシークレットは S1 トロール Bot API と完全共通
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の HMAC-SHA256、
 * HERTA_TROLL_BOT_SECRET)。新規シークレット・新規 Guild 設定は持たず、
 * 有効・無効の正本はポータル側フラグ VALORANT_STORE_ENABLED
 * (OFF の間は API が 404 valorant_store_disabled を返す)。
 *
 * プライバシーは構造的: 送るのはコマンド実行者自身の Discord ID
 * だけで、API 側もその ID の連携しか引けない。他人のストアは
 * このモジュールからも引けない。
 *
 * 失敗はすべて fail-soft: HTTP エラー・タイムアウト・応答不正は
 * unavailable として返し、呼び出し側は案内文を出す。例外は投げない。
 */

export const VALORANT_STORE_TODAY_PATH = '/valorant/bot/store/today';

/**
 * このエンドポイント専用のタイムアウト。トロール draw の 5 秒は
 * API 側が DB のみで完結する前提の値で、ストアは API 側で Riot への
 * ライブ取得が走りうる (サーバー側チェーンは長いタイムアウト前提)
 * ため足りない。通常は API 側キャッシュ (10分 TTL) や S10-4 の
 * スナップショットから即返るので、60 秒はライブ取得 1 往復を覆う
 * 値として選んだ。タイムアウト後の再実行はキャッシュに当たる。
 */
export const VALORANT_STORE_FETCH_TIMEOUT_MS = 60_000;

export const VALORANT_STORE_EMBED_COLOR = 0xff4655;

/** Bot API の接続設定はトロールと共通 (env 変数・シークレットを共有する) */
export type ValorantStoreApiConfig = ValorantTrollApiConfig;
export const resolveValorantStoreApiConfig = resolveValorantTrollApiConfig;

// ---------------------------------------------------------------------------
// 契約型 (ivrm-web valorant-store-view.ts の値が正本)
// ---------------------------------------------------------------------------

export interface ValorantStoreTierView {
  name: string | null;
  iconUrl: string | null;
  highlightColor: string | null;
}

export interface ValorantStoreVideoLinkView {
  name: string | null;
  videoUrl: string;
}

export interface ValorantStoreVideosView {
  levels: ValorantStoreVideoLinkView[];
  chromas: ValorantStoreVideoLinkView[];
}

export interface ValorantStoreOfferView {
  itemLevelUuid: string;
  costVp: number | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
  tier: ValorantStoreTierView | null;
  /** 動画リンク (S10-19)。Bot API が付けない応答では null */
  videos: ValorantStoreVideosView | null;
}

export interface ValorantStoreBundleItemView {
  itemLevelUuid: string;
  baseCostVp: number | null;
  discountedCostVp: number | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
}

export interface ValorantStoreBundleView {
  bundleUuid: string | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
  totalBaseCostVp: number | null;
  totalDiscountedCostVp: number | null;
  discountPercent: number | null;
  durationRemainingSeconds: number | null;
  items: ValorantStoreBundleItemView[];
}

export interface ValorantStoreNightMarketOfferView {
  itemLevelUuid: string;
  discountPercent: number | null;
  baseCostVp: number | null;
  discountedCostVp: number | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
  tier: ValorantStoreTierView | null;
  videos: ValorantStoreVideosView | null;
}

export interface ValorantStoreNightMarketView {
  remainingSeconds: number | null;
  offers: ValorantStoreNightMarketOfferView[];
}

export type ValorantStoreAccessoryKind = 'buddy' | 'spray' | 'card' | 'title';

export interface ValorantStoreAccessoryOfferView {
  itemUuid: string;
  itemKind: ValorantStoreAccessoryKind | null;
  costKc: number | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
}

export interface ValorantStoreAccessoryView {
  remainingSeconds: number | null;
  offers: ValorantStoreAccessoryOfferView[];
}

export interface ValorantStoreWalletView {
  valorantPoints: number | null;
  kingdomCredits: number | null;
  radianitePoints: number | null;
}

export interface ValorantStoreTodayView {
  riotIdName: string | null;
  riotIdTag: string | null;
  fetchedAt: string;
  /** "live" = Riot へ取得し直した応答、"cache" = API 側キャッシュの応答 */
  source: 'live' | 'cache';
  daily: {
    remainingSeconds: number | null;
    offers: ValorantStoreOfferView[];
  };
  featuredBundle: ValorantStoreBundleView | null;
  nightMarket: ValorantStoreNightMarketView | null;
  /** 週次アクセサリーストア。live 取得でない応答では null */
  accessory: ValorantStoreAccessoryView | null;
  wallet: ValorantStoreWalletView | null;
}

// ---------------------------------------------------------------------------
// Bot API クライアント (トロールの署名形式を踏襲)
// ---------------------------------------------------------------------------

export interface ValorantStoreApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

/**
 * トロール Bot API と同じ署名形式で signed request を構築する。
 * ネットワーク I/O を含まないため単体テストで検証できる。
 */
export function buildValorantStoreApiRequest(
  config: ValorantStoreApiConfig,
  fields: { discordUserId: string; guildId: string },
  options: { timestamp?: string; eventId?: string } = {},
): ValorantStoreApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `vs-${randomUUID()}`;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${VALORANT_STORE_TODAY_PATH}.${body}`)
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${VALORANT_STORE_TODAY_PATH}`,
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

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseTier(value: unknown): ValorantStoreTierView | null {
  if (!isRecord(value)) return null;
  return {
    name: asStringOrNull(value['name']),
    iconUrl: asStringOrNull(value['iconUrl']),
    highlightColor: asStringOrNull(value['highlightColor']),
  };
}

function parseVideoLink(value: unknown): ValorantStoreVideoLinkView | null {
  if (!isRecord(value)) return null;
  const videoUrl = value['videoUrl'];
  if (typeof videoUrl !== 'string' || videoUrl.length === 0) return null;
  return { name: asStringOrNull(value['name']), videoUrl };
}

function parseVideos(value: unknown): ValorantStoreVideosView | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value['levels']) || !Array.isArray(value['chromas'])) return null;
  const levels: ValorantStoreVideoLinkView[] = [];
  for (const entry of value['levels']) {
    const link = parseVideoLink(entry);
    if (!link) return null;
    levels.push(link);
  }
  const chromas: ValorantStoreVideoLinkView[] = [];
  for (const entry of value['chromas']) {
    const link = parseVideoLink(entry);
    if (!link) return null;
    chromas.push(link);
  }
  if (levels.length === 0 && chromas.length === 0) return null;
  return { levels, chromas };
}

function parseOffer(value: unknown): ValorantStoreOfferView | null {
  if (!isRecord(value)) return null;
  const itemLevelUuid = value['itemLevelUuid'];
  if (typeof itemLevelUuid !== 'string' || itemLevelUuid.length === 0) return null;
  return {
    itemLevelUuid,
    costVp: asNumberOrNull(value['costVp']),
    name: asStringOrNull(value['name']),
    nameEn: asStringOrNull(value['nameEn']),
    iconUrl: asStringOrNull(value['iconUrl']),
    tier: parseTier(value['tier']),
    videos: parseVideos(value['videos']),
  };
}

function parseBundleItem(value: unknown): ValorantStoreBundleItemView | null {
  if (!isRecord(value)) return null;
  const itemLevelUuid = value['itemLevelUuid'];
  if (typeof itemLevelUuid !== 'string' || itemLevelUuid.length === 0) return null;
  return {
    itemLevelUuid,
    baseCostVp: asNumberOrNull(value['baseCostVp']),
    discountedCostVp: asNumberOrNull(value['discountedCostVp']),
    name: asStringOrNull(value['name']),
    nameEn: asStringOrNull(value['nameEn']),
    iconUrl: asStringOrNull(value['iconUrl']),
  };
}

function parseBundle(value: unknown): ValorantStoreBundleView | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  if (!Array.isArray(value['items'])) return null;
  const items: ValorantStoreBundleItemView[] = [];
  for (const entry of value['items']) {
    const item = parseBundleItem(entry);
    if (!item) return null;
    items.push(item);
  }
  return {
    bundleUuid: asStringOrNull(value['bundleUuid']),
    name: asStringOrNull(value['name']),
    nameEn: asStringOrNull(value['nameEn']),
    iconUrl: asStringOrNull(value['iconUrl']),
    totalBaseCostVp: asNumberOrNull(value['totalBaseCostVp']),
    totalDiscountedCostVp: asNumberOrNull(value['totalDiscountedCostVp']),
    discountPercent: asNumberOrNull(value['discountPercent']),
    durationRemainingSeconds: asNumberOrNull(value['durationRemainingSeconds']),
    items,
  };
}

function parseNightMarketOffer(value: unknown): ValorantStoreNightMarketOfferView | null {
  if (!isRecord(value)) return null;
  const itemLevelUuid = value['itemLevelUuid'];
  if (typeof itemLevelUuid !== 'string' || itemLevelUuid.length === 0) return null;
  return {
    itemLevelUuid,
    discountPercent: asNumberOrNull(value['discountPercent']),
    baseCostVp: asNumberOrNull(value['baseCostVp']),
    discountedCostVp: asNumberOrNull(value['discountedCostVp']),
    name: asStringOrNull(value['name']),
    nameEn: asStringOrNull(value['nameEn']),
    iconUrl: asStringOrNull(value['iconUrl']),
    tier: parseTier(value['tier']),
    videos: parseVideos(value['videos']),
  };
}

function parseNightMarket(value: unknown): ValorantStoreNightMarketView | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  if (!Array.isArray(value['offers'])) return null;
  const offers: ValorantStoreNightMarketOfferView[] = [];
  for (const entry of value['offers']) {
    const offer = parseNightMarketOffer(entry);
    if (!offer) return null;
    offers.push(offer);
  }
  return { remainingSeconds: asNumberOrNull(value['remainingSeconds']), offers };
}

function parseWallet(value: unknown): ValorantStoreWalletView | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  return {
    valorantPoints: asNumberOrNull(value['valorantPoints']),
    kingdomCredits: asNumberOrNull(value['kingdomCredits']),
    radianitePoints: asNumberOrNull(value['radianitePoints']),
  };
}

const VALORANT_ACCESSORY_KINDS: readonly string[] = ['buddy', 'spray', 'card', 'title'];

function parseAccessoryOffer(value: unknown): ValorantStoreAccessoryOfferView | null {
  if (!isRecord(value)) return null;
  const itemUuid = value['itemUuid'];
  if (typeof itemUuid !== 'string' || itemUuid.length === 0) return null;
  const kind = value['itemKind'];
  return {
    itemUuid,
    itemKind:
      typeof kind === 'string' && VALORANT_ACCESSORY_KINDS.includes(kind)
        ? (kind as ValorantStoreAccessoryKind)
        : null,
    costKc: asNumberOrNull(value['costKc']),
    name: asStringOrNull(value['name']),
    nameEn: asStringOrNull(value['nameEn']),
    iconUrl: asStringOrNull(value['iconUrl']),
  };
}

function parseAccessory(value: unknown): ValorantStoreAccessoryView | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  if (!Array.isArray(value['offers'])) return null;
  const offers: ValorantStoreAccessoryOfferView[] = [];
  for (const entry of value['offers']) {
    const offer = parseAccessoryOffer(entry);
    if (!offer) return null;
    offers.push(offer);
  }
  return { remainingSeconds: asNumberOrNull(value['remainingSeconds']), offers };
}

export type ValorantStoreTodayResult =
  | { status: 'ok'; view: ValorantStoreTodayView }
  | { status: 'not_linked' }
  | { status: 'auth_expired'; riotIdName: string | null; riotIdTag: string | null }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | { status: 'unavailable'; httpStatus: number; code: string | null };

/**
 * Bot API の 200 応答を検証する。連携状態の判別は status / linked /
 * state の組で決まり、形が崩れていたら null (= fail-soft 対象)。
 */
export function parseValorantStoreTodayResponse(
  data: Record<string, unknown> | null,
): ValorantStoreTodayResult | null {
  if (!data || data['status'] !== 'ok') return null;
  if (data['linked'] === false) return { status: 'not_linked' };
  if (data['linked'] !== true) return null;
  if (data['state'] === 'auth_expired') {
    return {
      status: 'auth_expired',
      riotIdName: asStringOrNull(data['riotIdName']),
      riotIdTag: asStringOrNull(data['riotIdTag']),
    };
  }
  if (data['state'] !== 'active') return null;
  const daily = data['daily'];
  if (!isRecord(daily) || !Array.isArray(daily['offers'])) return null;
  const offers: ValorantStoreOfferView[] = [];
  for (const entry of daily['offers']) {
    const offer = parseOffer(entry);
    if (!offer) return null;
    offers.push(offer);
  }
  const featuredBundle = parseBundle(data['featuredBundle']);
  if (data['featuredBundle'] != null && !featuredBundle) return null;
  const nightMarket = parseNightMarket(data['nightMarket']);
  if (data['nightMarket'] != null && !nightMarket) return null;
  const accessory = parseAccessory(data['accessory']);
  if (data['accessory'] != null && !accessory) return null;
  const wallet = parseWallet(data['wallet']);
  if (data['wallet'] != null && !wallet) return null;
  const fetchedAt = data['fetchedAt'];
  if (typeof fetchedAt !== 'string' || fetchedAt.length === 0) return null;
  return {
    status: 'ok',
    view: {
      riotIdName: asStringOrNull(data['riotIdName']),
      riotIdTag: asStringOrNull(data['riotIdTag']),
      fetchedAt,
      source: data['source'] === 'cache' ? 'cache' : 'live',
      daily: { remainingSeconds: asNumberOrNull(daily['remainingSeconds']), offers },
      featuredBundle,
      nightMarket,
      accessory,
      wallet,
    },
  };
}

/**
 * 実行者自身の今日のストアビューを Bot API へ依頼する。
 * フラグ OFF (404 valorant_store_disabled) とメンバー不在
 * (404 member_not_found) は呼び出し側が案内を出し分けられるよう
 * 専用の状態で返し、それ以外の失敗は unavailable に丸める。
 * ここでは例外を投げない。
 */
export async function fetchValorantStoreToday(
  config: ValorantStoreApiConfig,
  input: { discordUserId: string; guildId: string },
  fetcher: typeof fetch = fetch,
): Promise<ValorantStoreTodayResult> {
  const request = buildValorantStoreApiRequest(config, input);
  let response: Response;
  try {
    response = await fetcher(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(VALORANT_STORE_FETCH_TIMEOUT_MS),
    });
  } catch {
    return { status: 'unavailable', httpStatus: 0, code: null };
  }
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const code = data && typeof data['code'] === 'string' ? (data['code'] as string) : null;
    if (response.status === 404 && code === 'valorant_store_disabled')
      return { status: 'disabled' };
    if (response.status === 404 && code === 'member_not_found')
      return { status: 'member_not_found' };
    return { status: 'unavailable', httpStatus: response.status, code };
  }
  const parsed = parseValorantStoreTodayResponse(data);
  if (!parsed)
    return { status: 'unavailable', httpStatus: response.status, code: 'invalid_response' };
  return parsed;
}

// ---------------------------------------------------------------------------
// 表示 (Embed 化。色は入口コマンドと VALORANT 公式色で統一)
// ---------------------------------------------------------------------------

/** VP など通貨量の表記。未取得は '―' に落とす */
export function formatValorantCurrency(value: number | null, unit: string): string {
  return value === null ? '―' : `${value.toLocaleString('ja-JP')} ${unit}`;
}

export function formatValorantVp(value: number | null): string {
  return formatValorantCurrency(value, 'VP');
}

/** 残り秒数を「あと2日3時間」形式にする。負値・未取得は null */
export function formatValorantRemaining(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const totalMinutes = Math.floor(seconds / 60);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `あと${days}日${hours}時間`;
  if (hours > 0) return `あと${hours}時間${minutes}分`;
  return `あと${minutes}分`;
}

function displayName(name: string | null, nameEn: string | null): string {
  return escapeMarkdown(name ?? nameEn ?? '名称未取得のアイテム');
}

/**
 * ティアのハイライト色 (valorant-api.com の RRGGBBAA) を Embed の
 * 色 (RRGGBB) に変換する。読めない色は共通色に落とす (fail-soft)。
 */
export function valorantTierEmbedColor(tier: ValorantStoreTierView | null): number {
  const raw = tier?.highlightColor?.trim().replace(/^#/, '');
  if (raw) {
    if (/^[0-9a-fA-F]{8}$/.test(raw)) return parseInt(raw.slice(0, 6), 16);
    if (/^[0-9a-fA-F]{6}$/.test(raw)) return parseInt(raw, 16);
  }
  return VALORANT_STORE_EMBED_COLOR;
}

/**
 * chroma の表示名から色名だけを取り出す (#1172)。上流の付け方
 * は2通りある: 正式名スタイル「<スキン名> （ヴァリアント1
 * ブラック）」と、色名のみのスタイル「ブラック」。正式名
 * スタイルでは末尾の括弧内から「ヴァリアントN」を除いた残りが
 * 色名。括弧の無い名前は、空白もレベル表記も含まない短い名前
 * だけを色名として採用する。どちらでも取り出せない場合は
 * null (呼び出し側が位置ラベルにフォールバックする)。
 */
export function valorantChromaColorLabel(name: string | null): string | null {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;
  const paren = trimmed.match(/[（(]([^（）()]*)[）)]\s*$/u);
  if (paren) {
    const inner = (paren[1] ?? '')
      .trim()
      .replace(/^ヴァリアント\s*\d+\s*/u, '')
      .trim();
    return inner.length > 0 ? inner : null;
  }
  if (!/\s/u.test(trimmed) && !trimmed.includes('Lv')) return trimmed;
  return null;
}

/**
 * 動画リンクのフィールド群 (S10-19)。Discord では動画を埋め込め
 * ないため、レベル別・ヴァリアント別のリンクとして並べる。レベル
 * はゲーム内の並びに合わせて降順 (レベルN → レベル1) にし、
 * ラベルは位置から付ける (API のレベル名は全レベル同名のことが
 * 多く、そのままでは区別が付かない)。ヴァリアントは色名だけの
 * リンクにする (#1172: 正式名称のままだと間延びして見にくい
 * ため)。色名を取り出せない場合は位置ラベル (ヴァリアント1…)
 * にフォールバックする。
 */
function videoLinkFields(
  videos: ValorantStoreVideosView | null,
): { name: string; value: string }[] {
  if (!videos) return [];
  const fields: { name: string; value: string }[] = [];
  if (videos.levels.length > 0) {
    const links = videos.levels
      .map((link, index) => ({ link, label: `レベル${index + 1}` }))
      .reverse()
      .map(({ link, label }) => `[${label}](${link.videoUrl})`);
    fields.push({ name: '各レベルの動画', value: links.join(' ') });
  }
  if (videos.chromas.length > 0) {
    const links = videos.chromas.map(
      (link, index) =>
        `[${escapeMarkdown(valorantChromaColorLabel(link.name) ?? `ヴァリアント${index + 1}`)}](${link.videoUrl})`,
    );
    fields.push({ name: '各ヴァリアントの動画', value: links.join(' ') });
  }
  return fields;
}

/** ティア色・ティアアイコン・動画リンクを備えたオファーカードの共通部 */
function applyOfferCardStyle(
  embed: EmbedBuilder,
  offer: { iconUrl: string | null; tier: ValorantStoreTierView | null },
): void {
  embed.setColor(valorantTierEmbedColor(offer.tier));
  if (offer.iconUrl) embed.setImage(offer.iconUrl);
  if (offer.tier?.iconUrl) embed.setThumbnail(offer.tier.iconUrl);
}

function storeHeaderLines(
  view: ValorantStoreTodayView,
  remainingSeconds: number | null,
  remainingLabel: string,
): string[] {
  const lines: string[] = [];
  if (view.riotIdName) lines.push(`Riot ID: \`${view.riotIdName}#${view.riotIdTag ?? ''}\``);
  const remaining = formatValorantRemaining(remainingSeconds);
  if (remaining) lines.push(`${remainingLabel}: ${remaining}`);
  if (view.source === 'cache') lines.push('（キャッシュ表示）');
  return lines;
}

function buildBundleEmbed(bundle: ValorantStoreBundleView): EmbedBuilder {
  const bundleTitle = bundle.name ?? bundle.nameEn;
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle(bundleTitle ? escapeMarkdown(bundleTitle) : 'フィーチャードバンドル');
  if (bundle.iconUrl) embed.setImage(bundle.iconUrl);
  const lines: string[] = [];
  if (bundle.totalDiscountedCostVp !== null) {
    let price = `**${formatValorantVp(bundle.totalDiscountedCostVp)}**`;
    if (
      bundle.totalBaseCostVp !== null &&
      bundle.totalBaseCostVp !== bundle.totalDiscountedCostVp
    ) {
      price += `（定価 ${formatValorantVp(bundle.totalBaseCostVp)}`;
      if (bundle.discountPercent !== null) price += `・-${bundle.discountPercent}%`;
      price += '）';
    }
    lines.push(price);
  }
  const remaining = formatValorantRemaining(bundle.durationRemainingSeconds);
  if (remaining) lines.push(`終了まで: ${remaining}`);
  if (bundle.items.length > 0) {
    lines.push('', '**セット内容**');
    for (const item of bundle.items) {
      lines.push(
        `・${displayName(item.name, item.nameEn)} — ${formatValorantVp(item.discountedCostVp)}`,
      );
    }
  }
  if (lines.length > 0) embed.setDescription(lines.join('\n'));
  return embed;
}

function buildOfferEmbed(offer: ValorantStoreOfferView): EmbedBuilder {
  const embed = new EmbedBuilder().setTitle(displayName(offer.name, offer.nameEn));
  applyOfferCardStyle(embed, offer);
  const lines: string[] = [];
  if (offer.tier?.name) lines.push(offer.tier.name);
  lines.push(`**${formatValorantVp(offer.costVp)}**`);
  embed.setDescription(lines.join('\n'));
  const fields = videoLinkFields(offer.videos);
  if (fields.length > 0) embed.addFields(fields);
  return embed;
}

/** 通貨量を単位なしの数値表記にする (未取得は '―') */
export function formatValorantAmount(value: number | null): string {
  return value === null ? '―' : value.toLocaleString('ja-JP');
}

function walletHeaderLine(view: ValorantStoreTodayView): string | null {
  const wallet = view.wallet;
  if (!wallet) return null;
  return (
    `ウォレット: VP ${formatValorantAmount(wallet.valorantPoints)}` +
    `・RP ${formatValorantAmount(wallet.radianitePoints)}` +
    `・KC ${formatValorantAmount(wallet.kingdomCredits)}`
  );
}

/** `/valorant daily`: ヘッダー＋バンドル＋デイリーオファー (最大6 Embed) */
export function buildValorantStoreDailyEmbeds(view: ValorantStoreTodayView): EmbedBuilder[] {
  const headerLines = storeHeaderLines(view, view.daily.remainingSeconds, 'ストア更新まで');
  const walletLine = walletHeaderLine(view);
  if (walletLine) headerLines.push(walletLine);
  const header = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('今日のストア')
    .setDescription(headerLines.join('\n') || '今日のオファー')
    .setFooter({ text: `取得: ${view.fetchedAt}` });
  const embeds = [header];
  if (view.featuredBundle) embeds.push(buildBundleEmbed(view.featuredBundle));
  for (const offer of view.daily.offers) embeds.push(buildOfferEmbed(offer));
  return embeds;
}

/** `/valorant nightmarket`: 未開催ならその旨の 1 Embed だけを返す */
export function buildValorantNightMarketEmbeds(view: ValorantStoreTodayView): EmbedBuilder[] {
  const header = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('ナイトマーケット');
  if (!view.nightMarket) {
    header.setDescription('現在ナイトマーケットは開催されていません。');
    return [header];
  }
  header
    .setDescription(
      storeHeaderLines(view, view.nightMarket.remainingSeconds, '終了まで').join('\n') ||
        '開催中のオファー',
    )
    .setFooter({ text: `取得: ${view.fetchedAt}` });
  const embeds = [header];
  for (const offer of view.nightMarket.offers) {
    const embed = new EmbedBuilder().setTitle(displayName(offer.name, offer.nameEn));
    applyOfferCardStyle(embed, offer);
    const lines: string[] = [];
    if (offer.tier?.name) lines.push(offer.tier.name);
    let price = `**${formatValorantVp(offer.discountedCostVp)}**`;
    if (offer.baseCostVp !== null && offer.baseCostVp !== offer.discountedCostVp) {
      price += `（定価 ${formatValorantVp(offer.baseCostVp)}）`;
    }
    if (offer.discountPercent !== null) lines.push(`**-${offer.discountPercent}%**`);
    lines.push(price);
    embed.setDescription(lines.join('\n'));
    const fields = videoLinkFields(offer.videos);
    if (fields.length > 0) embed.addFields(fields);
    embeds.push(embed);
  }
  return embeds;
}

/**
 * `/valorant wallet`: アカウント名＋3通貨の残高をラベル付きの
 * 縦並びで出す (#3138 の参考形)。数値はカンマ区切り、KC は
 * 通貨名を添える。残高が取れていない通貨は「―」。
 */
export function buildValorantWalletEmbed(view: ValorantStoreTodayView): EmbedBuilder {
  const wallet = view.wallet;
  const lines: string[] = [];
  if (view.riotIdName) {
    lines.push(`アカウント： \`${view.riotIdName}#${view.riotIdTag ?? ''}\``);
  }
  lines.push(`VP： ${formatValorantAmount(wallet?.valorantPoints ?? null)}`);
  lines.push(`RP： ${formatValorantAmount(wallet?.radianitePoints ?? null)}`);
  lines.push(
    `KC： ${formatValorantAmount(wallet?.kingdomCredits ?? null)} （キングダムクレジット）`,
  );
  return new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('ウォレット残高')
    .setDescription(lines.join('\n'))
    .setFooter({ text: `取得: ${view.fetchedAt}` });
}

/* ------------------------------------------------------------------ */
/* S10-19 (#1159): daily メッセージのボタンと、その先の表示            */
/* ------------------------------------------------------------------ */

/**
 * ストア表示ボタンの customId プレフィックス。ピック用セッション
 * (`herta:valorant:pick:v1:`) とも、S10-18 (#3007) のナイト
 * マーケット表示方式 (別メッセージ・別プレフィックス想定) とも
 * 競合しない。customId には表示の所有者 (Discord ユーザー ID) を
 * 埋め込み、他人のクリックでは取得しない (Bot API は本人の
 * ストアしか返さないため、所有者以外には意味が無い)。
 */
export const VALORANT_STORE_BUTTON_PREFIX = 'herta:valorant:store:v1:';

export type ValorantStoreButtonAction = 'accessory' | 'bundles';

/** ポータルのストア欄へのリンク (#1200)。Kanata 指定の #store アンカー付き */
export const VALORANT_STORE_PORTAL_URL = 'https://member.ivrm.jp/games/valorant#store';

/** 「メンバーポータルで確認する」リンクボタン (#1200) */
export function buildValorantStorePortalButton(): ButtonBuilder {
  return new ButtonBuilder()
    .setStyle(ButtonStyle.Link)
    .setLabel('メンバーポータルで確認する')
    .setURL(VALORANT_STORE_PORTAL_URL);
}

/**
 * ポータルボタンだけの行 (#1200)。daily 以外の表示
 * (nightmarket / wallet) はこの行をそのまま足す。
 */
export function buildValorantStorePortalComponents(): ActionRowBuilder<ButtonBuilder>[] {
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(buildValorantStorePortalButton())];
}

/**
 * `/valorant daily` の下部ボタン。対象が無いボタンは出さないが、
 * ポータルへの導線 (#1200) は常時出す。
 */
export function buildValorantStoreDailyComponents(
  view: ValorantStoreTodayView,
  ownerId: string,
): ActionRowBuilder<ButtonBuilder>[] {
  const buttons: ButtonBuilder[] = [];
  if (view.accessory && view.accessory.offers.length > 0) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`${VALORANT_STORE_BUTTON_PREFIX}accessory:${ownerId}`)
        .setLabel('アクセサリーストアを表示')
        .setStyle(ButtonStyle.Secondary),
    );
  }
  if (view.featuredBundle) {
    buttons.push(
      new ButtonBuilder()
        .setCustomId(`${VALORANT_STORE_BUTTON_PREFIX}bundles:${ownerId}`)
        .setLabel('バンドル一覧を表示')
        .setStyle(ButtonStyle.Secondary),
    );
  }
  buttons.push(buildValorantStorePortalButton());
  return [new ActionRowBuilder<ButtonBuilder>().addComponents(buttons)];
}

export function parseValorantStoreButton(
  customId: string,
): { action: ValorantStoreButtonAction; ownerId: string } | null {
  if (!customId.startsWith(VALORANT_STORE_BUTTON_PREFIX)) return null;
  const rest = customId.slice(VALORANT_STORE_BUTTON_PREFIX.length);
  const separator = rest.indexOf(':');
  if (separator < 0) return null;
  const action = rest.slice(0, separator);
  const ownerId = rest.slice(separator + 1);
  if ((action !== 'accessory' && action !== 'bundles') || ownerId.length === 0) return null;
  return { action, ownerId };
}

const VALORANT_ACCESSORY_KIND_LABELS: Record<ValorantStoreAccessoryKind, string> = {
  buddy: 'ガンバディ',
  spray: 'スプレー',
  card: 'プレイヤーカード',
  title: 'タイトル',
};

/** ボタン先: アクセサリーストア (週次) の一覧 */
export function buildValorantStoreAccessoryEmbeds(view: ValorantStoreTodayView): EmbedBuilder[] {
  const header = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('アクセサリーストア')
    .setFooter({ text: `取得: ${view.fetchedAt}` });
  const accessory = view.accessory;
  if (!accessory || accessory.offers.length === 0) {
    header.setDescription('アクセサリーストアの情報は取得できませんでした。');
    return [header];
  }
  const lines = storeHeaderLines(view, accessory.remainingSeconds, '更新まで');
  header.setDescription(lines.join('\n') || '今週のアクセサリー');
  const embeds = [header];
  for (const offer of accessory.offers) {
    const kindLabel = offer.itemKind
      ? VALORANT_ACCESSORY_KIND_LABELS[offer.itemKind]
      : 'アクセサリー';
    const embed = new EmbedBuilder()
      .setColor(VALORANT_STORE_EMBED_COLOR)
      .setTitle(displayName(offer.name, offer.nameEn));
    if (offer.iconUrl) embed.setImage(offer.iconUrl);
    const detail: string[] = [kindLabel];
    // 名前が解決できなかったアイテムは種別と ID で出す (fail-soft)
    if (!offer.name && !offer.nameEn) detail.push(`ID: \`${offer.itemUuid}\``);
    detail.push(`**${formatValorantAmount(offer.costKc)} KC**`);
    embed.setDescription(detail.join('\n'));
    embeds.push(embed);
  }
  return embeds;
}

/**
 * ボタン先: フィーチャードバンドルの中身をアイテム単位のカードで
 * 出す。発売中の全バンドル一覧は Bot API の応答範囲外 (S10-12
 * #2924) のため、ここでは現在のフィーチャードバンドルだけを
 * 対象にする。バンドル内アイテムの名称未取得 (#2930) は範囲外で、
 * 未取得のまま fail-soft 表示する。
 */
export function buildValorantStoreBundleListEmbeds(view: ValorantStoreTodayView): EmbedBuilder[] {
  const bundle = view.featuredBundle;
  if (!bundle) {
    return [
      new EmbedBuilder()
        .setColor(VALORANT_STORE_EMBED_COLOR)
        .setTitle('バンドル一覧')
        .setDescription('現在フィーチャードバンドルはありません。')
        .setFooter({ text: `取得: ${view.fetchedAt}` }),
    ];
  }
  const bundleTitle = bundle.name ?? bundle.nameEn;
  const header = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle(bundleTitle ? escapeMarkdown(bundleTitle) : 'フィーチャードバンドル')
    .setFooter({ text: `取得: ${view.fetchedAt}` });
  if (bundle.iconUrl) header.setImage(bundle.iconUrl);
  const headerLines: string[] = [];
  if (bundle.totalDiscountedCostVp !== null) {
    let price = `**${formatValorantVp(bundle.totalDiscountedCostVp)}**`;
    if (
      bundle.totalBaseCostVp !== null &&
      bundle.totalBaseCostVp !== bundle.totalDiscountedCostVp
    ) {
      price += `（定価 ${formatValorantVp(bundle.totalBaseCostVp)}`;
      if (bundle.discountPercent !== null) price += `・-${bundle.discountPercent}%`;
      price += '）';
    }
    headerLines.push(price);
  }
  const remaining = formatValorantRemaining(bundle.durationRemainingSeconds);
  if (remaining) headerLines.push(`終了まで: ${remaining}`);
  if (headerLines.length > 0) header.setDescription(headerLines.join('\n'));
  const embeds = [header];
  for (const item of bundle.items) {
    const embed = new EmbedBuilder()
      .setColor(VALORANT_STORE_EMBED_COLOR)
      .setTitle(displayName(item.name, item.nameEn));
    if (item.iconUrl) embed.setImage(item.iconUrl);
    let price = `**${formatValorantVp(item.discountedCostVp)}**`;
    if (item.baseCostVp !== null && item.baseCostVp !== item.discountedCostVp) {
      price += `（単品 ${formatValorantVp(item.baseCostVp)}）`;
    }
    embed.setDescription(price);
    embeds.push(embed);
  }
  return embeds;
}
