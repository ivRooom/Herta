import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Admin (ivrm-web) ⇄ Herta API のサービス認証。
 * 署名方式は契約 (S4 CONTRACT) で固定:
 * canonical = [METHOD, path, timestamp, body].join('\n') を
 * 共有シークレットで HMAC-SHA256 し、hex を X-IVRM-Signature で送る。
 * packages/shared/src/mbti-ivrm-sync.ts と同じ HMAC パターン。
 */
export const MODERATION_ADMIN_SECRET_ENV = 'HERTA_MODERATION_ADMIN_SECRET';
export const MODERATION_ADMIN_MIN_SECRET_LENGTH = 32;
export const MODERATION_ADMIN_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export type ModerationAdminAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface ModerationAdminAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/admin/moderation/guilds/123/overview) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された JSON 文字列そのもの。GET は空文字 */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolveModerationAdminSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= MODERATION_ADMIN_MIN_SECRET_LENGTH ? secret : null;
}

export function buildModerationAdminSignature(
  secret: string,
  input: Pick<ModerationAdminAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyModerationAdminRequest(
  input: ModerationAdminAuthInput,
): ModerationAdminAuthResult {
  const secret = resolveModerationAdminSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > MODERATION_ADMIN_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildModerationAdminSignature(secret, {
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
