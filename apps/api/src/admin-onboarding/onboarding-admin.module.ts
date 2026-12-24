import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getPrismaClient } from '@herta/db';
import {
  BOT_HEALTH_URL_ENV,
  BOT_INTERNAL_API_SECRET_ENV,
  FetchOnboardingBotGateway,
  type OnboardingBotGateway,
} from './onboarding-bot-gateway';
import { OnboardingAdminController } from './onboarding-admin.controller';
import { OnboardingAdminGuard } from './onboarding-admin.guard';
import {
  ONBOARDING_ADMIN_PRISMA,
  ONBOARDING_BOT_GATEWAY,
  OnboardingAdminService,
  type OnboardingAdminPrismaClient,
} from './onboarding-admin.service';

@Module({
  controllers: [OnboardingAdminController],
  providers: [
    OnboardingAdminGuard,
    {
      // @herta/db の PrismaClient は $queryRawUnsafe / $transaction / auditLog を
      // moderation プラグインの ModerationPrismaClient と同じ形で備える
      provide: ONBOARDING_ADMIN_PRISMA,
      useFactory: (): OnboardingAdminPrismaClient =>
        getPrismaClient() as unknown as OnboardingAdminPrismaClient,
    },
    {
      provide: ONBOARDING_BOT_GATEWAY,
      useFactory: (configService: ConfigService): OnboardingBotGateway =>
        new FetchOnboardingBotGateway({
          baseUrl: configService.get<string>(BOT_HEALTH_URL_ENV),
          secret: configService.get<string>(BOT_INTERNAL_API_SECRET_ENV),
        }),
      inject: [ConfigService],
    },
    {
      provide: OnboardingAdminService,
      useFactory: (prisma: OnboardingAdminPrismaClient, botGateway: OnboardingBotGateway) =>
        new OnboardingAdminService(prisma, botGateway),
      inject: [ONBOARDING_ADMIN_PRISMA, ONBOARDING_BOT_GATEWAY],
    },
  ],
})
export class OnboardingAdminModule {}
