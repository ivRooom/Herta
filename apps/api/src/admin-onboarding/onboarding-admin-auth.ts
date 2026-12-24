import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin (ivrm-web) ⇄ Herta API のサービス認証 (ウェルカム設定)。
 * 署名方式は moderation S4 (Herta #1242) と同一で、契約
 * (ADMIN-CONTRACT) で固定: canonical = [METHOD, path, timestamp,
 * body].join('\n') を共有シークレットで HMAC-SHA256 し、hex を
 * X-IVRM-Signature で送る。シークレットだけが用途別に異なる
 * (HERTA_WELCOME_ADMIN_SECRET)。
 */
export const WELCOME_ADMIN_SECRET_ENV = 'HERTA_WELCOME_ADMIN_SECRET';
export const WELCOME_ADMIN_MIN_SECRET_LENGTH = 32;
export const WELCOME_ADMIN_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export type WelcomeAdminAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface WelcomeAdminAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/admin/onboarding/guilds/123/config) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された JSON 文字列そのもの。GET は空文字 */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolveWelcomeAdminSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= WELCOME_ADMIN_MIN_SECRET_LENGTH ? secret : null;
}

export function buildWelcomeAdminSignature(
  secret: string,
  input: Pick<WelcomeAdminAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyWelcomeAdminRequest(input: WelcomeAdminAuthInput): WelcomeAdminAuthResult {
  const secret = resolveWelcomeAdminSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > WELCOME_ADMIN_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildWelcomeAdminSignature(secret, {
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
