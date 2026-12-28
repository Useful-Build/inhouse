// Check for updates on the Connectors list: asks the hub to read every connected tool's list again (the tool page's own
// Check now, one call each), a few at a time, and keeps what each answered. It lives outside the page, so leaving the list
// and coming back finds the check still running or its results still there. Only this visit: a reload starts clean.
import { useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import type { Instant, ToolDetail, ToolsData } from '../../agent/types'
import type { ConnectionCheckChanges } from '../../../shared/contract/connections'
import { instantOf } from '../../lib/format'
import { nowOf } from '../../state/display'
import { STATE, isReview, lostOf } from './page/states'

/** How many tools are read at once: each check is a call out to someone else's server. */
export const AT_ONCE = 4

/** `changes` is absent from a hub that doesn't count them. `silent`: the tool gave no answer, so it isn't ours to explain. */
export type Outcome = { kind: 'checked'; changes?: ConnectionCheckChanges } | { kind: 'failed'; silent: boolean }

export interface UpdateRun {
  /** The tools this check is about, less any that was removed, paused or signed out since. */
  ids: readonly string[]
  /** The names left out from the start: Inhouse has no access to them now. */
  skipped: readonly string[]
  /** The names that turned out to need someone: a sign-in that ended, or a list with no action in use to review. */
  moved: readonly string[]
  outcomes: Readonly<Record<string, Outcome>>
  /** Being read right now: the first time, or again after Try again. */
  busy: ReadonlySet<string>
  /** When the last one answered. Null while the check runs. */
  finishedAt: Instant | null
}

let run: UpdateRun | null = null
let stop: (() => void) | null = null
const listeners = new Set<() => void>()
const put = (next: UpdateRun | null) => {
  run = next
  if (run === null) { stop?.(); stop = null }
  listeners.forEach(l => l())
}

/** A check, or a Try again on one of its tools, is under way: another can't start. */
export const isChecking = (r: UpdateRun | null): boolean => r !== null && (r.finishedAt === null || r.busy.size > 0)
export const updatesNow = (): UpdateRun | null => run
export const useUpdates = (): UpdateRun | null =>
  useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l) } }, updatesNow)

type Detail = Pick<ToolDetail, 'name' | 'paused' | 'connection'>
/** Connected and working, and nobody paused it. */
const open = (d: Detail) => d.connection !== undefined && STATE[d.connection.state].worked && lostOf(d.connection.state) === null && d.paused !== true

/**
 * What a check can read, as each tool's page offers Check now: connected and not paused. A connector Inhouse builds
 * changes with an Inhouse release, so it has nothing to check. The rest that once worked are named as skipped.
 */
export function checkable(details: Readonly<Record<string, Detail>>): { ids: string[]; skipped: string[] } {
  const theirs = Object.entries(details).filter(([, d]) => d.connection !== undefined && STATE[d.connection.state].worked && d.connection.built !== true)
  const [ids, out] = [theirs.filter(([, d]) => open(d)), theirs.filter(([, d]) => !open(d))]
  return { ids: ids.map(([id]) => id), skipped: out.map(([, d]) => d.name) }
}

/**
 * Follows the tools list while there is a check to show: a tool removed, paused or signed out since is no longer this
 * check's to speak for, even if it comes back. A list that couldn't be read says nothing about any of them.
 */
function follow(): void {
  const data = agent.read()
  if (run === null || data.resources.tools.status !== 'ready' || data.tools.connectionsUnreadable === true) return
  const { details }: Pick<ToolsData, 'details'> = data.tools
  const moved: string[] = []
  const ids = run.ids.filter(id => {
    const d = Object.hasOwn(details, id) ? details[id]! : undefined
    if (d?.connection === undefined || d.paused === true) return false
    const lost = lostOf(d.connection.state)
    if (lost === 'login' || lost === 'key' || isReview(d.connection.state)) { moved.push(d.name); return false }
    return STATE[d.connection.state].worked
  })
  if (ids.length === run.ids.length) return
  settle({ ...run, ids, moved: [...run.moved, ...moved] })
}

/** Keeps a run's step, and closes a check with nothing left to speak for. */
function settle(next: UpdateRun): void {
  if (next.ids.length === 0 && next.moved.length === 0) { put(null); return }
  const over = next.ids.every(id => next.outcomes[id] !== undefined)
  put({ ...next, finishedAt: next.finishedAt ?? (over ? instantOf(nowOf()) : null) })
}

/** The refusals that mean the tool itself gave no answer. (Keys, not words: the icon check reads a quoted word with an underscore as an icon.) */
const NO_ANSWER = { unreachable: true, timed_out: true }

async function ask(id: string): Promise<Outcome> {
  try {
    const { changes } = await agent.connections.check(id)
    return { kind: 'checked', ...(changes !== undefined ? { changes } : {}) }
  } catch (e) {
    // The refusal may be the tool's sign-in ending, which the list says: it is read again before the answer is shown.
    await agent.retry('tools').catch((why: unknown) => console.warn('Inhouse: could not read the tools again after a check.', why))
    return { kind: 'failed', silent: e instanceof AgentError && e.reason !== undefined && Object.hasOwn(NO_ANSWER, e.reason) }
  }
}

/** One tool's check, start to answer. `mine`: the check that asked is still the one on screen. */
async function checkOne(id: string, mine: () => boolean): Promise<void> {
  if (!mine() || !run!.ids.includes(id)) return
  put({ ...run!, busy: new Set([...run!.busy, id]) })
  const outcome = await ask(id)
  if (!mine()) return
  follow()
  if (!mine()) return
  const busy = new Set(run!.busy)
  busy.delete(id)
  settle({ ...run!, busy, ...(run!.ids.includes(id) ? { outcomes: { ...run!.outcomes, [id]: outcome } } : {}) })
}

let count = 0

/** Checks every tool that can be read. Does nothing while a check is running, or with nothing to check. */
export async function checkForUpdates(): Promise<void> {
  if (isChecking(run)) return
  const { ids, skipped } = checkable(agent.read().tools.details)
  if (ids.length === 0) return
  const me = ++count
  const mine = () => run !== null && count === me
  put({ ids, skipped, moved: [], outcomes: {}, busy: new Set(), finishedAt: null })
  stop ??= agent.subscribe(follow)
  const waiting = [...ids]
  const next = async () => { for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) await checkOne(id, mine) }
  await Promise.all(Array.from({ length: AT_ONCE }, next))
}

/** Try again on one tool that gave no answer: only that one is asked. */
export async function checkAgain(id: string): Promise<Outcome | null> {
  if (run === null || run.busy.has(id)) return null
  const me = count
  await checkOne(id, () => run !== null && count === me)
  return updatesNow()?.outcomes[id] ?? null
}

/** Takes the results away. */
export const closeUpdates = (): void => put(null)
