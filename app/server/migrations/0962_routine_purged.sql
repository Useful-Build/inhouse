-- When a person removed a deleted routine for good ("Remove now"): it leaves the deleted list and can't be restored. The
-- row stays, because its runs, traces and Activity lines join on it. NULL: not removed. Additive. Forward only.
ALTER TABLE routines ADD COLUMN purged_at_ms INTEGER;
