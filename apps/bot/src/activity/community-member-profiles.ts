import type { PrismaClient } from '@herta/db';

export interface CommunityMemberProfileSnapshotEntry {
  userId: string;
  username: string | null;
  globalName: string | null;
  nickname: string | null;
  avatarHash: string | null;
}

/**
 * Discordプロフィールスナップショット(community_member_profiles)
 * へのupsert。在籍スナップショット(community_guild_members)と違い、
 * 脱退では削除しない: イベントの最終既知情報を残し、脱退者の過去
 * ランキング表示や再参加時の表示に使う(#1111)。read APIは契約v10の
 * memberProfilesとしてこのスナップショットだけを引く。
 */
export async function upsertCommunityMemberProfile(
  prisma: PrismaClient,
  guildId: string,
  profile: CommunityMemberProfileSnapshotEntry,
): Promise<void> {
  await prisma.communityMemberProfile.upsert({
    where: { guildId_userId: { guildId, userId: profile.userId } },
    create: {
      guildId,
      userId: profile.userId,
      discordUsername: profile.username,
      discordGlobalName: profile.globalName,
      guildNickname: profile.nickname,
      discordAvatarHash: profile.avatarHash,
    },
    update: {
      discordUsername: profile.username,
      discordGlobalName: profile.globalName,
      guildNickname: profile.nickname,
      discordAvatarHash: profile.avatarHash,
    },
  });
}

/**
 * フル同期(ClientReady・日次、在籍同期と同タイミング)での一括
 * upsert。全量置換はしない: 同期時点でguildにいないメンバーの
 * プロフィールも残すのがこのテーブルの前提(脱退で消さない)。
 * 1件の失敗で残りを止めないよう、失敗は集約して呼び出し側の
 * ログに委ねる(ここでは投げない)。
 */
export async function upsertCommunityMemberProfiles(
  prisma: PrismaClient,
  guildId: string,
  profiles: readonly CommunityMemberProfileSnapshotEntry[],
): Promise<{ failedUserIds: string[] }> {
  const failedUserIds: string[] = [];
  for (const profile of profiles) {
    try {
      await upsertCommunityMemberProfile(prisma, guildId, profile);
    } catch {
      failedUserIds.push(profile.userId);
    }
  }
  return { failedUserIds };
}
