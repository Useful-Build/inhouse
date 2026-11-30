// What the M5 specs share to drive the proactive fixtures through the test build's hook (POST /api/ops/test-fakes, release
// token): the brand's clock (the `clock` op, server/ops/test-fakes/clock.ts) and the fixtures the hub holds (the `proactive`
// op behind `ext`, hub/testing/proactive.ts): the Shopify store's stock step and the Slack fixture channels. Nothing here
// sleeps: a spec moves time by `clockAdvance`, never by waiting. `testShopSet` points the hub's Shopify reads at the fixture store.
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { hook } from './fakes-kit.ts'

export type ClockReading = { nowMs: number; frozen: boolean; realMs: number }
export type FixtureState = { shopifyStep: 0 | 1 | 2; shopBuilt: boolean; anchorMs: number | null; slack: boolean; launchRoomPrivate: boolean | null }

/** The shop host the proactive fixture store answers on (test/upstreams/shopify/datasets/proactive/ids.ts). */
export const FIXTURE_SHOP_HOST = 'proactive-fixture.myshopify.com'

async function ok<T>(request: APIRequestContext, body: Record<string, unknown>): Promise<T> {
  const r = await hook(request, body)
  expect(r.status, `hook ${String(body.op)}: ${r.text}`).toBe(200)
  return r.json as T
}

/** Reads the brand's clock. */
export const clockGet = (request: APIRequestContext): Promise<ClockReading> => ok(request, { op: 'clock', action: 'get' })
/** Freezes the brand's clock at `atMs`. */
export const clockSet = (request: APIRequestContext, atMs: number): Promise<ClockReading> => ok(request, { op: 'clock', action: 'set', atMs })
/** Moves the brand's clock on by `byMs` (from real time when none is set). */
export const clockAdvance = (request: APIRequestContext, byMs: number): Promise<ClockReading> => ok(request, { op: 'clock', action: 'advance', byMs })
/** Real time again. The hook's `reset` does this too. */
export const clockClear = (request: APIRequestContext): Promise<ClockReading> => ok(request, { op: 'clock', action: 'clear' })

/** Points the hub's Shopify reads at `host` (default: the fixture store), for every read call until cleared or the hook's `reset`. */
export const testShopSet = (request: APIRequestContext, host: string = FIXTURE_SHOP_HOST): Promise<{ host: string }> => ok(request, { op: 'testShop', host })
/** Back to the hub's own shop. */
export const testShopClear = (request: APIRequestContext): Promise<{ host: null }> => ok(request, { op: 'testShop', host: null })

/**
 * Moves the fixtures the hub holds. An empty call reads them. `nowMs` re-anchors the store's sales window to the brand's
 * clock (pass the reading `clockSet` or `clockAdvance` answered), so 12, 9, 5 days of stock hold after the clock moved.
 */
export const fixtures = (request: APIRequestContext, args: { shopifyStep?: 0 | 1 | 2; slack?: 'on' | 'off'; turnPrivate?: true; nowMs?: number } = {}): Promise<FixtureState> =>
  ok(request, { op: 'ext', name: 'proactive', args })
