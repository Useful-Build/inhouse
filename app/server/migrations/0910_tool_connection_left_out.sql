-- Whether the leak guard left a connection's tools out of the agent's list: its `tools/list` part held more ids than
-- one capture checks (server/egress/list-capture.ts), so none of its tools were offered. The egress sets it at that
-- refusal and clears it when a later list of the connection is captured whole; the Tools page says so to the team.
-- Our own observation, not the hub's word, so the sync never writes it. Additive. Forward only. Every stored row starts
-- at 0 (nothing left out is known until the next list).
ALTER TABLE tool_connections ADD COLUMN tools_left_out INTEGER NOT NULL DEFAULT 0 CHECK (tools_left_out IN (0, 1));
