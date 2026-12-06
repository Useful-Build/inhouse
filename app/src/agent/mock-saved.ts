// The mock's saved state (only known shapes are read back), what the server would keep, and the run types.
import { problems, traces } from './data'
import { madeSkillBody } from './made-skill'
import type { TraceKey } from './data'
import type { MemberRecord, MemberRole, AgentState, ChatSendInput, RunFrame, ClockTime, Instant, MessagePart, RoutineCard, RoutineRun, SetAsideReason, SetAsideRecord, BrandSkillVisibility, SkillDef, StampRecord, TeamRequest, MemoryLine } from './types'
import { CHAT_TITLE_MAX } from './types'
import { shownClock, shownDateTimeIn, shownTimeOn } from './upgrade-times'
import { DEMO_START, demoDayAt, demoNow } from './demo-clock'
import { instantOf } from '../lib/format'
import type { SupportGrant } from '../../shared/contract/grants'
import type { JobOutcome } from '../../shared/contract/jobs'
import { MEMBER_ID_PATTERN } from '../../shared/contract/settings-table'
import { hasDraft } from '../state/derive'
import { ME_ID, memberIdOf, initialState, SAMPLE_MEMBERS, idOfBy, DATA, DEMO_MARK, ID_BY_NAME, isSlackPost, RUNS_KEY } from './mock-data'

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

