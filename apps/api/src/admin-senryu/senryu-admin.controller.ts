import { Body, Controller, Delete, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { SenryuAdminGuard } from './senryu-admin.guard';
import {
  SenryuAdminService,
  type ActorInput,
  type AddExclusionWordInput,
  type AddSeasonWordInput,
  type ChangeSeasonInput,
  type DetectionListQuery,
  type RuleChangeListQuery,
  type UpdateReviewInput,
} from './senryu-admin.service';

/**
 * ivrm-web Admin 向け 川柳 Admin 連携 API (Herta #1285、S7c は
 * ivrm-web #3456)。検出履歴の読み取り投影と、分類タグ・季語・
 * 除外語の書き込み (3種に限定) を提供する。検出本文 (sourceText)
 * は Admin 限定面でのみ表示する前提で一覧・詳細に含める
 * (公開面には出さない)。認証は HMAC 署名 (senryu-admin-auth.ts)、
 * 契約の全文は senryu-admin.service.ts の冒頭コメントと PR を参照。
 */
@Controller('admin/senryu')
@UseGuards(SenryuAdminGuard)
export class SenryuAdminController {
  constructor(private readonly service: SenryuAdminService) {}

  // ---- 検出履歴 (Guild 単位) ----

  @Get('guilds/:guildId/detections')
  detections(@Param('guildId') guildId: string, @Query() query: DetectionListQuery) {
    return this.service.listDetections(guildId, query);
  }

  @Get('guilds/:guildId/detections/:sourceMessageId')
  detection(@Param('guildId') guildId: string, @Param('sourceMessageId') sourceMessageId: string) {
    return this.service.getDetection(guildId, sourceMessageId);
  }

  @Get('guilds/:guildId/review-summary')
  reviewSummary(@Param('guildId') guildId: string) {
    return this.service.getReviewSummary(guildId);
  }

  @Put('guilds/:guildId/detections/:sourceMessageId/review')
  updateReview(
    @Param('guildId') guildId: string,
    @Param('sourceMessageId') sourceMessageId: string,
    @Body() body: UpdateReviewInput,
  ) {
    return this.service.updateReview(guildId, sourceMessageId, body ?? {});
  }

  // ---- 季語・除外語 (全 Guild 共通のグローバルリスト) ----

  @Get('season-words')
  seasonWords() {
    return this.service.listSeasonWords();
  }

  @Post('season-words')
  addSeasonWord(@Body() body: AddSeasonWordInput) {
    return this.service.addSeasonWord(body ?? {});
  }

  @Put('season-words/:word/season')
  changeSeasonWordSeason(@Param('word') word: string, @Body() body: ChangeSeasonInput) {
    return this.service.changeSeasonWordSeason(word, body ?? {});
  }

  @Delete('season-words/:word')
  removeSeasonWord(@Param('word') word: string, @Body() body: ActorInput) {
    return this.service.removeSeasonWord(word, body ?? {});
  }

  @Get('exclusion-words')
  exclusionWords() {
    return this.service.listExclusionWords();
  }

  @Post('exclusion-words')
  addExclusionWord(@Body() body: AddExclusionWordInput) {
    return this.service.addExclusionWord(body ?? {});
  }

  @Delete('exclusion-words/:word')
  removeExclusionWord(@Param('word') word: string, @Body() body: ActorInput) {
    return this.service.removeExclusionWord(word, body ?? {});
  }

  // ---- 変更履歴 ----

  @Get('rule-changes')
  ruleChanges(@Query() query: RuleChangeListQuery) {
    return this.service.listRuleChanges(query);
  }
}
