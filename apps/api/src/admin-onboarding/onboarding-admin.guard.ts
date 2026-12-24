import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { WELCOME_ADMIN_SECRET_ENV, verifyWelcomeAdminRequest } from './onboarding-admin-auth';
import { unauthorizedError, unavailableError } from './onboarding-admin.errors';

interface WelcomeAdminRequest {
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
 * 全 Admin Onboarding エンドポイント共通のサービス認証ガード。
 * シークレット未設定・短すぎる場合は全リクエストを 503 で拒否する (fail-closed)。
 */
@Injectable()
export class OnboardingAdminGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<WelcomeAdminRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    const body =
      request.rawBody?.toString('utf8') ??
      (request.method === 'GET' || request.body === undefined ? '' : JSON.stringify(request.body));

    const configured: string | undefined = this.configService.get(WELCOME_ADMIN_SECRET_ENV);
    const result = verifyWelcomeAdminRequest({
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
