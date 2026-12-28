import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SENRYU_ADMIN_SECRET_ENV, verifySenryuAdminRequest } from './senryu-admin-auth';
import { unauthorizedError, unavailableError } from './senryu-admin.errors';

interface SenryuAdminRequest {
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
 * 全 Admin Senryu エンドポイント共通のサービス認証ガード。
 * シークレット未設定・短すぎる場合は全リクエストを 503 で拒否する
 * (fail-closed、moderation / senryu-ranking と同型)。これが本モジュールの
 * 機能フラグを兼ねる: env を設定するまで Admin 連携は一切有効化されない。
 */
@Injectable()
export class SenryuAdminGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SenryuAdminRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    // bodyless リクエスト (GET / DELETE) は空文字列で検証する。
    // body-parser は bodyless でも request.body に {} を入れるため、
    // rawBody が無い GET / DELETE は常に空文字列として検証する
    // (S6 で修正した bodyless GET の教訓。moderation guard と同型)。
    const body =
      request.rawBody?.toString('utf8') ??
      (request.method === 'GET' || request.method === 'DELETE' || request.body === undefined
        ? ''
        : JSON.stringify(request.body));

    const configured: string | undefined = this.configService.get(SENRYU_ADMIN_SECRET_ENV);
    const result = verifySenryuAdminRequest({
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
