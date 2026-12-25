// Whose personal connections a run may use. The hub decides every call against the member named here (it never reads
// D1), so this is the one place the product picks that member, and it fails closed: null lists and runs no personal
// connection at all.
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { first, stmt } from '../db/sql.ts'
import { OTHERS_READ } from '../slack/shared.ts'

/**
 * A chat or a job: its owner, while an active person; no one in a task others read (slack/shared.ts). A routine run (owned by the routine principal): its creator, only
 * while the creator still wrote what it runs. That means a team routine, not deleted, the run on the routine's current
 * rev, and the instruction last written by the creator (`instruction_by`). So once another Admin rewrites a person's
 * routine, it runs with no personal connections, theirs or the creator's, until the creator writes it again; a run
 * claimed before that edit carries the old rev and stops too. A run someone else asked for (Run now, by any Member or
 * Admin) gets none either: only the schedule or the creator's own press. A system routine never has one.
 */
export async function actingMemberFor(db: D1Database, run: { ownerId: string; chatId: string }): Promise<string | null> {
  const person = async (id: string) =>
    (await first<{ id: string }>(db, stmt(`SELECT id FROM members WHERE id = ? AND kind = 'person' AND status = 'active' AND NOT ${OTHERS_READ}`, id, run.chatId)))?.id ?? null
  if (run.ownerId !== SYSTEM_MEMBER_ID) return person(run.ownerId)
  // By the run's chat, as `askerFor` finds it: a routine's slot owns its chat.
  const r = await first<{ origin: string; creator_id: string; instruction_by: string | null; rev: number; routine_rev: number; deleted_at_ms: number | null; requested_by: string | null }>(db, stmt(
    `SELECT r.origin, r.creator_id, r.instruction_by, r.rev, s.routine_rev, r.deleted_at_ms, s.requested_by FROM routine_slots s JOIN routines r ON r.id = s.routine_id
     WHERE s.chat_id = ? ORDER BY s.claimed_at_ms DESC LIMIT 1`, run.chatId))
  if (!r || r.origin !== 'team' || r.deleted_at_ms !== null || r.routine_rev !== r.rev || r.instruction_by !== r.creator_id) return null
  if (r.requested_by !== null && r.requested_by !== r.creator_id) return null
  return person(r.creator_id)
}
