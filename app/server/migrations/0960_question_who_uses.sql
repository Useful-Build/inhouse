-- A connect card can be for the Admin alone. `connect_who` says so ('me'); NULL, as every stored row is, means the whole
-- team. Its own column rather than a key in `connect_json`: that object is read strictly, so a Worker from before this
-- column would refuse the whole row, and after a rollback it could not read it. It ignores a column it doesn't know.
-- Additive. Forward only.
ALTER TABLE questions ADD COLUMN connect_who TEXT CHECK (connect_who IS NULL OR connect_who = 'me');
