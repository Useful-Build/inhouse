// Spares in the root's kept table (src/server/kept.ts, `SESSION_PRESTART`) on a fake clock and fake processes. Ways it
// could fail, written first: a spare outlives `SPARE_LIFE_MS` (or its user isn't released after); more than `SPARE_MAX`
// are held, or one person holds them all; a new task finds a full table and starts cold; a spare ends a process its chat's
// start is taking, or another new chat's spare; a start on another launch, keep or a resume takes a
// spare; a spare is taken with its switch off; a chat holds a kept process and a spare at once; a spare's uid reads as a
// kept one (so the proxy's refusal would end it); a full table or the session pool ends the spare of a person who is on
// the page now while a waiting process could go instead; a resumed spare is taken by a first start, a resume with no message or one on another checkpoint, or
// it ends at a new chat's spare's 60 s rather than a kept process's idle wait.
import { describe, expect, it } from 'vitest'
import { createKeptTable } from '../../src/server/kept.ts'
import { KEEP_FREE_BYTES, KEEP_IDLE_MS, KEEP_MAX, KEEP_MEMORY_CHECK_MS, KEEP_SESSION_BYTES } from '../../src/session/keep.ts'
import { SPARE_LIFE_MS, SPARE_MAX, SPARE_PER_PERSON } from '../../../shared/protocol/spare.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { runStart } from './support/root-client.ts'
import { fakeClock, fakeProcess, fakeSpare } from './support/kept-fakes.ts'

const BOTH = { kept: true, spare: true }
/** The chat's first start on the spare's launch (`fakeSpare` with the same `over`). */
const firstStart = (chatId: string, over: Record<string, unknown> = {}) => runStart({ chatId, ...over }) as RunConfig

const RESUMED = { mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }
function resumedSpare(chatId: string, uid: number) {
  const s = fakeSpare(chatId, uid)
  return { ...s, spare: { ...s.spare, expect: RESUMED } }
}

function table(opts: { max?: number; chatBusy?: (chatId: string) => boolean; freeBytes?: () => number | null } = {}) {
  const clock = fakeClock()
  const released: string[] = []
  const log: Record<string, unknown>[] = []
  const t = createKeptTable({ timers: clock.timers, log: (e) => log.push(e), release: async (chatId) => void released.push(chatId), ...opts })
  const settle = () => new Promise((r) => setImmediate(r))
  return { t, clock, released, log, settle }
}

