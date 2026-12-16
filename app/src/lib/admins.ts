// Members see the team's Admins and who to ask them for: pure copy rules for the "Ask an admin" lines.
import type { MemberRecord } from '../../shared/contract/members'

type Member = Pick<MemberRecord, 'name' | 'role' | 'status'>

/** The first names of the team's active Admins, in the member list's order. */
export function adminNames(members: readonly Member[]): string[] {
  return members.filter(m => m.role === 'admin' && m.status === 'active').map(m => m.name.trim().split(/\s+/)[0] ?? m.name)
}

/** "Sam", "Sam or Dana", "Sam, Dana or Priya" (no Oxford comma). */
function eitherOr(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
}

/** "Ask Sam.", "Ask Sam or Dana.", or "Ask an admin." when no Admin is known. */
export function askAdmins(names: readonly string[], action?: string): string {
  const who = names.length === 0 ? 'an admin' : eitherOr(names)
  return action === undefined ? `Ask ${who}.` : `Ask ${who} to ${action}.`
}
