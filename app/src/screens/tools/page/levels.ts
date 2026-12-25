// The Permissions tab of a tool connected by address: its tools in two groups, each at one of three levels. The pure
// rules, apart from React so a test can pin each: the level a stored mode means, the mode route 169 takes for a level,
// the groups, a group's level (Mixed when its tools differ), a bulk change and what the toast says.
//
// The levels map onto the hub's modes (decision 0033) with no new mode:
//  - Always allow: `read` for a read-only tool (it runs as a read), `write` for any other (it runs without a card, each
//    use going out at once). A tool an Admin marked as only reading (`read`) is Always allow too.
//  - Needs approval: `ask` (a card for every use).
//  - Blocked: `off`.
// A tool's group is its class (the hub's: a reviewed manifest's word, else the server's `readOnlyHint`): `read` is a
// read-only tool, anything else a write. The confirm's own floor uses the same class, so Always allow on a read-only
// tool is always a mode the hub takes.
import type { ConnectionTool } from '../../../agent/types'
import { defaultTools, firstConnect } from '../connect/flow'
import { readableText, toolTitle } from '../../../../shared/tool-text'
import { refusalText } from '../connect/words'
import { lostOf } from './view'
import type { State } from './view'

export type Level = 'allow' | 'approve' | 'blocked'
/** A group's level: one level, or Mixed when its tools differ. Mixed is only shown, never picked. */
export type GroupLevel = Level | 'mixed'

/** Why a tool that spends has no Always allow (the hub refuses it too), under its name and in its menu. */
export const SPENDS_NOTE = 'Spends money or credits, so each use needs approval.'
/** In a group's menu, under Always allow, when some of its tools spend. */
export const SPENDS_GROUP_NOTE = 'Tools that spend money or credits keep asking'
/** Whether the tool spends, so it can't be set to Always allow. */
export const spends = (r: Pick<PermRow, 'tool'>): boolean => r.tool.spends === true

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
  /** A line under the name in a review: the tool is new since the last confirm, or its text changed. */
  note: string | null
  tool: ConnectionTool
}
/** A tool the agent can't use at all: it left the list, or it's outside our bounds. Never set. */
export interface NotUsedRow { name: string; title: string; reason: string; tool: ConnectionTool }
/** Whether a row offers the way into the review: an Admin, on a tool still waiting for its first one. */
export const offersReview = (row: Pick<PermRow, 'status'>, admin: boolean): boolean => admin && row.status === 'Waiting for review'
export interface Groups { read: PermRow[]; write: PermRow[]; notUsed: NotUsedRow[] }

/** What a row says while the connection can't be read: the tool is held, not blocked. */
const HELD: Record<'login' | 'key' | 'down', string> = { login: 'Waiting for a sign-in', key: 'Waiting for a new key', down: 'Unavailable now' }

const byTitle = <R extends { title: string }>(a: R, b: R): number => a.title.localeCompare(b.title)

/** The tools in their groups, each by title; the ones the agent can't use apart. */
export function permissionGroups(tools: readonly ConnectionTool[], state: State): Groups {
  const lost = lostOf(state)
  const held = lost !== null ? HELD[lost] : null
  const out: Groups = { read: [], write: [], notUsed: [] }
  for (const t of tools) {
    const title = toolTitle(t)
    if (t.hidden === 'gone') { out.notUsed.push({ name: t.name, title, reason: "The tool isn't offered any more.", tool: t }); continue }
    if (t.hidden === 'rejected') { out.notUsed.push({ name: t.name, title, reason: refusalText(t.rejectedWhy), tool: t }); continue }
    const described = t.description.trim() !== '' ? t.description : ''
    const changed = t.hidden === 'changed'
    const level = changed ? null : levelOf(t.mode)
    const status = changed ? 'Hidden' : level === null ? 'Waiting for review' : null
    const text = held ?? (changed ? 'Hidden until Inhouse reads the tools again. An admin can review it now.' : described)
    out[kindOf(t)].push({ name: t.name, title, text, kind: kindOf(t), level, settable: held === null && level !== null, status, destructive: t.class === 'destructive', note: null, tool: t })
  }
  out.read.sort(byTitle)
  out.write.sort(byTitle)
  out.notUsed.sort(byTitle)
  return out
}

/**
 * A search in Permissions: the words typed, each in lower case; none when nothing but spaces was typed. A tool matches
 * when every word is in its title or its description (the plain text the row shows), case ignored.
 */
