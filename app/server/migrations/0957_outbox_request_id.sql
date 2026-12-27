-- The id of the request that asked for an action: the send, often after a person's OK, carries it to the hub and onto its
-- own audit lines, so one id follows a write from the chat turn to the tool. NULL on rows made before this column; their
-- send mints its own. Forward only.
ALTER TABLE outbox_actions ADD COLUMN request_id TEXT;
