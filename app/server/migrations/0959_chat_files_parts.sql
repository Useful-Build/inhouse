-- A workbook's sheets or a PDF's pages, counted by the runner at save, for the file's card. NULL: not counted. Additive only.
ALTER TABLE chat_files ADD COLUMN parts INTEGER;
