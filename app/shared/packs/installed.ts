// The installed packs and the one source of the write operations' keys. Pure data, imported by
// every bundle (the browser, the product Worker, the hub): it imports nothing but its own types and the packs' data.
// The hub's contract re-exports `HUB_OPERATIONS` and `HubOperationKey` as its `WRITE_OPERATIONS` and `WriteOperationKey`;
// both zod enums (hub/index/schemas.ts, shared/contract/audit.ts) are built from here.
//
// A new pack adds its `pack.ts` to `PACKS`. Its keys then join `WriteOperationKey`, so every
// `Record<WriteOperationKey, ...>` table (the server's operation table, the hub's write ops) fails the typecheck until it
// has their lines.
import { ECOMMERCE_SHOPIFY } from './ecommerce-shopify/pack.ts'
import type { OperationData, PackData } from './types.ts'

export type { OperationData, OperationLimits, PackData, ReadData } from './types.ts'

/** The installed packs, each built into every bundle (static, no per-brand choice). */
export const PACKS = [ECOMMERCE_SHOPIFY] as const satisfies readonly PackData[]

/** The core's own operation on the ceiling: a post to a listed Slack channel. */
export const CORE_OPERATIONS = [
  { key: 'slack.channel.post', order: 2, title: 'Post messages to Slack', toolLabel: 'Slack', limits: { perDay: true, batch: false, money: false } },
] as const satisfies readonly OperationData[]

/**
 * The one write to tools connected by address: a confirmed write tool of a connection, exact only.
 * It has no ceiling row and so no data here. What governs it: each tool's mode (an Admin confirmed it `write` at its
 * pinned hash, on a live, unpaused connection; the hub checks), an OK for each exact call, the leak rule, and pausing
 * the tool or the agent. It is the last write operation, and its connector id (`mcp`) is the core's.
 */
export const CONNECTED_TOOL_OPERATION = 'mcp.tool.call'

/**
 * The one write that stays in Inhouse: a purchase order kept as a record and a file, for a person to send. No connected
 * tool runs it, so the hub never hears of it, and it has no ceiling row and no data here. What governs it: an OK for each
 * exact call, and pausing the agent.
 */
export const OWN_OPERATION = 'purchase_order.create'

export type CoreOperationKey = (typeof CORE_OPERATIONS)[number]['key']
/** A write operation with a ceiling row and data: the core's and every installed pack's. */
export type CeilingOperationKey = CoreOperationKey | (typeof PACKS)[number]['operations'][number]['key']
/** The write operations the hub runs: those on the ceiling and the connected tools' write. */
export type HubOperationKey = CeilingOperationKey | typeof CONNECTED_TOOL_OPERATION
/** Every write operation's key: the hub's and Inhouse's own. */
export type WriteOperationKey = HubOperationKey | typeof OWN_OPERATION

/**
 * Every operation of `core` and `packs`, sorted by `order`. Throws when two share an `order` or a key, when a pack's key
 * equals a core key, when it claims a core connector's id, one another pack claims or an id with a dot, or when it doesn't start with one of that pack's own connector ids and a dot, so a pack can't
 * redefine `slack.channel.post` or write under another connector's name. Pure: the seam tests call it with other packs.
 */
export function operationsOf(core: readonly OperationData[], packs: readonly PackData[]): OperationData[] {
  const coreKeys = new Set<string>([...core.map(o => o.key), CONNECTED_TOOL_OPERATION, OWN_OPERATION])
  // A core connector's id is its operations' key prefix (`slack`, `mcp`): a pack may not claim one, or its keys could sit
  // under a core connector's name.
  const coreConnectors = new Set([...coreKeys].map(k => k.split('.')[0]!))
  const claimed = new Map<string, string>()
  for (const p of packs) {
    for (const c of p.connectors) {
      if (c.includes('.')) throw new Error(`pack ${p.id}: connector id ${c} has a dot`)
      if (coreConnectors.has(c.split('.')[0]!)) throw new Error(`pack ${p.id}: ${c} is a core connector`)
      const other = claimed.get(c)
      if (other !== undefined) throw new Error(`pack ${p.id}: connector ${c} is already claimed by pack ${other}`)
      claimed.set(c, p.id)
    }
    for (const o of p.operations) {
      if (coreKeys.has(o.key)) throw new Error(`pack ${p.id}: ${o.key} is a core operation`)
      if (!p.connectors.some(c => o.key.startsWith(`${c}.`))) throw new Error(`pack ${p.id}: ${o.key} doesn't start with one of its connectors (${p.connectors.join(', ')})`)
    }
  }
  const all = [...core, ...packs.flatMap(p => p.operations)]
  const keys = new Set<string>()
  const orders = new Map<number, string>()
  for (const o of all) {
    if (keys.has(o.key)) throw new Error(`write operations: ${o.key} is listed twice`)
    keys.add(o.key)
    const other = orders.get(o.order)
    if (other !== undefined) throw new Error(`write operations: ${other} and ${o.key} share order ${o.order}`)
    orders.set(o.order, o.key)
  }
  return all.sort((a, b) => a.order - b.order)
}

const INSTALLED = operationsOf(CORE_OPERATIONS, PACKS)

/** Every write operation with a ceiling row, in `order`. Built when this module loads, so a bad pack fails at start and in every test. */
export const CEILING_OPERATIONS: readonly CeilingOperationKey[] = INSTALLED.map(o => o.key as CeilingOperationKey)

/** The hub's write operations: those on the ceiling, in `order`, then the connected tools' write. */
export const HUB_OPERATIONS: readonly HubOperationKey[] = [...CEILING_OPERATIONS, CONNECTED_TOOL_OPERATION]

/** Every write operation's key: the hub's, then Inhouse's own. */
export const WRITE_OPERATIONS: readonly WriteOperationKey[] = [...HUB_OPERATIONS, OWN_OPERATION]

const BY_KEY: ReadonlyMap<string, OperationData> = new Map(INSTALLED.map(o => [o.key, o]))

/** Whether a key names a write operation with a ceiling row: every one but the connected tools' write and Inhouse's own. */
export const isCeilingOperation = (key: string): key is CeilingOperationKey => BY_KEY.has(key)

/** An operation's data. Throws for a key that names none: a cast or a stored row that slipped past its schema. */
export function operationData(key: CeilingOperationKey): OperationData {
  const d = BY_KEY.get(key)
  if (d === undefined) throw new Error(`write operations: no data for ${key}`)
  return d
}

/**
 * The reads whose answer names a customer, by the hub tool's name: what an Admin's block on customer details stops
 * (`customerDetailsOn`, shared/contract/settings-table.ts).
 */
export const CUSTOMER_DETAIL_READS: ReadonlySet<string> = new Set((PACKS as readonly PackData[]).flatMap(p => p.reads.filter(r => r.customerDetails === true).map(r => r.key)))
const APPS_TOOL = 'mcp__apps__'
/** The same, of a tool by the name the model calls it (`mcp__apps__customer_lookup`). */
export const answersCustomerDetails = (tool: string): boolean => tool.startsWith(APPS_TOOL) && CUSTOMER_DETAIL_READS.has(tool.slice(APPS_TOOL.length))

/** The installed pack that owns a connector id (`shopify`), or undefined when none does. */
export const packOfConnector = (connector: string): PackData | undefined => (PACKS as readonly PackData[]).find(p => p.connectors.includes(connector))
