// Step 3b of a restore (P8a R, review M4): the restored member rows are the backup's, so a member removed, or demoted,
// after the backup would come back with their old access once the deployment switches. The audit lines re-appended in
// step 3 record those changes (`member.removed`, `member.role_changed`, written in one batch with the change itself,
// server/db/members.ts), so they're applied again here, in line order, to the rows above the backup's audit id:
// a removal sets `removed` (and `removed_at_ms` from the line), a role change sets the line's `to`. Idempotent: a row
// already in that state is left alone. A row the target doesn't hold (a placeholder, or a member added after the backup)
// changes nothing. Re-invites and restores after a removal aren't applied: the member stays removed and is invited
// again, the safe side of a restore.
// A removal also ends the member's Slack link, as the live one does, and so does a `slack.unlinked` or `slack.linked`
// line for its own actor: the link the backup holds is one they ended or replaced. They link again themselves.
// Lines lost with the live database (`audit.gap`) can't be applied: the confirm refuses such a restore (confirm.ts).
import { z } from 'zod'
import type { Reconcile } from '../manifest.ts'

const Removed = z.object({ memberId: z.string() })
const RoleChanged = z.object({ memberId: z.string(), to: z.enum(['member', 'admin']) })

export async function reapplyMemberChanges(target: D1Database, afterId: number): Promise<NonNullable<Reconcile['members']>> {
  const lines = (await target.prepare("SELECT action, actor_id, at_ms, args_json FROM audit_log WHERE id > ? AND action IN ('member.removed', 'member.role_changed', 'slack.linked', 'slack.unlinked') ORDER BY id")
    .bind(afterId).all<{ action: string; actor_id: string; at_ms: number; args_json: string }>()).results
  const unlink = (memberId: string) => target.prepare('DELETE FROM slack_links WHERE member_id = ?').bind(memberId).run()
  const removed = new Set<string>()
  const roles = new Map<string, 'member' | 'admin'>()
  for (const l of lines) {
    const args = JSON.parse(l.args_json) as unknown
    if (l.action === 'member.removed') {
      const { memberId } = Removed.parse(args)
      await target.prepare("UPDATE members SET status = 'removed', removed_at_ms = COALESCE(removed_at_ms, ?), rev = rev + 1 WHERE id = ? AND kind = 'person' AND status <> 'removed'")
        .bind(l.at_ms, memberId).run()
      await unlink(memberId)
      removed.add(memberId)
    } else if (l.action === 'member.role_changed') {
      const { memberId, to } = RoleChanged.parse(args)
      await target.prepare("UPDATE members SET role = ?, rev = rev + 1 WHERE id = ? AND kind = 'person' AND role <> ?").bind(to, memberId, to).run()
      roles.set(memberId, to)
    } else {
      await unlink(l.actor_id)
    }
  }
  return { removed: [...removed].sort(), roles: [...roles].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([memberId, role]) => ({ memberId, role })) }
}
