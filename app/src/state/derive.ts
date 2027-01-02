// Pure selectors: agent state + agent data -> what the screens show. The demo's scenario switch isn't an input:
// what a scenario changes on screen is in the agent's data.
import type { AgentData, AgentState, ChatMessage, ClockTime, Instant, Money, ResourceKey, ToolChannel, Effort, Problem, RoutineHistoryRun, RoutineRunOutcome, ThinkingMode, ToolDetail, ToolSetup } from '../agent/types'
import { daysBefore, fmtClock, fmtDay, fmtDayWord, fmtMoney, fmtProse, fmtTime, fmtWeekday, fmtWeekdayAt, majorOf, moneyOf, type Display } from '../lib/format'
import { display, nowOf } from './display'
import { isConnected as connectionWorked, lostOf } from '../screens/tools/page/states'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, MODEL_KEYS, checkToolsOff } from '../../shared/contract/settings-table'
import { MODEL_FACTS, MODES, modeSavedAs, modeSub } from '../../shared/modes'

export interface Ctx {
  agent: AgentState
  data: AgentData
}

/** The channel connected now. */
export const activeChannel = (ctx: Ctx): ToolChannel | undefined => ctx.data.tools.channels.find(c => c.need <= 1)

export const problemById = (data: AgentData, id: string): Problem => {
  const p = data.problems.find(x => x.id === id)
  if (!p) throw new Error(`Unknown problem id: ${id}`)
  return p
}
export const toolDetail = (data: AgentData, key: string): ToolDetail => {
  const d = data.tools.details[key]
  if (!d) throw new Error(`Unknown tool key: ${key}`)
  return d
}

// ---------- tools: connected, paused by a person, disconnected (M17) ----------

/**
 * A tool's state now. `connecting`: an Admin is still connecting it. `disconnected`: its login failed (the agent's

 * data says so, in `tools.connection`). `paused`: a person paused the agent's access. `connected`: the agent reads it.
 * `off`: the tool has a history here (it was disconnected, or a first connect failed) and nothing is connected or being
 * connected now; its page offers Connect.
 */
export type ToolState = 'connecting' | 'connected' | 'paused' | 'disconnected' | 'off'
export const toolState = (ctx: Ctx, key: string): ToolState => {
  const d = toolDetail(ctx.data, key)
  if (!ctx.data.tools.connected.includes(key) && !d.progress && !ctx.data.tools.beingConnected.includes(key)) return 'off'
  if (d.progress || !ctx.data.tools.connected.includes(key)) return 'connecting'
  if (ctx.data.tools.connection[key]?.status === 'disconnected') return 'disconnected'
  if (ctx.agent.toolPaused[key]) return 'paused'
  return 'connected'
}
/** The first connected tool whose login failed, with since when, or null when every one reads. The banner and Activity name it. */
export const lostTool = (ctx: Ctx): { key: string; since: Instant } | null => {
  for (const key of ctx.data.tools.connected) {
    const c = ctx.data.tools.connection[key]
    if (c?.status === 'disconnected') return { key, since: c.since }
  }
  return null
}
/**
 * Day one: the agent's data has arrived, no tool is connected yet and the server holds nothing for Today (no cards, and no
 * routine has run, a failed run included), so the agent has nothing to read. Today lists the setup instead of problems. A
 * client that is still loading isn't there yet: it doesn't know its tools. The real client reads its tools (route
 * 70); until that read lands (or when it fails) `connected` is empty, and what the server already holds for Today ends day one.
 */
export const isFirstDay = (data: AgentData): boolean =>
  data.status === 'ready' && FIRST_DAY_LISTS.every(k => listState(data, k) === 'ready') && noToolsYet(data)
/** The lists Today stands on: the tools, what the check found and the routines. Until all three are read it is loading, not day one. */
export const FIRST_DAY_LISTS = ['tools', 'problems', 'routines'] as const satisfies readonly ResourceKey[]

/**
 * Where one list a page shows stands: `loading` while its read is under way (or the whole client loads, as in the
 * demo's Loading scenario), `error` when its read failed, else `ready`. A page says "nothing here" only when its own list
 * is `ready` and empty.
 */
export type ListState = 'loading' | 'error' | 'ready'
export function listState(data: AgentData, key: ResourceKey): ListState {
  if (data.status === 'loading') return 'loading'
  const r = Object.hasOwn(data.resources, key) ? data.resources[key] : undefined
  if (!r) return 'ready'
  return r.status
}
/** Whether any of Today's lists is still being read: Today shows its skeleton, never the day-one screen. */
export const todayLoading = (data: AgentData): boolean => FIRST_DAY_LISTS.some(k => listState(data, k) === 'loading')
/** Whether all of Today's lists are read: only then may a screen say setup is done, or still open. */
export const todayListsRead = (data: AgentData): boolean => FIRST_DAY_LISTS.every(k => listState(data, k) === 'ready')
/**
 * Whether a screen may say "no tools are connected yet": none is connected and the server holds nothing for Today (no cards,
 * no routine run). With `connected` empty but cards or a run present (the real client's tools read not landed or failed),
 * the list is unknown, not empty, so such copy stays out.
 */
export const noToolsYet = (data: AgentData): boolean =>
  data.tools.connected.length === 0 && data.problems.length === 0 && !data.routines.some(r => r.last !== undefined)

/**
 * Whether the composer may send: while the models are read and none is known yet Send waits and no "No model yet"
 * shows. Models already known (the demo's Loading scenario, where the morning check reads the tools) send as usual.
 * `noModel`: why there's none to answer with. Only a list that was read says none is on; one that `failed` says nothing.
 */
export function modelsReady(data: AgentData, settings: Record<string, string>): { loading: boolean; noModel: false | 'none' | 'failed' } {
  const read = data.models.length > 0 ? 'ready' : listState(data, 'models')
  return { loading: read === 'loading', noModel: read === 'error' ? 'failed' : read === 'ready' && thinkingModes(data, settings).every(m => !m.on) && 'none' }
}

/**
 * What to say when there are no readable tools. An unknown list makes no claim. `connected` is the caller's count of
 * connected tools (the composer's counts a connection that has worked too), so the note never says none are connected
 * beside a label that counts one.
 */
