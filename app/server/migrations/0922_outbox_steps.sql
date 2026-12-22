-- A whole fix on one card: its ordered steps are ordinary actions that share `group_id` (the first step's own id, which
-- the card, its answer, its send task and its report go by) and are numbered by `group_step`, from 1. Both are NULL on an
-- action that is no step of one. Additive only.
ALTER TABLE outbox_actions ADD COLUMN group_id TEXT;
ALTER TABLE outbox_actions ADD COLUMN group_step INTEGER;
CREATE UNIQUE INDEX outbox_actions_steps ON outbox_actions (group_id, group_step) WHERE group_id IS NOT NULL;
