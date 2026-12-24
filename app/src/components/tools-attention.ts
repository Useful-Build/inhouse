// The composer's tools menu lists the tools read now with their switches; under them, the connected tools that need
// attention: paused, signed out, a key refused or not answering. Each says why in a plain line, and what the person
// looking can do: an Admin fixes it from the row, a Member is told who can. Pure, so a test pins every rule.
import { fmtDay } from '../lib/format'
import { askAdmins } from '../lib/admins'
import { LOGIN_BY_US } from '../../shared/support-contact'
import { byName, firstName, toolState, type Ctx } from '../state/derive'
import { display } from '../state/display'
import { isConnected as connectionWorked, lostOf } from '../screens/tools/page/states'
import type { AgentData, ToolDetail } from '../agent/types'

export interface AttentionTool {
  key: string
  name: string
  /** Why it isn't read: "Sign-in expired Dec 12", "Paused by Sam on Dec 14", "Paused by an admin". */
  why: string
  /** What fixes it: an Admin resumes a pause, or signs in again (a new key too) on the tool's page. Null: nothing to do but wait. */
  fix: 'resume' | 'reconnect' | null
}

const WHY = { login: 'Sign-in expired', key: 'Its key stopped working', down: 'Not answering right now' } as const

/**
 * "Paused by Sam on Dec 14" from the tool's pause line; "Paused by an admin" when the server has none (an older server or
 * no audit line) or the person who paused it has left the team.
 */
export function pausedWhy(detail: ToolDetail | undefined, data: AgentData): string {
  const by = detail?.pausedBy
  if (by !== undefined && detail?.pausedAt !== undefined && data.people.members.some(m => m.id === by)) return `Paused by ${firstName(byName(data, by))} on ${fmtDay(detail.pausedAt, display())}`
  return 'Paused by an admin'
}

/**
 * The connected tools the agent can't read now, in the data's order (the built-in tools, then the tools connected by
 * address): a built-in tool paused or signed out, and a connection that has worked and is paused or lost. A lost
 * login wins over a pause, as the ideas' fix card says, since resuming alone wouldn't bring it back. A tool still
 * being connected isn't here: nothing is wrong with it yet. `signsInBuiltIns` (the agent's word): without it a built-in
 * tool's lost login is nobody's here to fix, so the row says who does.
 */
export function toolsNeedingAttention(ctx: Ctx, signsInBuiltIns: boolean): AttentionTool[] {
  const { connected, connection, details } = ctx.data.tools
  const out: AttentionTool[] = []
  for (const key of connected) {
    const state = toolState(ctx, key)
    const name = details[key]?.name ?? key
    if (state === 'disconnected') {
      const since = connection[key]?.since
      const why = since ? `${WHY.login} ${fmtDay(since, display())}` : WHY.login
      out.push(signsInBuiltIns ? { key, name, why, fix: 'reconnect' } : { key, name, why: `${why}. ${LOGIN_BY_US}`, fix: null })
    } else if (state === 'paused') out.push({ key, name, why: pausedWhy(details[key], ctx.data), fix: 'resume' })
  }
  for (const key of Object.keys(details)) {
    const d = details[key]!
    const c = d.connection
    if (connected.includes(key) || c === undefined || !connectionWorked(c.state)) continue
    const lost = lostOf(c.state)
    if (lost !== null) out.push({ key, name: d.name, why: WHY[lost], fix: lost === 'down' ? null : 'reconnect' })
    else if (d.paused === true) out.push({ key, name: d.name, why: pausedWhy(d, ctx.data), fix: 'resume' })
  }
  return out
}

/** The tools trigger's words when any tool needs attention: "1 needs attention", "2 need attention". */
export const attentionLabel = (n: number): string => `${n} ${n === 1 ? 'needs' : 'need'} attention`

/** The row's action for an Admin. */
export const FIX_WORDS = { resume: 'Resume', reconnect: 'Reconnect' } as const

/** What a Member reads under the reason, in place of the Admin's action; null when no one can fix it from here. */
export function askOf(fix: AttentionTool['fix'], admins: readonly string[] = []): string | null {
  if (fix === 'resume') return askAdmins(admins, 'resume it')
  if (fix === 'reconnect') return askAdmins(admins, 'reconnect it')
  return null
}
