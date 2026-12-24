import { Module } from '@nestjs/common';
import { getPrismaClient } from '@herta/db';
import { ExternalGameSessionsController } from './external-game-sessions.controller';
import { ExternalGameSessionsGuard } from './external-game-sessions.guard';
import {
  EXTERNAL_GAME_SESSIONS_PRISMA,
  ExternalGameSessionsService,
  type ExternalGameSessionsPrismaClient,
} from './external-game-sessions.service';

@Module({
  controllers: [ExternalGameSessionsController],
  providers: [
    ExternalGameSessionsGuard,
    {
      // @herta/db の PrismaClient は communityExternalGameSession /
      // communityGameActivityDaily / communityGameActivityHourlyDaily の
      // delegate と $transaction / $queryRawUnsafe を備える
      provide: EXTERNAL_GAME_SESSIONS_PRISMA,
      useFactory: (): ExternalGameSessionsPrismaClient =>
        getPrismaClient() as unknown as ExternalGameSessionsPrismaClient,
    },
    {
      provide: ExternalGameSessionsService,
      useFactory: (prisma: ExternalGameSessionsPrismaClient) =>
        new ExternalGameSessionsService(prisma),
      inject: [EXTERNAL_GAME_SESSIONS_PRISMA],
    },
  ],
})
export class ExternalGameSessionsModule {}
