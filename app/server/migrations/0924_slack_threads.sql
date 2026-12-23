-- The Slack threads Inhouse works in. Each is one task (a chat), owned by whoever started it; both rows go with the task.
CREATE TABLE slack_threads (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL, thread_ts TEXT NOT NULL,
  -- The message that started the task: what was said in the thread before it is new to it.
  asked_ts TEXT NOT NULL,
  -- 1 in a channel, where others read it, so nothing personal may be used; 0 in a DM.
  shared INTEGER NOT NULL CHECK (shared IN (0,1)),
  started_at_ms INTEGER NOT NULL,
  UNIQUE (channel_id, thread_ts)
) STRICT;
-- What Inhouse says in a thread, once each. A row is taken before the send and gets `ts` (Slack's id of the message) after.
CREATE TABLE slack_posts (
  key TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES slack_threads(chat_id) ON DELETE CASCADE,
  turn_id TEXT, ts TEXT, taken_at_ms INTEGER NOT NULL
) STRICT;
CREATE INDEX slack_posts_chat ON slack_posts(chat_id);
-- What a message became, settled before it's acted on, so a retry never makes an answer of an ask: 'turn', or the id of the
-- question it answers.
ALTER TABLE slack_inbox ADD COLUMN became TEXT;
