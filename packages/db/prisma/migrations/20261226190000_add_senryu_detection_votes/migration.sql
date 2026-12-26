-- Senryu Detection plugin S5 (#1275): feedback votes on detection replies.
--
-- senryu_detections stores one row per detected message (guild_id,
-- source_message_id). It is the aggregation key for votes and the
-- record used later to review detection accuracy.
-- senryu_detection_votes stores one row per (guild_id,
-- source_message_id, voter_id): pressing the other button updates the
-- row (change), pressing the same button again deletes it (cancel).
-- vote is 'like' or 'meh'.
--
-- Non-destructive: two new tables, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
CREATE TABLE "senryu_detections" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "source_message_id" TEXT NOT NULL,
    "reply_message_id" TEXT,
    "source_author_id" TEXT NOT NULL,
    "source_text" TEXT NOT NULL,
    "verse_kind" VARCHAR(20) NOT NULL,
    "season_words" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "senryu_detections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "senryu_detection_votes" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "source_message_id" TEXT NOT NULL,
    "voter_id" TEXT NOT NULL,
    "vote" VARCHAR(10) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "senryu_detection_votes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "senryu_detections_guild_id_source_message_id_key" ON "senryu_detections"("guild_id", "source_message_id");

-- CreateIndex
CREATE INDEX "senryu_detections_guild_id_created_at_idx" ON "senryu_detections"("guild_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "senryu_detection_votes_guild_id_source_message_id_voter_id_key" ON "senryu_detection_votes"("guild_id", "source_message_id", "voter_id");

-- CreateIndex
CREATE INDEX "senryu_detection_votes_guild_id_source_message_id_idx" ON "senryu_detection_votes"("guild_id", "source_message_id");
