// The poll counter (Stage 1 M5-P1b, N59): 150 proactive scripts a UTC day, every attempt counted once, inside the brand's 300.
// On the Node project, over the SignIn core's real counters (the in-memory store, a pinned clock) and code_run through the
// registry with a stand-in sandbox. Ways it can go wrong, written first (N72's P1b plants among them):
//  1. the 151st attempt of a UTC day runs, or a poll escapes the 300 (chat loses its room), or chat's scripts eat the 150;
//  2. a retry or replay of one attempt is counted twice (or a new attempt is taken for a replay and not counted);
//  3. the two counts move apart: a poll the 300 refuses still spends one of the 150, or one the 150 refuses spends one of
//     the 300 (two bumps instead of one transaction);
//  4. concurrent attempts slip past the guard (a read and a write with an await between them);
//  5. the day is the runtime's local day, not the UTC day.
// The expected counts come from the model below (N59's numbers), never from the code under test.
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { afterEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../index/contract'
import { ok } from '../index/errors'
import { connectors } from '../connectors/index'
import { buildRegistry, callReadyTool, type ReadyGatewayDeps } from '../registry/registry'
import { restrictedDeps, unattendedGate } from '../registry/unattended'
import { harness, type Harness } from '../signin/testing/kit'
import { DAY_CAP, DAY_CAP_MESSAGE, POLL_DAY_CAP, POLL_DAY_CAP_MESSAGE, RUN_CAP, RUN_CAP_MESSAGE, RUN_CAP_TTL_MS } from './caps'
import { pollJob } from './poll'
import { utcDay } from './route'
import type { CodeMode } from './types'

const HOUR = 60 * 60_000
/** 2026-11-21 21:00 UTC: three hours before the UTC day turns. */
const START = Date.UTC(2026, 10, 21, 21, 0, 0)
const checkId = (i: number) => `wc_${String(i).padStart(22, 'C')}`
const pollScope = (check: number, attempt: string): CallerScope => ({ kind: 'server', job: pollJob(checkId(check)), requestId: attempt })
const chatScope = (runId: string): CallerScope => ({ kind: 'run', runId, principalId: 'p-1', requestId: 'r-1' })

type World = { h: Harness; runs: number; plain: ReadyGatewayDeps; gated: ReadyGatewayDeps }

function world(clockMs = START): World {
  const h = harness({ clock: { ms: clockMs } })
  const w = { h, runs: 0 } as World
  const codemode: CodeMode = {
    bumpCounter: (k, l, t) => h.core.bumpCounter(k, l, t),
    bumpCounters: req => h.core.bumpCounters(req),
    run: async () => {
      w.runs++
      return { outcome: 'ok', result: { complete: true, items: [] }, calls: 0, bytes: 0, ms: 1, carried: [] }
    },
  }
  w.plain = {
    registry: buildRegistry(connectors),
    isConfigured: () => true,
    shopifyFor: () => ({ graphql: async () => ok({ data: null }) }),
    nowMs: () => h.clock.ms,
    isReady: async () => ({ ready: true, policies: [] }),
    mcpFor: () => ({ call: async () => ok({ content: [] }) }),
    codemode,
  }
  w.gated = restrictedDeps(w.plain, unattendedGate({ slackChannels: [], tools: ['inventory_levels_get'] }, async () => ok({ id: 'x', name: 'x', isMember: true, shared: false, archived: false, private: false })))
  return w
}
const pollRun = (w: World, check: number, attempt: string) => callReadyTool(w.gated, pollScope(check, attempt), 'code_run', { code: 'return { complete: true, items: [] }' })
const chatRun = (w: World, runId: string) => callReadyTool(w.plain, chatScope(runId), 'code_run', { code: 'return 1' })
const count = (w: World, key: string): number => w.h.store.get<{ count: number }>(`cm:${key}`)?.count ?? 0
const today = (w: World) => utcDay(w.h.clock.ms).key

/** What a call answered: `ok`, or the cap message it carried. */
function outcome(r: HubResult<unknown>): string {
  if (r.ok) return 'ok'
  for (const m of [POLL_DAY_CAP_MESSAGE, DAY_CAP_MESSAGE, RUN_CAP_MESSAGE]) if (r.error.message.includes(m)) return m
  return `error:${r.error.code}`
}

// ---------- the model ----------

type Op = { kind: 'chat' } | { kind: 'poll'; check: number; attempt: number } | { kind: 'jump'; ms: number }

/** N59 written out: the run cap (50 an hour from its first script), the day's 300, the polls' 150, once per attempt. */
class Model {
  runs = 0
  #days = new Map<string, { all: number; polls: number; attempts: Set<string> }>()
  #runCaps = new Map<string, { count: number; expiresAtMs: number }>()
  nowMs: number
  constructor(nowMs: number) {
    this.nowMs = nowMs
  }
  #day() {
    const key = new Date(this.nowMs).toISOString().slice(0, 10)
    let d = this.#days.get(key)
    if (!d) this.#days.set(key, (d = { all: 0, polls: 0, attempts: new Set() }))
    return d
  }
  #runCap(key: string): boolean {
    const found = this.#runCaps.get(key)
    const live = found && this.nowMs < found.expiresAtMs ? found : { count: 0, expiresAtMs: this.nowMs + RUN_CAP_TTL_MS }
    if (live.count >= RUN_CAP) return false
    this.#runCaps.set(key, { count: live.count + 1, expiresAtMs: live.expiresAtMs })
    return true
  }
  chat(): string {
    // Every chat script is a fresh run here, so only the day can refuse it.
    const d = this.#day()
    if (d.all >= DAY_CAP) return DAY_CAP_MESSAGE
    d.all++
    this.runs++
    return 'ok'
  }
  poll(check: number, attempt: number): string {
    if (!this.#runCap(`check:${check}`)) return RUN_CAP_MESSAGE
    const d = this.#day()
    const id = `${check}:${attempt}`
    if (d.attempts.has(id)) {
      this.runs++
      return 'ok'
    }
    if (d.polls >= POLL_DAY_CAP) return POLL_DAY_CAP_MESSAGE
    if (d.all >= DAY_CAP) return DAY_CAP_MESSAGE
    d.polls++
    d.all++
    d.attempts.add(id)
    this.runs++
    return 'ok'
  }
  counts(): { all: number; polls: number } {
    const d = this.#day()
    return { all: d.all, polls: d.polls }
  }
}

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 5, arbitrary: fc.constant({ kind: 'chat' } as const) },
  // A few checks and a small attempt space, so replays happen often and run caps are reached sometimes.
  { weight: 6, arbitrary: fc.record({ kind: fc.constant('poll' as const), check: fc.integer({ min: 0, max: 5 }), attempt: fc.integer({ min: 0, max: 60 }) }) },
  // Rarely: time moves (past the run caps' hour, or across the UTC midnight).
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('jump' as const), ms: fc.constantFrom(1_000, 30 * 60_000, HOUR + 1, 2 * HOUR) }) },
)

