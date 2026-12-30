// What a stream's deadline does (connectors/mcp/sdk.ts), against the fixture servers in plain Node, on fake timers.
// Ways it can fail (each turns a test here red): a stream that ignores the request's abort is read past the request
// deadline or the list's time budget; a timer is left running; an answer that already arrived is errored when its
// deadline passes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, MODERN } from '../../testing/fixtures/kit'
import { EraCache, sdkListTools, type SdkDeps } from './sdk'
import { expectSilentConsole, target } from '../../testing/fixtures/sdk-kit'

let fx: McpFixtures
let deps: SdkDeps

beforeEach(() => {
  fx = fixtures()
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: 2_000 }
})

expectSilentConsole()
afterEach(() => vi.useRealTimers())

/** The fixtures, with `answer` in place of theirs for one JSON-RPC method. */
const answeringRpc = (method: string, answer: (body: { id?: unknown; method?: string; params?: { cursor?: string } }, req: Request) => Response | Promise<Response>): SdkDeps => ({
  ...deps,
  upstream: async req => {
    const body = (await req.clone().json()) as { id?: unknown; method?: string; params?: { cursor?: string } }
    return body.method === method ? answer(body, req) : fx.fetch(req)
  },
})

describe('streams', () => {
  /** A 200 event stream that never sends anything and ignores the request's abort signal. */
  const silent = () => new Response(new ReadableStream<Uint8Array>({ start() {} }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  const timers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

  it('a stream that ignores abort ends at the request deadline and at the list budget', async () => {
    const url = `${MODERN}/open/mcp`
    timers()
    let started: () => void = () => {}
    const sent = new Promise<void>(resolve => { started = resolve })
    let settled = false
    const listing = sdkListTools({ ...deps, timeoutMs: 100, upstream: async () => { started(); return silent() } }, target(url)).finally(() => { settled = true })
    await sent
    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    expect(await listing).toMatchObject({ kind: 'error', reason: 'lost' })
    let sawList: () => void = () => {}
    const listSeen = new Promise<void>(resolve => { sawList = resolve })
    settled = false
    const limited: SdkDeps = { ...answeringRpc('tools/list', () => { sawList(); return silent() }), timeoutMs: 2_000, listBudget: { bytes: 12 * 1024 * 1024, ms: 100 } }
    const listing2 = sdkListTools(limited, target(url)).finally(() => { settled = true })
    await listSeen
    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    expect(await listing2).toMatchObject({ kind: 'error', reason: 'over_budget' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an answer that lands as the deadline passes is not read: the call stays lost', async () => {
    const url = `${MODERN}/open/mcp`
    let listSeen: () => void = () => {}
    const sent = new Promise<void>(resolve => { listSeen = resolve })
    // The abort hands the waiting read its chunk before the stream is ended, so the read settles after the deadline.
    const late = answeringRpc('tools/list', (body, req) => {
      const msg = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ttlMs: 60_000, cacheScope: 'public', tools: [] } })
      const stream = new ReadableStream<Uint8Array>({
        start(c) { req.signal.addEventListener('abort', () => c.enqueue(new TextEncoder().encode(`data: ${msg}\n\n`))) },
        pull() { listSeen() },
      }, { highWaterMark: 0 })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    timers()
    const listing = sdkListTools({ ...late, timeoutMs: 100 }, target(url))
    await sent
    await vi.advanceTimersByTimeAsync(100)
    const out = await listing
    expect(out).toMatchObject({ kind: 'error', reason: 'lost' })
    const list = out.wire.find(e => e.rpc === 'tools/list')
    expect(list?.answer).toBe('lost')
    expect(list?.answered).toBeUndefined()
  })

  it('a stream whose answer already arrived is not errored once its deadline passes', async () => {
    const url = `${MODERN}/open/mcp`
    const seen: { signal?: AbortSignal } = {}
    const answered = answeringRpc('tools/list', (body, req) => {
      seen.signal = req.signal
      const msg = JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ttlMs: 60_000, cacheScope: 'public', tools: [{ name: 'notes_search', inputSchema: { type: 'object' } }] } })
      return new Response(`event: message\ndata: ${msg}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    timers()
    const out = await sdkListTools({ ...answered, timeoutMs: 150 }, target(url))
    expect(out).toMatchObject({ kind: 'ok' })
    await vi.advanceTimersByTimeAsync(300)
    expect(seen.signal?.aborted).toBe(false)
    expect(out.wire.every(e => e.answer === 'response')).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})
