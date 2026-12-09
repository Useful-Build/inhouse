// The Langfuse delete job. Ways it can go wrong: it runs with no key (calls out for nothing), sends a turn newer than
// 90 days, names a trace by another recipe than the exporter's, sends more than one call or more than the cap, moves
// its cursor past ids Langfuse never accepted, holds the scheduler past its deadline, reports a successful delete as a
// failure, leaks the key or a body into a log, throws into the scheduler, or runs more than once a day.
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DueTask, TaskContext } from '../do/brand-agent/scheduler.ts'
import { T0, inAgent } from '../testing/brand-agent/core-harness.ts'
import {
  LANGFUSE_RETENTION_TASK_ID, MAX_DELETE_IDS, RUN_DEADLINE_MS, SPREAD_MINUTES, createLangfuseRetentionTask, cursorOf, cutoffMs,
  deleteExpiredTraces, deletePersonTraces, deleteRequest, nextRunMs, spreadMinute,
} from './retention.ts'
// The exporter's own recipe, which the job imports: the pin below holds the two together.
import { traceIdOf } from './langfuse.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 8, 4, 30)
const CUTOFF = Date.UTC(2026, 8, 9, 4, 30)
const KEY = 'cGstbGYtdGVzdDpzay1sZi10ZXN0'
const db = env.DB
// A cursor from before every test turn, as the first run's floor is in production.
const FROM = { at: 0, id: '' }

type Call = { url: string; init: RequestInit }
function fakeFetch(answer: (c: Call) => Response | Promise<Response> = () => new Response('{"message":"Traces deleted"}')) {
  const calls: Call[] = []
  const fetch = async (url: string, init: RequestInit) => {
    const c = { url, init }
    calls.push(c)
    return answer(c)
  }
  return { fetch, calls }
}
const sent = (c: Call) => (JSON.parse(String(c.init.body)) as { traceIds: string[] }).traceIds

async function addTurns(rows: { id: string; at: number; member?: string }[]) {
  await db.prepare("INSERT OR IGNORE INTO usage_months (month, cap_micro) VALUES ('2026-01', 0)").run()
  if (rows.length === 0) return
  await db.batch(rows.map(r => db.prepare(`INSERT INTO usage_turns (turn_id, run_id, chat_id, member_id, model, month, reserved_micro, created_at_ms)
    VALUES (?, 'r_x', 'c_x', ?, 'claude-sonnet-5-5', '2026-01', 0, ?)`).bind(r.id, r.member ?? 'm_x', r.at)))
}

beforeEach(async () => {
  await db.prepare('DELETE FROM usage_turns').run()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the recipe and the request', () => {
  it('names a trace the way the tracker contract does: the first 32 hex of SHA-256 of the turn id', async () => {
    // SHA-256("abc") = ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad
    expect(await traceIdOf('abc')).toBe('ba7816bf8f01cfea414140de5dae2223')
    expect(await traceIdOf('t_1')).toMatch(/^[0-9a-f]{32}$/)
  })

  it('cuts off exactly 90 days back', () => {
    expect(cutoffMs(NOW)).toBe(CUTOFF)
  })

  it('deletes in one bulk call to the Langfuse host, the ids as JSON, Basic auth', () => {
    const r = deleteRequest(KEY, ['a', 'b'])
    expect(r.url).toBe('https://us.cloud.langfuse.com/api/public/traces')
    expect(r.init).toEqual({ method: 'DELETE', headers: { authorization: `Basic ${KEY}`, 'content-type': 'application/json' }, body: '{"traceIds":["a","b"]}' })
  })

  it('reads its cursor from the payload and starts over from anything else', () => {
    expect(cursorOf({ at: 5, id: 't' })).toEqual({ at: 5, id: 't' })
    for (const p of [null, 'x', {}, { at: 1.5, id: 't' }, { at: 1 }, { at: '1', id: 't' }]) expect(cursorOf(p), JSON.stringify(p)).toBeNull()
  })

  it('spreads brands over the window by the public key, the same minute every day', () => {
    const other = btoa('pk-lf-other:sk-lf-test')
    expect(spreadMinute(KEY)).toBe(spreadMinute(KEY))
    expect(spreadMinute(KEY)).not.toBe(spreadMinute(other))
    // The secret half doesn't move the minute.
    expect(spreadMinute(btoa('pk-lf-test:sk-lf-else'))).toBe(spreadMinute(KEY))
    for (const k of [undefined, '', 'not base64 !']) expect(spreadMinute(k)).toBe(0)
    for (let i = 0; i < 50; i++) {
      const m = spreadMinute(btoa(`pk-lf-${i}:s`))
      expect(m).toBeGreaterThanOrEqual(0)
      expect(m).toBeLessThan(SPREAD_MINUTES)
    }
    const at = nextRunMs(NOW, KEY)
    expect(at).toBe(Date.UTC(2026, 11, 8, 4, 30) + spreadMinute(KEY) * 60_000 + (spreadMinute(KEY) === 0 ? DAY : 0))
    expect(nextRunMs(at, KEY)).toBe(at + DAY)
  })
})

