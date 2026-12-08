import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TraceSchema } from '../worker/client-error-schema'

// The demo switches read the whole demo agent; none of them matters here.
vi.mock('./shell/demo', () => ({ demoEnabled: () => false }))

const MINUTE = 60_000

async function load() {
  vi.resetModules()
  return { report: await import('./report-error'), crumbs: await import('./breadcrumbs') }
}

describe('createReportLimit', () => {
  it('lets a kind through once a minute, kinds apart, and 10 in all', async () => {
    const { report } = await load()
    let t = 0
    const allow = report.createReportLimit(() => t)
    expect(allow('error')).toBe(true)
    expect(allow('error')).toBe(false)
    expect(allow('failure')).toBe(true)
    t = MINUTE - 1
    expect(allow('error')).toBe(false)
    t = MINUTE
    expect(allow('error')).toBe(true)
    // Five more kinds' firsts and a second `failure` make 9 sent; one more makes 10.
    const kinds = ['rejection', 'boundary', 'route', 'attach', 'no-attach'] as const
    for (const k of kinds) expect(allow(k)).toBe(true)
    expect(allow('failure')).toBe(true)
    t = 2 * MINUTE
    expect(allow('error')).toBe(true)
    // 10 sent: nothing more this page load, however long ago the kind last went.
    t = 100 * MINUTE
    expect(allow('error')).toBe(false)
  })
})

describe('reportError', () => {
  const posts: { url: string; body: Record<string, unknown> }[] = []
  beforeEach(() => {
    posts.length = 0
    vi.useFakeTimers({ now: 1_800_000_000_000 })
    vi.stubGlobal('__RELEASE_SHA__', 'abc123')
    vi.stubGlobal('location', { href: 'https://brand.example/#/chats/c_9f2k1?x=1', hash: '#/chats/c_9f2k1', search: '' })
    vi.stubGlobal('navigator', { sendBeacon: (url: string, body: string) => { posts.push({ url, body: JSON.parse(body) }); return true } })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('sends the error fields with the session context, and the context passes the Worker schema', async () => {
    const { report, crumbs } = await load()
    crumbs.noteRequestId('req-77')
    crumbs.crumb('socket.close', { n: 1006 })
    report.reportError('failure', Object.assign(new Error('boom'), { code: 'offline' }), 'could not follow the answer being written')
    expect(posts).toHaveLength(1)
    const { url, body } = posts[0]!
    expect(url).toBe('/api/client-error')
    expect(body).toMatchObject({ kind: 'failure', release: 'abc123', message: 'boom' })
    expect(body.trace).toMatchObject({
      req: 'req-77', route: '#/chats/:id', label: 'could-not-follow-the-answer-being-written', code: 'offline',
      crumbs: [{ k: 'socket.close', n: 1006, t: 1_800_000_000_000 }],
    })
    expect(TraceSchema.safeParse(body.trace).success).toBe(true)
  })

  it('sends one report per kind a minute and the same error once', async () => {
    const { report } = await load()
    const one = new Error('one')
    report.reportError('failure', one)
    report.reportError('failure', new Error('two'))
    report.reportError('attach', one)
    expect(posts.map(p => p.body.kind)).toEqual(['failure'])
    vi.advanceTimersByTime(MINUTE)
    report.reportError('failure', new Error('two'))
    expect(posts.map(p => p.body.kind)).toEqual(['failure', 'failure'])
  })

  it('sends two no-attach reports for different runs a minute apart', async () => {
    const { report } = await load()
    const miss = (runId: string) => new Error(`A run started for the open chat and was not followed (${runId}).`)
    report.reportError('no-attach', miss('r_1'))
    vi.advanceTimersByTime(MINUTE)
    report.reportError('no-attach', miss('r_2'))
    expect(posts.map(p => p.body.kind)).toEqual(['no-attach', 'no-attach'])
  })

  it('stops at 10 reports in a page load', async () => {
    const { report } = await load()
    for (let i = 0; i < 25; i++) { report.reportError('failure', new Error(`e${i}`)); vi.advanceTimersByTime(MINUTE) }
    expect(posts).toHaveLength(10)
  })

  it('sends nothing where there is no page (the unit tests, the contract suite)', async () => {
    vi.unstubAllGlobals()
    const { report } = await load()
    expect(() => report.reportError('failure', new Error('x'))).not.toThrow()
    expect(posts).toHaveLength(0)
  })
})
