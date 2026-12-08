// The Permissions tab of a tool connected by address: its tools in two groups, each at one of three levels. The pure
// rules, apart from React so a test can pin each: the level a stored mode means, the mode route 169 takes for a level,
// the groups, a group's level (Mixed when its tools differ), a bulk change and what the toast says.
//
// The levels map onto the hub's modes (decision 0033) with no new mode:
//  - Always allow: `read` for a read-only tool (it runs as a read), `write` for any other (it runs without a card, each
//    use held 10 seconds so it can be undone). A tool an Admin marked as only reading (`read`) is Always allow too.
//  - Needs approval: `ask` (a card for every use).
//  - Blocked: `off`.
// A tool's group is its class (the hub's: a reviewed manifest's word, else the server's `readOnlyHint`): `read` is a
// read-only tool, anything else a write. The confirm's own floor uses the same class, so Always allow on a read-only
// tool is always a mode the hub takes.
import type { ConnectionTool } from '../../../agent/types'
import { refusalText } from '../connect/words'
import { lostOf } from './view'
import type { State } from './view'

export type Level = 'allow' | 'approve' | 'blocked'
/** A group's level: one level, or Mixed when its tools differ. Mixed is only shown, never picked. */
export type GroupLevel = Level | 'mixed'

/** The three levels in the order they read, with the line under Needs approval. */
export const LEVELS: readonly { level: Level; label: string; hint: string | null; icon: string }[] = [
  { level: 'allow', label: 'Always allow', hint: null, icon: 'check_circle' },
  { level: 'approve', label: 'Needs approval', hint: 'Your Inhouse agent asks before each use', icon: 'front_hand' },
  { level: 'blocked', label: 'Blocked', hint: null, icon: 'block' },
]
/** How a level, or Mixed, shows on a trigger or a row. */
export function levelLook(l: GroupLevel): { label: string; icon: string } {
  if (l === 'mixed') return { label: 'Mixed', icon: 'more_horiz' }
  const { label, icon } = LEVELS.find(x => x.level === l)!
  return { label, icon }
}

type Mode = ConnectionTool['mode']
/** A confirmed tool's level from its stored mode; null while it waits for its first review (`new`). */
export function levelOf(mode: Mode): Level | null {
  if (mode === 'read' || mode === 'write') return 'allow'
  if (mode === 'ask') return 'approve'
  if (mode === 'off') return 'blocked'
  return null
}

/** The mode route 169 takes for a level (the module header). */
export function modeFor(t: Pick<ConnectionTool, 'class'>, level: Level): 'read' | 'write' | 'ask' | 'off' {
  if (level === 'approve') return 'ask'
  if (level === 'blocked') return 'off'
  return t.class === 'read' ? 'read' : 'write'
}

export type Kind = 'read' | 'write'
export const kindOf = (t: Pick<ConnectionTool, 'class'>): Kind => (t.class === 'read' ? 'read' : 'write')
/** The groups' titles, in the order they read. */
export const GROUP_TITLE: Readonly<Record<Kind, string>> = { read: 'Read-only tools', write: 'Write/delete tools' }

/** A tool as a row of a group. */
export interface PermRow {
  name: string
  title: string
  /** The line in the middle: the tool's description, or why it can't run now. */
  text: string
  kind: Kind
  /** Where it stands; null while it waits for review or is hidden since it changed (`status` says which). */
  level: Level | null
  /** An Admin can set it now: it's confirmed, shown and the connection can be read. */
  settable: boolean
  /** Shown in place of a level: the tool waits for its first review, or is hidden since it changed. */
  status: 'Waiting for review' | 'Hidden' | null
  /** A reviewed manifest classes it destructive. */
  destructive: boolean
  tool: ConnectionTool
}
/** A tool the agent can't use at all: it left the list, or it's outside our bounds. Never set. */
export interface NotUsedRow { name: string; title: string; reason: string; tool: ConnectionTool }
export interface Groups { read: PermRow[]; write: PermRow[]; notUsed: NotUsedRow[] }

/** What a row says while the connection can't be read: the tool is held, not blocked. */
const HELD: Record<'login' | 'key' | 'down', string> = { login: 'Waiting for a sign-in', key: 'Waiting for a new key', down: 'Unavailable now' }

const titleOf = (t: ConnectionTool): string => (t.title !== null && t.title.trim() !== '' ? t.title : t.name)
const byTitle = <R extends { title: string }>(a: R, b: R): number => a.title.localeCompare(b.title)

