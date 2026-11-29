-- Community guild membership snapshots (#1091): the bot keeps a current
-- member snapshot per guild (GuildMemberAdd/Remove events plus full
-- re-syncs on startup and daily) so the community-game-stats read API can
-- exclude members who left the guild from its rankings in SQL. Leaving
-- only hides the member while they are out — accumulated daily rows are
-- NOT deleted, and rejoining restores the display automatically.
--
-- community_guild_membership_syncs records full-sync completion per
-- guild and is written ONLY by full syncs, never by event updates. The
-- read API applies the leaver exclusion only to guilds that have a sync
-- row, so a guild whose snapshot was never built can never have every
-- member misclassified as a leaver (fail-soft).
--
-- Non-destructive: two new tables, no existing table is touched.

-- CreateTable
CREATE TABLE "community_guild_members" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "joined_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "community_guild_members_pkey" PRIMARY KEY ("guild_id","user_id")
);

-- CreateIndex
CREATE INDEX "community_guild_members_guild_id_idx" ON "community_guild_members"("guild_id");

-- CreateTable
CREATE TABLE "community_guild_membership_syncs" (
    "guild_id" TEXT NOT NULL,
    "last_full_sync_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "community_guild_membership_syncs_pkey" PRIMARY KEY ("guild_id")
);