export function emptyToolsNote(data: AgentData, connected: number): { kind: 'none' | 'unreadable'; text: string } | null {
  // While the tools are read, or when that read failed, nothing is known.
  if (listState(data, 'tools') !== 'ready') return null
  if (connected > 0) return { kind: 'unreadable', text: "Your Inhouse agent can't read any of your tools right now." }
  if (noToolsYet(data)) return { kind: 'none', text: 'No tools are connected yet.' }
  return null
}

/** When a tool being set up should connect, as its row on Tools says it. */
const SETUP_DUE: Record<ToolSetup['due'], string> = { today: 'Connecting today', tomorrow: 'Tomorrow', 'this-week': 'This week' }
/** When a tool being set up should connect ("Connecting today"), or null when it has no setup entry. */
export const setupDue = (data: AgentData, key: string): string | null => Object.hasOwn(data.tools.setup, key) ? SETUP_DUE[data.tools.setup[key].due] : null
/** The connected tools the agent can read right now, in display order: not paused, not disconnected. */
export const readingTools = (ctx: Ctx): string[] => ctx.data.tools.connected.filter(k => toolState(ctx, k) === 'connected')
/**
 * The composer's tools ("Tools read in this chat"): the built-in tools the agent reads now, then the tools connected by
 * address that are live and not paused, in the order the data lists them. The server lists only the connections this
 * person may use (everyone's, and their own personal ones). `connected` and `reading` are the label's counts, as Tools
 * counts them: every tool that has worked, and those read now.
 */
export const chatTools = (ctx: Ctx): { keys: string[]; connected: number; reading: number } => {
  const { details } = ctx.data.tools
  const worked = Object.keys(details).filter(k => {
    const c = details[k]!.connection
    return c !== undefined && connectionWorked(c.state)
  })
  const live = worked.filter(k => details[k]!.connection!.state === 'live' && details[k]!.paused !== true)
  const counts = toolCounts(ctx)
  return { keys: [...readingTools(ctx), ...live], connected: counts.connected + worked.length, reading: counts.reading + live.length }
}
/** A tool by the vendor its questions are about (the picks' and starter questions' key), and where it lives in `tools.details` (for Tools and its logo). */
export interface VendorTool { vendor: string; key: string; name: string }
/** A connected vendor none of whose tools can be read now: paused, or every connection with its logo paused or lost. */
export interface StoppedTool extends VendorTool { paused: boolean; lost: 'login' | 'key' | 'down' | null }
/**
 * The tools by vendor, as the server names them in the day's picks (server/today/picks.ts `starterToolsOf`): a
 * built-in tool by its own key, and a tool connected by address by the logo its address earns (`mcp:<slug>` with logo
 * `stripe` is Stripe). Readable: a built-in tool connected and read now, or a connection that has worked, is live and
 * isn't paused. Stopped: a vendor that is connected but has no readable entry (paused, its login ended or down). One
 * entry per vendor, the first in the data's order (the store first). `'brand'` leaves out a person's own connections:
 * the store check reads the brand's only, while a person's task reads theirs too.
 */
export function vendorTools(ctx: Ctx, only?: 'brand'): { readable: VendorTool[]; stopped: StoppedTool[] } {
  const { connected, details } = ctx.data.tools
  const readable: VendorTool[] = []
  const stopped: StoppedTool[] = []
  const add = <T extends VendorTool>(list: T[], t: T) => { if (!list.some(x => x.vendor === t.vendor)) list.push(t) }
  for (const key of connected) {
    const state = toolState(ctx, key)
    const t = { vendor: key, key, name: toolDetail(ctx.data, key).name }
    if (state === 'connected') add(readable, t)
    else if (state === 'paused' || state === 'disconnected') add(stopped, { ...t, paused: state === 'paused', lost: state === 'disconnected' ? 'login' : null })
  }
  for (const key of Object.keys(details)) {
    const d = details[key]!
    const c = d.connection
    if (connected.includes(key) || c === undefined || !connectionWorked(c.state) || (only === 'brand' && c.personal === true)) continue
    const t = { vendor: c.logo ?? key, key, name: d.name }
    if (c.state === 'live' && d.paused !== true) add(readable, t)
    else add(stopped, { ...t, paused: d.paused === true, lost: lostOf(c.state) })
  }
  return { readable, stopped: stopped.filter(t => !readable.some(r => r.vendor === t.vendor)) }
}
/**
 * The tools in the composer's list switched off for this chat, by hub account id: what a send tells the server to leave
 * out of the turn (a connection's `mcp:<slug>`, a built-in tool's `shopify:store`). A tool with no account id (the demo's
 * sample tools) has none to send.
 */
export const connectionsOff = (ctx: Ctx, off: Readonly<Record<string, boolean>>): string[] =>
  chatTools(ctx).keys.flatMap(k => {
    const d = ctx.data.tools.details[k]
    const id = d?.connection?.id ?? d?.accountId
    return off[k] === true && id !== undefined ? [id] : []
  })
/** The store: the check can't run without it, so it can't be switched off for the check. */
const CHECK_STORE = 'shopify'
/**
 * Whether the check has problem kinds for this vendor: the store and the tools it can leave out, which settings-table.ts
 * pins to the tools the server's check has kinds for (`KIND_TOOLS`, server/today/coverage.ts). A tool without kinds is
 * never read, so no list of what the check reads names it.
 */
const hasKinds = (vendor: string | undefined): vendor is string => vendor === CHECK_STORE || (CHECK_OFF_TOOLS as readonly string[]).includes(vendor ?? '')
/**
 * The tools the check read, by Tools key. Only a tool the check has kinds for counts (`KIND_TOOLS`, the list the
 * server's check goes by): a built-in tool outside it, such as the demo's Amazon, Xero or Meta Ads, is connected for
 * tasks and never read by the check. Built-in tools are the `connected` keys. A tool connected by address is never in
 * `connected`: it is a `details` entry with a connection, and the check reads it when it is the brand's own (not one
 * person's), its vendor is one the check has kinds for, it has worked and it answers now with its login intact. The
 * server's check skips a paused connection, so it isn't one either. A tool in `off` (vendors switched off for the check)
 * is left out: what the shown run left out (`shownOff`) for words about that run, the setting as it is now for what the
 * check reads from here on. A vendor counts once. Pausing a built-in tool later doesn't change what was read.
 */
