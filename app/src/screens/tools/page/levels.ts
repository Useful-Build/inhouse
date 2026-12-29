// A connector's Permissions tab: its actions (a tool server's tools) in two groups, each at one of three levels. The pure
// rules, apart from React so a test can pin each: the level a stored mode means, the mode route 169 takes for a level,
// the groups, a group's level (Mixed when its tools differ), a bulk change and what the toast says.
//
// The levels map onto the hub's modes (decision 0033) with no new mode:
//  - Always allow: `read` for a read-only tool (it runs as a read), `write` for any other (it runs without a card, each
//    use going out at once). A tool the server added after connect is a write until an Admin allows it as one that only
//    reads (`newReads`), which sends `read`.
//  - Ask first: `ask` (a card for every use).
//  - Block: `off`.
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

/** On the row of an action that spends money or the connection's credits. */
export const SPENDS = 'Spends money or credits'
/** Why an action that spends has no Always allow (the hub refuses it too). */
export const SPENDS_NOTE = 'It spends money or credits, so it always asks'
/** On the row of an action that changes many records in one call, and why it has no Always allow. */
export const BULK = 'Changes many items at once'
export const BULK_NOTE = 'It changes many items at once, so it always asks'
/** On a group's Always allow, when some of its actions always ask. */
export const SPENDS_GROUP_NOTE = 'Always allow. Actions that spend money or credits keep asking'
export const ALWAYS_ASK_GROUP_NOTE = 'Always allow. Actions that spend or change many items at once keep asking'
/** Whether the tool spends. */
export const spends = (r: Pick<PermRow, 'tool'>): boolean => r.tool.spends === true
/** Whether the tool changes many records in one call. */
export const isBulk = (r: Pick<PermRow, 'tool'>): boolean => r.tool.bulk === true
/** Whether the tool can't be set to Always allow. */
export const alwaysAsks = (r: Pick<PermRow, 'tool'>): boolean => spends(r) || isBulk(r)

/** The three levels in the order they read, with what each one means. */
export const LEVELS: readonly { level: Level; label: string; means: string; icon: string }[] = [
  { level: 'allow', label: 'Always allow', means: 'Inhouse goes ahead without asking.', icon: 'check_circle' },
  { level: 'approve', label: 'Ask first', means: 'It waits for your approval each time.', icon: 'front_hand' },
  { level: 'blocked', label: 'Block', means: 'It never does this, even if asked.', icon: 'block' },
]
/** A level's color where it holds: green for Always allow, red for Block. */
export const LEVEL_TONE: Readonly<Record<GroupLevel, string>> = { allow: 'text-level-allow', approve: 'text-foreground', blocked: 'text-level-block', mixed: 'text-muted-foreground' }
/** How a level, or Mixed, shows on a row or a group. */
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
export const GROUP_TITLE: Readonly<Record<Kind, string>> = { read: 'Reads', write: 'Changes' }

/** A tool as a row of a group. */
export interface PermRow {
  name: string
  title: string
  /** The line under the title: the tool's description, or what it waits for while the connection can't be read. */
  text: string
  kind: Kind
  /** Where it stands; null while it waits for review or is hidden since it changed (`status` says which). */
  level: Level | null
  /** An Admin can set it now: it's confirmed, shown and the connection can be read. */
  settable: boolean
  /** Shown in place of a level: it's new and waits for its first review, or it changed and is held back. */
  status: 'New' | 'Changed' | null
  /** The server added it and no admin has set its level yet: it keeps its switch and says it's new. */
  added: boolean
  /** A reviewed manifest classes it destructive. */
  destructive: boolean
  /** A line under the name in a review: the tool is new since the last confirm, or its text changed. */
  note: string | null
  tool: ConnectionTool
}
/** A tool the agent can't use at all: it left the list, or it's outside our bounds. Never set. */
export interface NotUsedRow { name: string; title: string; reason: string; tool: ConnectionTool }
/** Whether a row offers the way into the review in place of its switch: an Admin's, on a new action or a changed one. */
export const offersReview = (row: Pick<PermRow, 'status'>, admin: boolean): boolean => admin && row.status !== null
export interface Groups { read: PermRow[]; write: PermRow[]; notUsed: NotUsedRow[] }

/** What a row says while the connection can't be read: the tool is held, not blocked. */
const HELD: Record<'login' | 'key' | 'down', string> = { login: 'Waiting for a sign-in', key: 'Waiting for a new key', down: 'Unavailable now' }

