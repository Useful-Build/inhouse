// Pure selectors: stage + agent state + agent data -> what the screens show. The demo's scenario switch isn't an input:
// what a scenario changes on screen is in the agent's data.
import type { AgentData, AgentState, ChatMessage, ClockTime, Instant, Money, ResourceKey, ToolChannel, Effort, Problem, Prose, RoutineHistoryRun, RoutineRunOutcome, StageIndex, ThinkingMode, ToolDetail, ToolSetup } from '../agent/types'
import { calendarOf, daysBefore, fmtClock, fmtDay, fmtDayWord, fmtMoney, fmtProse, fmtTime, fmtWeekday, majorOf, moneyOf, partOfDay, type Display } from '../lib/format'
import { display, nowOf } from './display'
import { isConnected as connectionWorked, lostOf } from '../screens/tools/page/states'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, checkToolsOff } from '../../shared/contract/settings-table'

export const STAGE_TAGS = ['Watch', 'Act', 'Run'] as const

export interface Ctx {
  S: StageIndex
  agent: AgentState
  data: AgentData
  /**
   * The product build, which has no stages. Its view is pinned to the
   * Act view (`PRODUCT_STAGE`): nothing is locked by a stage or tagged with one, and what only a later stage
   * would offer is left out. The demo has no stages either: store.ts `useCtx` sets this
   * for both builds. The flag stays so a pure selector's test can still ask for an S-driven view.
   */
  noStages?: boolean
}

/** The stage the product's view is pinned to (today's Act view). The `stage` setting stays, unread. */
export const PRODUCT_STAGE = 'Act' as const

/** Whether a stage holds back something that needs `need`: never in the app (no build has stages, `noStages`). */
export const stageLocked = (ctx: Pick<Ctx, 'S' | 'noStages'>, need: number): boolean => !ctx.noStages && ctx.S < need

/** The channel the team hears from the agent on at a stage: the first one whose stage is reached. None: no channel wording. */
export const channelFrom = (data: AgentData, stage: StageIndex): ToolChannel | undefined => data.tools.channels.find(c => stage >= c.need)
/** The channel connected now. Copy that describes a later stage uses `channelFrom(data, stage)`. */
export const activeChannel = (ctx: Ctx): ToolChannel | undefined => channelFrom(ctx.data, ctx.S)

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
/** What day one is judged on: until all three are read, it is loading, not day one. */
/** The lists Today stands on: the tools, what the check found and the routines. */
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
 */
export function modelsReady(data: AgentData, settings: Record<string, string>): { loading: boolean; noModel: boolean } {
  const loading = listState(data, 'models') === 'loading' && data.models.length === 0
  return { loading, noModel: !loading && thinkingModes(data, settings).every(m => !m.on) }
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

/**
 * The tool an Admin is connecting now (it has a `liveBy` date), with that date as shown ("Fri, Nov 20"), or null:
 * none is, or it's day one, when nothing is live yet and Today lists the setup instead.
 */
export const goingLive = (ctx: Ctx): { name: string; by: string } | null => {
  if (isFirstDay(ctx.data)) return null
  for (const key of Object.keys(ctx.data.tools.details)) {
    const d = toolDetail(ctx.data, key)
    if (d.liveBy && toolState(ctx, key) === 'connecting') return { name: d.name, by: fmtWeekday(d.liveBy, display()) }
  }
  return null
}
/** When a tool being set up should connect, as Today's setup list and its row on Tools say it. */
const SETUP_DUE: Record<ToolSetup['due'], string> = { today: 'Connecting today', tomorrow: 'Tomorrow', 'this-week': 'This week' }
/** When a tool being set up should connect ("Connecting today"), or null when it has no setup entry. */
export const setupDue = (data: AgentData, key: string): string | null => Object.hasOwn(data.tools.setup, key) ? SETUP_DUE[data.tools.setup[key].due] : null
export interface SetupRow { key: string; name: string; when: string }
/** Day one's setup list: the tools being connected that have a setup entry, in that order, each with when it should connect. */
export const setupRows = (data: AgentData): SetupRow[] =>
  data.tools.beingConnected.filter(key => Object.hasOwn(data.tools.setup, key)).map(key => ({ key, name: toolDetail(data, key).name, when: SETUP_DUE[data.tools.setup[key].due] }))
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
 * The tools by vendor, as the server names them in the day's picks (server/today/picks.ts `readableConnectionTools`): a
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
 * The check's tools, by Tools key: those it read, and those it couldn't because their login or key was lost. Only a tool
 * the check has kinds for counts (`KIND_TOOLS`, the list the server's check goes by): a built-in tool outside it, such as
 * the demo's Amazon, Xero or Meta Ads, is connected for tasks and never read by the check. Built-in
 * tools are the `connected` keys. A tool connected by address is never in `connected`: it is a `details` entry with a
 * connection, and the check reads it when it is the brand's own (not one person's), its vendor is one the check has
 * kinds for, and it has worked. One that isn't answering now, or that is paused with its login intact (the server's
 * check skips a paused connection), is neither read nor lost. A tool in `off` (vendors switched off for the check) is in
 * neither list: what the shown run left out (`shownOff`) for words about that run, the setting as it is now for what the
 * check reads from here on. A vendor counts once, read if any of its connections reads.
 * Pausing a built-in tool later doesn't change what was read.
 */
