-- The channel the morning summary posts to: at most one listed channel, picked by an Admin. Off (0) for every channel
-- already listed, and forward only. The permission to post there is a row in `permission_grants`, made with the mark.
ALTER TABLE notify_channels ADD COLUMN summary INTEGER NOT NULL DEFAULT 0 CHECK (summary IN (0,1));
CREATE UNIQUE INDEX notify_channels_summary ON notify_channels(summary) WHERE summary = 1 AND removed_at_ms IS NULL;
