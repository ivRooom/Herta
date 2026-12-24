-- External game sessions (#1245, Epic ivrm-web#3282): play sessions reported
-- from outside Discord presence (iOS Shortcuts via the ivrm-web relay).
--
-- community_external_game_sessions keeps one row per reported session,
-- including finished rows, as the provenance/audit trail. It is separate
-- from community_game_sessions on purpose: the bot resets (deletes) live
-- presence sessions on restart without folding them into the daily totals,
-- which must not erase externally reported sessions. On finish, the
-- duration is folded into community_game_activity_daily (and the hourly
-- breakdown) with application_id = '' (unknown sentinel), exactly like
-- presence sessions without a collected application id.
--
-- start_event_id / end_event_id are the relay's idempotency keys: a
-- re-delivered event finds its row by event id and is not processed twice.
--
-- The "at most one open (ended_at IS NULL) row per
-- (guild_id, user_id, activity_name)" rule cannot be expressed in the
-- Prisma schema, so it is enforced by the partial unique index below.
--
-- Non-destructive: one new table, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
CREATE TABLE "community_external_game_sessions" (
    "id" UUID NOT NULL,
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "activity_name" VARCHAR(128) NOT NULL,
    "source" VARCHAR(32) NOT NULL DEFAULT 'ios_shortcut',
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "end_reason" VARCHAR(32),
    "start_event_id" UUID NOT NULL,
    "end_event_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "community_external_game_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "community_external_game_sessions_guild_id_user_id_ended_at_idx" ON "community_external_game_sessions"("guild_id", "user_id", "ended_at");

-- CreateIndex
CREATE UNIQUE INDEX "community_external_game_sessions_start_event_id_key" ON "community_external_game_sessions"("start_event_id");

-- CreateIndex
CREATE UNIQUE INDEX "community_external_game_sessions_end_event_id_key" ON "community_external_game_sessions"("end_event_id");

-- CreateIndex (partial: at most one open session per guild/user/game)
CREATE UNIQUE INDEX "community_external_game_sessions_open_unique" ON "community_external_game_sessions"("guild_id", "user_id", "activity_name") WHERE "ended_at" IS NULL;
