-- Inhouse in Slack. One row says whether it's on and in which workspace; `slack_channels` are the ones an Admin picked.
CREATE TABLE slack_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  is_on INTEGER NOT NULL CHECK (is_on IN (0,1)),
  -- The workspace, the bot's own user there and this brand's address, as the connector hub gave them when it was turned on.
  team_id TEXT, bot_user_id TEXT, app_origin TEXT,
  rev INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES members(id), updated_at_ms INTEGER NOT NULL, req_id TEXT,
  CHECK (is_on = 0 OR (team_id IS NOT NULL AND bot_user_id IS NOT NULL AND app_origin IS NOT NULL))
) STRICT;
CREATE TABLE slack_channels (
  channel_id TEXT PRIMARY KEY, name TEXT NOT NULL,
  added_by TEXT NOT NULL REFERENCES members(id), added_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
-- Who a Slack account is: made only by that person signing in to Slack from their own Inhouse session. One each way.
CREATE TABLE slack_links (
  member_id TEXT PRIMARY KEY REFERENCES members(id),
  team_id TEXT NOT NULL, user_id TEXT NOT NULL,
  -- As Slack showed it when they linked, for display only.
  name TEXT NOT NULL,
  linked_at_ms INTEGER NOT NULL, req_id TEXT,
  UNIQUE (team_id, user_id)
) STRICT;
-- A sign-in under way: `nonce` is the hash of the state the browser carries, so the row alone proves nothing.
CREATE TABLE slack_link_starts (
  nonce TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id), expires_at_ms INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
-- What Slack delivered to act on, once each: `key` names the message or click, so a repeat finds its row. `payload_json` holds
-- a message's words until it's dealt with, then goes.
CREATE TABLE slack_inbox (
  key TEXT PRIMARY KEY, payload_json TEXT,
  received_at_ms INTEGER NOT NULL, claimed_at_ms INTEGER, done_at_ms INTEGER
) STRICT;
CREATE INDEX slack_inbox_open ON slack_inbox(received_at_ms) WHERE done_at_ms IS NULL;
