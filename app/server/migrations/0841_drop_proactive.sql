-- Stage 1 M5 removal (Wasim, 2026-12-01: proactive mode dropped): undoes 0840_proactive.sql, which stays as it was
-- applied. Merges a release after the code that stopped using all of it (AGENTS.md section 6). The tables were never
-- written by a user flow (the build switch `PROACTIVE_ON` stayed off), so no rows are expected; nothing here copies or
-- writes data.
--
-- Columns go with ALTER TABLE DROP COLUMN (SQLite 3.35+, https://www.sqlite.org/lang_altertable.html): it refuses a
-- column that is indexed, named in a partial index's WHERE, part of a key, UNIQUE, in a foreign key, in another
-- column's or a table CHECK, in a generated column, a trigger or a view. Of 0840's nine columns only `reverses` is
-- indexed (`outbox_actions_reverses`, partial on it), so that index is dropped first. `runs_in` and `unattended` carry
-- a CHECK on the column itself, which goes with the column definition. None is a key, UNIQUE or a foreign key, and no
-- trigger or view names any of them. No table rebuild is needed.
DROP INDEX outbox_actions_reverses;
ALTER TABLE outbox_actions DROP COLUMN reverses;
ALTER TABLE outbox_actions DROP COLUMN prior_absent_json;
ALTER TABLE outbox_actions DROP COLUMN finding_id;
ALTER TABLE outbox_actions DROP COLUMN proactive_epoch;
ALTER TABLE permission_grants DROP COLUMN expires_at_ms;
ALTER TABLE permission_grants DROP COLUMN runs_in;
ALTER TABLE usage_turns DROP COLUMN pool_day;
ALTER TABLE usage_turns DROP COLUMN ceiling_micro;
ALTER TABLE chats DROP COLUMN unattended;

-- The eight tables (their own indexes go with them). `usage_calls` references `usage_months`; nothing references any of
-- the eight.
DROP TABLE usage_calls;
DROP TABLE usage_pool_days;
DROP TABLE proactive_runs;
DROP TABLE proactive_slack_channels;
DROP TABLE proactive_briefs;
DROP TABLE findings;
DROP TABLE watch_checks;
DROP TABLE proactive_gate;
