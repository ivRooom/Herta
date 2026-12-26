import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin (ivrm-web) ⇄ Herta API のサービス認証
 * (ログインボーナスカードのテスト送信、Herta #1273)。
 *
 * welcome / moderation の Admin 連携は用途別の新規シークレットを
 * 使うが、本連携は新規シークレットを発行しない。Bot ⇄ ivrm-web API
 * の points 経路で本番稼働済みの共有シークレット
 * (HERTA_POINTS_SECRET) と、dailyServiceFetch と同系統の署名方式を
 * そのまま再利用する:
 *   署名対象文字列 = `${timestamp}.${eventId}.POST.${path}.${body}`
 *   を HMAC-SHA256 し、hex を X-IVRM-Signature で送る。
 *   ヘッダは X-IVRM-Timestamp (ISO 8601 ミリ秒) と
 *   X-IVRM-Event-Id (UUID) も points 経路と同一。
 * channels も POST で統一する (points 系の既存経路が全て POST のため)。
 */
export const DAILY_BONUS_ADMIN_SECRET_ENV = 'HERTA_POINTS_SECRET';
export const DAILY_BONUS_ADMIN_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

const EVENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SIGNATURE_PATTERN = /^[a-f0-9]{64}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

export type DailyBonusAdminAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface DailyBonusAdminAuthInput {
  secret: string | undefined;
  /** クエリを含まない実パス (例: /api/v1/admin/daily-bonus/guilds/123/test-send) */
  path: string;
  timestamp: string | undefined;
  eventId: string | undefined;
  signature: string | undefined;
  /** 送信された JSON 文字列そのもの */
  body: string;
  now?: Date;
}

/** 未設定 (空文字含む) のシークレットは無効 (fail-closed の判定材料) */
export function resolveDailyBonusAdminSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length > 0 ? secret : null;
}

export function buildDailyBonusAdminSignature(
  secret: string,
  input: Pick<DailyBonusAdminAuthInput, 'path' | 'timestamp' | 'eventId' | 'body'> & {
    timestamp: string;
    eventId: string;
  },
): string {
  const canonical = `${input.timestamp}.${input.eventId}.POST.${input.path}.${input.body}`;
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyDailyBonusAdminRequest(
  input: DailyBonusAdminAuthInput,
): DailyBonusAdminAuthResult {
  const secret = resolveDailyBonusAdminSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, eventId, signature } = input;
  if (!timestamp || !eventId || !signature) return 'unauthorized';
  if (!TIMESTAMP_PATTERN.test(timestamp) || !EVENT_ID_PATTERN.test(eventId)) {
    return 'unauthorized';
  }
  if (!SIGNATURE_PATTERN.test(signature)) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (!Number.isFinite(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > DAILY_BONUS_ADMIN_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildDailyBonusAdminSignature(secret, {
    path: input.path,
    timestamp,
    eventId,
    body: input.body,
  });
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(signature, 'utf8');
  if (expectedBuffer.length !== actualBuffer.length) return 'unauthorized';
  return timingSafeEqual(expectedBuffer, actualBuffer) ? 'ok' : 'unauthorized';
}