function checkTools(ctx: Ctx, off: readonly string[]): { read: string[]; lost: string[] } {
  const { connected, details } = ctx.data.tools
  const read: { key: string; vendor: string }[] = []
  const lost: { key: string; vendor: string }[] = []
  for (const key of connected) {
    const vendor = details[key]?.connection?.logo ?? key
    if (hasKinds(vendor) && !off.includes(vendor)) (toolState(ctx, key) === 'disconnected' ? lost : read).push({ key, vendor })
  }
  for (const [key, d] of Object.entries(details)) {
    const c = d.connection
    if (connected.includes(key) || c === undefined || c.personal === true || !connectionWorked(c.state)) continue
    const vendor = c.logo
    if (!hasKinds(vendor) || vendor === CHECK_STORE || off.includes(vendor)) continue
    const how = lostOf(c.state)
    if (how === null) { if (d.paused !== true) read.push({ key, vendor }) }
    else if (how !== 'down') lost.push({ key, vendor })
  }
  const once = (list: { key: string; vendor: string }[]) => list.filter((t, i) => list.findIndex(x => x.vendor === t.vendor) === i)
  const reads = once(read)
  return { read: reads.map(t => t.key), lost: once(lost).filter(t => !reads.some(r => r.vendor === t.vendor)).map(t => t.key) }
}
/** The tools the shown run was made to leave out, as the run recorded them: the setting may have changed since. */
const shownOff = (ctx: Ctx): string[] => (ctx.data.todayScene.offTools ?? []).map(t => t.tool)
/** The tools an Admin has switched off for the check now: what its next run leaves out. */
export const checkOffNow = (ctx: Ctx): string[] => checkToolsOff(ctx.agent.settings[CHECK_OFF_SETTING])
/** The tools the check reads, by the setting as it is now (`checkTools`): the routine row's logos. */
export const morningReadTools = (ctx: Ctx): string[] => checkTools(ctx, checkOffNow(ctx)).read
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

/** The last morning check before the one at `at`: the weekday before it (the check runs on weekdays). */
const lastCheckBefore = (at: Instant, d: Display): number => {
  let ms = at.ms
  do ms -= 86_400_000; while ([0, 6].includes(calendarOf(ms, d).weekday))
  return ms
}

