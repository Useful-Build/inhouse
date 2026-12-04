-- Stage 2 S-44 (routine schedules): a routine may run up to 6 times a day, and on a day of the month. Two nullable
-- columns, nothing else changes: `more_times` holds the day's later times (`HH:MM`, comma-separated, ascending; `hour` and
-- `minute` stay the earliest), `month_day` is 1 to 28 or -1 for the last day (then `days_mask` is not read; the code stores
-- 1 there so a build from before this column runs the routine weekly, not daily). Every routine made before has both NULL,
-- which reads as it always did: one time, the weekday mask. A slot's key already ends in its `HH:MM`, so routine_slots
-- needs no change. Forward-only: no row is rewritten and no column dropped or renamed.
ALTER TABLE routines ADD COLUMN more_times TEXT CHECK (more_times IS NULL OR (length(more_times) IN (5, 11, 17, 23, 29) AND more_times NOT GLOB '*[^0-9:,]*'));
ALTER TABLE routines ADD COLUMN month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 28 OR month_day = -1);
