// The demo's sample data as the mock serves it: people by member id, each scenario's snapshot and the notices.
import { activityFixed, auditLog, chatList, seedChat, helpGuides, defaultModel, libraryPlaces, memory, memoryWaiting, meta as sampleMeta, models, people, problemById, checkFailedSummary, problems, quietDaySummary, routines, scenarios, seedRoutine, seedTable, skillSuggestions, skillSuggestionsTitle, skills, tools as sampleTools, usage, usageAtCap, usageHistory } from './data'
import { CHECK_RUN, draftTimes, foundByRoutine, routineIdOf, sampleAt, sampleRuns } from './data'
import type { ProblemSeed, RunReport, TraceKey } from './data'
import type { ApprovalRule, AuditLine, MemberRecord, ResourceKey, ResourceStatus, AgentData, AgentNotification, AgentState, ChatThread, Instant, LibraryFile, NoticePage, Problem, RoutineDef, RoutineHistoryRun, Scenario, SeedTurn, StageIndex, TablePart, ToolSetup, ToolsData, UsageData } from './types'
import { STAGES } from './types'
import type { MessagePart } from '../../shared/contract/chat'
import type { TodayScene } from '../../shared/contract/today'
import { demoDateOf } from './demo-clock'
import { RESOURCE_KEYS } from '../../shared/contract/keys'
import { MEMBERS_APPROVE_SETTING } from '../../shared/contract/settings-table'
import { hasDraft, PRODUCT_STAGE } from '../state/derive'
import { NO_TODAY_CHECK, NO_TODAY_FIXES, NO_TODAY_SCENE } from '../../shared/today-cards'

/**
 * Test hook: a brand other than the sample one. `localStorage['inhouse.demo.data.v1']` is `{ "brandName"?: string, "channels"?: false,
 * "longChat"?: number, "longChatParts"?: number }`: the brand's name, no connected channel, and a chat of that many question-and-answer
 * turns (`#/chats/long-thread`, the oldest chat), each answer that many messages (1 by default). Only the mock reads it, so the e2e specs can show a customer whose data isn't the sample's, or a very long thread.
 */
export const DATA_OVERRIDE_KEY = 'inhouse.demo.data.v1'
const override = (() => {
  try {
    const raw = (JSON.parse(localStorage.getItem(DATA_OVERRIDE_KEY) ?? '{}') ?? {}) as Record<string, unknown>
    // Only these shapes count: a non-empty brand name, and `channels: false`. Anything else is ignored.
    return {
      brandName: typeof raw.brandName === 'string' && raw.brandName ? raw.brandName : undefined,
      channels: raw.channels === false ? false as const : undefined,
      longChat: typeof raw.longChat === 'number' && Number.isInteger(raw.longChat) && raw.longChat >= 1 && raw.longChat <= 1000 ? raw.longChat : undefined,
      longChatParts: typeof raw.longChatParts === 'number' && Number.isInteger(raw.longChatParts) && raw.longChatParts >= 1 && raw.longChatParts <= 5 ? raw.longChatParts : 1,
    }
  } catch { return { brandName: undefined, channels: undefined, longChat: undefined, longChatParts: 1 } }
})()
/** The hook's long chat: its id, and how many question-and-answer turns it has (undefined: no such chat). Its messages are built by mock-long-thread.ts. */
export const LONG_THREAD_ID = 'long-thread'
export const longChatTurns = override.longChat
/** How many messages each of the long chat's answers is: more than 1 cuts its pages part way into a turn. */
export const longChatParts = override.longChatParts
/** True when the brand or channels came from the override: they were built at load, so only a reload drops them. */
export const dataOverrideActive = !!override.brandName || override.channels === false || !!override.longChat
// ---------- People by member id. The sample data names people by name and by ids like "sam"; the mock converts at load. ----------
export const memberIdOf = (sampleId: string) => `m_${sampleId}`
/** The signed-in person's member id: the sample Admin. */
export const ME_ID = memberIdOf(sampleMeta.currentUser.id)
/** The sample people as members: a member is an Admin or a Member (approving is a job per rule, by member id, not a role). */
export const SAMPLE_MEMBERS: MemberRecord[] = people.members.map(m => ({
  id: memberIdOf(m.id), name: m.name, email: m.email, title: m.title, role: m.role === 'Admin' ? 'admin' : 'member', status: 'active', photo: m.photo ?? null, rev: 1,
}))
export const ID_BY_NAME = new Map(SAMPLE_MEMBERS.map(m => [m.name, m.id]))
/** A saved or sample name as a member id: an id stays, a known name converts, any other name was the signed-in person's own (what `stamp` always wrote). */
/** `known`: the ids of the members this demo has. A name or id nobody has is the signed-in person's own, and `unknown` hears it. */
export const idOfBy = (by: string, known: ReadonlySet<string>, unknown: (by: string) => void) => {
  if (known.has(by)) return by
  const id = ID_BY_NAME.get(by)
  if (id) return id
  unknown(by)
  return ME_ID
}
/** The member id of whoever the sample audit log names; an actor that isn't a sample person (the system) is `m_sample-system`. */
const actorIdOf = (who: string) => ID_BY_NAME.get(who) ?? 'm_sample-system'
/** The brand's rules name an approver by member id, or `anyone`. */
export const APPROVAL_RULES: Omit<ApprovalRule, 'rev'>[] = people.approvalRules.map(r => {
  const approver = r.approver === 'Anyone who approves' ? 'anyone' : ID_BY_NAME.get(r.approver)
  if (!approver) throw new Error(`Sample data: the rule "${r.what}" names "${r.approver}", who isn't a member.`)
  return { what: r.what, detail: r.detail, approver }
})
/** The sample audit log as the product serves it: ids, newest highest, and the actor's member id. */
const AUDIT_LINES: AuditLine[] = auditLog.map((e, i, all) => ({ id: all.length - i, at: e.at, actorId: actorIdOf(e.who), who: e.who, what: e.what, detail: e.detail }))
/** Activity's fixed lines with the member who did each one (a line's `who` starts with the person's first name: "Dana approved"). */
const withActor = (l: (typeof activityFixed.today)[number]) => {
  const m = SAMPLE_MEMBERS.find(x => l.who.startsWith(`${x.name.split(' ')[0]} `))
  return m ? { ...l, actorId: m.id } : l
}
const ACTIVITY = { today: activityFixed.today.map(withActor), earlier: activityFixed.earlier.map(withActor) }

