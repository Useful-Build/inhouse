-- A question card can hold 2 to 5 questions the person answers one after another and sends together. `steps_json` holds
-- every question of such a card, in order ({ question, options } each; the first is also `question` and `options_json`,
-- so every reader of a one-question card reads it unchanged). `answers_json` holds each one's answer once it's answered
-- (the first is also `answer`). Both stay NULL on a card of one question.
-- Additive. Forward only. No backfill.
ALTER TABLE questions ADD COLUMN steps_json TEXT CHECK (steps_json IS NULL OR json_valid(steps_json));
ALTER TABLE questions ADD COLUMN answers_json TEXT CHECK (answers_json IS NULL OR (json_valid(answers_json) AND steps_json IS NOT NULL AND answer IS NOT NULL));
