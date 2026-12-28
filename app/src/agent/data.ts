// Typed access to src/agent/sample-data. Only the mock agent imports this
// module; screens read the same data through AgentClient.read() (AgentData).
import metaRaw from '@sample/meta.json'
import problemsRaw from '@sample/problems.json'
import toolsRaw from '@sample/tools.json'
import routinesRaw from '@sample/routines.json'
import skillsRaw from '@sample/skills.json'
import seedThreadRaw from '@sample/seed-thread.json'
import chatsRaw from '@sample/chats.json'
import helpRaw from '@sample/help.json'
import usageRaw from '@sample/usage.json'
import usageHistoryRaw from '@sample/usage-history.json'
import peopleRaw from '@sample/people-and-rules.json'
import memoryRaw from '@sample/memory.json'
import auditRaw from '@sample/audit-log.json'
import activityRaw from '@sample/activity.json'
import notificationsRaw from '@sample/notifications.json'
import scenariosRaw from '@sample/scenarios.json'
import modelsRaw from '@sample/models.json'
import libraryPlacesRaw from '@sample/library-places.json'
import { keepTimesTogether } from './clock'
import { demoAt } from './demo-clock'
import { moneyOf } from '../lib/format'
import { bandOf } from '../../shared/today-cards'
import type { TodaySummary } from '../../shared/contract/today'
import type { CheckReportFacts } from '../../shared/check-report'
import type {
  ActivityLine, AuditEntry, CatalogTool, ClockTime, Draft, Effort, Instant, LibraryPlace, MemoryLine, WaitingMemory, ModelMode, Money, Problem, Prose, RoutineDef, RoutineHistoryRun, SkillDef,
  SkillReference, SkillSuggestion, StageIndex, Attachment, TablePart, ToolChannel, ToolDetail,  UsageData, UsageRow,
} from './types'

// Every shown time in the sample data keeps its digits and AM or PM on one line ("5:41\u00a0AM"), like fmtTime.
const metaJson = keepTimesTogether(metaRaw)
const problemsJson = keepTimesTogether(problemsRaw)
const toolsJson = keepTimesTogether(toolsRaw)
const routinesJson = keepTimesTogether(routinesRaw)
const skillsJson = keepTimesTogether(skillsRaw)
const seedThreadJson = keepTimesTogether(seedThreadRaw)
const chatsJson = keepTimesTogether(chatsRaw)
const helpJson = keepTimesTogether(helpRaw)
const usageJson = keepTimesTogether(usageRaw)
const usageHistoryJson = keepTimesTogether(usageHistoryRaw)
const peopleJson = keepTimesTogether(peopleRaw)
const memoryJson = keepTimesTogether(memoryRaw)
const auditJson = keepTimesTogether(auditRaw)
const activityJson = keepTimesTogether(activityRaw)
const notificationsJson = keepTimesTogether(notificationsRaw)
const scenariosJson = keepTimesTogether(scenariosRaw)
const modelsJson = keepTimesTogether(modelsRaw)
const libraryPlacesJson = keepTimesTogether(libraryPlacesRaw)

/** A sample instant ("-1d 16:40": days from the demo's Monday and a local time), checked: anything else stops the app. */
export const sampleAt = (what: string, v: unknown): Instant => {
  if (typeof v !== 'string') throw new Error(`Sample data: ${what} has no time like "-1d 16:40".`)
  return demoAt(v)
}
/**
 * A sentence with times in it as the sample data writes it (`{ "text": "Paused it at {at:time}", "times": { "at": "0d 06:04" } }`),
 * checked: every `{key:time}` or `{key:weekday}` has its time, and every time is used. `need` names keys it must have.
 */
