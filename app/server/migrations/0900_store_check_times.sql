-- Today build 2, PR 1 (plan section 1): the morning check becomes the "Store check", three times a day. `more_days_mask`
-- (bit 0 Monday ... bit 6 Sunday, like `days_mask`) names the days the later times (`more_times`) run on; NULL reads as
-- before: every later time on every day the routine runs. The seeded check gets 13:00 and 18:00 on weekdays (31) and a
-- 4-hour catch-up, so a late 13:00 never runs beside the 18:00. Only a row still on one morning time is moved: one an
-- admin gave more times, a day of the month or an afternoon time stays as it is. `rev` is not bumped (a restore treats
-- the seeded row at rev 1 as the migration's own). `today_items.first_slot_key` is the slot that first stored an item
-- (set on insert only; NULL on rows from before), so Today can tell a later check's find. Forward-only.
ALTER TABLE routines ADD COLUMN more_days_mask INTEGER CHECK (more_days_mask IS NULL OR more_days_mask BETWEEN 1 AND 127);
UPDATE routines SET more_times = '13:00,18:00', more_days_mask = 31, catch_up_within_min = 240, name = 'Store check',
    updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE id = 'routine-morning-check' AND more_times IS NULL AND month_day IS NULL AND hour <= 11;
ALTER TABLE today_items ADD COLUMN first_slot_key TEXT;