describe('the counter over random mixes of chat scripts, poll attempts, replays and time', () => {
  test.prop([fc.array(opArb, { minLength: 150, maxLength: 520 })], { numRuns: 40 })(
    'each answer, the scripts run and the day\'s two counts are what N59 says',
    async ops => {
      const w = world()
      const m = new Model(START)
      let chats = 0
      for (const [i, op] of ops.entries()) {
        if (op.kind === 'jump') {
          w.h.clock.ms += op.ms
          m.nowMs += op.ms
          continue
        }
        const got = op.kind === 'chat' ? outcome(await chatRun(w, `run-${chats++}`)) : outcome(await pollRun(w, op.check, `poll-${op.attempt}`))
        const want = op.kind === 'chat' ? m.chat() : m.poll(op.check, op.attempt)
        expect(got, `op ${i}: ${JSON.stringify(op)}`).toBe(want)
      }
      expect(w.runs).toBe(m.runs)
      const c = m.counts()
      expect(count(w, `day:${today(w)}`)).toBe(c.all)
      expect(count(w, `pday:${today(w)}`)).toBe(c.polls)
      expect(c.polls).toBeLessThanOrEqual(POLL_DAY_CAP)
      expect(c.all).toBeLessThanOrEqual(DAY_CAP)
    },
  )
})