export interface ToolAbility { key: 'read' | 'draft' | 'run'; icon: string; title: string; text: string; need: StageIndex; locked: boolean; tag: string }
export interface ToolView {
  key: string
  name: string
  state: ToolState
  /** The status chip: "Connected", "Access paused", "Disconnected · login expired at 5:41 AM", "Being connected". */
  statusText: string
  /** The Tools list row's second line. */
  listLine: string
  /** The tool page's "Connected" row: when and by whom, or "Not yet" while it is being connected. */
  connectedRow: string
  /** "Last read" on the tool page: today's check, the check before a failed login, or "Not yet". */
  lastRead: string
  /** Read, Draft and Do by itself: a stage tag when the stage hasn't reached it, else On, Paused, Off or Not yet. */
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

/**
 * The Access row: it follows the tool's state, so a paused or disconnected tool never claims access. The demo's follows its
 * stage; the product (no stages) says read only unless a write operation on the tool is enabled (`acts`).
 */
export function toolAccess(ctx: Ctx, key: string): string {
  const state = toolState(ctx, key)
  const paused = !!ctx.agent.toolPaused[key]
  if (state === 'disconnected') return paused ? 'None. A person paused it, and the login needs renewing.' : 'None until the login is renewed.'
  if (state === 'paused') return 'None. A person paused it.'
  if (state === 'connecting') return 'None yet. Being connected.'
  if (state === 'off') return "None. It isn't connected."
  const level = ctx.noStages ? (toolDetail(ctx.data, key).acts ? 1 : 0) : ctx.S
  return ['Read only', 'Read, plus drafts you approve', 'Read, drafts and agreed jobs within limits'][level]!
}

export function toolView(ctx: Ctx, key: string): ToolView {
  const d = toolDetail(ctx.data, key)
  const state = toolState(ctx, key)
  const d0 = display()
  // `disconnected` means `tools.connection` has this tool (toolState), with when its login failed.
  const lostAt = state === 'disconnected' ? fmtTime(ctx.data.tools.connection[key]!.since, d0) : ''
  // A first login that failed (never connected, so `off`): the same failed-login status and line as a lost one.
  const failedFirst = state === 'off' && d.loginFailedAt ? fmtTime(d.loginFailedAt, d0) : null
  const lastRead = ctx.data.tools.lastRead[key] ?? ctx.data.tools.lastRead.default
  const hasLastRead = lastRead.ms > 0
  const readAt = hasLastRead ? fmtTime(lastRead, d0) : ''
  const tagOf = { connected: 'On', paused: 'Paused', disconnected: 'Off', connecting: 'Not yet', off: 'Off' }[state]
  const setup = Object.hasOwn(ctx.data.tools.setup, key) ? SETUP_DUE[ctx.data.tools.setup[key].due] : null
  const ability = (k: ToolAbility['key'], icon: string, title: string, text: string, need: StageIndex): ToolAbility =>
    ({ key: k, icon, title, text, need, locked: stageLocked(ctx, need), tag: stageLocked(ctx, need) ? STAGE_TAGS[need] : tagOf })
  // The product has no stages: an ability only a later stage has ("Do by itself") is left out, not tagged, and so is
  // drafting while no write operation on this tool is enabled: the page says what is true, read only.
  const offered = (ab: ToolAbility) => !ctx.noStages || (ab.need <= ctx.S && (ab.key !== 'draft' || !!d.acts))
  return {
    key, name: d.name, state,
    statusText: failedFirst !== null ? `Disconnected · login expired at ${failedFirst}` : { connecting: 'Being connected', connected: 'Connected', paused: 'Access paused', disconnected: `Disconnected · login expired at ${lostAt}`, off: 'Not connected' }[state],
    // Being connected: on day one, when Today's setup list says it connects; else when it goes live ("Live by Fri, Nov 20").
    listLine: state === 'connecting' ? setup ?? sinceLine(d, d0) : failedFirst !== null ? 'Needs reconnecting' : { connected: hasLastRead ? `Read ${readAt}` : 'Connected', paused: 'Access paused', disconnected: 'Needs reconnecting', off: 'Not connected' }[state],
    connectedRow: state === 'connecting' ? 'Not yet' : state === 'off' ? 'Not connected' : sinceLine(d, d0),
    // The real day of the read: "Today" only when it was today.
    lastRead: state === 'connecting' || state === 'off' || !hasLastRead ? 'Not yet' : state === 'disconnected' ? `${fmtWeekday(lastCheckBefore(lastRead, d0), d0)}, ${readAt}` : `${cap1(fmtDayWord(lastRead, nowOf(), d0))}, ${readAt}`,
    abilities: [
      ability('read', 'visibility', 'Read', d.read, 0),
      ability('draft', 'edit_note', 'Draft for your approval', d.draft, 1),
      ability('run', 'bolt', 'Do by itself', d.run, 2),
    ].filter(offered),
    examples: state === 'connected' ? d.ex : [],
  }
}

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const lower1 = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/** Names as a sentence lists them: "Shopify, Amazon and Meta Ads" (no Oxford comma). */
export const listNames = (names: string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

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
  const spent = ctx.data.usage.total
  const cap = usageCap(ctx)
  const alertAt = usageAlertAt(ctx)
  return {
    spent, cap, alertAt,
    // The server's own answer when it judged the cap Settings shows now (Usage does the same); else spend against the cap.
    reached: ctx.data.usage.capReached !== undefined && ctx.data.usage.cap.minor === cap.minor ? ctx.data.usage.capReached : spent.minor >= cap.minor,
    bannerText: `Your Inhouse agent has used ${fmtMoney(spent, display())} of ${fmtMoney(cap, display())} this month, so tasks, routines and jobs are paused until next month or until an admin raises the spending limit. Waiting drafts can still be approved.`,
  }
}

/** Days in the calendar month for a `"YYYY-MM"` key, 30 when absent (the demo's months carry no key). A malformed key throws. */
function monthLength(monthKey?: string): number {
  if (monthKey === undefined) return 30
  const m = monthKey.match(/^(\d{4})-(0[1-9]|1[0-2])$/)
  if (!m) throw new Error(`usageSummary: malformed month key ${JSON.stringify(monthKey)}`)
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
}

/**
 * The sentence under a month's amount on Usage and the note beside its cap bar. `thisMonth` with `reached`: at the cap.
 * Uses the real length of `monthKey` when present, defaulting to 30 for demo months with no key.
 */
export function usageSummary(m: { monthKey?: string; total: Money; cap: Money; alertAt: number; daily: Money[] }, thisMonth: boolean, reached: boolean): { hint: string; capNote: string } {
  const d0 = display()
  const total = majorOf(m.total), cap = majorOf(m.cap), days = m.daily.length
  const monthLen = monthLength(m.monthKey)
  const pctNum = cap > 0 ? Math.round(total / cap * 100) : 0
  const pct = Math.min(100, pctNum) + '%'
  const over = cap > 0 && total > cap
  const capText = fmtMoney(m.cap, d0)
  const projected = days > 0 ? total / days * monthLen : 0
  const daysLeft = Math.max(0, monthLen - days)
  const hint = !thisMonth
    ? over ? `Went over your ${capText} limit` : `Finished under your ${capText} limit`
    : reached
      ? `Spending limit reached with ${daysLeft} days of the month left`
      : days === 0
        ? 'Nothing spent yet this month'
        : `On track for about ${fmtMoney(moneyOf(Math.round(projected), m.total.currency), d0)} this month, ${projected > cap ? 'over' : 'under'} your limit`
  const capNote = !thisMonth
    ? over ? `Closed at ${pctNum}% of the limit.` : `Closed at ${pct} of the limit. Nothing was paused.`
    : reached
      ? 'Spending limit reached today. Tasks, routines and jobs are paused until next month or until an admin raises the spending limit.'
      : `Admins get an email at ${m.alertAt}%. Your Inhouse agent pauses tasks, routines and jobs at the limit.`
  return { hint, capNote }
}

export function flags(ctx: Ctx) {
  const { S, agent } = ctx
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
    /** Routines and jobs are stopped: paused by a person (Act and up) or at the cap. */
    pausedEff: (S >= 1 && !!agent.paused) || cap,
    paused: S >= 1 && !!agent.paused,
  }
}