const proseIn = (what: string, v: unknown, need: string[] = []): Prose => {
  const p = v as { text?: unknown; times?: unknown }
  if (typeof p !== 'object' || p === null || typeof p.text !== 'string' || typeof p.times !== 'object' || p.times === null) throw new Error(`Sample data: ${what} needs { "text": ..., "times": { ... } }.`)
  const text = p.text
  const raw = p.times as Record<string, unknown>
  const used = [...text.matchAll(/\{(\w+)(?::(\w+))?\}/g)]
  for (const [token, key, form] of used) {
    if (!Object.hasOwn(raw, key) || (form !== 'time' && form !== 'weekday')) throw new Error(`Sample data: ${what} has ${token} with no time in "times" or no form (time or weekday).`)
  }
  for (const key of [...Object.keys(raw), ...need]) {
    if (!used.some(m => m[1] === key)) throw new Error(`Sample data: ${what} needs {${key}:time} in its text.`)
  }
  return { text, times: Object.fromEntries(Object.entries(raw).map(([k, t]) => [k, sampleAt(what, t)])) }
}
/** A schedule's time of day as the sample data writes it ("06:00", 24-hour), checked. */
export const clockTimeOf = (what: string, v: unknown): ClockTime => {
  const m = typeof v === 'string' ? /^(\d\d):(\d\d)$/.exec(v) : null
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`Sample data: ${what} has no time of day like "06:00".`)
  return { hour: Number(m[1]), minute: Number(m[2]) }
}
/** An amount as the sample data writes it (`{ "minor": 119000, "currency": "USD" }`), checked. */
export const moneyIn = (what: string, v: unknown): Money => {
  const m = v as Money
  if (typeof m !== 'object' || m === null || !Number.isInteger(m.minor) || typeof m.currency !== 'string' || !/^[A-Z]{3}$/.test(m.currency)) throw new Error(`Sample data: ${what} has no amount like { "minor": 119000, "currency": "USD" }.`)
  return { minor: m.minor, currency: m.currency }
}
/** The sample data's amounts are in US dollars. */
const CURRENCY = 'USD'

/** A stage index (0 Watch, 1 Act, 2 Run), checked: anything else stops the app with a message. */
const needOf = (what: string, need: unknown): StageIndex => {
  if (need !== 0 && need !== 1 && need !== 2) throw new Error(`Sample data: ${what} has an unknown stage "${String(need)}".`)
  return need
}

// The file's own notes (`note`, `fixedClock`) document the sample data: the agent returns only who the brand, agent and person are.
export const meta = { brand: metaJson.brand, currentUser: metaJson.currentUser }
/** A problem as the sample data has it: the mock adds `draftedAt` from `draftTimes` (see `DATA` in mock.ts). */
export type ProblemSeed = Omit<Problem, 'draftedAt'>
type RawProblem = Omit<ProblemSeed, 'cost' | 'done' | 'draft'> & { cost: unknown; done?: unknown; draft: Omit<Draft, 'doneNote'> & { doneNote?: unknown }; draftedAt: unknown; foundBy?: string }
/** When the agent made each problem's draft or finding, by problem id: what Approvals sorts by. */
export const draftTimes: Record<string, Instant> = {}
/** The problems a routine of the team's found, by id: the morning check's report, run and steps aren't theirs. */
export const foundByRoutine = new Map<string, string>()
/**
 * Each problem with its amount checked, its band from its severity and area (as the server derives it) and, when the
 * agent did it by itself in Run, what it did and when (`done.times.at`).
 */
export const problems: ProblemSeed[] = (problemsJson.problems as unknown as RawProblem[]).map(p => {
  const what = `the problem "${p.id}"`
  const { done, draft, draftedAt, foundBy, ...rest } = p
  const { doneNote, ...dr } = draft
  draftTimes[p.id] = sampleAt(`${what}'s draftedAt`, draftedAt)
  if (foundBy !== undefined) foundByRoutine.set(p.id, foundBy)
  return {
    ...rest,
    band: bandOf(rest),
    cost: moneyIn(what, p.cost),
    ...(done !== undefined ? { done: proseIn(`${what}'s done`, done, ['at']) } : {}),
    draft: { ...dr, ...(doneNote !== undefined ? { doneNote: proseIn(`${what}'s doneNote`, doneNote) } : {}) },
  }
})
export const problemById = (id: string): ProblemSeed => {
  const p = problems.find(x => x.id === id)
  if (!p) throw new Error(`Unknown problem id: ${id}`)
  return p
}

