-- Community game activity by JST hour of day (#1139): the hourly
-- sibling of community_game_activity_daily. finishGameSession has
-- always split a finished session at JST date boundaries only, so
-- the within-day distribution was discarded and past play can
-- never be reconstructed by hour. The bot now also splits at JST
-- hour boundaries and accumulates into this table in the same
-- transaction, which is what the community-game-stats read API
-- contract v11 hourSeconds section is supplied from.
--
-- Same sparse design as the daily table: a row exists only for a
-- (guild, user, game, date, hour) that actually saw play, and the
-- per-date totals always agree with community_game_activity_daily.
--
-- Non-destructive: one new table, no existing table is touched.

-- CreateTable
CREATE TABLE "community_game_activity_hourly_daily" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "activity_name" VARCHAR(128) NOT NULL,
    "application_id" TEXT NOT NULL DEFAULT '',
    "activity_date" DATE NOT NULL,
    "hour" SMALLINT NOT NULL,
    "value" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "community_game_activity_hourly_daily_pkey" PRIMARY KEY ("guild_id","user_id","activity_name","application_id","activity_date","hour")
);

-- CreateIndex
CREATE INDEX "community_game_activity_hourly_daily_guild_id_user_id_activity_date_idx" ON "community_game_activity_hourly_daily"("guild_id", "user_id", "activity_date");
