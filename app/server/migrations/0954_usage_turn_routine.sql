-- Each run has its own chat, shared by its first turn and any resumes. The slot expires before the ledger.
CREATE INDEX routine_slots_chat ON routine_slots(chat_id);
ALTER TABLE usage_turns ADD COLUMN routine_id TEXT;

-- Recover past runs while their slots still exist, including turns in later months.
UPDATE usage_turns SET routine_id = (SELECT routine_id FROM routine_slots WHERE chat_id = usage_turns.chat_id)
WHERE member_id = 'm_system' AND chat_id IN (SELECT chat_id FROM routine_slots);
