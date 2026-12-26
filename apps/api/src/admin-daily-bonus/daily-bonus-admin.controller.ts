import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { DailyBonusAdminGuard } from './daily-bonus-admin.guard';
import {
  DailyBonusAdminService,
  type DailyBonusChannelsInput,
  type DailyBonusTestSendInput,
} from './daily-bonus-admin.service';

/**
 * ivrm-web Admin 向け Daily Bonus (ログインボーナスカード)
 * テスト送信 API (Herta #1273)。設定の正本は ivrm-web 側にあり、
 * この API はチャンネル一覧の取得とテスト送信の実行だけを担う。
 * 認証は points 経路と同一の HMAC (HERTA_POINTS_SECRET)。
 */
@Controller('admin/daily-bonus')
@UseGuards(DailyBonusAdminGuard)
export class DailyBonusAdminController {
  constructor(private readonly service: DailyBonusAdminService) {}

  /** チャンネル picker 用: Bot が閲覧・投稿できるテキストチャンネル一覧 */
  @Post('guilds/:guildId/channels')
  channels(@Param('guildId') guildId: string, @Body() body: DailyBonusChannelsInput) {
    return this.service.listChannels(guildId, body ?? {});
  }

  /** 合成データのボーナスカードを指定チャンネルへテスト送信する。監査ログに残る */
  @Post('guilds/:guildId/test-send')
  testSend(@Param('guildId') guildId: string, @Body() body: DailyBonusTestSendInput) {
    return this.service.testSend(guildId, body ?? {});
  }
}