describe('spares in the kept table', () => {
  it('an unused spare ends exactly SPARE_LIFE_MS (60 s) after it was added, and its user is released', async () => {
    expect(SPARE_LIFE_MS).toBe(60_000)
    const { t, clock, released, log, settle } = table()
    const s = fakeSpare('a', 30001)
    expect(t.addSpare(s)).toBe(true)
    clock.advance(SPARE_LIFE_MS - 1)
    await settle()
    expect(s.killed()).toBe(false)
    clock.advance(1)
    await t.settled('a')
    expect(s.killed()).toBe(true)
    expect(released).toEqual(['a'])
    expect(log).toContainEqual({ type: 'spare_session_ended', runId: 's_a', why: 'unused' })
    expect(t.size()).toBe(0)
  })

  it("holds at most SPARE_MAX (4) new chats' spares: a fifth is refused and nothing already there ends", () => {
    expect(SPARE_MAX).toBe(4)
    const { t } = table()
    const ss = ['a', 'b', 'c', 'd', 'e'].map((c, i) => ({ ...fakeSpare(c, 30010 + i), person: `m_${c}` }))
    expect(ss.map((s) => t.addSpare(s))).toEqual([true, true, true, true, false])
    expect(t.roomForSpare('f', 'm_f')).toBe('full')
    // Four being set up count as if here.
    expect(table().t.roomForSpare('f', 'm_f', ['m_a', 'm_b', 'm_c', 'm_d'])).toBe('full')
    expect(ss.map((s) => s.killed())).toEqual([false, false, false, false, false])
    expect(t.spares()).toBe(4)
  })

  it('one person holds at most SPARE_PER_PERSON (3) of them, those being set up counted: the last place is for somebody else', () => {
    expect(SPARE_PER_PERSON).toBe(3)
    const { t } = table()
    const mine = ['a', 'b'].map((c, i) => ({ ...fakeSpare(c, 30020 + i), person: 'm_1' }))
    for (const s of mine) expect(t.addSpare(s)).toBe(true)
    expect(t.roomForSpare('c', 'm_1', ['m_1'])).toBe('full')
    expect(t.addSpare({ ...fakeSpare('c', 30022), person: 'm_1' })).toBe(true)
    expect(t.addSpare({ ...fakeSpare('d', 30023), person: 'm_1' })).toBe(false)
    expect(t.addSpare({ ...fakeSpare('e', 30024), person: 'm_2' })).toBe(true)
    expect(mine.some((s) => s.killed())).toBe(false)
  })

  it('at their own cap a person\'s new task takes the place of their oldest resumed spare, never of somebody else\'s', async () => {
    const { t, log } = table()
    const other = { ...resumedSpare('o', 30030), person: 'm_2' }
    const mine = ['a', 'b', 'c'].map((c, i) => ({ ...resumedSpare(c, 30031 + i), person: 'm_1' }))
    for (const s of [other, ...mine]) expect(t.addSpare(s)).toBe(true)
    expect(t.addSpare({ ...fakeSpare('new', 30040), person: 'm_1' })).toBe(true)
    await t.settled('a')
    expect([other, ...mine].map((s) => s.killed())).toEqual([false, true, false, false])
    expect(log).toEqual([{ type: 'spare_session_ended', runId: 's_a', why: 'displaced' }])
  })

  it('a full table gives a new task the place of the kept process that has waited longest, ended as at its idle time', async () => {
    const { t, log, released } = table()
    const ps = Array.from({ length: KEEP_MAX }, (_, i) => fakeProcess(`k${i}`, 30100 + i))
    for (const p of ps) t.park(p)
    // The place is free from the ask on: the process it took is gone before the spare starts.
    expect(t.roomForSpare('new', undefined)).toBeNull()
    expect(t.size()).toBe(KEEP_MAX - 1)
    expect(t.addSpare(fakeSpare('new', 30200))).toBe(true)
    await t.settled('k0')
    expect(ps.map((p) => p.killed())).toEqual(ps.map((_, i) => i === 0))
    expect(released).toEqual(['k0'])
    expect(log).toEqual([{ type: 'kept_session_ended', runId: 'run-k0', why: 'displaced' }])
    expect(t.size()).toBe(KEEP_MAX)
  })

  it('a person opening many tasks ends their own waiting ones; somebody with one keeps it, however long it has waited', () => {
    const { t } = table()
    const one = { ...fakeProcess('one', 30210), person: 'm_2' }
    t.park(one)
    const many = Array.from({ length: KEEP_MAX - 1 }, (_, i) => ({ ...fakeProcess(`k${i}`, 30211 + i), person: 'm_1' }))
    for (const p of many) t.park(p)
    for (const c of ['n0', 'n1', 'n2']) expect(t.addSpare({ ...fakeSpare(c, 30230 + Number(c[1])), person: 'm_1' })).toBe(true)
    // The next person's task takes one of theirs too.
    expect(t.addSpare({ ...fakeSpare('x', 30240), person: 'm_3' })).toBe(true)
    expect(one.killed()).toBe(false)
    expect(many.map((p) => p.killed())).toEqual(many.map((_, i) => i < 4))
  })

  it("on a tie the asker's own goes, and with none of their own the one that has waited longest", () => {
    const people = Array.from({ length: KEEP_MAX }, (_, i) => ({ ...fakeProcess(`k${i}`, 30250 + i), person: `m_${i}` }))
    const own = table()
    for (const p of people) own.t.park(p)
    expect(own.t.roomForSpare('new', 'm_5')).toBeNull()
    expect(people.map((p) => p.killed())).toEqual(people.map((_, i) => i === 5))
    expect(own.t.addSpare({ ...fakeSpare('new', 30270), person: 'm_new' })).toBe(true)
    expect(own.t.roomForSpare('new2', 'm_new2')).toBeNull()
    expect(people.map((p) => p.killed())).toEqual(people.map((_, i) => i === 5 || i === 0))
  })

  it('a process its chat’s start is taking is never ended for a place: with nothing else waiting, the spare is refused', () => {
    const starting = new Set(['k0', 'k1'])
    const { t } = table({ max: 2, chatBusy: (c) => starting.has(c) })
    const ps = [fakeProcess('k0', 30280), fakeProcess('k1', 30281)]
    for (const p of ps) t.park(p)
    expect(t.roomForSpare('new', undefined)).toBe('full')
    starting.delete('k1')
    expect(t.roomForSpare('new', undefined)).toBeNull()
    expect(ps.map((p) => p.killed())).toEqual([false, true])
  })

  describe('with the container short of memory (`KEEP_FREE_BYTES`)', () => {
    it('no spare is added, and waiting processes end at the next check, as many as the shortfall asks, until it is free again', () => {
      let free: number | null = KEEP_FREE_BYTES
      const { t, clock, log } = table({ freeBytes: () => free })
      const ps = Array.from({ length: 5 }, (_, i) => fakeProcess(`k${i}`, 30290 + i))
      for (const p of ps) t.park(p)
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(ps.some((p) => p.killed())).toBe(false)
      free = KEEP_FREE_BYTES - KEEP_SESSION_BYTES - 1
      expect(t.roomForSpare('new', undefined)).toBe('full')
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(ps.map((p) => p.killed())).toEqual([true, true, false, false, false])
      free = KEEP_FREE_BYTES
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(t.size()).toBe(3)
      expect(t.roomForSpare('new', undefined)).toBeNull()
      expect(log.filter((l) => l.type === 'kept_session_ended').map((l) => l.why)).toEqual(['memory', 'memory'])
    })

    it('a read that throws is one that can’t be read: said once by its code, nothing ends, the timer goes on, and a spare is added', () => {
      let fails = true
      const { t, clock, log } = table({
        freeBytes: () => {
          if (fails) throw Object.assign(new Error('too many open files, /proc/meminfo'), { code: 'EMFILE' })
          return KEEP_FREE_BYTES - 1
        },
      })
      const s = fakeSpare('s', 30295)
      expect(t.addSpare(s)).toBe(true)
      const p = fakeProcess('k', 30296)
      t.park(p)
      expect(() => clock.advance(3 * KEEP_MEMORY_CHECK_MS)).not.toThrow()
      expect([s.killed(), p.killed()]).toEqual([false, false])
      expect(log).toEqual([{ type: 'kept_memory_unread', error: 'Error:EMFILE' }])
      // Read again: the watch never stopped.
      fails = false
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(p.killed()).toBe(true)
    })

    it('the runner’s stop ends the watch with the processes', async () => {
      const { t, clock } = table({ freeBytes: () => KEEP_FREE_BYTES })
      t.park(fakeProcess('k', 30299))
      expect(clock.set()).toBe(2)
      await t.dropAll()
      expect(clock.set()).toBe(0)
    })

    it('a new chat’s spare goes only when nothing else waits; where the memory can’t be read nothing ends, said once', () => {
      let free: number | null = null
      const { t, clock, log } = table({ freeBytes: () => free })
      const s = fakeSpare('s', 30297)
      t.addSpare(s)
      const p = fakeProcess('k', 30298)
      t.park(p)
      clock.advance(KEEP_MEMORY_CHECK_MS)
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(log).toEqual([{ type: 'kept_memory_unread' }])
      free = KEEP_FREE_BYTES - 1
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect([s.killed(), p.killed()]).toEqual([false, true])
      clock.advance(KEEP_MEMORY_CHECK_MS)
      expect(s.killed()).toBe(true)
    })
  })

  it('says why there was no room, by its cause alone: memory, the person’s cap, the container’s cap, every place taken', () => {
    let free = KEEP_FREE_BYTES
    const busy = new Set<string>()
    const { t, log } = table({ max: 4, freeBytes: () => free, chatBusy: (c) => busy.has(c) })
    const causes = () => log.splice(0).filter((l) => l.type === 'spare_refused_full')
    for (const [i, c] of ['a', 'b', 'c'].entries()) t.addSpare({ ...fakeSpare(c, 30400 + i), person: 'm_one' })
    expect(t.roomForSpare('d', 'm_one')).toBe('full')
    expect(causes()).toEqual([{ type: 'spare_refused_full', why: 'person' }])
    expect(t.roomForSpare('d', 'm_two', ['m_three'])).toBe('full')
    expect(causes()).toEqual([{ type: 'spare_refused_full', why: 'spares' }])
    free = KEEP_FREE_BYTES - 1
    expect(t.roomForSpare('d', 'm_two')).toBe('full')
    expect(causes()).toEqual([{ type: 'spare_refused_full', why: 'memory' }])
    const other = table({ max: 1, chatBusy: () => true })
    other.t.park(fakeProcess('k', 30410))
    expect(other.t.roomForSpare('d', 'm_two')).toBe('full')
    expect(other.log).toEqual([{ type: 'spare_refused_full', why: 'places' }])
  })

  it('a refusal ends nothing: with a spare’s place to give but every other one being taken, both stay', () => {
    const busy = new Set(['k'])
    const { t } = table({ max: 2, chatBusy: (c) => busy.has(c) })
    const kept = fakeProcess('k', 30420)
    const resumed = { ...resumedSpare('r', 30421), person: 'm_one' }
    t.park(kept)
    t.addSpare(resumed)
    // Three being set up beside it: the spare cap asks for its place, and the table for one more.
    expect(t.roomForSpare('d', 'm_two', ['m_a', 'm_b', 'm_c'])).toBe('full')
    expect([kept.killed(), resumed.killed()]).toEqual([false, false])
    // The other may go now: both places are given.
    busy.clear()
    expect(t.roomForSpare('d', 'm_two', ['m_a', 'm_b', 'm_c'])).toBeNull()
    expect([kept.killed(), resumed.killed()]).toEqual([true, true])
  })

  it('with nobody asking, processes from a Worker that doesn’t say whose they are win no tie: the longest waiting goes', async () => {
    const { t } = table()
    const named = { ...fakeProcess('a', 30430), person: 'm_one' }
    const unnamed = fakeProcess('b', 30431)
    t.park(named)
    t.park(unnamed)
    await t.dropOldest()
    expect([named.killed(), unnamed.killed()]).toEqual([true, false])
  })

  it('a chat holds one process: no spare beside its kept one, and a park on a chat holding a spare ends the spare', async () => {
    const { t, log } = table()
    const kept = fakeProcess('a', 30300)
    t.park(kept)
    expect(t.roomForSpare('a', undefined)).toBe('chat_busy')
    expect(t.addSpare(fakeSpare('a', 30301))).toBe(false)
    expect(t.size()).toBe(1)
    const spare = fakeSpare('b', 30302)
    t.addSpare(spare)
    t.park(fakeProcess('b', 30303))
    await t.settled('b')
    expect(spare.killed()).toBe(true)
    expect(log).toContainEqual({ type: 'spare_session_ended', runId: 's_b', why: 'replaced' })
    expect(t.size()).toBe(2)
    expect(t.spares()).toBe(0)
  })

  it('the first start on the same launch and keep takes the spare, out of the table and its timer', async () => {
    const { t, clock, settle } = table()
    const s = fakeSpare('a', 30400)
    t.addSpare(s)
    expect(t.take(firstStart('a'), 11, false, BOTH)?.handle).toBe(s.handle)
    expect(t.size()).toBe(0)
    clock.advance(SPARE_LIFE_MS)
    await settle()
    expect(s.killed()).toBe(false)
  })

  it('asked for again on the same launch and keep, an unused spare gets a fresh SPARE_LIFE_MS; anything else changes nothing', async () => {
    const { t, clock, settle } = table()
    const s = fakeSpare('a', 30450)
    t.addSpare(s)
    clock.advance(SPARE_LIFE_MS - 1)
    for (const other of [{ ...s.spare, keep: true }, { ...fakeSpare('a', 0, { model: 'claude-other' }).spare }]) expect(t.refreshSpare('a', other)).toBeNull()
    expect(t.refreshSpare('b', s.spare)).toBeNull()
    expect(t.refreshSpare('a', s.spare)).toBe('s_a')
    clock.advance(SPARE_LIFE_MS - 1)
    await settle()
    expect(s.killed()).toBe(false)
    clock.advance(1)
    await t.settled('a')
    expect(s.killed()).toBe(true)
    // A kept process is never a spare to refresh.
    t.park(fakeProcess('k', 30451))
    expect(t.refreshSpare('k', s.spare)).toBeNull()
  })

  it.each([61, 90, 180, 300])('a first message written for %i s finds its spare when its page asked every 35 s, and none when it asked once', (seconds) => {
    for (const again of [true, false]) {
      const { t, clock } = table()
      const s = fakeSpare('a', 30460)
      t.addSpare(s)
      for (let at = 1; at <= seconds; at++) {
        clock.advance(1_000)
        if (again && at % 35 === 0 && at < seconds) expect(t.refreshSpare('a', s.spare)).toBe('s_a')
      }
      expect(t.take(firstStart('a'), 11, false, BOTH)?.runId).toBe(again ? 's_a' : undefined)
    }
  })

  it.each([
    ['another model', firstStart('a', { model: 'claude-other' }), 11, false, 'another launch'],
    ['another system prompt', firstStart('a', { systemPrompt: 'other' }), 11, false, 'another launch'],
    ['another session id', firstStart('a', { sessionId: 'aaaaaaaa-2a8c-4f4e-9d36-0c1c7f6b2a11' }), 11, false, 'another launch'],
    ['another protocol', firstStart('a'), 10, false, 'another launch'],
    ['another keep', firstStart('a'), 11, true, 'another keep'],
    ['a resume', firstStart('a', { resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } }), 11, false, 'not a first run'],
    ['a deferred call’s "" resume', firstStart('a', { prompt: '' }), 11, false, 'not a first run'],
  ] as const)('a start with %s never takes the spare: it is ended and its user released', async (_what, start, protocol, keep, why) => {
    const { t, released, log } = table()
    const s = fakeSpare('a', 30500)
    t.addSpare(s)
    expect(t.take(start, protocol, keep, BOTH)).toBeNull()
    await t.settled('a')
    expect(s.killed()).toBe(true)
    expect(released).toEqual(['a'])
    expect(log).toContainEqual({ type: 'spare_session_ended', runId: 's_a', why })
  })

  it('with its switch off a spare is never taken, but ended; a kept process likewise with its own off', async () => {
    const { t, released } = table()
    const s = fakeSpare('a', 30600)
    t.addSpare(s)
    expect(t.take(firstStart('a'), 11, false, { kept: true, spare: false })).toBeNull()
    await t.settled('a')
    expect(s.killed()).toBe(true)
    expect(released).toEqual(['a'])
  })

  it("a spare's uid is not a kept one's: the proxy's refusal (`dropUid`) leaves it running", async () => {
    const { t, settle } = table()
    const s = fakeSpare('a', 30700)
    t.addSpare(s)
    expect(t.spareUid(30700)).toBe(true)
    expect(t.hasUid(30700)).toBe(false)
    t.dropUid(30700, 'called while idle')
    await settle()
    expect(s.killed()).toBe(false)
    expect(t.size()).toBe(1)
  })

  it("the session pool and a full table end a new chat's spare only when nothing else waits, even an older one", async () => {
    const { t, log } = table({ max: 2 })
    const s = fakeSpare('s', 30801)
    t.addSpare(s)
    const [k1, k2] = [fakeProcess('k1', 30800), fakeProcess('k2', 30803)]
    t.park(k1)
    t.park(k2)
    expect([s.killed(), k1.killed(), k2.killed()]).toEqual([false, true, false])
    expect(await t.dropOldest()).toBe(true)
    expect([s.killed(), k2.killed()]).toEqual([false, true])
    expect(await t.dropOldest()).toBe(true)
    expect(s.killed()).toBe(true)
    expect(await t.dropOldest()).toBe(false)
    expect(log.map((l) => [l.runId, l.why])).toEqual([['run-k1', 'full'], ['run-k2', 'pool'], ['s_s', 'pool']])
  })

  it('a spare that exits on its own is gone, its user released; a dead one is never taken', async () => {
    const { t, released } = table()
    const s = fakeSpare('a', 30900)
    t.addSpare(s)
    s.exit()
    await t.settled('a')
    await new Promise((r) => setImmediate(r))
    expect(t.size()).toBe(0)
    expect(released).toEqual(['a'])
    expect(t.take(firstStart('a'), 11, false, BOTH)).toBeNull()
  })

  it("with every spare's place held, the oldest resumed one gives its own: ended at once, its user released; a new chat's spare or a kept process never", async () => {
    const { t, released } = table()
    const k = fakeProcess('k', 30610)
    t.park(k)
    const news = ['n0', 'n1'].map((c, i) => fakeSpare(c, 30600 + i))
    const [a, b] = [resumedSpare('a', 30603), resumedSpare('b', 30604)]
    for (const s of [news[0]!, a, b, news[1]!]) expect(t.addSpare(s)).toBe(true)
    expect(t.addSpare(fakeSpare('c', 30605))).toBe(true)
    await t.settled('a')
    expect(released).toEqual(['a'])
    expect(t.addSpare(fakeSpare('d', 30606))).toBe(true)
    // Only new chats' spares left: nothing to give.
    expect(t.addSpare(fakeSpare('e', 30607))).toBe(false)
    expect([...news, a, b, k].map((p) => p.killed())).toEqual([false, false, true, true, false])
  })

  describe('a resumed spare (a started chat\'s, its session resumed from a checkpoint)', () => {
    const CP = RESUMED
    const resume = (chatId: string, expect: typeof CP, prompt = 'next') => runStart({ chatId, resume: true, expect, prompt }) as RunConfig

    it.each<[string, (chatId: string) => RunConfig]>([
      ["the chat's first start", (c) => firstStart(c)],
      ['a resume on another checkpoint', (c) => resume(c, { ...CP, mainEntries: 6, lastUuid: 'u6', lastUuidIndex: 5 })],
      ["a deferred call's resume (no message)", (c) => resume(c, CP, '')],
    ])('is never taken by %s: it is ended and the run starts fresh', async (_what, start) => {
      const { t } = table()
      const s = resumedSpare('a', 30500)
      t.addSpare(s)
      expect(t.take(start('a'), 11, false, BOTH)).toBeNull()
      await t.settled('a')
      expect(s.killed()).toBe(true)
    })

    it('a resume with a message on its very checkpoint takes it', () => {
      const { t } = table()
      const s = resumedSpare('a', 30510)
      t.addSpare(s)
      expect(t.take(resume('a', { ...CP }), 11, false, BOTH)?.handle).toBe(s.handle)
    })

    it("waits as long as a kept process would (KEEP_IDLE_MS), not a new chat's 60 s", async () => {
      const { t, clock, settle } = table()
      const s = resumedSpare('a', 30520)
      t.addSpare(s)
      clock.advance(KEEP_IDLE_MS - 1)
      await settle()
      expect(s.killed()).toBe(false)
      clock.advance(1)
      await t.settled('a')
      expect(s.killed()).toBe(true)
    })

    it('asked for again only on its own checkpoint does it live on', () => {
      const { t } = table()
      const s = resumedSpare('a', 30530)
      t.addSpare(s)
      expect(t.refreshSpare('a', { ...s.spare, expect: { ...CP, mainEntries: 6, lastUuid: 'u6', lastUuidIndex: 5 } })).toBeNull()
      expect(t.refreshSpare('a', { launch: s.spare.launch, keep: false })).toBeNull()
      expect(t.refreshSpare('a', { ...s.spare })).toBe('s_a')
    })
  })
})
