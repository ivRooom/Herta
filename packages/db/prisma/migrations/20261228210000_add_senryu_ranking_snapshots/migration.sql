-- Senryu Detection plugin S6 (#1282): monthly / yearly ranking snapshots.
--
-- senryu_ranking_snapshots freezes the like-ranking of a period at
-- publish time. The plugin aggregates senryu_detections +
-- senryu_detection_votes (current votes), excluding detections that
-- have a deletion event (S7a senryu_detection_events), and stores the
-- result as JSON payload:
--   - month-end: a 'draft' snapshot is generated (preview source for
--     the monthly highlight, ivrm-web Epic #2727)
--   - next month, day 1 at 09:00 JST: the snapshot is re-aggregated
--     with the votes at publish time and flipped to 'published'
--     (frozen afterwards; published rows are never rewritten)
--   - December also generates + publishes the yearly snapshot
-- Period boundaries are JST instants stored as timestamptz:
-- period_start is JST 00:00 of the first day, period_end is JST 00:00
-- of the first day of the next period (exclusive).
-- Periods without candidates still get a snapshot whose payload has
-- hasCandidates=false, so consumers can tell "no candidates" apart
-- from "no snapshot".
-- The unique index on (guild_id, period_type, period_start) is the
-- idempotency anchor for generation and publishing.
--
-- Non-destructive: one new table, no existing table is touched.
-- Production application is a separate approval gate; this migration
-- is shipped with the PR only.

-- CreateTable
CREATE TABLE "senryu_ranking_snapshots" (
    "id" TEXT NOT NULL,
    "guild_id" TEXT NOT NULL,
    "period_type" VARCHAR(10) NOT NULL,
    "period_start" TIMESTAMPTZ(3) NOT NULL,
    "period_end" TIMESTAMPTZ(3) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'draft',
    "payload" JSONB NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "senryu_ranking_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "senryu_ranking_snapshots_guild_id_period_type_period_start_key" ON "senryu_ranking_snapshots"("guild_id", "period_type", "period_start");

-- CreateIndex
CREATE INDEX "senryu_ranking_snapshots_guild_id_period_type_status_idx" ON "senryu_ranking_snapshots"("guild_id", "period_type", "status");
