-- Done as a reason to set a Today card aside (Today redesign): the card is handled, hides for good like a dismissal,
-- and Activity gets its own line. SQLite can't change a CHECK in place, so `today_aside` is rebuilt with every column,
-- value, default, key and the members reference kept as they are (no table refers to it, and it has no index or trigger).
-- Forward only.
CREATE TABLE today_aside_new (
  item_id TEXT PRIMARY KEY,
  reason TEXT CHECK (reason IN ('snoozed','dismissed','declined','done')),
  by TEXT NOT NULL REFERENCES members(id), at_ms INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1, req_id TEXT);
INSERT INTO today_aside_new (item_id, reason, by, at_ms, rev, req_id) SELECT item_id, reason, by, at_ms, rev, req_id FROM today_aside;
DROP TABLE today_aside;
ALTER TABLE today_aside_new RENAME TO today_aside;
