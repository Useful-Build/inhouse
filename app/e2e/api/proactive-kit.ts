// What the M5 specs share to drive the proactive fixtures through the test build's hook (POST /api/ops/test-fakes, release
// token): the brand's clock (the `clock` op, server/ops/test-fakes/clock.ts) and the fixtures the hub holds (the `proactive`
// op behind `ext`, hub/testing/proactive.ts): the Shopify store's stock step and the Slack fixture channels. Nothing here
// sleeps: a spec moves time by `clockAdvance`, never by waiting.
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { hook } from './fakes-kit.ts'

export type ClockReading = { nowMs: number; frozen: boolean; realMs: number }
export type FixtureState = { shopifyStep: 0 | 1 | 2; shopBuilt: boolean; slack: boolean; launchRoomPrivate: boolean | null }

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

/** Moves the fixtures the hub holds. An empty call reads them. */
export const fixtures = (request: APIRequestContext, args: { shopifyStep?: 0 | 1 | 2; slack?: 'on' | 'off'; turnPrivate?: true } = {}): Promise<FixtureState> =>
  ok(request, { op: 'ext', name: 'proactive', args })
