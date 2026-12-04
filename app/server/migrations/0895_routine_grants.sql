-- Stage 2 S-41 ("Always allow for this routine"): a grant made from a routine's card covers that routine only, the exact
-- scope its card showed, within its daily limit, and ends when the routine's instruction changes.
-- `permission_grants.routine_id`: the routine a grant was made for; null for a person's grant (their chats and jobs),
-- which never covers a routine's call. `instruction_sha`: the SHA-256 (lower-case hex) of that routine's instruction
-- when the grant was made; a call from the routine under another instruction isn't covered, and the routine write that
-- changes the instruction (or deletes the routine) revokes the grant in its own batch.
-- `outbox_actions.routine_id` and `instruction_sha`: the routine a routine's call was made for and its instruction's
-- digest at the request, so its card can offer the grant and the claim can check it. Null on every other row, and on
-- every routine row made before this migration (those cards stay exact approvals, as they were).
-- The live index gains the routine: a person's grant and a routine grant on the same key are two grants. The new index
-- is made before the old one goes, and it is strictly finer, so every row already stored satisfies it.
-- Forward only. No row is written or removed.
ALTER TABLE permission_grants ADD COLUMN routine_id TEXT;
ALTER TABLE permission_grants ADD COLUMN instruction_sha TEXT;
ALTER TABLE outbox_actions ADD COLUMN routine_id TEXT;
ALTER TABLE outbox_actions ADD COLUMN instruction_sha TEXT;
CREATE UNIQUE INDEX permission_grants_live_by_routine ON permission_grants(holder, account_id, operation, scope_key, IFNULL(routine_id, ''))
  WHERE revoked_at_ms IS NULL;
DROP INDEX permission_grants_live;
