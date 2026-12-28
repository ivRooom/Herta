import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ModerationAdminModule } from './admin-moderation/moderation-admin.module';
import { OnboardingAdminModule } from './admin-onboarding/onboarding-admin.module';
import { DailyBonusAdminModule } from './admin-daily-bonus/daily-bonus-admin.module';
import { ExternalGameSessionsModule } from './external-game-sessions/external-game-sessions.module';
import { PhoneChatRelayModule } from './phone-chat-relay/phone-chat-relay.module';
import { SenryuRankingModule } from './senryu-ranking/senryu-ranking.module';
import { SenryuAdminModule } from './admin-senryu/senryu-admin.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    HealthModule,
    ModerationAdminModule,
    OnboardingAdminModule,
    DailyBonusAdminModule,
    ExternalGameSessionsModule,
    PhoneChatRelayModule,
    SenryuRankingModule,
    SenryuAdminModule,
    // Rate limitはCloudflareからOriginまでの信頼済みProxy chainを構築してから有効化する。
    // Origin直アクセスを遮断する前にX-Forwarded-Forを信頼すると送信元を偽装でき、
    // 逆にremoteAddressだけを使うと全利用者がnginxの同一IPとして扱われる。
    // 以下のモジュールは Phase 1 以降で追加:
    // AuthModule,
    // GuildModule,
    // UserModule,
    // RbacModule,
    // AuditModule,
    // PluginModule,
    // RuleEngineModule,
    // PrismaModule,
    // RedisModule,
  ],
})
export class AppModule {}
