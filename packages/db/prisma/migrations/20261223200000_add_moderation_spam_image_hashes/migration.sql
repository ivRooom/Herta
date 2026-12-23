-- S2 (Herta #1236): スパム画像の知覚ハッシュ検知＋既知ハッシュ登録簿。
-- 登録簿 moderation_spam_image_hashes を新設し、検知種別 spam_image を
-- moderation_detection_events の CHECK 制約へ追加する。
-- 保存するのはハッシュ値と登録メタデータのみで、画像そのものは保存しない。
-- ※ S1 (PR #1239) の migration 20261223190000 も同じ CHECK 制約を
--    url_malicious 追加のために差し替えている。本 migration は S1 の
--    マージ後に適用される前提で、両方の kind (url_malicious / spam_image)
--    を含む最終形へ制約を調整済み。
CREATE TABLE "moderation_spam_image_hashes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "guild_id" TEXT NOT NULL,
    "hash_algorithm" TEXT NOT NULL DEFAULT 'dhash64',
    "hash_value" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'discord',
    "created_by" TEXT NOT NULL,
    "note" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_spam_image_hashes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "moderation_spam_image_hashes_guild_id_fkey"
      FOREIGN KEY ("guild_id") REFERENCES "guilds"("id")
      ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "moderation_spam_image_hashes_algorithm_check"
      CHECK ("hash_algorithm" IN ('dhash64')),
    CONSTRAINT "moderation_spam_image_hashes_value_check"
      CHECK ("hash_value" ~ '^[0-9a-f]{16}$'),
    CONSTRAINT "moderation_spam_image_hashes_source_check"
      CHECK ("source" IN ('discord', 'admin', 'seed')),
    CONSTRAINT "moderation_spam_image_hashes_note_check"
      CHECK ("note" IS NULL OR char_length("note") <= 200)
);

CREATE UNIQUE INDEX "moderation_spam_image_hashes_guild_id_hash_algorithm_hash_value_key"
  ON "moderation_spam_image_hashes"("guild_id", "hash_algorithm", "hash_value");

CREATE INDEX "moderation_spam_image_hashes_guild_id_active_created_at_idx"
  ON "moderation_spam_image_hashes"("guild_id", "active", "created_at" DESC);

ALTER TABLE "moderation_detection_events"
  DROP CONSTRAINT "moderation_detection_events_kind_check";

ALTER TABLE "moderation_detection_events"
  ADD CONSTRAINT "moderation_detection_events_kind_check"
  CHECK ("detection_kind" IN (
    'word_exact',
    'word_contains',
    'word_regex',
    'invite_link',
    'url_malicious',
    'mention_burst',
    'message_burst',
    'duplicate_message',
    'spam_image'
  ));