function checkTools(ctx: Ctx, off: readonly string[]): string[] {
  const { connected, details } = ctx.data.tools
  const read: { key: string; vendor: string }[] = []
  for (const key of connected) {
    const vendor = details[key]?.connection?.logo ?? key
    if (hasKinds(vendor) && !off.includes(vendor) && toolState(ctx, key) !== 'disconnected') read.push({ key, vendor })
  }
  for (const [key, d] of Object.entries(details)) {
    const c = d.connection
    if (connected.includes(key) || c === undefined || c.personal === true || !connectionWorked(c.state)) continue
    const vendor = c.logo
    if (!hasKinds(vendor) || vendor === CHECK_STORE || off.includes(vendor)) continue
    if (lostOf(c.state) === null && d.paused !== true) read.push({ key, vendor })
  }
  return read.filter((t, i) => read.findIndex(x => x.vendor === t.vendor) === i).map(t => t.key)
}
/** The tools the shown run was made to leave out, as the run recorded them: the setting may have changed since. */
const shownOff = (ctx: Ctx): string[] => (ctx.data.todayScene.offTools ?? []).map(t => t.tool)
/** The tools an Admin has switched off for the check now: what its next run leaves out. */
export const checkOffNow = (ctx: Ctx): string[] => checkToolsOff(ctx.agent.settings[CHECK_OFF_SETTING])
/** The tools the check reads, by the setting as it is now (`checkTools`): the routine row's logos. */
export const morningReadTools = (ctx: Ctx): string[] => checkTools(ctx, checkOffNow(ctx))
/** One row of the built-in check's "Reads" list. `always`: the store, which the check can't run without. */
export interface CheckRead { tool: string; name: string; always: boolean; on: boolean }
/**
 * The built-in check's "Reads" list on its sheet, by vendor: the store first, always read, then each connected tool an
 * Admin can switch off for the check, in the check's own order. Those are the tools the check has kinds for
 * (`KIND_TOOLS`), the same ones the routine's row counts (`checkTools`), so a connected tool the check never reads has
 * no row. A tool that is paused or lost its login still has its row: the switch says what the check is asked to read,
 * not whether the tool answers. A person's own connection has none: the check reads the brand's connections only.
 */
export function checkReads(ctx: Ctx): CheckRead[] {
  const off = checkOffNow(ctx)
  const { readable, stopped } = vendorTools(ctx, 'brand')
  const connected = [...readable, ...stopped]
  const store = connected.find(t => t.vendor === CHECK_STORE)
  return [
    ...(store ? [{ tool: store.vendor, name: store.name, always: true, on: true }] : []),
    ...CHECK_OFF_TOOLS.flatMap(tool => {
      const t = connected.find(c => c.vendor === tool)
      return t ? [{ tool, name: t.name, always: false, on: !off.includes(tool) }] : []
    }),
  ]
}
/** The setting's value with `tool` switched off or back on; the tools already off stay off, connected or not. Null for none. */
export function checkOffValue(stored: string | undefined, tool: string, on: boolean): string | null {
  const off: readonly string[] = checkToolsOff(stored)
  return CHECK_OFF_TOOLS.filter(t => (t === tool ? !on : off.includes(t))).join('\n') || null
}
/** The Tools page's counts. `reading` is what "Connected" can honestly claim the agent reads now. */
export const toolCounts = (ctx: Ctx) => {
  const states = ctx.data.tools.connected.map(k => toolState(ctx, k))
  return {
    connected: states.length,
    reading: states.filter(x => x === 'connected').length,
    paused: states.filter(x => x === 'paused').length,
    disconnected: states.filter(x => x === 'disconnected').length,
  }
}

export interface ToolAbility { key: 'read' | 'draft'; icon: string; title: string; text: string; tag: string }
export interface ToolView {
  key: string
  name: string
  state: ToolState
  /** The status chip: "Connected", "Access paused", "Disconnected · login expired at 5:41 AM", "Being connected". */
  statusText: string
  /** The Tools list row's second line. */
  listLine: string
  /** "Last read" on the tool page: when the agent last read it, or null (no row) when that isn't known. */
  lastRead: string | null
  /** Read, and Draft for your approval where it may: each says On, Paused, Off or Not yet. */
  abilities: ToolAbility[]
  /** Suggested questions: only while the agent can read the tool. */
  examples: string[]
}
/** When a tool was connected ("Nov 2"), or when one being connected goes live ("Live by Fri, Nov 20"). */
export const sinceLine = (d: ToolDetail, d0: Display): string => {
  if (d.since) return fmtDay(d.since, d0)
  if (d.liveBy) return `Live by ${fmtWeekday(d.liveBy, d0)}`
  throw new Error(`Tools data: "${d.name}" has no connected or going-live date.`)
}

/** When a login expired: its time today ("at 5:41 AM"), else the day ("on Nov 14"): a bare time on an earlier day reads as today's. */
export const loginExpiredAt = (at: Instant, d: Display): string => daysBefore(at, nowOf(), d) === 0 ? `at ${fmtTime(at, d)}` : `on ${fmtDay(at, d)}`

export function toolView(ctx: Ctx, key: string): ToolView {
  const d = toolDetail(ctx.data, key)
  const state = toolState(ctx, key)
  const d0 = display()
  // `disconnected` means `tools.connection` has this tool (toolState), with when its login failed.
  const lostAt = state === 'disconnected' ? loginExpiredAt(ctx.data.tools.connection[key]!.since, d0) : ''
  // A first login that failed (never connected, so `off`): the same failed-login status and line as a lost one.
  const failedFirst = state === 'off' && d.loginFailedAt ? loginExpiredAt(d.loginFailedAt, d0) : null
  const lastRead = ctx.data.tools.lastRead[key] ?? ctx.data.tools.lastRead.default
  const hasLastRead = lastRead.ms > 0
  const readAt = hasLastRead ? fmtTime(lastRead, d0) : ''
  const readDay = hasLastRead ? fmtDayWord(lastRead, nowOf(), d0) : ''
  const tagOf = { connected: 'On', paused: 'Paused', disconnected: 'Off', connecting: 'Not yet', off: 'Off' }[state]
  const setup = Object.hasOwn(ctx.data.tools.setup, key) ? SETUP_DUE[ctx.data.tools.setup[key].due] : null
  const ability = (k: ToolAbility['key'], icon: string, title: string, text: string): ToolAbility => ({ key: k, icon, title, text, tag: tagOf })
  return {
    key, name: d.name, state,
    statusText: failedFirst !== null ? `Disconnected · login expired ${failedFirst}` : { connecting: 'Being connected', connected: 'Connected', paused: 'Access paused', disconnected: `Disconnected · login expired ${lostAt}`, off: 'Not connected' }[state],
    // Being connected: on day one, when Today's setup list says it connects; else when it goes live ("Live by Fri, Nov 20").
    listLine: state === 'connecting' ? setup ?? sinceLine(d, d0) : failedFirst !== null ? 'Needs reconnecting' : { connected: !hasLastRead ? 'Connected' : readDay === 'today' ? `Read ${readAt}` : `Read ${readDay}, ${readAt}`, paused: 'Access paused', disconnected: 'Needs reconnecting', off: 'Not connected' }[state],
    // The real day of the read: "Today" only when it was today.
    lastRead: state === 'connecting' || state === 'off' || !hasLastRead ? null : `${cap1(readDay)}, ${readAt}`,
    abilities: [
      ability('read', 'visibility', 'Read', d.read),
      // Drafting only while a write operation on this tool is enabled: the page says what is true, read only.
      ...(d.acts ? [ability('draft', 'edit_note', 'Draft for your approval', d.draft)] : []),
    ],
    examples: state === 'connected' ? d.ex : [],
  }
}

