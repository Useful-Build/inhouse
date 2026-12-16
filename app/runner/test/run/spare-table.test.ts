// Spares in the root's kept table (src/server/kept.ts, `SESSION_PRESTART`) on a fake clock and fake processes. Ways it
// could fail, written first: a spare outlives `SPARE_LIFE_MS` (or its user isn't released after); a third spare is
// added, or a spare ends or displaces a kept process to get in; a start on another launch, keep or a resume takes a
// spare; a spare is taken with its switch off; a chat holds a kept process and a spare at once; a spare's uid reads as a
// kept one (so the proxy's refusal would end it); a full table or the session pool ends a kept process while a spare
// could go instead; a resumed spare is taken by a first start, a resume with no message or one on another checkpoint, or
// it ends at a new chat's spare's 60 s rather than a kept process's idle wait.
import { describe, expect, it } from 'vitest'
import { createKeptTable } from '../../src/server/kept.ts'
import { KEEP_IDLE_MS, KEEP_MAX } from '../../src/session/keep.ts'
import { SPARE_LIFE_MS, SPARE_MAX } from '../../../shared/protocol/spare.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { runStart } from './support/root-client.ts'
import { fakeClock, fakeProcess, fakeSpare } from './support/kept-fakes.ts'

const BOTH = { kept: true, spare: true }
/** The chat's first start on the spare's launch (`fakeSpare` with the same `over`). */
const firstStart = (chatId: string, over: Record<string, unknown> = {}) => runStart({ chatId, ...over }) as RunConfig

function table(opts: { max?: number } = {}) {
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

  it('holds at most SPARE_MAX (2): a third is refused and nothing already there ends', () => {
    expect(SPARE_MAX).toBe(2)
    const { t } = table()
    const ss = ['a', 'b', 'c'].map((c, i) => fakeSpare(c, 30010 + i))
    expect(ss.map((s) => t.spareRoom(s.chatId))).toEqual([null, null, null])
    expect(ss.map((s) => t.addSpare(s))).toEqual([true, true, false])
    expect(t.spareRoom('d')).toBe('full')
    // Two being set up count as if here.
    expect(table().t.spareRoom('d', 2)).toBe('full')
    expect(ss.map((s) => s.killed())).toEqual([false, false, false])
    expect(t.spares()).toBe(2)
  })

  it('a full table of kept processes takes no spare, and no kept process ends for one', () => {
    const { t } = table()
    const ps = Array.from({ length: KEEP_MAX }, (_, i) => fakeProcess(`k${i}`, 30100 + i))
    for (const p of ps) t.park(p)
    expect(t.spareRoom('new')).toBe('full')
    expect(t.addSpare(fakeSpare('new', 30200))).toBe(false)
    expect(ps.some((p) => p.killed())).toBe(false)
    expect(t.size()).toBe(KEEP_MAX)
  })

  it('a chat holds one process: no spare beside its kept one, and a park on a chat holding a spare ends the spare', async () => {
    const { t, log } = table()
    const kept = fakeProcess('a', 30300)
    t.park(kept)
    expect(t.spareRoom('a')).toBe('chat_busy')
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

  it('the session pool and a full table end a spare before any kept process, even an older one', async () => {
    const { t, log } = table({ max: 3 })
    const k1 = fakeProcess('k1', 30800)
    t.park(k1)
    const s = fakeSpare('s', 30801)
    t.addSpare(s)
    expect(await t.dropOldest()).toBe(true)
    expect(s.killed()).toBe(true)
    expect(k1.killed()).toBe(false)
    const s2 = fakeSpare('s2', 30802)
    t.addSpare(s2)
    t.park(fakeProcess('k2', 30803))
    t.park(fakeProcess('k3', 30804))
    await t.settled('s2')
    expect(s2.killed()).toBe(true)
    expect(k1.killed()).toBe(false)
    expect(log.filter((l) => l.type === 'spare_session_ended').map((l) => l.why)).toEqual(['pool', 'full'])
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

  it("the oldest resumed spare can give its place: ended at once, its user released; a new chat's spare or a kept process never", async () => {
    const { t, released } = table()
    const resumedSpare = (chatId: string, uid: number) => {
      const s = fakeSpare(chatId, uid)
      return { ...s, spare: { ...s.spare, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } } }
    }
    const [n, a, b] = [fakeSpare('n', 30600), resumedSpare('a', 30601), resumedSpare('b', 30602)]
    t.addSpare(n)
    t.addSpare(a)
    expect(t.spareRoom('c')).toBe('full')
    expect(t.endOldestResumed('replaced')).toBe(true)
    expect(t.spareRoom('c')).toBeNull()
    await t.settled('a')
    expect([n.killed(), a.killed()]).toEqual([false, true])
    expect(released).toEqual(['a'])
    t.addSpare(b)
    expect(t.endOldestResumed('replaced')).toBe(true)
    // Only a new chat's spare left: nothing to give.
    expect(t.endOldestResumed('replaced')).toBe(false)
    const k = table()
    k.t.park(fakeProcess('k', 30610))
    expect(k.t.endOldestResumed('replaced')).toBe(false)
  })

  describe('a resumed spare (a started chat\'s, its session resumed from a checkpoint)', () => {
    const CP = { mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }
    const resumedSpare = (chatId: string, uid: number) => {
      const s = fakeSpare(chatId, uid)
      return { ...s, spare: { ...s.spare, expect: CP } }
    }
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
