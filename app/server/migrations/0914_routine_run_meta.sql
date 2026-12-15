-- A routine run's facts beside its result, all additive and nullable or defaulted, so every older row reads as before:
-- `duration_ms`, from its start (else its claim) to its end, written by the end; `failed_step`, `read_areas_json` and
-- `skipped_tools_json`, the Store check's own account of a stopped or partial read (left NULL until it writes them);
-- `summary_text`, a team routine's run in fixed words from what it did ("Sent 1 notice"), served only to a viewer who
-- may read the run's chat, never in the shared `result_text`; `quiet`, 1 for a team routine's run that ended with
-- nothing sent, drafted, asked or saved, which rings no bell. Forward-only.
ALTER TABLE routine_slots ADD COLUMN duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0);
ALTER TABLE routine_slots ADD COLUMN failed_step TEXT;
ALTER TABLE routine_slots ADD COLUMN read_areas_json TEXT;
ALTER TABLE routine_slots ADD COLUMN skipped_tools_json TEXT;
ALTER TABLE routine_slots ADD COLUMN summary_text TEXT;
ALTER TABLE routine_slots ADD COLUMN quiet INTEGER NOT NULL DEFAULT 0 CHECK (quiet IN (0, 1));