describe('the 150 and the 300', () => {
  it(`the ${POLL_DAY_CAP}th attempt runs, the ${POLL_DAY_CAP + 1}st is refused with its message and loads nothing; chat keeps the rest of the 300`, async () => {
    const w = world()
    // Four checks, so no check's run cap (50 an hour) is reached first.
    for (let i = 0; i < POLL_DAY_CAP; i++) expect((await pollRun(w, i % 4, `poll-${i}`)).ok, `attempt ${i + 1}`).toBe(true)
    expect(w.runs).toBe(POLL_DAY_CAP)
    const refused = await pollRun(w, 1, 'poll-151')
    expect(refused).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 3 * HOUR } })
    expect(outcome(refused)).toBe(POLL_DAY_CAP_MESSAGE)
    expect(w.runs).toBe(POLL_DAY_CAP)
    // Chat still has DAY_CAP - POLL_DAY_CAP scripts today, and no more.
    for (let i = 0; i < DAY_CAP - POLL_DAY_CAP; i++) expect((await chatRun(w, `run-${i}`)).ok, `chat ${i + 1}`).toBe(true)
    expect(outcome(await chatRun(w, 'run-last'))).toBe(DAY_CAP_MESSAGE)
    expect(count(w, `day:${today(w)}`)).toBe(DAY_CAP)
    expect(count(w, `pday:${today(w)}`)).toBe(POLL_DAY_CAP)
  })

  it('a poll the 300 refuses spends none of the 150 (both counts move together)', async () => {
    const w = world()
    for (let i = 0; i < DAY_CAP; i++) expect((await chatRun(w, `run-${i}`)).ok).toBe(true)
    for (let i = 0; i < 5; i++) expect(outcome(await pollRun(w, 0, `poll-${i}`))).toBe(DAY_CAP_MESSAGE)
    expect(count(w, `pday:${today(w)}`)).toBe(0)
    expect(count(w, `day:${today(w)}`)).toBe(DAY_CAP)
    // No attempt was marked: once the day turns, each is a new attempt and counted.
    w.h.clock.ms = utcDay(w.h.clock.ms).endsAtMs
    expect((await pollRun(w, 0, 'poll-0')).ok).toBe(true)
    expect(count(w, `pday:${today(w)}`)).toBe(1)
  })

  it('a poll the 150 refuses spends none of the 300', async () => {
    const w = world()
    for (let i = 0; i < POLL_DAY_CAP; i++) await pollRun(w, i % 4, `poll-${i}`)
    for (let i = 0; i < 20; i++) expect(outcome(await pollRun(w, 4, `poll-extra-${i}`))).toBe(POLL_DAY_CAP_MESSAGE)
    expect(count(w, `day:${today(w)}`)).toBe(POLL_DAY_CAP)
    let chats = 0
    while ((await chatRun(w, `run-${chats}`)).ok) chats++
    expect(chats).toBe(DAY_CAP - POLL_DAY_CAP)
  })
})

describe('once per attempt', () => {
  it('a retry of an attempt runs again without counting again; a new attempt counts', async () => {
    const w = world()
    for (let i = 0; i < 4; i++) expect((await pollRun(w, 0, 'poll-1')).ok).toBe(true)
    expect(w.runs).toBe(4)
    expect(count(w, `pday:${today(w)}`)).toBe(1)
    expect(count(w, `day:${today(w)}`)).toBe(1)
    await pollRun(w, 0, 'poll-2')
    // The same attempt name on another check is another attempt.
    await pollRun(w, 1, 'poll-1')
    expect(count(w, `pday:${today(w)}`)).toBe(3)
  })

  it('a replay of an attempt counted before runs even once the 150 is full', async () => {
    const w = world()
    for (let i = 0; i < POLL_DAY_CAP; i++) await pollRun(w, i % 4, `poll-${i}`)
    expect((await pollRun(w, 0, 'poll-0')).ok).toBe(true)
    expect(outcome(await pollRun(w, 0, 'poll-new'))).toBe(POLL_DAY_CAP_MESSAGE)
    expect(count(w, `pday:${today(w)}`)).toBe(POLL_DAY_CAP)
  })

  it('an attempt is counted on the UTC day it was made; the same attempt on the next UTC day is that day\'s', async () => {
    const w = world(Date.UTC(2026, 10, 21, 23, 59, 59, 999))
    const day1 = today(w)
    await pollRun(w, 0, 'poll-1')
    await pollRun(w, 0, 'poll-1')
    w.h.clock.ms = Date.UTC(2026, 10, 22)
    const day2 = today(w)
    await pollRun(w, 0, 'poll-1')
    await pollRun(w, 0, 'poll-1')
    expect([count(w, `pday:${day1}`), count(w, `pday:${day2}`)]).toEqual([1, 1])
    expect(day1).toBe('2026-11-21')
    expect(day2).toBe('2026-11-22')
  })
})

