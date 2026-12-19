-- Music plugin S3a (#1170): named playlists and play history.
--
-- music_playlists stores one row per (guild, owner, name). The track
-- list is a JSON snapshot of everything playback needs (encoded /
-- title / author / durationMs / uri) in queue order; saving the same
-- name twice is rejected by the unique index and by the bot.
-- music_play_history keeps one row per track start. The bot retains
-- only the newest 200 rows per guild and deletes older rows itself.
--
-- Non-destructive: two new tables, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
CREATE TABLE "music_playlists" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "tracks" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "music_playlists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "music_play_history" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "duration_ms" INTEGER,
    "uri" TEXT,
    "encoded" TEXT NOT NULL,
    "requester_id" TEXT NOT NULL,
    "played_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "music_play_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "music_playlists_guild_id_owner_id_updated_at_idx" ON "music_playlists"("guild_id", "owner_id", "updated_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "music_playlists_guild_id_owner_id_name_key" ON "music_playlists"("guild_id", "owner_id", "name");

-- CreateIndex
CREATE INDEX "music_play_history_guild_id_played_at_idx" ON "music_play_history"("guild_id", "played_at" DESC);