describe('a run', () => {
  it('does nothing without a key', async () => {
    await addTurns([{ id: 't_old', at: CUTOFF - DAY }])
    const { fetch, calls } = fakeFetch()
    for (const key of [undefined, '', '  ']) expect(await deleteExpiredTraces({ key, nowMs: NOW, db, after: FROM, fetch })).toEqual({ kind: 'off' })
    expect(calls).toHaveLength(0)
  })

  it('sends only turns older than 90 days, by their trace ids, in one call, and moves the cursor to the last one', async () => {
    await addTurns([{ id: 't_91', at: NOW - 91 * DAY }, { id: 't_edge', at: CUTOFF }, { id: 't_89', at: NOW - 89 * DAY }, { id: 't_200', at: NOW - 200 * DAY }])
    const { fetch, calls } = fakeFetch()
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch })).toEqual({ kind: 'done', deleted: 2, next: { at: NOW - 91 * DAY, id: 't_91' } })
    expect(calls).toHaveLength(1)
    expect(sent(calls[0])).toEqual([await traceIdOf('t_200'), await traceIdOf('t_91')])
  })

  it('on the first run starts at a floor 90 days back and sends nothing, however old the history', async () => {
    await addTurns([{ id: 't_ancient', at: 1 }, { id: 't_pre', at: CUTOFF - DAY }, { id: 't_new', at: NOW - DAY }])
    const { fetch, calls } = fakeFetch()
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: null, fetch })).toEqual({ kind: 'done', deleted: 0, next: { at: CUTOFF, id: '' } })
    expect(calls).toHaveLength(0)
  })

  it('after the floor deletes only the turns that cross 90 days later, never the history before it', async () => {
    await addTurns([{ id: 't_pre', at: CUTOFF - DAY }, { id: 't_at_floor', at: CUTOFF }, { id: 't_after', at: CUTOFF + DAY }])
    const { fetch, calls } = fakeFetch()
    const first = await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: null, fetch })
    if (first.kind !== 'done') throw new Error('expected done')
    // A day on, nothing has crossed 90 days yet except what sits on the floor itself.
    const next = await deleteExpiredTraces({ key: KEY, nowMs: NOW + DAY, db, after: first.next, fetch })
    expect(next).toMatchObject({ kind: 'done', deleted: 1 })
    expect(sent(calls[0])).toEqual([await traceIdOf('t_at_floor')])
    // Two days on, t_after has crossed; t_pre is never sent.
    await deleteExpiredTraces({ key: KEY, nowMs: NOW + 2 * DAY + 1, db, after: next.kind === 'done' ? next.next : null, fetch })
    expect(calls.map(sent)).toEqual([[await traceIdOf('t_at_floor')], [await traceIdOf('t_after')]])
  })

  it('makes no call when nothing is old enough, and keeps the cursor', async () => {
    await addTurns([{ id: 't_new', at: NOW - DAY }])
    const { fetch, calls } = fakeFetch()
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: { at: 7, id: 'x' }, fetch })).toEqual({ kind: 'done', deleted: 0, next: { at: 7, id: 'x' } })
    expect(calls).toHaveLength(0)
  })

  it('caps one call at 1,000 ids and resumes after the cursor, ties broken by turn id', async () => {
    const at = CUTOFF - DAY
    await addTurns(Array.from({ length: MAX_DELETE_IDS + 3 }, (_, i) => ({ id: `t_${String(i).padStart(5, '0')}`, at })))
    const first = fakeFetch()
    const out = await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch: first.fetch })
    expect(out).toEqual({ kind: 'done', deleted: MAX_DELETE_IDS, next: { at, id: 't_00999' } })
    const second = fakeFetch()
    await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: out.kind === 'done' ? out.next : null, fetch: second.fetch })
    expect(sent(second.calls[0])).toEqual(await Promise.all(['t_01000', 't_01001', 't_01002'].map(traceIdOf)))
  })

  it('takes an empty or odd 200 body as an accepted delete', async () => {
    await addTurns([{ id: 't_old', at: CUTOFF - 1 }])
    for (const body of [null, '', 'not json']) {
      const { fetch } = fakeFetch(() => new Response(body))
      expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch })).toMatchObject({ kind: 'done', deleted: 1 })
    }
  })

  it('answers failed with a status or an error class, and never moves the cursor then', async () => {
    await addTurns([{ id: 't_old', at: CUTOFF - 1 }])
    // The OpenAPI spec lists 400, 401, 403, 404 and 405 with no body schema and says nothing about unknown ids, so no
    // 4xx is read as "accepted": each stops the cursor and names itself.
    for (const status of [400, 401, 403, 404, 405]) {
      expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch: fakeFetch(() => new Response('secret chat text', { status })).fetch }))
        .toEqual({ kind: 'failed', step: 'delete', reason: `status:${status}` })
    }
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch: fakeFetch(() => { throw new TypeError('network') }).fetch }))
      .toEqual({ kind: 'failed', step: 'delete', reason: 'TypeError' })
    const broken = { prepare: () => { throw new Error('D1 down (test)') } } as unknown as D1Database
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, db: broken, after: FROM, fetch: fakeFetch().fetch }))
      .toEqual({ kind: 'failed', step: 'read', reason: 'Error' })
  })

  it('aborts a hung delete at the run deadline', async () => {
    await addTurns([{ id: 't_old', at: CUTOFF - 1 }])
    vi.useFakeTimers()
    // Settles only when its signal aborts, like a Langfuse that never answers.
    let called!: () => void
    const reached = new Promise<void>(r => { called = r })
    const hung = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
      called()
    })
    let out: unknown = 'pending'
    const run = deleteExpiredTraces({ key: KEY, nowMs: NOW, db, after: FROM, fetch: hung }).then(o => { out = o })
    await reached
    await vi.advanceTimersByTimeAsync(RUN_DEADLINE_MS - 1)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(1)
    await run
    expect(out).toEqual({ kind: 'failed', step: 'delete', reason: 'TimeoutError' })
  })
})

