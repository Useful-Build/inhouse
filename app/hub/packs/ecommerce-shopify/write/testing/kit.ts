// Test kit for the Shopify write core (tests only, never imported by hub code): a connected account and a core over the
// fake write upstream, each part replaceable.
import { parseKeyRing } from '../../../../crypto/keyring'
import type { AccountStatus, WriteResult } from '../../../../index/contract'
import { ok } from '../../../../index/errors'
import { MemStore, ringJson, START_MS } from '../../../../signin/testing/kit'
import { type createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP, SHOPIFY_WRITE_TEST_CLIENT_ID, SHOPIFY_WRITE_TEST_CLIENT_SECRET } from '../../../../../test/upstreams/shopify/write/server'
import type { ShopifyConfig } from '../../signin/provider'
import { ShopifyWriteCore, type ShopifyWriteDeps } from '../core'
import { SHOPIFY_WRITE_ACCOUNT } from '../provider'

/** The brand's Shopify account as its own SignIn reports it: connected at START_MS. */
export const writeAccountStatus = (over: Partial<AccountStatus> = {}): AccountStatus => ({
  accountId: SHOPIFY_WRITE_ACCOUNT,
  state: 'active',
  kid: 'k1',
  expiresAt: { iso: new Date(START_MS + 3600_000).toISOString(), ms: START_MS + 3600_000 },
  scopes: ['read_orders'],
  lastError: null,
  paused: false,
  kind: 'client_credentials',
  connectedBy: null,
  connectedAt: { iso: new Date(START_MS).toISOString(), ms: START_MS },
  revokeFailedAt: null,
  needsReconnect: false,
  ...over,
})

export const writeConfig = (over: Partial<ShopifyConfig> = {}): ShopifyConfig => ({
  shop: SHOPIFY_WRITE_SHOP, clientId: SHOPIFY_WRITE_TEST_CLIENT_ID, clientSecret: SHOPIFY_WRITE_TEST_CLIENT_SECRET, ...over,
})

/** A write core over `fake`; an absent part takes the kit's own. One key ring for its life, as the object's keys do. */
export function writeCore(fake: ReturnType<typeof createShopifyWriteUpstream>, over: { [K in keyof ShopifyWriteDeps]?: ShopifyWriteDeps[K] | undefined } = {}): ShopifyWriteCore {
  const ring = parseKeyRing(ringJson(['k1'], 'k1'))
  return new ShopifyWriteCore({
    store: over.store ?? new MemStore(),
    now: over.now ?? (() => START_MS),
    upstream: over.upstream ?? (async () => fake.fetch),
    keyring: over.keyring ?? (async () => ring),
    config: over.config ?? (() => writeConfig()),
    accountStatus: over.accountStatus ?? (async () => ok(writeAccountStatus())),
    writeTimeoutMs: over.writeTimeoutMs,
    wait: over.wait ?? (async () => {}),
  })
}

export const errorOf = (r: WriteResult) => {
  if (r.ok) throw new Error('expected a refusal')
  return r.error
}
