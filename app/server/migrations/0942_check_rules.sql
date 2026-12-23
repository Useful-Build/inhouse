-- The team's rules for the store check: each leaves matching records out of one problem kind, and is made when a person
-- says why a card isn't a problem and confirms the rule's sentence. `kind` is a problem kind's key, `words` the person's
-- own or a fixed reason's, `skus_json` the SKUs of a rule for a product kind (NULL for any other). A removed rule keeps
-- its row, so who made and removed it can still be told; the unique index holds the same rule to one open row, so two
-- presses make one.
-- `today_aside.why` is what the person said, only on a dismissal.
-- `routine_slots.left_out_json` is what a store check's rules left out of its result, written by the run's end and NULL
-- on every other row: Today names it, so nothing is hidden without a word.
-- Forward only.
CREATE TABLE check_rules (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  words TEXT NOT NULL CHECK (length(words) BETWEEN 1 AND 80),
  skus_json TEXT,
  made_by TEXT NOT NULL REFERENCES members(id),
  made_at_ms INTEGER NOT NULL,
  removed_by TEXT REFERENCES members(id),
  removed_at_ms INTEGER,
  req_id TEXT,
  CHECK ((removed_at_ms IS NULL) = (removed_by IS NULL))
);
CREATE UNIQUE INDEX check_rules_open ON check_rules(kind, words, IFNULL(skus_json, '')) WHERE removed_at_ms IS NULL;
ALTER TABLE today_aside ADD COLUMN why TEXT;
ALTER TABLE routine_slots ADD COLUMN left_out_json TEXT;
