import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getPrismaClient } from '@herta/db';
import {
  BOT_HEALTH_URL_ENV,
  BOT_INTERNAL_API_SECRET_ENV,
  FetchDailyBonusBotGateway,
  type DailyBonusBotGateway,
} from './daily-bonus-bot-gateway';
import { DailyBonusAdminController } from './daily-bonus-admin.controller';
import { DailyBonusAdminGuard } from './daily-bonus-admin.guard';
import {
  DAILY_BONUS_ADMIN_PRISMA,
  DAILY_BONUS_BOT_GATEWAY,
  DailyBonusAdminService,
  type DailyBonusAdminPrismaClient,
} from './daily-bonus-admin.service';

@Module({
  controllers: [DailyBonusAdminController],
  providers: [
    DailyBonusAdminGuard,
    {
      provide: DAILY_BONUS_ADMIN_PRISMA,
      useFactory: (): DailyBonusAdminPrismaClient =>
        getPrismaClient() as unknown as DailyBonusAdminPrismaClient,
    },
    {
      provide: DAILY_BONUS_BOT_GATEWAY,
      useFactory: (configService: ConfigService): DailyBonusBotGateway =>
        new FetchDailyBonusBotGateway({
          baseUrl: configService.get<string>(BOT_HEALTH_URL_ENV),
          secret: configService.get<string>(BOT_INTERNAL_API_SECRET_ENV),
        }),
      inject: [ConfigService],
    },
    {
      provide: DailyBonusAdminService,
      useFactory: (prisma: DailyBonusAdminPrismaClient, botGateway: DailyBonusBotGateway) =>
        new DailyBonusAdminService(prisma, botGateway),
      inject: [DAILY_BONUS_ADMIN_PRISMA, DAILY_BONUS_BOT_GATEWAY],
    },
  ],
})
export class DailyBonusAdminModule {}
