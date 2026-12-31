-- A picture an image model made and was paid for, whose bytes didn't reach its place in the chat (the download or the save
-- failed): its row stays, pending, with the address the model's answer gave for it (`ai_source`, which the provider serves
-- for about a day) and what the call asked for (`ai_ask`, a hash of its model, prompt and choices). The same call made
-- again in that chat fetches this picture instead of buying another, and `ai_tries` counts the times that fetch has
-- failed since. NULL: any other row. The index finds a chat's owed pictures by what was asked. Additive. Forward only.
ALTER TABLE chat_files ADD COLUMN ai_source TEXT;
ALTER TABLE chat_files ADD COLUMN ai_ask TEXT;
ALTER TABLE chat_files ADD COLUMN ai_tries INTEGER;
CREATE INDEX chat_files_ai_owed ON chat_files(chat_id, ai_ask, created_at_ms) WHERE ai_source IS NOT NULL;
