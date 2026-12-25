-- The routines list reads each routine's last run by its chat: the tools it called (`tool_calls`) and whether it drafted
-- an action (`outbox_actions`). With no index to look a chat up, every routine read every row of both tables.
-- `tool_calls_chat` is partial on purpose. A full index on `chat_id` would also be picked by the caller's own export
-- (ops/export), which pages by (turn_id, n): each page would then read and sort all of the person's calls again.
-- `outbox_actions_chat` carries `state` so a chat's waiting actions still read only the waiting ones, as `outbox_waiting`
-- does. A store fix's state (today/fixes.ts) looks its chat up the same way.
CREATE INDEX tool_calls_chat ON tool_calls(chat_id) WHERE hook = 'PreToolUse' AND decision = 'allow';
CREATE INDEX outbox_actions_chat ON outbox_actions(chat_id, state);
