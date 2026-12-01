-- Community member Discord profiles (#1111): the bot keeps a Discord
-- profile snapshot per guild member (GuildMemberAdd/Update/Remove
-- event upserts plus bulk upserts riding the membership full syncs
-- on startup and daily) so the community-game-stats read API can
-- supply display names and avatars as the contract v10
-- memberProfiles section for members who are not registered on
-- the portal.
--
-- Unlike community_guild_members this snapshot is NOT deleted when
-- a member leaves: the last known profile stays available for
-- historical rankings and for the member's return, which is why it
-- is a separate table from the membership snapshot.
--
-- Non-destructive: one new table, no existing table is touched.

-- CreateTable
CREATE TABLE "community_member_profiles" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "discord_username" TEXT,
    "discord_global_name" TEXT,
    "guild_nickname" TEXT,
    "discord_avatar_hash" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "community_member_profiles_pkey" PRIMARY KEY ("guild_id","user_id")
);

-- CreateIndex
CREATE INDEX "community_member_profiles_guild_id_idx" ON "community_member_profiles"("guild_id");
