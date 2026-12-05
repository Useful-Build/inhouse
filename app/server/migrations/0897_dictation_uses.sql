-- Dictation (speech to text in the composer): one row per transcription a member asked for. It is the member's rate limit
-- (a count of their rows in the last minute) and the usage record (audio time, priced per minute by Workers AI). It
-- holds no audio and no text, only who, when and how long. `audio_ms` is NULL until the model answers (and stays NULL
-- when it failed). Forward-only.
CREATE TABLE dictation_uses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id TEXT NOT NULL,
  at_ms INTEGER NOT NULL,
  audio_ms INTEGER
);
CREATE INDEX dictation_uses_member_at ON dictation_uses (member_id, at_ms);
