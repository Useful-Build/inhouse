// The mock's saved state (only known shapes are read back), what the server would keep, and the run types.
import type { DemoImages } from './mock-images'
import { memoryWaiting, problems } from './data'
import type { WaitingLine } from './data'
import { madeSkillBody } from './made-skill'
import type { TraceKey } from './data'
import type { MessagePart } from '../../shared/contract/chat'
import type { ChatEvent, MemberRecord, MemberRole, AgentState, ChatSendInput, LiveFrame, RunFrame, ClockTime, Instant, RoutineCard, RoutineRun, SetAsideReason, SetAsideRecord, BrandSkillVisibility, SkillDef, StampRecord, MemoryLine } from './types'
import { CHAT_TITLE_MAX } from './types'
import { shownClock, shownDateTimeIn, shownTimeOn } from './upgrade-times'
import { DEMO_START, demoDayAt } from './demo-clock'
import { instantOf } from '../lib/format'
import type { JobOutcome } from '../../shared/contract/jobs'
import type { HelperWork } from '../../shared/contract/runs'
import type { TraceHelper, TraceOutcome } from '../../shared/contract/trace'
import { stepOf } from '../../shared/step-label'
import { MEMBER_ID_PATTERN } from '../../shared/contract/settings-table'
import { hasDraft } from '../state/derive'
import { memberIdOf, initialState, SAMPLE_MEMBERS, idOfBy, DATA, DEMO_MARK, ID_BY_NAME, isSlackPost, RUNS_KEY, CONNECTIONS_KEY } from './mock-data'
import type { Made } from './mock-connections'
import type { ToolDetail } from './types'

// ---------- saved state: keep only known shapes ----------

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): v is string => typeof v === 'string'
const isArr = (v: unknown): v is unknown[] => Array.isArray(v)
/** A record keeping only the entries whose value passes `ok`. */
const recOf = <T,>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> =>
  isRec(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => ok(x))) as Record<string, T> : {}
const flagsOf = (v: unknown) => recOf(v, (x): x is true => x === true)
const hasStrs = (o: unknown, keys: string[]): o is Rec => isRec(o) && keys.every(k => str(o[k]))

/**
 * What an earlier visit connected in the demo: the Tools list's rows (shown at once) and the connections themselves (loaded
 * with their module), and the sample's connections it removed.
 */
export interface SavedConnections { rows: Record<string, ToolDetail>; made: Record<string, Made>; removed: string[] }
/** The saved connections, only the ones whose pieces agree with their id; anything else is left out, with a line in the console. */
export function readSavedConnections(): SavedConnections {
  const none: SavedConnections = { rows: {}, made: {}, removed: [] }
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(CONNECTIONS_KEY) ?? 'null')
    if (!isRec(raw) || raw.v !== 1 || !isRec(raw.rows) || !isRec(raw.made)) return none
    const made: Record<string, Made> = {}
    const rows: Record<string, ToolDetail> = {}
    for (const [id, m] of Object.entries(raw.made)) {
      const row = raw.rows[id]
      if (!isRec(m) || !isRec(m.detail) || m.detail.id !== id || !isArr(m.tools) || !isRec(row) || !isRec(row.connection) || row.connection.id !== id) { console.warn(`Inhouse demo: dropped a saved connection it could not read: ${id}.`); continue }
      made[id] = m as unknown as Made
      rows[id] = row as unknown as ToolDetail
    }
    // Saved before a remove was possible: nothing removed.
    const removed = isArr(raw.removed) ? raw.removed.filter(str).filter(id => !Object.hasOwn(rows, id)) : []
    return { rows, made, removed }
  } catch (e) { console.warn('Inhouse demo: could not read the saved connections.', e); return none }
}

const SET_ASIDE: SetAsideReason[] = ['snoozed', 'dismissed', 'declined', 'done']
/** The id for the next routine created in a chat: one past the highest so far. Deleted ones stay in `routinesExtra`, so ids never repeat. */
export const nextChatRoutineId = (extra: RoutineCard[]) =>
  `routine-chat-${extra.reduce((m, r) => Math.max(m, Number(/^routine-chat-(\d+)$/.exec(r.id)?.[1] ?? 0)), 0) + 1}`