/** Run: Inhouse agent finished (part of) this job by itself and nobody undid it. */
export const ranByAgent = ({ S, agent }: Ctx, p: Problem) => S === 2 && !!p.done && !agent.undone[p.id]
/** Run: fully handled, nothing waits. */
export const isHandled = (ctx: Ctx, p: Problem) => ranByAgent(ctx, p) && !p.partial

/** The problems a person hasn't set aside (snoozed, dismissed or chose not to send): what Today lists and every count uses. */
export const visibleProblems = (ctx: Ctx): Problem[] => ctx.data.problems.filter(p => !ctx.agent.setAside[p.id])

/**
 * The product's cards that need a look but have nothing to approve (the morning check's items and status
 * cards carry a placeholder draft, server/today/problem.ts). Pinned to the Act view, the product counts them as needing
 * the person, never as approved. The demo's cards all carry a draft at Act, so it has none.
 */
export function lookIds(ctx: Ctx): string[] {
  if (!ctx.noStages || flags(ctx).noData) return []
  return visibleProblems(ctx).filter(p => !ctx.agent.approved[p.id] && !hasDraft(p) && !isHandled(ctx, p)).map(p => p.id)
}

/**
 * Whether Approvals shows its drafts section ("Waiting for you"): from Act, but not while only the agent's actions or
 * questions wait on this person (`asks`) and no draft does, so "Waiting for you 0" and "All caught up" never
 * sit under a waiting card (the product is pinned to Act). The demo has no actions or questions.
 */
export const showDraftsSection = (ctx: Ctx, asks: number): boolean => ctx.S >= 1 && !(asks > 0 && pendingIds(ctx).length === 0)

export function pendingIds(ctx: Ctx): string[] {
  const { S, agent } = ctx
  if (flags(ctx).noData) return []
  return ctx.data.problems
    // Only a real draft waits for approval: the server's morning-check placeholder has nothing to approve.
    .filter(p => !agent.approved[p.id] && !agent.setAside[p.id] && !isHandled(ctx, p) && hasDraft(p) && (S === 1 || (S === 2 && (!!p.wait || !!agent.undone[p.id]))))
    .map(p => p.id)
}

/** What the agent did by itself, without its time: "Paused the variant at {at:time}. Customer emails wait" is "Paused the variant". */
const doneLine = (done: Prose) => fmtProse({ text: done.text.split('. ')[0].replace(' at {at:time}', ''), times: done.times }, display())

export function handled(ctx: Ctx) {
  const list = ctx.data.problems.filter(p => ranByAgent(ctx, p))
  return {
    count: list.length,
    // A no-break space after a number keeps "11 units" from splitting across lines.
    summary: list.map(p => doneLine(p.done!)).join(' · ').replace(/(\d) (?=[a-z])/g, '$1\u00a0'),
  }
}

export interface TodayEmptyState {
  /** Run: show the overnight handled strip only when the agent actually handled at least one job. */
  showHandledBanner: boolean
  /** When no cards show: 'clear' when there are zero problems, 'aside' when every problem was set aside, else 'none'. */
  emptyKind: 'none' | 'clear' | 'aside'
  asideCount: number
}

export function todayEmptyState(ctx: Ctx): TodayEmptyState {
  const shown = visibleProblems(ctx).length
  const asideCount = ctx.data.problems.length - shown
  return {
    showHandledBanner: ctx.S === 2 && handled(ctx).count > 0,
    emptyKind: shown > 0 ? 'none' : asideCount > 0 ? 'aside' : 'clear',
    asideCount,
  }
}

export interface TodayCopy {
  greeting: string; headline: string; headSub: string; countLabel: string; sortLabel: string
}

