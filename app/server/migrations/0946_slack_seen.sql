-- How far into its Slack thread a task has read: Slack's id of the last message that became a turn. What people wrote after
-- it, while Inhouse worked say, comes with the next ask. Null: nothing yet. A thread from before counts as read up to the
-- ask that started it; one whose first message isn't up yet has nothing to read.
ALTER TABLE slack_threads ADD COLUMN seen_ts TEXT;
UPDATE slack_threads SET seen_ts = asked_ts WHERE thread_ts <> chat_id;