export const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
export const uncap = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const lower1 = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/** Names as a sentence lists them: "Shopify, Amazon and Meta Ads" (no Oxford comma). */
export const listNames = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

/** Up to this many tools, the new task names them all; past it, it names `WORK_IN_NAMED` and counts the rest. */
export const WORK_IN_ALL = 4
export const WORK_IN_NAMED = 3
/**
 * The new task's line under its title, from the tools it can read now (in the composer's order, the store first): every
 * name up to `WORK_IN_ALL` ("I can work in Shopify, Klaviyo and Gorgias."), else the first `WORK_IN_NAMED` and the rest
 * as a count the screen makes a link to Tools ("I can work in Shopify, Klaviyo, Gorgias and 2 more of your tools.").
 * The line reads `lead + more + tail`; `more` is empty when every tool is named. For one tool or more.
 */
export const workInLine = (names: string[]): { lead: string; more: string; tail: string } =>
  names.length <= WORK_IN_ALL
    ? { lead: `I can work in ${listNames(names)}.`, more: '', tail: '' }
    : { lead: `I can work in ${names.slice(0, WORK_IN_NAMED).join(', ')} and `, more: `${names.length - WORK_IN_NAMED} more`, tail: ' of your tools.' }

// ---------- the person and the cap, from Settings ----------

/** The signed-in person's name: the Name they set in Settings, else the agent's current user. */
export const userName = (ctx: Pick<Ctx, 'agent' | 'data'>) => ctx.agent.settings['g:name']?.trim() || ctx.data.meta.currentUser.name
/** The name of the member a record's `by` names (records carry member ids; the name comes from the members list). */
export const byName = (data: AgentData, id: string) => data.people.members.find(m => m.id === id)?.name ?? 'A former member'
/** Who made a brand skill: its `by` without the demo's ", in a task". */
export const skillMaker = (s: { by: string }) => s.by.replace(/, in a task$/, '')
/** The first word of a name: what the greeting uses. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name

/** A money field as typed in Settings ("$400", "1,200", "$0") as dollars, or null when it isn't an amount. */
export const dollarsIn = (v: string | undefined): number | null => {
  if (v === undefined || !v.trim()) return null
  const n = Number(v.replace(/[$,\s%]/g, ''))
  return Number.isFinite(n) && n >= 0 ? n : null
}
/** This month's spending cap: the Monthly cap set in Settings, else the agent's. */
export const usageCap = (ctx: Pick<Ctx, 'agent' | 'data'>): Money => {
  const typed = dollarsIn(ctx.agent.settings['s:cap'])
  return typed === null ? ctx.data.usage.cap : moneyOf(typed, ctx.data.usage.cap.currency)
}
/** The alert level, percent of the cap: set in Settings, else the agent's. */
export const usageAlertAt = (ctx: Ctx) => dollarsIn(ctx.agent.settings['s:alert']) ?? ctx.data.usage.alertAt

/** No limit is set: the server reads an unset one as $0, which nobody can save, and runs nothing until there is one. */
export const noCap = (cap: Money): boolean => cap.minor <= 0

export interface CapStatus {
  /** What was spent this month: from the agent's data, never rescaled by the cap. */
  spent: Money
  cap: Money
  alertAt: number
  /** Spend reached the cap: chats, routines and jobs pause. */
  reached: boolean
  /** The banner's line at the cap, from those values. */
  bannerText: string
}
/** Spend against the cap. A new cap never rewrites what was spent; only these comparisons move with it. */
export function capStatus(ctx: Ctx): CapStatus {
  const { usage } = ctx.data
  const spent = usage.total
  const cap = usageCap(ctx)
  const alertAt = usageAlertAt(ctx)
  return {
    spent, cap, alertAt,
    // The server's own answer when it judged the cap Settings shows now (Usage does the same); else spend against the cap.
    // Before the usage is read both are zero, and $0 of $0 is not a limit reached.
    reached: listState(ctx.data, 'usage') === 'ready'
      && ((usage.cap.minor === cap.minor ? usage.capReached : undefined) ?? spent.minor >= cap.minor),
    bannerText: noCap(cap) ? 'Tasks, routines and jobs are paused until an admin sets a monthly limit. Waiting drafts can still be approved.'
      : `Your Inhouse agent has used ${fmtMoney(spent, display())} of ${fmtMoney(cap, display())} this month, so tasks, routines and jobs are paused until next month or until an admin raises the spending limit. Waiting drafts can still be approved.`,
  }
}

/** Days in the calendar month for a `"YYYY-MM"` key, 30 when absent (the demo's months carry no key). A malformed key throws. */
export function monthLength(monthKey?: string): number {
  if (monthKey === undefined) return 30
  const m = monthKey.match(/^(\d{4})-(0[1-9]|1[0-2])$/)
  if (!m) throw new Error(`usageSummary: malformed month key ${JSON.stringify(monthKey)}`)
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
}

/**
 * The sentence under a month's amount on Usage and the note beside its cap bar. `reached`: at the cap, now or when the
 * month closed. A finished month never says that nothing was paused: its cap may have been raised after a pause.
 * Uses the real length of `monthKey` when present, defaulting to 30 for demo months with no key.
 */