export function todayCopy(ctx: Ctx): TodayCopy {
  const { S } = ctx
  const f = flags(ctx)
  const n = pendingIds(ctx).length
  const looks = lookIds(ctx).length
  const h = handled(ctx).count
  const shown = visibleProblems(ctx).length
  const aside = ctx.data.problems.length - shown
  const approvedN = ctx.data.problems.filter(p => ctx.agent.approved[p.id]).length
  const total = ctx.data.problems.length
  const { read, lost } = checkTools(ctx, shownOff(ctx))
  const missed = lost.map(k => toolDetail(ctx.data, k).name)
  // With nothing waiting in Act: say what happened to the drafts, so zero problems isn't labelled "all approved".
  const doneLabel = total === 0 ? '' : aside === 0 ? 'all approved' : approvedN ? `${approvedN} approved, ${aside} set aside` : `${aside} set aside`
  const runHeadline = h > 0 && n > 0
    ? `${h} handled today. ${n} need${n === 1 ? 's' : ''} you.`
    : h > 0
      ? `${h} handled today. You're all caught up.`
      : n > 0
        ? `${n} ${n === 1 ? 'thing needs' : 'things need'} you today.`
        : "You're all caught up."
  const runCountLabel = n ? `${n} waiting on you` : total === 0 ? '' : h ? `${h} handled` : aside ? `${aside} set aside` : ''
  const copy = [
    {
      headline: shown ? `${shown} ${shown === 1 ? 'thing needs' : 'things need'} you today.` : "You're all caught up.",
      headSub: missed.length
        ? `Your Inhouse agent read ${read.length} of your ${read.length + lost.length} tools. ${listNames(missed)} ${missed.length === 1 ? 'needs' : 'need'} reconnecting.`
        : read.length
          ? `Your Inhouse agent read ${listNames(read.map(k => toolDetail(ctx.data, k).name))}.`
          // Cards but no connected list (the real client's tools read not landed or failed): nothing it can say for sure.
          : '',
      countLabel: shown ? `${shown} to look at` : '', sortLabel: 'Most urgent first',
    },
    {
      headline: n && n === total ? (n === 1 ? '1 thing needs you. A draft is ready.' : `${n} things need you. Drafts are ready.`) : n ? `${n} left to approve today.`
        : looks ? `${looks} ${looks === 1 ? 'thing needs' : 'things need'} you today.` : total && shown === total ? (total === 1 ? "Approved. You're all caught up." : `All ${total} approved.`) : "You're all caught up.",
      headSub: 'Nothing goes out until you approve it. Money and customer messages ask you to look first.',
      countLabel: n ? `${n} drafted and waiting` : looks ? `${looks} to look at` : doneLabel, sortLabel: 'Most urgent first',
    },
    {
      headline: runHeadline,
      headSub: 'Money and customer messages always wait for a person. Every step is logged and can be undone.',
      countLabel: runCountLabel, sortLabel: 'Exceptions first',
    },
  ][S]
  let headSub = copy.headSub, headline = copy.headline
  if (f.paused) headSub = 'Your Inhouse agent is paused, so tasks, routines and jobs are stopped until an admin resumes it. Waiting drafts can still be approved.'
  if (f.cap) headSub = 'Tasks, routines and jobs are paused until next month or until an admin raises the spending limit. Drafts already waiting can still be approved.'
  if (f.isFirst) { headline = "We're setting up your Inhouse agent."; headSub = "Your admins connect each tool. There's nothing to install." }
  // The demo's Loading scenario is the morning check; in the product only the lists are being read: no claim, and
  // the line keeps its height.
  if (f.isLoading) {
    if (ctx.data.status === 'loading') { headline = 'Your Inhouse agent is checking your tools.'; headSub = 'Your list appears as soon as the check finishes.' }
    else { headline = '\u00a0'; headSub = '' }
  }
  const first = firstName(userName(ctx))
  return { ...copy, headline, headSub, greeting: f.isFirst ? `Welcome, ${first}.` : `Good ${partOfDay(nowOf(), display())}, ${first}.` }
}

export type Tone = 'grey' | 'blue' | 'amber' | 'ink'

export interface IssueCard {
  problem: Problem
  status: string
  statusIcon: string
  tone: Tone
  /** Black button: one-tap Approve for low risk, Review (opens the panel) for money or customers. */
  primary: 'Approve' | 'Review' | null
  /** Grey button, shown only when there is no primary. */
  quiet: 'Ask Inhouse' | 'Undo' | 'Review' | null
  /** Run: what a waiting draft's card says on its draft sheet besides the draft ("Paused · emails wait for you"). */
  sheetNote: string | null
  handled: boolean
  dimmed: boolean
}

export function issueCards(ctx: Ctx): IssueCard[] {
  const { S, agent } = ctx
  const cards = visibleProblems(ctx).map((p): IssueCard => {
    const sens = !!(p.draft.money || p.draft.customer)
    const at = agent.approved[p.id]
    if (at) {
      return { problem: p, status: `Approved by ${firstName(byName(ctx.data, at.by))} at ${fmtTime(at.at, display())}${p.draft.rev || agent.sent[p.id] ? '' : ' · going out'}`, statusIcon: 'check_circle', tone: 'ink', primary: null, quiet: null, sheetNote: null, handled: false, dimmed: true }
    }
    // No real draft (the server's morning-check placeholder) reads as Watch at any stage, as in the review window: no Approve.
    if (S === 0 || (!hasDraft(p) && !isHandled(ctx, p))) return { problem: p, status: `Suggested: ${p.next}`, statusIcon: 'lightbulb', tone: 'grey', primary: null, quiet: 'Ask Inhouse', sheetNote: null, handled: false, dimmed: false }
    if (isHandled(ctx, p)) return { problem: p, status: 'Handled by Inhouse agent', statusIcon: 'check_circle', tone: 'blue', primary: null, quiet: 'Undo', sheetNote: null, handled: true, dimmed: true }
    if (S === 2 && agent.undone[p.id] && !p.wait) return { problem: p, status: 'Undone · back to you', statusIcon: 'undo', tone: 'grey', primary: null, quiet: 'Review', sheetNote: 'Undone · back to you', handled: false, dimmed: false }
    const part = ranByAgent(ctx, p) && p.partial
    return {
      problem: p,
      status: part ? p.partialShort! : (S === 2 || sens) && p.wait ? `Drafted · ${p.wait}` : 'Drafted · ready to approve',
      statusIcon: S === 2 || sens ? 'front_hand' : 'edit_note',
      tone: S === 2 || sens ? 'amber' : 'blue',
      primary: sens ? 'Review' : 'Approve', quiet: null, sheetNote: part ? p.partialShort! : null, handled: false, dimmed: false,
    }
  })
  if (S === 2) cards.sort((a, b) => Number(a.handled) - Number(b.handled))
  return cards
}

