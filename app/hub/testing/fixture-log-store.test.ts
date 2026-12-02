// The fixtures' request log survives a restart of the isolate that serves it (sandbox run 46932368521: AT20 failed
// with "the fixtures' log restarted during the case"). On a deployed test build that's the singleton `__test-fakes__`
// SignIn DO; a restart there runs the module graph afresh, so each "restart" below is a fresh WireLog (or a fresh module
// instance of the seam, vi.resetModules) bound to the same storage. Ways it can fail, written first:
//  1. the entries logged before a restart are gone after it, or their numbers start again from 1 (the flake);
//  2. an entry's answer (its status) is lost, or its tool and arguments aren't kept before it reaches the fixture;
//  3. a `clear` (the hook's reset) comes back after a restart, or the numbers go back after it;
//  4. a kept log from other code (#687) is half restored or throws;
//  5. past the cap the storage keeps growing, or the restored log is longer than the cap;
//  6. a write the DO lost passes unseen (it must show as a gap in the numbers, which the spec's check fails on);
//  7. over any mix of adds, answers, clears and restarts, the restored log differs from one that never restarted.
// Storage is an in-memory stand-in for the DO's KV (get, put, delete, list by prefix in key order, values copied in and
// out as the DO's structured clone does); the workers test (fixture-log-store.workers.test.ts) runs it on the real DO.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, vi } from 'vitest'
import { HOSTS, WireLog, wireEvidenceLost, type WireEntry } from '../../test/upstreams/mcp/wire'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { bindFixtureLogStore, FIXTURE_LOG_META_KEY, FIXTURE_LOG_VERSION, fixtureLogKey } from './fixture-log-store'
import type { FakeStorage } from './write-store'

class MemKv implements Pick<SyncKvStorage, 'get' | 'put' | 'delete' | 'list'> {
  readonly m = new Map<string, unknown>()
  get<T>(key: string): T | undefined {
    return this.m.has(key) ? (structuredClone(this.m.get(key)) as T) : undefined
  }
  put<T>(key: string, value: T): void {
    this.m.set(key, structuredClone(value))
  }
  delete(key: string): boolean {
    return this.m.delete(key)
  }
  *list<T>(o?: SyncKvListOptions): Iterable<[string, T]> {
    for (const k of [...this.m.keys()].sort()) if (k.startsWith(o?.prefix ?? '')) yield [k, structuredClone(this.m.get(k)) as T]
  }
}

/** The DO storage's shape the fakes use: the sync KV above, and async writes that land in it at once (in order). */
class MemStorage implements FakeStorage {
  readonly kv = new MemKv()
  /** A put of this key is lost (as a failed unconfirmed write). */
  lose: string | null = null
  put(entries: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(entries)) if (k !== this.lose) this.kv.put(k, v)
    return Promise.resolve()
  }
  delete(keys: string[]): Promise<number> {
    return Promise.resolve(keys.filter(k => this.kv.delete(k)).length)
  }
}

const entryKeys = (s: MemStorage) => [...s.kv.m.keys()].filter(k => k !== FIXTURE_LOG_META_KEY)
const line = (n: number): Omit<WireEntry, 'seq'> => ({ host: HOSTS.modern, path: `/p${n}`, method: 'POST', credential: 'none' })

/** A fresh log bound to `storage`, as a restarted isolate builds it. */
function restarted(storage: FakeStorage, cap?: number): WireLog {
  const log = new WireLog(cap)
  bindFixtureLogStore(log, storage)
  return log
}

