// Stage 1 M5-A: every AgentClient method M5 added is a refusing stub in both clients until its package fills it. Ways it can go wrong,
// written first:
//  1. a method resolves (a fake answer a screen would draw), or rejects with something other than an `AgentError`;
//  2. a refusal sends a notice the person didn't ask for, or changes the snapshot;
//  3. the HTTP stub reaches the network (a call to a route that answers `not_built` until M5-R), or doesn't say `not_built`;
//  4. the two clients and the interface list different methods, so one side of the seam would have a method the other lacks;
//  5. the demo says the real client's words (it shows only what a brand's people see, and none of Proactive is built for it yet).
import { describe, expect, it, vi } from 'vitest'
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { MockAgent } = await import('./mock')
const { HttpAgent } = await import('./http/client')
const { AgentError } = await import('./types')
import type { AgentClient, ProactiveClient, WatchlistClient } from './types'
import { reads, server } from './http/testing/fake-server'

const id = 'wc_AAAAAAAAAAAAAAAAAAAAAA'
const hash = 'ab'.repeat(32)

/** Each method of the three new surfaces, called with valid arguments. Typed so a new method on the interface fails the type check here. */
const PROACTIVE: { [K in keyof ProactiveClient]: (c: ProactiveClient) => Promise<unknown> } = {
  read: c => c.read(),
  update: c => c.update({ ifRev: 1, enabled: true }),
  slackChannels: c => c.slackChannels(),
  saveSlackChannels: c => c.saveSlackChannels({ channelIds: ['C0TEST0001'], ifRev: 0 }),
}
const WATCHLIST: { [K in keyof WatchlistClient]: (c: WatchlistClient) => Promise<unknown> } = {
  read: c => c.read(),
  accept: c => c.accept(id, { scriptHash: hash, ifRev: 1 }),
  decline: c => c.decline(id, 1),
  update: c => c.update(id, { ifRev: 1, enabled: false }),
  remove: c => c.remove(id, 1),
}
const calls = (a: AgentClient): [string, () => Promise<unknown>][] => [
  ...Object.entries(PROACTIVE).map(([k, f]) => [`proactive.${k}`, () => f(a.proactive)] as [string, () => Promise<unknown>]),
  ...Object.entries(WATCHLIST).map(([k, f]) => [`watchlist.${k}`, () => f(a.watchlist)] as [string, () => Promise<unknown>]),
  ['reverseAction', () => a.reverseAction('ac_AAAAAAAAAAAAAAAAAAAAAA', 1)],
]

describe('the demo refuses each, in its own words, with no notice and no change (failures 1, 2, 5)', () => {
  it('rejects with an unavailable AgentError', async () => {
    const a = new MockAgent()
    const notices: unknown[] = []
    a.onNotice(n => notices.push(n))
    const before = JSON.stringify(a.getSnapshot())
    for (const [name, call] of calls(a)) {
      const e = await call().then(() => null, (x: unknown) => x)
      expect(e, name).toBeInstanceOf(AgentError)
      expect((e as InstanceType<typeof AgentError>).code, name).toBe('unavailable')
      expect((e as Error).message, name).toMatch(/isn't available in this demo\.$/)
    }
    expect(notices).toEqual([])
    expect(JSON.stringify(a.getSnapshot())).toBe(before)
  })
})

describe('the product client refuses each as the route does, and asks the network nothing (failures 1, 3)', () => {
  it('rejects with `unavailable` and the reason `not_built`, and makes no request', async () => {
    const s = server(reads({}))
    const agent = new HttpAgent({ fetch: s.fetch, now: () => Date.UTC(2026, 10, 30) })
    await agent.whenLoaded()
    const requested = s.calls.length
    for (const [name, call] of calls(agent)) {
      const e = await call().then(() => null, (x: unknown) => x)
      expect(e, name).toBeInstanceOf(AgentError)
      expect((e as InstanceType<typeof AgentError>).code, name).toBe('unavailable')
      expect((e as InstanceType<typeof AgentError>).reason, name).toBe('not_built')
    }
    expect(s.calls.length, 'no request went out').toBe(requested)
  })
})

describe('both clients carry the same methods (failure 4)', () => {
  it('the same names on each side, for the three surfaces', () => {
    const mock = new MockAgent()
    const http = new HttpAgent({ fetch: server(reads({})).fetch, now: () => 0 })
    const proactive = Object.keys(PROACTIVE).sort()
    const watchlist = Object.keys(WATCHLIST).sort()
    expect(Object.keys(mock.proactive).sort()).toEqual(proactive)
    expect(Object.keys(http.proactive).sort()).toEqual(proactive)
    expect(Object.keys(mock.watchlist).sort()).toEqual(watchlist)
    expect(Object.keys(http.watchlist).sort()).toEqual(watchlist)
    expect(typeof mock.reverseAction).toBe('function')
    expect(typeof http.reverseAction).toBe('function')
  })
})
