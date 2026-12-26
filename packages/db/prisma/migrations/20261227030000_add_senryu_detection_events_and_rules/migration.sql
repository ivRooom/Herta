-- Senryu Detection plugin S7a (#1284): detection lifecycle events and
-- DB-managed word rules.
--
-- senryu_detection_events is an append-only ledger for reply deletions
-- (via the delete button or observed through messageDelete) and vote
-- lifecycle (created / changed / removed). The current votes stay in
-- senryu_detection_votes; events are history only (no event sourcing).
-- senryu_detection_reviews holds admin classification tags (written by
-- the S7b admin API). senryu_season_words / senryu_exclusion_words /
-- senryu_rule_changes prepare the DB-managed season/exclusion word
-- lists (written by S7b, read by the Bot in S7a2); the built-in season
-- word list (75 words) is seeded below and stays the effective source
-- until S7a2 lands.
--
-- Non-destructive: five new tables, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
-- deletion_key is the idempotency key for deletion events: deletion
-- events carry 'deleted' and the unique index below enforces
-- "first deletion event per detection only" atomically at the DB
-- level. Vote events leave it NULL; NULLs never conflict in a
-- PostgreSQL unique index, so vote events stay append-only.
CREATE TABLE "senryu_detection_events" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "source_message_id" TEXT NOT NULL,
    "event_type" VARCHAR(30) NOT NULL,
    "actor_id" TEXT,
    "vote" VARCHAR(10),
    "previous_vote" VARCHAR(10),
    "deletion_key" VARCHAR(20),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "senryu_detection_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "senryu_detection_reviews" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "source_message_id" TEXT NOT NULL,
    "tag" VARCHAR(30) NOT NULL,
    "note" TEXT,
    "reviewer" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "senryu_detection_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "senryu_season_words" (
    "word" TEXT NOT NULL,
    "season" VARCHAR(10) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_by" TEXT,

    CONSTRAINT "senryu_season_words_pkey" PRIMARY KEY ("word")
);

-- CreateTable
CREATE TABLE "senryu_exclusion_words" (
    "word" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" TEXT,

    CONSTRAINT "senryu_exclusion_words_pkey" PRIMARY KEY ("word")
);

