// P5 W4 brief "Tests" 8, the runner's side (B2, 2026-11-21): the egress wires the inhouse MCP server, so it builds the
// notifications deps from env; what must hold is that the runner's `/hub/` route never holds HUB_DELIVERY. This is code
// discipline plus checks, not config structure: every module of the Worker shares `env`. Ways it can fail:
//  1. the hub route's deps (what `/hub/` dispatches with) carry the delivery binding, or the whole env;
//  2. the deps the egress hands its routes expose the binding anywhere a route could reach it.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { egressDeps } from '../egress/index.ts'
import { HUB_PRELOAD_READS, SPEED_SWITCHES } from '../speed-switches.ts'

/** Every value reachable from `root` through own properties (functions are leaves: a closure isn't a route's data). */
function reachable(root: unknown): unknown[] {
  const seen = new Set<unknown>()
  const walk = (v: unknown) => {
    if (v === null || (typeof v !== 'object' && typeof v !== 'function') || seen.has(v)) return
    seen.add(v)
    if (typeof v === 'object') for (const k of Reflect.ownKeys(v)) walk((v as Record<PropertyKey, unknown>)[k])
  }
  walk(root)
  return [...seen]
}

describe('test 8: the egress never hands HUB_DELIVERY to a route', () => {
  it("the hub route's deps hold the ReadGateway only, and no route's deps hold the delivery binding or the env", () => {
    const delivery = { trap: 'HUB_DELIVERY' }
    const hub = { listTools: () => null, callTool: () => null }
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
    // Outside the test and eval builds (INHOUSE_TEST_BUILD unset) the hub route holds the ReadGateway itself. In them, P4's
    // test shop wrapper (`@test-shop`, server/egress/test-shop.ts) stands in its place: the same two read methods, over the
    // same ReadGateway and the D1, never the env or the delivery binding.
    for (const testBuild of [undefined, '1']) {
      const fakeEnv = { ...(env as unknown as Record<string, unknown>), HUB: hub, HUB_DELIVERY: delivery, INHOUSE_TEST_BUILD: testBuild } as unknown as Env
      const deps = egressDeps(fakeEnv, ctx, { runner: 'runner-test' } as never) as unknown as Record<string, unknown>
      const hubDeps = deps.hub as Record<string, unknown>
      // `guard`, the leak guard's reads over the taint store (D1 only, never the env). Stage 1 M4-K3:
      // `scripts`, the proposals leg's deps (the actions route's own: D1 and BrandAgent, never the env or the delivery
      // binding, which `reachable` below still checks). `actingMember`, whose personal connections a run may use (a D1 read).
      // `turnCache`, the isolate's per-turn values (`HUB_TURN_CACHE`: the listing's entries and the acting member, no binding).
      // `readBudget`, the store check's per-connection read budget (a D1 read of the turn's own calls).
      // `media`, the save of a read's pictures and videos (the files store's D1 and R2, the egress record's D1, the
      // BrandAgent and the outside network; never the delivery binding).
      // `quote`, a function that only saves a read's price quote with its turn (a BrandAgent call).
      // `customers`, whether a turn may read a customer's details and the access log's write (D1 only, never the env).
      expect(Object.keys(hubDeps).sort()).toEqual(['actingMember', 'customers', 'guard', 'hub', 'log', 'media', 'now', ...(HUB_PRELOAD_READS ? ['preloadReads'] : []), 'quote', 'readBudget', 'requestId', 'scripts', ...(SPEED_SWITCHES.HUB_TURN_CACHE ? ['turnCache'] : [])])
      if (testBuild === undefined) expect(hubDeps.hub).toBe(hub)
      else expect(Object.keys(hubDeps.hub as object).sort()).toEqual(['callTool', 'listTools'])
      const all = reachable(deps)
      expect(all).not.toContain(delivery)
      expect(all).not.toContain(fakeEnv)
    }
  })
})
