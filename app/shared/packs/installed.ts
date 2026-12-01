// Stage 1 M7-K (N75, N77): the installed packs and the one source of the write operations' keys. Pure data, imported by
// every bundle (the browser, the product Worker, the hub): it imports nothing but its own types and the packs' data.
// The hub's contract re-exports `WRITE_OPERATIONS` and `WriteOperationKey`, and both zod enums (hub/index/schemas.ts,
// shared/contract/audit.ts) are built from it.
//
// A new pack adds its `pack.ts` to `PACKS`. Its keys then join `WriteOperationKey`, so every
// `Record<WriteOperationKey, ...>` table (the server's operation table, the hub's write ops) fails the typecheck until it
// has their lines.
import { ECOMMERCE_SHOPIFY } from './ecommerce-shopify/pack.ts'
import type { OperationData, PackData } from './types.ts'

export type { OperationData, OperationLimits, PackData } from './types.ts'

/** The installed packs, each built into every bundle (static, no per-brand choice). */
export const PACKS = [ECOMMERCE_SHOPIFY] as const satisfies readonly PackData[]

/**
 * The core's own operations: a post to a listed Slack channel, and (Stage 1 M4-W2, N46) a confirmed write tool of a
 * connection, exact only, admins only. `mcp.tool.call`'s label is the permissions list's ("A connected tool"); the audit
 * line keeps its own lower-case one (shared/audit-text.ts).
 */
export const CORE_OPERATIONS = [
  { key: 'slack.channel.post', order: 2, title: 'Post messages to a channel', toolLabel: 'Slack', limits: { perDay: true, batch: false, money: false } },
  { key: 'mcp.tool.call', order: 8, title: 'Use a write tool', toolLabel: 'A connected tool', limits: { perDay: false, batch: false, money: false } }, // M4-W2
] as const satisfies readonly OperationData[]

export type CoreOperationKey = (typeof CORE_OPERATIONS)[number]['key']
/** Every write operation's key: the core's and every installed pack's. */
export type WriteOperationKey = CoreOperationKey | (typeof PACKS)[number]['operations'][number]['key']

/**
 * Every operation of `core` and `packs`, sorted by `order`. Throws when two share an `order` or a key, when a pack's key
 * equals a core key, when it claims a core connector's id, one another pack claims or an id with a dot, or when it doesn't start with one of that pack's own connector ids and a dot, so a pack can't
 * redefine `slack.channel.post` or write under another connector's name. Pure: the seam tests call it with other packs.
 */
export function operationsOf(core: readonly OperationData[], packs: readonly PackData[]): OperationData[] {
  const coreKeys = new Set(core.map(o => o.key))
  // A core connector's id is its operations' key prefix (`slack`, `mcp`): a pack may not claim one, or its keys could sit
  // under a core connector's name.
  const coreConnectors = new Set(core.map(o => o.key.split('.')[0]!))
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

/** Every write operation's key, in `order`. Built when this module loads, so a bad pack fails at start and in every test. */
export const WRITE_OPERATIONS: readonly WriteOperationKey[] = INSTALLED.map(o => o.key as WriteOperationKey)

const BY_KEY: ReadonlyMap<string, OperationData> = new Map(INSTALLED.map(o => [o.key, o]))

/** An operation's data. Throws for a key that names none: a cast or a stored row that slipped past its schema. */
export function operationData(key: WriteOperationKey): OperationData {
  const d = BY_KEY.get(key)
  if (d === undefined) throw new Error(`write operations: no data for ${key}`)
  return d
}
