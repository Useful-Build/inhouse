// The write seam's core half: what a pack hands the hub's write and connect paths, and the
// pure builders that turn the packs' lists (hub/packs/writes.ts) into tables. Each builder checks its table complete and
// throws when it isn't, so a half-registered pack fails at Worker start and in every test, never as a missing row.
// The core runs `slack.channel.post` and `mcp.tool.call` itself (gateway.ts); every other write key is a pack's.
import { WRITE_OPERATIONS, type CardFactsRequest, type WriteOperationKey, type WriteResult } from '../index/contract'
import type { ShopifyWriteStub, WriteGatewayDeps, WriteOperationInput } from './gateway'
import { CONNECTED_TOOL_OPERATION, CORE_OPERATIONS, type CoreOperationKey } from '../../shared/packs/installed.ts'

/** A write operation the core runs itself: its own operation on the ceiling, or the connected tools' write. */
type CoreWriteKey = CoreOperationKey | typeof CONNECTED_TOOL_OPERATION

/** The write operations the core runs itself (gateway.ts's own cases): the core's operations (Stage 1 M7-K, shared/packs/installed.ts). */
export const CORE_WRITE_KEYS: readonly CoreWriteKey[] = [...CORE_OPERATIONS.map(o => o.key), CONNECTED_TOOL_OPERATION]

/** A write operation a pack runs: every key in `WRITE_OPERATIONS` but the core's. */
export type PackWriteKey = Exclude<WriteOperationKey, CoreWriteKey>

const isCoreWriteKey = (key: string): boolean => (CORE_WRITE_KEYS as readonly string[]).includes(key)

/** The pack write keys, in `WRITE_OPERATIONS`' order. */
export const PACK_WRITE_KEYS: readonly PackWriteKey[] = WRITE_OPERATIONS.filter((k): k is PackWriteKey => !isCoreWriteKey(k))

/** One pack write operation's handler: what runWriteAction hands a request for its key to, once the request is valid. */
export type PackWriteHandler<K extends string = PackWriteKey> = {
  readonly key: K
  run(deps: WriteGatewayDeps, input: WriteOperationInput & { operation: K }): Promise<WriteResult>
}

/** A pack's handlers, by key; each entry's `key` is its own key. */
export type PackWriteHandlers<K extends string = PackWriteKey> = { readonly [P in K]?: PackWriteHandler<P> }

/**
 * The write table: every key's handler. Throws when a key has no handler, a handler's key is not in `keys`, an entry's `key` isn't the key it's listed under, or two packs list one key.
 * It does not know the core's keys: that none is a pack write key comes from the caller's list (`PACK_WRITE_KEYS`).
 */
export function writeHandlerTableOf<K extends string>(keys: readonly K[], packs: readonly PackWriteHandlers<K>[]): Readonly<Record<K, PackWriteHandler<K>>> {
  const known = new Set<string>(keys)
  const table = new Map<string, PackWriteHandler<K>>()
  for (const handlers of packs) {
    for (const [key, handler] of Object.entries(handlers) as [string, PackWriteHandler<K> | undefined][]) {
      if (handler === undefined) continue
      if (handler.key !== key) throw new Error(`hub writes: the handler listed under ${key} is ${handler.key}'s`)
      if (!known.has(key)) throw new Error(`hub writes: ${key} has a handler but is no pack write key`)
      if (table.has(key)) throw new Error(`hub writes: ${key} has two handlers`)
      table.set(key, handler)
    }
  }
  for (const key of keys) if (!table.has(key)) throw new Error(`hub writes: ${key} has no handler`)
  return Object.freeze(Object.fromEntries(table)) as Readonly<Record<K, PackWriteHandler<K>>>
}

/** The pack's write app's sign-in object, as the core calls it (each answer read with `settledAnswer`). */
export type PackWriteSignInStub = ShopifyWriteStub & {
  shopCurrency(): unknown
  grantedScopes(): unknown
  cardFacts(req: CardFactsRequest): unknown
}

/** What the core's write and connect paths ask of a pack's write app (outbox-entry/entry.ts, oauth/entry.ts). */
export type PackWriteSide = {
  /** The connector whose writes these are: every write key `<connectorId>.<...>` is this pack's. */
  connectorId: string
  /** The account its writes and card facts are for. */
  accountId: string
  /** The store its write app writes to (the handle only) when the write app is configured; else null (fail closed). */
  shopOf(env: Env): string | null
  /** Its write app's sign-in object. Stage 2 A0: callers reach it only when `shopOf` names a store (its app is configured). */
  writeSignIn(env: Env): PackWriteSignInStub
}

/**
 * The write sides by connector id. Throws when two name one connector or one account, or when a pack write key has no
 * side (no side's `connectorId` and a dot start it).
 */
export function writeSideTableOf(keys: readonly string[], sides: readonly PackWriteSide[]): ReadonlyMap<string, PackWriteSide> {
  const table = new Map<string, PackWriteSide>()
  for (const side of sides) {
    if (table.has(side.connectorId)) throw new Error(`hub writes: two write sides for ${side.connectorId}`)
    if ([...table.values()].some(s => s.accountId === side.accountId)) throw new Error(`hub writes: two write sides for ${side.accountId}`)
    table.set(side.connectorId, side)
  }
  for (const key of keys) writeSideForKey(table, key)
  return table
}

/** The write side whose connector a write key belongs to. Throws when none does. */
export function writeSideForKey(sides: ReadonlyMap<string, PackWriteSide>, key: string): PackWriteSide {
  for (const side of sides.values()) if (key.startsWith(`${side.connectorId}.`)) return side
  throw new Error(`hub writes: no write side for ${key}`)
}

/** The write side for an account. Throws when none is. */
export function writeSideForAccount(sides: ReadonlyMap<string, PackWriteSide>, accountId: string): PackWriteSide {
  for (const side of sides.values()) if (side.accountId === accountId) return side
  throw new Error(`hub writes: no write side for ${accountId}`)
}
