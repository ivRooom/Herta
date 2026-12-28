import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * MC サーバー (ivrm-phone-mod) ⇄ Herta API のサービス認証
 * (スマホチャット中継用、Herta #1291 / 設計 CHAT-B-DESIGN §1.2)。
 * 署名方式は External Game Sessions (external-game-sessions-auth.ts) と同型で、
 * B2 (mod 側の受信実装) との契約として固定する:
 * canonical = [METHOD, path, timestamp, body].join('\n') を共有シークレットで
 * HMAC-SHA256 し、hex を X-IVRM-Signature で送る。timestamp は ISO 8601 で
 * X-IVRM-Timestamp に入れ、±5分窓を超えたものは拒否する。
 * GET のため body は空文字列。クエリ (limit / after) は署名対象外で、
 * 読み取り範囲を広げる方向には使えないよう service 側でクランプ・
 * 形式検証する (設計 §1.2 の注記どおり)。
 */
export const PHONE_CHAT_SECRET_ENV = 'HERTA_PHONE_CHAT_SECRET';
export const PHONE_CHAT_MIN_SECRET_LENGTH = 32;
export const PHONE_CHAT_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;
export const PHONE_CHAT_MAX_BODY_BYTES = 8 * 1024;

export type PhoneChatAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface PhoneChatAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/phone-chat/messages) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された文字列そのもの (GET では空) */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolvePhoneChatSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= PHONE_CHAT_MIN_SECRET_LENGTH ? secret : null;
}

export function buildPhoneChatSignature(
  secret: string,
  input: Pick<PhoneChatAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifyPhoneChatRequest(input: PhoneChatAuthInput): PhoneChatAuthResult {
  const secret = resolvePhoneChatSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > PHONE_CHAT_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildPhoneChatSignature(secret, {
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