const isInstant = (x: unknown): x is Instant => isRec(x) && str(x.iso) && typeof x.ms === 'number' && Date.parse(x.iso) === x.ms

// ---------- a state saved in the old format: times as they showed ("8:03 AM" with a minute), amounts and dates as text ----------

/** When, from a record saved now (`at` an instant) or in the old format (`at` shown, `atMin` its minute on the demo's Monday). */
const savedAt = (r: Rec): Instant | null => (isInstant(r.at) ? r.at : str(r.at) && typeof r.atMin === 'number' ? demoDayAt(r.atMin) : null)
/** The real time of a record saved now (`loggedAt`) or in the old format (`ms`). */
const savedLoggedAt = (r: Rec): Instant | null => (isInstant(r.loggedAt) ? r.loggedAt : typeof r.ms === 'number' && Number.isFinite(r.ms) ? instantOf(r.ms) : null)
/** A pause saved now (an instant) or in the old format ("8:03 AM"). */
const savedPause = (v: unknown): Instant | null => (isInstant(v) ? v : str(v) ? shownTimeOn(v, DEMO_START) : null)
/** A routine card's time saved now or in the old format ("7:00 AM"). */
const savedClock = (v: unknown): ClockTime | null => {
  if (isRec(v) && Number.isInteger(v.hour) && Number.isInteger(v.minute) && (v.hour as number) >= 0 && (v.hour as number) < 24 && (v.minute as number) >= 0 && (v.minute as number) < 60) return { hour: v.hour as number, minute: v.minute as number }
  return str(v) ? shownClock(v) : null
}
/** A routine card's next run saved now or in the old format ("Next run Mon, Nov 23 at 7:00 AM", in the demo's year). */
const savedNext = (v: unknown): Instant | null => (isInstant(v) ? v : str(v) ? shownDateTimeIn(v, DEMO_START) : null)
/** A routine made in a chat, saved now or in the old format. */
const savedRoutine = (r: unknown): RoutineCard | null => {
  if (!hasStrs(r, ['id', 'name', 'freq', 'day', 'note', 'what'])) return null
  const time = savedClock(r.time), next = savedNext(r.next)
  const times = Array.isArray(r.times) ? r.times.map(savedClock) : []
  const more = times.length > 1 && times.length <= 6 && times.every(t => t !== null) ? { times: times as ClockTime[] } : {}
  return time && next ? { id: r.id as string, name: r.name as string, freq: r.freq as string, day: r.day as string, time, ...more, next, note: r.note as string, what: r.what as string, ...(typeof r.rev === 'number' && Number.isInteger(r.rev) && r.rev >= 1 ? { rev: r.rev } : {}) } : null
}
/** A stamp (when and who), saved now or in the old format. */
const savedStamp = (x: unknown, idOf: (by: string) => string): StampRecord | null => {
  if (!isRec(x) || !str(x.by) || !x.by.trim()) return null
  const at = savedAt(x)
  return at ? { at, by: idOf(x.by) } : null
}
/** The entries of a saved record that `conv` keeps; `onDrop` hears the key of each it can't. */
const recConv = <T,>(v: unknown, conv: (x: unknown) => T | null, onDrop: (key: string) => void): Record<string, T> =>
  isRec(v) ? Object.fromEntries(Object.entries(v).flatMap(([k, x]) => { const c = conv(x); if (c === null) onDrop(k); return c === null ? [] : [[k, c]] })) : {}

// ---------- what the server would keep: members, photos and every record's `rev` ----------

export type EndedJobRecord = { outcome: JobOutcome; endedAt: Instant; cost: { minor: number; currency: string }; noticeId?: string }
const JOB_OUTCOMES: readonly JobOutcome[] = ['done', 'budget', 'cancelled', 'failed']
const isEndedJobRecord = (x: unknown): x is EndedJobRecord =>
  isRec(x) && JOB_OUTCOMES.includes(x.outcome as JobOutcome) && isInstant(x.endedAt)
  && isRec(x.cost) && typeof x.cost.minor === 'number' && Number.isFinite(x.cost.minor) && str(x.cost.currency)
  && (x.noticeId === undefined || str(x.noticeId))
