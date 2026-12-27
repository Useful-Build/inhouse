-- The brand's daily limit for an operation is counted from the uses themselves. It used to be counted through
-- `permission_grants`, which deleting a person removes, so their units that day became free again. Additive only.
ALTER TABLE permission_uses ADD COLUMN operation TEXT;
-- A Worker deployed before this column inserts a use without it, so the database fills it. An insert that names it (the
-- reservation, the backup's restore) keeps its value.
CREATE TRIGGER permission_uses_operation AFTER INSERT ON permission_uses WHEN NEW.operation IS NULL BEGIN
  UPDATE permission_uses SET operation = (SELECT g.operation FROM permission_grants g WHERE g.id = NEW.grant_id) WHERE id = NEW.id;
END;
-- Stored uses. One whose grant is already gone stays null: nothing left says what it was for.
UPDATE permission_uses SET operation = (SELECT g.operation FROM permission_grants g WHERE g.id = permission_uses.grant_id);
CREATE INDEX permission_uses_operation_day ON permission_uses(operation, day) WHERE released_at_ms IS NULL;
