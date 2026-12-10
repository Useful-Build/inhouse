// The store route's tests (app/server/egress/store-delta.test.ts) load this adapter by a path the app's type check
// doesn't follow, through `AdapterModule`. This file holds the real module to that shape, in the runner's type check: an
// option renamed here (`delta`, say) would otherwise leave those tests passing it to nothing, running the full check
// where they mean the delta one, and proving nothing.
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { Adapter, AdapterDeps, AdapterModule } from '../../../server/egress/testing/store-adapter-shape.ts'
import * as real from '../../src/store/adapter.ts'

type RealDeps = Parameters<typeof real.createStoreAdapter>[0]
/** Compiles only when a `From` is assignable to a `To`. */
const assignable = <To>(from: To) => from

describe("the store route tests' view of the adapter", () => {
  it('names only options the real adapter takes, each of a type it takes', () => {
    expectTypeOf<Exclude<keyof AdapterDeps, keyof RealDeps>>().toEqualTypeOf<never>()
    const deps: AdapterDeps = { fetch: async () => new Response('{}'), proxyUrl: 'http://127.0.0.1:1', delta: true, log: () => {} }
    expect(assignable<Pick<RealDeps, keyof AdapterDeps>>(deps)).toBe(deps)
  })
  it('the real module is one the tests can drive', () => {
    const module: Pick<AdapterModule, 'partId'> = real
    const adapter: Adapter = real.createStoreAdapter({ fetch: async () => new Response('{}'), proxyUrl: 'http://127.0.0.1:1' })
    expect(module.partId(1, 1)).toBe('000000000000001-000001')
    expect(adapter.resumeCheck()).toEqual({ state: 'ok' })
  })
})
