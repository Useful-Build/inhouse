// The read call's test shop override (contract.ts `CallToolOptions.testShopHost`), decided as a plain function so the node
// project tests both builds: the deployable hub (`__INHOUSE_HUB_TEST__` false) and the test build. The entrypoint
// (index.ts) passes `testBuild` as the guard written out in full and `registered` from the test seam, which it imports
// only inside that guard. Fail closed: an override the hub can't honour is `invalid_args`, never a read of SHOPIFY_SHOP.
import type { HubResult, UnattendedOptions } from './contract'
import { err } from './errors'
import { CallToolOptionsSchema } from './schemas'

/**
 * What a call reads: `shop` null is the hub's own SHOPIFY_SHOP (no override asked for); else the override's handle.
 * `unattended` (Stage 1 M5-P1a): the call's restricted context, only when the caller allows it (`ReadGateway.callTool`).
 */
export type ShopChoice = { shop: string | null; unattended?: UnattendedOptions }

export function decideTestShop(options: unknown, testBuild: boolean, registered: (host: string) => boolean, allow: { unattended?: true } = {}): HubResult<ShopChoice> {
  if (options === undefined) return { ok: true, value: { shop: null } }
  const parsed = CallToolOptionsSchema.safeParse(options)
  if (!parsed.success) return err('invalid_args', 'options')
  // Stage 1 M4 (M4-A): `name` (M4-T) is listTools' option only: refused here as an unknown option was, so a call that
  // sends one never runs as if it hadn't. `propose` (M4-K3, N48) is the caller's (index.ts reads it once this passes).
  if (parsed.data.name !== undefined) return err('invalid_args', 'options')
  // Stage 1 M5 (N64): `unattended` only where the caller allows it. `ReadGateway.callTool` (index.ts) does, and runs the call
  // under its gate (M5-P1a); `ConnectGateway.listAccounts` (oauth/entry.ts) doesn't: it has no restricted mode, and an
  // unattended caller has no business with it, so there it is refused as an unknown option, never ignored.
  const unattended = parsed.data.unattended
  if (unattended !== undefined && allow.unattended !== true) return err('invalid_args', 'options')
  const chosen = (shop: string | null): HubResult<ShopChoice> => ({ ok: true, value: unattended === undefined ? { shop } : { shop, unattended } })
  const host = parsed.data.testShopHost
  if (host === undefined) return chosen(null)
  if (!testBuild) return err('invalid_args', 'testShopHost')
  if (!registered(host)) return err('invalid_args', 'testShopHost')
  return chosen(host.slice(0, -'.myshopify.com'.length))
}