describe('races reach the guard', () => {
  it('160 attempts at once across checks: exactly 150 run and are counted', async () => {
    const w = world()
    const answers = await Promise.all(Array.from({ length: POLL_DAY_CAP + 10 }, (_, i) => pollRun(w, i % 4, `poll-${i}`)))
    expect(answers.filter(a => a.ok)).toHaveLength(POLL_DAY_CAP)
    expect(answers.filter(a => !a.ok).map(outcome)).toEqual(Array(10).fill(POLL_DAY_CAP_MESSAGE))
    expect(w.runs).toBe(POLL_DAY_CAP)
    expect(count(w, `pday:${today(w)}`)).toBe(POLL_DAY_CAP)
  })

  it('one attempt sent 8 times at once is counted once and runs 8 times', async () => {
    const w = world()
    const answers = await Promise.all(Array.from({ length: 8 }, () => pollRun(w, 2, 'poll-same')))
    expect(answers.every(a => a.ok)).toBe(true)
    expect(count(w, `pday:${today(w)}`)).toBe(1)
    expect(w.runs).toBe(8)
  })

  test.prop([fc.integer({ min: 0, max: 260 }), fc.integer({ min: 0, max: 260 })], { numRuns: 25 })(
    'chat scripts and polls at once: at most 300 run, at most 150 of them polls, and chat gets every slot polls leave',
    async (chats, polls) => {
      const w = world()
      const all = await Promise.all([
        ...Array.from({ length: chats }, (_, i) => chatRun(w, `run-${i}`).then(r => ({ kind: 'chat', ok: r.ok }))),
        ...Array.from({ length: polls }, (_, i) => pollRun(w, i % 6, `poll-${i}`).then(r => ({ kind: 'poll', ok: r.ok }))),
      ])
      const ranPolls = all.filter(a => a.kind === 'poll' && a.ok).length
      const ranChats = all.filter(a => a.kind === 'chat' && a.ok).length
      expect(ranPolls).toBeLessThanOrEqual(POLL_DAY_CAP)
      expect(ranPolls + ranChats).toBeLessThanOrEqual(DAY_CAP)
      expect(w.runs).toBe(ranPolls + ranChats)
      // Nothing is refused while there's room: whatever kind was refused, its own bound was reached.
      if (ranChats < chats) expect(ranPolls + ranChats).toBe(DAY_CAP)
      if (ranPolls < polls) expect(ranPolls === POLL_DAY_CAP || ranPolls + ranChats === DAY_CAP).toBe(true)
      expect(count(w, `day:${today(w)}`)).toBe(ranPolls + ranChats)
      expect(count(w, `pday:${today(w)}`)).toBe(ranPolls)
    },
  )

  it('the core: 200 bumps at once with distinct marks, exactly 150 counted; 6 bumps of one mark, one counted', async () => {
    const h = harness()
    const bump = (once: string) => h.core.bumpCounters({ once, counters: [{ key: 'p', limit: 150 }, { key: 'd', limit: 300 }], ttlMs: HOUR })
    const answers = await Promise.all(Array.from({ length: 200 }, (_, i) => bump(`a${i}`)))
    expect(answers.filter(a => a.ok && a.value.ok && !a.value.replay)).toHaveLength(150)
    expect(answers.filter(a => a.ok && !a.value.ok)).toHaveLength(50)
    expect(h.store.get('cm:p')).toMatchObject({ count: 150 })
    expect(h.store.get('cm:d')).toMatchObject({ count: 150 })
    const h2 = harness()
    const same = await Promise.all(Array.from({ length: 6 }, () => h2.core.bumpCounters({ once: 'x', counters: [{ key: 'p', limit: 150 }], ttlMs: HOUR })))
    expect(same.map(a => a.ok && a.value.ok && a.value.replay)).toEqual([false, true, true, true, true, true])
    expect(h2.store.get('cm:p')).toMatchObject({ count: 1 })
  })
})

