-- Who last wrote each routine's instruction (personal connections, decision 0033): a routine uses its
-- creator's personal connections only while its current instruction is the creator's own words, so an Admin's edit of
-- another person's routine ends that at once (server/routines/acting.ts). Additive: one column, then its backfill.
-- The backfill takes each routine's last instruction edit from the append-only audit log (`routine.updated` lines name
-- what changed since the first routines, and their actor is who wrote it), and the creator where there is none. A line
-- whose JSON can't be read is skipped, never a failed migration. Forward only.
ALTER TABLE routines ADD COLUMN instruction_by TEXT REFERENCES members(id);
UPDATE routines SET instruction_by = COALESCE(
  (SELECT a.actor_id FROM audit_log a
    WHERE a.target_kind = 'routine' AND a.target_id = routines.id AND a.action = 'routine.updated'
      AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(a.args_json) THEN a.args_json ELSE '{}' END, '$.changed') j WHERE j.value = 'instruction')
    ORDER BY a.id DESC LIMIT 1),
  creator_id);
