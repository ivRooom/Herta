import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ivrm-web ⇄ Herta API のサービス認証 (外部ゲームセッション中継用)。
 * 署名方式は Admin Moderation API (moderation-admin-auth.ts) と同型で、
 * S2 (ivrm-web 側の中継実装) との契約として固定する:
 * canonical = [METHOD, path, timestamp, body].join('\n') を共有シークレットで
 * HMAC-SHA256 し、hex を X-IVRM-Signature で送る。timestamp は ISO 8601 で
 * X-IVRM-Timestamp に入れ、±5分窓を超えたものは拒否する。
 * body は送信された JSON 文字列そのもの (上限は guard 側で 8KB)。
 */
export const EXTERNAL_GAME_SESSIONS_SECRET_ENV = 'HERTA_EXTERNAL_GAME_SESSIONS_SECRET';
export const EXTERNAL_GAME_SESSIONS_MIN_SECRET_LENGTH = 32;
export const EXTERNAL_GAME_SESSIONS_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;
export const EXTERNAL_GAME_SESSIONS_MAX_BODY_BYTES = 8 * 1024;

export type ExternalGameSessionsAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface ExternalGameSessionsAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/external-game-sessions/events) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された JSON 文字列そのもの */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolveExternalGameSessionsSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= EXTERNAL_GAME_SESSIONS_MIN_SECRET_LENGTH ? secret : null;
}

export function buildExternalGameSessionsSignature(
  secret: string,
  input: Pick<ExternalGameSessionsAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyExternalGameSessionsRequest(
  input: ExternalGameSessionsAuthInput,
): ExternalGameSessionsAuthResult {
  const secret = resolveExternalGameSessionsSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > EXTERNAL_GAME_SESSIONS_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildExternalGameSessionsSignature(secret, {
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
