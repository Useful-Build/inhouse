-- A fix of a Today problem: who is on it and the task it runs in. A kind has at most one open fix (the partial unique
-- index decides it, so two clicks or two people make one). Today shows an open fix whatever the newest check found, so
-- `item_id` keeps the card it was started from. Its state (working, waiting, stopped) is read from the task, never
-- stored. `outcome` says why it closed and `line` is Today's line about the result; the row stays after it closes, so
-- the task's writes keep asking (outbox/store.ts). `chat_id` has no foreign key: the row outlives a deleted task.
-- Forward only.
CREATE TABLE today_fixes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  chat_id TEXT NOT NULL UNIQUE,
  started_by TEXT NOT NULL REFERENCES members(id),
  started_at_ms INTEGER NOT NULL,
  closed_at_ms INTEGER,
  outcome TEXT,
  line TEXT,
  CHECK ((closed_at_ms IS NULL) = (outcome IS NULL))
);
CREATE UNIQUE INDEX today_fixes_open ON today_fixes(kind) WHERE closed_at_ms IS NULL;