const brandedMeta = override.brandName ? { ...sampleMeta, brand: { ...sampleMeta.brand, name: override.brandName } } : sampleMeta
export const meta = { ...brandedMeta, currentUser: { ...brandedMeta.currentUser, id: ME_ID } }
/** Every tool connected and read: the scenarios below set `connection`, `setup` and `readDone` their own way. */
export const tools: ToolsData = { ...sampleTools, ...(override.channels === false ? { channels: [] } : {}), connection: {}, setup: {}, readDone: sampleTools.connected.length }
/**
 * The tools connected by address show in the Normal scenario and the one at the cap: the brand's days. Not on the
 * first day (nothing is connected yet), while the morning check is still reading, or when the hub couldn't answer for them.
 */
export const withoutAddressTools = (t: ToolsData): ToolsData => ({ ...t, details: Object.fromEntries(Object.entries(t.details).filter(([, d]) => d.connection === undefined)) })

/** v2: times are on the demo clock and records carry who did it. v1 is dropped. Earlier a time was saved as it
 *  showed ("8:03 AM", with a sortable minute); `sanitize` turns those into instants, so the key doesn't change. */
export const STORAGE_KEY = 'inhouse.demo.v2'
/** Run id to what the run replayed and made, so a saved answer's steps open after a reload and Regenerate updates in place. */
export const RUNS_KEY = 'inhouse.demo.runs.v1'
/** The demo's cards, permissions and answers (mock-actions.ts `snapshot`), kept across a reload; Reset demo clears it. */
export const ACTIONS_KEY = 'inhouse.demo.actions.v1'
/** The tools an Admin connected in the demo (mock-connections.ts, `readSavedConnections`), kept across a reload; Reset demo clears it. */
export const CONNECTIONS_KEY = 'inhouse.demo.connections.v1'
/** How many runs RUNS_KEY keeps, oldest dropped first. */
export const RUNS_KEPT = 200
/** Unique per page load, so run and job ids never repeat across reloads. */
export const SESSION = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`
export const SAVE_FAILED = "Couldn't save. Your browser storage is full."
export const FINISHED = 'That answer has already finished.'
export const THINKING_STEP_MS = 800

const SAMPLE_WEBSITES = 'northlineoutdoor.com\nups.com\nfedex.com\noutdoorretailer.com'
/**
 * Settings the demo's brand starts with. The websites the agent may read: a sample list, so the demo's Settings
 * shows the list with Add and Remove. Its Admin marked Larkdesk (connected by address) "members can approve",
 * so "View as" a Member approves their own Larkdesk card; any other connected tool's changes wait for an admin.
 */
export const DEMO_MARK: Readonly<Record<string, string>> = { [MEMBERS_APPROVE_SETTING]: 'mcp:larkdesk' }
const DEMO_SETTINGS: Readonly<Record<string, string>> = { 't:webfetch': SAMPLE_WEBSITES, ...DEMO_MARK }

export const initialState = (): AgentState => ({
  approved: {}, sent: {}, undone: {}, edits: {}, paused: null, toggles: { 't:websearch': true },
  routinesExtra: [], skillsExtra: [], toolPaused: {},
  forgot: {}, settings: { ...DEMO_SETTINGS }, readNotices: {}, libraryDeleted: {},
  setAside: {},
  routinesDeleted: {}, routinesPurged: {}, routineRuns: [],
  // managing chats
  chatTitles: {}, chatPinned: {}, chatDeleted: {},
})

// ---------- the read-only snapshot ----------

type RawTurn = { user?: string; agent?: Record<string, unknown>[]; trace?: string; model?: string }
/** A seeded answer's recorded trace: every one has its own, so its footer and steps are its own. */
const needTrace = (turn: RawTurn, where: string): string => {
  if (!turn.trace) throw new Error(`Sample data: an answer in ${where} has no trace.`)
  return turn.trace
}

/** A seeded answer's model: the mode (models.json) that answered it, shown in its steps line. */
const needModel = (turn: RawTurn, where: string): string => {
  if (!turn.model || !models.some(m => m.id === turn.model)) throw new Error(`Sample data: an answer in ${where} has no known model.`)
  return turn.model
}

const seedPart = (a: Record<string, unknown>): MessagePart => {
  switch (a.type) {
    case 'text': return { type: 'text', text: a.text as string }
    case 'table': return { type: 'table', table: seedTable }
    case 'workRow': return { type: 'workRow', text: a.text as string, at: sampleAt('a work row', a.at) }
    case 'approval': return { type: 'approval', problemId: a.problemId as string }
    case 'routine':
      // The routine this chat set up: it is on the Routines page under its own name (routines.json).
      return { type: 'routine', routine: { id: routineIdOf(seedRoutine.name), name: seedRoutine.name, freq: seedRoutine.freq, day: seedRoutine.day, time: seedRoutine.time, next: sampleAt('the seed routine card', a.next), note: a.note as string } }
    default: throw new Error(`Unknown seed part type: ${String(a.type)}`)
  }
}

const seedThread: SeedTurn[] = (seedChat.turns as RawTurn[]).map((turn): SeedTurn =>
  turn.user
    ? { role: 'user', text: turn.user }
    : { role: 'agent', trace: traceKey(needTrace(turn, 'the seed thread')), model: needModel(turn, 'the seed thread'), parts: (turn.agent ?? []).map(seedPart) })

/** The other chats: plain text, work rows, tables with the table's own data, and the demo's action cards. */
const chatPart = (a: Record<string, unknown>): MessagePart => {
  switch (a.type) {
    case 'text': return { type: 'text', text: a.text as string }
    case 'workRow': return { type: 'workRow', text: a.text as string, at: sampleAt('a work row', a.at) }
    case 'table': return { type: 'table', table: a.table as TablePart }
    // One of the demo's agent actions (sample-data/actions.json), as its card.
    case 'ask': return { type: 'ask', actionId: a.actionId as string }
    // The change to a team rule this chat proposed, one of those waiting (sample-data/memory.json), as its card.
    case 'memory': {
      const line = memoryWaiting.find(l => l.proposed === a.proposed)
      if (line?.proposed === undefined) throw new Error(`Sample data: no change to a team rule waits with the words "${String(a.proposed)}".`)
      return { type: 'memory', rule: { key: line.key, rev: line.rev, text: line.proposed, was: line.text } }
    }
    default: throw new Error(`Unknown chat part type: ${String(a.type)}`)
  }
}
/** The chats, newest first by `at`. Bad data stops the app: the demo has no stages, so no turn names one. */
function loadChats(): ChatThread[] {
  const out = chatList.chats.map((c): ChatThread => ({
    id: c.id, title: c.title, at: sampleAt(`the chat "${c.id}"`, c.at),
    // A sample chat finished since the person last opened it names when they did; the rest were read at their last answer.
    openedAt: sampleAt(`when the chat "${c.id}" was opened`, 'openedAt' in c && c.openedAt !== undefined ? c.openedAt : c.at),
    turns: c.turns === 'seedThread' ? seedThread : (c.turns as RawTurn[]).map((turn): SeedTurn => {
      if (turn.user) return { role: 'user', text: turn.user }
      if ('stage' in turn) throw new Error(`Sample data: chat "${c.id}" has a turn for a stage; the demo has none.`)
      return { role: 'agent', trace: traceKey(needTrace(turn, `chat "${c.id}"`)), model: needModel(turn, `chat "${c.id}"`), parts: (turn.agent ?? []).map(chatPart) }
    }),
  }))
  // All chats lists them in this order, so it must be newest first by a real time (never by the shown `at`).
  out.forEach((c, i) => {
    if (i > 0 && c.at.ms > out[i - 1].at.ms) throw new Error(`Sample data: chat "${c.id}" is newer than "${out[i - 1].id}", so the chats aren't newest first.`)
    if (c.openedAt !== null && c.openedAt.ms > c.at.ms) throw new Error(`Sample data: chat "${c.id}" was opened after its last answer; leave "openedAt" out for a chat that was read.`)
  })
  // The hook's long chat: one the agent keeps (no sample turns), so it reads its history in pages like a stored chat. The oldest, so the lists above it don't move.
  return override.longChat ? [...out, { id: LONG_THREAD_ID, title: 'Catalog review, a long one', at: sampleAt('the long chat hook', '-30d 09:00'), openedAt: sampleAt('the long chat hook', '-30d 09:00'), turns: [] }] : out
}
export const chats = loadChats()
/** The sample chats that were asked in Slack. */
export const slackChats: ReadonlySet<string> = new Set(chatList.chats.filter(c => 'slack' in c).map(c => c.id))
/** The chats as the app lists them. One from Slack comes without its turns, so the app reads its page, which says where it's asked. */
const listedChats = chats.map(c => (slackChats.has(c.id) ? { ...c, turns: [] } : c))