describe('the fixtures log across a restart', () => {
  test('a restart keeps every entry and its numbers carry on (failure 1)', () => {
    const s = new MemStorage()
    const a = restarted(s)
    for (let i = 1; i <= 3; i++) a.add(line(i))
    const b = restarted(s)
    expect(b.entries).toEqual(a.entries)
    expect(b.add(line(4)).seq).toBe(4)
    // The spec's check: the mark taken before the restart is never above the log's last number after it.
    expect(Math.max(...b.entries.map(e => e.seq))).toBeGreaterThan(3)
  })

  test('an entry is kept whole before it reaches the fixture, and again with its answer (failure 2)', () => {
    const s = new MemStorage()
    const a = restarted(s)
    const e = a.add({ ...line(1), rpc: 'tools/call', tool: 'ticket_reply', args: { body: 'x' } })
    expect(restarted(s).entries).toEqual([{ seq: 1, ...line(1), rpc: 'tools/call', tool: 'ticket_reply', args: { body: 'x' } }])
    e.status = 302
    e.location = 'https://example.com/back'
    a.save(e)
    expect(restarted(s).entries[0]).toMatchObject({ seq: 1, status: 302, location: 'https://example.com/back' })
  })

  test('a clear stays cleared after a restart, and the numbers never go back (failure 3)', () => {
    const s = new MemStorage()
    const a = restarted(s)
    for (let i = 1; i <= 3; i++) a.add(line(i))
    a.clear()
    const b = restarted(s)
    expect(b.entries).toEqual([])
    expect(b.seq).toBe(3)
    expect(b.add(line(4)).seq).toBe(4)
    expect(entryKeys(s)).toEqual([fixtureLogKey(4)])
  })

  test.each([
    ['another version', { v: FIXTURE_LOG_VERSION + 1, seq: 7 }],
    ['a negative number', { v: FIXTURE_LOG_VERSION, seq: -1 }],
    ['not a meta', 'garbage'],
  ])('a kept log from other code (%s) is dropped with its entries, never half restored (failure 4)', (_name, meta) => {
    const s = new MemStorage()
    s.kv.put(FIXTURE_LOG_META_KEY, meta)
    s.kv.put(fixtureLogKey(5), { seq: 5, host: 'old', shape: 'other' })
    const log = new WireLog()
    log.add(line(1))
    expect(bindFixtureLogStore(log, s)).toBe(false)
    expect(log.entries).toEqual([{ seq: 1, ...line(1) }])
    expect(s.kv.get(FIXTURE_LOG_META_KEY)).toEqual({ v: FIXTURE_LOG_VERSION, seq: 1 })
    expect(entryKeys(s)).toEqual([fixtureLogKey(1)])
    expect(bindFixtureLogStore(new WireLog(), s)).toBe(true)
  })

  test('past the cap the oldest entry leaves the storage too, and the restored log holds the newest cap (failure 5)', () => {
    const s = new MemStorage()
    const a = restarted(s, 3)
    for (let i = 1; i <= 7; i++) a.add(line(i))
    expect(a.entries.map(e => e.seq)).toEqual([5, 6, 7])
    expect(entryKeys(s)).toEqual([5, 6, 7].map(fixtureLogKey))
    const b = restarted(s, 3)
    expect(b.entries).toEqual(a.entries)
    expect(b.add(line(8)).seq).toBe(8)
  })

  test('an answer for an entry already past the cap is not written back', () => {
    const s = new MemStorage()
    const a = restarted(s, 2)
    const first = a.add(line(1))
    a.add(line(2))
    a.add(line(3))
    first.status = 200
    a.save(first)
    expect(entryKeys(s)).toEqual([2, 3].map(fixtureLogKey))
  })

  test('a write the DO lost shows as a gap in the numbers, so a reader with a mark fails loud (failure 6)', () => {
    const s = new MemStorage()
    const a = restarted(s)
    const mark = a.add(line(1)).seq
    s.lose = fixtureLogKey(2)
    a.add(line(2))
    s.lose = null
    a.add(line(3))
    const logged = restarted(s).entries.filter(e => e.seq > mark)
    // The spec's rule (e2e/api/any-tool-scripted.spec.ts): every number after the mark, in order, or the evidence is lost.
    expect(logged.some((e, i) => e.seq !== mark + 1 + i)).toBe(true)
  })

  // `answer` answers one request still open (any entry added since the last restart, in the log or already let go by a
  // clear or the cap: a late answer). A restart ends every open request (its isolate is gone).
  type Op = { k: 'add' } | { k: 'answer'; pick: number; status: number } | { k: 'clear' } | { k: 'restart' }
  const op: fc.Arbitrary<Op> = fc.oneof(
    { arbitrary: fc.constant({ k: 'add' as const }), weight: 5 },
    { arbitrary: fc.record({ pick: fc.nat(), status: fc.integer({ min: 100, max: 599 }) }).map(o => ({ k: 'answer' as const, ...o })), weight: 3 },
    { arbitrary: fc.constant({ k: 'clear' as const }), weight: 1 },
    { arbitrary: fc.constant({ k: 'restart' as const }), weight: 2 },
  )

  test.prop([fc.array(op, { maxLength: 60 }), fc.integer({ min: 1, max: 8 })])(
    'over any mix of adds, answers (late ones too), clears and restarts, the log is the one that never restarted (failure 7)',
    (ops, cap) => {
      const s = new MemStorage()
      const ref = new WireLog(cap)
      let live = restarted(s, cap)
      let open: [WireEntry, WireEntry][] = []
      let n = 0
      for (const o of ops) {
        if (o.k === 'add') {
          n++
          open.push([ref.add(line(n)), live.add(line(n))])
        } else if (o.k === 'answer') {
          if (open.length === 0) continue
          const [r, l] = open[o.pick % open.length]!
          r.status = l.status = o.status
          ref.save(r)
          live.save(l)
        } else if (o.k === 'clear') {
          ref.clear()
          live.clear()
        } else {
          live = restarted(s, cap)
          open = []
        }
        expect(live.entries).toEqual(ref.entries)
        expect(live.seq).toBe(ref.seq)
        expect(entryKeys(s).length).toBeLessThanOrEqual(cap)
      }
      expect(restarted(s, cap).entries).toEqual(ref.entries)
    },
  )

  test('a rebind of the same log after a lost write never gives a number out twice: the loss shows as a gap (review L1)', () => {
    const s = new MemStorage()
    const log = restarted(s)
    log.add(line(1))
    log.add(line(2))
    // The write of entry 2 lost, then a new DO instance in the same isolate binds the same log again.
    s.kv.delete(fixtureLogKey(2))
    bindFixtureLogStore(log, s)
    expect(log.entries.map(e => e.seq)).toEqual([1])
    expect(log.add(line(3)).seq).toBe(3)
    expect(wireEvidenceLost(log.entries, log.seq, 1)).toBe(true)
  })

  test('a late answer after a clear does not write its entry back (review L2, M1)', () => {
    const s = new MemStorage()
    const a = restarted(s)
    const open = a.add(line(1))
    a.add(line(2))
    a.clear()
    open.status = 200
    a.save(open)
    expect(entryKeys(s)).toEqual([])
    expect(restarted(s).entries).toEqual([])
    // And after new entries: an answer below the oldest one still in the log is not written either.
    const kept = a.add(line(3))
    a.save(open)
    expect(entryKeys(s)).toEqual([fixtureLogKey(kept.seq)])
  })

  test('unbound (a unit test with no DO), the log is the memory-only log it was', () => {
    const log = new WireLog()
    log.add(line(1))
    log.clear()
    expect(log.add(line(2)).seq).toBe(2)
    expect(log.entries).toEqual([{ seq: 2, ...line(2) }])
  })
})