describe('the UTC day, whatever the runtime\'s zone', () => {
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  for (const tz of ['Pacific/Kiritimati', 'America/New_York', 'Pacific/Pago_Pago']) {
    it(`in ${tz}: an attempt just before and just after UTC midnight count on their UTC days`, async () => {
      process.env.TZ = tz
      const before = Date.UTC(2026, 10, 21, 23, 30)
      // The control: in this zone the local date differs from the UTC date at one of the two instants.
      const local = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }
      const utc = (ms: number) => { const d = new Date(ms); return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}` }
      expect(local(before) !== utc(before) || local(before + HOUR) !== utc(before + HOUR)).toBe(true)
      const w = world(before)
      await pollRun(w, 0, 'poll-a')
      w.h.clock.ms = before + HOUR
      await pollRun(w, 0, 'poll-b')
      await pollRun(w, 0, 'poll-c')
      expect(count(w, 'pday:2026-11-21')).toBe(1)
      expect(count(w, 'pday:2026-11-22')).toBe(2)
      expect(count(w, 'day:2026-11-21')).toBe(1)
    })
  }
})

describe('bumpCounters (SignIn core)', () => {
  it('counts every counter or none, marks the attempt, expires at its first ttl and sets the alarm by then', async () => {
    const h = harness()
    const t0 = h.clock.ms
    const req = (once: string) => ({ once, counters: [{ key: 'a', limit: 2 }, { key: 'b', limit: 3 }], ttlMs: 1_000 })
    expect(await h.core.bumpCounters(req('x1'))).toEqual({ ok: true, value: { ok: true, replay: false } })
    expect(h.alarm.at).toBe(t0 + 1_000)
    h.clock.ms += 500
    expect(await h.core.bumpCounters(req('x2'))).toEqual({ ok: true, value: { ok: true, replay: false } })
    // `a` is full: nothing is written, `b` stays at 2, and no mark.
    expect(await h.core.bumpCounters(req('x3'))).toEqual({ ok: true, value: { ok: false, full: 'a' } })
    expect([h.store.get('cm:a'), h.store.get('cm:b'), h.store.get('cm:x3')]).toEqual([{ count: 2, expiresAtMs: t0 + 1_000 }, { count: 2, expiresAtMs: t0 + 1_000 }, undefined])
    expect(await h.core.bumpCounters(req('x1'))).toEqual({ ok: true, value: { ok: true, replay: true } })
    h.clock.ms = t0 + 1_000
    // Expired: counted afresh, the old mark gone with it.
    expect(await h.core.bumpCounters(req('x1'))).toEqual({ ok: true, value: { ok: true, replay: false } })
    h.clock.ms = t0 + 3_000
    await h.core.alarm()
    expect([...h.store.map.keys()].filter(k => k.startsWith('cm:'))).toEqual([])
  })

  it('refuses a bad request', async () => {
    const h = harness()
    const good = { once: 'o', counters: [{ key: 'k', limit: 1 }], ttlMs: 1 }
    const bad: unknown[] = [
      null, 'x', { ...good, once: '' }, { ...good, once: 'o'.repeat(301) }, { ...good, counters: [] },
      { ...good, counters: Array.from({ length: 5 }, (_, i) => ({ key: `k${i}`, limit: 1 })) },
      { ...good, counters: [{ key: 'k', limit: 0 }] }, { ...good, counters: [{ key: 'k', limit: 1.5 }] },
      { ...good, counters: [{ key: 'k', limit: 1 }, { key: 'k', limit: 2 }] }, { ...good, counters: [{ key: 'o', limit: 1 }] },
      { ...good, counters: [null] }, { ...good, ttlMs: 0 }, { ...good, ttlMs: 25 * HOUR }, { ...good, ttlMs: Number.NaN },
    ]
    for (const b of bad) expect(await h.core.bumpCounters(b as never), JSON.stringify(b)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect([...h.store.map.keys()].filter(k => k.startsWith('cm:'))).toEqual([])
  })
})
