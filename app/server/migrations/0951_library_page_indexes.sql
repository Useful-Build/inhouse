-- The Library list's page (`GET /api/library`): the listed chat outputs newest first, and the deleted files last deleted
-- first, each half read off its index and stopped at the page's limit. Without them every page reads and sorts every file.
-- Uploads already have theirs (0240). The plans are pinned in files/store.test.ts.
CREATE INDEX chat_files_listed ON chat_files(created_at_ms DESC, id DESC) WHERE kind = 'output' AND state = 'saved' AND replaced_at_ms IS NULL;
CREATE INDEX library_marks_deleted ON library_marks(source, deleted_at_ms DESC, file_id DESC) WHERE deleted_at_ms IS NOT NULL;