/** The sample records the composer can attach, checked once at load. */
const loadAttachExamples = (): (Attachment & { sources: string[]; label?: string })[] => {
  const out = (toolsJson.attachExamples ?? []) as (Attachment & { sources: string[]; label?: string })[]
  for (const a of out) {
    for (const k of ['name', 'meta', 'icon'] as const) {
      if (typeof a[k] !== 'string' || !a[k]) throw new Error(`Tools data: an attach example is missing "${k}".`)
    }
    if (a.label !== undefined && (typeof a.label !== 'string' || !a.label)) throw new Error(`Tools data: the attach example "${a.name}" needs "label" to be a non-empty string.`)
    if (Array.isArray(a.sources) && a.sources.length === 0) throw new Error(`Tools data: the attach example "${a.name}" needs at least one entry in "sources".`)
    if (!Array.isArray(a.sources) || a.sources.some(k => !Object.hasOwn(toolsJson.details, k))) throw new Error(`Tools data: the attach example "${a.name}" needs "sources" to be a list of known tool keys.`)
  }
  return out
}

/** The channels, checked once at load (Slack is a channel from Act, not a tool the agent reads). */
const loadChannels = (): ToolChannel[] => {
  const raw = toolsJson.channels as unknown as (Omit<ToolChannel, 'since'> & { since: string })[]
  for (const c of raw) {
    for (const k of ['key', 'name', 'desc', 'since', 'site'] as const) {
      if (typeof c[k] !== 'string' || !c[k]) throw new Error(`Tools data: channel "${String(c.key)}" is missing "${k}".`)
    }
    if (![0, 1, 2].includes(c.need)) throw new Error(`Tools data: channel "${c.key}" has an unknown stage "${String(c.need)}".`)
    for (const k of ['channel', 'ask'] as const) {
      if (c[k] !== undefined && (typeof c[k] !== 'string' || !c[k])) throw new Error(`Tools data: channel "${c.key}" has an empty or non-text "${k}".`)
    }
    if (c.sends !== undefined && (!Array.isArray(c.sends) || c.sends.some(x => typeof x !== 'string' || !x))) throw new Error(`Tools data: channel "${c.key}" needs "sends" to be a list of non-empty text.`)
    if (toolsJson.connected.includes(c.key) || toolsJson.beingConnected.includes(c.key) || Object.hasOwn(toolsJson.details, c.key) || toolsJson.catalog.some(t => t.k === c.key)) throw new Error(`Tools data: "${c.key}" is a channel, so it can't also be a tool.`)
  }
  return raw.map(c => ({ ...c, since: sampleAt(`the channel "${c.key}"`, c.since) }))
}

/** Each tool's dates: connected `since`, or `liveBy` while an Admin is connecting it. One or the other, checked. */
type RawToolDetail = Omit<ToolDetail, 'since' | 'liveBy' | 'connection'> & { since?: string; liveBy?: string; connection?: Omit<NonNullable<ToolDetail['connection']>, 'lastRead'> & { lastRead?: string } }
/**
 * The demo's one fetched tool icon, by connection id: the hash the hub would keep, naming a picture in
 * public-demo/tool-icons/ (client.demo.ts). Here and not in tools.json, where an `icon` value names a Material icon.
 */
const SAMPLE_TOOL_ICONS: Record<string, string> = { 'mcp:ledgerline': 'bbfa88d28059a916' }

