import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TraceSchema } from '../worker/client-error-schema'

// The demo switches read the whole demo agent; none of them matters here.
vi.mock('./shell/demo', () => ({ demoEnabled: () => false }))

const MINUTE = 60_000

/** The send code loads on the first report (report-send.ts): wait for it and for the sends queued behind it. */
async function settled() {
  await vi.dynamicImportSettled()
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

async function load() {
  vi.resetModules()
  return { report: await import('./report-error'), crumbs: await import('./breadcrumbs') }
}

describe('createReportLimit', () => {
  it('lets a kind through once a minute, kinds apart, and 10 in all', async () => {
    const send = await import('./report-send')
    let t = 0
    const allow = send.createReportLimit(() => t)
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
    await settled()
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
    await settled()
    expect(posts.map(p => p.body.kind)).toEqual(['failure'])
    vi.advanceTimersByTime(MINUTE)
    report.reportError('failure', new Error('two'))
    await settled()
    expect(posts.map(p => p.body.kind)).toEqual(['failure', 'failure'])
  })

  it('sends two no-attach reports for different runs a minute apart', async () => {
    const { report } = await load()
    const miss = (runId: string) => new Error(`A run started for the open chat and was not followed (${runId}).`)
    report.reportError('no-attach', miss('r_1'))
    vi.advanceTimersByTime(MINUTE)
    report.reportError('no-attach', miss('r_2'))
    await settled()
    expect(posts.map(p => p.body.kind)).toEqual(['no-attach', 'no-attach'])
  })

  it('stops at 10 reports in a page load', async () => {
    const { report } = await load()
    for (let i = 0; i < 25; i++) { report.reportError('failure', new Error(`e${i}`)); vi.advanceTimersByTime(MINUTE) }
    await settled()
    expect(posts).toHaveLength(10)
  })

  it('sends nothing where there is no page (the unit tests, the contract suite)', async () => {
    vi.unstubAllGlobals()
    const { report } = await load()
    expect(() => report.reportError('failure', new Error('x'))).not.toThrow()
    await settled()
    expect(posts).toHaveLength(0)
  })

  it('reports made before the send code loads all go, in order, each with its context as it was at the error', async () => {
    const { report, crumbs } = await load()
    crumbs.noteRequestId('req-1')
    crumbs.crumb('socket.open')
    report.reportError('failure', new Error('first'))
    // Happens after the first error but before the send code has loaded: not part of the first report.
    crumbs.noteRequestId('req-2')
    crumbs.crumb('socket.close', { n: 1006 })
    vi.stubGlobal('location', { href: 'https://brand.example/#/today', hash: '#/today', search: '' })
    report.reportError('attach', new Error('second'))
    expect(posts).toHaveLength(0)
    await settled()
    expect(posts.map(p => p.body.message)).toEqual(['first', 'second'])
    expect(posts[0]!.body.trace).toMatchObject({ req: 'req-1', route: '#/chats/:id', crumbs: [{ k: 'socket.open' }] })
    expect((posts[0]!.body.trace as { crumbs: unknown[] }).crumbs).toHaveLength(1)
    expect(posts[1]!.body.trace).toMatchObject({ req: 'req-2', route: '#/today', crumbs: [{ k: 'socket.open' }, { k: 'socket.close', n: 1006 }] })
    for (const p of posts) expect(TraceSchema.safeParse(p.body.trace).success).toBe(true)
  })

  it('a send code that fails to load drops every report waiting on it, with a warning, and the next report loads it again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.doMock('./report-send', () => { throw new Error('chunk gone') })
    const { report } = await load()
    report.reportError('failure', new Error('lost'))
    report.reportError('error', new Error('lost too'))
    await settled()
    expect(posts).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith('Inhouse: could not load or send the error report.', expect.anything())
    vi.doUnmock('./report-send')
    report.reportError('attach', new Error('next'))
    await settled()
    expect(posts.map(p => p.body.message)).toEqual(['next'])
    warn.mockRestore()
  })

  it('a reloading tab (the chunk loads as undefined after vite:preloadError): nothing thrown, sent or reported again, no loop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { report } = await load()
    let loads = 0
    report.senderChunk.load = async () => { loads++; return undefined }
    // The page's unhandledrejection hook (installErrorReporting) reports whatever rejects unhandled: a throw on the
    // missing module would come back here as a new report, and that one would fail the same way (capped at 5 here, so a
    // loop fails this test instead of running the worker out of memory).
    const rejections: unknown[] = []
    const hook = (reason: unknown) => { rejections.push(reason); if (rejections.length <= 5) report.reportError('rejection', reason) }
    // Node's process (the app's tsconfig has no Node types), as client.test.ts reaches it.
    const proc = (globalThis as unknown as { process: { on(e: string, f: (x: unknown) => void): void; off(e: string, f: (x: unknown) => void): void; nextTick(f: () => void): void } }).process
    proc.on('unhandledRejection', hook)
    try {
      expect(() => report.reportError('failure', new Error('during the reload'))).not.toThrow()
      for (let i = 0; i < 20; i++) await new Promise<void>(r => proc.nextTick(r))
      await settled()
    } finally {
      proc.off('unhandledRejection', hook)
    }
    expect([loads, rejections, posts.length, warn.mock.calls]).toEqual([1, [], 0, []])
    warn.mockRestore()
  })
})
