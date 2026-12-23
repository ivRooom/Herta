-- S1 (Herta #1235): Safe Browsing 悪性URL検知の種別 url_malicious を
-- moderation_detection_events の CHECK 制約へ追加する。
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
    'duplicate_message'
  ));
