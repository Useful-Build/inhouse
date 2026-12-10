-- The prompt names a connection by whose it is, so the copy keeps the owner the hub names (`owner`: a personal
-- connection's owner, NULL for everyone's) and whether the copy has been told. Only the hub knows the owner, so no SQL
-- can fill it: every stored row starts `owner_known = 0` and the next sync (server/db/tool-connections.ts) writes both
-- columns together, from the hub's answer. A row not known yet is read as nobody's: the prompt leaves it out, never
-- names it as everyone's. The CHECK keeps the pair honest: an owner is stored only on a known row.
-- Additive. Forward only. No backfill.
ALTER TABLE tool_connections ADD COLUMN owner TEXT;
ALTER TABLE tool_connections ADD COLUMN owner_known INTEGER NOT NULL DEFAULT 0
  CHECK (owner_known IN (0, 1) AND (owner IS NULL OR owner_known = 1));
