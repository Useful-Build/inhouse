// A `tools/list` page's own byte cap (MCP_LIST_MAX_BYTES), through the SDK wrapper against the open fixture: a vendor's
// whole catalog past a call's 4 MiB cap reads whole in one page, over JSON and over an event stream; a page past the list
// cap is too large and its body is not pulled past it; a call's answer keeps the call's cap (the control). An event
// stream read in small pieces is split into the same events as read whole, each piece's text searched once and a long
// event's text put together once.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { fixtures, MODERN } from '../../testing/fixtures/kit'
import { MCP_LIST_MAX_BYTES, MCP_LIST_MAX_VALUES, MCP_MAX_BYTES, eventSplitter } from '../../oauth/http'
import { KLAVIYO_LIKE, listAnswer, vendorCatalog } from '../../connections/testing/catalog'
import { EraCache, sdkCallTool, sdkListTools, type McpTarget, type SdkDeps } from './sdk'

let fx: McpFixtures
let deps: SdkDeps

beforeEach(() => {
  fx = fixtures()
  deps = { upstream: fx.fetch, now: () => 1_000_000, eras: new EraCache(), timeoutMs: 2_000 }
})

const target = (endpoint: string): McpTarget => ({ endpoint, generation: 1, credential: null })
const def = (name: string) => ({ name, inputSchema: { type: 'object' as const } })

describe('a list page may be bigger than a call\'s answer, up to its own cap', () => {
  const url = `${MODERN}/open/mcp`
  /** The open fixture, with every `tools/list` answered by `answer` (the request's id given). */
  const listed = (answer: (id: unknown) => Response): SdkDeps => ({
    ...deps,
    upstream: async req => {
      const msg = JSON.parse(await req.clone().text()) as { id?: unknown; method?: string }
      return new URL(req.url).pathname === '/open/mcp' && msg.method === 'tools/list' ? answer(msg.id) : fx.fetch(req)
    },
  })
  const catalog = vendorCatalog(KLAVIYO_LIKE)

  it.each(['application/json', 'text/event-stream'])('a vendor\'s whole catalog past 4 MiB in one page reads whole (%s)', async type => {
    const out = await sdkListTools(listed(id => {
      const text = listAnswer(id, catalog)
      expect(text.length).toBeGreaterThan(MCP_MAX_BYTES)
      return new Response(type === 'application/json' ? text : `event: message\ndata: ${text}\n\n`, { status: 200, headers: { 'Content-Type': type } })
    }), target(url))
    expect(out.kind === 'ok' && out.tools.map(t => t.name)).toEqual(catalog.map(t => t.name))
  })

  it('a whole catalog streamed as one event in 4 KiB pieces reads whole', async () => {
    const piece = 4 * 1024
    const out = await sdkListTools(listed(id => {
      const bytes = new TextEncoder().encode(`event: message\r\ndata: ${listAnswer(id, catalog)}\r\n\r\n`)
      let at = 0
      return new Response(new ReadableStream({ pull(c) { if (at >= bytes.length) c.close(); else { c.enqueue(bytes.slice(at, at + piece)); at += piece } } }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }), target(url))
    expect(out.kind === 'ok' && out.tools.length).toBe(catalog.length)
  })

  it('a page past a call\'s cap is parsed once (by the SDK), not also by the hub; a small one is read as before', async () => {
    const parse = vi.spyOn(JSON, 'parse')
    const big = () => parse.mock.calls.filter(([text]) => typeof text === 'string' && text.length > MCP_MAX_BYTES).length
    const json = (text: string) => new Response(text, { status: 200, headers: { 'Content-Type': 'application/json' } })
    const out = await sdkListTools(listed(id => json(listAnswer(id, catalog))), target(url))
    expect(out.kind === 'ok' && out.tools.length).toBe(catalog.length)
    expect(big()).toBe(1)
    const small = catalog.slice(0, 20)
    expect(await sdkListTools(listed(id => json(listAnswer(id, small))), target(url))).toMatchObject({ kind: 'ok' })
    parse.mockRestore()
  })

  it('a page past the list cap is too large, and its body is not read past it', async () => {
    let pulled = 0
    const chunk = new Uint8Array(64 * 1024).fill(32)
    const out = await sdkListTools(listed(() => new Response(new ReadableStream({ pull(c) { pulled += chunk.byteLength; c.enqueue(chunk) } }), { status: 200, headers: { 'Content-Type': 'application/json' } })), target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large' })
    expect(pulled).toBeGreaterThan(MCP_LIST_MAX_BYTES)
    expect(pulled).toBeLessThanOrEqual(MCP_LIST_MAX_BYTES + 2 * chunk.byteLength)
  })

  it.each(['application/json', 'text/event-stream'])('a page of tiny objects filling the byte cap is too_large before parsing (%s)', async type => {
    const empty = listAnswer(1, [])
    const one = listAnswer(1, [def('t')])
    const size = one.length - empty.length
    const count = Math.floor((MCP_LIST_MAX_BYTES - empty.length - 16) / (size + 1))
    const tools = Array.from({ length: count }, () => def('t'))
    expect(count * 7).toBeGreaterThan(MCP_LIST_MAX_VALUES)
    const parse = vi.spyOn(JSON, 'parse')
    const out = await sdkListTools(listed(id => {
      const text = listAnswer(id, tools)
      expect(new TextEncoder().encode(text).byteLength).toBeLessThan(MCP_LIST_MAX_BYTES)
      return new Response(type === 'application/json' ? text : `event: message\ndata: ${text}\n\n`, { status: 200, headers: { 'Content-Type': type } })
    }), target(url))
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large' })
    expect(parse.mock.calls.some(([text]) => typeof text === 'string' && text.length > MCP_MAX_BYTES)).toBe(false)
    parse.mockRestore()
  })

  it.each(['application/json', 'text/event-stream'])('a later page over the value cap, within the bytes the list has left, is too_large, not over budget (%s)', async type => {
    const page = (id: unknown, more: Record<string, unknown>) => {
      const text = JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ttlMs: 60_000, cacheScope: 'public', tools: [def('t')], ...more } })
      return new Response(type === 'application/json' ? text : `event: message\ndata: ${text}\n\n`, { status: 200, headers: { 'Content-Type': type } })
    }
    let pages = 0
    // Two bytes a value, so the page is far inside the bytes left while over the value cap.
    const many = new Array<number>(MCP_LIST_MAX_VALUES).fill(0)
    // A list budget under one page's own cap, so the second page is read under what the first left of it.
    const limited: SdkDeps = { ...listed(id => page(id, ++pages === 1 ? { nextCursor: 'next' } : { many })), listBudget: { bytes: MCP_LIST_MAX_BYTES - 1024, ms: 10_000 } }
    const out = await sdkListTools(limited, target(url))
    expect(pages).toBe(2)
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large' })
    expect(out.wire.some(e => e.overBudget)).toBe(false)
  })

  it('a call\'s answer keeps the call\'s cap', async () => {
    const big: SdkDeps = { ...deps, upstream: async req => ((await req.clone().text()).includes('"tools/call"') ? new Response(' '.repeat(MCP_MAX_BYTES + 1), { status: 200, headers: { 'Content-Type': 'application/json' } }) : fx.fetch(req)) }
    expect(await sdkCallTool(big, target(url), { tool: def('notes_read'), args: { id: 'n1' }, mode: 'read' })).toMatchObject({ kind: 'error', reason: 'too_large' })
  })
})

