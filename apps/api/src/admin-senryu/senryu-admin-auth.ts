import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin (ivrm-web) ⇄ Herta API のサービス認証 (川柳 Admin 連携用、
 * Herta #1285)。署名方式は welcome (admin-onboarding) / moderation
 * (admin-moderation) と同型で、契約として固定する: canonical =
 * [METHOD, path, timestamp, body].join('\n') を共有シークレットで
 * HMAC-SHA256 し、hex を X-IVRM-Signature で送る。timestamp は
 * ISO 8601 で X-IVRM-Timestamp に入れ、±5分窓を超えたものは拒否する。
 * GET / DELETE 等の bodyless リクエストは body を空文字列として検証する。
 *
 * シークレットは用途別に分ける既存作法どおり専用の
 * HERTA_SENRYU_ADMIN_SECRET を使う (welcome / moderation /
 * ランキング投影のシークレットは流用しない)。未設定・短すぎる場合は
 * 全リクエストを 503 で拒否する (fail-closed)。SSM 作成と両側 env
 * 反映は有効化時の前提ステップ (個別承認) で行う。
 */
export const SENRYU_ADMIN_SECRET_ENV = 'HERTA_SENRYU_ADMIN_SECRET';
export const SENRYU_ADMIN_MIN_SECRET_LENGTH = 32;
export const SENRYU_ADMIN_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export type SenryuAdminAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface SenryuAdminAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/admin/senryu/guilds/123/detections) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された文字列そのもの (bodyless は空文字列) */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolveSenryuAdminSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= SENRYU_ADMIN_MIN_SECRET_LENGTH ? secret : null;
}

export function buildSenryuAdminSignature(
  secret: string,
  input: Pick<SenryuAdminAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifySenryuAdminRequest(input: SenryuAdminAuthInput): SenryuAdminAuthResult {
  const secret = resolveSenryuAdminSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > SENRYU_ADMIN_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildSenryuAdminSignature(secret, {
    method: input.method,
    path: input.path,
    timestamp,
    body: input.body,
  });
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const actualBuffer = Buffer.from(signature, 'utf8');
  if (expectedBuffer.length !== actualBuffer.length) return 'unauthorized';
  return timingSafeEqual(expectedBuffer, actualBuffer) ? 'ok' : 'unauthorized';
}
