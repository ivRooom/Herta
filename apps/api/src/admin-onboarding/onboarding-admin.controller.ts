import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { OnboardingAdminGuard } from './onboarding-admin.guard';
import {
  OnboardingAdminService,
  type TestSendInput,
  type UpdateWelcomeConfigInput,
} from './onboarding-admin.service';

/**
 * ivrm-web Admin 向け Onboarding (ウェルカム設定) API (契約:
 * ADMIN-CONTRACT / Herta #1250)。正本は guild_plugins.config の
 * Onboarding config のままで、この API は編集面にすぎない。
 */
@Controller('admin/onboarding')
@UseGuards(OnboardingAdminGuard)
export class OnboardingAdminController {
  constructor(private readonly service: OnboardingAdminService) {}

  @Get('guilds/:guildId/config')
  config(@Param('guildId') guildId: string) {
    return this.service.getConfig(guildId);
  }

  /** 対象キーだけを検証付きで更新し、対象外キーは保持する。監査ログに残る */
  @Put('guilds/:guildId/config')
  updateConfig(@Param('guildId') guildId: string, @Body() body: UpdateWelcomeConfigInput) {
    return this.service.updateConfig(guildId, body ?? {});
  }

  /** チャンネル picker 用: Bot が閲覧・投稿できるテキストチャンネル一覧 */
  @Get('guilds/:guildId/channels')
  channels(@Param('guildId') guildId: string) {
    return this.service.listChannels(guildId);
  }

  /** 現在の設定でテスト送信する (本文先頭に【テスト送信】が付く)。監査ログに残る */
  @Post('guilds/:guildId/test-send')
  testSend(@Param('guildId') guildId: string, @Body() body: TestSendInput) {
    return this.service.testSend(guildId, body ?? {});
  }
}
