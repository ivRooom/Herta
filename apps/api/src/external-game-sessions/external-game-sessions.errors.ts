import { HttpException, HttpStatus } from '@nestjs/common';

export type ExternalGameSessionsErrorCode =
  | 'unauthorized'
  | 'guild_not_found'
  | 'validation_failed'
  | 'payload_too_large'
  | 'external_game_sessions_unavailable';

export class ExternalGameSessionsError extends HttpException {
  constructor(status: HttpStatus, code: ExternalGameSessionsErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): ExternalGameSessionsError {
  return new ExternalGameSessionsError(
    HttpStatus.UNAUTHORIZED,
    'unauthorized',
    '認証に失敗しました',
  );
}

export function unavailableError(): ExternalGameSessionsError {
  return new ExternalGameSessionsError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'external_game_sessions_unavailable',
    '外部ゲームセッション API は現在利用できません',
  );
}

export function guildNotFoundError(): ExternalGameSessionsError {
  return new ExternalGameSessionsError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function validationError(message: string): ExternalGameSessionsError {
  return new ExternalGameSessionsError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

export function payloadTooLargeError(): ExternalGameSessionsError {
  return new ExternalGameSessionsError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'payload_too_large',
    'リクエストボディが上限を超えています',
  );
}
