import { createHmac, randomUUID } from 'node:crypto';
import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';

/**
 * VALORANT ストア Discord 内表示の Herta 側モジュール
 * (#1153、ivrm-web Epic #2010 の S10-11)。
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

export interface ValorantStoreOfferView {
  itemLevelUuid: string;
  costVp: number | null;
  name: string | null;
  nameEn: string | null;
  iconUrl: string | null;
  tier: ValorantStoreTierView | null;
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
}

export interface ValorantStoreNightMarketView {
  remainingSeconds: number | null;
  offers: ValorantStoreNightMarketOfferView[];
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
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle(displayName(offer.name, offer.nameEn));
  if (offer.iconUrl) embed.setImage(offer.iconUrl);
  const lines: string[] = [];
  if (offer.tier?.name) lines.push(offer.tier.name);
  lines.push(`**${formatValorantVp(offer.costVp)}**`);
  embed.setDescription(lines.join('\n'));
  return embed;
}

/** `/valorant daily`: ヘッダー＋バンドル＋デイリーオファー (最大6 Embed) */
export function buildValorantStoreDailyEmbeds(view: ValorantStoreTodayView): EmbedBuilder[] {
  const header = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('今日のストア')
    .setDescription(
      storeHeaderLines(view, view.daily.remainingSeconds, 'ストア更新まで').join('\n') ||
        '今日のオファー',
    )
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
    const embed = new EmbedBuilder()
      .setColor(VALORANT_STORE_EMBED_COLOR)
      .setTitle(displayName(offer.name, offer.nameEn));
    if (offer.iconUrl) embed.setImage(offer.iconUrl);
    const lines: string[] = [];
    if (offer.tier?.name) lines.push(offer.tier.name);
    let price = `**${formatValorantVp(offer.discountedCostVp)}**`;
    if (offer.baseCostVp !== null && offer.baseCostVp !== offer.discountedCostVp) {
      price += `（定価 ${formatValorantVp(offer.baseCostVp)}）`;
    }
    if (offer.discountPercent !== null) lines.push(`**-${offer.discountPercent}%**`);
    lines.push(price);
    embed.setDescription(lines.join('\n'));
    embeds.push(embed);
  }
  return embeds;
}

/** `/valorant wallet`: 3通貨の残高を 1 Embed にまとめる */
export function buildValorantWalletEmbed(view: ValorantStoreTodayView): EmbedBuilder {
  const wallet = view.wallet;
  const embed = new EmbedBuilder()
    .setColor(VALORANT_STORE_EMBED_COLOR)
    .setTitle('ウォレット残高')
    .addFields(
      {
        name: 'VALORANTポイント',
        value: formatValorantVp(wallet?.valorantPoints ?? null),
        inline: true,
      },
      {
        name: 'キングダムクレジット',
        value: formatValorantCurrency(wallet?.kingdomCredits ?? null, 'KC'),
        inline: true,
      },
      {
        name: 'ラジアナイト',
        value: formatValorantCurrency(wallet?.radianitePoints ?? null, 'RP'),
        inline: true,
      },
    )
    .setFooter({ text: `取得: ${view.fetchedAt}` });
  if (view.riotIdName) {
    embed.setDescription(`Riot ID: \`${view.riotIdName}#${view.riotIdTag ?? ''}\``);
  }
  return embed;
}
