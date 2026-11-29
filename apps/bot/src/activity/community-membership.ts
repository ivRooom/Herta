import type { PrismaClient } from '@herta/db';

/** 日次フル同期の間隔(U-L4: イベント駆動+起動時+日次、#1091)。 */
export const COMMUNITY_MEMBERSHIP_SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface CommunityGuildMemberSnapshotEntry {
  userId: string;
  joinedAt: Date | null;
}

/**
 * guild参加イベント(GuildMemberAdd)での在籍スナップショット更新。
 * フル同期の完了記録(community_guild_membership_syncs)には触れない。
 * 記録だけでは「同期済み」にならないことが、スナップショット未構築の
 * guild で除外を適用しないfail-softの前提になる(#1091)。
 */
export async function recordCommunityGuildMemberJoined(
  prisma: PrismaClient,
  guildId: string,
  userId: string,
  joinedAt: Date | null,
): Promise<void> {
  await prisma.communityGuildMember.upsert({
    where: { guildId_userId: { guildId, userId } },
    create: { guildId, userId, joinedAt },
    update: { joinedAt },
  });
}

/**
 * guild脱退イベント(GuildMemberRemove)での在籍スナップショット更新。
 * 蓄積データ(日次集計)は消さず、スナップショットからだけ外す。再参加
 * すれば recordCommunityGuildMemberJoined / フル同期で自動的に戻る。
 * フル同期の完了記録には触れない(上の理由と同じ)。
 */
export async function recordCommunityGuildMemberLeft(
  prisma: PrismaClient,
  guildId: string,
  userId: string,
): Promise<void> {
  await prisma.communityGuildMember.deleteMany({ where: { guildId, userId } });
}

/**
 * フル同期: guildの現在メンバーでスナップショットを全量置換し、完了
 * 記録(lastFullSyncAt)を更新する。この関数だけが完了記録を書く。
 * 置換はトランザクション内で行い、途中失敗で「空のスナップショット+
 * 同期済み」にはならない。guild規模は小さい(数十人)ため全量置換で
 * 十分で、イベント取りこぼしも次回同期で自己回復する。
 */
export async function replaceCommunityGuildMembershipSnapshot(
  prisma: PrismaClient,
  guildId: string,
  members: readonly CommunityGuildMemberSnapshotEntry[],
  syncedAt = new Date(),
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.communityGuildMember.deleteMany({ where: { guildId } });
    if (members.length > 0) {
      await tx.communityGuildMember.createMany({
        data: members.map((member) => ({
          guildId,
          userId: member.userId,
          joinedAt: member.joinedAt,
        })),
      });
    }
    await tx.communityGuildMembershipSync.upsert({
      where: { guildId },
      create: { guildId, lastFullSyncAt: syncedAt },
      update: { lastFullSyncAt: syncedAt },
    });
  });
}
