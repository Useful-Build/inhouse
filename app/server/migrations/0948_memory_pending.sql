-- A proposed change to an approved team fact is kept beside it, so the approved words go on counting until an admin
-- decides. `pending_at_ms` set with a `pending_text` is a change of words; set without one, a proposal to retire the fact.
-- `pending_by` is who proposed it. These three are null when nothing is proposed.
-- `changed_by` is who said the words that count now (null: whoever saved the fact), and `earlier_text` the words they replaced.
ALTER TABLE memories ADD COLUMN pending_text TEXT CHECK (pending_text IS NULL OR length(pending_text) BETWEEN 1 AND 500);
ALTER TABLE memories ADD COLUMN pending_by TEXT;
ALTER TABLE memories ADD COLUMN pending_at_ms INTEGER;
ALTER TABLE memories ADD COLUMN changed_by TEXT;
ALTER TABLE memories ADD COLUMN earlier_text TEXT;
