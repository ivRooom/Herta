import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { PhoneChatRelayGuard } from './phone-chat-relay.guard';
import { PhoneChatRelayService } from './phone-chat-relay.service';

/**
 * MC サーバー (ivrm-phone-mod) 専用の中継 API (Herta #1291、契約は
 * 設計 CHAT-B-DESIGN §1.2 と共有)。
 * GET /api/v1/phone-chat/messages?limit=50&after=<messageId>
 * 認証は HMAC 署名 (phone-chat-relay-auth.ts)。対象 guild / thread は
 * リクエストで受け取らずモジュール設定で固定する (スコープロック)。
 * 応答は { threadId, fetchedAt, messages } (古い順、最大 50 件)。
 */
@Controller('phone-chat')
@UseGuards(PhoneChatRelayGuard)
export class PhoneChatRelayController {
  constructor(private readonly service: PhoneChatRelayService) {}

  @Get('messages')
  getMessages(@Query('limit') limit?: string, @Query('after') after?: string) {
    return this.service.getMessages({ limit, after });
  }
}
