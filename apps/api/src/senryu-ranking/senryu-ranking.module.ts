import { Module } from '@nestjs/common';
import { getPrismaClient } from '@herta/db';
import { SenryuRankingController } from './senryu-ranking.controller';
import { SenryuRankingGuard } from './senryu-ranking.guard';
import {
  SENRYU_RANKING_PRISMA,
  SenryuRankingService,
  type SenryuRankingPrismaClient,
} from './senryu-ranking.service';

@Module({
  controllers: [SenryuRankingController],
  providers: [
    SenryuRankingGuard,
    {
      provide: SENRYU_RANKING_PRISMA,
      useFactory: (): SenryuRankingPrismaClient =>
        getPrismaClient() as unknown as SenryuRankingPrismaClient,
    },
    {
      provide: SenryuRankingService,
      useFactory: (prisma: SenryuRankingPrismaClient) => new SenryuRankingService(prisma),
      inject: [SENRYU_RANKING_PRISMA],
    },
  ],
})
export class SenryuRankingModule {}