/**
 * The mock's stand-in for the Worker's tables, saved beside the state. Roles, photos, removals and invitations moved out
 * of `AgentState.settings` (`p:`, `photo:`): the contract no longer lets a setting hold them. A saved support grant (one
 * door took it out) is dropped when read.
 * `revs` is each record's revision, `member:<id>`, `setting:<key>`, `routine:<id>`, `memory:<key>`, `file:<id>`;
 * a record with no entry has its first revision (a setting never set has 0).
 */
export interface Server {
  roles: Record<string, MemberRole>
  /** A photo as a data URL, or null once removed. A member with no entry keeps the sample photo. */
  photos: Record<string, string | null>
  /** The brand's logo as a data URL, or null. */
  logo: string | null
  removed: Record<string, true>
  invited: MemberRecord[]
  revs: Record<string, number>
  /**
   * What waits for an OK, oldest first: a new team fact (the e2e fixtures seed them), or a change to one of the team's
   * own lines, under that line's key. And the lines approved since: a new one joins the team's memory, a changed one
   * takes its line's place. Each line's rev is its first; `revs` moves it.
   */
  memoryWaiting: WaitingLine[]
  memoryApproved: MemoryLine[]
  /** Each decision on what waited, by `<key>@<the rev it was made at>`: true when approved. */
  memoryDecided: Record<string, boolean>
  /** The sample's own skills deleted (by name), and when one was last changed in a chat. */
  skillsDeleted: Record<string, true>
  skillsChanged: Record<string, Instant>
  /** When each deleted Library file was deleted. */
  filesDeleted: Record<string, Instant>
  /** The sample's own skills whose sharing a person changed (by name), over the sample's own. */
  skillsSharing: Record<string, BrandSkillVisibility>
  /** When the person last opened each chat (`openedChat`), by id, over the sample's own `openedAt`. */
  chatsOpened: Record<string, Instant>
  /** Each paused tool's newest pause: who paused it and when (the audit line's word). */
  toolPauses: Record<string, { by: string; at: Instant }>
}
/** What the mock says to someone without `approveMemory` (the server's matrix refuses routes 77 and 78 the same way). */
export const WAITING_REFUSED = 'Only admins can see what waits for approval.'
/** What the mock says to a Member who picks or saves Slack channels (the server's matrix refuses routes 74 and 75 the same way). */
export const NOTIFY_REFUSED = 'Only admins can change the channel list.'
/** What the mock says to a "View as" Member for a write the server's matrix lets only an admin make. */
export const ADMIN_ONLY = 'Only admins can do this.'
export const DECIDING_REFUSED = 'Only admins can decide on what waits for approval.'
/** A saved team line (hand-checked, so the mock doesn't carry zod's runtime; memory.ts holds the schema). */
const isTeamLine = (l: unknown): l is MemoryLine =>
  isRec(l) && str(l.key) && l.key.length > 0 && str(l.text) && l.text.length > 0 && str(l.source)
  && typeof l.rev === 'number' && Number.isInteger(l.rev) && l.rev >= 1 && (l.at === undefined || isInstant(l.at))
