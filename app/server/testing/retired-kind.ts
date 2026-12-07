// A member row of the retired `inhouse` kind, written the way the removed first sign-in wrote it. Databases keep such
// rows until the migration that drops the kind; until then every person query must read past them, and tests that
// prove it need one to exist.
import { newMemberId } from '../db/ids.ts'

export async function retiredKindRow(db: D1Database, p: { subject: string; email: string; nowMs: number }): Promise<string> {
  const id = newMemberId()
  await db.prepare(
    `INSERT INTO members (id, kind, role, status, name, email_norm, subject, created_at_ms, req_id)
     VALUES (?, 'inhouse', NULL, 'active', ?, ?, ?, ?, ?)`,
  ).bind(id, p.email.split('@')[0], p.email, p.subject, p.nowMs, `retired-${id}`).run()
  return id
}