/** The tools in their groups, each in the server's own order, which keeps what belongs together side by side; the ones the agent can't use apart. */
export function permissionGroups(tools: readonly ConnectionTool[], state: State): Groups {
  const lost = lostOf(state)
  const held = lost !== null ? HELD[lost] : null
  const out: Groups = { read: [], write: [], notUsed: [] }
  for (const t of tools) {
    const title = toolTitle(t)
    if (t.hidden === 'gone') { out.notUsed.push({ name: t.name, title, reason: "Inhouse can't use it. It isn't offered any more.", tool: t }); continue }
    if (t.hidden === 'rejected') { out.notUsed.push({ name: t.name, title, reason: refusalText(t.rejectedWhy), tool: t }); continue }
    const described = t.description.trim() !== '' ? t.description : ''
    const changed = t.hidden === 'changed'
    const level = changed ? null : levelOf(t.mode)
    const status = changed ? 'Changed' : level === null ? 'New' : null
    out[kindOf(t)].push({ name: t.name, title, text: held ?? described, kind: kindOf(t), level, settable: held === null && level !== null, status, added: t.added === true, destructive: t.class === 'destructive', note: null, tool: t })
  }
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

/** What's heard with the group's switch while a search is on: it sets the matches, and the rest stay. */
export function searchScope(kind: Kind, matches: number, total: number): string {
  const [one, many] = kind === 'read' ? ['read', 'reads'] : ['change', 'changes']
  const other = total - matches
  return `Sets the ${matches === 1 ? `one matching ${one}` : `${matches} matching ${many}`} only.${other === 1 ? ' The other one stays as it is.' : other > 1 ? ` The other ${other} stay as they are.` : ''}`
}

/**
 * A group shows its first SHOWN rows until Show all, but only past SHOWN + 1: one row is never hidden behind a button.
 * A row with a note (a tool the server added, or one that changed) is never folded away: those rows come first and
 * all show, so an Admin can't confirm a changed tool they never saw.
 */
export const SHOWN = 6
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
type Mode4 = 'read' | 'write' | 'ask' | 'off'
/** `mode`: what the pick meant when it was made, so a later list never turns a read's yes into a write's. */
type Picked = { defHash: string; level: Level; mode: Mode4 }
export type Picks = Readonly<Record<string, Picked>>

/**
 * The mode Confirm sends for a tool nobody picked, or null for one a review doesn't list (gone, left out). On connect
 * (`fresh`): the hub's own start (route 168's `start`). After it: a tool confirmed at this definition keeps its mode (a
 * confirm lasts the connection's life, so one an older rule stored `changed` with the same hash keeps it too); an
 * Admin's Blocked stays Blocked whatever its text now; any other new tool or changed text asks first. So a review
 * never turns a write On, or a blocked tool back on, by itself.
 */
export function reviewStart(t: ConnectionTool, fresh: boolean): Mode4 | null {
  if (t.hidden !== null && t.hidden !== 'changed') return null
  if (fresh) return t.start
  if (t.mode === 'off' && t.confirmedHash !== null) return 'off'
  if (t.confirmedHash === t.defHash && t.mode !== 'new') return t.mode
  return 'ask'
}

const pickOf = (t: ConnectionTool, picks: Picks): Picked | null => {
  const p = picks[t.name]
  // A read's pick goes once nothing says the tool is one, which the hash doesn't hold: nobody was asked about a write.
  return p !== undefined && p.defHash === t.defHash && !(p.mode === 'read' && t.class !== 'read' && t.readOnlyHint !== true) ? p : null
}

/** The picks after a change (one row or a group's switch). */
export function withPicks(picks: Picks, changes: readonly Change[]): Picks {
  const next = { ...picks }
  for (const c of changes) next[c.row.name] = { defHash: c.row.tool.defHash, level: c.level, mode: modeOf(c) }
  return next
}

/** The note a review row carries: why it is being reviewed again. A `changed` tool with the same text needs none. */
function noteOf(t: ConnectionTool): string | null {
  if (t.added === true && t.hidden === null) return 'The server added this action since you last confirmed. It waits for your approval each time.'
  if (t.hidden === 'changed' && t.confirmedHash !== null && t.confirmedHash !== t.defHash) return "This action's description or inputs changed since you last confirmed it. Read it again."
  return null
}

/** The review's rows, in the Permissions tab's groups, each group in the server's own order, each at its pick or where Confirm would leave it. Every one can be set. */
export function reviewGroups(tools: readonly ConnectionTool[], picks: Picks): Pick<Groups, 'read' | 'write'> {
  const fresh = firstConnect(tools)
  const out: Pick<Groups, 'read' | 'write'> = { read: [], write: [] }
  for (const t of tools) {
    const start = reviewStart(t, fresh)
    if (start === null) continue
    const level = pickOf(t, picks)?.level ?? levelOf(start)!
    out[kindOf(t)].push({ name: t.name, title: toolTitle(t), text: t.description.trim() !== '' ? t.description : '', kind: kindOf(t), level, settable: true, status: null, added: false, destructive: t.class === 'destructive', note: noteOf(t), tool: t })
  }
  return out
}

/**
 * What Confirm sends: exactly the level each row shows. On connect with nothing moved from its start, the hub's own
 * defaults, as before. Else every listed tool once, at its hash: one nobody moved keeps `reviewStart`'s mode exactly,
 * a moved one takes the mode it was picked with (Always allow on a write is `write`; the hub still holds it to its class,
 * the Members mark and the volume cap).
 */
export function reviewConfirm(tools: readonly ConnectionTool[], picks: Picks):
  { defaults: { name: string; defHash: string }[] } | { tools: { name: string; defHash: string; mode: Mode4 }[] } {
  const fresh = firstConnect(tools)
  const listed = tools.flatMap(t => { const start = reviewStart(t, fresh); return start === null ? [] : [{ t, start }] })
  const moved = ({ t, start }: { t: ConnectionTool; start: Mode4 }): Mode4 | null => { const p = pickOf(t, picks); return p !== null && p.level !== levelOf(start) ? p.mode : null }
  if (fresh && !listed.some(x => moved(x) !== null)) return { defaults: defaultTools(tools) }
  return { tools: listed.map(x => ({ name: x.t.name, defHash: x.t.defHash, mode: moved(x) ?? x.start })) }
}

/** A group's level from the rows that have one: Mixed when they differ, null when none has one. */
export function groupLevel(rows: readonly PermRow[]): GroupLevel | null {
  const levels = new Set(rows.flatMap(r => (r.level !== null ? [r.level] : [])))
  if (levels.size === 0) return null
  return levels.size === 1 ? [...levels][0]! : 'mixed'
}

/** One tool to set to a level. `mode`: the mode itself, for an undo or a new read: a level can stand for more than one. */
export interface Change { row: PermRow; level: Level; mode?: 'read' | 'write' | 'ask' | 'off' }
const modeOf = (c: Change) => c.mode ?? modeFor(c.row.tool, c.level)
/** The changes that put each tool back where it was. One waiting for its first review had no level to go back to. */
export const undoOf = (changes: readonly Change[]): Change[] =>
  changes.flatMap(({ row }) => (row.level === null || row.tool.mode === 'new' ? [] : [{ row, level: row.level, mode: row.tool.mode }]))

/** A whole group to one level: every tool an Admin can set that isn't there yet, less those that spend for Always allow. Each still goes through route 169's checks. */
export function bulkChanges(rows: readonly PermRow[], level: Level): Change[] {
  return rows.filter(r => r.settable && r.level !== level && !(level === 'allow' && alwaysAsks(r))).map(row => ({ row, level }))
}

/**
 * Whether the server added the action after connect and marks it read-only: still `added`, or set by an Admin since and
 * classed a write in spite of its mark, which only the hub's rule for a late tool does. Never where a reviewed manifest
 * classes the tools (`manifest`): the server's own mark counts for nothing there, and the hub refuses it as a read.
 */
export const lateRead = ({ tool: t }: Pick<PermRow, 'tool'>, manifest: boolean): boolean =>
  !manifest && t.hidden === null && t.readOnlyHint === true && !alwaysAsks({ tool: t }) && (t.added === true || t.class !== 'read')
/** The late reads at Ask first, each to Always allow as a read: what "Allow the N that only read" lists and sends, never a write. */
export const newReads = (rows: readonly PermRow[], manifest: boolean): Change[] =>
  rows.filter(r => r.settable && r.level === 'approve' && lateRead(r, manifest)).map(row => ({ row, level: 'allow', mode: 'read' }))

/** Route 169's tools for the changes, at the hashes the page read. */
export function confirmTools(changes: readonly Change[]): { name: string; defHash: string; mode: 'read' | 'write' | 'ask' | 'off' }[] {
  return changes.map(c => ({ name: c.row.name, defHash: c.row.tool.defHash, mode: modeOf(c) }))
}

/**
 * The tools as they stand once the changes are saved: what the rows show while the save is on its way. Only the mode
 * moves; every other field stays as read, so the read after the save replaces it whole.
 */
export function withLevels(tools: readonly ConnectionTool[], changes: readonly Change[]): ConnectionTool[] {
  const to = new Map(changes.map(c => [c.row.name, modeOf(c)]))
  return tools.map(t => { const m = to.get(t.name); return m === undefined ? t : { ...t, mode: m } })
}

/** A change that lets a write run without a card: the Admin says so once before it's saved. */
export const turnsOnWrites = (changes: readonly Change[]): Change[] => changes.filter(c => modeOf(c) === 'write')
/** The changes that stop something Inhouse does: asked about too, since what waits for approval then never goes out. */
export const blocksWrites = (changes: readonly Change[]): Change[] => changes.filter(c => c.level === 'blocked' && c.row.kind === 'write')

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

/**
 * Why actions ask first when their server added them after it was connected (often because it renamed them): nobody here
 * has set them yet, and its own word that one only reads doesn't count. Null when there are none.
 */
export function addedLine(rows: readonly Pick<PermRow, 'added'>[], name: string): string | null {
  const n = rows.filter(r => r.added).length
  if (n === 0) return null
  return `${n === 1 ? '1 action is' : `${n} actions are`} new since ${name} was connected. Inhouse asks first, even to read, until an admin changes ${n === 1 ? 'it' : 'them'}.`
}

/** Why the button stands there for late reads an Admin has set to Ask first, or left there in a review. Null when there are none. */
export function askingReadsLine(reads: readonly { row: Pick<PermRow, 'added'> }[], name: string): string | null {
  const n = reads.filter(c => !c.row.added).length
  if (n === 0) return null
  return n === 1 ? `1 action only reads but asks first. ${name} added it after it was connected.` : `${n} actions only read but ask first. ${name} added them after it was connected.`
}

/** The toast once every change is saved. Changes to different levels are an undo of a group that was Mixed. */
export function savedToast(changes: readonly Change[]): string {
  if (changes.some(c => c.level !== changes[0]!.level)) return `${changes.length} actions are back to what they were.`
  const [one, many] = { allow: ['is always allowed', 'are always allowed'], approve: ['asks first', 'ask first'], blocked: ['is blocked', 'are blocked'] }[changes[0]!.level]!
  return changes.length === 1 ? `${changes[0]!.row.title} ${one}.` : `${changes.length} actions ${many}.`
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

/** One line of "What Inhouse can do here": a level and the actions at it, or that nothing can be changed. */
export interface CanLine { key: Level | 'none'; icon: string; title: string; text: string; count: number | null }
const CAN_TITLE: Readonly<Record<Level, string>> = { allow: 'On its own', approve: 'Asks first', blocked: 'Never' }
/** The most actions a line names before it counts the rest. */
const NAMED = 6

/** A title inside a sentence: its first letter goes lower, unless it starts with a name ("SMS sends", "Larkdesk search"). */
const inSentence = (title: string, connector: string): string => {
  const first = title.split(/\s/, 1)[0]!
  return /^[A-Z][a-z]*$/.test(first) && !connector.toLowerCase().includes(first.toLowerCase()) ? title.charAt(0).toLowerCase() + title.slice(1) : title
}

/** The levels that hold at least one action, each with its actions, from the rows that have a level. `writes`: it has changes at all. */
export function canLines(rows: readonly { title: string; level: Level | null }[], writes: boolean, name: string): CanLine[] {
  const lines = LEVELS.flatMap(({ level, icon }): CanLine[] => {
    const at = rows.filter(r => r.level === level).map(r => r.title)
    if (at.length === 0) return []
    const named = at.length > NAMED ? at.slice(0, NAMED - 1) : at
    const text = named.map((t, i) => (i === 0 ? t : inSentence(t, name))).join(', ')
    return [{ key: level, icon, title: CAN_TITLE[level], text: at.length > named.length ? `${text} and ${at.length - named.length} more` : text, count: at.length }]
  })
  return lines.length > 0 && !writes ? [...lines, readOnlyLine(name)] : lines
}
/** A connector with nothing to change. */
export const readOnlyLine = (name: string): CanLine => ({ key: 'none', icon: 'lock', title: "Can't change anything", text: `${name} is read only for your agent`, count: null })