/** The sample routines, each with its id, and the one the stuck orders chat set up. Ids must not repeat. */
function routineDefs(): RoutineDef[] {
  const asked = (seedChat.turns as RawTurn[]).find(t => t.user && /\bevery morning\b/.test(t.user))
  if (!asked?.user) throw new Error('seed-thread.json: the seed thread has no request for the stuck orders routine.')
  const { name, freq, day, time, next, need, by, instruction } = seedRoutine
  if (![0, 1, 2].includes(need)) throw new Error(`Sample data: the routine "${name}" has an unknown stage "${String(need)}".`)
  // `by` stays: the routine's details say who made it ("Made by You" for the signed-in person).
  const fromChat: Omit<RoutineDef, 'id'> = { name, freq, day, time, next, need: need as RoutineDef['need'], what: `Created in a task: "${asked.user}"`, inChat: true, rev: 1, ...(by ? { by } : {}), ...(instruction ? { instruction } : {}) }
  const out = [...routines, fromChat].map(r => ({ ...r, id: routineIdOf(r.name) }))
  const ids = new Set(out.map(r => r.id))
  if (ids.size !== out.length) throw new Error('Sample data: two routines have the same id.')
  return out
}

/** A Slack post: the product's `slack.channel.post` card, which goes to one listed channel and has no Edit. */
export const isSlackPost = (p: { draft: { kind?: string } }): boolean => p.draft.kind === 'Slack post'
/** The channel a post goes to, by name ("ops-alerts"). */
export const channelOf = (p: { draft: { destination?: string } }): string => (p.draft.destination ?? '').replace(/^#/, '')
/** A draft the product couldn't make, as the finding it is: its suggestion and no draft (the product's look card, server/today/problem.ts). */
export const asFinding = <T extends ProblemSeed>(p: T): T => ({ ...p, doneText: 'Nothing done yet', draft: { title: p.next.charAt(0).toUpperCase() + p.next.slice(1), lines: [], cta: 'Approve' } })
/** A brand with no Slack (the data override) has no Slack post to approve: such a problem is a finding. */
const withoutSlackPost = (p: ProblemSeed): ProblemSeed => (tools.channels.some(c => c.key === 'slack') || tools.connected.includes('slack') || !isSlackPost(p) ? p : asFinding(p))
/** A problem's draft trace id: the recorded `draft` steps, titled for that problem (see `getTrace`). */
export const DRAFT_TRACE = 'draft:'
/** A problem as Today and Approvals read it: a draft names how it was made, a finding the morning check's run that found it. */
const withSource = (p: ProblemSeed): Problem => {
  const made = { ...withoutSlackPost(p), trace: `${DRAFT_TRACE}${p.id}`, draftedAt: draftTimes[p.id] }
  return hasDraft(made) || foundByRoutine.has(p.id) ? made : { ...made, runChatId: CHECK_RUN }
}
/** Built once, so `read()` returns the same object every time. The data for the Normal scenario (and, with their changes below, the others). */
export const DATA: AgentData = {
  status: 'ready',
  meta,
  problems: problems.map(withSource),
  todaySummary: null,
  // The scenes' data (the day's picks among it) arrives with the scenes' chunk (`SCENES` below).
  todayScene: NO_TODAY_SCENE,
  todayCheck: NO_TODAY_CHECK,
  // With the first load, unlike the scenes: the buttons never arrive after their cards. A card left out has none.
  todayFixes: { ...NO_TODAY_FIXES, can: { oversell: { mode: 'agent', label: 'Stop overselling' }, stock: { mode: 'agent', label: 'Plan the reorder' } } },
  tools,
  routines: routineDefs(),
  skills,
  skillSuggestions,
  skillSuggestionsTitle,
  usage,
  usageMonths: [usage, ...usageHistory],
  people: { members: SAMPLE_MEMBERS, approvalRules: APPROVAL_RULES.map(r => ({ ...r, rev: 0 })), runLimits: people.runLimits },
  memory,
  auditLog: AUDIT_LINES,
  activity: ACTIVITY,
  models,
  defaultModel,
  library: { places: libraryPlaces },
  help: helpGuides,
  chat: { chats: listedChats },
  more: { audit: false, members: false, chats: false, activity: false },
  resources: Object.fromEntries(RESOURCE_KEYS.map(k => [k, { status: 'ready' }])) as Record<ResourceKey, ResourceStatus>,
}

/** A month with nothing spent: what a brand has before its agent has run. */
const noUsage = (u: UsageData): UsageData => ({
  ...u, total: { ...u.total, minor: 0 }, conversations: 0, questionsAsked: 0, jobsRun: 0, daily: u.daily.map(d => ({ ...d, minor: 0 })),
  breakdown: { person: [], job: [], model: [], tool: [] },
})
/** Nothing found or done yet: no problems, picks, chats, Activity lines, audit lines or usage. */
export const NOTHING_YET = {
  problems: [], todayScene: NO_TODAY_SCENE, todayCheck: NO_TODAY_CHECK, todayFixes: NO_TODAY_FIXES, activity: { today: [], earlier: [] }, auditLog: [],
  usage: noUsage(usage), usageMonths: [noUsage(usage)],
  chat: { ...DATA.chat, chats: [] },
} satisfies Partial<AgentData>
const SETUP_DUE: ToolSetup['due'][] = ['today', 'tomorrow', 'this-week']
/** Day one's setup list (scenarios.json): each of `being` (the tools being connected) an Admin is setting up, by key, with when it should connect. Bad data stops the app. */
function firstDaySetup(being: string[]): ToolsData['setup'] {
  const out: ToolsData['setup'] = {}
  for (const [key, when] of Object.entries(scenarios['First day'].today.setup)) {
    if (!being.includes(key) || !Object.hasOwn(tools.details, key)) throw new Error(`Sample data: the First day setup names "${key}", which isn't a tool being connected.`)
    const due = SETUP_DUE.find(d => d === when)
    if (!due) throw new Error(`Sample data: the First day setup has "${key}" due "${when}", which isn't today, tomorrow or this-week.`)
    out[key] = { due }
  }
  return out
}
/** The tools being connected on day one, in display order: the ones the agent will read, then the one already on its way. */
const FIRST_DAY_TOOLS = [...tools.connected, ...tools.beingConnected.filter(k => !tools.connected.includes(k))]
/**
 * Day one, before the agent has read anything: no tools or channels connected yet (the six are being connected, per
 * scenarios.json), nothing found, asked or run, no Library files and no notifications (see `listFiles` and
 * `listNotifications`). The routines and skills are the ones set up with the brand (none made in a chat), not run or
 * used yet. Every screen reads these from here, so none shows another day's data.
 */
const FIRST_DAY: AgentData = {
  ...DATA,
  ...NOTHING_YET,
  tools: { ...withoutAddressTools(DATA.tools), connected: [], channels: [], beingConnected: FIRST_DAY_TOOLS, setup: firstDaySetup(FIRST_DAY_TOOLS), readDone: 0 },
  routines: DATA.routines.filter(r => !r.inChat).map(({ last: _last, ...r }) => r),
  skills: skills.filter(s => !s.mine).map(s => ({ ...s, used: 'Not used yet' })),
}
/**
 * Still loading: a real client starts here, with empty lists, until the agent's data arrives. The tools are known (the
 * morning check is reading them, scenarios.json `readDone` of them so far); everything they hold isn't yet.
 */
export const LOADING: AgentData = { ...DATA, ...NOTHING_YET, status: 'loading', resources: Object.fromEntries(RESOURCE_KEYS.map(k => [k, { status: 'loading' }])) as Record<ResourceKey, ResourceStatus>, routines: [], skills: [], skillSuggestions: [], tools: { ...withoutAddressTools(DATA.tools), readDone: scenarios.Loading.today.readDone } }
/** These tools with the sign-in of `keys` ended at `since`: each was last read by the check before that. */
export const signedOut = (tools: AgentData['tools'], keys: readonly string[], since: Instant): AgentData['tools'] => {
  const before = (at: Instant): Instant => (at.ms < since.ms ? at : before({ iso: new Date(at.ms - 86_400_000).toISOString(), ms: at.ms - 86_400_000 }))
  return {
    ...tools, connection: { ...tools.connection, ...Object.fromEntries(keys.map(k => [k, { status: 'disconnected' as const, since }])) },
    lastRead: { ...tools.lastRead, ...Object.fromEntries(keys.map(k => [k, before(tools.lastRead[k] ?? tools.lastRead.default)])) },
  }
}
/** One tool's login expired this morning (scenarios.json): it stays connected but can't be read. */
const LOST_TOOL = scenarios['Tool disconnected'].tool
if (!Object.hasOwn(tools.details, LOST_TOOL)) throw new Error('Sample data: the Tool disconnected scenario names an unknown tool.')
/**
 * The chats a scenario with no agent actions lists: the demo's action cards show in the Normal scenario only (mock-core.ts
 * `shown`), so a chat that holds one would show its card as gone ("This isn't there any more") with a Try again that can't work.
 */
export const WITHOUT_ACTION_CHATS: AgentData['chat'] = {
  chats: listedChats.filter(c => !c.turns.some(t => t.role === 'agent' && t.parts.some(part => part.type === 'ask'))),
}
const TOOL_DISCONNECTED: AgentData = {
  ...DATA,
  chat: WITHOUT_ACTION_CHATS,
  // The hub couldn't answer for the tools connected by address (`connectionsUnreadable`, route C's flag): the list holds the built-in tools
  // alone and says so, and a link to one of them says it couldn't be read.
  tools: { ...signedOut(withoutAddressTools(DATA.tools), [LOST_TOOL], sampleAt('the Tool disconnected scenario', scenarios['Tool disconnected'].at)), connectionsUnreadable: true },
}
/** At the cap: this month's own usage with spend at the cap (usage.json `capReached`), so the chart, the cost per
 *  conversation and the breakdowns agree with it. Earlier months don't change. */
const CAP_REACHED: AgentData = { ...DATA, chat: WITHOUT_ACTION_CHATS, usage: usageAtCap, usageMonths: [usageAtCap, ...usageHistory] }
/** The morning check's id: the Quiet day and Check failed scenarios change its last run. */
export const MORNING_CHECK = routineIdOf('Morning check')
/**
 * The routines as the scenarios with their own morning check have them: the same four-check schedule as Normal's
 * (7:30 AM, 11:30 AM, 2:00 PM and 6:00 PM), last ran as given and next at 11:30 AM.
 */
export const withMorningLast = (last?: RoutineDef['last'], next?: RoutineDef['next']): RoutineDef[] => DATA.routines.map(r => {
  if (r.id !== MORNING_CHECK) return r
  return { ...r, ...(last ? { last } : {}), next: next ?? sampleAt('the next morning check', '0d 11:30') }
})
/**
 * A quiet day: this morning's check found nothing, so nothing is drafted or waiting, and Today
 * shows the store's figures (scenarios.json) beside the questions that explain them.
 */
export const QUIET_DAY: AgentData = {
  ...DATA,
  chat: WITHOUT_ACTION_CHATS,
  problems: [],
  todaySummary: quietDaySummary,
  routines: withMorningLast({ at: sampleAt('the Quiet day scenario', '0d 07:30'), result: scenarios['Quiet day'].checkResult }),
}
/** The status card's id, as the server makes it (server/today/ids.ts `cardId`): Today reads the cause from it. */
const failedCardId = (at: Instant) => `p_check_${demoDateOf(at)}_failed_demo0000000000000000000`
const FAILED_AT = sampleAt('the Check failed scenario', scenarios['Check failed'].failedAt)
const FAILED_CARD = scenarios['Check failed'].card
const expiredTool = scenarios['Check failed'].expiredTool as ToolsData['details'][string]
const failedRoutines = withMorningLast({ at: FAILED_AT, result: "It didn't finish" })
/**
 * This morning's check didn't finish: the server's status card (server/today/problem.ts
 * `cardProblem`, the same words), nothing else found today, and the last full check's figures.
 */
export const CHECK_FAILED: AgentData = {
  ...DATA,
  tools: { ...DATA.tools, details: { ...DATA.tools.details, [scenarios['Check failed'].expiredTool.connection.id]: expiredTool } },
  chat: WITHOUT_ACTION_CHATS,
  problems: [{
    id: failedCardId(FAILED_AT), sev: FAILED_CARD.sev, area: 'Orders', title: FAILED_CARD.title, sub: FAILED_CARD.sub, logos: ['shopify'],
    cost: { minor: 0, currency: 'USD' }, costNote: '', next: FAILED_CARD.next, doneText: 'Nothing done yet', found: [], sources: [],
    draft: { title: FAILED_CARD.next, lines: [], cta: 'Approve' }, draftedAt: FAILED_AT,
  }],
  todaySummary: checkFailedSummary,
  routines: failedRoutines,
  todayCheck: { ...NO_TODAY_CHECK, lastAt: checkFailedSummary.asOf, nextAt: failedRoutines.find(r => r.id === MORNING_CHECK)!.next },
}
/**
 * The loads the mock starts and nothing awaits (its chat engine, the scenes' chunk), kept where a test run can await
 * them before a test file ends (src/agent/testing/settle-engine.ts): a load still reaching for its modules after Vitest
 * tore the file's environment down fails the run though every test passed. The demo app never reads it.
 */
const BACKGROUND_LOADS = Symbol.for('inhouse.mock.backgroundLoads')
export function backgroundLoad(load: Promise<unknown>): void {
  const g = globalThis as { [BACKGROUND_LOADS]?: Set<Promise<unknown>> }
  const loads = (g[BACKGROUND_LOADS] ??= new Set())
  const tracked = load.finally(() => loads.delete(tracked))
  loads.add(tracked)
}
/**
 * The Today and New Task scenes' data (mock-scenes.ts, today-scenes.json): the scenarios that show them and the scenes
 * of Normal, Quiet day and Check failed. Its own chunk, so Today's first load doesn't carry it: it starts loading with
 * this module, and until it lands a scenario of its own reads as still loading. Bad sample data in it rejects here.
 */
const SCENES: Partial<Record<Scenario, AgentData>> = {}
let sceneProblems: readonly ProblemSeed[] = []
/** A scene's own morning check runs, each with what it wrote. */
export interface CheckRun { run: RoutineHistoryRun; report?: RunReport }
let sceneChecks: Partial<Record<Scenario, CheckRun[]>> = {}
/** The morning check's runs in a scenario whose day isn't Normal's; undefined where they're the sample routine's own. */
export const checkRunsOf = (sc: Scenario): CheckRun[] | undefined => sceneChecks[sc]
let checkWithoutOff: typeof import('./sample-scenes').checkWithout | undefined
/**
 * The tools Today and the Reads list count as the brand's: the sample Tools page's built-in tools and the vendors of its
 * connections by address.
 */
export const connectedVendors = (t: ToolsData): string[] => [...t.connected, ...Object.values(t.details).flatMap(d => (d.connection?.logo === undefined ? [] : [d.connection.logo]))]
/**
 * Today's data with the tools switched off for the check left out (sample-scenes.ts `checkWithout`). A scene with a
 * receipt or skipped tools is built only once the scenes have loaded, so only one with neither can come before.
 */
export function todayWithout<T extends { todayScene: TodayScene; problems: Problem[] }>(data: T, off: readonly string[], connected: readonly string[], nameOf: (tool: string) => string | undefined): { todayScene: TodayScene; problems: Problem[] } {
  if (checkWithoutOff) return checkWithoutOff(data, off, connected, nameOf)
  const { todayScene: scene } = data
  if (scene.receipt !== null || scene.skippedTools !== undefined) throw new Error('Sample data: a scene with a receipt was served before the scenes loaded.')
  const named = off.filter(t => connected.includes(t))
  return { todayScene: named.length === 0 ? scene : { ...scene, offTools: named.map(tool => ({ tool, name: nameOf(tool) ?? tool })) }, problems: data.problems }
}
export const scenesReady: Promise<void> = import('./mock-scenes').then(m => {
  checkWithoutOff = m.checkWithout
  const built = m.buildScenes()
  Object.assign(SCENES, built.data)
  sceneProblems = built.problems
  sceneChecks = built.checks
})
backgroundLoad(scenesReady)
/** The demo Library's files (mock-library.ts), its own chunk as the scenes are: null until it lands, and until then the Library reads as still loading. */
let libraryFiles: LibraryFile[] | null = null
export const sampleFiles = (): LibraryFile[] | null => libraryFiles
export const libraryReady: Promise<void> = import('./mock-library').then(m => { libraryFiles = m.libraryFiles })
backgroundLoad(libraryReady)
/** A problem by id: the sample problems, and the status cards and findings of the scenes (not sample problems: they're the server's). */
export const problemOf = (id: string): ProblemSeed => [...CHECK_FAILED.problems, ...sceneProblems].find(p => p.id === id) ?? problemById(id)
const BASE: Partial<Record<Scenario, AgentData>> = {
  Normal: DATA, 'Tool disconnected': TOOL_DISCONNECTED, 'Cap reached': CAP_REACHED, 'First day': FIRST_DAY, 'Setup hidden': FIRST_DAY,
  'Quiet day': QUIET_DAY, 'Check failed': CHECK_FAILED, Loading: LOADING,
}
/** A scenario's data: with its scenes once they have loaded, else as Today's first load has it. */
export const dataFor = (sc: Scenario): AgentData => SCENES[sc] ?? BASE[sc] ?? LOADING

/** A seeded chat's first question, so a notification can open the chat that holds its answer. */
const chatAsking = (q: string): string => {
  const c = chats.find(x => x.turns.some(t => t.role === 'user' && t.text === q))
  if (!c) throw new Error(`Sample data: no chat asks "${q}".`)
  return c.id
}
const PAGES: Record<string, NoticePage> = { Today: 'today', Approvals: 'approvals', Activity: 'activity', Routines: 'routines', Library: 'library' }
/** What a notification in notifications.json opens: "tool page: <key>", "chat: <id>", "new chat: <a seeded question>" (opens
 *  the seeded chat that answers it, never a new question), "run: <routine name>" (its newest sample run's report) or a
 *  page name. */
export const linkOf = (opens: string): AgentNotification['link'] => {
  let m = /^tool page: (.+)$/.exec(opens)
  if (m) { if (!Object.hasOwn(tools.details, m[1])) throw new Error(`Sample data: notification opens unknown tool "${m[1]}".`); return { to: 'tool', key: m[1] } }
  m = /^chat: (.+)$/.exec(opens)
  if (m) { if (!chats.some(c => c.id === m![1])) throw new Error(`Sample data: notification opens unknown chat "${m[1]}".`); return { to: 'chat', id: m[1] } }
  m = /^new chat: (.+)$/.exec(opens)
  if (m) return { to: 'chat', id: chatAsking(m[1]) }
  m = /^run: (.+)$/.exec(opens)
  if (m) {
    const name = m[1]!
    const chatId = sampleRuns[name]?.[0]?.chatId
    if (!routines.some(r => r.name === name) || chatId === undefined) throw new Error(`Sample data: notification opens unknown run of routine "${name}".`)
    return { to: 'page', page: 'routines', run: { routineId: routineIdOf(name), chatId } }
  }
  if (Object.hasOwn(PAGES, opens)) return { to: 'page', page: PAGES[opens] }
  throw new Error(`Sample data: notification opens "${opens}", which isn't a tool, chat, run or page.`)
}
/** A notification's id from what it says, so changed content arrives unread. */
export const noticeId = (text: string) => 'n-' + text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
/**
 * A bell row in notifications.json: a plain one (`text`), or the drafts line (`drafts`, its count from Today). `approval`:
 * an approval notice (the outbox's words, server/notices/templates.ts), shown only where the demo shows its actions (the
 * Normal scenario); `waiting`: it says something waits on this person. `action` and `question` name the card or question
 * it says waits (an id in actions.json): unread and waiting only while that one waits, as the server's notice turns read
 * once it doesn't (server/notices/settle.ts).
 */
export type RawNotification = { text?: string; drafts?: string; who: string; at: string; unread: boolean; opens: string; icon?: string; waiting?: boolean; approval?: boolean; action?: string; question?: string }

/**
 * The view the demo shows, as the product's: no stages, pinned to the Act view (`PRODUCT_STAGE`),
 * so what the sample data offers by stage (a routine's `need`) reads as the product does.
 */
export const DEMO_VIEW = STAGES.indexOf(PRODUCT_STAGE) as StageIndex

/** A card a Pause sent back to waiting, for its bell notice. */
export type SentBack = { id: string; actionId: string; rev: number; atMs: number; page?: 'approvals' | 'today' }
/** An approval handed to the admins (an Admin's bell only: the member who asked sees it wait for an admin on its card). */
export type HandedOver = { id: string; actionId: string; atMs: number }
/** The outbox's notice title for an approval a Pause sent back (server/notices/templates.ts, the lapsed approval's). */
export const APPROVAL_SENT_BACK = 'Approval sent back'
/** The outbox's notice title for a card waiting on the admins (server/notices/templates.ts). */
export const APPROVAL_WAITING = 'Approval waiting'
/** The questions' notice title for a question waiting on this person (server/notices/templates.ts). */
export const QUESTION_WAITING = 'A question is waiting'
/**
 * A trace named in the sample data ("routine (without the approval step)" names `routine`). The traces load on demand (traces.ts),
 * so an unknown name isn't caught here: agent/traces.test.ts checks every name the sample data uses.
 */
export function traceKey(t: string): TraceKey {
  return t.split(' ')[0]
}