export type DraftMode = 'watch' | 'waiting' | 'approved' | 'handled'

export interface DraftView {
  problem: Problem
  mode: DraftMode
  draftTitle: string
  lines: [string, string][]
  body: string | null
  bodyLabel: string | null
  /** "Spends money" or "Goes to customers", or null for low risk. */
  waitsLabel: string | null
  /** What the draft is ("Email", "Purchase order"): the Today sheet's header and the panel's document label. */
  kind: string
  /** One line for the Today sheet, never cut. */
  summary: string
  /** Where it goes, for the panel's progress line ("Kestrel"). Null shows "Sent". */
  destination: string | null
  /** The sources' names, deduplicated ("Amazon · Xero"). */
  sourceNames: string
  cta: string
  memory: string | null
  doneNote: string | null
  approverNote: string | null
  askApprover: string | null
  approvedAt: string | null
  sent: boolean
  doneText: string
  approvedLine: string
  meta: string
  /** The full name of who approved it, for the avatar: `meta` shows only the first name. */
  metaBy: string
  suggestedNext: string
}

/** The problem carries a draft someone can act on: lines, text or items (the server's Watch placeholder has none). */
export const hasDraft = (p: Problem): boolean => {
  const d = p.draft
  return d.lines.length > 0 || !!d.body || !!d.items?.length || !!d.runLines?.length
}

export function draftView(ctx: Ctx, id: string): DraftView {
  const { S, agent } = ctx
  const p = problemById(ctx.data, id)
  const dr = p.draft
  const rec = agent.approved[id]
  // An approved item keeps what it was when approved: a later stage switch or undo doesn't change its lines or note.
  const part = rec ? rec.partial : ranByAgent(ctx, p) && !!p.partial
  const at = rec ? fmtTime(rec.at, display()) : null
  const sent = !!agent.sent[id]
  // Approved items show the wording taken at approval time, so history never rewrites itself.
  const title = rec ? rec.title : part && dr.runTitle ? dr.runTitle : dr.title
  const srcLine = p.sources.map(s => s.name).filter((v, i, a) => a.indexOf(v) === i).join(' · ')
  const lines = part && dr.runLines ? dr.runLines : dr.lines
  return {
    problem: p,
    // No real draft (the server's morning-check placeholder: no lines, no text, no items) reads as Watch at any stage:
    // there's nothing to edit, approve or hold back, only the suggestion.
    mode: S === 0 ? 'watch' : at ? 'approved' : isHandled(ctx, p) ? 'handled' : hasDraft(p) ? 'waiting' : 'watch',
    draftTitle: title,
    lines,
    // A draft with no text of its own takes a note once a person writes one.
    body: agent.edits[id] ?? dr.body ?? null,
    bodyLabel: dr.bodyLabel ?? (agent.edits[id] !== undefined ? 'Your note' : null),
    waitsLabel: dr.money ? 'Spends money' : dr.customer ? 'Goes to customers' : null,
    kind: dr.kind ?? (dr.body ? 'Email' : 'Draft'),
    summary: dr.summary ?? (lines[0] ? `${lines[0][0]}: ${lines[0][1]}` : ''),
    destination: dr.destination ?? null,
    sourceNames: srcLine,
    cta: dr.cta || 'Approve',
    memory: S >= 1 && dr.memory ? dr.memory : null,
    doneNote: part && dr.doneNote ? fmtProse(dr.doneNote, display()) : null,
    approverNote: S >= 1 && dr.approver ? dr.approver : null,
    askApprover: S >= 1 && dr.ask ? dr.ask : null,
    approvedAt: at,
    sent,
    doneText: rec ? (!dr.rev && !sent ? `Approved: ${lower1(title)}` : rec.doneText) : (part && p.runDoneText) || p.doneText,
    approvedLine: `Approved by ${firstName(rec ? byName(ctx.data, rec.by) : userName(ctx))} at ${at}${dr.rev ? '' : sent ? ' · sent' : ' · going out'} · logged in Activity`,
    meta: `${firstName(rec ? byName(ctx.data, rec.by) : userName(ctx))} · ${at}${dr.rev ? '' : sent ? ' · sent' : ' · going out'}`,
    metaBy: rec ? byName(ctx.data, rec.by) : userName(ctx),
    suggestedNext: cap1(p.next),
  }
}

/**
 * The one risk text the cards and the panel show: what approving it does that a person should look at ("Spends money",
 * "Goes to customers"). Null when it's neither, which is low risk unless the draft waits for another reason.
 */
export const riskLabel = (dv: DraftView): string | null => {
  const amount = dv.problem.draft.amount
  // The amount reads only on a draft that is about money: low risk is decided by `money` and `customer`.
  if (!amount || !dv.problem.draft.money) return dv.waitsLabel
  return `${amount.direction === 'claim' ? 'Claims' : 'Spends'} ${fmtMoney(amount.money, display())}`
}

