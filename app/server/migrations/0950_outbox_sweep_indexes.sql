-- Four lookups on `outbox_actions` that read the whole table: the two sweeps' (outbox/sweep.ts, do/brand-agent/asks.ts,
-- each every 60 s for every brand, with nothing due too) and a turn's own actions at its end. Additive only. The rows
-- each reads are pinned in outbox/sweep-reads.test.ts.
-- The rows one write changed: read back by its stamp, for their audit lines and notices. Every row has one.
CREATE INDEX outbox_actions_stamp ON outbox_actions (stamp);
-- The asks sweep's cursor, in its order.
CREATE INDEX outbox_actions_updated ON outbox_actions (updated_at_ms, id);
-- Finished actions no one has reported yet: a row enters when it finishes and leaves once it's told, so this stays small.
-- SQLite uses it only for a query that says this same condition (asks.ts `sweep`).
CREATE INDEX outbox_actions_unreported ON outbox_actions (updated_at_ms, id)
  WHERE state NOT IN ('waiting', 'approved', 'sending', 'needs_check') AND (report IS NULL OR report = 'later');
-- A turn's actions: set once at the insert, so it costs one write an action and never moves.
CREATE INDEX outbox_actions_turn ON outbox_actions (turn_id);
