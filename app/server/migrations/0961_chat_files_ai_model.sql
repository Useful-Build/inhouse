-- What an image model's picture is, on its file's row (`make_image` and `remove_background`): the model that made it (where
-- it came from, "AI-generated"), its call and its place among the call's pictures, and its size in pixels, for the chat's
-- grid. NULL: any other file. The day's image limit counts these rows, from the moment a picture's place is taken; the
-- index is that count's. Additive. Forward only.
ALTER TABLE chat_files ADD COLUMN ai_model TEXT;
ALTER TABLE chat_files ADD COLUMN ai_call TEXT;
ALTER TABLE chat_files ADD COLUMN ai_n INTEGER;
ALTER TABLE chat_files ADD COLUMN width INTEGER;
ALTER TABLE chat_files ADD COLUMN height INTEGER;
CREATE INDEX chat_files_ai_made ON chat_files(created_at_ms) WHERE ai_model IS NOT NULL;
