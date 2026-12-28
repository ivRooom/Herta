import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SENRYU_RANKING_SECRET_ENV, verifySenryuRankingRequest } from './senryu-ranking-auth';
import { unauthorizedError, unavailableError } from './senryu-ranking.errors';

interface SenryuRankingRequest {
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
 * 川柳ランキング投影エンドポイントのサービス認証ガード。
 * シークレット未設定・短すぎる場合は全リクエストを 503 で拒否する
 * (fail-closed、Admin 連携・スマホチャット中継と同型)。これが本
 * モジュールの機能フラグを兼ねる: env を設定するまで投影は一切
 * 有効化されない。
 */
@Injectable()
export class SenryuRankingGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<SenryuRankingRequest>();
    const path = (request.originalUrl ?? request.url).split('?')[0] ?? '';
    // GET は body 無しが契約 (署名対象は空文字列)。body-parser は
    // bodyless でも request.body に {} を入れるため、GET では rawBody
    // が無い限り常に空文字列として検証する (moderation guard と同型)。
    const body =
      request.rawBody?.toString('utf8') ??
      (request.method === 'GET' || request.body === undefined ? '' : JSON.stringify(request.body));

    const configured: string | undefined = this.configService.get(SENRYU_RANKING_SECRET_ENV);
    const result = verifySenryuRankingRequest({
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
