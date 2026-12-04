-- Stage 2 S-34: a skill's instructions go from 12,000 to 24,000 characters (shared/contract/skill-caps.ts), so the
-- CHECK from 0471_brand_skills.sql widens to 1..24000. SQLite can't change a CHECK in place, so brand_skills is rebuilt
-- with every column, value and the unique name kept as they are (nothing else about it changes; no table refers to it).
-- The count and size rules (25 team skills, 10 private per person, 384 KiB a run) are the store's, in the write's own
-- statement. Forward-only.
CREATE TABLE brand_skills_new (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 64),
  description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 1024),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 24000),
  created_by TEXT REFERENCES members(id),
  created_at_ms INTEGER NOT NULL,
  updated_by TEXT REFERENCES members(id),
  updated_at_ms INTEGER NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  req_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team'))
);
INSERT INTO brand_skills_new (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, req_id, visibility)
SELECT id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, req_id, visibility FROM brand_skills;
DROP TABLE brand_skills;
ALTER TABLE brand_skills_new RENAME TO brand_skills;
