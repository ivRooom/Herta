CREATE TABLE "moderation_violation_score_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "detection_id" UUID,
    "detection_kind" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_violation_score_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "moderation_violation_score_events_guild_id_id_key" UNIQUE ("guild_id", "id"),
    CONSTRAINT "moderation_violation_score_events_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "moderation_violation_score_events_detection_guild_fkey"
      FOREIGN KEY ("guild_id", "detection_id")
      REFERENCES "moderation_detection_events"("guild_id", "id")
      ON DELETE SET NULL ("detection_id"),
    CONSTRAINT "moderation_violation_score_events_kind_check"
      CHECK ("detection_kind" IN (
        'word_exact',
        'word_contains',
        'word_regex',
        'invite_link',
        'mention_burst',
        'message_burst',
        'duplicate_message',
        'url_malicious',
        'spam_image'
      )),
    CONSTRAINT "moderation_violation_score_events_points_check"
      CHECK ("points" >= 1 AND "points" <= 100),
    CONSTRAINT "moderation_violation_score_events_expires_at_check"
      CHECK ("expires_at" > "occurred_at")
);

CREATE UNIQUE INDEX "moderation_violation_score_events_idempotency_key_key"
  ON "moderation_violation_score_events"("idempotency_key");

CREATE INDEX "moderation_violation_score_events_guild_id_user_id_expires_at_idx"
  ON "moderation_violation_score_events"("guild_id", "user_id", "expires_at");

CREATE INDEX "moderation_violation_score_events_guild_id_user_id_occurred_at_idx"
  ON "moderation_violation_score_events"("guild_id", "user_id", "occurred_at" DESC);

CREATE TABLE "moderation_violation_threshold_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "threshold_points" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "score_event_id" UUID NOT NULL,
    "score_after" INTEGER NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_violation_threshold_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "moderation_violation_threshold_actions_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "moderation_violation_threshold_actions_score_event_guild_fkey"
      FOREIGN KEY ("guild_id", "score_event_id")
      REFERENCES "moderation_violation_score_events"("guild_id", "id")
      ON DELETE CASCADE,
    CONSTRAINT "moderation_violation_threshold_actions_threshold_points_check"
      CHECK ("threshold_points" >= 1),
    CONSTRAINT "moderation_violation_threshold_actions_action_check"
      CHECK ("action" IN ('warn', 'timeout', 'kick', 'ban', 'blacklist')),
    CONSTRAINT "moderation_violation_threshold_actions_score_after_check"
      CHECK ("score_after" >= "threshold_points")
);

CREATE UNIQUE INDEX "moderation_violation_threshold_actions_idempotency_key_key"
  ON "moderation_violation_threshold_actions"("idempotency_key");

CREATE INDEX "moderation_violation_threshold_actions_guild_id_user_id_created_at_idx"
  ON "moderation_violation_threshold_actions"("guild_id", "user_id", "created_at" DESC);
