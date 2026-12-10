// The root's table of kept session processes (src/server/kept.ts) on a fake clock and fake processes. Ways it could
// fail, written first: a kept process outlives `KEEP_IDLE_MS`, or ends before it; the table holds more than `KEEP_MAX`,
// or ends the newest rather than the oldest; a user is released while its process may still run; a start for the chat
// gets a process the rules refuse; a chat's next start allocates while its kept process is still being ended.
import { describe, expect, it } from 'vitest'
import { createKeptTable, type KeptProcess } from '../../src/server/kept.ts'
import type { SessionHandle } from '../../src/server/session-host.ts'
import { KEEP_IDLE_MS, KEEP_MAX, launchKey } from '../../src/session/keep.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { runStart } from './support/root-client.ts'

function fakeClock() {
  let now = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let id = 0
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => (timers.set(++id, { at: now + ms, fn }), id),
      clearTimeout: (h: unknown) => void timers.delete(h as number),
      now: () => now,
    },
    advance(ms: number) {
      now += ms
      for (const [k, t] of [...timers].sort(([, a], [, b]) => a.at - b.at)) {
        if (t.at > now) continue
        timers.delete(k)
        t.fn()
      }
    },
  }
}

function fakeProcess(chatId: string, uid: number): KeptProcess & { killed: () => boolean; exit: () => void } {
  let exit!: () => void
  const exited = new Promise<void>((r) => (exit = r))
  let killed = false
  const handle = { kill: () => ((killed = true), exit()), exited } as unknown as SessionHandle
  const config = runStart({ chatId, resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } })
  return {
    chatId,
    runId: `run-${chatId}`,
    user: { uid, gid: 1, user: 'tester', home: '/w', workDir: '/w' },
    handle,
    state: { sessionId: config.sessionId, launch: launchKey(config as RunConfig, 11), checkpoint: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }, spentUsd: 0.1, capUsd: 5 },
    killed: () => killed,
    exit,
  }
}

function table() {
  const clock = fakeClock()
  const released: string[] = []
  const log: Record<string, unknown>[] = []
  const t = createKeptTable({ timers: clock.timers, log: (e) => log.push(e), release: async (chatId) => void released.push(chatId) })
  const settle = () => new Promise((r) => setImmediate(r))
  return { t, clock, released, log, settle }
}

describe('the kept table', () => {
  it('ends a kept process exactly KEEP_IDLE_MS (5 minutes) after it went idle, then releases its user', async () => {
    expect(KEEP_IDLE_MS).toBe(5 * 60_000)
    const { t, clock, released, settle } = table()
    const p = fakeProcess('a', 20001)
    t.park(p)
    clock.advance(KEEP_IDLE_MS - 1)
    await settle()
    expect(p.killed()).toBe(false)
    expect(t.size()).toBe(1)
    clock.advance(1)
    await t.settled('a')
    expect(p.killed()).toBe(true)
    expect(released).toEqual(['a'])
    expect(t.size()).toBe(0)
  })

  it('holds at most KEEP_MAX, ending the oldest first', async () => {
    expect(KEEP_MAX).toBe(8)
    const { t, log, settle } = table()
    const ps = Array.from({ length: KEEP_MAX + 3 }, (_, i) => fakeProcess(`c${i}`, 20100 + i))
    for (const p of ps) t.park(p)
    await settle()
    expect(t.size()).toBe(KEEP_MAX)
    expect(ps.map((p) => p.killed())).toEqual([...Array(3).fill(true), ...Array(KEEP_MAX).fill(false)])
    expect(log.map((l) => l.why)).toEqual(['full', 'full', 'full'])
  })

  it('a taken process leaves the table and its idle timer; a refused one is ended, and the chat waits for it', async () => {
    const { t, clock, released } = table()
    const p = fakeProcess('a', 20001)
    t.park(p)
    const same = { ...runStart({ chatId: 'a', resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } }) } as RunConfig
    // The run id and token differ per start; the launch doesn't.
    expect(t.take({ ...same, runId: 'next' }, 11)?.handle).toBe(p.handle)
    clock.advance(KEEP_IDLE_MS)
    expect(p.killed()).toBe(false)

    const q = fakeProcess('b', 20002)
    t.park(q)
    expect(t.take({ ...runStart({ chatId: 'b', resume: true, expect: { mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 } }) } as RunConfig, 11)).toBeNull()
    expect(q.killed()).toBe(true)
    await t.settled('b')
    expect(released).toEqual(['b'])
  })

  it('a user is released only once its process has exited', async () => {
    const { t, released, settle } = table()
    const p = fakeProcess('a', 20001)
    // A process that takes its time to die after the kill.
    let exit!: () => void
    const slow = new Promise<void>((r) => (exit = r))
    t.park({ ...p, handle: { kill: () => {}, exited: slow } as unknown as SessionHandle })
    t.dropUid(20001, 'called while idle')
    await settle()
    expect(released).toEqual([])
    exit()
    await t.settled('a')
    expect(released).toEqual(['a'])
  })

  it('a process that exits on its own leaves the table; dropAll ends the rest', async () => {
    const { t, released, log } = table()
    const a = fakeProcess('a', 20001)
    const b = fakeProcess('b', 20002)
    t.park(a)
    t.park(b)
    a.exit()
    await t.settled('a')
    await new Promise((r) => setImmediate(r))
    expect(t.hasUid(20001)).toBe(false)
    await t.dropAll()
    expect(released.sort()).toEqual(['a', 'b'])
    expect(log.map((l) => l.why).sort()).toEqual(['exited', 'stop'])
  })
})
