-- How far into its Slack thread a task has read: Slack's id of the last message that became a turn, '0' before the first.
-- What people wrote after it, while Inhouse worked say, comes with the next ask. Null, on a thread from before, reads as
-- the ask that started it (asked_ts).
ALTER TABLE slack_threads ADD COLUMN seen_ts TEXT;
