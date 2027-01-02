// What a store check's turn read, by tool, from its own allowed tool calls and the hub's lists (never the model's
// claims), and what that leaves of its result. Pure: the calls and the lists come in, so literal fixtures are the oracle.
//
// The guard: a card or lead is kept only when the turn made an allowed call to each tool its kind needs. Shopify's eight
// kinds and Shopify's leads keep the backstop they had before other tools were read (a turn with no store call at all
// makes every Shopify area a gap and drops the leads, but keeps its cards beside the "couldn't read everything" card),
// so a Shopify-only brand's check reads as it always did. A store area with no answered read of its own is a gap too.
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { LeadKind } from '../../shared/contract/picks.ts'
import type { TodaySkippedTool } from '../../shared/contract/today.ts'
import { CHECK_TOOLS, KIND_KEYS, PROBLEM_KEYS, PROBLEM_KINDS, gapOf, unitOf, unitParts, unitsOf } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey, StoredGap } from '../../shared/contract/today-kinds.ts'
import { LEADS } from '../../shared/picks.ts'

const isCheckTool = (t: string | null): t is CheckTool => t !== null && (CHECK_TOOLS as readonly string[]).includes(t)
/** A tool on the hub's `apps` server, as `tool_calls` names it. */
const APPS = 'mcp__apps__'

/**
 * Code mode's tools (hub/codemode/route.ts). The hub lists them under the store's connector, and without the store too
 * while a trusted connection has a read tool, but a call to one names no tool it read: the check reads neither as the
 * store, nor as the store being connected.
 */
const SCRIPT_TOOLS: ReadonlySet<string> = new Set(['code_run', 'code_describe'])

/** The hub's tools the check reads by name: every tool but code mode's. */
export const checkTools = <T extends Pick<ToolInfo, 'name'>>(tools: readonly T[]): T[] => tools.filter(t => !SCRIPT_TOOLS.has(t.name))

/**
 * Each hub tool the check may read, by its name on the `apps` server, to the check tool it belongs to: a built-in
 * connector's by its id (`shopify`), a connection's by the vendor logo its verified address earns. A tool of a
 * connection with no such logo, or of one not in `connections`, belongs to none.
 */
export function toolOwners(tools: readonly Pick<ToolInfo, 'name' | 'connector'>[], connections: readonly { accountId: string; logo: string | null }[]): Map<string, CheckTool> {
  const logos = new Map(connections.map(c => [c.accountId, c.logo]))
  const owners = new Map<string, CheckTool>()
  for (const t of tools) {
    const owner = isCheckTool(t.connector) ? t.connector : logos.get(t.connector) ?? null
    if (isCheckTool(owner)) owners.set(t.name, owner)
  }
  return owners
}

type Call = { tool: string; decision: string }
/** The hub tools of the allowed calls, by their own names. */
const allowedApps = (calls: readonly Call[]) => calls.flatMap(c => (c.decision === 'allow' && c.tool.startsWith(APPS) ? [c.tool.slice(APPS.length)] : []))

/** The check tools a turn read: each with at least one allowed call to a hub tool of its own (a script reads none by name). */
export function toolsRead(calls: readonly Call[], owners: ReadonlyMap<string, CheckTool>): Set<CheckTool> {
  const read = new Set<CheckTool>()
  for (const name of allowedApps(calls)) {
    const owner = owners.get(name)
    if (owner !== undefined) read.add(owner)
  }
  return read
}

/** The store's areas and the reads that count as reading each: any one of them that answered. */
const STORE_AREA_READS: readonly { gap: StoredGap; reads: readonly string[] }[] = [
  { gap: 'orders', reads: ['orders_search'] },
  { gap: 'products', reads: ['products_search'] },
  { gap: 'inventory', reads: ['products_search', 'inventory_levels_get'] },
  { gap: 'refunds', reads: ['refunds_search'] },
  { gap: 'returns', reads: ['returns_search'] },
]

/**
 * The store's areas none of these calls read, and whether a read of one was tried and failed (`failed`: the calls that
 * never answered), rather than never made.
 */
export function unreadAreas(answered: readonly Call[], failed: readonly Call[], owners: ReadonlyMap<string, CheckTool>): { gaps: StoredGap[]; failed: boolean } {
  const storeReads = (calls: readonly Call[]) => new Set(allowedApps(calls).filter(name => owners.get(name) === 'shopify'))
  const [read, tried] = [storeReads(answered), storeReads(failed)]
  const unread = STORE_AREA_READS.filter(a => !a.reads.some(r => read.has(r)))
  return { gaps: unread.map(a => a.gap), failed: unread.some(a => a.reads.some(r => tried.has(r))) }
}

const LEGACY: ReadonlySet<string> = new Set(PROBLEM_KEYS)

/**
 * The items and leads whose kind's tools were all read, and how many were dropped for a tool that wasn't. Shopify's
 * eight and its leads need no read while the store is connected (they keep the backstop); with no store connected
 * nothing could have read them, so they need the store like any other tool's.
 */
