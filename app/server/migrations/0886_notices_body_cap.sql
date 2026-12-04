-- Stage 2 S-37: notification text cap moves from 1,500 to 3,000 code points, so a bell notice body (120-char title +
-- "\n\n" + 3,000-char text = 3,122 code points) can exceed the 2,000-character CHECK from 0231_notices.sql. Rebuild
-- notices and notice_reads with the widened CHECK (1..4000) so existing rows and foreign-key integrity stay intact
-- without disabling foreign_keys. Forward-only.
CREATE TABLE notices_new (
  id TEXT PRIMARY KEY,
  audience TEXT NOT NULL CHECK (audience IN ('team', 'admins', 'member')),
  audience_member_id TEXT REFERENCES members(id),
  template TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  body TEXT CHECK (body IS NULL OR length(body) BETWEEN 1 AND 4000),
  icon TEXT NOT NULL,
  person_id TEXT REFERENCES members(id),
  at_ms INTEGER NOT NULL,
  waiting INTEGER NOT NULL DEFAULT 0 CHECK (waiting IN (0, 1)),
  link_json TEXT NOT NULL,
  source TEXT NOT NULL,
  CHECK ((audience = 'member') = (audience_member_id IS NOT NULL))
);
INSERT INTO notices_new (id, audience, audience_member_id, template, fields_json, body, icon, person_id, at_ms, waiting, link_json, source)
SELECT id, audience, audience_member_id, template, fields_json, body, icon, person_id, at_ms, waiting, link_json, source FROM notices;

CREATE TABLE notice_reads_new (
  member_id TEXT NOT NULL REFERENCES members(id),
  notice_id TEXT NOT NULL REFERENCES notices_new(id),
  at_ms INTEGER NOT NULL,
  PRIMARY KEY (member_id, notice_id)
);
INSERT INTO notice_reads_new (member_id, notice_id, at_ms)
SELECT member_id, notice_id, at_ms FROM notice_reads;

DROP TABLE notice_reads;
DROP TABLE notices;
ALTER TABLE notices_new RENAME TO notices;
ALTER TABLE notice_reads_new RENAME TO notice_reads;

CREATE INDEX notices_recent ON notices(audience, audience_member_id, at_ms DESC);
CREATE INDEX notices_at ON notices(at_ms);
CREATE INDEX notice_reads_notice ON notice_reads(notice_id);
