// Members see the team's Admins and who to ask them for: pure copy rules for the "Ask an admin" lines.
import type { MemberRecord } from './contract/members.ts'

type Member = Pick<MemberRecord, 'name' | 'role' | 'status'>

/** The first names of the team's active Admins, in the member list's order. */
export function adminNames(members: readonly Member[]): string[] {
  return members.filter(m => m.role === 'admin' && m.status === 'active').map(m => m.name.trim().split(/\s+/)[0]!).filter(Boolean)
}

/** "Sam", "Sam or Dana", "Sam, Dana or Priya" (no Oxford comma). */
function eitherOr(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
}

/** The longest first name a line carries, and the most Admins it names, so a long name or a big team keeps it one line. */
const NAME_MAX = 24
const NAMED_MAX = 3

/** A first name cut to `NAME_MAX` characters (whole code points). */
const short = (name: string): string => {
  const chars = [...name]
  return chars.length <= NAME_MAX ? name : `${chars.slice(0, NAME_MAX - 1).join('')}…`
}

/**
 * "Ask Sam.", "Ask Sam or Dana.", or "Ask an admin." when no Admin is known. Past three Admins, the first two and
 * "another admin".
 */
export function askAdmins(names: readonly string[], action?: string): string {
  const shown = names.length > NAMED_MAX ? [...names.slice(0, NAMED_MAX - 1).map(short), 'another admin'] : names.map(short)
  const who = shown.length === 0 ? 'an admin' : eitherOr(shown)
  return action === undefined ? `Ask ${who}.` : `Ask ${who} to ${action}.`
}

/** What to do, as the viewer reads it: an Admin (`null`) is told to do it, a Member whom to ask. */
export function doOrAsk(admins: readonly string[] | null, action: string): string {
  return admins === null ? `${action.charAt(0).toUpperCase()}${action.slice(1)}` : askAdmins(admins, action).slice(0, -1)
}