const loadDetails = (): Record<string, ToolDetail> => Object.fromEntries(Object.entries(toolsJson.details as Record<string, RawToolDetail>).map(([k, d]) => {
  const { since, liveBy, ...rest } = d
  // A tool connected by address carries neither date, as the product's list doesn't: its page and row read `connection`.
  if (d.connection !== undefined) {
    if (since !== undefined || liveBy !== undefined) throw new Error(`Tools data: "${k}" is connected by address, so it has no "since" or "liveBy".`)
    if (d.connection.id !== k || !k.startsWith('mcp:')) throw new Error(`Tools data: "${k}" is connected by address, so its key is its connection's id ("mcp:<slug>").`)
    const { lastRead, ...connection } = d.connection
    const fetched = Object.hasOwn(SAMPLE_TOOL_ICONS, k) ? { icon: SAMPLE_TOOL_ICONS[k] } : {}
    return [k, { ...rest, connection: { ...connection, ...fetched, ...(lastRead !== undefined ? { lastRead: sampleAt(`the last read of "${k}"`, lastRead) } : {}) } }]
  }
  if ((since === undefined) === (liveBy === undefined)) throw new Error(`Tools data: "${k}" needs either "since" (connected) or "liveBy" (being connected).`)
  return [k, { ...rest, ...(since !== undefined ? { since: sampleAt(`the tool "${k}"`, since) } : { liveBy: sampleAt(`the tool "${k}"`, liveBy) }) }]
}))

export const tools = {
  connected: toolsJson.connected,
  channels: loadChannels(),
  attachExamples: loadAttachExamples(),
  beingConnected: toolsJson.beingConnected,
  lastRead: Object.fromEntries(Object.entries(toolsJson.lastRead).map(([k, v]) => [k, sampleAt(`the last read of "${k}"`, v)])) as Record<string, Instant> & { default: Instant },
  catalog: (toolsJson.catalog as CatalogTool[]).map(t => (t.need === undefined ? t : { ...t, need: needOf(`the tool "${t.k}"`, t.need) })),
  details: loadDetails(),
}

/** A routine as the sample data has it: the mock gives each its id. */
type RawRun = Omit<RoutineHistoryRun, 'at' | 'manual' | 'chatId'> & { at: string }
type RawRoutine = Omit<RoutineDef, 'id' | 'time' | 'times' | 'next' | 'last' | 'need' | 'rev'> & { time: string; times?: string[]; next: string; need: number; last?: Omit<NonNullable<RoutineDef['last']>, 'at'> & { at: string }; runs?: RawRun[] }
const routineOf = (r: RawRoutine): Omit<RoutineDef, 'id'> => {
  const what = `the routine "${r.name}"`
  const { last, times, runs: _runs, ...rest } = r
  return {
    ...rest, rev: 1, need: needOf(what, r.need), time: clockTimeOf(what, r.time), next: sampleAt(what, r.next),
    ...(times ? { times: times.map(t => clockTimeOf(what, t)) } : {}),
    ...(last ? { last: { ...last, at: sampleAt(what, last.at) } } : {}),
  }
}
export const routines = (routinesJson.routines as RawRoutine[]).map(routineOf)
export const seedRoutine = routineOf(routinesJson.createdInSeedChat as RawRoutine)
/** A sample routine's id, from its name: "Morning check" is "routine-morning-check". */
export const routineIdOf = (name: string) => 'routine-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
/** A sample run's chat id, from its routine's name and its place in the runs: "rc_morning-check-0". */
const runChatOf = (name: string, i: number) => `rc_${routineIdOf(name).slice('routine-'.length)}-${i}`
/** The morning check's newest run: the one Today's cards came from, so their report link opens it. */
export const CHECK_RUN = runChatOf('Morning check', 0)
/**
 * Runs as the sample data writes them, newest first, as route 86 answers them (none is a Run now). A run names its chat,
 * which holds its report, unless only its maker reads it.
 */
export const runsOf = (name: string, runs: readonly RawRun[]): RoutineHistoryRun[] => runs.map((x, i) => ({
  ...x, at: sampleAt(`a run of the routine "${name}"`, x.at), manual: false, ...(x.privateTo === undefined ? { chatId: runChatOf(name, i) } : {}),
}))
/** Each sample routine's recent runs by its name. */
export const sampleRuns: Record<string, RoutineHistoryRun[]> = Object.fromEntries((routinesJson.routines as RawRoutine[]).map(r => [r.name, runsOf(r.name, r.runs ?? [])]))
/**
 * A morning check run's report as the sample data writes it: the facts its words are built from (run-report.ts), its
 * cards by a sample problem's id or in full. `running`: a check still going; `stopped`: one that saved nothing.
 */
