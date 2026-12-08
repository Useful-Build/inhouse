import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TraceSchema } from '../worker/client-error-schema'
import { crumb, noteRequestId, noteRoute, resetBreadcrumbs, template, traceOf } from './breadcrumbs'

beforeEach(() => {
  resetBreadcrumbs()
  vi.stubGlobal('location', { hash: '#/chats/c_9f2k1' })
})
afterEach(() => vi.unstubAllGlobals())

describe('breadcrumb ring', () => {
  it('keeps the last 10, oldest first', () => {
    for (let i = 0; i < 13; i++) crumb('refetch', { id: `list${i}` })
    const ids = traceOf().crumbs.map(c => c.id)
    expect(ids).toEqual(Array.from({ length: 10 }, (_, i) => `list${i + 3}`))
  })

  it('takes ids as slugs, so nothing that is not an id gets through', () => {
    crumb('run.attach', { id: 'Q3 plan for Jane Smith/draft?.pdf' })
    expect(traceOf().crumbs[0]!.id).toBe('Q3_plan_for_Jane_Smith_draft_.pdf')
    crumb('run.attach', { id: 'x'.repeat(200) })
    expect(traceOf().crumbs[1]!.id).toHaveLength(64)
  })

  it('stamps each crumb with the time', () => {
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    crumb('socket.open')
    vi.useRealTimers()
    expect(traceOf().crumbs).toEqual([{ k: 'socket.open', t: 1_800_000_000_000 }])
  })
})

describe('templates', () => {
  it('shows every segment that is not a plain word as :id, and drops the query', () => {
    expect(template('/api/chats/c_9f2k1/turns?cursor=abc')).toBe('/api/chats/:id/turns')
    expect(template('#/chats/c_9f2k1')).toBe('#/chats/:id')
    expect(template('#/library/Quarterly Plan.pdf')).toBe('#/library/:id')
    expect(template('#/settings/billing')).toBe('#/settings/billing')
    expect(template('/api/audit/export.csv')).toBe('/api/audit/:id')
  })
})

describe('route crumbs', () => {
  it('adds one per change of template, so a tidy of the same place and another chat of the same page add nothing', () => {
    noteRoute('#/chats/c_1a2b3')
    noteRoute('#/chats/c_9f2k1')
    noteRoute('#/today')
    noteRoute('#/chats/c_1a2b3')
    expect(traceOf().crumbs.map(c => c.p)).toEqual(['#/chats/:id', '#/today', '#/chats/:id'])
  })
})

describe('the context a report carries', () => {
  it('has the route template, the last request id, the label and the code, and parses through the Worker schema', () => {
    noteRequestId('req-0001')
    noteRequestId('req-0002')
    noteRequestId(null)
    crumb('fetch.fail', { n: 503, p: template('/api/chats/c_9f2k1/turns') })
    crumb('socket.close', { n: 1006 })
    const trace = traceOf({ label: 'could-not-follow', code: 'offline' })
    expect(trace).toMatchObject({ req: 'req-0002', route: '#/chats/:id', label: 'could-not-follow', code: 'offline' })
    expect(TraceSchema.safeParse(trace).success).toBe(true)
  })

  it('names no request id before one was seen, and is still valid', () => {
    const trace = traceOf()
    expect(trace).not.toHaveProperty('req')
    expect(TraceSchema.safeParse(trace).success).toBe(true)
  })

  it('does not hold the page: a later crumb leaves a report already built unchanged', () => {
    crumb('socket.open')
    const trace = traceOf()
    crumb('socket.open')
    expect(trace.crumbs).toHaveLength(1)
  })
})
