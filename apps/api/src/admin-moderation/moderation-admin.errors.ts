import { HttpException, HttpStatus } from '@nestjs/common';

export type ModerationAdminErrorCode =
  'unauthorized' | 'guild_not_found' | 'validation_failed' | 'moderation_admin_unavailable';

export class ModerationAdminError extends HttpException {
  constructor(status: HttpStatus, code: ModerationAdminErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): ModerationAdminError {
  return new ModerationAdminError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): ModerationAdminError {
  return new ModerationAdminError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'moderation_admin_unavailable',
    'Moderation Admin API は現在利用できません',
  );
}

export function guildNotFoundError(): ModerationAdminError {
  return new ModerationAdminError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function validationError(message: string): ModerationAdminError {
  return new ModerationAdminError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}
