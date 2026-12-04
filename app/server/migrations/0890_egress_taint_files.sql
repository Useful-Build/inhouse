-- Stage 2 S-18 (PR-5): the fetch leak check's per-file filters. A text file read through `/files/` with more than
-- 5,000 tokens (up to 200,000) keeps every token's digest here instead of in `egress_taint`: the egress_taint form
-- (keyed HMAC-SHA-256, first 16 bytes, 32-char lowercase hex), grouped by the digest's first 3 hex characters into one
-- row per bucket, written as `,d1,d2,...,` so `instr(digests, ',' || d || ',')` is an exact match. `file_key` is a
-- keyed HMAC of the file's sorted digest set (64 hex), so a re-read of the same set only refreshes `seen_at_ms`. Every
-- row of a file shares its `seen_at_ms`; a row counts for 7 days after it (retention, `seen_at_ms`), and the live rows together hold at most
-- 1,000,000 digests (a new file past that is refused, nothing is evicted). TEXT, not BLOB, as egress_taint (the backup
-- format refuses BLOB values). `n` is the one-column key retention deletes by. Forward only.
CREATE TABLE egress_taint_files (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  file_key TEXT NOT NULL CHECK (length(file_key) = 64),
  bucket TEXT NOT NULL CHECK (length(bucket) = 3),
  n_digests INTEGER NOT NULL CHECK (n_digests > 0),
  digests TEXT NOT NULL CHECK (length(digests) = n_digests * 33 + 1),
  file_tokens INTEGER NOT NULL CHECK (file_tokens >= n_digests AND file_tokens <= 200000),
  seen_at_ms INTEGER NOT NULL,
  UNIQUE (bucket, file_key)
);
CREATE INDEX egress_taint_files_key ON egress_taint_files(file_key);
-- The live-room sum reads only this index (covering); retention and expiry use its first column.
CREATE INDEX egress_taint_files_seen ON egress_taint_files(seen_at_ms, file_key, n_digests);
