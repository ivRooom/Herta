-- X Embed plugin S7 (#1205): "remind me later" reminders.
--
-- x_embed_reminders stores one row per reminder registered from the
-- "後で通知" button on an X expansion message. The bot keeps at most one
-- pending row per (guild_id, user_id, tweet_url) in application code:
-- re-registering overwrites remind_at instead of stacking duplicates.
-- A scheduler polls due rows (status = 'pending'), claims them
-- ('processing'), DMs the user, and settles them as 'delivered' or
-- 'failed' (DM closed etc. is fail-soft: settle as failed, never retry).
--
-- Non-destructive: one new table, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
CREATE TABLE "x_embed_reminders" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tweet_url" TEXT NOT NULL,
    "source_message_url" TEXT NOT NULL,
    "remind_at" TIMESTAMPTZ(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'pending',
    "notified_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "x_embed_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "x_embed_reminders_status_remind_at_idx" ON "x_embed_reminders"("status", "remind_at");

-- CreateIndex
CREATE INDEX "x_embed_reminders_guild_id_user_id_status_idx" ON "x_embed_reminders"("guild_id", "user_id", "status");