/** The tools in their groups, each by title; the ones the agent can't use apart. */
export function permissionGroups(tools: readonly ConnectionTool[], state: State): Groups {
  const lost = lostOf(state)
  const held = lost !== null ? HELD[lost] : null
  const out: Groups = { read: [], write: [], notUsed: [] }
  for (const t of tools) {
    const title = titleOf(t)
    if (t.hidden === 'gone') { out.notUsed.push({ name: t.name, title, reason: "The tool isn't offered any more.", tool: t }); continue }
    if (t.hidden === 'rejected') { out.notUsed.push({ name: t.name, title, reason: refusalText(t.rejectedWhy), tool: t }); continue }
    const described = t.description.trim() !== '' ? t.description : ''
    const changed = t.hidden === 'changed'
    const level = changed ? null : levelOf(t.mode)
    const status = changed ? 'Hidden' : level === null ? 'Waiting for review' : null
    const text = held ?? (changed ? 'Hidden since it changed. An admin checks it first.' : described)
    out[kindOf(t)].push({ name: t.name, title, text, kind: kindOf(t), level, settable: held === null && level !== null, status, destructive: t.class === 'destructive', tool: t })
  }
  out.read.sort(byTitle)
  out.write.sort(byTitle)
  out.notUsed.sort(byTitle)
  return out
}

/** A group's level from the rows that have one: Mixed when they differ, null when none has one. */
export function groupLevel(rows: readonly PermRow[]): GroupLevel | null {
  const levels = new Set(rows.flatMap(r => (r.level !== null ? [r.level] : [])))
  if (levels.size === 0) return null
  return levels.size === 1 ? [...levels][0]! : 'mixed'
}

/** One tool to set to a level. */
export interface Change { row: PermRow; level: Level }

/** A whole group to one level: every tool an Admin can set that isn't there yet. Each still goes through route 169's checks. */
export function bulkChanges(rows: readonly PermRow[], level: Level): Change[] {
  return rows.filter(r => r.settable && r.level !== level).map(row => ({ row, level }))
}

/** Route 169's tools for the changes, at the hashes the page read. */
export function confirmTools(changes: readonly Change[]): { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[] {
  return changes.map(c => ({ name: c.row.name, defHash: c.row.tool.defHash, mode: modeFor(c.row.tool, c.level) }))
}

/** A change that lets a write run without a card: the Admin says so once before it's saved. */
export const turnsOnWrites = (changes: readonly Change[]): Change[] => changes.filter(c => modeFor(c.row.tool, c.level) === 'write')

/** The changes the hub's answer doesn't show: each tool, read again, isn't at its new level (or is gone or hidden). */
export function unchanged(changes: readonly Change[], now: readonly ConnectionTool[]): Change[] {
  return changes.filter(c => {
    const t = now.find(x => x.name === c.row.name)
    return t === undefined || t.hidden !== null || levelOf(t.mode) !== c.level
  })
}

/** "A", "A and B", "A, B and C": no Oxford comma. */
export function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** The toast once every change is saved. */
export function savedToast(changes: readonly Change[]): string {
  const level = changes[0]!.level
  if (changes.length > 1) {
    const n = changes.length
    if (level === 'allow') return `${n} tools are always allowed. Your Inhouse agent uses them without asking.`
    if (level === 'approve') return `${n} tools need approval. Your Inhouse agent asks before each use.`
    return `${n} tools are blocked. Your Inhouse agent won't use them.`
  }
  const c = changes[0]!
  const t = c.row.title
  if (level === 'allow') {
    return modeFor(c.row.tool, 'allow') === 'write'
      ? `${t} is always allowed. Your Inhouse agent uses it without asking, and each use waits 10 seconds so it can be undone.`
      : `${t} is always allowed. Your Inhouse agent uses it without asking.`
  }
  if (level === 'approve') return `${t} needs approval. Your Inhouse agent asks before each use.`
  return `${t} is blocked. Your Inhouse agent won't use it.`
}

/**
 * The toast when the tools couldn't be read again after a change: `saved`, the hub took it (the rows are stale until a
 * reload); else the confirm failed too, and what holds is unknown (a lost answer may still have saved).
 */
export function unreadToast(changes: readonly Change[], saved: boolean): string {
  return saved
    ? `${savedToast(changes)} The page couldn't read the levels again, so reload it to see them.`
    : "The change may not have been saved, and the page couldn't read the levels again. Reload it to see how they're set."
}

/** The toast when some or all of the changes didn't save, naming each tool that didn't change. */
export function unchangedToast(missed: readonly Change[]): string {
  const names = missed.map(c => c.row.title)
  return names.length === 1
    ? `${names[0]} didn't change. The page shows how it's set now.`
    : `These didn't change: ${listOf(names)}. The page shows how they're set now.`
}