export function usageSummary(m: { monthKey?: string; total: Money; cap: Money; alertAt: number; daily: Money[]; alertsChannel?: boolean }, thisMonth: boolean, reached: boolean): { hint: string; capNote: string } {
  const d0 = display()
  const total = majorOf(m.total), cap = majorOf(m.cap), days = m.daily.length
  const monthLen = monthLength(m.monthKey)
  const pctNum = cap > 0 ? Math.round(total / cap * 100) : 0
  const over = cap > 0 && total > cap
  const capText = fmtMoney(m.cap, d0)
  const projected = days > 0 ? total / days * monthLen : 0
  const daysLeft = Math.max(0, monthLen - days)
  const hint = !thisMonth
    ? over ? `Went over your ${capText} limit` : reached ? `Reached your ${capText} limit` : `Finished under your ${capText} limit`
    : noCap(m.cap) ? 'No monthly limit is set'
    : reached
      ? `Spending limit reached with ${daysLeft} days of the month left`
      : days === 0
        ? 'Nothing spent yet this month'
        : `On track for about ${fmtMoney(moneyOf(Math.round(projected), m.total.currency), d0)} this month, ${projected > cap ? 'over' : 'under'} your limit`
  const capNote = !thisMonth
    ? `Closed at ${pctNum}% of the limit.`
    : noCap(m.cap) ? 'No monthly limit is set. Tasks, routines and jobs are paused until an admin sets one.'
    : reached
      ? 'Spending limit reached. Tasks, routines and jobs are paused until next month or until an admin raises the spending limit.'
      : `Admins get a notification at ${m.alertAt}%${m.alertsChannel ? ', and your alerts channel gets a post' : ''}. Your Inhouse agent pauses tasks, routines and jobs at the limit.`
  return { hint, capNote }
}

export function flags(ctx: Ctx) {
  const { agent } = ctx
  // Day one and loading are what the agent's data says (a real client starts loading), not a scenario name.
  const isFirst = isFirstDay(ctx.data)
  const isLoading = todayLoading(ctx.data)
  // A tool's login failed: the agent's data says so (`tools.connection`), not a scenario name.
  const disc = lostTool(ctx) !== null
  // At the cap when this month's spend reached it: the Cap reached scenario's data spends exactly the cap, and a cap set
  // below the spend in Settings reaches it too.
  const cap = !isFirst && !isLoading && capStatus(ctx).reached
  return {
    isFirst, isLoading, disc, cap,
    noData: isFirst || isLoading,
    /** Routines and jobs are stopped: paused by a person or at the cap. */
    pausedEff: !!agent.paused || cap,
    paused: !!agent.paused,
  }
}

/** The problems a person hasn't set aside (snoozed, dismissed or chose not to send): what Today lists and every count uses. */
export const visibleProblems = (ctx: Ctx): Problem[] => ctx.data.problems.filter(p => !ctx.agent.setAside[p.id])

export function pendingIds(ctx: Ctx): string[] {
  const { agent } = ctx
  if (flags(ctx).noData) return []
  return ctx.data.problems
    // Only a real draft waits for approval: the server's morning-check placeholder has nothing to approve.
    .filter(p => !agent.approved[p.id] && !agent.setAside[p.id] && hasDraft(p))
    .map(p => p.id)
}

export type DraftMode = 'watch' | 'waiting' | 'approved'

export interface DraftView {
  problem: Problem
  mode: DraftMode
  draftTitle: string
  lines: [string, string][]
  body: string | null
  bodyLabel: string | null
  /** What the draft is ("Email", "Purchase order"): the Today sheet's header and the panel's document label. */
  kind: string
  /** The sources' names, deduplicated ("Amazon · Xero"). */
  sourceNames: string
  cta: string
  approvedAt: string | null
  doneText: string
  approvedLine: string
  suggestedNext: string
}

/** The problem carries a draft someone can act on: lines or text (the server's Watch placeholder has none). */
export const hasDraft = (p: Problem): boolean => {
  const d = p.draft
  return d.lines.length > 0 || !!d.body
}

export function draftView(ctx: Ctx, id: string): DraftView {
  const { agent } = ctx
  const p = problemById(ctx.data, id)
  const dr = p.draft
  const rec = agent.approved[id]
  const at = rec ? fmtTime(rec.at, display()) : null
  const sent = !!agent.sent[id]
  // Approved items show the wording taken at approval time, so history never rewrites itself.
  const title = rec ? rec.title : dr.title
  const srcLine = p.sources.map(s => s.name).filter((v, i, a) => a.indexOf(v) === i).join(' · ')
  return {
    problem: p,
    // No real draft (the server's morning-check placeholder: no lines, no text) reads as Watch:
    // there's nothing to edit, approve or hold back, only the suggestion.
    mode: at ? 'approved' : hasDraft(p) ? 'waiting' : 'watch',
    draftTitle: title,
    lines: dr.lines,
    // A draft with no text of its own takes a note once a person writes one.
    body: agent.edits[id] ?? dr.body ?? null,
    bodyLabel: dr.bodyLabel ?? (agent.edits[id] !== undefined ? 'Your note' : null),
    kind: dr.kind ?? (dr.body ? 'Email' : 'Draft'),
    sourceNames: srcLine,
    cta: dr.cta || 'Approve',
    approvedAt: at,
    doneText: rec ? (!dr.rev && !sent ? `Approved: ${lower1(title)}` : rec.doneText) : p.doneText,
    approvedLine: `Approved by ${firstName(rec ? byName(ctx.data, rec.by) : userName(ctx))} at ${at}${dr.rev ? '' : sent ? ' · sent' : ' · going out'} · logged in Activity`,
    suggestedNext: cap1(p.next),
  }
}

// ---------- Activity ----------

export type ActivityKind = 'read' | 'change' | 'needs' | 'problem'
export interface ActivityRow {
  key: string
  /** The day it's listed under, as shown ("Today", "Fri, Nov 13"). */
  day: string
  /** The time, as shown. Never sort on it: use `at`. */
  t: string
  /** When: what a day's rows sort by. */
  at: Instant
  /** When a person did it on the real clock: breaks a tie on `at` (the demo clock stops at 11:59 AM). */
  loggedAt?: Instant
  icon: string
  text: string
  who: string
  /** The full name of the person who did it, for the avatar, when `who` shows only the first name. */
  whoBy?: string
  kind: ActivityKind
  /** What `getTrace` takes. Missing when the agent has no run to show. */
  trace?: string
  /** A routine run's report the line opens, for a viewer who may read it. */
  run?: { routineId: string; chatId: string }
  /** Background and text color classes for the row's icon tile. */
  iconTone: string
  why: string
  result: string
  by: string
  fix?: string
  /** What Undo reverses, when it still applies. */
  undo?: { type: 'setAside'; id: string }
  review?: string
}

