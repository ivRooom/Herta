import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BOT_HEALTH_URL_ENV,
  BOT_INTERNAL_API_SECRET_ENV,
  FetchPhoneChatBotGateway,
  type PhoneChatBotGateway,
} from './phone-chat-bot-gateway';
import { PhoneChatRelayController } from './phone-chat-relay.controller';
import { PhoneChatRelayGuard } from './phone-chat-relay.guard';
import {
  PHONE_CHAT_GUILD_ID_ENV,
  PHONE_CHAT_THREAD_ID_ENV,
  resolvePhoneChatTarget,
} from './phone-chat-relay-config';
import { PhoneChatRelayService } from './phone-chat-relay.service';

export const PHONE_CHAT_BOT_GATEWAY = 'PHONE_CHAT_BOT_GATEWAY';

@Module({
  controllers: [PhoneChatRelayController],
  providers: [
    PhoneChatRelayGuard,
    {
      provide: PHONE_CHAT_BOT_GATEWAY,
      useFactory: (configService: ConfigService): PhoneChatBotGateway =>
        new FetchPhoneChatBotGateway({
          baseUrl: configService.get<string>(BOT_HEALTH_URL_ENV),
          secret: configService.get<string>(BOT_INTERNAL_API_SECRET_ENV),
        }),
      inject: [ConfigService],
    },
    {
      provide: PhoneChatRelayService,
      useFactory: (configService: ConfigService, botGateway: PhoneChatBotGateway) =>
        new PhoneChatRelayService(
          botGateway,
          resolvePhoneChatTarget({
            guildId: configService.get<string>(PHONE_CHAT_GUILD_ID_ENV),
            threadId: configService.get<string>(PHONE_CHAT_THREAD_ID_ENV),
          }),
        ),
      inject: [ConfigService, PHONE_CHAT_BOT_GATEWAY],
    },
  ],
})
export class PhoneChatRelayModule {}
