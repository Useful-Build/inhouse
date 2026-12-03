-- Stage 2 A1 (skill sharing): a brand skill is `private` ("Just me", loaded only in its maker's chats) or `team` ("Whole
-- team", loaded in everyone's chats and in routine runs). The rule: a skill's text reaches other people only by a
-- person's click on the Skills page (route 87), for the version they saw. The owner is `created_by` (no new column).
-- The default is `private`, so an insert that forgets the column fails closed. The skills made before this migration
-- were live for the whole team, so they stay `team`. Forward-only; no row is removed and no other column changes.
ALTER TABLE brand_skills ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'team'));
UPDATE brand_skills SET visibility = 'team';