export const searchWords = (q: string): readonly string[] => q.toLowerCase().split(/\s+/).filter(w => w !== '')
/** A tool's description as the row shows it, in lower case: worked out once per tool read (a list's tools are kept as read). */
const plainLower = new WeakMap<ConnectionTool, string>()
function plainOf(t: ConnectionTool): string {
  let p = plainLower.get(t)
  if (p === undefined) { p = readableText(t.description).toLowerCase(); plainLower.set(t, p) }
  return p
}
export function matchesSearch(row: Pick<PermRow, 'title' | 'tool'>, words: readonly string[]): boolean {
  if (words.length === 0) return true
  const title = row.title.toLowerCase()
  const text = plainOf(row.tool)
  return words.every(w => title.includes(w) || text.includes(w))
}
/** A group's rows that match the search, in their order: every row while nothing is searched. */
export const matching = <R extends Pick<PermRow, 'title' | 'tool'>>(rows: readonly R[], words: readonly string[]): readonly R[] =>
  words.length === 0 ? rows : rows.filter(r => matchesSearch(r, words))

/** What the group's menu says while a search is on: the matches it sets, and that the rest stay. */
export function searchScope(kind: Kind, matches: number, total: number): { label: string; note: string } {
  const kindWord = kind === 'read' ? 'read-only' : 'write/delete'
  const other = total - matches
  return {
    label: matches === 1 ? 'For 1 match' : `For ${matches} matches`,
    note: `Sets the ${matches === 1 ? 'one' : matches} matching ${kindWord} ${matches === 1 ? 'tool' : 'tools'} only.${other === 1 ? ' The other one stays as it is.' : other > 1 ? ` The other ${other} stay as they are.` : ''}`,
  }
}

/**
 * A group shows its first SHOWN rows until Show all, but only past SHOWN + 1: one row is never hidden behind a button.
 * A row with a note (a tool the server added, or one that changed) is never folded away: those rows come first and
 * all show, so an Admin can't confirm a changed tool they never saw.
 */
export const SHOWN = 5
type Noted = { note: string | null }
const keptOf = (rows: readonly Noted[]): number => Math.max(SHOWN, rows.filter(r => r.note !== null).length)
export const folds = (rows: readonly Noted[]): boolean => rows.length > keptOf(rows) + 1
/** The rows a group shows, noted ones first: all of them once opened (`all`) or when it doesn't fold, else the first SHOWN or every noted one. */
export function shownRows<R extends Noted>(rows: readonly R[], all: boolean): readonly R[] {
  const ordered = [...rows.filter(r => r.note !== null), ...rows.filter(r => r.note === null)]
  return all || !folds(rows) ? ordered : ordered.slice(0, keptOf(rows))
}

/**
 * The review in the connect dialog (on connect, and again after it for a new or changed tool): an Admin's levels, each
 * kept with the definition it was picked for. Until a tool is picked it stands where Confirm would leave it untouched
 * (`reviewStart`), and a pick made on another definition counts for nothing.
 */
export type Picks = Readonly<Record<string, { defHash: string; level: Level }>>
type Mode4 = 'read' | 'write' | 'ask' | 'off'

/**
 * The mode Confirm sends for a tool nobody picked, or null for one a review doesn't list (gone, left out). On connect
 * (`fresh`): the hub's own start (route 168's `start`). After it: a tool confirmed at this definition keeps its mode (a
 * confirm lasts the connection's life, so one an older rule stored `changed` with the same hash keeps it too); an
 * Admin's Blocked stays Blocked whatever its text now; any other new tool or changed text needs approval. So a review
 * never turns a write On, or a blocked tool back on, by itself.
 */
export function reviewStart(t: ConnectionTool, fresh: boolean): Mode4 | null {
  if (t.hidden !== null && t.hidden !== 'changed') return null
  if (fresh) return t.start
  if (t.mode === 'off' && t.confirmedHash !== null) return 'off'
  if (t.confirmedHash === t.defHash && t.mode !== 'new') return t.mode
  return 'ask'
}

const pickOf = (t: ConnectionTool, picks: Picks): Level | null => {
  const p = picks[t.name]
  return p !== undefined && p.defHash === t.defHash ? p.level : null
}

/** The picks after a change (one row or a group's menu). */
export function withPicks(picks: Picks, changes: readonly Change[]): Picks {
  const next = { ...picks }
  for (const c of changes) next[c.row.name] = { defHash: c.row.tool.defHash, level: c.level }
  return next
}

/** The note a review row carries: why it is being reviewed again. A `changed` tool with the same text needs none. */
function noteOf(t: ConnectionTool): string | null {
  if (t.added === true && t.hidden === null) return 'The server added this tool since you last confirmed. It needs approval before each use.'
  if (t.hidden === 'changed' && t.confirmedHash !== null && t.confirmedHash !== t.defHash) return "This tool's description or inputs changed since you last confirmed it. Read it again."
  return null
}