describe('an event stream read in pieces', () => {
  it('splits into the same events and rest as the whole text, wherever the pieces are cut', () => {
    const text = fc.array(fc.constantFrom('a', 'data: {}', '\r', '\n', '\r\n', '\n\n', '\r\n\r\n'), { maxLength: 40 }).map(p => p.join(''))
    fc.assert(fc.property(text, fc.array(fc.nat(), { maxLength: 10 }), (whole, cuts) => {
      const at = [...new Set(cuts.map(c => c % (whole.length + 1)))].sort((a, b) => a - b)
      const split = eventSplitter()
      const events: string[] = []
      let from = 0
      for (const end of [...at, whole.length]) {
        events.push(...split.push(whole.slice(from, end)))
        from = end
      }
      const parts = whole.split(/\r?\n\r?\n/)
      expect({ events, rest: split.rest() }).toEqual({ events: parts.slice(0, -1), rest: parts.at(-1) })
    }), { numRuns: 500 })
  })

  it('reads one long event in many small pieces for about its length once: each piece searched once, the event joined once', () => {
    const piece = 'x'.repeat(64)
    const pieces = 4_000
    const length = piece.length * pieces
    const search = vi.spyOn(RegExp.prototype, 'exec')
    const join = vi.spyOn(Array.prototype, 'join')
    const split = eventSplitter()
    const events: string[] = []
    for (let n = 0; n < pieces; n++) events.push(...split.push(piece))
    events.push(...split.push('\n\n'))
    const searched = search.mock.calls.reduce((n, [text]) => n + String(text).length, 0)
    const joins = join.mock.contexts.filter(parts => Array.isArray(parts) && parts.length >= pieces / 2).length
    search.mockRestore()
    join.mockRestore()
    expect(events.map(e => e.length)).toEqual([length])
    // Searching the whole text so far on every piece would be about `length * pieces / 2` here: 2,000 times this bound.
    expect(searched).toBeLessThan(2 * length)
    expect(joins).toBe(1)
  })
})
