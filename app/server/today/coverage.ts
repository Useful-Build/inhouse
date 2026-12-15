// What a store check's turn read, by tool, from its own allowed tool calls and the hub's lists (never the model's
// claims), and what that leaves of its result. Pure: the calls and the lists come in, so literal fixtures are the oracle.
//
// The guard: a card or lead is kept only when the turn made an allowed call to each tool its kind needs. Shopify's eight
// kinds and Shopify's leads keep the backstop they had before other tools were read (a turn with no store call at all
// makes every Shopify area a gap and drops the leads, but keeps its cards beside the "couldn't read everything" card),
// so a Shopify-only brand's check reads as it always did.
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { LeadKind } from '../../shared/contract/picks.ts'
import { CHECK_TOOLS, PROBLEM_KEYS, PROBLEM_KINDS, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import { LEADS } from '../../shared/picks.ts'

const isCheckTool = (t: string | null): t is CheckTool => t !== null && (CHECK_TOOLS as readonly string[]).includes(t)
/** A tool on the hub's `apps` server, as `tool_calls` names it. */
const APPS = 'mcp__apps__'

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

/** The check tools a turn read: each with at least one allowed call to a hub tool of its own (a script reads none by name). */
export function toolsRead(calls: readonly { tool: string; decision: string }[], owners: ReadonlyMap<string, CheckTool>): Set<CheckTool> {
  const read = new Set<CheckTool>()
  for (const c of calls) {
    if (c.decision !== 'allow' || !c.tool.startsWith(APPS)) continue
    const owner = owners.get(c.tool.slice(APPS.length))
    if (owner !== undefined) read.add(owner)
  }
  return read
}

const LEGACY: ReadonlySet<string> = new Set(PROBLEM_KEYS)
/** The tools a kind needs read for its card to stand: none for Shopify's eight (they keep the backstop). */
const needs = (key: ProblemKey): readonly CheckTool[] => (LEGACY.has(key) ? [] : PROBLEM_KINDS[key].tools)
const leadNeeds = (kind: LeadKind): readonly CheckTool[] => (LEADS[kind].tool === 'shopify' ? [] : [LEADS[kind].tool])

/** The items and leads whose kind's tools were all read, and how many were dropped for a tool that wasn't. */
export function keepRead<I extends { key: ProblemKey }, L extends { kind: LeadKind }>(items: readonly I[], leads: readonly L[], read: ReadonlySet<CheckTool>): { items: I[]; leads: L[]; unread: number } {
  const keptItems = items.filter(i => needs(i.key).every(t => read.has(t)))
  const keptLeads = leads.filter(l => leadNeeds(l.kind).every(t => read.has(t)))
  return { items: keptItems, leads: keptLeads, unread: items.length - keptItems.length + leads.length - keptLeads.length }
}

/**
 * The tools a run checked, for its receipt: Shopify (the check doesn't run without it), every tool it read, and every
 * tool a gap names (it was there, and couldn't be read). In `CHECK_TOOLS` order.
 */
export function checkedTools(read: ReadonlySet<CheckTool>, gaps: readonly string[]): CheckTool[] {
  const named = new Set<CheckTool>(['shopify', ...read])
  for (const g of gaps) { const u = unitOf(g); if (u !== null) named.add(unitParts(u).tool) }
  return CHECK_TOOLS.filter(t => named.has(t))
}