const SET_ASIDE: SetAsideReason[] = ['snoozed', 'dismissed', 'declined']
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
/** A request to the Inhouse team, saved now or in the old format ("New tool · sent by Sam, just now", sent in that session: now). */
const savedRequest = (r: unknown, now: Instant): TeamRequest | null => {
  if (!hasStrs(r, ['icon', 'title', 'sub', 'status'])) return null
  // In the order `sendTeamRequest` writes them, so a state saved now loads as it was saved.
  const sub = isInstant(r.at) ? r.sub as string : (r.sub as string).replace(/, just now$/, '')
  return {
    icon: r.icon as string, title: r.title as string, sub, at: isInstant(r.at) ? r.at : now, status: r.status as string,
    ...(typeof r.text === 'string' ? { text: r.text } : {}),
  }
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

// ---------- what the server would keep: members, photos, the support grant and every record's `rev` ----------

/** A support grant as saved: `live` and `rev` are worked out when it is read. */
export type StoredGrant = Omit<SupportGrant, 'live' | 'rev'>
export type EndedJobRecord = { outcome: JobOutcome; endedAt: Instant; cost: { minor: number; currency: string } }
const JOB_OUTCOMES: readonly JobOutcome[] = ['done', 'budget', 'cancelled', 'failed']
const isEndedJobRecord = (x: unknown): x is EndedJobRecord =>
  isRec(x) && JOB_OUTCOMES.includes(x.outcome as JobOutcome) && isInstant(x.endedAt)
  && isRec(x.cost) && typeof x.cost.minor === 'number' && Number.isFinite(x.cost.minor) && str(x.cost.currency)
/**
 * The mock's stand-in for the Worker's tables, saved beside the state. Roles, photos, removals, invitations and the grant
 * moved out of `AgentState.settings` (`p:`, `photo:`, `d:support`): the contract no longer lets a setting hold them.
 * `revs` is each record's revision, `member:<id>`, `setting:<key>`, `grant:<id>`, `routine:<id>`, `memory:<key>`, `file:<id>`;
 * a record with no entry has its first revision (a setting never set has 0).
 */
export interface Server {
  roles: Record<string, MemberRole>
  /** A photo as a data URL, or null once removed. A member with no entry keeps the sample photo. */
  photos: Record<string, string | null>
  removed: Record<string, true>
  invited: MemberRecord[]
  grant: StoredGrant | null
  grantSeq: number
  revs: Record<string, number>
  /**
   * Team facts waiting for an OK (the demo has none; the e2e fixtures seed them), and the ones approved since, which
   * join the team's memory. Each line's rev is its first; `revs` moves it.
   */
  memoryWaiting: MemoryLine[]
  memoryApproved: MemoryLine[]
  /** The sample's own skills deleted (by name), and when one was last changed in a chat. */
  skillsDeleted: Record<string, true>
  skillsChanged: Record<string, Instant>
  /** The sample's own skills whose sharing a person changed (by name), over the sample's own. */
  skillsSharing: Record<string, BrandSkillVisibility>
}
/** What the mock says to someone without `approveMemory` (the server's matrix refuses routes 77 and 78 the same way). */
export const WAITING_REFUSED = 'Only admins and the Inhouse team can see what waits for an OK.'
/** What the mock says to a Member who picks or saves Slack channels (the server's matrix refuses routes 74 and 75 the same way). */
export const NOTIFY_REFUSED = 'Only admins and the Inhouse team can change the channel list.'
/** What the mock says to a "View as" Member for a write the server's matrix lets only an admin (or the Inhouse team) make. */
export const ADMIN_OR_TEAM_ONLY = 'Only admins and the Inhouse team can do this.'
export const ADMIN_ONLY = 'Only admins can do this.'
export const DECIDING_REFUSED = 'Only admins and the Inhouse team can decide on what waits for an OK.'
/** A saved team line (hand-checked, so the mock doesn't carry zod's runtime; memory.ts holds the schema). */
const isTeamLine = (l: unknown): l is MemoryLine =>
  isRec(l) && str(l.key) && l.key.length > 0 && str(l.text) && l.text.length > 0 && str(l.source)
  && typeof l.rev === 'number' && Number.isInteger(l.rev) && l.rev >= 1 && (l.at === undefined || isInstant(l.at))
/** The saved line with only the fields a team line carries (no forgotten or waiting mark: where it's kept says that). */
const teamLineOf = (l: MemoryLine): MemoryLine => ({ key: l.key, text: l.text, source: l.source, ...(l.at ? { at: l.at } : {}), rev: l.rev, scope: 'brand' })
const DEMO_GRANT_HOURS = 72
/** A first-run server: the sample team, and the live support grant the demo's "Inhouse team access" switch always showed. */
export const defaultServer = (startedAt: number): Server => {
  const now = demoNow(startedAt).getTime()
  return {
    roles: {}, photos: {}, removed: {}, invited: [], grantSeq: 1, revs: {}, memoryWaiting: [], memoryApproved: [], skillsDeleted: {}, skillsChanged: {}, skillsSharing: {},
    grant: { id: 'g_demo-1', createdBy: ME_ID, createdAt: instantOf(now), endsAt: instantOf(now + DEMO_GRANT_HOURS * 3_600_000), endedAt: null, endedBy: null },
  }
}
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
const savedServer = (v: unknown, startedAt: number): Server => {
  const out = defaultServer(startedAt)
  if (!isRec(v)) return out
  const grant = isRec(v.grant) ? v.grant : null
  const g = grant && str(grant.id) && isInstant(grant.createdAt) && isInstant(grant.endsAt) && str(grant.createdBy)
    ? { id: grant.id, createdBy: grant.createdBy, createdAt: grant.createdAt, endsAt: grant.endsAt, endedAt: isInstant(grant.endedAt) ? grant.endedAt : null, endedBy: str(grant.endedBy) ? grant.endedBy : null }
    : null
  return {
    roles: recOf(v.roles, isRole),
    photos: recOf(v.photos, (x): x is string | null => str(x) || x === null),
    removed: flagsOf(v.removed),
    invited: (isArr(v.invited) ? v.invited : []).filter(isMemberRecord),
    // A saved `grant: null` is "there never was one"; a missing or unreadable one is the first-run grant.
    grant: v.grant === null ? null : g ?? out.grant,
    grantSeq: typeof v.grantSeq === 'number' && Number.isInteger(v.grantSeq) && v.grantSeq >= 1 ? v.grantSeq : 1,
    revs: recOf(v.revs, (x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0),
    memoryWaiting: (isArr(v.memoryWaiting) ? v.memoryWaiting : []).filter(isTeamLine).map(teamLineOf),
    memoryApproved: (isArr(v.memoryApproved) ? v.memoryApproved : []).filter(isTeamLine).map(teamLineOf),
    skillsDeleted: flagsOf(v.skillsDeleted),
    skillsChanged: recOf(v.skillsChanged, isInstant),
    skillsSharing: recOf(v.skillsSharing, (x): x is BrandSkillVisibility => x === 'private' || x === 'team'),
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
  /** Whether the upgrade filled in a value from the clock now (a team request saved in the old format has no `at`). */
  filledFromNow: boolean
  /** Seeded jobs ended by Pause, Delete or Cancel, saved beside the state so reload keeps them stopped without changing Server/read(). */
  endedJobs: Record<string, EndedJobRecord>
}

/**
 * The saved demo, keeping only known shapes. An entry it can't read (or convert from an older shape) is dropped and named
 * in one console warning; an entry that names a routine that no longer exists is dropped on purpose, without one.
 */
export const sanitize = (raw: unknown): Loaded => {
  if (!isRec(raw)) { const startedAt = Date.now(); return { state: initialState(), server: defaultServer(startedAt), startedAt, started: false, filledFromNow: false, endedJobs: {} } }
  const started = typeof raw.demoStartedAt === 'number' && Number.isFinite(raw.demoStartedAt)
  const demoStartedAt = started ? raw.demoStartedAt as number : Date.now()
  const dropped: string[] = []
  const drop = (where: string) => { dropped.push(where) }
  /** The items of a saved list that `conv` keeps; the index of each it can't is dropped as `field[i]`. */
  const listConv = <T,>(field: string, v: unknown, conv: (x: unknown) => T | null): T[] =>
    (isArr(v) ? v : []).flatMap((x, i) => { const c = conv(x); if (c === null) drop(`${field}[${i}]`); return c === null ? [] : [c] })
  const server = savedServer(raw.server, demoStartedAt)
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
  const now = instantOf(demoNow(demoStartedAt).getTime())
  const paused = savedPause(raw.paused)
  if (paused === null && raw.paused !== null && raw.paused !== undefined) drop('paused')
  // Earlier a role (`p:<id>`), a photo (`photo:<id>`) and the support switch (`d:support`) were settings: they move to the server.
  const legacy = recOf(raw.settings, str)
  for (const [k, v] of Object.entries(legacy)) {
    const role = sampleIdOf(k, 'p:'), photo = sampleIdOf(k, 'photo:')
    if (role && !server.roles[role]) server.roles[role] = v === 'Admin' ? 'admin' : 'member'
    if (photo && !(photo in server.photos)) server.photos[photo] = v === '' ? null : v
  }
  if (raw.server === undefined && raw.toggles !== undefined && isRec(raw.toggles) && raw.toggles['d:support'] === false && server.grant) {
    server.grant = { ...server.grant, endedAt: instantOf(demoNow(demoStartedAt).getTime()), endedBy: ME_ID }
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
    requestedTools: flagsOf(raw.requestedTools),
    requestedSkills: flagsOf(raw.requestedSkills),
    toolPaused: flagsOf(raw.toolPaused),
    forgot: flagsOf(raw.forgot),
    settings,
    teamRequests: listConv('teamRequests', raw.teamRequests, r => savedRequest(r, now)),
    // The old notificationsRead / notificationRead flags are dropped: their notifications show unread once more.
    readNotices: flagsOf(raw.readNotices),
    libraryDeleted: flagsOf(raw.libraryDeleted),
    setAside: recConv(raw.setAside, (x): SetAsideRecord | null => {
      if (!isRec(x) || !SET_ASIDE.includes(x.reason as SetAsideReason)) return null
      const stamp = savedStamp(x, byId), loggedAt = savedLoggedAt(x)
      return stamp && loggedAt ? { reason: x.reason as SetAsideReason, ...stamp, loggedAt } : null
    }, k => drop(`setAside.${k}`)),
    routinesDeleted: Object.fromEntries(Object.keys(flagsOf(raw.routinesDeleted)).filter(known).map(id => [id, true as const])),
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
  // Only a request saved without its time gets `now` itself.
  const filledFromNow = state.teamRequests.some(r => r.at === now)
  const endedJobs = recOf(raw.endedJobs, isEndedJobRecord)
  return { state, server, startedAt: demoStartedAt, started, filledFromNow, endedJobs }
}


// ---------- the mock ----------

export type Script = {
  /** The tools its steps call, as the SDK names them (`mcp__apps__shopify_orders_search`): their labels are the server's (shared/step-label.ts). */
  thinking: string[]
  /** U-02: progress notes, note i sent just before step i (the chat shows each text as its own bubble while the turn is live).
   *  A note may be a table the agent showed on the way (it stays in place between the notes). */
  notes?: MessagePart[]
  delayMs: number
  parts: MessagePart[]
  trace: TraceKey
  after?: (info: RunInfo, replaces?: string) => void
  /** Checked as the answer is about to be shown (not when it was planned): a part that replaces the whole answer and skips `after`. */
  refuse?: (replaces?: string) => MessagePart | null
  longJob?: { progressLabel: string; progressSteps?: { label: string; helpers: number }[]; carryOnText: string; trace: TraceKey }
}

/** What a run replayed and made: its recorded trace, and the routine or skill it created (Regenerate updates those in place).
 *  `kept` is a routine an earlier run made that this failed run left standing: the next answer updates it in place, so it
 *  isn't made twice, but never takes it back (this run didn't make it). A failed run carries the earlier `skill` as its own.
 *  One per turn: the first turn's id is the run's, a turn started by `send` is `${runId}-t${n}`. */
export type RunInfo = { trace: TraceKey; routine?: string; kept?: string; skill?: string }
/** One turn of a run in the mock (the server's `turns` row): its state, and the two ways to end it early. */
export interface MockTurn {
  turnId: string; runId: string; chatId: string; input: ChatSendInput; ord: number; queuedAt: Instant
  /** `starting`: picked and being placed (`turn.started` not sent yet). A Stop, an interrupt, a pause or a delete ends it as it ends a live one (core.ts `stop`, `interrupt`). */
  state: 'queued' | 'starting' | 'live' | 'ended'
  /** `interrupt` ends this turn and keeps the session; `stop` is the hard stop. Both end only this turn. `cutByMessage` marks a turn ended by a person's `now` message so a running job carries on. */
  interrupt: AbortController; hard: AbortController; cutByMessage?: boolean
}
/** A run in the mock: its events by seq (kept, so any attach replays them), who follows it, and its turns. */
export interface MockRun { runId: string; chatId: string; frames: RunFrame[]; live: boolean; turns: MockTurn[]; subs: Set<(f: RunFrame) => void>; info?: RunInfo }
/** What `scriptNextTurn` can make the next turn do (a test hook: the real target scripts the same through its scripted model). */
export type ScriptedTurn = 'turnBudget' | 'maxTurns' | 'capReached' | 'budgetBusyThenStart' | 'budgetBusyThenFail' | 'sessionDamaged' | 'crash'

const TRACE_KEYS = Object.keys(traces)

export const loadRunInfo = (): Map<string, RunInfo> => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RUNS_KEY) ?? '[]')
    if (!isArr(raw)) return new Map()
    return new Map(raw.filter((e): e is [string, RunInfo] => isArr(e) && str(e[0]) && isRec(e[1]) && str(e[1].trace) && TRACE_KEYS.includes(e[1].trace)
      && (e[1].routine === undefined || str(e[1].routine)) && (e[1].kept === undefined || str(e[1].kept)) && (e[1].skill === undefined || str(e[1].skill))))
  } catch (e) {
    console.warn('Inhouse demo: could not read saved runs, their steps start empty.', e)
    return new Map()
  }
}

/** A unique string the product build check (scripts/check-product-build.mjs) looks for: it must never be in the product build. */
export const MOCK_MARKER = 'inhouse-canary:mock'
