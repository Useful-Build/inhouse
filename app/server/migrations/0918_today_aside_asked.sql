-- Older rows only have the asker's browser record to distinguish an ask from Done.
ALTER TABLE today_aside ADD COLUMN asked INTEGER CHECK (asked IN (0, 1));
