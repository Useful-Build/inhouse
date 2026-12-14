-- When the chat's owner last opened it (epoch ms), for the sidebar's not-read dot: a chat whose last turn ended after
-- this (`last_at_ms` is later) has an answer they haven't seen, on every device. Chats are their owner's only
-- (decision 0032), so one column on the chat is the person's own record.
-- - NULL: never opened (a chat the server made for them).
-- - Every stored chat counts as opened at its last activity, so none of them shows as not read the first time the list
--   loads after this.
-- Additive. Forward only.
ALTER TABLE chats ADD COLUMN opened_at_ms INTEGER;
UPDATE chats SET opened_at_ms = last_at_ms;
