import { createHmac, randomUUID } from 'node:crypto';
import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import {
  resolveValorantTrollApiConfig,
  type ValorantTrollApiConfig,
} from './valorant-troll-gacha.js';
import { VALORANT_STORE_EMBED_COLOR } from './valorant-store-api.js';

/**
 * VALORANT コミュニティランキング Discord 表示の Herta 側
 * モジュール (#1199、ivrm-web Epic #2010 の S10-25)。
 *
 * データの正本は ivrm-web の Bot API `POST /valorant/bot/ranking`
 * (ivrm-web #3217)。ポータルのコミュニティランキング
 * VALORANT タブと同じ集計 (連携メンバーのみ・competitive・
 * 過去 30/90/365 日) が Top10 と呼び出し本人の順位を返し、
 * このモジュールは署名付きリクエスト・応答検証・Embed 化
 * だけを持つ。指標の定義と並びは API 側が正本で、ここでは
 * 再計算も並び替えもしない。
 *
 * 署名とシークレットは S1 トロール Bot API と完全共通
 * (`${timestamp}.${eventId}.POST.${pathname}.${body}` の
 * HMAC-SHA256、HERTA_TROLL_BOT_SECRET)。新規シークレット・
 * 新規 Guild 設定は持たず、有効・無効の正本はポータル側
 * フラグ VALORANT_STORE_ENABLED (OFF の間は API が 404
 * valorant_store_disabled を返す)。
 *
 * 表示はコミュニティランキングなので公開 (ephemeral では
 * ない)。本人の個人データであるストア表示とは性質が違う
 * ため、そちらの流儀は持ち込まない。
 *
 * 失敗はすべて fail-soft: HTTP エラー・タイムアウト・
 * 応答不正は unavailable として返し、呼び出し側は案内文を
 * 出す。例外は投げない。
 */

export const VALORANT_RANKING_PATH = '/valorant/bot/ranking';

/**
 * このエンドポイント専用のタイムアウト。集計は API 側の
 * DB 読みだけで完結するが、3つの期間すべての fold を読む
 * ためトロールの 5 秒では足りないことがある。ストア表示と
 * 同じ 60 秒に揃える。
 */
export const VALORANT_RANKING_FETCH_TIMEOUT_MS = 60_000;

/** Bot API の接続設定はトロールと共通 (env 変数・シークレットを共有する) */
export type ValorantRankingApiConfig = ValorantTrollApiConfig;
export const resolveValorantRankingApiConfig = resolveValorantTrollApiConfig;

// ---------------------------------------------------------------------------
// 契約型 (ivrm-web valorant-ranking-bot.ts の応答が正本)
// ---------------------------------------------------------------------------

export interface ValorantRankingDetailView {
  label: string;
  value: string;
  iconUrl: string | null;
}

export interface ValorantRankingEntryView {
  rank: number;
  memberName: string;
  value: number;
  displayValue: string;
  detail: string | null;
  details: ValorantRankingDetailView[];
  isSelf: boolean;
}

export interface ValorantRankingMetricOptionView {
  key: string;
  label: string;
  available: boolean;
}

export interface ValorantRankingBoardView {
  metric: { key: string; label: string; days: number | null } | null;
  metrics: ValorantRankingMetricOptionView[];
  populationSize: number;
  rankedCount: number;
  entries: ValorantRankingEntryView[];
  self: ValorantRankingEntryView | null;
}

// ---------------------------------------------------------------------------
// Bot API クライアント (ストア表示と同じ署名形式)
// ---------------------------------------------------------------------------

export interface ValorantRankingApiRequest {
  url: string;
  init: { method: 'POST'; headers: Record<string, string>; body: string };
}

export interface ValorantRankingQuery {
  discordUserId: string;
  guildId: string;
  metric?: string;
  days?: number;
}

