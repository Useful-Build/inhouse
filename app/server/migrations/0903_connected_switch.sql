-- Connected tools' switch (decision 0033): three changes, each below.
-- "Members can use changes" names a set of tools connected by address, not one: `t:mcp_member_approve` holds a JSON
-- string of account ids joined by a newline (a single id, as every stored mark is today, is a set of one). The insert
-- trigger that pins `outbox_actions.mark_rev` (0898) reads it the same way the outbox does
-- (permissions/members-approve.ts `membersApproveSql`): the mark's revision while the set holds the row's tool, else 0.
-- The text is read only when it is valid JSON holding a string (CASE, so a forged value can't fail the insert), and
-- each id is matched between newlines, so `mcp:notes` never matches inside `mcp:notesdesk`.
-- Rows already stored keep their pins: a one-id mark reads the same under both triggers at the same revision.
-- Also a partial index for the switch writes' volume cap (outbox/switch.ts `switchCapRoom`): a connected tool's write
-- with verdict `run` is only ever a switch write, counted per connection over the last 24 hours at every insert.
-- And Ask each time (`ask`) as a connected tool's mode in D1's copy of the hub's tools (`tool_connection_tools`, the
-- sync writes the hub's mode as it is): SQLite can't change a CHECK in place, so the table is rebuilt with every
-- column, value, key and its unique hub name kept as they are (no table refers to it).
-- Forward only.
DROP TRIGGER outbox_actions_pin_mark;
CREATE TRIGGER outbox_actions_pin_mark AFTER INSERT ON outbox_actions
  WHEN NEW.operation = 'mcp.tool.call' AND NEW.mark_rev IS NULL
BEGIN
  UPDATE outbox_actions SET mark_rev = COALESCE((SELECT s.rev FROM settings s WHERE s.owner = 'brand' AND s.key = 't:mcp_member_approve'
    AND (CASE WHEN json_valid(s.value_json) THEN (CASE WHEN json_type(s.value_json) = 'text'
      THEN instr(char(10) || json_extract(s.value_json, '$') || char(10), char(10) || NEW.account_id || char(10)) > 0 ELSE 0 END) ELSE 0 END)), 0)
  WHERE id = NEW.id;
END;
CREATE INDEX outbox_actions_switch ON outbox_actions (account_id, created_at_ms) WHERE operation = 'mcp.tool.call' AND verdict = 'run';
CREATE TABLE tool_connection_tools_new (
  account_id TEXT NOT NULL REFERENCES tool_connections(account_id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  hub_name TEXT NOT NULL CHECK (length(hub_name) BETWEEN 1 AND 50),
  def_hash TEXT NOT NULL CHECK (length(def_hash) = 64),
  mode TEXT NOT NULL CHECK (mode IN ('new', 'read', 'write', 'ask', 'off')),
  hidden TEXT CHECK (hidden IS NULL OR hidden IN ('changed', 'gone', 'rejected')),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  synced_at_ms INTEGER NOT NULL,
  PRIMARY KEY (account_id, name)
);
INSERT INTO tool_connection_tools_new (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms)
SELECT account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms FROM tool_connection_tools;
DROP TABLE tool_connection_tools;
ALTER TABLE tool_connection_tools_new RENAME TO tool_connection_tools;
CREATE UNIQUE INDEX tool_connection_tools_hub_name ON tool_connection_tools(hub_name);
