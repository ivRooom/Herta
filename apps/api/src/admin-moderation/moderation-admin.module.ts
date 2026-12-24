import { Module } from '@nestjs/common';
import { getPrismaClient } from '@herta/db';
import { ModerationAdminController } from './moderation-admin.controller';
import { ModerationAdminGuard } from './moderation-admin.guard';
import {
  MODERATION_ADMIN_PRISMA,
  ModerationAdminService,
  type ModerationAdminPrismaClient,
} from './moderation-admin.service';

@Module({
  controllers: [ModerationAdminController],
  providers: [
    ModerationAdminGuard,
    {
      // @herta/db の PrismaClient は $queryRawUnsafe / $transaction / auditLog を
      // moderation プラグインの ModerationPrismaClient と同じ形で備える
      provide: MODERATION_ADMIN_PRISMA,
      useFactory: (): ModerationAdminPrismaClient =>
        getPrismaClient() as unknown as ModerationAdminPrismaClient,
    },
    {
      provide: ModerationAdminService,
      useFactory: (prisma: ModerationAdminPrismaClient) => new ModerationAdminService(prisma),
      inject: [MODERATION_ADMIN_PRISMA],
    },
  ],
})
export class ModerationAdminModule {}
