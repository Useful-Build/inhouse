import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TraceSchema } from '../worker/client-error-schema'
import { API_WORDS, crumb, noteRequestId, noteRoute, resetBreadcrumbs, template, traceOf } from './breadcrumbs'
import { SETTINGS_PAGES } from './screens/settings/menu'
import { PAGE_SLUG } from './shell/page-slug'
import routesSource from '../server/routes.ts?raw'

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
    expect(template('#/settings/team-audit')).toBe('#/settings/team-audit')
    expect(template('/api/audit/export.csv')).toBe('/api/audit/export.csv')
  })

  it('does not let the name a person gave a skill, tool or connection through, in a hash or an API path', () => {
    expect(template('#/skills/acme-q3-launch')).toBe('#/skills/:id')
    expect(template('/api/skills/acme-q3-launch')).toBe('/api/skills/:id')
    expect(template('#/tools/acme-erp')).toBe('#/tools/:id')
    expect(template('#/tools/connect/acme-erp')).toBe('#/tools/connect/:id')
    expect(template('#/settings/billing')).toBe('#/settings/:id')
    expect(template('/api/chats/c_9f2k1/turns')).toBe('/api/chats/:id/turns')
  })

  it('knows every word of the route tables, so a route is never shown as :id', () => {
    const table = routesSource.slice(routesSource.indexOf('export const routes'), routesSource.indexOf('export const webhookRoutes'))
    const words = [...table.matchAll(/pattern: '([^']*)'/g)].flatMap(m => m[1]!.split('/')).filter(w => w !== '' && !w.startsWith(':'))
    expect(words.length).toBeGreaterThan(50)
    expect(words.filter(w => !API_WORDS.includes(w))).toEqual([])
    for (const w of [...Object.values(PAGE_SLUG), ...SETTINGS_PAGES.map(p => p.id)]) expect(template(`#/${w}`)).toBe(`#/${w}`)
  })
})

describe('route crumbs', () => {
  it('turns an empty hash into the home route, which the Worker schema takes', () => {
    noteRoute('')
    expect(traceOf().crumbs.map(c => c.p)).toEqual(['#/'])
    expect(TraceSchema.safeParse(traceOf()).success).toBe(true)
  })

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
