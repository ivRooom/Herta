import { Injectable } from '@nestjs/common';
import { snapshotNotFoundError, validationError } from './senryu-ranking.errors';

/**
 * 川柳ランキング投影サービス (Herta #1282、取り込み側は ivrm-web
 * #3476)。senryu_ranking_snapshots のうち published のものだけを
 * 返す読み取り専用サービスで、draft は絶対に返さない (未確定の
 * 数字をハイライト側へ出さないため)。数字の正はスナップショットの
 * payload (凍結済み) で、ここでは再集計しない。
 *
 * 契約 (ivrm-web #3476 への申し送り):
 * - GET /api/v1/senryu-ranking/guilds/:guildId/snapshots/latest?periodType=monthly|yearly
 *   その種別の最新 published を返す。periodType 省略時は monthly。
 *   periodType は署名対象外のクエリだが、published の範囲内での
 *   絞り込みにしか使えない (スマホチャット中継の limit と同じ扱い)。
 * - GET /api/v1/senryu-ranking/guilds/:guildId/snapshots/:periodType/:periodKey
 *   periodKey は monthly が 'YYYY-MM'、yearly が 'YYYY' (いずれも JST)。
 *   パス全体が署名対象。
 * - published が無ければ 404 (code: snapshot_not_found)。ハイライト
 *   側は 404 のとき川柳の節自体を出さない。候補0件で確定した期間は
 *   200 で payload.hasCandidates=false が返るため、「候補なし」と
 *   「未確定」を区別できる。
 * - 応答: { guildId, periodType, periodKey, periodStart, periodEnd,
 *   status: 'published', publishedAt, payload }。期間は JST の
 *   ISO 8601 (+09:00) で、periodEnd は排他境界 (次期間の開始)。
 *   payload の形式はプラグイン側 ranking.ts の SenryuRankingPayload
 *   (version: 1) が正。
 */
export const SENRYU_RANKING_PRISMA = 'SENRYU_RANKING_PRISMA';

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const SNOWFLAKE_PATTERN = /^\d{17,20}$/;
const MONTHLY_KEY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const YEARLY_KEY_PATTERN = /^(\d{4})$/;

export type SenryuRankingPeriodType = 'monthly' | 'yearly';

export interface SenryuRankingSnapshotRow {
  id: string;
  guildId: string;
  periodType: string;
  periodStart: Date;
  periodEnd: Date;
  status: string;
  payload: unknown;
  publishedAt: Date | null;
}

export interface SenryuRankingSnapshotDelegate {
  findFirst(args: Record<string, unknown>): Promise<SenryuRankingSnapshotRow | null>;
}

export interface SenryuRankingPrismaClient {
  senryuRankingSnapshot: SenryuRankingSnapshotDelegate;
}

export interface SenryuRankingSnapshotResponse {
  guildId: string;
  periodType: SenryuRankingPeriodType;
  periodKey: string;
  /** JST の ISO 8601 (+09:00) */
  periodStart: string;
  /** JST の ISO 8601 (+09:00)。排他境界 (次期間の開始) */
  periodEnd: string;
  status: 'published';
  /** JST の ISO 8601 (+09:00)。published 行では常に入る */
  publishedAt: string | null;
  payload: unknown;
}

@Injectable()
export class SenryuRankingService {
  constructor(private readonly prisma: SenryuRankingPrismaClient) {}

  async getLatest(
    guildId: string,
    periodTypeValue?: string,
  ): Promise<SenryuRankingSnapshotResponse> {
    const validGuildId = normalizeGuildId(guildId);
    const periodType = normalizePeriodType(periodTypeValue ?? 'monthly');
    const row = await this.prisma.senryuRankingSnapshot.findFirst({
      where: { guildId: validGuildId, periodType, status: 'published' },
      orderBy: { periodStart: 'desc' },
    });
    if (!row) throw snapshotNotFoundError();
    return toResponse(row);
  }

  async getByPeriod(
    guildId: string,
    periodTypeValue: string,
    periodKey: string,
  ): Promise<SenryuRankingSnapshotResponse> {
    const validGuildId = normalizeGuildId(guildId);
    const periodType = normalizePeriodType(periodTypeValue);
    const periodStart = periodStartFromKey(periodType, periodKey);
    const row = await this.prisma.senryuRankingSnapshot.findFirst({
      where: { guildId: validGuildId, periodType, periodStart, status: 'published' },
    });
    if (!row) throw snapshotNotFoundError();
    return toResponse(row);
  }
}

export function normalizeGuildId(value: string): string {
  if (!SNOWFLAKE_PATTERN.test(value)) {
    throw validationError('guildId の形式が不正です');
  }
  return value;
}

export function normalizePeriodType(value: string): SenryuRankingPeriodType {
  if (value === 'monthly' || value === 'yearly') return value;
  throw validationError('periodType は monthly または yearly を指定してください');
}

/** periodKey (JST) から期間開始の瞬間を求める。不正なキーは 400 */
export function periodStartFromKey(periodType: SenryuRankingPeriodType, periodKey: string): Date {
  if (periodType === 'monthly') {
    const match = MONTHLY_KEY_PATTERN.exec(periodKey);
    if (!match) throw validationError('periodKey は YYYY-MM 形式で指定してください');
    return jstStartOfDay(Number(match[1]), Number(match[2]), 1);
  }
  const match = YEARLY_KEY_PATTERN.exec(periodKey);
  if (!match) throw validationError('periodKey は YYYY 形式で指定してください');
  return jstStartOfDay(Number(match[1]), 1, 1);
}

/** 期間開始の瞬間から periodKey (JST) を復元する */
export function periodKeyFromStart(periodType: SenryuRankingPeriodType, start: Date): string {
  const shifted = new Date(start.getTime() + JST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  if (periodType === 'yearly') return `${year}`;
  return `${year}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Date を JST の ISO 8601 (+09:00) 表記にする */
export function formatJstIso(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().replace('Z', '+09:00');
}

function jstStartOfDay(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day) - JST_OFFSET_MS);
}

function toResponse(row: SenryuRankingSnapshotRow): SenryuRankingSnapshotResponse {
  const periodType = normalizePeriodType(row.periodType);
  return {
    guildId: row.guildId,
    periodType,
    periodKey: periodKeyFromStart(periodType, row.periodStart),
    periodStart: formatJstIso(row.periodStart),
    periodEnd: formatJstIso(row.periodEnd),
    status: 'published',
    publishedAt: row.publishedAt ? formatJstIso(row.publishedAt) : null,
    payload: row.payload,
  };
}
