// The operation table (N9): the one catalogue of writes, built from `WRITE_OPERATIONS` and the core's and the packs'
// entries. Drift (a key with no entry, an entry under no key, a repeated key) is caught when this module loads, by
// `operationTableOf`, which throws; a mis-typed entry still fails the typecheck.
import { WRITE_OPERATIONS, type CeilingOperationKey } from '../../../shared/packs/installed.ts'
import { PACK_OPERATIONS } from '../../packs/operations.ts'
import { slackChannelPost } from './slack-channel-post.ts'
import { mcpToolCall } from './mcp-tool-call.ts'
import { purchaseOrderCreate } from './purchase-order-create.ts'
import { onCeiling } from './types.ts'
import type { GrantDefaults, OperationEntry, OperationTable, WriteOperationKey } from './types.ts'

/**
 * Stage 1 M7-S (N75): the table of `entries`, in `keys`' order (the settings list follows it). Throws when a key is listed twice, a key has no
 * entry, an entry names no key or two entries share a key, so a half-registered pack fails when the module loads, never as
 * a missing row. Pure: the seam tests call it with other keys and entries.
 */
export function operationTableOf<K extends string, E extends { key: K }>(keys: readonly K[], entries: readonly E[]): { readonly [P in K]: E & { key: P } } {
  const keySet = new Set<K>()
  for (const k of keys) {
    if (keySet.has(k)) throw new Error(`operation table: key ${k} is listed twice`)
    keySet.add(k)
  }
  const byKey = new Map<K, E>()
  for (const e of entries) {
    if (!keySet.has(e.key)) throw new Error(`operation table: ${e.key} has an entry but no key`)
    if (byKey.has(e.key)) throw new Error(`operation table: ${e.key} has two entries`)
    byKey.set(e.key, e)
  }
  const table: Partial<Record<K, E>> = {}
  for (const k of keys) {
    const e = byKey.get(k)
    if (e === undefined) throw new Error(`operation table: ${k} has no entry`)
    table[k] = e
  }
  return table as { readonly [P in K]: E & { key: P } }
}

export const OPERATIONS: OperationTable = operationTableOf(WRITE_OPERATIONS, [
  slackChannelPost,
  mcpToolCall, // M4-W2 (N46): a connected tool's write, listed per tool, never under its own name
  purchaseOrderCreate,
  ...PACK_OPERATIONS,
])

export const OPERATION_KEYS = Object.keys(OPERATIONS) as WriteOperationKey[]

/** The entry for a key that may come from outside (a stored row, a cast): null when it names no operation. */
export function operationEntry(key: string): OperationEntry | null {
  return Object.hasOwn(OPERATIONS, key) ? OPERATIONS[key as WriteOperationKey] : null
}

/**
 * The entry of an operation on the ceiling, typed with its suggested ceiling and its line on the ceiling's page. The
 * connected-tool write has neither (one-door slice 4); its key isn't a `CeilingOperationKey`, so reaching here with it
 * is a bug, and it fails loud.
 */
export function ceilingEntry(key: CeilingOperationKey) {
  const e = OPERATIONS[key]
  if (e.connector === 'mcp' || e.connector === 'inhouse') throw new Error(`${key}: no ceiling row`)
  return e
}

/**
 * Stage 1 M3-A: a grant's default limits. Only an operation with no effect flag has them; any caller asking for another's
 * is a bug (an exact-only operation never gets "Always allow"), so it fails loud.
 */
export function grantDefaults(key: WriteOperationKey): GrantDefaults {
  const grant = OPERATIONS[key].defaults.grant
  if (!grant) throw new Error(`${key}: no grant defaults (every call is an exact approval)`)
  return grant
}

/**
 * The compiled operation the agent's tool name names (`shopify_order_tag_add`), or null. Never `mcp.tool.call`
 * (Stage 1 M4-W2, N46): a connected tool's write is found by its own listed name (egress/actions.ts), so no call can
 * name that operation, or its connection and tool, itself. Nor `purchase_order.create`, whose arguments the server fills
 * in from what it knows (stock/order-args.ts): it's asked for by its own tool only, never as a step, a script's or by name.
 */
export function operationForTool(tool: string): WriteOperationKey | null {
  return OPERATION_KEYS.find(k => onCeiling(OPERATIONS[k]) && OPERATIONS[k].tool === tool) ?? null
}
