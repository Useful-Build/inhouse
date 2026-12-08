// The Langfuse delete job. Ways it can go wrong: it runs with no key (calls out for nothing), builds a request that
// selects the wrong window or pages forever, deletes more than one call's worth, leaks the key or a body into a log,
// or throws into the scheduler and gets the task retried in a loop.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DueTask, TaskContext } from '../do/brand-agent/scheduler.ts'
import {
  CALL_TIMEOUT_MS, LANGFUSE_RETENTION_TASK_ID, MAX_DELETE_IDS, MAX_PAGES, PAGE_LIMIT, createLangfuseRetentionTask, cutoffMs,
  deleteExpiredTraces, deleteRequest, listRequest, parsePage, selectExpired,
} from './retention.ts'

const NOW = Date.UTC(2026, 11, 8, 4, 30)
const CUTOFF = Date.UTC(2026, 8, 9, 4, 30)
const KEY = 'cGstbGYtdGVzdDpzay1sZi10ZXN0'
const OLD = '2026-08-01T00:00:00.000Z'
const NEW = '2026-12-01T00:00:00.000Z'

type Call = { url: string; init: RequestInit }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function fakeFetch(answers: ((c: Call) => Response | Promise<Response>)[]) {
  const calls: Call[] = []
  const fetch = async (url: string, init: RequestInit) => {
    const c = { url, init }
    calls.push(c)
    const answer = answers[calls.length - 1]
    if (!answer) throw new Error(`unexpected call ${calls.length}: ${init.method} ${url}`)
    return answer(c)
  }
  return { fetch, calls }
}

const page = (rows: { traceId: string; startTime: string }[], cursor?: string) => () => json({ data: rows, meta: cursor ? { cursor } : {} })
const deleted = () => json({ message: 'Traces deleted' })

afterEach(() => vi.restoreAllMocks())

describe('request building', () => {
  it('cuts off exactly 90 days back', () => {
    expect(cutoffMs(NOW)).toBe(CUTOFF)
  })

  it('lists root observations before the cutoff, core fields only, a full page, with Basic auth', () => {
    const r = listRequest(KEY, CUTOFF, null)
    const u = new URL(r.url)
    expect(u.origin + u.pathname).toBe('https://us.cloud.langfuse.com/api/public/v2/observations')
    expect(Object.fromEntries(u.searchParams)).toEqual({ fields: 'core', isRootObservation: 'true', toStartTime: '2026-09-09T04:30:00.000Z', limit: String(PAGE_LIMIT) })
    expect(r.init).toEqual({ method: 'GET', headers: { authorization: `Basic ${KEY}` } })
  })

  it('passes the cursor on for the next page', () => {
    expect(new URL(listRequest(KEY, CUTOFF, 'abc=').url).searchParams.get('cursor')).toBe('abc=')
  })

  it('deletes in one bulk call with the ids as JSON', () => {
    const r = deleteRequest(KEY, ['t1', 't2'])
    expect(r.url).toBe('https://us.cloud.langfuse.com/api/public/traces')
    expect(r.init).toEqual({ method: 'DELETE', headers: { authorization: `Basic ${KEY}`, 'content-type': 'application/json' }, body: '{"traceIds":["t1","t2"]}' })
  })

  it('reads a page and refuses any other shape', () => {
    expect(parsePage({ data: [{ id: 'o', traceId: 't', startTime: OLD, type: 'SPAN' }], meta: { cursor: 'c' } })).toEqual({ rows: [{ traceId: 't', startTime: OLD }], cursor: 'c' })
    expect(parsePage({ data: [], meta: {} })).toEqual({ rows: [], cursor: null })
    expect(parsePage({ data: [], meta: { cursor: '' } })).toEqual({ rows: [], cursor: null })
    for (const bad of [null, 'x', {}, { data: {} }, { data: [null] }, { data: [{ traceId: 1, startTime: OLD }] }, { data: [{ traceId: 't' }] }]) {
      expect(parsePage(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('selects only real start times strictly before the cutoff, deduped and capped', () => {
    const rows = [
      { traceId: 'a', startTime: OLD },
      { traceId: 'a', startTime: OLD },
      { traceId: 'b', startTime: new Date(CUTOFF).toISOString() },
      { traceId: 'c', startTime: NEW },
      { traceId: 'd', startTime: 'not a date' },
      { traceId: '', startTime: OLD },
    ]
    expect([...selectExpired(rows, CUTOFF, new Set())]).toEqual(['a'])
    const many = Array.from({ length: MAX_DELETE_IDS + 5 }, (_, i) => ({ traceId: `t${i}`, startTime: OLD }))
    expect(selectExpired(many, CUTOFF, new Set()).size).toBe(MAX_DELETE_IDS)
  })
})

describe('a run', () => {
  it('does nothing without a key', async () => {
    const { fetch, calls } = fakeFetch([])
    for (const key of [undefined, '', '  ']) expect(await deleteExpiredTraces({ key, nowMs: NOW, fetch })).toEqual({ kind: 'off' })
    expect(calls).toHaveLength(0)
  })

  it('lists, then deletes the expired ids in one call, each call with a timeout', async () => {
    const { fetch, calls } = fakeFetch([page([{ traceId: 'a', startTime: OLD }, { traceId: 'b', startTime: OLD }]), deleted])
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch })).toEqual({ kind: 'done', pages: 1, deleted: 2 })
    expect(calls.map(c => c.init.method)).toEqual(['GET', 'DELETE'])
    expect(calls[1].init.body).toBe('{"traceIds":["a","b"]}')
    for (const c of calls) expect(c.init.signal).toBeInstanceOf(AbortSignal)
    expect(CALL_TIMEOUT_MS).toBe(10_000)
  })

  it('makes no delete call when nothing is old enough', async () => {
    const { fetch, calls } = fakeFetch([page([{ traceId: 'n', startTime: NEW }])])
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch })).toEqual({ kind: 'done', pages: 1, deleted: 0 })
    expect(calls).toHaveLength(1)
  })

  it('follows the cursor but stops at the page cap', async () => {
    const pages = Array.from({ length: MAX_PAGES }, (_, i) => page([{ traceId: `t${i}`, startTime: OLD }], `c${i}`))
    const { fetch, calls } = fakeFetch([...pages, deleted])
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch })).toEqual({ kind: 'done', pages: MAX_PAGES, deleted: MAX_PAGES })
    expect(new URL(calls[1].url).searchParams.get('cursor')).toBe('c0')
    expect(calls).toHaveLength(MAX_PAGES + 1)
  })

  it('stops listing once a call is full', async () => {
    const full = Array.from({ length: MAX_DELETE_IDS }, (_, i) => ({ traceId: `t${i}`, startTime: OLD }))
    const { fetch, calls } = fakeFetch([page(full, 'more'), deleted])
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch })).toEqual({ kind: 'done', pages: 1, deleted: MAX_DELETE_IDS })
    expect(calls).toHaveLength(2)
  })

  it('answers failed with a status or an error class, and deletes nothing after a failed list', async () => {
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch: fakeFetch([() => json({ message: 'rate limited' }, 429)]).fetch }))
      .toEqual({ kind: 'failed', step: 'list', pages: 1, reason: 'status:429' })
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch: fakeFetch([() => { throw timeout }]).fetch }))
      .toEqual({ kind: 'failed', step: 'list', pages: 1, reason: 'TimeoutError' })
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch: fakeFetch([() => json({ nope: true })]).fetch }))
      .toEqual({ kind: 'failed', step: 'list', pages: 1, reason: 'bad_shape' })
    expect(await deleteExpiredTraces({ key: KEY, nowMs: NOW, fetch: fakeFetch([page([{ traceId: 'a', startTime: OLD }]), () => json({}, 403)]).fetch }))
      .toEqual({ kind: 'failed', step: 'delete', pages: 1, reason: 'status:403' })
  })
})

