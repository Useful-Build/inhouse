// The proactive fixtures across a restart of the singleton `__test-fakes__` object's isolate (M5-F review round 1). The write
// store keeps its orders and tokens in the object's KV (#619); the step, the six Slack channels with their messages, the
// private flag and the sales anchor were module memory, so a restart left a store split between the two. Each "restart"
// is a fresh module instance (vi.resetModules, then import again) bound to the same storage, as write-store.workers.test.ts
// does; this file runs no gateway call, since a module reset under a live object breaks it. Ways it can fail, written first:
//  1. a restart drops the step, the channels, the private flag or the anchor;
//  2. the first op in the new isolate applies before it restores (a later turnPrivate finds no channels);
//  3. `reset` leaves the key, so a later restart brings back what the test cleared;
//  4. a kept value that isn't this code's is applied (or throws, resetting the object).
import { describe, expect, it, vi } from 'vitest'
import type { FakeStorage } from './write-store'


class MemKv implements Pick<SyncKvStorage, 'get' | 'put' | 'delete' | 'list'> {
  readonly m = new Map<string, unknown>()
  get<T>(key: string): T | undefined { return this.m.has(key) ? (structuredClone(this.m.get(key)) as T) : undefined }
  put<T>(key: string, value: T): void { this.m.set(key, structuredClone(value)) }
  delete(key: string): boolean { return this.m.delete(key) }
  *list<T>(o?: SyncKvListOptions): Iterable<[string, T]> {
    for (const k of [...this.m.keys()].sort()) if (k.startsWith(o?.prefix ?? '')) yield [k, structuredClone(this.m.get(k)) as T]
  }
}
class MemStorage implements FakeStorage {
  readonly kv = new MemKv()
  put(entries: Record<string, unknown>): Promise<void> { for (const [k, v] of Object.entries(entries)) this.kv.put(k, v); return Promise.resolve() }
  delete(keys: string[]): Promise<number> { return Promise.resolve(keys.filter(k => this.kv.delete(k)).length) }
}

/** A fresh module instance of the seam, the hook and the Slack fixtures, as an isolate restart builds them. */
async function restart() {
  vi.resetModules()
  const seam = await import('./index')
  const hook = await import('./fakes')
  const mcp = await import('../../test/upstreams/mcp/server')
  return { seam, hook, mcp }
}
type Instance = Awaited<ReturnType<typeof restart>>
const op = (i: Instance, kv: FakeStorage, input: unknown) => {
  const r = i.hook.runHubFakesInDo(kv, input)
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`)
  return r.value as Record<string, unknown>
}
const stateOf = (i: Instance) => ({
  step: i.seam.proactiveShop.step,
  anchorMs: i.seam.proactiveShop.anchorMs,
  channels: i.mcp.EXTRA_SLACK_CHANNELS.map(c => [c.id, c.private]),
  webPrivate: i.seam.slackWeb.channels.get('C0PROA0004')?.is_private ?? null,
  messages: i.mcp.SLACK_MESSAGES.filter(m => m.channel.includes('PROA')).length,
})
const KEY = 'test-fakes:ext:proactive'

describe('the fixtures across a restart (the write store keeps its orders; the rest must come back too)', () => {
  const AT = Date.parse('2026-12-03T09:00:00Z')

  it('the step, the six channels with their messages, the private flag and the anchor are back after the object\'s isolate restarts', async () => {
    const kv = new MemStorage()
    const a = await restart()
    expect(op(a, kv, { op: 'ext', name: 'proactive', args: { shopifyStep: 2, slack: 'on', turnPrivate: true, nowMs: AT } })).toMatchObject({ shopifyStep: 2, slack: true, launchRoomPrivate: true, anchorMs: AT })
    const before = stateOf(a)
    expect(before.channels).toHaveLength(6)

    // Control: a restart over empty storage (the old behavior) has none of it.
    const lost = await restart()
    lost.seam.attachFakeStorage(new MemStorage())
    expect(stateOf(lost)).toMatchObject({ step: 0, channels: [], webPrivate: null, messages: 0 })

    const b = await restart()
    expect(b.seam.proactiveShop).not.toBe(a.seam.proactiveShop)
    b.seam.attachFakeStorage(kv)
    expect(stateOf(b)).toEqual(before)
    expect(b.seam.shopifyWrite.orders.has('gid://shopify/Order/9000004001')).toBe(true)
    // The restored store serves the step it was at, anchored where it was.
    expect(daysOf(b)).toBe(5)
  })

  const daysOf = (i: Instance) => {
    const d = i.seam.proactiveShop.dataset()
    const sold = d.orders.reduce((t, o) => t + o.lineItems.nodes.filter(l => l.sku === 'PS-11').reduce((u, l) => u + l.currentQuantity, 0), 0)
    const available = d.products.find(p => p.variants.nodes[0]!.sku === 'PS-11')!.variants.nodes[0]!.inventoryItem.inventoryLevels.nodes[0]!.quantities.find(q => q.name === 'available')!.quantity
    return available / (sold / 14)
  }

  it('the first op after a restart restores before it applies, so a later turnPrivate still finds its channels', async () => {
    const kv = new MemStorage()
    const a = await restart()
    op(a, kv, { op: 'ext', name: 'proactive', args: { slack: 'on' } })
    const b = await restart()
    expect(op(b, kv, { op: 'ext', name: 'proactive', args: { turnPrivate: true } })).toMatchObject({ slack: true, launchRoomPrivate: true })
    const c = await restart()
    c.seam.attachFakeStorage(kv)
    expect(stateOf(c)).toMatchObject({ webPrivate: true, channels: expect.arrayContaining([['C0PROA0004', true]]) })
  })

  it('reset deletes the key: a restart after a reset has nothing to restore', async () => {
    const kv = new MemStorage()
    const a = await restart()
    op(a, kv, { op: 'ext', name: 'proactive', args: { shopifyStep: 1, slack: 'on' } })
    expect(kv.kv.get(KEY)).toBeDefined()
    op(a, kv, { op: 'reset' })
    expect(kv.kv.get(KEY)).toBeUndefined()
    const b = await restart()
    b.seam.attachFakeStorage(kv)
    expect(stateOf(b)).toMatchObject({ step: 0, channels: [], webPrivate: null })
  })

  it('what is kept is the state and nothing else, and a kept value that is not this code\'s is dropped, not applied', async () => {
    const kv = new MemStorage()
    const a = await restart()
    op(a, kv, { op: 'ext', name: 'proactive', args: { shopifyStep: 1, slack: 'on', nowMs: AT } })
    expect(kv.kv.get(KEY)).toEqual({ step: 1, slack: true, launchRoomPrivate: false, anchorMs: AT })
    for (const bad of ['x', { step: 7, slack: true, launchRoomPrivate: false, anchorMs: AT }, { step: 1, slack: 'yes' }, { step: 1, slack: true, launchRoomPrivate: true, anchorMs: 'x' }, null]) {
      kv.kv.put(KEY, bad)
      const b = await restart()
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      b.seam.attachFakeStorage(kv)
      expect(stateOf(b), JSON.stringify(bad)).toMatchObject({ step: 0, channels: [] })
      // Logged once, then dropped: the next restart finds nothing to complain about.
      expect(kv.kv.get(KEY), JSON.stringify(bad)).toBeUndefined()
      expect(error).toHaveBeenCalledTimes(1)
      vi.restoreAllMocks()
    }
  })
})
