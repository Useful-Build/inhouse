-- The Store check runs four times a day: 07:30 every day, then 11:30, 14:00 and 18:00 on weekdays (`more_days_mask` 31),
-- in the brand's zone. The catch-up window drops from 4 hours to 2, so a late 11:30 run is never decided beside the 14:00
-- one (the gap between later times is at least 2.5 hours). Only a row still on 0900's seeded schedule is moved (06:00
-- every day, 13:00 and 18:00 on weekdays, a 4-hour catch-up, no day of the month): one an admin changed in any way stays
-- as it is. A fresh brand gets 0221's seed, then 0900's move, then this one. `updated_at_ms` moves (Today owes a later
-- time only once it fell due after the change); `rev` is not bumped (a restore treats the seeded row at rev 1 as the
-- migration's own). Forward-only.
UPDATE routines SET hour = 7, minute = 30, more_times = '11:30,14:00,18:00', catch_up_within_min = 120,
    updated_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER)
  WHERE id = 'routine-morning-check' AND hour = 6 AND minute = 0 AND days_mask = 127 AND more_times = '13:00,18:00'
    AND more_days_mask = 31 AND month_day IS NULL AND catch_up_within_min = 240;
