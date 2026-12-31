// The member review of a restore whose newest audit lines are lost (`audit.gap`: the live database couldn't be read). A
// removal or a demotion among those lines isn't in the restored database, and nothing in it says so. So the brand's owner
// says who is on the team and in which role, the operator hands that list to the confirm, and the confirm applies it in
// its own batch. The list only ever takes access away: everyone open here and not on it is removed, an Admin listed as a
// Member is demoted. Someone it would add, or a role it would raise, refuses (they're invited or raised after the switch).
// Each change writes the line a live one writes (`member.removed`, `member.role_changed`), under this restore's request
// id. So a reconcile run again after a failed record write knows them for its own (audit.ts) and applies them again last
// (members.ts), and the confirm run again finds nothing left to change.
// Nothing else has to end here: with lines lost, the outbox hold has already revoked every permission and taken every
// waiting card out of its approver's hands, and a personal connection serves only an active member.
import { auditInsert } from '../../../server/db/audit.ts'
import { all, stmt } from '../../../server/db/sql.ts'
import type { Stmt } from '../../../server/db/sql.ts'
import type { At } from '../../../server/db/members.ts'
import type { MemberRole } from '../../../shared/contract/members.ts'
import type { RestoreRecord } from '../manifest.ts'
import { restoreStamp } from './audit.ts'
import { removalStmts, roleStmt } from './members.ts'

export interface OpenMember { id: string; role: MemberRole; status: 'active' | 'invited' }
export type Review = NonNullable<NonNullable<NonNullable<RestoreRecord['reconcile']>['confirm']>['review']>

export const openMembers = (target: D1Database): Promise<OpenMember[]> =>
  all<OpenMember>(target, stmt("SELECT id, role, status FROM members WHERE kind = 'person' AND status IN ('active', 'invited') ORDER BY id"))

const ENTRY = /^(m_[A-Za-z0-9_-]+):(admin|member)$/

/** Who is open once `reviewed` (`<member id>:<role>` each) is applied, and what that changes; or why it can't be. */
export function planReview(open: readonly OpenMember[], reviewed: readonly string[]): { refused: string } | { after: OpenMember[]; removed: string[]; demoted: string[] } {
  const roles = new Map<string, MemberRole>()
  for (const entry of reviewed) {
    const m = ENTRY.exec(entry)
    if (!m || roles.has(m[1])) return { refused: `member_review_invalid: ${m ? `${m[1]} is listed twice` : JSON.stringify(entry)}` }
    roles.set(m[1], m[2] as MemberRole)
  }
  if (roles.size === 0) return { refused: 'member_review_invalid: the list is empty' }
  const here = new Map(open.map(m => [m.id, m]))
  const added = [...roles.keys()].filter(id => !here.has(id))
  if (added.length > 0) return { refused: `member_review_adds: ${added.join(', ')}` }
  const raised = [...roles].filter(([id, role]) => role === 'admin' && here.get(id)?.role === 'member').map(([id]) => id)
  if (raised.length > 0) return { refused: `member_review_raises: ${raised.join(', ')}` }
  return {
    after: open.flatMap(m => { const role = roles.get(m.id); return role === undefined ? [] : [{ ...m, role }] }),
    removed: open.filter(m => !roles.has(m.id)).map(m => m.id),
    demoted: open.filter(m => m.role === 'admin' && roles.get(m.id) === 'member').map(m => m.id),
  }
}

export function reviewStmts(changes: { removed: readonly string[]; demoted: readonly string[] }, restoreId: string, at: At): Stmt[] {
  const line = (memberId: string, args: Parameters<typeof auditInsert>[0]['args']) =>
    auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'member', id: memberId }, requestId: restoreStamp(restoreId) }, null)
  return [
    ...changes.removed.flatMap(id => [...removalStmts(id, at.nowMs), line(id, { action: 'member.removed', memberId: id })]),
    ...changes.demoted.flatMap(id => [roleStmt(id, 'member'), line(id, { action: 'member.role_changed', memberId: id, from: 'admin', to: 'member' })]),
  ]
}

/** What this restore's review changed, from its lines: an earlier confirm that failed to write the record included. */
export async function reviewed(target: D1Database, restoreId: string, members: readonly string[]): Promise<Review> {
  const lines = await all<{ action: string; id: string }>(target, stmt("SELECT action, target_id AS id FROM audit_log WHERE req_id = ? AND action IN ('member.removed', 'member.role_changed') ORDER BY id", restoreStamp(restoreId)))
  const of = (action: string) => lines.filter(l => l.action === action).map(l => l.id)
  return { members: [...members], removed: of('member.removed'), demoted: of('member.role_changed') }
}
