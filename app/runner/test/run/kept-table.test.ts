// The root's table of kept session processes (src/server/kept.ts) on a fake clock and fake processes. Ways it could
// fail, written first: a kept process outlives `KEEP_IDLE_MS`, or ends before it; the table holds more than `KEEP_MAX`,
// or ends the newest rather than the oldest; a user is released while its process may still run; a start for the chat
// gets a process the rules refuse, or one that is dying already; a chat's next start allocates while its kept process is
// still being ended; a second park for a chat leaves the first running; a taken process is ended by later parks; one past
// its age waits on, keeping the chat from a session ahead, or its age ends it once a start has it.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { createKeptTable } from '../../src/server/kept.ts'
import type { SessionHandle } from '../../src/server/session-host.ts'
import { KEEP_IDLE_MS, KEEP_MAX, KEEP_MAX_AGE_MS } from '../../src/session/keep.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { runStart } from './support/root-client.ts'
import { fakeClock, fakeProcess } from './support/kept-fakes.ts'

/** Both switches on: a kept process and a spare may each be taken. */
const BOTH = { kept: true, spare: true }

/** The chat's next start, on the kept process's launch and checkpoint. */
const nextStart = (chatId: string) => ({ ...runStart({ chatId, resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }, keepSession: true }), runId: `next-${chatId}` }) as RunConfig

function table(opts: { max?: number; idleMs?: number } = {}) {
  const clock = fakeClock()
  const released: string[] = []
  const log: Record<string, unknown>[] = []
  const t = createKeptTable({ timers: clock.timers, log: (e) => log.push(e), release: async (chatId) => void released.push(chatId), ...opts })
  const settle = () => new Promise((r) => setImmediate(r))
  return { t, clock, released, log, settle }
}

