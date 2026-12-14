-- The day's picked questions (New Task's cards and the clear day's "Worth a look"): one row per valid run of the morning
-- check, written in the run's end batch and never changed after (a re-delivered end inserts nothing). `leads_json` is
-- the run's leads as checked, `picks_json` the sets the server built from them. Route 57 serves the row of the run
-- Today shows. Store data derived from the run, no person keys. Forward-only.
CREATE TABLE today_picks (
  slot_key TEXT PRIMARY KEY,
  local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  run_id TEXT NOT NULL,
  leads_json TEXT NOT NULL,
  picks_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL);
