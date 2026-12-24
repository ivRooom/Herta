import { HttpException, HttpStatus } from '@nestjs/common';

export type OnboardingAdminErrorCode =
  | 'unauthorized'
  | 'guild_not_found'
  | 'validation_failed'
  | 'welcome_admin_unavailable'
  | 'channel_not_sendable';

export class OnboardingAdminError extends HttpException {
  constructor(status: HttpStatus, code: OnboardingAdminErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): OnboardingAdminError {
  return new OnboardingAdminError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): OnboardingAdminError {
  return new OnboardingAdminError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'welcome_admin_unavailable',
    'Welcome Admin API は現在利用できません',
  );
}

export function guildNotFoundError(): OnboardingAdminError {
  return new OnboardingAdminError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function validationError(message: string): OnboardingAdminError {
  return new OnboardingAdminError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

export function channelNotSendableError(message: string): OnboardingAdminError {
  return new OnboardingAdminError(HttpStatus.BAD_REQUEST, 'channel_not_sendable', message);
}
