-- A fix of a Today problem: who is on it and the task it runs in. A kind has at most one open fix (the partial unique
-- index decides it, so two clicks or two people make one). Today shows an open fix whatever the newest check found, so
-- `item_id` keeps the card it was started from. Its state (working, waiting, stopped) is read from the task, never
-- stored, but for how its agent first ended since the start with no change proposed, which the task alone doesn't say:
-- `answered_at_ms` when that turn ended well, `stopped_at_ms` when it didn't (at most one is set). `outcome` says why it closed and `line` is Today's line about the result; the row
-- stays after it closes, so the task's writes keep asking (outbox/store.ts). `chat_id` has no foreign key: the row
-- outlives a deleted task.
-- `today_items.found_claimed_at_ms` is when the newest check that found the item's kind was claimed (NULL on rows from
-- before): what tells a problem found again after its fix from one the check was already reading. `claimed_at_ms` can't,
-- since a check that couldn't read a card's area moves it on to itself.
-- Forward only.
CREATE TABLE today_fixes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  chat_id TEXT NOT NULL UNIQUE,
  started_by TEXT NOT NULL REFERENCES members(id),
  started_at_ms INTEGER NOT NULL,
  answered_at_ms INTEGER,
  stopped_at_ms INTEGER,
  closed_at_ms INTEGER,
  outcome TEXT,
  line TEXT,
  CHECK ((closed_at_ms IS NULL) = (outcome IS NULL)),
  CHECK (answered_at_ms IS NULL OR stopped_at_ms IS NULL)
);
CREATE UNIQUE INDEX today_fixes_open ON today_fixes(kind) WHERE closed_at_ms IS NULL;
ALTER TABLE today_items ADD COLUMN found_claimed_at_ms INTEGER;
