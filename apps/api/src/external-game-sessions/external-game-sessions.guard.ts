import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  EXTERNAL_GAME_SESSIONS_MAX_BODY_BYTES,
  EXTERNAL_GAME_SESSIONS_SECRET_ENV,
  verifyExternalGameSessionsRequest,
} from './external-game-sessions-auth';
import {
  payloadTooLargeError,
  unauthorizedError,
  unavailableError,
} from './external-game-sessions.errors';

interface ExternalGameSessionsRequest {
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
 * 外部ゲームセッション中継エンドポイントのサービス認証ガード。
 * シークレット未設定・短すぎる場合は全リクエストを 503 で拒否する
 * (fail-closed、Moderation Admin API と同型)。
 */
@Injectable()
export class ExternalGameSessionsGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<ExternalGameSessionsRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    const body =
      request.rawBody?.toString('utf8') ??
      (request.body === undefined ? '' : JSON.stringify(request.body));
    if (Buffer.byteLength(body, 'utf8') > EXTERNAL_GAME_SESSIONS_MAX_BODY_BYTES) {
      throw payloadTooLargeError();
    }

    const configured: string | undefined = this.configService.get(
      EXTERNAL_GAME_SESSIONS_SECRET_ENV,
    );
    const result = verifyExternalGameSessionsRequest({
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
