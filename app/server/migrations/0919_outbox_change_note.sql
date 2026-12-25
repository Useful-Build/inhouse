-- A declined card can say what its approver wants changed (`change_note`, their own words), so the agent drafts it again
-- with that change. `change_note_by`: who wrote it, since a card any admin answers names no person in `approver`. Both
-- null on every other row, a No without a note included. Forward only.
ALTER TABLE outbox_actions ADD COLUMN change_note TEXT;
ALTER TABLE outbox_actions ADD COLUMN change_note_by TEXT;
