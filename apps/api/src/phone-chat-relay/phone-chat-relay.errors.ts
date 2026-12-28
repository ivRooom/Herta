import { HttpException, HttpStatus } from '@nestjs/common';

export type PhoneChatErrorCode =
  | 'unauthorized'
  | 'guild_not_found'
  | 'thread_not_found'
  | 'validation_failed'
  | 'payload_too_large'
  | 'phone_chat_unavailable';

export class PhoneChatError extends HttpException {
  constructor(status: HttpStatus, code: PhoneChatErrorCode, message: string) {
    super({ status: 'error', code, message }, status);
  }
}

export function unauthorizedError(): PhoneChatError {
  return new PhoneChatError(HttpStatus.UNAUTHORIZED, 'unauthorized', '認証に失敗しました');
}

export function unavailableError(): PhoneChatError {
  return new PhoneChatError(
    HttpStatus.SERVICE_UNAVAILABLE,
    'phone_chat_unavailable',
    'スマホチャット中継 API は現在利用できません',
  );
}

export function guildNotFoundError(): PhoneChatError {
  return new PhoneChatError(
    HttpStatus.NOT_FOUND,
    'guild_not_found',
    '指定された Guild が見つかりません',
  );
}

export function threadNotFoundError(): PhoneChatError {
  return new PhoneChatError(
    HttpStatus.NOT_FOUND,
    'thread_not_found',
    '対象スレッドが見つかりません',
  );
}

export function validationError(message: string): PhoneChatError {
  return new PhoneChatError(HttpStatus.BAD_REQUEST, 'validation_failed', message);
}

export function payloadTooLargeError(): PhoneChatError {
  return new PhoneChatError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    'payload_too_large',
    'リクエストボディが上限を超えています',
  );
}