export function keepRead<I extends { key: ProblemKey }, L extends { kind: LeadKind }>(items: readonly I[], leads: readonly L[], read: ReadonlySet<CheckTool>, shopify = true): { items: I[]; leads: L[]; unread: number } {
  const needs = (key: ProblemKey): readonly CheckTool[] => (shopify && LEGACY.has(key) ? [] : PROBLEM_KINDS[key].tools)
  const leadNeeds = (kind: LeadKind): readonly CheckTool[] => (shopify && LEADS[kind].tool === 'shopify' ? [] : [LEADS[kind].tool])
  const keptItems = items.filter(i => needs(i.key).every(t => read.has(t)))
  const keptLeads = leads.filter(l => leadNeeds(l.kind).every(t => read.has(t)))
  return { items: keptItems, leads: keptLeads, unread: items.length - keptItems.length + leads.length - keptLeads.length }
}

/**
 * The tools a run checked, for its receipt: the store while it is connected, every tool it read, and every tool a gap
 * names (it was there, and couldn't be read). In `CHECK_TOOLS` order.
 */
export function checkedTools(read: ReadonlySet<CheckTool>, gaps: readonly string[], shopify = true): CheckTool[] {
  const named = new Set<CheckTool>([...(shopify ? ['shopify' as const] : []), ...read])
  for (const g of gaps) { const u = unitOf(g); if (u !== null) named.add(unitParts(u).tool) }
  return CHECK_TOOLS.filter(t => named.has(t))
}

/** The tools the check has problem kinds for, in `CHECK_TOOLS` order: what it reads, skips and shows reading (Slack has none). */
export const KIND_TOOLS: readonly CheckTool[] = CHECK_TOOLS.filter(t => KIND_KEYS.some(k => PROBLEM_KINDS[k].tools.includes(t)))
export const isKindTool = (t: string | null): t is CheckTool => t !== null && (KIND_TOOLS as readonly string[]).includes(t)

/** Why the server can't read a connection now, from the hub's word on it: null when it can, or when it was never connected. */
export type Unreadable = Exclude<TodaySkippedTool['reason'], 'not_read'>

/** A brand-wide connection as the hub lists it: its verified logo, whether the server can read it now, and why not. */
export interface BrandConnection { accountId: string; logo: string | null; readable: boolean; why: Unreadable | null }

/**
 * The connections as a short tool list (the hub's `partial`) leaves them: the hub left out a connection it couldn't
 * read in time, without saying which, so a readable connection with no tool on the list is `unavailable` for this run.
 * Never `not_read`: the turn may well have read it, and one slow connection at the end isn't a tool the turn skipped.
 */
export function shortListed(connections: readonly BrandConnection[], tools: readonly Pick<ToolInfo, 'connector'>[], partial: boolean): BrandConnection[] {
  if (!partial) return [...connections]
  const listed = new Set(tools.map(t => t.connector))
  return connections.map(c => (c.readable && !listed.has(c.accountId) ? { ...c, readable: false, why: 'unavailable' } : c))
}

/** A tool the run couldn't read at all, and why: from the hub's word and the turn's own calls, never the model's. */
export interface SkippedTool { tool: CheckTool; reason: TodaySkippedTool['reason'] }
/** Why the hub couldn't read a skipped tool, in fixed words; a tool the turn just never read has none. */
export const SKIP_NOTES: Readonly<Record<SkippedTool['reason'], string | null>> = {
  not_read: null, login_expired: 'Needs someone to sign in again', paused: 'Paused in Plugins > Connectors', unavailable: "Wasn't answering",
}

/** Which reason a tool none of whose connections can be read takes, when its connections give more than one. */
const WHY_ORDER: readonly Unreadable[] = ['login_expired', 'paused', 'unavailable']

/**
 * The check tools a run couldn't read at all, in `CHECK_TOOLS` order. A tool connected and readable is skipped
 * (`not_read`) when the turn made no allowed call to it or every unit it reads was a gap. A tool whose every brand-wide
 * connection is unreadable takes the hub's reason. A tool never connected (or only waiting on a first sign-in) isn't skipped.
 */
export function skippedTools(input: { shopify: boolean; shopifyPaused?: boolean; connections: readonly BrandConnection[]; read: ReadonlySet<CheckTool>; gaps: readonly string[] }): SkippedTool[] {
  const gapped = new Set(input.gaps.map(unitOf))
  const unread = (tool: CheckTool) => !input.read.has(tool) || unitsOf(tool).every(u => gapped.has(u))
  return KIND_TOOLS.flatMap((tool): SkippedTool[] => {
    if (tool === 'shopify') {
      if (input.shopify) return unread(tool) ? [{ tool, reason: 'not_read' }] : []
      return input.shopifyPaused ? [{ tool, reason: 'paused' }] : []
    }
    const own = input.connections.filter(c => c.logo === tool)
    if (own.some(c => c.readable)) return unread(tool) ? [{ tool, reason: 'not_read' }] : []
    const why = WHY_ORDER.find(w => own.some(c => c.why === w))
    return why === undefined ? [] : [{ tool, reason: why }]
  })
}

/** Every unit of the skipped tools, as stored gaps: what a run keeps the earlier cards of, beside the gaps it named. */
export const skippedGaps = (skipped: readonly SkippedTool[]): StoredGap[] => skipped.flatMap(s => unitsOf(s.tool).map(gapOf))

/**
 * The gaps a turn that made no hub call at all is held to: every unit of every tool it could have read (the store's
 * five by their bare names first, so a Shopify-only brand's are as they always were).
 */
export function everyGap(shopify: boolean, connections: readonly BrandConnection[]): StoredGap[] {
  const tools = KIND_TOOLS.filter(t => (t === 'shopify' ? shopify : connections.some(c => c.readable && c.logo === t)))
  return skippedGaps(tools.map(tool => ({ tool, reason: 'not_read' })))
}
