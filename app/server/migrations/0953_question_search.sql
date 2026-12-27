-- The agent's history search finds a question it asked and what the person answered: neither is in `chat_messages.text`.
-- A view gives each question's words as plain text (every question and answer of a card of several, without the JSON's
-- keys or the options not chosen), and an FTS5 index reads it. A card holds at most 5 (`QUESTION_MAX_STEPS`), each read by
-- its place: a view can't use `json_each` when FTS5 reads it ("no such table: main.json_each").
-- The index is derived, never canonical, like 0141's: rebuilt from
-- `questions` after a restore. The triggers take a row's old words out BEFORE it changes or goes, while the view still
-- reads them. Porter stemming as in 0142.
CREATE VIEW questions_words AS SELECT rowid AS n,
  CASE WHEN steps_json IS NULL THEN question
    ELSE COALESCE(json_extract(steps_json, '$[0].question'), '') || char(10) ||
      COALESCE(json_extract(steps_json, '$[1].question'), '') || char(10) ||
      COALESCE(json_extract(steps_json, '$[2].question'), '') || char(10) ||
      COALESCE(json_extract(steps_json, '$[3].question'), '') || char(10) ||
      COALESCE(json_extract(steps_json, '$[4].question'), '') END AS asked,
  CASE WHEN answers_json IS NULL THEN answer
    ELSE COALESCE(json_extract(answers_json, '$[0]'), '') || char(10) ||
      COALESCE(json_extract(answers_json, '$[1]'), '') || char(10) ||
      COALESCE(json_extract(answers_json, '$[2]'), '') || char(10) ||
      COALESCE(json_extract(answers_json, '$[3]'), '') || char(10) ||
      COALESCE(json_extract(answers_json, '$[4]'), '') END AS answered
  FROM questions;
CREATE VIRTUAL TABLE questions_fts USING fts5(asked, answered, content='questions_words', content_rowid='n', tokenize='porter unicode61');
CREATE TRIGGER questions_fts_insert AFTER INSERT ON questions BEGIN
  INSERT INTO questions_fts(rowid, asked, answered) SELECT n, asked, answered FROM questions_words WHERE n = new.rowid;
END;
CREATE TRIGGER questions_fts_delete BEFORE DELETE ON questions BEGIN
  INSERT INTO questions_fts(questions_fts, rowid, asked, answered) SELECT 'delete', n, asked, answered FROM questions_words WHERE n = old.rowid;
END;
CREATE TRIGGER questions_fts_update_old BEFORE UPDATE OF question, steps_json, answer, answers_json ON questions BEGIN
  INSERT INTO questions_fts(questions_fts, rowid, asked, answered) SELECT 'delete', n, asked, answered FROM questions_words WHERE n = old.rowid;
END;
CREATE TRIGGER questions_fts_update_new AFTER UPDATE OF question, steps_json, answer, answers_json ON questions BEGIN
  INSERT INTO questions_fts(rowid, asked, answered) SELECT n, asked, answered FROM questions_words WHERE n = new.rowid;
END;
INSERT INTO questions_fts(questions_fts) VALUES ('rebuild');