/** The icon a line without a hand-picked one shows, by its kind. */
const ACTIVITY_ICON = { read: 'visibility', change: 'check_circle', needs: 'front_hand', problem: 'error' } as const

// A failed run's line arrives with the stored reason code in it ("It stopped with sdk_error"); a person reads words.
// The reasons are the server's: a turn's failure or cancel reason, a result handler's, an admission refusal that ends a
// wait, and `job_<outcome>`. derive.activity.test.ts holds the list and fails for one without words.
export const STOP_WORDS: Readonly<Record<string, string>> = {
  // The spending and size limits.
  cap_reached: 'The spending limit was reached', no_limit: 'No monthly spending limit is set', job_budget: "The job's budget ran out", turn_budget: 'It reached the spending limit for one task',
  budget_busy: 'Other work was using the budget that was left', budget_wait: 'It waited too long for its budget', max_turns: 'It took too many steps',
  input_too_long: 'It read more than the model can take in one run', timeout: 'It took too long',
  // Busy or switched off.
  pool_full: 'Too much other work was running', queue_full: 'Too many tasks were already waiting', paused: 'Inhouse was paused',
  draining: 'Inhouse was updating', model_off: 'Its model was switched off', model_unavailable: "The model service wasn't available",
  provider_changed: 'The model provider changed',
  // Someone ended it, or what it ran in is gone.
  stopped: 'It was stopped', answer_stopped: 'Its answer was stopped', interrupted: 'It was interrupted', deleted: 'Its task was deleted',
  removed: 'The person it ran for was removed from the team', not_found: 'Its task is gone', waiting_answer: 'Its task was waiting for an answer',
  session_damaged: "Its task couldn't be continued", session_unusable: "Its task couldn't be continued", session_reset: 'Its task was reset',
  job_done: 'Its job had already finished', job_failed: 'Its job failed', job_cancelled: 'Its job was cancelled',
  job_time: 'Its job ran out of time', job_stuck: 'Its job stopped making progress', job_taken_over: 'Someone took over its job',
  // What it could read or make.
  not_connected: "Shopify isn't connected", incomplete: "Some of your tools couldn't be read", run_failed: "It didn't finish",
  invalid_result: "Its result couldn't be used", structured_output: "Its result couldn't be used",
  // Faults.
  sdk_error: 'Something went wrong partway', session_crashed: 'Something went wrong partway', protocol: 'Something went wrong partway',
  store: "Its work couldn't be saved", files: "Its files couldn't be opened", unknown: 'Something went wrong partway',
}
export const plainWhy = (why: string): string => {
  const code = /^It stopped with (\S+?)\.?$/.exec(why)?.[1]
  return code === undefined ? why : (Object.hasOwn(STOP_WORDS, code) ? STOP_WORDS[code]! : 'Something went wrong partway')
}