/**
 * トロール Bot API と同じ署名形式で signed request を構築する。
 * ネットワーク I/O を含まないため単体テストで検証できる。
 * metric / days は指定されたときだけ body に含める (省略時は
 * API 側の既定 = データのある先頭指標・過去 90 日)。
 */
export function buildValorantRankingApiRequest(
  config: ValorantRankingApiConfig,
  query: ValorantRankingQuery,
  options: { timestamp?: string; eventId?: string } = {},
): ValorantRankingApiRequest {
  const timestamp = options.timestamp ?? String(Date.now());
  const eventId = options.eventId ?? `vr-${randomUUID()}`;
  const fields: Record<string, unknown> = {
    discordUserId: query.discordUserId,
    guildId: query.guildId,
  };
  if (query.metric !== undefined) fields['metric'] = query.metric;
  if (query.days !== undefined) fields['days'] = query.days;
  const body = JSON.stringify(fields);
  const signature = createHmac('sha256', config.secret)
    .update(`${timestamp}.${eventId}.POST.${VALORANT_RANKING_PATH}.${body}`)
    .digest('hex');
  return {
    url: `${config.apiBaseUrl}${VALORANT_RANKING_PATH}`,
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

function parseDetail(value: unknown): ValorantRankingDetailView | null {
  if (!isRecord(value)) return null;
  const label = value['label'];
  const detailValue = value['value'];
  if (typeof label !== 'string' || typeof detailValue !== 'string') return null;
  return { label, value: detailValue, iconUrl: asStringOrNull(value['iconUrl']) };
}

function parseEntry(value: unknown): ValorantRankingEntryView | null {
  if (!isRecord(value)) return null;
  const rank = value['rank'];
  const memberName = value['memberName'];
  const entryValue = value['value'];
  const displayValue = value['displayValue'];
  if (
    typeof rank !== 'number' ||
    typeof memberName !== 'string' ||
    typeof entryValue !== 'number' ||
    typeof displayValue !== 'string' ||
    !Array.isArray(value['details'])
  )
    return null;
  const details: ValorantRankingDetailView[] = [];
  for (const item of value['details']) {
    const detail = parseDetail(item);
    if (!detail) return null;
    details.push(detail);
  }
  return {
    rank,
    memberName,
    value: entryValue,
    displayValue,
    detail: asStringOrNull(value['detail']),
    details,
    isSelf: value['isSelf'] === true,
  };
}

export type ValorantRankingResult =
  | { status: 'ok'; board: ValorantRankingBoardView }
  | { status: 'disabled' }
  | { status: 'member_not_found' }
  | { status: 'unavailable'; httpStatus: number; code: string | null };

/**
 * Bot API の 200 応答を検証する。形が崩れていたら null
 * (= fail-soft 対象)。metric が null の応答は「まだデータが
 * 無いボード」として正規の形で、entries は空になる。
 */
export function parseValorantRankingResponse(
  data: Record<string, unknown> | null,
): ValorantRankingBoardView | null {
  if (!data || data['status'] !== 'ok' || data['game'] !== 'valorant') return null;
  let metric: ValorantRankingBoardView['metric'] = null;
  if (data['metric'] !== null) {
    if (!isRecord(data['metric'])) return null;
    const key = data['metric']['key'];
    const label = data['metric']['label'];
    const days = data['metric']['days'];
    if (typeof key !== 'string' || typeof label !== 'string') return null;
    if (days !== null && typeof days !== 'number') return null;
    metric = { key, label, days };
  }
  if (!Array.isArray(data['metrics']) || !Array.isArray(data['entries'])) return null;
  const metrics: ValorantRankingMetricOptionView[] = [];
  for (const item of data['metrics']) {
    if (!isRecord(item)) return null;
    const key = item['key'];
    const label = item['label'];
    if (typeof key !== 'string' || typeof label !== 'string') return null;
    metrics.push({ key, label, available: item['available'] === true });
  }
  const entries: ValorantRankingEntryView[] = [];
  for (const item of data['entries']) {
    const entry = parseEntry(item);
    if (!entry) return null;
    entries.push(entry);
  }
  let self: ValorantRankingEntryView | null = null;
  if (data['self'] !== null) {
    self = parseEntry(data['self']);
    if (!self) return null;
  }
  const populationSize = data['populationSize'];
  const rankedCount = data['rankedCount'];
  if (typeof populationSize !== 'number' || typeof rankedCount !== 'number') return null;
  return { metric, metrics, populationSize, rankedCount, entries, self };
}

/**
 * 実行者の Discord ID で Bot API へランキングを依頼する。
 * フラグ OFF (404 valorant_store_disabled) とメンバー不在
 * (404 member_not_found) は呼び出し側が案内を出し分けられる
 * よう専用の状態で返し、それ以外の失敗は unavailable に
 * 丸める。ここでは例外を投げない。
 */
export async function fetchValorantRanking(
  config: ValorantRankingApiConfig,
  query: ValorantRankingQuery,
  fetcher: typeof fetch = fetch,
): Promise<ValorantRankingResult> {
  const request = buildValorantRankingApiRequest(config, query);
  let response: Response;
  try {
    response = await fetcher(request.url, {
      ...request.init,
      signal: AbortSignal.timeout(VALORANT_RANKING_FETCH_TIMEOUT_MS),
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
  const board = parseValorantRankingResponse(data);
  if (!board)
    return { status: 'unavailable', httpStatus: response.status, code: 'invalid_response' };
  return { status: 'ok', board };
}

// ---------------------------------------------------------------------------
// 表示 (Embed 化。色はストア表示と VALORANT 公式色で統一)
// ---------------------------------------------------------------------------

function entryLines(entry: ValorantRankingEntryView): string[] {
  const lines = [
    `${entry.rank}. **${escapeMarkdown(entry.memberName)}** — ${entry.displayValue}${
      entry.isSelf ? '（あなた）' : ''
    }`,
  ];
  const details =
    entry.details.length > 0
      ? entry.details.map((detail) => `${detail.label} ${detail.value}`).join(' ・ ')
      : entry.detail;
  if (details) lines.push(`　${details}`);
  return lines;
}

/**
 * `/valorant ranking`: ボード全体を 1 Embed にまとめる。
 * タイトルは API が返した実際の指標ラベル (フォールバック
 * されうるため、リクエストした指標名は使わない)。Top10 の
 * 外に本人がいれば末尾に本人の順位を足し、データが無ければ
 * その旨とポータルへの案内にする。対象が連携メンバーのみ
 * である注記は常に入れる。
 */
export function buildValorantRankingEmbeds(board: ValorantRankingBoardView): EmbedBuilder[] {
  const embed = new EmbedBuilder().setColor(VALORANT_STORE_EMBED_COLOR);
  embed.setTitle(
    board.metric ? `VALORANT ランキング — ${board.metric.label}` : 'VALORANT ランキング',
  );
  const lines: string[] = [];
  if (board.metric?.days) lines.push(`過去${board.metric.days}日・コンペティティブ`);
  if (board.entries.length === 0) {
    lines.push('まだランキングデータがありません。');
    lines.push('ストア連携をすると、あなたの戦績もランキングに載ります。');
    lines.push('ポータル: https://member.ivrm.jp/games/valorant');
  } else {
    for (const entry of board.entries) lines.push(...entryLines(entry));
    if (board.self && !board.entries.some((entry) => entry.isSelf)) {
      lines.push('');
      lines.push(...entryLines(board.self));
    }
    if (board.rankedCount > board.entries.length) {
      lines.push('');
      lines.push(`（全${board.rankedCount}人中 Top ${board.entries.length} を表示）`);
    }
  }
  embed.setDescription(lines.join('\n'));
  embed.setFooter({ text: '対象はストア連携済みメンバーのみです' });
  return [embed];
}
