import { HttpException, HttpStatus } from '@nestjs/common';

export type SenryuAdminErrorCode =
  | 'unauthorized'
  | 'validation_failed'
  | 'senryu_admin_unavailable'
  | 'guild_not_found'
  | 'detection_not_found'
  | 'word_not_found'
  | 'word_conflict';

export class SenryuAdminError extends HttpException {
  constructor(status: HttpStatus, code: SenryuAdminErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): SenryuAdminError {
  return new SenryuAdminError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'senryu_admin_unavailable',
    '川柳 Admin 連携 API は現在利用できません',
  );
}

/** 語の検証器 (kuromoji) が使えない場合の fail-closed。保存は行わない */
export function wordValidationUnavailableError(): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'senryu_admin_unavailable',
    '語の検証器が利用できないため保存できません',
  );
}

export function validationError(message: string): SenryuAdminError {
  return new SenryuAdminError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

export function guildNotFoundError(): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function detectionNotFoundError(): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.NOT_FOUND,
    'detection_not_found',
    '指定された検出が見つかりません',
  );
}

export function wordNotFoundError(word: string): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.NOT_FOUND,
    'word_not_found',
    `語「${word}」は登録されていません`,
  );
}

export function wordConflictError(word: string): SenryuAdminError {
  return new SenryuAdminError(
    HttpStatus.CONFLICT,
    'word_conflict',
    `語「${word}」は既に登録されています`,
  );
}
