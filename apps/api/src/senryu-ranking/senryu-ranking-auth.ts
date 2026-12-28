import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ivrm-web (月次ハイライト) ⇄ Herta API のサービス認証
 * (川柳ランキング投影用、Herta #1282 / ivrm-web #3476)。
 * 署名方式は Admin 連携 (moderation / onboarding) やスマホチャット
 * 中継と同一で、契約として固定する: canonical = [METHOD, path,
 * timestamp, body].join('\n') を共有シークレットで HMAC-SHA256 し、
 * hex を X-IVRM-Signature で送る。timestamp は ISO 8601 で
 * X-IVRM-Timestamp に入れ、±5分窓を超えたものは拒否する。
 * GET のため body は空文字列。
 *
 * シークレットは投影専用の HERTA_SENRYU_RANKING_SECRET を使う
 * (Admin 管理系のシークレットとは分離し、本モジュールは
 * published スナップショットの読み取りだけに用途を限定する)。
 * 未設定・短すぎる場合は全リクエストを 503 で拒否する (fail-closed)。
 * env の発行・反映は有効化時の個別承認ゲートで行う。
 */
export const SENRYU_RANKING_SECRET_ENV = 'HERTA_SENRYU_RANKING_SECRET';
export const SENRYU_RANKING_MIN_SECRET_LENGTH = 32;
export const SENRYU_RANKING_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export type SenryuRankingAuthResult = 'ok' | 'unavailable' | 'unauthorized';

export interface SenryuRankingAuthInput {
  secret: string | undefined;
  method: string;
  /** クエリを含まない実パス (例: /api/v1/senryu-ranking/guilds/123/snapshots/latest) */
  path: string;
  timestamp: string | undefined;
  signature: string | undefined;
  /** 送信された文字列そのもの (GET では空) */
  body: string;
  now?: Date;
}

/** 未設定・短すぎるシークレットは無効 (fail-closed の判定材料) */
export function resolveSenryuRankingSecret(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const secret = value.trim();
  return secret.length >= SENRYU_RANKING_MIN_SECRET_LENGTH ? secret : null;
}

export function buildSenryuRankingSignature(
  secret: string,
  input: Pick<SenryuRankingAuthInput, 'method' | 'path' | 'timestamp' | 'body'>,
): string {
  const canonical = [input.method.toUpperCase(), input.path, input.timestamp, input.body].join(
    '\n',
  );
  return createHmac('sha256', secret).update(canonical).digest('hex');
}

export function verifySenryuRankingRequest(input: SenryuRankingAuthInput): SenryuRankingAuthResult {
  const secret = resolveSenryuRankingSecret(input.secret);
  if (!secret) return 'unavailable';

  const { timestamp, signature } = input;
  if (!timestamp || !signature) return 'unauthorized';

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs)) return 'unauthorized';
  const nowMs = (input.now ?? new Date()).getTime();
  if (Math.abs(nowMs - timestampMs) > SENRYU_RANKING_TIMESTAMP_TOLERANCE_MS) {
    return 'unauthorized';
  }

  const expected = buildSenryuRankingSignature(secret, {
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
