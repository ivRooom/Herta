import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { SenryuRankingGuard } from './senryu-ranking.guard';
import { SenryuRankingService } from './senryu-ranking.service';

/**
 * 月次ハイライト (ivrm-web) 専用の川柳ランキング投影 API
 * (Herta #1282、契約は senryu-ranking.service.ts の冒頭コメントと
 * ivrm-web #3476)。Admin 管理系とはパス・シークレットを分離した
 * 読み取り専用エンドポイントで、published スナップショットだけを
 * 返す。認証は HMAC 署名 (senryu-ranking-auth.ts)。
 */
@Controller('senryu-ranking')
@UseGuards(SenryuRankingGuard)
export class SenryuRankingController {
  constructor(private readonly service: SenryuRankingService) {}

  /** その種別の最新 published スナップショット (periodType 省略時は monthly) */
  @Get('guilds/:guildId/snapshots/latest')
  latest(@Param('guildId') guildId: string, @Query('periodType') periodType?: string) {
    return this.service.getLatest(guildId, periodType);
  }

  /** 期間指定 (monthly: YYYY-MM、yearly: YYYY、いずれも JST) の published スナップショット */
  @Get('guilds/:guildId/snapshots/:periodType/:periodKey')
  byPeriod(
    @Param('guildId') guildId: string,
    @Param('periodType') periodType: string,
    @Param('periodKey') periodKey: string,
  ) {
    return this.service.getByPeriod(guildId, periodType, periodKey);
  }
}
