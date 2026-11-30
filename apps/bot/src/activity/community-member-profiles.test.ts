import type { PrismaClient } from '@herta/db';
import { describe, expect, it } from 'vitest';
import {
  upsertCommunityMemberProfile,
  upsertCommunityMemberProfiles,
  type CommunityMemberProfileSnapshotEntry,
} from './community-member-profiles.js';

interface ProfileRow {
  guildId: string;
  userId: string;
  discordUsername: string | null;
  discordGlobalName: string | null;
  guildNickname: string | null;
  discordAvatarHash: string | null;
}

/**
 * community_member_profiles だけを再現する最小のインメモリPrisma。
 */
function createFakePrisma(hooks: { failUserIds?: ReadonlySet<string> } = {}) {
  const profiles = new Map<string, ProfileRow>();
  const key = (guildId: string, userId: string) => `${guildId}:${userId}`;
  const prisma = {
    communityMemberProfile: {
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { guildId_userId: { guildId: string; userId: string } };
        create: ProfileRow;
        update: Omit<ProfileRow, 'guildId' | 'userId'>;
      }) => {
        if (hooks.failUserIds?.has(where.guildId_userId.userId)) throw new Error('UpsertFailed');
        const k = key(where.guildId_userId.guildId, where.guildId_userId.userId);
        const existing = profiles.get(k);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        profiles.set(k, { ...create });
        return create;
      },
    },
  };
  return { prisma: prisma as unknown as PrismaClient, profiles };
}

const GUILD = '100000000000000001';
const USER_A = '200000000000000001';
const USER_B = '200000000000000002';

const entry = (
  userId: string,
  rest: Partial<CommunityMemberProfileSnapshotEntry> = {},
): CommunityMemberProfileSnapshotEntry => ({
  userId,
  username: 'user_a',
  globalName: 'User A',
  nickname: null,
  avatarHash: 'hash_a',
  ...rest,
});

describe('upsertCommunityMemberProfile', () => {
  it('新規プロフィールを保存し、再upsertで最新情報へ更新される', async () => {
    const { prisma, profiles } = createFakePrisma();
    await upsertCommunityMemberProfile(prisma, GUILD, entry(USER_A));
    expect(profiles.get(`${GUILD}:${USER_A}`)?.discordUsername).toBe('user_a');
    await upsertCommunityMemberProfile(
      prisma,
      GUILD,
      entry(USER_A, { nickname: 'ニック', avatarHash: null }),
    );
    expect(profiles.size).toBe(1);
    expect(profiles.get(`${GUILD}:${USER_A}`)?.guildNickname).toBe('ニック');
    expect(profiles.get(`${GUILD}:${USER_A}`)?.discordAvatarHash).toBeNull();
  });

  it('他guildのプロフィールには影響しない', async () => {
    const { prisma, profiles } = createFakePrisma();
    const other = '100000000000000002';
    await upsertCommunityMemberProfile(prisma, other, entry(USER_A));
    await upsertCommunityMemberProfile(prisma, GUILD, entry(USER_A, { nickname: '別名' }));
    expect(profiles.get(`${other}:${USER_A}`)?.guildNickname).toBeNull();
    expect(profiles.get(`${GUILD}:${USER_A}`)?.guildNickname).toBe('別名');
  });
});

describe('upsertCommunityMemberProfiles', () => {
  it('一括upsertで全員分が保存され、既存の脱退者プロフィールは消えない', async () => {
    const { prisma, profiles } = createFakePrisma();
    await upsertCommunityMemberProfile(prisma, GUILD, entry(USER_B, { username: 'left_user' }));
    const result = await upsertCommunityMemberProfiles(prisma, GUILD, [entry(USER_A)]);
    expect(result.failedUserIds).toEqual([]);
    expect(profiles.size).toBe(2);
    expect(profiles.get(`${GUILD}:${USER_B}`)?.discordUsername).toBe('left_user');
  });

  it('1件失敗しても残りは保存され、失敗したuserIdが返る', async () => {
    const { prisma, profiles } = createFakePrisma({ failUserIds: new Set([USER_A]) });
    const result = await upsertCommunityMemberProfiles(prisma, GUILD, [
      entry(USER_A),
      entry(USER_B),
    ]);
    expect(result.failedUserIds).toEqual([USER_A]);
    expect(profiles.has(`${GUILD}:${USER_B}`)).toBe(true);
  });
});