export interface RawCheckReport {
  running?: true
  stopped?: Extract<CheckReportFacts, { state: 'stopped' }>['why']
  reading?: string
  checked?: string[]
  cards?: (string | { title: string; sub: string; next: string })[]
  unread?: string[]
  skipped?: { name: string; note: string | null }[]
  leads?: { kind: string; fact: string; value: string | null }[]
}
/** What a sample run wrote (route 175's answer is this one message), in its own words or as a check's facts, and the files it saved, by their ids in demo-files.ts. */
export interface RunReport { text?: string; check?: RawCheckReport; files?: string[] }
/** Every sample run's report by its chat id, in a chunk of their own: read when a run is opened, outside Today's first load. */
export const loadRunReports = async (): Promise<Record<string, RunReport>> => keepTimesTogether((await import('@sample/routine-reports.json')).default).reports

/** A skill as the sample data has it: its times as "-3d 10:00" and the routines that use it by name. */
type RawSkill = Omit<SkillDef, 'need' | 'updatedAt' | 'versions'> & { need: number; updatedAt?: string; versions?: { by: string; at: string; note: string }[] }
const skillOf = (x: RawSkill): SkillDef => {
  const what = `the skill "${x.n}"`
  const { updatedAt, versions, routines: usedBy, ...rest } = x
  const names = [...routines.map(r => r.name), seedRoutine.name]
  for (const r of usedBy ?? []) if (!names.includes(r)) throw new Error(`Sample data: ${what} is used by "${r}", which isn't a routine.`)
  return {
    ...rest, need: needOf(what, x.need),
    ...(updatedAt !== undefined ? { updatedAt: sampleAt(what, updatedAt) } : {}),
    ...(versions ? { versions: versions.map(v => ({ ...v, at: sampleAt(what, v.at) })) } : {}),
    ...(usedBy ? { routines: usedBy.map(routineIdOf) } : {}),
  }
}
export const skills = (skillsJson.skills as RawSkill[]).map(skillOf)
/**
 * The sample skills' instructions (`body`) and reference files (`references`), by skill name. A separate chunk, loaded when
 * a skill's page first opens, so the long markdown isn't in Today's first load (scripts/check-bundle.mjs). A body or
 * references for a skill skills.json doesn't have stops the app.
 */
export const loadSkillBodies = async (): Promise<{ bodies: Record<string, string>; references: Record<string, SkillReference[]> }> => {
  const { bodies, references } = (await import('@sample/skill-bodies.json')).default
  const raw = keepTimesTogether(bodies) as Record<string, unknown>
  const refs = keepTimesTogether(references) as Record<string, SkillReference[]>
  for (const [n, body] of Object.entries(raw)) {
    if (!skills.some(s => s.n === n)) throw new Error(`Sample data: skill-bodies.json has a body for "${n}", which isn't a skill.`)
    if (typeof body !== 'string' || !body.trim()) throw new Error(`Sample data: the skill "${n}" has an empty body.`)
  }
  for (const n of Object.keys(refs)) if (!skills.some(s => s.n === n)) throw new Error(`Sample data: skill-bodies.json has references for "${n}", which isn't a skill.`)
  return { bodies: raw as Record<string, string>, references: refs }
}
export const skillSuggestions = skillsJson.suggested as SkillSuggestion[]
export const skillSuggestionsTitle = skillsJson.suggestedTitle

