// The ShopifyWriteSignIn Durable Object (Stage 1 M2-C, N13, P6 W5): a separate SignIn DO for the write-scoped Shopify
// app, so its token never shares storage or credentials with the read app's SignIn DO.
// Re-exported from hub/index/index.ts and bound as `SHOPIFY_WRITE_SIGNIN` in wrangler.hub*.jsonc.
import { DurableObject } from 'cloudflare:workers'
import type { AccountStatus, CardFacts, CardFactsRequest, HubResult, WriteResult } from '../../../index/contract'
import { err } from '../../../index/errors'
import { log } from '../../../index/log'
import { keyRingFor } from '../../../crypto/keyring'
import type { SyncStore } from '../../../signin/core'
import { flushTestLogs, signInFor, upstreamFor } from '../../../signin/signin'
import { ShopifyWriteCore, type ShopifyWriteInput } from './core'
import { parseShopifyWriteConfig, writeErr } from './provider'
import { settledAnswer } from '../../../../shared/rpc-answer'

/** `Env` (generated) plus what it can't name: the optional write app secret. */
export type HubWriteEnv = Env & { SHOPIFY_WRITE_CLIENT_SECRET?: string }

export class ShopifyWriteSignIn extends DurableObject<Env> {
  readonly #core: ShopifyWriteCore

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const storage = ctx.storage
    const hubEnv: HubWriteEnv = env
    const store: SyncStore = {
      get: key => storage.kv.get(key),
      put: (key, value) => storage.kv.put(key, value),
      delete: key => storage.kv.delete(key),
      list: prefix => storage.kv.list({ prefix }),
      transactionSync: fn => storage.transactionSync(fn),
    }
    this.#core = new ShopifyWriteCore({
      store,
      now: () => Date.now(),
      upstream: () => upstreamFor(hubEnv),
      keyring: () => keyRingFor(hubEnv),
      config: () => parseShopifyWriteConfig(hubEnv),
      accountStatus: async accountId => (await settledAnswer(signInFor(env, accountId).status(accountId))) as HubResult<AccountStatus>,
    })
  }

  /**
   * Runs one Shopify write operation (`ops/`) against the write-scoped Shopify app. Stage 2 A0: in every build, only when
   * the write app is configured (`parseShopifyWriteConfig`); else `not_configured`, `sent: 'no'`, and nothing is read or
   * sent. The core re-checks the config before each upstream request.
   */
  async runWrite(req: ShopifyWriteInput): Promise<WriteResult> {
    try {
      const hubEnv: HubWriteEnv = this.env
      if (!parseShopifyWriteConfig(hubEnv)) return writeErr('not_configured', 'no', 'shopify_write')
      return await this.#core.run(req)
    } catch {
      log('hub_internal', { code: 'internal' })
      return writeErr('internal', 'unknown')
    } finally {
      await flushTestLogs(this.env)
    }
  }

  /**
   * Stage 1 M3-S2 (N21): the write store's currency for the connect/status answer (`ConnectGateway.listAccounts`), read
   * with the write token and kept a day. Gated as `runWrite` is: with no write config it answers null and reads nothing.
   */
  async shopCurrency(): Promise<string | null> {
    try {
      const hubEnv: HubWriteEnv = this.env
      if (!parseShopifyWriteConfig(hubEnv)) return null
      return await this.#core.currency()
    } catch {
      log('hub_internal', { code: 'internal' })
      return null
    } finally {
      await flushTestLogs(this.env)
    }
  }

  /** The permissions the store has given the write app (core.ts `grantedScopes`). Gated as `shopCurrency` is. */
  async grantedScopes(): Promise<string[] | null> {
    try {
      const hubEnv: HubWriteEnv = this.env
      if (!parseShopifyWriteConfig(hubEnv)) return null
      return await this.#core.grantedScopes()
    } catch {
      log('hub_internal', { code: 'internal' })
      return null
    } finally {
      await flushTestLogs(this.env)
    }
  }

  /**
   * Stage 1 M3 (card details, #488): an approval card's facts (core.ts `cardFacts`), read with the write token. Gated as
   * `runWrite` is: with no write config it answers `not_configured` and reads nothing.
   */
  async cardFacts(req: CardFactsRequest): Promise<HubResult<CardFacts>> {
    try {
      const hubEnv: HubWriteEnv = this.env
      if (!parseShopifyWriteConfig(hubEnv)) return err('not_configured', 'shopify_write')
      return await this.#core.cardFacts(req)
    } catch {
      log('hub_internal', { code: 'internal' })
      return err('internal')
    } finally {
      await flushTestLogs(this.env)
    }
  }
}
