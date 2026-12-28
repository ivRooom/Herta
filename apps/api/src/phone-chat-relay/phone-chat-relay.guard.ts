import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PHONE_CHAT_MAX_BODY_BYTES,
  PHONE_CHAT_SECRET_ENV,
  verifyPhoneChatRequest,
} from './phone-chat-relay-auth';
import {
  payloadTooLargeError,
  unauthorizedError,
  unavailableError,
} from './phone-chat-relay.errors';

interface PhoneChatRequest {
  method: string;
  originalUrl?: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: Buffer;
  body?: unknown;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * スマホチャット中継エンドポイントのサービス認証ガード。
 * シークレット未設定・短すぎる場合は全リクエストを 503 で拒否する
 * (fail-closed、External Game Sessions と同型)。これが本モジュールの
 * 機能フラグを兼ねる: env を設定するまで中継は一切有効化されない。
 */
@Injectable()
export class PhoneChatRelayGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<PhoneChatRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    const body =
      request.rawBody?.toString('utf8') ??
      (request.body === undefined ? '' : JSON.stringify(request.body));
    if (Buffer.byteLength(body, 'utf8') > PHONE_CHAT_MAX_BODY_BYTES) {
      throw payloadTooLargeError();
    }

    const configured: string | undefined = this.configService.get(PHONE_CHAT_SECRET_ENV);
    const result = verifyPhoneChatRequest({
      secret: configured,
      method: request.method,
      path,
      timestamp: headerValue(request.headers['x-ivrm-timestamp']),
      signature: headerValue(request.headers['x-ivrm-signature']),
      body,
    });

    if (result === 'unavailable') throw unavailableError();
    if (result === 'unauthorized') throw unauthorizedError();
    return true;
  }
}