/** A recorded trace's key in traces.json: one per seeded or scripted answer, plus the morning check and a draft. */
export type TraceKey = string
/** The stuck orders chat. The scripted answers (chat-script.json) load with the chat engine (mock-script.ts), outside Today's first load. */
export const seedChat = seedThreadJson
export const chatList = chatsJson
export const helpGuides = helpJson.guides
// The seed reply's table part without its `type`: the part around it carries that.
const { type: _seedType, ...seedTablePart } = (seedThreadJson.turns[1] as { agent: { type: string }[] }).agent[1] as unknown as TablePart & { type: 'table' }
export const seedTable: TablePart = seedTablePart

// The usage files hold plain dollar figures. They are checked in dollars, then turned into amounts (`Money`).
type RawRow = { name: string; sub: string; dollars: number; conversations: number; subWithChannel?: string }
type RawBreakdown = Record<'person' | 'job' | 'model' | 'tool', RawRow[]>
type RawUsage = Omit<UsageData, 'cap' | 'total' | 'daily' | 'breakdown'> & { cap: number; total: number; daily: number[]; breakdown: RawBreakdown }
const usageRows = (b: Record<string, unknown[]>) => Object.fromEntries(
  Object.entries(b).map(([k, rows]) => [k, (rows as [string, string, number, number, string?][]).map(([name, sub, dollars, conversations, subWithChannel]) => ({ name, sub, dollars, conversations, ...(subWithChannel ? { subWithChannel } : {}) }))]),
) as RawBreakdown

const rawUsage: RawUsage = {
  month: usageJson.month,
  cap: usageJson.capDollars,
  alertAt: usageJson.alertAtPercent,
  total: usageJson.totalDollars,
  conversations: usageJson.conversations,
  questionsAsked: usageJson.questionsAsked,
  jobsRun: usageJson.jobsRun,
  daily: usageJson.dailyDollars,
  breakdown: usageRows(usageJson.breakdown),
}

/** This month in the Cap reached scenario: spend at the cap, with its own chart, conversations and breakdowns. */
const cr = usageJson.capReached
const rawUsageAtCap: RawUsage = {
  ...rawUsage,
  total: cr.totalDollars,
  conversations: cr.conversations,
  questionsAsked: cr.questionsAsked,
  jobsRun: cr.jobsRun,
  daily: cr.dailyDollars,
  breakdown: usageRows(cr.breakdown),
}
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100
// A chart or breakdown that doesn't add up to the month's spend stops the app here, not on the Usage page.
for (const [name, u] of [['this month', rawUsage], ['at the cap', rawUsageAtCap]] as const) {
  if (Math.abs(sum(u.daily) - u.total) > 0.011) throw new Error(`Usage data: the daily figures ${name} add up to ${sum(u.daily)}, not ${u.total}.`)
  for (const [k, rows] of Object.entries(u.breakdown)) {
    if (Math.abs(sum(rows.map(x => x.dollars)) - u.total) > 0.011) throw new Error(`Usage data: the ${k} breakdown ${name} doesn't add up to ${u.total}.`)
  }
  if (u.questionsAsked + u.jobsRun !== u.conversations) throw new Error(`Usage data: questions and jobs ${name} don't add up to the conversations.`)
}
if (rawUsageAtCap.total !== rawUsage.cap) throw new Error('Usage data: the Cap reached month must spend exactly the cap.')

/** A month's usage with its dollar figures as amounts. */
const usageOf = (u: RawUsage): UsageData => {
  const usd = (n: number) => moneyOf(n, CURRENCY)
  const rows = (rs: RawRow[]): UsageRow[] => rs.map(({ dollars, ...r }) => ({ ...r, spent: usd(dollars) }))
  return {
    ...u, cap: usd(u.cap), total: usd(u.total), daily: u.daily.map(usd),
    breakdown: { person: rows(u.breakdown.person), job: rows(u.breakdown.job), model: rows(u.breakdown.model), tool: rows(u.breakdown.tool) },
  }
}
export const usage = usageOf(rawUsage)
export const usageAtCap = usageOf(rawUsageAtCap)

