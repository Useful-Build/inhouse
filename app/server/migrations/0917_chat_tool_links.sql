-- The links a chat's connected tools returned (clickable tool links): one row per chat and link, written when a
-- connection's answer is captured for the run's chat and read by the answer link check, which keeps a link the agent
-- writes exactly as the tool gave it. `digest` is keyed (the egress_taint form: HMAC-SHA-256, first 16 bytes, 32-char
-- lowercase hex) over the chat and the address, so no address is at rest and one chat's row is no use in another.
-- `seen_at_ms` is the last sighting: retention removes a row 7 days after it. Capped per chat by the code that writes it;
-- a removed connection's rows go with it. `n` is the one-column key retention deletes by. No person keys. Forward-only.
CREATE TABLE chat_tool_links (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL CHECK (length(chat_id) > 0),
  digest TEXT NOT NULL CHECK (length(digest) = 32),
  account_id TEXT NOT NULL CHECK (account_id GLOB 'mcp:[a-z]*'),
  seen_at_ms INTEGER NOT NULL,
  UNIQUE (chat_id, digest)
);
CREATE INDEX chat_tool_links_seen ON chat_tool_links(seen_at_ms);