export function activityRows(ctx: Ctx): ActivityRow[] {
  const { agent } = ctx
  const f = flags(ctx)
  const rows: Omit<ActivityRow, 'key'>[] = []
  const d0 = display()
  const base = { day: 'Today', iconTone: 'bg-background text-foreground-3' }
  /** A row's shown time and its instant. */
  const when = (at: Instant) => ({ t: fmtTime(at, d0), at })
  for (const p of ctx.data.problems.filter(x => agent.approved[x.id])) {
    const dv = draftView(ctx, p.id)
    const { at, by: byId, loggedAt } = agent.approved[p.id]
    const by = byName(ctx.data, byId)
    rows.push({ ...base, ...when(at), loggedAt, icon: 'check_circle', text: dv.doneText, who: `${firstName(by)} approved`, whoBy: by, kind: 'change', trace: p.trace, iconTone: 'bg-background text-foreground',
      why: `${p.title}.`, result: `${dv.doneText}.`,
      by: `Drafted by Inhouse agent at ${fmtTime(p.draftedAt, d0)}, approved by ${by} at ${fmtTime(at, d0)}.` })
  }
  for (const id of pendingIds(ctx)) {
    const p = problemById(ctx.data, id), dv = draftView(ctx, id)
    rows.push({ ...base, ...when(p.draftedAt), icon: 'front_hand', text: `Drafted: ${lower1(dv.draftTitle)}`, who: 'Waits for you', kind: 'needs', trace: p.trace,
      iconTone: 'bg-warning-tint text-warning-text', review: id,
      why: `${p.title}.`, result: 'Nothing has gone out. The draft waits in Approvals.',
      by: 'Drafted by Inhouse agent. Anyone who approves can send it.' })
  }
  // Every set-aside problem is logged too, with Undo, as the toast offered.
  for (const p of ctx.data.problems) {
    const rec = agent.setAside[p.id]
    if (!rec) continue
    const dv = draftView(ctx, p.id)
    const line = {
      snoozed: { icon: 'snooze', text: `Snoozed: ${p.title}`, result: 'Off Today and Approvals until tomorrow. Nothing has gone out.' },
      dismissed: { icon: 'do_not_disturb_on', text: `Dismissed: ${p.title}`, result: "Marked as not a problem, so it won't come back today. Nothing has gone out." },
      declined: { icon: 'cancel_schedule_send', text: `Not sent: ${lower1(dv.draftTitle)}`, result: 'The draft left Approvals and nothing went out.' },
      done: { icon: 'check_circle', text: `Done: ${p.title}`, result: "Marked as done, so it won't come back. Nothing has gone out." },
    }[rec.reason]
    rows.push({ ...base, ...when(rec.at), loggedAt: rec.loggedAt, icon: line.icon, text: line.text, who: firstName(byName(ctx.data, rec.by)), whoBy: byName(ctx.data, rec.by), kind: 'change', trace: p.trace, iconTone: 'bg-background text-foreground-3',
      undo: { type: 'setAside', id: p.id }, why: `${p.title}.`, result: line.result, by: `${byName(ctx.data, rec.by)}, at ${fmtTime(rec.at, d0)}. Drafted by Inhouse agent at ${fmtTime(p.draftedAt, d0)}.` })
  }
  const { today, earlier } = ctx.data.activity
  // The demo's first line is the morning check (its trace is `morning`; a Member's copy has none, as they may not read its
  // steps, so its routine tells), with `{read}` and `{result}` filled from state. The
  // product's lines are the server's, already complete, and its traces are run ids: every one of today's goes through the
  // generic row below, as the earlier days' do. Keyed on the trace or the routine, which a member's name can't set.
  const first = today[0]
  const isMorning = first?.trace === 'morning' || (first?.trace === undefined && first?.run?.routineId === 'routine-morning-check')
  const morning = isMorning && first?.text.includes('{read}') ? first : undefined
  if (!morning) {
    for (const e of today) {
      rows.push({ ...base, ...when(e.at), icon: ACTIVITY_ICON[e.kind], kind: e.kind, trace: e.trace, who: e.who, whoBy: e.actorId ? byName(ctx.data, e.actorId) : undefined,
        why: plainWhy(e.why), by: fmtProse(e.by, d0), text: e.text, result: e.result, iconTone: e.kind === 'problem' ? 'bg-destructive-tint text-destructive' : base.iconTone, ...(e.run ? { run: e.run } : {}) })
    }
  }
  if (morning) {
    if (f.disc) {
      const { key: tool, since: at } = lostTool(ctx)!
      const name = toolDetail(ctx.data, tool).name
      rows.push({ ...base, ...when(morning.at), icon: 'link_off', text: `Couldn't read ${name}: the login expired`, who: 'Skipped', kind: 'problem', trace: morning.trace,
        iconTone: 'bg-destructive-tint text-destructive', why: `The ${name} login expired ${loginExpiredAt(at, d0)}.`,
        result: `It tried 3 times, then carried on without it. Today's list may be missing updates from ${name}. Nothing was changed.`,
        by: 'Inhouse agent, on schedule.', fix: `Reconnect ${name} in Plugins > Connectors. It reads it again at the next check.` })
    }
    // The morning line's tools are the ones the check read, and what it found is its routine's own last result, never the
    // cards on Today: another routine found some of them.
    const read = checkTools(ctx, shownOff(ctx))
    const found = ctx.data.routines.find(r => r.id === morning.run?.routineId)?.last?.result
    // With no tool connected yet (day one), the morning check read nothing, so it has no line.
    if (read.length && found !== undefined) {
      const fill = fillActivity(ctx)
      rows.push({ ...base, ...when(morning.at), icon: 'visibility', kind: 'read', trace: morning.trace, who: morning.who, why: morning.why, by: fmtProse(morning.by, d0),
        text: fill(morning.text).replace('{result}', found.charAt(0).toLowerCase() + found.slice(1)), result: fill(morning.result), ...(morning.run ? { run: morning.run } : {}) })
      // The routines that ran today, after the morning check (none on day one: nothing was connected to read).
      for (const e of today.slice(1)) {
        rows.push({ ...base, ...when(e.at), icon: 'visibility', kind: e.kind, trace: e.trace, who: e.who, why: plainWhy(e.why), by: fmtProse(e.by, d0), text: e.text, result: e.result, ...(e.run ? { run: e.run } : {}) })
      }
    }
  }
  for (const e of earlier) {
    const change = e.kind === 'change'
    rows.push({ day: fmtWeekday(e.at, d0), ...when(e.at), icon: change ? 'check_circle' : e.text.startsWith('Saved the weekly') ? 'summarize' : ACTIVITY_ICON[e.kind], text: e.text, who: e.who,
      kind: e.kind, trace: e.trace, iconTone: change ? 'bg-background text-foreground' : 'bg-background text-foreground-3', why: plainWhy(e.why), result: e.result, by: fmtProse(e.by, d0), ...(e.run ? { run: e.run } : {}) })
  }
  return rows.map(r => ({ ...r, key: `${r.day}|${r.t}|${r.text}` }))
}

/** Group by day (order of first appearance), newest first inside a day. */
export function groupByDay(rows: ActivityRow[]) {
  const days: { label: string; rows: ActivityRow[] }[] = []
  for (const r of rows) {
    let g = days.find(d => d.label === r.day)
    if (!g) { g = { label: r.day, rows: [] }; days.push(g) }
    g.rows.push(r)
  }
  for (const g of days) {
    g.rows = g.rows.map((r, i) => [r, i] as const).sort((a, b) => b[0].at.ms - a[0].at.ms || (b[0].loggedAt?.ms ?? 0) - (a[0].loggedAt?.ms ?? 0) || a[1] - b[1]).map(x => x[0])
  }
  return days
}

// ---------- Chats ----------

/**
 * The conversation a chat starts with. Ids come from the chat, the turn and the part
 * index in the agent's full thread, so they stay the same when an approval event appears.
 */
export function chatMessages(ctx: Ctx, chatId: string): ChatMessage[] {
  const { agent } = ctx
  const out: ChatMessage[] = []
  const thread = ctx.data.chat.chats.find(c => c.id === chatId)
  thread?.turns.forEach((turn, t) => {
    // A sample question is stamped with its chat's time (the sample has no time per turn), for the thread's time marker.
    if (turn.role === 'user') { out.push({ id: `${chatId}-t${t}`, role: 'user', text: turn.text, at: thread.at }); return }
    // The approval note goes after the whole turn, so the turn's parts stay together (one set of thumbs, one Regenerate).
    let note: ChatMessage | undefined
    turn.parts.forEach((part, k) => {
      out.push({ id: `${chatId}-t${t}-p${k}`, role: 'agent', trace: turn.trace, model: turn.model, part })
      if (part.type !== 'approval') return
      const at = agent.approved[part.problemId]
      if (at) note = { id: `${chatId}-t${t}-approved`, role: 'event', text: `${firstName(byName(ctx.data, at.by))} approved: ${lower1(at.title)} · ${fmtTime(at.at, display())}` }
    })
    if (note) out.push(note)
  })
  return out
}

/** "6:00 AM", "8:00 AM and 2:00 PM", "6:00 AM, 10:00 AM and 2:00 PM": times of a day, no comma before "and". */
const clocksOf = (times: ClockTime[]) => listNames(times.map(c => fmtClock(c, display())))

/**
 * "Every weekday at 6:00 AM" style schedule sentence: Daily, Weekdays, Weekly (`day` names the days: "Monday" or "Monday,
 * Thursday") or Monthly (`day` is "5th" or "last day"), at one time or at each of `times` (the routine's times of day, when
 * it runs more than once a day; `time` is the earliest).
 */
