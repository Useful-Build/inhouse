// A row of the retired Inhouse team sign-in as migration 0902 left it: a removed Admin with no email and no sign-in
// subject, its id and name kept so the lines it wrote still name a real row. Tests that prove such a row lets no one in
// and acts for no one need one to exist.
import { newMemberId } from '../db/ids.ts'

export async function retiredTeamRow(db: D1Database, p: { name: string; nowMs: number }): Promise<string> {
  const id = newMemberId()
  await db.prepare(
    `INSERT INTO members (id, kind, role, status, name, created_at_ms, removed_at_ms, req_id)
     VALUES (?, 'person', 'admin', 'removed', ?, ?, ?, ?)`,
  ).bind(id, p.name, p.nowMs, p.nowMs, `retired-${id}`).run()
  return id
}