describe('the task', () => {
  const task = (payload: unknown = null): DueTask => ({ id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, gen: 1, dueAtMs: NOW, payload, attempts: 0 })
  function fakeCtx(key: string | undefined) {
    const scheduled: { id: string; kind: string; dueAtMs: number; payload?: unknown }[] = []
    const ctx = { nowMs: NOW, env: { DB: db, TRACE_EXPORT_KEY: key }, scheduler: { schedule: (t: (typeof scheduled)[number]) => { scheduled.push(t) }, ensure: () => {}, cancel: () => {} } } as unknown as TaskContext
    return { ctx, scheduled }
  }
  const quiet = () => ({
    log: vi.spyOn(console, 'log').mockImplementation(() => {}),
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  })

  it('is seeded under its own id', () => {
    expect(createLangfuseRetentionTask().seed).toEqual({ id: LANGFUSE_RETENTION_TASK_ID })
  })

  it('re-arms for the window start without a key, keeps its cursor and stays quiet', async () => {
    const logs = quiet()
    const { fetch, calls } = fakeFetch()
    const { ctx, scheduled } = fakeCtx(undefined)
    expect(await createLangfuseRetentionTask(fetch)(task({ at: 3, id: 'c' }), ctx)).toEqual({ done: true })
    expect(scheduled).toEqual([{ id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, dueAtMs: Date.UTC(2026, 11, 9, 4, 30), payload: { at: 3, id: 'c' } }])
    expect(calls).toHaveLength(0)
    for (const spy of Object.values(logs)) expect(spy).not.toHaveBeenCalled()
  })

  it('with no key and no cursor yet, saves no floor: the exporter is off, so its first day is not today', async () => {
    quiet()
    const { ctx, scheduled } = fakeCtx(undefined)
    await createLangfuseRetentionTask(fakeFetch().fetch)(task(), ctx)
    expect(scheduled.map(s => s.payload)).toEqual([undefined])
  })

  it('on its first run with a key saves the 90-day floor as its cursor and sends no delete', async () => {
    const logs = quiet()
    await addTurns([{ id: 't_old', at: CUTOFF - 5 }])
    const { fetch, calls } = fakeFetch()
    const { ctx, scheduled } = fakeCtx(KEY)
    await createLangfuseRetentionTask(fetch)(task(), ctx)
    expect(calls).toHaveLength(0)
    expect(scheduled.map(s => s.payload)).toEqual([undefined, { at: CUTOFF, id: '' }])
    expect(logs.error).not.toHaveBeenCalled()
  })

  it('after an accepted delete, re-arms again with the cursor moved on and logs one done line', async () => {
    const logs = quiet()
    await addTurns([{ id: 't_old', at: CUTOFF - 5 }])
    const { ctx, scheduled } = fakeCtx(KEY)
    await createLangfuseRetentionTask(fakeFetch().fetch)(task(FROM), ctx)
    expect(scheduled.map(s => s.payload)).toEqual([FROM, { at: CUTOFF - 5, id: 't_old' }])
    expect(new Set(scheduled.map(s => s.dueAtMs))).toEqual(new Set([nextRunMs(NOW, KEY)]))
    expect(logs.log.mock.calls).toEqual([[{ event: 'langfuse_retention_done', deleted: 1 }]])
  })

  it('logs a 429 once as a warning, any other failure once as an error, never the key or a body, and keeps the cursor', async () => {
    await addTurns([{ id: 't_old', at: CUTOFF - 5 }])
    for (const [status, level] of [[429, 'warn'], [500, 'error']] as const) {
      const logs = quiet()
      const { ctx, scheduled } = fakeCtx(KEY)
      const fetch = fakeFetch(() => new Response('secret chat text', { status, headers: { 'retry-after': '3600' } })).fetch
      expect(await createLangfuseRetentionTask(fetch)(task({ at: 1, id: 'a' }), ctx)).toEqual({ done: true })
      expect(logs[level].mock.calls).toEqual([[{ event: 'langfuse_retention_failed', step: 'delete', reason: `status:${status}` }]])
      expect(logs[level === 'warn' ? 'error' : 'warn']).not.toHaveBeenCalled()
      expect(JSON.stringify(logs[level].mock.calls)).not.toContain(KEY)
      expect(scheduled.map(s => s.payload)).toEqual([{ at: 1, id: 'a' }])
      vi.restoreAllMocks()
    }
  })

  it('never throws into the scheduler and keeps its daily chain, even when the run itself throws', async () => {
    const logs = quiet()
    const scheduled: unknown[] = []
    const ctx = { nowMs: NOW, get env(): never { throw new TypeError('boom') }, scheduler: { schedule: (t: unknown) => { scheduled.push(t) } } } as unknown as TaskContext
    expect(await createLangfuseRetentionTask(fakeFetch().fetch)(task({ at: 2, id: 'b' }), ctx)).toEqual({ done: true })
    expect(logs.error.mock.calls).toEqual([[{ event: 'langfuse_retention_failed', step: 'run', reason: 'TypeError' }]])
    expect(scheduled).toEqual([{ id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, dueAtMs: Date.UTC(2026, 11, 9, 4, 30), payload: { at: 2, id: 'b' } }])
  })

  it('through the real scheduler: runs once a day at its minute, however often the alarm fires, and catches up', async () => {
    quiet()
    const { fetch, calls } = fakeFetch()
    const inner = createLangfuseRetentionTask(fetch)
    // The harness's env has no Langfuse key; this hands the shipped handler one without touching the rest of ctx.
    const withKey = Object.assign(
      (t: DueTask, ctx: TaskContext) => inner(t, Object.create(ctx, { env: { value: { ...ctx.env, TRACE_EXPORT_KEY: KEY } } }) as TaskContext),
      { seed: inner.seed },
    )
    await addTurns([{ id: 't_91', at: T0 - 91 * DAY }, { id: 't_soon', at: T0 - 89 * DAY + 3_600_000 }])
    await inAgent(async h => {
      const due = () => h.dueTasks().filter(t => t.id === LANGFUSE_RETENTION_TASK_ID)
      // As on the object's start: the seed is due now, and the first run only sets the floor: the 91-day turn predates it.
      h.core.ensureSeeds()
      await h.tick(0)
      expect(calls).toHaveLength(0)
      const slot = nextRunMs(h.clock.now, KEY)
      expect(due()).toEqual([{ id: LANGFUSE_RETENTION_TASK_ID, due_at_ms: slot }])
      // The alarm firing again before the slot runs nothing.
      await h.tick(0)
      await h.tick(slot - h.clock.now - 1)
      expect(calls).toHaveLength(0)
      // Two daily slots on: the 89-day turn has crossed 90 days and goes, once; the 91-day one is never sent.
      await h.tick(1)
      await h.tick(DAY)
      expect(calls.map(sent)).toEqual([[await traceIdOf('t_soon')]])
      expect(due()).toEqual([{ id: LANGFUSE_RETENTION_TASK_ID, due_at_ms: slot + 2 * DAY }])
    }, { handlers: { [LANGFUSE_RETENTION_TASK_ID]: withKey } })
  })
})

