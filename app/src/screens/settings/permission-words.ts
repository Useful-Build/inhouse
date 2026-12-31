// What Settings > Auto-approvals and Activity's rows say about a permission. Permissions.tsx draws them.
import type { Permission } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { fmtCount } from '../../lib/format'
import { display } from '../../state/display'
import { unitsText } from '../chat/ask-card'

/**
 * The line under a permission's title: where it applies and its limits, which are what really applies (the day's count under
 * the ceiling, and the largest single call): "#ops-alerts · Up to 50 posts a day, 5 at a time". Someone else's starts with
 * whose it is.
 */
export function permissionDesc(p: Permission, meId: string | undefined, nameOf: (id: string) => string | undefined): string {
  const { effectivePerDay, unitsMax, unitsLabel } = p.limits
  const parts = [p.scope, `Up to ${unitsText(effectivePerDay, unitsLabel)} a day, ${fmtCount(unitsMax, display())} at a time`]
  // A routine grant covers that routine's runs only.
  if (p.routine) parts.push(`Only in the routine “${p.routine.name}”`)
  if (p.holder.kind === 'brand') parts.unshift('Whole team')
  else if (p.holder.memberId !== meId) parts.unshift(nameOf(p.holder.memberId) ?? 'A teammate')
  return parts.join(' · ')
}

/** Whether a permission is this person's own: the rest are the team's, which only an Admin sees. */
export const isOwn = (p: Permission, meId: string | undefined): boolean => p.holder.kind === 'member' && p.holder.memberId === meId

/** What a refused Remove says. A stale one shows the permission as it is now (the list is read again). */
export function removeRefusal(e: unknown): string {
  if (e instanceof AgentError && e.code === 'conflict') return 'This permission changed first. Here it is now.'
  if (e instanceof AgentError && e.code === NOT_FOUND) return 'This permission was already removed.'
  if (e instanceof AgentError && e.code === 'forbidden') return "You can't remove this permission."
  return e instanceof AgentError ? e.message : 'Something went wrong. Try again.'
}

// A team-wide permission or another one still skips the card after this one goes, so neither sentence promises one.
export const REMOVED_WORDS = 'Removed. Inhouse asks first, unless another auto-approval covers it.'
/** `whose`: who approves it, when not the person reading. */
export const askAgainWords = (title: string, whose: string | null = null): string =>
  `“${title}” goes back to waiting for ${whose === null ? 'an' : `${whose}'s`} approval each time, unless another auto-approval covers it.`
