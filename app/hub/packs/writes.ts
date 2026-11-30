// Registry (Stage 1 M7, N75, N79): the packs' write handlers and write-side hooks. Read by outbox-entry/gateway.ts (the
// handler for each pack write key), outbox-entry/entry.ts (the write SignIn a key's write goes to) and oauth/entry.ts
// (the write store, its currency and card facts). It imports the pack files those readers imported before M7-H1, and
// never a write SignIn's class at run time (the cycle in N75). Both tables check themselves complete at load.
import { PACK_WRITE_KEYS, writeHandlerTableOf, writeSideForAccount, writeSideForKey, writeSideTableOf, type PackWriteSide } from '../outbox-entry/pack-writes'
import { SHOPIFY_WRITE_HANDLERS, shopifyWriteSide } from '../connectors/shopify/write/hooks'

/** Every pack write key's handler. */
export const WRITE_HANDLERS = writeHandlerTableOf(PACK_WRITE_KEYS, [SHOPIFY_WRITE_HANDLERS])

/** The packs' write sides, by connector id: every pack write key has one (checked at load). */
export const WRITE_SIDES: ReadonlyMap<string, PackWriteSide> = writeSideTableOf(PACK_WRITE_KEYS, [shopifyWriteSide])

/** The write side a pack write key's write goes to. Throws when none. */
export const writeSideFor = (key: string): PackWriteSide => writeSideForKey(WRITE_SIDES, key)

/** The write side whose card facts an account's are. Throws when none. */
export const writeSideOfAccount = (accountId: string): PackWriteSide => writeSideForAccount(WRITE_SIDES, accountId)
