import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DAILY_BONUS_ADMIN_SECRET_ENV,
  verifyDailyBonusAdminRequest,
} from './daily-bonus-admin-auth';
import { unauthorizedError, unavailableError } from './daily-bonus-admin.errors';

interface DailyBonusAdminRequest {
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
 * 全 Admin Daily Bonus エンドポイント共通のサービス認証ガード。
 * シークレット (HERTA_POINTS_SECRET) が API プロセスへ未配線の場合は
 * 全リクエストを 503 で拒否する (fail-closed)。署名方式は points
 * 経路 (dailyServiceFetch) と同一で、method は POST 固定文字列を
 * 署名対象に含むため、GET ではこのガードを通らない。
 */
@Injectable()
export class DailyBonusAdminGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<DailyBonusAdminRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    const body =
      request.rawBody?.toString('utf8') ??
      (request.body === undefined ? '' : JSON.stringify(request.body));

    const configured: string | undefined = this.configService.get(DAILY_BONUS_ADMIN_SECRET_ENV);
    const result = verifyDailyBonusAdminRequest({
      secret: configured,
      path,
      timestamp: headerValue(request.headers['x-ivrm-timestamp']),
      eventId: headerValue(request.headers['x-ivrm-event-id']),
      signature: headerValue(request.headers['x-ivrm-signature']),
      body,
    });

    if (result === 'unavailable') throw unavailableError();
    if (result === 'unauthorized') throw unauthorizedError();
    return true;
  }
}
