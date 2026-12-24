import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { ModerationAdminGuard } from './moderation-admin.guard';
import {
  ModerationAdminService,
  type CaseListQuery,
  type DetectionListQuery,
  type SpamImageHashListQuery,
  type UpdateKeywordsInput,
  type UpdateScoreConfigInput,
  type ViolatorListQuery,
} from './moderation-admin.service';

/**
 * ivrm-web Admin 向け Moderation API (契約: S4 CONTRACT)。
 * 応答にはメッセージ本文に相当するフィールドを一切含めない
 * (検知レコードは元々本文を保持していない)。
 */
@Controller('admin/moderation')
@UseGuards(ModerationAdminGuard)
export class ModerationAdminController {
  constructor(private readonly service: ModerationAdminService) {}

  @Get('guilds/:guildId/overview')
  overview(@Param('guildId') guildId: string) {
    return this.service.getOverview(guildId);
  }

  @Get('guilds/:guildId/detections')
  detections(@Param('guildId') guildId: string, @Query() query: DetectionListQuery) {
    return this.service.listDetections(guildId, query);
  }

  @Get('guilds/:guildId/cases')
  cases(@Param('guildId') guildId: string, @Query() query: CaseListQuery) {
    return this.service.listCases(guildId, query);
  }

  @Get('guilds/:guildId/config')
  config(@Param('guildId') guildId: string) {
    return this.service.getConfig(guildId);
  }

  @Put('guilds/:guildId/config/keywords')
  updateKeywords(@Param('guildId') guildId: string, @Body() body: UpdateKeywordsInput) {
    return this.service.updateKeywords(guildId, body ?? {});
  }

  /**
   * S2 スパム画像ハッシュ登録簿の一覧。返すのはハッシュ値と登録メタ情報のみで、
   * 画像本体は登録簿にも応答にも存在しない
   */
  @Get('guilds/:guildId/spam-image-hashes')
  spamImageHashes(@Param('guildId') guildId: string, @Query() query: SpamImageHashListQuery) {
    return this.service.listSpamImageHashes(guildId, query);
  }

  /** S3 違反点数台帳から集計した違反者リスト (現在値降順) */
  @Get('guilds/:guildId/violators')
  violators(@Param('guildId') guildId: string, @Query() query: ViolatorListQuery) {
    return this.service.listViolators(guildId, query);
  }

  /** S3 違反点数設定 (配点・減衰・閾値・有効化) の更新。監査ログに残る */
  @Put('guilds/:guildId/config/score')
  updateScore(@Param('guildId') guildId: string, @Body() body: UpdateScoreConfigInput) {
    return this.service.updateScoreConfig(guildId, body ?? {});
  }
}