// Through the seam (./index.ts), as the singleton DO runs it: requests to the fixtures, then a fresh module instance (a
// replaced isolate builds a fresh `mcpFixtures` and so a fresh WireLog) bound to the same storage.
describe('through the test seam', () => {
  const call = (seam: typeof import('./index'), id: number) =>
    seam.testUpstreamFetch(new Request(`https://${HOSTS.modern}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'notes_read', arguments: { id: `n${id}` } } }),
    }))

  test('a replaced isolate reads back the fixtures log with its numbers, and the next request carries on from them', async () => {
    const s = new MemStorage()
    vi.resetModules()
    const before = await import('./index')
    before.attachFakeStorage(s)
    for (const id of [1, 2]) await call(before, id)
    const seen = (before.mcpFixtures.state() as { log: WireEntry[] }).log
    expect(seen.map(e => [e.seq, e.tool, e.args, typeof e.status])).toEqual([[1, 'notes_read', { id: 'n1' }, 'number'], [2, 'notes_read', { id: 'n2' }, 'number']])

    vi.resetModules()
    const after = await import('./index')
    expect(after.mcpFixtures).not.toBe(before.mcpFixtures)
    expect((after.mcpFixtures.state() as { log: WireEntry[] }).log).toEqual([])
    after.attachFakeStorage(s)
    expect((after.mcpFixtures.state() as { log: WireEntry[] }).log).toEqual(seen)
    await call(after, 3)
    expect((after.mcpFixtures.state() as { log: WireEntry[] }).log.map(e => e.seq)).toEqual([1, 2, 3])

    // The hook's reset (the fixtures' `reset`) clears the kept log too, and the numbers still carry on.
    after.mcpFixtures.reset()
    vi.resetModules()
    const third = await import('./index')
    third.attachFakeStorage(s)
    expect((third.mcpFixtures.state() as { log: WireEntry[] }).log).toEqual([])
    await call(third, 4)
    expect((third.mcpFixtures.state() as { log: WireEntry[] }).log.map(e => e.seq)).toEqual([4])
  })
})

// The reader's rule (wire.ts wireEvidenceLost, which the any-tool spec applies to the hook's `state`): its mark is the
// log's last number (`state().logSeq`), never its highest entry, so a run that starts after a reset grades its evidence.
describe('the evidence rule a reader applies', () => {
  const modern = (fx: ReturnType<typeof createMcpFixtures>, id: number) =>
    fx.fetch(new Request(`https://${HOSTS.modern}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'notes_read', arguments: { id: `n${id}` } } }),
    }))
  type Read = { log: WireEntry[]; logSeq: number }

  test('a run that starts after a reset on a used log: its mark is the kept number, and nothing is lost (review High)', async () => {
    const fx = createMcpFixtures()
    for (const id of [1, 2, 3]) await modern(fx, id)
    fx.reset()
    const start = fx.state() as Read
    expect(start).toMatchObject({ log: [], logSeq: 3 })
    const mark = start.logSeq
    for (const id of [4, 5]) await modern(fx, id)
    const end = fx.state() as Read
    expect(end.log.map(e => e.seq)).toEqual([4, 5])
    expect(wireEvidenceLost(end.log, end.logSeq, mark)).toBe(false)
    // The old mark (the highest entry, 0 on the cleared log) would have called this lost.
    const oldMark = start.log.reduce((n, e) => Math.max(n, e.seq), 0)
    expect(wireEvidenceLost(end.log, end.logSeq, oldMark)).toBe(true)
  })

  test('a reset during the run is lost evidence, with or without a request after it', async () => {
    const fx = createMcpFixtures()
    const mark = (fx.state() as Read).logSeq
    await modern(fx, 1)
    fx.reset()
    let end = fx.state() as Read
    expect(end.log).toEqual([])
    expect(wireEvidenceLost(end.log, end.logSeq, mark)).toBe(true)
    await modern(fx, 2)
    end = fx.state() as Read
    expect(wireEvidenceLost(end.log, end.logSeq, mark)).toBe(true)
  })

  test.each([
    ['no request', [], 4, 4, false],
    ['every number after the mark', [3, 4, 5, 6], 6, 4, false],
    ['the log went back', [1], 1, 4, true],
    ['a number after the mark missing', [5, 7], 7, 4, true],
    ['the last number with no entry', [5], 6, 4, true],
    ['the first number with no entry', [6], 6, 4, true],
  ] as const)('%s', (_name, seqs, seqNow, mark, lost) => {
    expect(wireEvidenceLost(seqs.map(seq => ({ seq })), seqNow, mark)).toBe(lost)
  })
})
