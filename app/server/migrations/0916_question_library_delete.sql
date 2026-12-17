-- Delete from chat: a question can be a Library delete card. `delete_json` holds the files `library_delete` asked to
-- delete, as the server found them when the card was made: each one's id, the revision it was at, and the name, type
-- and size the card shows. The person's yes deletes exactly these, at these revisions, so a call that comes back with
-- other ids, or a file that changed after the card was shown, deletes nothing. NULL for every other question, so the
-- rows already stored read as they did.
-- Additive. Forward only. No backfill.
ALTER TABLE questions ADD COLUMN delete_json TEXT CHECK (delete_json IS NULL OR json_valid(delete_json));
