import { Module } from '@nestjs/common';
import { getPrismaClient } from '@herta/db';
import { SenryuAdminController } from './senryu-admin.controller';
import { SenryuAdminGuard } from './senryu-admin.guard';
import {
  SENRYU_ADMIN_PRISMA,
  SENRYU_WORD_VALIDATOR,
  SenryuAdminService,
  type SenryuAdminPrismaClient,
} from './senryu-admin.service';
import { DefaultSenryuWordValidator, type SenryuWordValidator } from './senryu-word-validation';

@Module({
  controllers: [SenryuAdminController],
  providers: [
    SenryuAdminGuard,
    {
      provide: SENRYU_ADMIN_PRISMA,
      useFactory: (): SenryuAdminPrismaClient =>
        getPrismaClient() as unknown as SenryuAdminPrismaClient,
    },
    {
      provide: SENRYU_WORD_VALIDATOR,
      useFactory: (): SenryuWordValidator => new DefaultSenryuWordValidator(),
    },
    {
      provide: SenryuAdminService,
      useFactory: (prisma: SenryuAdminPrismaClient, wordValidator: SenryuWordValidator) =>
        new SenryuAdminService(prisma, wordValidator),
      inject: [SENRYU_ADMIN_PRISMA, SENRYU_WORD_VALIDATOR],
    },
  ],
})
export class SenryuAdminModule {}
