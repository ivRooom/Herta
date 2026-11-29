import type { PrismaClient } from '@herta/db';
import { describe, expect, it } from 'vitest';
import {
  recordCommunityGuildMemberJoined,
  recordCommunityGuildMemberLeft,
  replaceCommunityGuildMembershipSnapshot,
} from './community-membership.js';

interface MemberRow {
  guildId: string;
  userId: string;
  joinedAt: Date | null;
}

interface SyncRow {
  guildId: string;
  lastFullSyncAt: Date;
}

/**
 * community_guild_members / community_guild_membership_syncs だけを再現
 * する最小のインメモリPrisma。$transactionは開始時点の状態を保持し、
 * コールバックが投げたら復元する(全量置換の原子性を検証するため)。
 */
function createFakePrisma(hooks: { failCreateMany?: boolean } = {}) {
  const members = new Map<string, MemberRow>();
  const syncs = new Map<string, SyncRow>();
  const key = (guildId: string, userId: string) => `${guildId}:${userId}`;

  const prisma = {
    communityGuildMember: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
        create: MemberRow;
        update: { joinedAt: Date | null };
      }) => {
        const k = key(where.guildId_userId.guildId, where.guildId_userId.userId);
        const existing = members.get(k);
        if (existing) {
          existing.joinedAt = update.joinedAt;
          return existing;
        }
        members.set(k, { ...create });
        return create;
      },
      deleteMany: async ({ where }: { where: { guildId: string; userId?: string } }) => {
        let count = 0;
        for (const [k, row] of members) {
          if (row.guildId !== where.guildId) continue;
          if (where.userId !== undefined && row.userId !== where.userId) continue;
          members.delete(k);
          count += 1;
        }
        return { count };
      },
      createMany: async ({ data }: { data: MemberRow[] }) => {
        if (hooks.failCreateMany) throw new Error('CreateManyFailed');
        for (const row of data) members.set(key(row.guildId, row.userId), { ...row });
        return { count: data.length };
      },
    },
    communityGuildMembershipSync: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId: string };
        create: SyncRow;
        update: { lastFullSyncAt: Date };
      }) => {
        const existing = syncs.get(where.guildId);
        if (existing) {
          existing.lastFullSyncAt = update.lastFullSyncAt;
          return existing;
        }
        syncs.set(where.guildId, { ...create });
        return create;
      },
    },
    $transaction: async (callback: (tx: unknown) => Promise<void>) => {
      const membersBackup = new Map(members);
      const syncsBackup = new Map(syncs);
      try {
        await callback(prisma);
      } catch (error) {
        members.clear();
        for (const [k, v] of membersBackup) members.set(k, v);
        syncs.clear();
        for (const [k, v] of syncsBackup) syncs.set(k, v);
        throw error;
      }
    },
  };

  return { prisma: prisma as unknown as PrismaClient, members, syncs };
}

const GUILD = '100000000000000001';
const USER_A = '200000000000000001';
const USER_B = '200000000000000002';
const USER_C = '200000000000000003';

describe('recordCommunityGuildMemberJoined / Left', () => {
  it('参加でスナップショットへ入り、再参加でjoinedAtが更新される', async () => {
    const { prisma, members } = createFakePrisma();
    const first = new Date('2026-11-01T00:00:00Z');
    const second = new Date('2026-11-20T00:00:00Z');
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, first);
    expect(members.get(`${GUILD}:${USER_A}`)?.joinedAt).toEqual(first);
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, second);
    expect(members.size).toBe(1);
    expect(members.get(`${GUILD}:${USER_A}`)?.joinedAt).toEqual(second);
  });

  it('脱退でスナップショットからだけ外れ、未登録ユーザーの脱退は無害', async () => {
    const { prisma, members } = createFakePrisma();
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, null);
    await recordCommunityGuildMemberLeft(prisma, GUILD, USER_A);
    expect(members.size).toBe(0);
    await recordCommunityGuildMemberLeft(prisma, GUILD, USER_B);
    expect(members.size).toBe(0);
  });

  it('イベント駆動の更新はフル同期の完了記録を作らない(fail-softの前提)', async () => {
    const { prisma, syncs } = createFakePrisma();
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, null);
    await recordCommunityGuildMemberLeft(prisma, GUILD, USER_A);
    expect(syncs.size).toBe(0);
  });
});

describe('replaceCommunityGuildMembershipSnapshot', () => {
  it('現在メンバーで全量置換され、完了記録が更新される', async () => {
    const { prisma, members, syncs } = createFakePrisma();
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, null);
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_B, null);
    const syncedAt = new Date('2026-11-29T00:00:00Z');
    await replaceCommunityGuildMembershipSnapshot(
      prisma,
      GUILD,
      [
        { userId: USER_B, joinedAt: null },
        { userId: USER_C, joinedAt: new Date('2026-11-28T00:00:00Z') },
      ],
      syncedAt,
    );
    expect([...members.keys()].sort()).toEqual([`${GUILD}:${USER_B}`, `${GUILD}:${USER_C}`]);
    expect(syncs.get(GUILD)?.lastFullSyncAt).toEqual(syncedAt);
  });

  it('全員が脱退したguildは空のスナップショット+完了記録になる', async () => {
    const { prisma, members, syncs } = createFakePrisma();
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, null);
    await replaceCommunityGuildMembershipSnapshot(prisma, GUILD, [], new Date());
    expect(members.size).toBe(0);
    expect(syncs.has(GUILD)).toBe(true);
  });

  it('置換の途中で失敗したら旧スナップショットと完了記録は変わらない', async () => {
    const { prisma, members, syncs } = createFakePrisma({ failCreateMany: true });
    await recordCommunityGuildMemberJoined(prisma, GUILD, USER_A, null);
    await expect(
      replaceCommunityGuildMembershipSnapshot(prisma, GUILD, [{ userId: USER_B, joinedAt: null }]),
    ).rejects.toThrow('CreateManyFailed');
    expect([...members.keys()]).toEqual([`${GUILD}:${USER_A}`]);
    expect(syncs.size).toBe(0);
  });

  it('他guildのスナップショットには影響しない', async () => {
    const { prisma, members } = createFakePrisma();
    const other = '100000000000000002';
    await recordCommunityGuildMemberJoined(prisma, other, USER_A, null);
    await replaceCommunityGuildMembershipSnapshot(prisma, GUILD, [
      { userId: USER_B, joinedAt: null },
    ]);
    expect(members.get(`${other}:${USER_A}`)).toBeDefined();
    expect(members.get(`${GUILD}:${USER_B}`)).toBeDefined();
  });
});