/** The review's rows, in the Permissions tab's groups and order, each at its pick or where Confirm would leave it. Every one can be set. */
export function reviewGroups(tools: readonly ConnectionTool[], picks: Picks): Pick<Groups, 'read' | 'write'> {
  const fresh = firstConnect(tools)
  const out: Pick<Groups, 'read' | 'write'> = { read: [], write: [] }
  for (const t of tools) {
    const start = reviewStart(t, fresh)
    if (start === null) continue
    const level = pickOf(t, picks) ?? levelOf(start)!
    out[kindOf(t)].push({ name: t.name, title: toolTitle(t), text: t.description.trim() !== '' ? t.description : '', kind: kindOf(t), level, settable: true, status: null, destructive: t.class === 'destructive', note: noteOf(t), tool: t })
  }
  out.read.sort(byTitle)
  out.write.sort(byTitle)
  return out
}

/**
 * What Confirm sends: exactly the level each row shows. On connect with nothing moved from its start, the hub's own
 * defaults, as before. Else every listed tool once, at its hash: one nobody moved keeps `reviewStart`'s mode exactly,
 * a moved one takes the mode for its level (Always allow on a write is `write`; the hub still holds it to its class,
 * the Members mark and the volume cap).
 */
export function reviewConfirm(tools: readonly ConnectionTool[], picks: Picks):
  { defaults: { name: string; defHash: string }[] } | { tools: { name: string; defHash: string; mode: Mode4 }[] } {
  const fresh = firstConnect(tools)
  const listed = tools.flatMap(t => { const start = reviewStart(t, fresh); return start === null ? [] : [{ t, start }] })
  const moved = ({ t, start }: { t: ConnectionTool; start: Mode4 }) => { const p = pickOf(t, picks); return p !== null && p !== levelOf(start) }
  if (fresh && !listed.some(moved)) return { defaults: defaultTools(tools) }
  return { tools: listed.map(x => ({ name: x.t.name, defHash: x.t.defHash, mode: moved(x) ? modeFor(x.t, pickOf(x.t, picks)!) : x.start })) }
}

/** A group's level from the rows that have one: Mixed when they differ, null when none has one. */
export function groupLevel(rows: readonly PermRow[]): GroupLevel | null {
  const levels = new Set(rows.flatMap(r => (r.level !== null ? [r.level] : [])))
  if (levels.size === 0) return null
  return levels.size === 1 ? [...levels][0]! : 'mixed'
}

/** One tool to set to a level. */
export interface Change { row: PermRow; level: Level }

/** A whole group to one level: every tool an Admin can set that isn't there yet, less those that spend for Always allow. Each still goes through route 169's checks. */
export function bulkChanges(rows: readonly PermRow[], level: Level): Change[] {
  return rows.filter(r => r.settable && r.level !== level && !(level === 'allow' && spends(r))).map(row => ({ row, level }))
}

/** Route 169's tools for the changes, at the hashes the page read. */
export function confirmTools(changes: readonly Change[]): { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[] {
  return changes.map(c => ({ name: c.row.name, defHash: c.row.tool.defHash, mode: modeFor(c.row.tool, c.level) }))
}

/**
 * The tools as they stand once the changes are saved: what the rows show while the save is on its way. Only the mode
 * moves; every other field stays as read, so the read after the save replaces it whole.
 */
export function withLevels(tools: readonly ConnectionTool[], changes: readonly Change[]): ConnectionTool[] {
  const to = new Map(changes.map(c => [c.row.name, modeFor(c.row.tool, c.level)]))
  return tools.map(t => { const m = to.get(t.name); return m === undefined ? t : { ...t, mode: m } })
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
      ? `${t} is always allowed. Your Inhouse agent uses it without asking, and each use goes out at once.`
      : `${t} is always allowed. Your Inhouse agent uses it without asking.`
  }
  if (level === 'approve') return `${t} needs approval. Your Inhouse agent asks before each use.`
  return `${t} is blocked. Your Inhouse agent won't use it.`
}

/**
 * The toast when the tools couldn't be read again after a change: `saved`, the hub took it (the rows show the new
 * levels, and the tab's Retry reads them); else the confirm failed too, and what holds is unknown (a lost answer may
 * still have saved).
 */
export function unreadToast(changes: readonly Change[], saved: boolean): string {
  return saved
    ? `${savedToast(changes)} The page couldn't read the levels again.`
    : "The change may not have been saved, and the page couldn't read the levels again."
}

/** Said above the rows, with Retry, while the levels couldn't be read again after a change. */
export const UNREAD_LINE = "The levels couldn't be read again, so they may be out of date."


/** The toast when some or all of the changes didn't save, naming each tool that didn't change. */
export function unchangedToast(missed: readonly Change[]): string {
  const names = missed.map(c => c.row.title)
  return names.length === 1
    ? `${names[0]} didn't change. The page shows how it's set now.`
    : `These didn't change: ${listOf(names)}. The page shows how they're set now.`
}

/** What a change shows when Shopify isn't on: its own tag (Paused, Not yet), else Off; null when Shopify is on and the switch shows. */
export const heldOf = (readTag: string): string | null => (readTag === 'On' ? null : readTag === 'Paused' ? 'Paused' : readTag === 'Not yet' ? 'Not yet' : 'Off')