describe('the task', () => {
  const task: DueTask = { id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, gen: 1, dueAtMs: NOW, payload: null, attempts: 0 }
  function fakeCtx(key: string | undefined) {
    const scheduled: { id: string; kind: string; dueAtMs: number }[] = []
    const ctx = { nowMs: NOW, env: { TRACE_EXPORT_KEY: key }, scheduler: { schedule: (t: (typeof scheduled)[number]) => { scheduled.push(t) }, ensure: () => {}, cancel: () => {} } } as unknown as TaskContext
    return { ctx, scheduled }
  }

  it('is seeded under its own id', () => {
    expect(createLangfuseRetentionTask().seed).toEqual({ id: LANGFUSE_RETENTION_TASK_ID })
  })

  it('re-arms for tomorrow at 04:30 UTC and stays quiet without a key', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fetch, calls } = fakeFetch([])
    const { ctx, scheduled } = fakeCtx(undefined)
    expect(await createLangfuseRetentionTask(fetch)(task, ctx)).toEqual({ done: true })
    expect(scheduled).toEqual([{ id: LANGFUSE_RETENTION_TASK_ID, kind: LANGFUSE_RETENTION_TASK_ID, dueAtMs: Date.UTC(2026, 11, 9, 4, 30) }])
    expect(calls).toHaveLength(0)
    expect(log).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it('logs one done line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { fetch } = fakeFetch([page([{ traceId: 'a', startTime: OLD }]), deleted])
    await createLangfuseRetentionTask(fetch)(task, fakeCtx(KEY).ctx)
    expect(log.mock.calls).toEqual([[{ event: 'langfuse_retention_done', pages: 1, deleted: 1 }]])
  })

  it('logs a failure once, with no key and no body, and still answers done', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fetch } = fakeFetch([() => json({ message: 'secret chat text' }, 500)])
    const { ctx, scheduled } = fakeCtx(KEY)
    expect(await createLangfuseRetentionTask(fetch)(task, ctx)).toEqual({ done: true })
    expect(error.mock.calls).toEqual([[{ event: 'langfuse_retention_failed', step: 'list', pages: 1, reason: 'status:500' }]])
    expect(JSON.stringify(error.mock.calls)).not.toContain(KEY)
    expect(scheduled).toHaveLength(1)
  })

  it('never throws into the scheduler, even when the run itself throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ctx = { nowMs: NOW, get env(): never { throw new TypeError('boom') }, scheduler: { schedule: () => {} } } as unknown as TaskContext
    expect(await createLangfuseRetentionTask(fakeFetch([]).fetch)(task, ctx)).toEqual({ done: true })
    expect(error.mock.calls).toEqual([[{ event: 'langfuse_retention_failed', step: 'run', reason: 'TypeError' }]])
  })
})
