-- Stage 1 M4-R2 (N35, N49): the product's copy of the brand's tools connected by address, and the own-token record of
-- the leak rule. All three tables are additive. Forward only.
--
-- `tool_connections`: one row per connection the hub has listed (`mcp:<slug>`). The hub's SignIn object is the truth for
-- everything it enforces (binding, credential, trust, state, pause, revisions): these columns are a copy for screens,
-- audit and the prompt, written only by server/db/tool-connections.ts (the sync and routes 161, 163 and 171), and never
-- an input to a decision. The only text a browser types is `name` and `about` (N45), kept here alone. No address,
-- setting, key, token or secret is copied: the hub never answers one, and the sync keeps only the listed columns.
-- `removed`: the tombstone. 'removed' when route 171 removed it (final: a slug is never prepared again), 'absent' when
-- the hub's list no longer named it (taken back if a later list names it again). `prepared_generation`: the
-- generation whose `connection.prepared` line was written (null on a row the sync made first), so a retried prepare
-- writes no second line. `req_id`: the write's stamp, which the audit writer's guard reads.
CREATE TABLE tool_connections (
  account_id TEXT PRIMARY KEY CHECK (account_id GLOB 'mcp:[a-z]*' AND length(account_id) BETWEEN 6 AND 28),
  slug TEXT NOT NULL UNIQUE CHECK (account_id = 'mcp:' || slug),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  about TEXT NOT NULL CHECK (length(about) <= 160),
  transport TEXT NOT NULL CHECK (transport IN ('https', 'connector')),
  path TEXT NOT NULL CHECK (path IN ('none', 'signin', 'key')),
  connector TEXT CHECK (connector IS NULL OR length(connector) BETWEEN 1 AND 40),
  state TEXT NOT NULL CHECK (state IN ('waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable')),
  trusted INTEGER NOT NULL CHECK (trusted IN (0, 1)),
  admin_may_sign_in INTEGER NOT NULL CHECK (admin_may_sign_in IN (0, 1)),
  paused INTEGER NOT NULL CHECK (paused IN (0, 1)),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  policy_rev INTEGER NOT NULL CHECK (policy_rev >= 1),
  list_fetched_at_ms INTEGER,
  list_ttl_ms INTEGER CHECK (list_ttl_ms IS NULL OR list_ttl_ms BETWEEN 0 AND 3600000),
  list_complete INTEGER CHECK (list_complete IS NULL OR list_complete IN (0, 1)),
  prepared_generation INTEGER CHECK (prepared_generation IS NULL OR prepared_generation >= 1),
  synced_at_ms INTEGER NOT NULL,
  removed TEXT CHECK (removed IS NULL OR removed IN ('removed', 'absent')),
  removed_at_ms INTEGER,
  req_id TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  CHECK ((list_fetched_at_ms IS NULL) = (list_ttl_ms IS NULL) AND (list_ttl_ms IS NULL) = (list_complete IS NULL)),
  CHECK ((removed IS NULL) = (removed_at_ms IS NULL)),
  CHECK ((transport = 'connector') = (connector IS NOT NULL))
);

-- `tool_connection_tools`: each connection's tools as the hub's snapshot names them, by the server's name and our
-- `hub_name` (N45), with the definition's hash, the mode and why it's hidden; never a description, a schema or any
-- other text from the server. Created here (one migration for M4); M4-H writes it through the sync, one audit line and
-- one notice per (connection, tool, def_hash) change.
CREATE TABLE tool_connection_tools (
  account_id TEXT NOT NULL REFERENCES tool_connections(account_id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  hub_name TEXT NOT NULL CHECK (length(hub_name) BETWEEN 1 AND 50),
  def_hash TEXT NOT NULL CHECK (length(def_hash) = 64),
  mode TEXT NOT NULL CHECK (mode IN ('new', 'read', 'write', 'off')),
  hidden TEXT CHECK (hidden IS NULL OR hidden IN ('changed', 'gone', 'rejected')),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  synced_at_ms INTEGER NOT NULL,
  PRIMARY KEY (account_id, name)
);
CREATE UNIQUE INDEX tool_connection_tools_hub_name ON tool_connection_tools(hub_name);

-- `connection_tokens` (N49): keyed digests (the egress_taint form: HMAC-SHA-256, first 16 bytes, 32-char lowercase hex)
-- of the tokens a connection returned itself, so a list-then-get on one untrusted tool isn't refused as a leak. Filled
-- at capture by M4-L's code, kept 7 days (retention, `seen_at_ms`) and capped per connection. TEXT, not BLOB, as
-- egress_taint (the backup format refuses BLOB values). `n` is the one-column key retention deletes by.
CREATE TABLE connection_tokens (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL CHECK (account_id GLOB 'mcp:[a-z]*'),
  digest TEXT NOT NULL CHECK (length(digest) = 32),
  seen_at_ms INTEGER NOT NULL,
  UNIQUE (account_id, digest)
);
CREATE INDEX connection_tokens_seen ON connection_tokens(seen_at_ms);