/**
 * Exactly the waiting drafts Today offers one-tap Approve for: no money and no customers involved, and not a Run job a
 * person undid (Today offers Review for those).
 */
export const lowRiskIds = (ctx: Ctx): string[] => {
  const pending = new Set(pendingIds(ctx))
  return issueCards(ctx).filter(c => c.primary === 'Approve' && pending.has(c.problem.id)).map(c => c.problem.id)
}

/** The money at stake on a problem's card, in its minor unit: what the money sort compares. */
export const amountOf = (p: Problem) => p.cost.minor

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
  undo?: { type: 'handled' | 'setAside'; id: string }
  review?: string
}

/** The icon a line without a hand-picked one shows, by its kind. */
const ACTIVITY_ICON = { read: 'visibility', change: 'check_circle', needs: 'front_hand', problem: 'error' } as const

export function activityRows(ctx: Ctx): ActivityRow[] {
  const { S, agent } = ctx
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
  if (S === 2) {
    for (const p of ctx.data.problems.filter(x => ranByAgent(ctx, x)).reverse()) {
      const done = p.done!
      rows.push({ ...base, ...when(done.times.at), icon: 'bolt', text: doneLine(done), who: 'Inhouse agent, inside your limits', kind: 'change', trace: p.trace,
        iconTone: 'bg-brand-tint text-brand', undo: { type: 'handled', id: p.id },
        why: `${p.title}.`, result: `${fmtProse(done, d0)}.`, by: 'Inhouse agent, by itself. This job is switched on in Run limits.' })
    }
  }
  for (const id of pendingIds(ctx)) {
    const p = problemById(ctx.data, id), dv = draftView(ctx, id)
    rows.push({ ...base, ...when(p.draftedAt), icon: 'front_hand', text: `Drafted: ${lower1(dv.draftTitle)}`, who: 'Waits for you', kind: 'needs', trace: p.trace,
      iconTone: 'bg-warning-tint text-warning-text', review: id,
      why: `${p.title}.`, result: 'Nothing has gone out. The draft waits in Approvals' + (dv.waitsLabel ? ` (${dv.waitsLabel.toLowerCase()}).` : '.'),
      by: 'Drafted by Inhouse agent. ' + (p.draft.approver ? p.draft.approver.split('. ')[0] + '.' : 'Anyone who approves can send it.') })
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
  /** A line the current stage hides: `minStage` is the lowest stage that shows it. The product has no stages: none. */
  const below = (e: { minStage?: string }) => !ctx.noStages && ((e.minStage === 'Act' && S < 1) || (e.minStage === 'Run' && S < 2))
  if (!morning) {
    for (const e of today) {
      if (below(e)) continue
      rows.push({ ...base, ...when(e.at), icon: ACTIVITY_ICON[e.kind], kind: e.kind, trace: e.trace, who: e.who, whoBy: e.actorId ? byName(ctx.data, e.actorId) : undefined,
        why: e.why, by: fmtProse(e.by, d0), text: e.text, result: e.result, iconTone: e.kind === 'problem' ? 'bg-destructive-tint text-destructive' : base.iconTone, ...(e.run ? { run: e.run } : {}) })
    }
  }
  if (morning) {
    if (f.disc) {
      const { key: tool, since: at } = lostTool(ctx)!
      const name = toolDetail(ctx.data, tool).name
      rows.push({ ...base, ...when(morning.at), icon: 'link_off', text: `Couldn't read ${name}: the login expired`, who: 'Skipped', kind: 'problem', trace: morning.trace,
        iconTone: 'bg-destructive-tint text-destructive', why: `The ${name} login expired at ${fmtTime(at, d0)}.`,
        result: "It tried 3 times, then carried on without it. Customer issues may be missing from today's list. Nothing was changed.",
        by: 'Inhouse agent, on schedule.', fix: `Reconnect ${name} in Tools. It reads it again at the next check.` })
    }
    // The morning line's tools are the ones the check read, and what it found is its routine's own last result, never the
    // cards on Today: another routine found some of them.
    const { read } = checkTools(ctx, shownOff(ctx))
    const found = ctx.data.routines.find(r => r.id === morning.run?.routineId)?.last?.result
    // With no tool connected yet (day one), the morning check read nothing, so it has no line.
    if (read.length && found !== undefined) {
      const fill = fillActivity(ctx)
      rows.push({ ...base, ...when(morning.at), icon: 'visibility', kind: 'read', trace: morning.trace, who: morning.who, why: morning.why, by: fmtProse(morning.by, d0),
        text: fill(morning.text).replace('{result}', found.charAt(0).toLowerCase() + found.slice(1)), result: fill(morning.result), ...(morning.run ? { run: morning.run } : {}) })
      // The routines that ran today, after the morning check (none on day one: nothing was connected to read).
      for (const e of today.slice(1)) {
        if (below(e)) continue
        rows.push({ ...base, ...when(e.at), icon: 'visibility', kind: e.kind, trace: e.trace, who: e.who, why: e.why, by: fmtProse(e.by, d0), text: e.text, result: e.result, ...(e.run ? { run: e.run } : {}) })
      }
    }
  }
  for (const e of earlier) {
    if (below(e)) continue
    const change = e.kind === 'change'
    rows.push({ day: fmtWeekday(e.at, d0), ...when(e.at), icon: change ? 'check_circle' : e.text.startsWith('Saved the weekly') ? 'summarize' : ACTIVITY_ICON[e.kind], text: e.text, who: e.who,
      kind: e.kind, trace: e.trace, iconTone: change ? 'bg-background text-foreground' : 'bg-background text-foreground-3', why: e.why, result: e.result, by: fmtProse(e.by, d0), ...(e.run ? { run: e.run } : {}) })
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
 * The conversation a chat starts with, for the current stage. Ids come from the chat, the turn and the part
 * index in the agent's full thread, so they stay the same when the stage changes or an approval event appears.
 */
export function chatMessages(ctx: Ctx, chatId: string): ChatMessage[] {
  const { S, agent } = ctx
  const stage = STAGE_TAGS[S]
  const out: ChatMessage[] = []
  const thread = ctx.data.chat.chats.find(c => c.id === chatId)
  thread?.turns.forEach((turn, t) => {
    // A sample question is stamped with its chat's time (the sample has no time per turn), for the thread's time marker.
    if (turn.role === 'user') { out.push({ id: `${chatId}-t${t}`, role: 'user', text: turn.text, at: thread.at }); return }
    if (turn.stage && turn.stage !== stage) return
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
const clocksOf = (times: ClockTime[]) => {
  const t = times.map(c => fmtClock(c, display()))
  return t.length < 2 ? t.join('') : `${t.slice(0, -1).join(', ')} and ${t[t.length - 1]}`
}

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

/** A routine's last run: "Last run today at 6:00 AM · found 6 things", "Last run Fri, Nov 13 · saved to Library". */
export const lastRunLine = (last: { at: Instant; result?: string }, now: number): string => {
  const d0 = display()
  const day = fmtDayWord(last.at, now, d0)
  return `Last run ${day === 'today' ? `today at ${fmtTime(last.at, d0)}` : day}${last.result ? ` · ${last.result}` : ''}`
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
/** The settings key of a mode's effort (value: its label in EFFORTS) and of its on switch (value: "off" when the team can't use it). */
export const modeEffortKey = (id: string) => `tm:${id}:effort`
export const modeOnKey = (id: string) => `tm:${id}:on`

/** Every model, strongest first, with the effort and on/off an admin set in Settings. */
export const thinkingModes = (data: AgentData, saved: Record<string, string>): ThinkingMode[] =>
  data.models.map(m => ({
    ...m,
    effort: EFFORTS.find(([, label]) => label === saved[modeEffortKey(m.id)])?.[0] ?? m.effort,
    on: saved[modeOnKey(m.id)] !== 'off',
  }))

/** The model a new question uses: the saved Default model if it is on, else the agent's default, else the first mode that is on. */
export const defaultModeId = (data: AgentData, saved: Record<string, string>): string => {
  const on = thinkingModes(data, saved).filter(m => m.on)
  return (on.find(m => m.label === saved['g:mode']) ?? on.find(m => m.id === data.defaultModel) ?? on[0])?.id ?? data.defaultModel
}

/** The mode a question uses: the one picked in the composer if the team can still use it, else the default. Undefined when the agent has no models. */
export const activeMode = (data: AgentData, saved: Record<string, string>, picked: string | null): ThinkingMode | undefined => {
  const modes = thinkingModes(data, saved)
  const id = modes.find(m => m.id === picked && m.on)?.id ?? defaultModeId(data, saved)
  return modes.find(m => m.id === id) ?? modes[0]
}


/** Fills the {read} and {readNames} placeholders in the sample morning-check text. */
export function fillActivity(ctx: Ctx) {
  const { read } = checkTools(ctx, shownOff(ctx))
  return (t: string) => t.replace('{read}', String(read.length))
    .replace('{readNames}', listNames(read.map(k => toolDetail(ctx.data, k).name)))
}

/** One line in a routine's last runs. `trace` is set only when the agent has the run's steps; `chatId` when the run has a chat to open. */
export interface RoutineRunLine { key: string; when: string; text: string; outcome: RoutineRunOutcome; trace?: string; chatId?: string }

/**
 * A routine's last runs (route 86's answer, newest first) as the panel's lines: "Today, 6:00 AM" or "Fri, Nov 13,
 * 6:00 AM", and the result. A Run now reads "Run now · <result>", or plain "Run now" while it runs.
 */
export function routineRunLines(runs: readonly RoutineHistoryRun[], now: number): RoutineRunLine[] {
  const d0 = display()
  return runs.map((x, i): RoutineRunLine => {
    const t = fmtTime(x.at, d0)
    // A Run now with no result of its own ("It finished", the words for a run with nothing to report) reads plain "Run now".
    const text = !x.manual ? x.result : x.outcome === 'running' || x.result === 'It finished' ? 'Run now' : `Run now · ${x.result}`
    return {
      key: `${i}|${x.at.ms}`, when: daysBefore(x.at, now, d0) === 0 ? `Today, ${t}` : `${fmtWeekday(x.at, d0)}, ${t}`, text, outcome: x.outcome,
      ...(x.trace ? { trace: x.trace } : {}), ...(x.chatId ? { chatId: x.chatId } : {}),
    }
  })
}