/** Earlier months, newest first, in the same shape as `usage` (none yet: November is the first month with spend). */
type RawMonth = { month: string; totalDollars: number; conversations: number; questionsAsked: number; jobsRun: number; dailyDollars: number[]; breakdown: Record<string, unknown[]> }
export const usageHistory = (usageHistoryJson.months as RawMonth[]).map(m => usageOf({
  month: m.month,
  cap: usageHistoryJson.capDollars,
  alertAt: usageJson.alertAtPercent,
  total: m.totalDollars,
  conversations: m.conversations,
  questionsAsked: m.questionsAsked,
  jobsRun: m.jobsRun,
  daily: m.dailyDollars,
  breakdown: usageRows(m.breakdown),
}))

/** Each job the agent may finish has a stable id (its Run limits toggle is saved as `l:<id>`), checked once at load. */
for (const j of peopleJson.runLimits.jobsAgentMayFinish as { id?: unknown }[]) {
  if (typeof j.id !== 'string' || !j.id) throw new Error('Sample data: a job in runLimits.jobsAgentMayFinish has no id.')
}
if (new Set((peopleJson.runLimits.jobsAgentMayFinish as { id?: unknown }[]).map(j => j.id)).size !== peopleJson.runLimits.jobsAgentMayFinish.length) throw new Error('Sample data: runLimits.jobsAgentMayFinish has a repeated id.')
// `placeholders` is a note on the sample data, not something the agent returns.
const { placeholders: _placeholders, ...runLimits } = peopleJson.runLimits
export const people = { ...peopleJson, runLimits }

type RawMemoryLine = { text: string; source: string; at: string; previous?: { text: string; approvedBy: string; at: string } }
const memLines = (whose: 'team' | 'mine', rows: RawMemoryLine[]): MemoryLine[] =>
  rows.map((r, i) => {
    const what = `the memory "${r.text}"`
    return {
      key: `${whose}:${i}`, text: r.text, source: r.source, rev: 1, at: sampleAt(what, r.at),
      ...(r.previous !== undefined ? { previous: { ...r.previous, at: sampleAt(`the earlier words of ${what}`, r.previous.at) } } : {}),
    }
  })
export const memory = {
  // One group, as the server sends it (server/api/memory.ts).
  team: [{ group: 'Shared with the team', lines: memLines('team', memoryJson.team) }],
  personal: memLines('mine', memoryJson.personal.sam),
}
/** A line that waits as the demo's server keeps it: `note` is what an admin should know before approving. */
export type WaitingLine = MemoryLine & Pick<WaitingMemory, 'note'>
/** What waits on the team's memory: new words for a rule it has, a new one, a request to retire another. Oldest first, as the saved server keeps them. */
type RawWaiting = ({ rule: string; proposed?: string; retiring?: boolean } | { text: string; note?: string }) & { source: string; at: string }
export const memoryWaiting: WaitingLine[] = (memoryJson.waiting as RawWaiting[]).map((w, i): WaitingLine => {
  if ('text' in w) return { key: `team:new:${i}`, text: w.text, rev: 1, scope: 'brand', source: w.source, at: sampleAt(`the waiting memory "${w.text}"`, w.at), ...(w.note !== undefined ? { note: w.note } : {}) }
  const line = memory.team.flatMap(g => g.lines).find(l => l.text === w.rule)
  if (!line || (w.proposed === undefined) === (w.retiring !== true)) throw new Error(`Sample data: the waiting change to "${w.rule}" needs its rule and one of proposed or retiring.`)
  return { ...line, scope: 'brand' as const, source: w.source, at: sampleAt(`the waiting change to "${w.rule}"`, w.at), ...(w.proposed !== undefined ? { proposed: w.proposed } : { retiring: true as const }) }
}).reverse()