/** The saved line with only the fields a team line carries (no forgotten or waiting mark: where it's kept says that). */
const teamLineOf = (l: MemoryLine): MemoryLine => ({
  key: l.key, text: l.text, source: l.source, ...(l.at ? { at: l.at } : {}), rev: l.rev, scope: 'brand',
  ...(isRec(l.previous) && str(l.previous.text) && str(l.previous.approvedBy) && isInstant(l.previous.at) ? { previous: l.previous } : {}),
})
/** The same for a line that waits, with what is proposed on it. */
const waitingLineOf = (l: WaitingLine): WaitingLine => ({ ...teamLineOf(l), ...(str(l.note) ? { note: l.note } : {}), ...(str(l.proposed) ? { proposed: l.proposed } : l.retiring === true ? { retiring: true as const } : {}) })
/** A first-run server: the sample team. */
export const defaultServer = (): Server => ({
  roles: {}, photos: {}, logo: null, removed: {}, invited: [], revs: {}, memoryWaiting, memoryApproved: [], memoryDecided: {}, skillsDeleted: {}, skillsChanged: {}, filesDeleted: {}, skillsSharing: {}, chatsOpened: {}, toolPauses: {},
})
export const isRole = (x: unknown): x is MemberRole => x === 'member' || x === 'admin'
/** A saved invited member: the shape of a `MemberRecord` (hand-checked, so the mock doesn't carry zod's runtime; members.ts holds the schema). */
const isMemberRecord = (m: unknown): m is MemberRecord =>
  isRec(m) && str(m.id) && MEMBER_ID_PATTERN.test(m.id) && str(m.name) && m.name.trim().length >= 1 && m.name.length <= 80
  && (m.email === null || str(m.email)) && (m.title === null || str(m.title)) && isRole(m.role)
  && (m.status === 'invited' || m.status === 'active' || m.status === 'removed') && (m.photo === null || str(m.photo))
  && typeof m.rev === 'number' && Number.isInteger(m.rev) && m.rev >= 1
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** An invitation as the server would take it: a name and a job title of 1 to 80 characters trimmed, an email, a role, and nothing else. */
export const readInvite = (v: unknown): { name: string; email: string; title?: string; role: MemberRole } | null => {
  if (!isRec(v) || Object.keys(v).some(k => !['name', 'email', 'title', 'role'].includes(k))) return null
  if (!str(v.name) || !str(v.email) || !isRole(v.role)) return null
  const name = v.name.trim(), title = v.title === undefined ? undefined : str(v.title) ? v.title.trim() : null
  if (name.length < 1 || name.length > 80 || !EMAIL.test(v.email) || v.email.length > 254 || title === null || (title !== undefined && (title.length < 1 || title.length > 80))) return null
  return { name, email: v.email, ...(title !== undefined ? { title } : {}), role: v.role }
}
const sampleIdOf = (key: string, prefix: string) => (key.startsWith(prefix) ? memberIdOf(key.slice(prefix.length)) : null)
/** A saved server, or null for one that isn't (a demo saved in the old format has none: the legacy keys convert in `sanitize`). */
const savedServer = (v: unknown): Server => {
  const out = defaultServer()
  if (!isRec(v)) return out
  return {
    roles: recOf(v.roles, isRole),
    photos: recOf(v.photos, (x): x is string | null => str(x) || x === null),
    logo: str(v.logo) ? v.logo : null,
    removed: flagsOf(v.removed),
    invited: (isArr(v.invited) ? v.invited : []).filter(isMemberRecord),
    revs: recOf(v.revs, (x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0),
    memoryWaiting: (isArr(v.memoryWaiting) ? v.memoryWaiting : []).filter(isTeamLine).map(waitingLineOf),
    memoryApproved: (isArr(v.memoryApproved) ? v.memoryApproved : []).filter(isTeamLine).map(teamLineOf),
    memoryDecided: recOf(v.memoryDecided, (x): x is boolean => typeof x === 'boolean'),
    skillsDeleted: flagsOf(v.skillsDeleted),
    skillsChanged: recOf(v.skillsChanged, isInstant),
    filesDeleted: recOf(v.filesDeleted, isInstant),
    skillsSharing: recOf(v.skillsSharing, (x): x is BrandSkillVisibility => x === 'private' || x === 'team'),
    chatsOpened: recOf(v.chatsOpened, isInstant),
    toolPauses: recOf(v.toolPauses, (x): x is { by: string; at: Instant } => isRec(x) && str(x.by) && isInstant(x.at)),
  }
}

/** A saved demo as it loads. */
export interface Loaded {
  server: Server
  state: AgentState
  /** When this demo started (epoch ms): the demo clock counts from it. A demo control, not agent state: saved beside the state. */
  startedAt: number
  /** Whether the saved demo carried its own start. False: the clock starts now and isn't saved yet. */
  started: boolean
  /** Seeded jobs ended by Pause, Delete or Cancel, saved beside the state so reload keeps them stopped without changing Server/read(). */
  endedJobs: Record<string, EndedJobRecord>
}

/**
 * The saved demo, keeping only known shapes. An entry it can't read (or convert from an older shape) is dropped and named
 * in one console warning; an entry that names a routine that no longer exists is dropped on purpose, without one.
 */
export const sanitize = (raw: unknown): Loaded => {
  if (!isRec(raw)) { const startedAt = Date.now(); return { state: initialState(), server: defaultServer(), startedAt, started: false, endedJobs: {} } }
  const started = typeof raw.demoStartedAt === 'number' && Number.isFinite(raw.demoStartedAt)
  const demoStartedAt = started ? raw.demoStartedAt as number : Date.now()
  const dropped: string[] = []
  const drop = (where: string) => { dropped.push(where) }
  /** The items of a saved list that `conv` keeps; the index of each it can't is dropped as `field[i]`. */
  const listConv = <T,>(field: string, v: unknown, conv: (x: unknown) => T | null): T[] =>
    (isArr(v) ? v : []).flatMap((x, i) => { const c = conv(x); if (c === null) drop(`${field}[${i}]`); return c === null ? [] : [c] })
  const server = savedServer(raw.server)
  const knownIds = new Set([...SAMPLE_MEMBERS.map(m => m.id), ...server.invited.map(m => m.id)])
  const unknownBy = new Set<string>()
  const byId = (by: string) => idOfBy(by, knownIds, n => unknownBy.add(n))
  const approved: AgentState['approved'] = {}
  for (const [id, r] of Object.entries(isRec(raw.approved) ? raw.approved : {})) {
    const at = isRec(r) ? savedAt(r) : null, loggedAt = isRec(r) ? savedLoggedAt(r) : null
    if (!hasStrs(r, ['by', 'title', 'doneText']) || !(r.by as string).trim() || !at || !loggedAt) { drop(`approved.${id}`); continue }
    approved[id] = { at, by: byId(r.by as string), loggedAt, title: r.title as string, doneText: r.doneText as string, partial: r.partial === true }
  }
  const routinesExtra = listConv('routinesExtra', raw.routinesExtra, savedRoutine)
    // An id twice keeps the first.
    .filter((r, i, all) => all.findIndex(x => x.id === r.id) === i)
  // Routine entries and runs that name no routine are dropped.
  const known = (id: string) => DATA.routines.some(r => r.id === id) || routinesExtra.some(r => r.id === id)
  const paused = savedPause(raw.paused)
  if (paused === null && raw.paused !== null && raw.paused !== undefined) drop('paused')
  // Earlier a role (`p:<id>`) and a photo (`photo:<id>`) were settings: they move to the server.
  const legacy = recOf(raw.settings, str)
  for (const [k, v] of Object.entries(legacy)) {
    const role = sampleIdOf(k, 'p:'), photo = sampleIdOf(k, 'photo:')
    if (role && !server.roles[role]) server.roles[role] = v === 'Admin' ? 'admin' : 'member'
    if (photo && !(photo in server.photos)) server.photos[photo] = v === '' ? null : v
  }
  // An approval rule's approver saved by name converts to the member id (or `anyone`).
  const settings: Record<string, string> = raw.settings === undefined ? { ...DEMO_MARK } : {}
  for (const [k, v] of Object.entries(legacy)) {
    if (k.startsWith('p:') || k.startsWith('photo:')) continue
    if (/^a:\d+$/.test(k)) { const a = v === 'Anyone who approves' ? 'anyone' : v.startsWith('m_') ? v : ID_BY_NAME.get(v); if (a && (a === 'anyone' || knownIds.has(a))) settings[k] = a; else drop(`settings.${k}`); continue }
    settings[k] = v
  }
  const toggles = raw.toggles === undefined ? { 't:websearch': true } : recOf(raw.toggles, (x): x is boolean => typeof x === 'boolean')
  delete toggles['d:support']
  // What the demo once offered and no longer does: a saved approval, send or note on a problem that has no draft
  // (the reorder, the Kestrel chase and the customer emails are findings now), or a note on a Slack post (it has no edit),
  // is dropped on purpose, so a reload doesn't say "Reorder of 600 sent to Kestrel Supply" to someone who approved it before.
  const moved = (id: string) => { const p = DATA.problems.find(x => x.id === id); return !!p && !hasDraft(p) }
  const noEdit = (id: string) => moved(id) || problems.some(x => x.id === id && isSlackPost(x))
  for (const id of Object.keys(approved)) if (moved(id)) delete approved[id]
  const kept = <T,>(v: Record<string, T>, ok: (id: string) => boolean = id => !moved(id)): Record<string, T> => Object.fromEntries(Object.entries(v).filter(([id]) => ok(id)))
  const state: AgentState = {
    approved,
    sent: kept(flagsOf(raw.sent)),
    undone: recConv(raw.undone, x => savedStamp(x, byId), k => drop(`undone.${k}`)),
    edits: kept(recOf(raw.edits, str), id => !noEdit(id)),
    paused,
    toggles,
    routinesExtra,
    // A chat's own skill is the viewer's (`madeByMe`), also one saved before the flag came in, and it has instructions to show, also one saved before they came in.
    skillsExtra: listConv('skillsExtra', raw.skillsExtra, r => (hasStrs(r, ['n', 'd', 'icon', 'by', 'used']) && !!(r.by as string).trim() && [0, 1, 2].includes(r.need as number) ? { madeByMe: true, ...r, body: typeof r.body === 'string' ? r.body : madeSkillBody(r.d as string) } as SkillDef : null)),
    toolPaused: flagsOf(raw.toolPaused),
    forgot: flagsOf(raw.forgot),
    settings,
    // The old notificationsRead / notificationRead flags are dropped: their notifications show unread once more.
    readNotices: flagsOf(raw.readNotices),
    libraryDeleted: flagsOf(raw.libraryDeleted),
    setAside: recConv(raw.setAside, (x): SetAsideRecord | null => {
      if (!isRec(x) || !SET_ASIDE.includes(x.reason as SetAsideReason)) return null
      const stamp = savedStamp(x, byId), loggedAt = savedLoggedAt(x)
      if (x.asked !== undefined && (x.reason !== 'done' || typeof x.asked !== 'boolean')) return null
      return stamp && loggedAt ? { reason: x.reason as SetAsideReason, asked: x.asked, ...stamp, loggedAt } : null
    }, k => drop(`setAside.${k}`)),
    routinesDeleted: Object.fromEntries(Object.keys(flagsOf(raw.routinesDeleted)).filter(known).map(id => [id, true as const])),
    routinesPurged: Object.fromEntries(Object.keys(flagsOf(raw.routinesPurged)).filter(known).map(id => [id, true as const])),
    // In the order `runRoutine` writes a run, so a state saved now loads as it was saved.
    routineRuns: listConv('routineRuns', (isArr(raw.routineRuns) ? raw.routineRuns : []).filter(r => !isRec(r) || !str(r.routine) || known(r.routine)), (r): RoutineRun | null => {
      if (!hasStrs(r, ['routine']) || !(r.trace === undefined || str(r.trace)) || !(r.result === undefined || str(r.result))) return null
      const at = savedAt(r)
      return at ? { routine: r.routine as string, at, ...(r.result !== undefined ? { result: r.result as string } : {}), ...(r.trace !== undefined ? { trace: r.trace as string } : {}) } : null
    }),
    // managing chats. A started chat's title, pin and delete are kept until Reset demo: its id is unique per page load
    // (chatIds.ts), so it can't be taken by a newer chat, and the app keeps the chat itself across a reload.
    chatTitles: Object.fromEntries(Object.entries(recOf(raw.chatTitles, (x): x is string => str(x) && x.trim() !== '')).map(([k, t]) => [k, t.slice(0, CHAT_TITLE_MAX)])),
    chatPinned: flagsOf(raw.chatPinned),
    chatDeleted: flagsOf(raw.chatDeleted),
  }
  for (const n of unknownBy) dropped.push(`a person named "${n}" (taken as the signed-in person)`)
  if (dropped.length) console.warn(`Inhouse demo: dropped saved entries it could not read: ${dropped.join(', ')}.`)
  const endedJobs = recOf(raw.endedJobs, isEndedJobRecord)
  return { state, server, startedAt: demoStartedAt, started, endedJobs }
}


// ---------- the mock ----------

/** One beat of a script's helpers: one starts, one makes a step (a tool, as the SDK names it), or one ends with its finding. */
export type HelperBeat = { start: number } | { step: number; tool: string } | { end: number; outcome: 'done' | 'failed'; summary?: string }

export type Script = {
  /** The tools its steps call, as the SDK names them (`mcp__apps__orders_search`): their labels are the server's (shared/step-label.ts). */
  thinking: string[]
  /** Progress notes, note i sent just before step i (the chat shows each text as its own bubble while the turn is live,
   *  but a note just before a code mode call draws in the steps row). A note may be a table the agent showed on the way (it
   *  stays in place between the notes); a step may have none (`undefined`). */
  notes?: (MessagePart | undefined)[]
  delayMs: number
  parts: MessagePart[]
  trace: TraceKey
  after?: (info: RunInfo, replaces?: string) => void
  /** Awaited just before the answer's parts are shown: what makes the cards they name. */
  before?: () => Promise<void>
  /** Checked as the answer is about to be shown (not when it was planned): a part that replaces the whole answer and skips `after`. */
  refuse?: (replaces?: string) => MessagePart | null
  longJob?: { progressLabel: string; progressSteps?: { label: string; helpers: number }[]; carryOnText: string; trace: TraceKey }
  /**
   * Helpers the agent starts after its steps (`helper.started` after its `Agent` step, a helper's steps, `helper.ended`), one
   * beat each, as the server sends them: `list` gives each helper's name and work, a beat names a helper by its index.
   */
  helpers?: { list: readonly { name: string; work: HelperWork }[]; beats: readonly HelperBeat[] }
  /** Files the answer saves (demo-files.ts), each a `file` event after its parts, as the server sends one per saved output. */
  files?: readonly { fileId: string; name: string; bytes: number; contentType: string; preview?: { pages: number }; parts?: number }[]
  /** The pictures its last step makes. */
  images?: DemoImages
  /**
   * A check-back the answer sets (the product's check_back tool): once the turn ends done, the chat opens again by itself
   * `afterMs` later with a check-back turn whose answer is `then`. `note` is that turn's text (the server's own words,
   * never shown in the chat).
   */
  checkBack?: { afterMs: number; note: string; then: Script }
}

/** What a run replayed and made: its recorded trace, and the routine or skill it created (Regenerate updates those in place).
 *  `kept` is a routine an earlier run made that this failed run left standing: the next answer updates it in place, so it
 *  isn't made twice, but never takes it back (this run didn't make it). A failed run carries the earlier `skill` as its own. */
/**
 * A helper a demo turn started, as the server keeps it with the trace: its start and its end (`helper.ended.ms`) in ms
 * from the turn's start. The demo's recorded traces don't hold the turn's helpers, so they are added when it opens.
 */
export type HelperRun = { startMs: number; helper: TraceHelper; /** Its own steps. Absent on a run saved before they were kept. */ steps?: { ms: number; tool: string }[] }
/** `title`: what the steps window says of a turn the product wrote itself (shared/server-turn-text.ts), in place of the recorded question. */
export type RunInfo = { trace: TraceKey; title?: string; routine?: string; kept?: string; skill?: string; helpers?: HelperRun[]; outcome?: TraceOutcome }

/** The contract's HELPER_SUMMARY_MAX_CHARS, written here so the demo's entry loads no contract module that builds zod. */
const HELPER_FINDING_MAX = 140
const isHelperRun = (x: unknown): x is HelperRun => isRec(x) && typeof x.startMs === 'number' && isRec(x.helper)
  && (x.steps === undefined || (isArr(x.steps) && x.steps.every(s => isRec(s) && typeof s.ms === 'number' && str(s.tool))))
  && str(x.helper.id) && str(x.helper.name) && (x.helper.work === 'reading' || x.helper.work === 'files')
  && (x.helper.ended === undefined || (isRec(x.helper.ended) && typeof x.helper.ended.ms === 'number'
    && (x.helper.ended.outcome === 'done' || x.helper.ended.outcome === 'failed')
    && (x.helper.ended.summary === undefined || (str(x.helper.ended.summary) && x.helper.ended.summary.length >= 1 && x.helper.ended.summary.length <= HELPER_FINDING_MAX))))
/** What a step's call sends. A script calls a change only where the person always allows it, so its change goes out at once. */
export function stepEvents(turnId: string, stepId: string, tool: string, helper?: string, input?: unknown): ChatEvent[] {
  const words = stepOf(tool, input)
  return [
    { type: 'step', turnId, stepId, label: words.label, tool, ...(words.app !== undefined ? { app: words.app } : {}), ...(helper !== undefined ? { helper } : {}) },
    ...(tool.startsWith('mcp__actions__') ? [{ type: 'step.ran' as const, turnId, stepId }] : []),
  ]
}
/** One turn of a run in the mock (the server's `turns` row): its state, and the two ways to end it early. */
export interface MockTurn {
  turnId: string; runId: string; chatId: string; input: ChatSendInput; ord: number; queuedAt: Instant
  /** `starting`: picked and being placed (`turn.started` not sent yet). A Stop, an interrupt, a pause or a delete ends it as it ends a live one (core.ts `stop`, `interrupt`). */
  state: 'queued' | 'starting' | 'live' | 'ended'
  /** `interrupt` ends this turn and keeps the session; `stop` is the hard stop. Both end only this turn. `cutByMessage` marks a turn ended by a person's `now` message so a running job carries on. */
  interrupt: AbortController; hard: AbortController; cutByMessage?: boolean
  /** The turn a question's answer resumes (`source: 'question'`): no question of its own, and this one line its answer. */
  reply?: string
  /** A check-back turn (its source check_back): no question of its own, and this its script. */
  checkBack?: Script
  /** A turn the server wrote for a fix (its start, or going on once its cards are answered): its source's line shows in place of a question. */
  wrote?: { source: 'fix' | 'action'; script: Script }
}
/** A run in the mock: its events by seq (kept, so any attach replays them), who follows it, and its turns. */
export interface MockRun {
  runId: string; chatId: string; frames: RunFrame[]; live: boolean; turns: MockTurn[]; subs: Set<(f: RunFrame) => void>; info?: RunInfo
  /** Who takes the run's live frames (`attach`'s `onLive`): never kept, never replayed. */
  liveSubs?: Set<(frames: LiveFrame[]) => void>
}
/** What `scriptNextTurn` can make the next turn do (a test hook: the real target scripts the same through its scripted model). */
export type ScriptedTurn = 'turnBudget' | 'maxTurns' | 'capReached' | 'budgetBusyThenStart' | 'budgetBusyThenFail' | 'sessionDamaged' | 'crash'

const TRACE_OUTCOMES: readonly TraceOutcome[] = ['done', 'interrupted', 'stopped', 'failed', 'cancelled']

export const loadRunInfo = (): Map<string, RunInfo> => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]')
    if (!isArr(raw)) return new Map()
    return new Map(raw.filter((e): e is [string, RunInfo] => isArr(e) && str(e[0]) && isRec(e[1]) && str(e[1].trace) && (e[1].title === undefined || str(e[1].title))
      && (e[1].routine === undefined || str(e[1].routine)) && (e[1].kept === undefined || str(e[1].kept)) && (e[1].skill === undefined || str(e[1].skill))
      && (e[1].outcome === undefined || TRACE_OUTCOMES.includes(e[1].outcome as TraceOutcome))
      && (e[1].helpers === undefined || (isArr(e[1].helpers) && e[1].helpers.every(isHelperRun)))))
  } catch (e) {
    console.warn('Inhouse demo: could not read saved runs, their steps start empty.', e)
    return new Map()
  }
}

/** A unique string the product build check (scripts/check-product-build.mjs) looks for: it must never be in the product build. */
export const MOCK_MARKER = 'inhouse-canary:mock'
