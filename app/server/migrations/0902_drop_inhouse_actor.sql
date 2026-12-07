-- One door, Release 2 (decision 0032): the clean-up after the code that stopped using all of this went live. Not
-- additive. Forward only.
--
-- Old team rows (`kind = 'inhouse'`) are retired, not converted and not deleted. Converting one would collide with the
-- same person's own Admin row on `members_open_email` and `members_subject`. Deleting one is impossible: every
-- `REFERENCES members(id)` has no delete action, and the audit log is append-only. Each becomes a removed Admin with no
-- email and no sign-in subject, its id and name kept, so every audit line, `connector_accounts.connected_by` and other
-- row it made still points at a real row with a readable name. It can't sign in, can't be re-invited (no email) and
-- isn't an open member.
--
-- D1 ignores `PRAGMA foreign_keys = OFF`, so the rebuild defers the checks to the commit instead
-- (https://developers.cloudflare.com/d1/sql-api/foreign-keys/). Dropping `members` leaves every child row without its
-- parent until the rows are back. The new table is made under its final name: rows put into a table of another name
-- (the usual `members_new`, then a rename) don't settle the deferred checks, so the commit would fail.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE members_hold AS SELECT * FROM members;
DROP TABLE members;
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'service')),
  role TEXT CHECK (role IN ('member', 'admin')),
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'removed')),
  name TEXT,
  title TEXT,
  email_norm TEXT,
  subject TEXT,
  service_name TEXT CHECK (service_name IN ('smoke', 'system')),
  photo_key TEXT,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at_ms INTEGER NOT NULL,
  invited_by TEXT,
  removed_at_ms INTEGER,
  pseudonymised_at_ms INTEGER,
  req_id TEXT,
  CHECK ((kind = 'person' AND role IS NOT NULL AND service_name IS NULL)
      OR (kind = 'service' AND service_name IS NOT NULL))
);
INSERT INTO members (id, kind, role, status, name, title, email_norm, subject, service_name, photo_key, rev,
  created_at_ms, invited_by, removed_at_ms, pseudonymised_at_ms, req_id)
SELECT id,
  CASE WHEN kind = 'inhouse' THEN 'person' ELSE kind END,
  CASE WHEN kind = 'inhouse' THEN 'admin' ELSE role END,
  CASE WHEN kind = 'inhouse' THEN 'removed' ELSE status END,
  name, title,
  CASE WHEN kind = 'inhouse' THEN NULL ELSE email_norm END,
  CASE WHEN kind = 'inhouse' THEN NULL ELSE subject END,
  service_name, photo_key, rev, created_at_ms, invited_by,
  CASE WHEN kind = 'inhouse' THEN COALESCE(removed_at_ms, created_at_ms) ELSE removed_at_ms END,
  pseudonymised_at_ms, req_id
FROM members_hold;
DROP TABLE members_hold;
CREATE UNIQUE INDEX members_subject ON members(kind, subject) WHERE subject IS NOT NULL;
CREATE UNIQUE INDEX members_open_email ON members(email_norm) WHERE kind = 'person' AND status IN ('invited', 'active');
CREATE UNIQUE INDEX members_service ON members(service_name) WHERE service_name IS NOT NULL;

-- The Admin's hand-off flag. Its CHECK names only this column, and no index, key, trigger or view names it, so it
-- drops without a rebuild (as in 0841).
ALTER TABLE tool_connections DROP COLUMN admin_may_sign_in;

-- Support grants and team requests. Nothing references either table; their indexes go with them.
DROP TABLE support_grants;
DROP TABLE team_requests;

-- The two notices of the hand-off, which the code no longer renders: their reads first (they reference the notice).
DELETE FROM notice_reads WHERE notice_id IN (SELECT id FROM notices WHERE template IN ('connection_admin_step', 'connection_login_given'));
DELETE FROM notices WHERE template IN ('connection_admin_step', 'connection_login_given');

-- The write switch for connected tools and the spend ceiling above the cap. No code reads either key.
DELETE FROM settings WHERE key IN ('t:mcp_writes', 's:cap_ceiling');