-- CreateTable
CREATE TABLE "senryu_rule_changes" (
    "id" TEXT NOT NULL,
    "target" VARCHAR(10) NOT NULL,
    "word" TEXT NOT NULL,
    "action" VARCHAR(15) NOT NULL,
    "previous_value" TEXT,
    "new_value" TEXT,
    "changed_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "senryu_rule_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "senryu_detection_events_guild_id_source_message_id_deletion_key_key" ON "senryu_detection_events"("guild_id", "source_message_id", "deletion_key");

-- CreateIndex
CREATE INDEX "senryu_detection_events_guild_id_source_message_id_created_at_idx" ON "senryu_detection_events"("guild_id", "source_message_id", "created_at");

-- CreateIndex
CREATE INDEX "senryu_detection_events_event_type_created_at_idx" ON "senryu_detection_events"("event_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "senryu_detection_reviews_guild_id_source_message_id_key" ON "senryu_detection_reviews"("guild_id", "source_message_id");

-- CreateIndex
CREATE INDEX "senryu_detection_reviews_tag_created_at_idx" ON "senryu_detection_reviews"("tag", "created_at");

-- CreateIndex
CREATE INDEX "senryu_rule_changes_target_word_created_at_idx" ON "senryu_rule_changes"("target", "word", "created_at");

-- Seed the built-in season word list (75 words) as the initial data of
-- senryu_season_words. Source of truth until S7a2: the built-in list in
-- plugins/senryu-detection/src/season-words.ts (same words/seasons).
INSERT INTO "senryu_season_words" ("word", "season", "updated_at") VALUES
    ('桜', 'spring', CURRENT_TIMESTAMP),
    ('梅', 'spring', CURRENT_TIMESTAMP),
    ('蛙', 'spring', CURRENT_TIMESTAMP),
    ('鶯', 'spring', CURRENT_TIMESTAMP),
    ('燕', 'spring', CURRENT_TIMESTAMP),
    ('蝶', 'spring', CURRENT_TIMESTAMP),
    ('霞', 'spring', CURRENT_TIMESTAMP),
    ('春風', 'spring', CURRENT_TIMESTAMP),
    ('花見', 'spring', CURRENT_TIMESTAMP),
    ('桃', 'spring', CURRENT_TIMESTAMP),
    ('山桜', 'spring', CURRENT_TIMESTAMP),
    ('春雨', 'spring', CURRENT_TIMESTAMP),
    ('花吹雪', 'spring', CURRENT_TIMESTAMP),
    ('菜種', 'spring', CURRENT_TIMESTAMP),
    ('土筆', 'spring', CURRENT_TIMESTAMP),
    ('蒲公英', 'spring', CURRENT_TIMESTAMP),
    ('蓬', 'spring', CURRENT_TIMESTAMP),
    ('蝉', 'summer', CURRENT_TIMESTAMP),
    ('蛍', 'summer', CURRENT_TIMESTAMP),
    ('向日葵', 'summer', CURRENT_TIMESTAMP),
    ('紫陽花', 'summer', CURRENT_TIMESTAMP),
    ('梅雨', 'summer', CURRENT_TIMESTAMP),
    ('夕立', 'summer', CURRENT_TIMESTAMP),
    ('風鈴', 'summer', CURRENT_TIMESTAMP),
    ('朝顔', 'summer', CURRENT_TIMESTAMP),
    ('入道雲', 'summer', CURRENT_TIMESTAMP),
    ('南風', 'summer', CURRENT_TIMESTAMP),
    ('雷', 'summer', CURRENT_TIMESTAMP),
    ('蓮', 'summer', CURRENT_TIMESTAMP),
    ('蝉時雨', 'summer', CURRENT_TIMESTAMP),
    ('夕涼み', 'summer', CURRENT_TIMESTAMP),
    ('金魚', 'summer', CURRENT_TIMESTAMP),
    ('紅葉', 'autumn', CURRENT_TIMESTAMP),
    ('銀杏', 'autumn', CURRENT_TIMESTAMP),
    ('柿', 'autumn', CURRENT_TIMESTAMP),
    ('栗', 'autumn', CURRENT_TIMESTAMP),
    ('稲', 'autumn', CURRENT_TIMESTAMP),
    ('秋風', 'autumn', CURRENT_TIMESTAMP),
    ('彼岸花', 'autumn', CURRENT_TIMESTAMP),
    ('菊', 'autumn', CURRENT_TIMESTAMP),
    ('名月', 'autumn', CURRENT_TIMESTAMP),
    ('十五夜', 'autumn', CURRENT_TIMESTAMP),
    ('月見', 'autumn', CURRENT_TIMESTAMP),
    ('秋雨', 'autumn', CURRENT_TIMESTAMP),
    ('霧', 'autumn', CURRENT_TIMESTAMP),
    ('鹿', 'autumn', CURRENT_TIMESTAMP),
    ('芋', 'autumn', CURRENT_TIMESTAMP),
    ('案山子', 'autumn', CURRENT_TIMESTAMP),
    ('台風', 'autumn', CURRENT_TIMESTAMP),
    ('雪', 'winter', CURRENT_TIMESTAMP),
    ('氷', 'winter', CURRENT_TIMESTAMP),
    ('霜', 'winter', CURRENT_TIMESTAMP),
    ('北風', 'winter', CURRENT_TIMESTAMP),
    ('木枯らし', 'winter', CURRENT_TIMESTAMP),
    ('炬燵', 'winter', CURRENT_TIMESTAMP),
    ('初雪', 'winter', CURRENT_TIMESTAMP),
    ('寒月', 'winter', CURRENT_TIMESTAMP),
    ('冬空', 'winter', CURRENT_TIMESTAMP),
    ('枯れ木', 'winter', CURRENT_TIMESTAMP),
    ('雪だるま', 'winter', CURRENT_TIMESTAMP),
    ('クリスマス', 'winter', CURRENT_TIMESTAMP),
    ('除夜', 'winter', CURRENT_TIMESTAMP),
    ('冬眠', 'winter', CURRENT_TIMESTAMP),
    ('焚き火', 'winter', CURRENT_TIMESTAMP),
    ('初夢', 'new-year', CURRENT_TIMESTAMP),
    ('初詣', 'new-year', CURRENT_TIMESTAMP),
    ('羽子板', 'new-year', CURRENT_TIMESTAMP),
    ('凧', 'new-year', CURRENT_TIMESTAMP),
    ('門松', 'new-year', CURRENT_TIMESTAMP),
    ('お年玉', 'new-year', CURRENT_TIMESTAMP),
    ('鏡餅', 'new-year', CURRENT_TIMESTAMP),
    ('七草', 'new-year', CURRENT_TIMESTAMP),
    ('年賀状', 'new-year', CURRENT_TIMESTAMP),
    ('福袋', 'new-year', CURRENT_TIMESTAMP),
    ('書き初め', 'new-year', CURRENT_TIMESTAMP);