describe('a deleted person', () => {
  const turnsOf = (member: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `t_${member}_${String(i).padStart(4, '0')}`, at: NOW - i, member }))

  it('does nothing without a key', async () => {
    await addTurns(turnsOf('m_p', 2))
    const { fetch, calls } = fakeFetch()
    expect(await deletePersonTraces({ key: undefined, db, memberId: 'm_p', fetch })).toEqual({ kind: 'off' })
    expect(await deletePersonTraces({ key: '  ', db, memberId: 'm_p', fetch })).toEqual({ kind: 'off' })
    expect(calls).toHaveLength(0)
  })

  it('deletes every trace of that person, of any age, in calls of at most 1,000 ids, and none of another member\'s', async () => {
    const p = turnsOf('m_p', MAX_DELETE_IDS + 3)
    const q = turnsOf('m_q', 5)
    await addTurns([...p, ...q])
    const { fetch, calls } = fakeFetch()
    expect(await deletePersonTraces({ key: KEY, db, memberId: 'm_p', fetch })).toEqual({ kind: 'done', deleted: p.length })
    expect(calls.map(c => sent(c).length)).toEqual([MAX_DELETE_IDS, 3])
    for (const c of calls) expect(c.init).toMatchObject({ method: 'DELETE', headers: { authorization: `Basic ${KEY}` } })
    const all = calls.flatMap(sent)
    expect(new Set(all)).toEqual(new Set(await Promise.all(p.map(t => traceIdOf(t.id)))))
    expect(all).toHaveLength(p.length)
    for (const t of q) expect(all).not.toContain(await traceIdOf(t.id))
  })

  it('stops at the first refusal, says how many went, logs a status only, and a second run sends them all again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await addTurns(turnsOf('m_p', MAX_DELETE_IDS + 1))
    let n = 0
    const { fetch, calls } = fakeFetch(() => (++n === 2 ? new Response('{"message":"secret body"}', { status: 429 }) : new Response(null, { status: 200 })))
    expect(await deletePersonTraces({ key: KEY, db, memberId: 'm_p', fetch })).toEqual({ kind: 'failed', deleted: MAX_DELETE_IDS, reason: 'status:429' })
    expect(calls).toHaveLength(2)
    expect(warn.mock.calls).toEqual([[{ event: 'langfuse_person_delete_failed', step: 'delete', reason: 'status:429', deleted: MAX_DELETE_IDS }]])
    expect(JSON.stringify(warn.mock.calls)).not.toContain(KEY)
    expect(await deletePersonTraces({ key: KEY, db, memberId: 'm_p', fetch })).toEqual({ kind: 'done', deleted: MAX_DELETE_IDS + 1 })
  })

  it('never throws: a fetch that throws or a D1 read that fails is a failed outcome', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await addTurns(turnsOf('m_p', 1))
    const boom = async () => {
      throw new TypeError('network down')
    }
    expect(await deletePersonTraces({ key: KEY, db, memberId: 'm_p', fetch: boom })).toEqual({ kind: 'failed', deleted: 0, reason: 'TypeError' })
    const broken = { prepare: () => { throw new Error('D1 down') } } as unknown as D1Database
    expect(await deletePersonTraces({ key: KEY, db: broken, memberId: 'm_p', fetch: boom })).toMatchObject({ kind: 'failed', deleted: 0 })
  })

  it('aborts a hung delete at its deadline', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await addTurns(turnsOf('m_p', 1))
    vi.useFakeTimers()
    let called!: () => void
    const reached = new Promise<void>(r => { called = r })
    const hung = (_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
      called()
    })
    const out = deletePersonTraces({ key: KEY, db, memberId: 'm_p', fetch: hung })
    await reached
    await vi.advanceTimersByTimeAsync(RUN_DEADLINE_MS)
    expect(await out).toEqual({ kind: 'failed', deleted: 0, reason: 'TimeoutError' })
  })
})