export const whenOf = (r: { freq?: string; day?: string; time?: ClockTime; times?: ClockTime[] }) => {
  if (!r.freq || !r.time) return ''
  const days = r.freq === 'Monthly' ? `On the ${r.day} of every month`
    : r.freq === 'Weekdays' || (r.freq === 'Daily' && r.day === 'Weekdays') ? 'Every weekday'
      : r.freq === 'Daily' ? 'Every day'
        : `Every ${(r.day ?? '').replace(/, ([^,]+)$/, ' and $1')}`
  return `${days} at ${clocksOf(r.times && r.times.length > 1 ? r.times : [r.time])}`
}

/** A routine's last run: "Last run today at 6:00 AM. Found 6 things", "Last run Fri, Nov 13. Saved to Library". */
export const lastRunLine = (last: { at: Instant; result?: string }, now: number): string => {
  const d0 = display()
  const day = fmtDayWord(last.at, now, d0)
  return `Last run ${day === 'today' ? `today at ${fmtTime(last.at, d0)}` : day}${last.result ? `. ${cap1(last.result)}` : ''}`
}

/** Up to two capital letters from a name. */
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?'

/**
 * The team member a label points at: an id, a full name, or text starting with a full name or first name ("Dana
 * approved"). The signed-in person's own label (`me`, their name as set in Settings) is always them, never a teammate
 * who shares the first name. A line that shows only a first name passes the record's full name here, not the label.
 */
export const memberFor = (data: AgentData, who: string, me: string) => {
  const { members } = data.people
  const self = members.find(m => m.id === data.meta.currentUser.id)
  // Yourself on your full name (the Name setting, as records written now carry it): "Dana" doesn't take Dana Kim's lines.
  if (self && who === me) return self
  return members.find(m => m.id === who || m.name === who)
    ?? members.find(m => who.startsWith(m.name) || who.split(/\s+/)[0] === m.name.split(' ')[0])
}

/**
 * The name an avatar draws its initials from. The signed-in person is known by id from the first read of who they are, but
 * the members list comes later (a slow reload): until it is in, their id must not be drawn as if it were a name.
 */
export const avatarName = (data: AgentData, who: string, me: string): string => {
  const m = memberFor(data, who, me)
  if (m) return m.id === data.meta.currentUser.id ? me : m.name
  return who === data.meta.currentUser.id ? me : who
}

/** A member's photo: what they uploaded, else the sample photo. Null when they removed it or have none. */
export const photoOf = (data: AgentData, id: string): string | null =>
  data.people.members.find(m => m.id === id)?.photo || null

/** The effort choices of a model, as the engine names them and as the Settings dropdown shows them. */
export const EFFORTS: [Effort, string][] = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Highest']]
/** The settings key of a mode's effort (value: its label in EFFORTS), of its model (value: a `MODEL_KEYS` one) and of its on switch (value: "off" when the team can't use it). */
export const modeEffortKey = (id: string) => `tm:${id}:effort`
export const modeModelKey = (id: string) => `tm:${id}:model`
export const modeOnKey = (id: string) => `tm:${id}:on`
/** "Opus 5.6 · Extra high": what a mode runs on. */
export const runsOn = (m: { model: string; effort: Effort }) => `${m.model} · ${EFFORTS.find(([e]) => e === m.effort)![1]}`

/** Every mode, strongest first, with the model, effort and on/off an admin set in Settings. */
export const thinkingModes = (data: AgentData, saved: Record<string, string>): ThinkingMode[] =>
  data.models.map(m => {
    const model = MODEL_KEYS.find(k => k === saved[modeModelKey(m.id)])
    const mode = MODES.find(x => x.id === m.id)
    return {
      ...m,
      model: model ? MODEL_FACTS[model].name : m.model,
      sub: model && mode ? modeSub(mode, model) : m.sub,
      effort: EFFORTS.find(([, label]) => label === saved[modeEffortKey(m.id)])?.[0] ?? m.effort,
      on: saved[modeOnKey(m.id)] !== 'off',
    }
  })

/** The model a new question uses: the saved Default model if it is on, else the agent's default, else the first mode that is on. */
export const defaultModeId = (data: AgentData, saved: Record<string, string>): string => {
  const on = thinkingModes(data, saved).filter(m => m.on)
  return (on.find(m => m.id === modeSavedAs(saved['g:mode'])?.id) ?? on.find(m => m.id === data.defaultModel) ?? on[0])?.id ?? data.defaultModel
}

/** The mode a question uses: the one picked in the composer if the team can still use it, else the default. Undefined when the agent has no models. */
export const activeMode = (data: AgentData, saved: Record<string, string>, picked: string | null): ThinkingMode | undefined => {
  const modes = thinkingModes(data, saved)
  const id = modes.find(m => m.id === picked && m.on)?.id ?? defaultModeId(data, saved)
  return modes.find(m => m.id === id) ?? modes[0]
}


/** Fills the {read} and {readNames} placeholders in the sample morning-check text. */
export function fillActivity(ctx: Ctx) {
  const read = checkTools(ctx, shownOff(ctx))
  return (t: string) => t.replace('{read}', String(read.length))
    .replace('{readNames}', listNames(read.map(k => toolDetail(ctx.data, k).name)))
}

/** One line in a routine's last runs. `trace` is set only when the agent has the run's steps; `chatId` when the run has a chat to open. */
export interface RoutineRunLine { key: string; when: string; text: string; outcome: RoutineRunOutcome; trace?: string; chatId?: string }

/**
 * A routine's last runs (route 86's answer, newest first) as the panel's lines: "Today at 6:00 AM" or "Fri, Nov 13 at
 * 6:00 AM", and the result. A Run now reads "Run now. <Result>", or plain "Run now" while it runs.
 */
export function routineRunLines(runs: readonly RoutineHistoryRun[], now: number): RoutineRunLine[] {
  const d0 = display()
  return runs.map((x, i): RoutineRunLine => {
    const t = fmtTime(x.at, d0)
    // A Run now with no result of its own ("It finished", the words for a run with nothing to report) reads plain "Run now".
    const text = !x.manual ? x.result : x.outcome === 'running' || x.result === 'It finished' ? 'Run now' : `Run now. ${cap1(x.result)}`
    return {
      key: `${i}|${x.at.ms}`, when: daysBefore(x.at, now, d0) === 0 ? `Today at ${t}` : fmtWeekdayAt(x.at, d0), text, outcome: x.outcome,
      ...(x.trace ? { trace: x.trace } : {}), ...(x.chatId ? { chatId: x.chatId } : {}),
    }
  })
}