export const auditLog: AuditEntry[] = auditJson.entries.map(e => ({ ...e, at: sampleAt(`the audit line "${e.what}"`, e.at) }))
/** Activity's fixed lines, each with its instant (a time the app doesn't know stops it). The demo has no stages (A13). */
type RawActivityLine = Omit<ActivityLine, 'at' | 'minStage' | 'by' | 'run'> & { at: string; by: unknown; run?: { routine: string; run: number } }
const activityLine = (l: RawActivityLine): ActivityLine => {
  if ('minStage' in l) throw new Error(`Activity data: "${l.text}" names a stage; the demo has none.`)
  const what = `the Activity line "${l.text}"`
  const { run, ...rest } = l
  const line = { ...rest, at: sampleAt(what, l.at), by: proseIn(what, l.by) } as ActivityLine
  if (run === undefined) return line
  const chatId = sampleRuns[run.routine]?.[run.run]?.chatId
  if (chatId === undefined) throw new Error(`Activity data: "${l.text}" names run ${run.run} of "${run.routine}", which has no report to open.`)
  return { ...line, run: { routineId: routineIdOf(run.routine), chatId } }
}
export const activityFixed = {
  today: (activityJson.today as RawActivityLine[]).map(activityLine),
  earlier: (activityJson.earlier as RawActivityLine[]).map(activityLine),
}
export const notifications = {
  notifications: notificationsJson.notifications,
}
export const scenarios = scenariosJson.scenarios
/** A quiet day's figures as scenarios.json writes them: whole dollars, sample times. Checked: bad data stops the app. */
type RawSummary = { asOf: string; sales: { total: number; previous: number }; waiting: { count: number; oldestPaid: string }; refunds: { total: number; shareOfSales: number } }
const summaryOf = (what: string, s: RawSummary): TodaySummary => {
  const usd = (label: string, n: number) => {
    if (!Number.isFinite(n) || n < 0) throw new Error(`Sample data: ${what}'s ${label} isn't an amount.`)
    return moneyOf(n, CURRENCY)
  }
  if (!Number.isInteger(s.waiting.count) || s.waiting.count < 0) throw new Error(`Sample data: ${what}'s orders waiting isn't a count.`)
  if (!(s.refunds.shareOfSales >= 0 && s.refunds.shareOfSales < 1)) throw new Error(`Sample data: ${what}'s refund share isn't a fraction.`)
  return {
    tool: 'shopify',
    asOf: sampleAt(`${what}'s figures`, s.asOf),
    sales: { total: usd('sales', s.sales.total), previous: usd('sales the week before', s.sales.previous) },
    waiting: { count: s.waiting.count, oldestPaidAt: sampleAt(`${what}'s oldest waiting order`, s.waiting.oldestPaid) },
    refunds: { total: usd('refunds', s.refunds.total), shareOfSales: s.refunds.shareOfSales },
  }
}
/** The Quiet day and Check failed scenarios' figures (Today redesign, build 1): invented, in the brand's dollars. */
export const quietDaySummary = summaryOf('the Quiet day scenario', scenarios['Quiet day'].summary)
export const checkFailedSummary = summaryOf('the Check failed scenario', scenarios['Check failed'].summary)
/** The models, checked once at load: bad sample data stops the app with a message. */
const loadModels = (): { models: ModelMode[]; defaultModel: string } => {
  const modes = modelsJson.modes as ModelMode[]
  const efforts: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
  const ids = new Set<string>()
  for (const m of modes) {
    if (!m.id || !m.label || !m.model) throw new Error(`Models data: a mode needs id, label and model (${JSON.stringify(m)}).`)
    if (!efforts.includes(m.effort)) throw new Error(`Models data: mode "${m.id}" has an unknown effort "${String(m.effort)}".`)
    if (ids.has(m.id)) throw new Error(`Models data: the mode id "${m.id}" is used twice.`)
    ids.add(m.id)
  }
  if (!ids.has(modelsJson.default)) throw new Error(`Models data: the default "${modelsJson.default}" is not a mode id.`)
  return { models: modes, defaultModel: modelsJson.default }
}
export const { models, defaultModel } = loadModels()

/** The Library's places. Its files load after Today's first load, and check both (mock-library.ts). */
export const libraryPlaces: LibraryPlace[] = libraryPlacesJson.places
