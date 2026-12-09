-- A saved deck's PDF preview (slides in the side panel): the runner converts a `.pptx` output to PDF and keeps it beside
-- the deck's own row, never as a row of its own, so it's no chip, no Library file and no slot of the turn's 50.
-- - `preview_key`: its bytes in R2, `files/<chatId>/<fileId>.pdf`, so the chat cascade deletes it with the chat's other
--   files and the orphan sweep counts it as named.
-- - `preview_bytes`: its size, counted toward the answer's total from the egress's reservation on.
-- - `preview_pages`: NULL until the runner's `file_preview` says, then the PDF's page count, or 0 for no preview.
-- Additive. Forward only.
ALTER TABLE chat_files ADD COLUMN preview_key TEXT;
ALTER TABLE chat_files ADD COLUMN preview_bytes INTEGER CHECK (preview_bytes IS NULL OR preview_bytes >= 0);
ALTER TABLE chat_files ADD COLUMN preview_pages INTEGER CHECK (preview_pages IS NULL OR preview_pages >= 0);
CREATE INDEX chat_files_preview_key ON chat_files(preview_key) WHERE preview_key IS NOT NULL;
