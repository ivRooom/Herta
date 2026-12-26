import { HttpException, HttpStatus } from '@nestjs/common';

export type DailyBonusAdminErrorCode =
  | 'unauthorized'
  | 'guild_not_found'
  | 'validation_failed'
  | 'daily_bonus_admin_unavailable'
  | 'channel_not_sendable'
  | 'channel_conflict';

export class DailyBonusAdminError extends HttpException {
  constructor(status: HttpStatus, code: DailyBonusAdminErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): DailyBonusAdminError {
  return new DailyBonusAdminError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): DailyBonusAdminError {
  return new DailyBonusAdminError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'daily_bonus_admin_unavailable',
    'Daily Bonus Admin API は現在利用できません',
  );
}

export function guildNotFoundError(): DailyBonusAdminError {
  return new DailyBonusAdminError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function validationError(message: string): DailyBonusAdminError {
  return new DailyBonusAdminError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

export function channelNotSendableError(message: string): DailyBonusAdminError {
  return new DailyBonusAdminError(HttpStatus.BAD_REQUEST, 'channel_not_sendable', message);
}

export function channelConflictError(message: string): DailyBonusAdminError {
  return new DailyBonusAdminError(HttpStatus.CONFLICT, 'channel_conflict', message);
}