describe('the kept table', () => {
  it('ends a kept process exactly KEEP_IDLE_MS (15 minutes) after it went idle, then releases its user', async () => {
    expect(KEEP_IDLE_MS).toBe(15 * 60_000)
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
    expect(KEEP_MAX).toBe(16)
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
    // The run id and token differ per start; the launch doesn't.
    expect(t.take(nextStart('a'), 11, true, BOTH)?.handle).toBe(p.handle)
    clock.advance(KEEP_IDLE_MS)
    expect(p.killed()).toBe(false)

    const q = fakeProcess('b', 20002)
    t.park(q)
    expect(t.take({ ...runStart({ chatId: 'b', resume: true, expect: { mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }, keepSession: true }) } as RunConfig, 11, true, BOTH)).toBeNull()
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

  test.prop([fc.integer({ min: 0, max: 40 }), fc.integer({ min: 0, max: 10 })])('at most `max` kept, whatever the parks: the ended are the oldest, each ended once', async (n, max) => {
    const { t, log, settle } = table({ max })
    const ps = Array.from({ length: n }, (_, i) => fakeProcess(`c${i}`, 21000 + i))
    for (const p of ps) t.park(p)
    await settle()
    const kept = Math.min(n, max)
    expect(t.size()).toBe(kept)
    expect(ps.map((p) => p.killed())).toEqual(ps.map((_, i) => i < n - kept))
    expect(log.filter((l) => l.why === 'full')).toHaveLength(n - kept)
  })

  it('30 chats parked on a table of 8: 8 kept (the newest), 22 ended `full`', async () => {
    const { t, log, released, settle } = table({ max: 8 })
    const ps = Array.from({ length: 30 }, (_, i) => fakeProcess(`c${i}`, 22000 + i))
    for (const p of ps) t.park(p)
    await settle()
    expect(t.size()).toBe(8)
    expect(log.filter((l) => l.why === 'full')).toHaveLength(22)
    expect(released.sort()).toEqual(ps.slice(0, 22).map((p) => p.chatId).sort())
  })

  it('a process that is dying already (it spoke, was killed or exited) is never taken: it is ended as `dead`', async () => {
    const { t, log } = table()
    const spoke = fakeProcess('a', 20001)
    t.park(spoke)
    // The host kills a kept process that speaks; it is still in the table until its exit is seen.
    ;(spoke.handle as unknown as { kill: () => void }).kill()
    expect(t.take(nextStart('a'), 11, true, BOTH)).toBeNull()
    await t.settled('a')
    expect(log.map((l) => l.why)).toEqual(['dead'])
  })

  it('a second park for the same chat ends the first; a taken process is untouched by the parks after it', async () => {
    const { t, log, released, settle } = table()
    const first = fakeProcess('a', 20001)
    const second = fakeProcess('a', 20001)
    t.park(first)
    t.park(second)
    await settle()
    expect([first.killed(), second.killed()]).toEqual([true, false])
    expect(log.map((l) => l.why)).toEqual(['replaced'])
    // Both ran as the same user, which the second still holds: the first is killed, the user not released.
    expect(released).toEqual([])
    expect(t.size()).toBe(1)
    // Chat a's process is taken (its next turn runs); 9 more parks fill and overflow the table.
    expect(t.take(nextStart('a'), 11, true, BOTH)?.handle).toBe(second.handle)
    const others = Array.from({ length: KEEP_MAX + 1 }, (_, i) => fakeProcess(`o${i}`, 23000 + i))
    for (const p of others) t.park(p)
    await settle()
    expect(second.killed()).toBe(false)
    expect(others[0]!.killed()).toBe(true)
  })

  it('a second park for the same chat on another user ends the first and releases its user', async () => {
    const { t, log, released } = table()
    const first = fakeProcess('a', 20001)
    const second = fakeProcess('a', 20002)
    t.park(first)
    t.park(second)
    await t.settled('a')
    expect([first.killed(), second.killed(), released, log.map((l) => l.why)]).toEqual([true, false, ['a'], ['replaced']])
  })

  it('a table of 0 keeps nothing and never hangs', async () => {
    const { t, log } = table({ max: 0 })
    const p = fakeProcess('a', 20001)
    t.park(p)
    await t.settled('a')
    expect([p.killed(), t.size(), log.map((l) => l.why)]).toEqual([true, 0, ['full']])
  })

  it(`a process ${KEEP_MAX_AGE_MS / 60_000} minutes from its first park is \`old\` for the next start`, async () => {
    const { t, clock, log } = table({ idleMs: 2 * KEEP_MAX_AGE_MS })
    const p = fakeProcess('a', 20001)
    t.park(p)
    clock.advance(KEEP_MAX_AGE_MS)
    expect(t.take(nextStart('a'), 11, true, BOTH)).toBeNull()
    await t.settled('a')
    expect(log.map((l) => l.why)).toEqual(['old'])
  })

  /** Chat `a`'s process, `age` old when its turn ends now. */
  function aged(age: number, over: Partial<ReturnType<typeof fakeProcess>> = {}) {
    const r = table()
    r.clock.advance(age)
    const p = fakeProcess('a', 20001)
    r.t.park({ ...p, ...over })
    return { ...r, p }
  }

  it('an idle process ends as `old` at its age limit, not a moment before, and the chat may then have a session ahead', async () => {
    const { t, clock, log, released, p } = aged(KEEP_MAX_AGE_MS - 600_000)
    clock.advance(600_000 - 1)
    expect([p.killed(), t.roomForSpare('a', undefined)]).toEqual([false, 'chat_busy'])
    clock.advance(1)
    expect(p.killed()).toBe(true)
    await t.settled('a')
    expect([released, log.map((l) => l.why), t.roomForSpare('a', undefined)]).toEqual([['a'], ['old'], null])
    // Nothing of it is left to end later.
    clock.advance(KEEP_IDLE_MS)
    expect(log).toHaveLength(1)
  })

  it('a start just before the age limit keeps its process, however long its turn runs; one in the same tick after it waits for the end', async () => {
    const before = aged(KEEP_MAX_AGE_MS - 1)
    expect(before.t.take(nextStart('a'), 11, true, BOTH)?.handle).toBe(before.p.handle)
    before.clock.advance(KEEP_MAX_AGE_MS)
    expect([before.p.killed(), before.log]).toEqual([false, []])

    let exit!: () => void
    const exited = new Promise<void>((r) => (exit = r))
    const after = aged(KEEP_MAX_AGE_MS - 1, { handle: { kill: () => {}, exited, alive: true } as unknown as SessionHandle })
    after.clock.advance(1)
    expect(after.t.take(nextStart('a'), 11, true, BOTH)).toBeNull()
    let free = false
    const settled = after.t.settled('a').then(() => (free = true))
    await after.settle()
    // Still exiting: its user isn't free, for this start or a session ahead.
    expect([free, after.released, after.t.roomForSpare('a', undefined)]).toEqual([false, [], 'chat_busy'])
    exit()
    await settled
    expect([after.released, after.log.map((l) => l.why)]).toEqual([['a'], ['old']])
  })
})
