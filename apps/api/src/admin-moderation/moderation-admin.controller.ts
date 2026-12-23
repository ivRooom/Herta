import {
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ModerationAdminGuard } from './moderation-admin.guard';
import {
  ModerationAdminService,
  type CaseListQuery,
  type DetectionListQuery,
  type UpdateKeywordsInput,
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

  /** S2 (#1240) 未マージのため契約のみ。登録簿が無いことを明示する */
  @Get('guilds/:guildId/spam-image-hashes')
  async spamImageHashes(@Param('guildId') guildId: string) {
    await this.service.assertGuildExists(guildId);
    return { status: 'unavailable', reason: 's2_not_merged', items: [] as never[] };
  }

  /** S3 (#1241) 未マージのため契約のみ。違反者リストが無いことを明示する */
  @Get('guilds/:guildId/violators')
  async violators(@Param('guildId') guildId: string) {
    await this.service.assertGuildExists(guildId);
    return { status: 'unavailable', reason: 's3_not_merged', items: [] as never[] };
  }

  /** S3 (#1241) 未マージのため契約のみ */
  @Put('guilds/:guildId/config/score')
  async updateScore(@Param('guildId') guildId: string) {
    await this.service.assertGuildExists(guildId);
    throw new HttpException(
      { status: 'unavailable', reason: 's3_not_merged' },
      HttpStatus.NOT_IMPLEMENTED,
    );
  }
}
