// What a script's read is charged, over the real connection stack and the
// fixtures, with the answers bent on the way back (`through`). Each answer is charged every byte read off the wire, before
// any shaping, retries and refusals included. Ways it could go wrong:
//  - a lost, oversize or malformed answer (or a stream cut short) read but not charged, so a retry or a loop reads past
//    the 4 MiB total;
//  - the budget running out during the handshake, or before a retry, reported as an outage or a malformed answer (and the
//    script not marked spent, or the era cache dropped);
//  - a stale list's refresh inside a script run on the list's own budget and charged nothing, or a script's refresh that
//    ran out of its budget marking the connection unavailable for everyone.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope } from '../index/contract'
import { ok } from '../index/errors'
import { mcpFetch, type Upstream, type WireEvent } from '../oauth/http'
import { buildRegistry, type HubConnector, type ReadyGatewayDeps } from '../registry/registry'
import { connectors } from '../connectors/index'
import { EraCache, sdkCallTool, type SdkDeps } from '../connectors/mcp/sdk'
import * as G from '../connections/gateway'
import { objectOps } from '../connections/hooks'
import { connectionReads } from '../connections/read'
import type { ConnectionRecord } from '../connections/record'
import { binding, ConnWorld, firstAdmin, server } from '../connections/testing/kit'
import { CODE_BYTES_MESSAGE, ScriptApi, type ScriptClient } from './api'
import { MAX_READ_BYTES } from './caps'
import { scriptTools } from './tools-binding'

const MODERN = `https://${HOSTS.modern}`
const OPEN = `${MODERN}/open/mcp`
const run: CallerScope = { kind: 'run', runId: 'run-bytes', principalId: 'p-1', requestId: 'req-bytes' }
const id = (slug: string) => `mcp:${slug}`
const enc = new TextEncoder()
const MiB = 1024 * 1024

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (slug: string): ConnectionRecord => w.raw(id(slug)) as ConnectionRecord
const toolCalls = () => fx.log.for(HOSTS.modern, '/open/mcp').filter(e => e.rpc === 'tools/call')

async function connect(slug = 'opn'): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: binding(OPEN) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id(slug) })).ok).toBe(true)
  const r = record(slug)
  expect((await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id(slug), generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: r.tools.find(t => t.name === 'notes_search')!.defHash, mode: 'read' }] })).ok).toBe(true)
  expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: id(slug), trusted: true, ifRev: record(slug).policyRev })).ok).toBe(true)
}

function apiFor(shopify: ScriptClient = { graphql: async () => ok({ data: null }) }): ScriptApi {
  const deps: ReadyGatewayDeps = {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    shopifyFor: () => shopify,
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true, policies: [] }),
    mcpFor: () => ({ call: async () => ok({ content: [] }) }),
    connections: connectionReads(w.deps()),
  }
  return new ScriptApi(shopify, '2026-10', {}, scriptTools(deps, run))
}

const isCall = async (req: Request) => (await req.clone().text()).includes('"tools/call"')
const isList = async (req: Request) => (await req.clone().text()).includes('"tools/list"')
/** A 200 JSON answer of `size` bytes that breaks before it ends (a lost answer, after `size` bytes were read). */
const brokenAfter = (size: number) =>
  new Response(stream([new Uint8Array(size).fill(0x20)], true), { status: 200, headers: { 'Content-Type': 'application/json' } })
/** A body that hands over `chunks` one read at a time, then breaks (`fail`) or hangs. */
function stream(chunks: Uint8Array[], fail: boolean): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) return c.enqueue(chunks[i++]!)
      if (fail) c.error(new TypeError('reset'))
      return new Promise<void>(() => {})
    },
  })
}
/** A 200 JSON answer of `size` bytes that isn't UTF-8. */
const badUtf8 = (size: number) => new Response(new Uint8Array(size).fill(0xff), { status: 200, headers: { 'Content-Type': 'application/json' } })

describe('a failed answer\'s bytes are charged (#808 round 1, 3)', () => {
  it('a lost 1.5 MiB answer is charged, and isn\'t asked for again (a server no manifest knows)', async () => {
    await connect()
    let calls = 0
    through = async (req, next) => {
      if (await isCall(req)) {
        calls++
        if (calls === 1) return brokenAfter(1.5 * MiB)
      }
      return next(req)
    }
    const api = apiFor()
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow('upstream_unavailable')
    expect(api.bytes).toBe(1.5 * MiB)
    expect(calls).toBe(1)
  })

  it('malformed (not UTF-8) answers are charged, so a loop of them stops at the total; nothing more is asked', async () => {
    await connect()
    through = async (req, next) => ((await isCall(req)) ? badUtf8(MiB) : next(req))
    const api = apiFor()
    const outcomes: string[] = []
    const fit = MAX_READ_BYTES / MiB
    for (let i = 0; i < fit + 4; i++) outcomes.push(await api.call('opn', 'notes_search', { query: 'x' }).then(() => 'ok', (e: Error) => e.message))
    expect(outcomes.slice(-1)).toEqual([CODE_BYTES_MESSAGE])
    expect(api.bytes).toBeGreaterThanOrEqual(MAX_READ_BYTES)
    // At most what fits in the total went out (each 1 MiB answer is charged; the one that crosses ends it).
    expect(toolCalls().length).toBeLessThanOrEqual(fit + 1)
  })

  it('a stream read and then cancelled by its reader is charged what it read', async () => {
    const record: WireEvent[] = []
    const chunk = enc.encode(`data: ${'x'.repeat(4000)}\n`)
    const fetch = mcpFetch(async () => new Response(stream([chunk], false), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }), {
      endpoint: OPEN, credential: null, allow: new Set(['tools/call']), maxCalls: 1, record,
    })
    const res = await fetch(OPEN, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'x' } }), headers: { 'Content-Type': 'application/json' } })
    const reader = res.body!.getReader()
    const pending = reader.read()
    await new Promise(r => setTimeout(r, 0))
    await reader.cancel()
    await pending.catch(() => undefined)
    expect(record[0]!.bytes).toBe(chunk.byteLength)
  })
})

describe('the budget running out mid-call is the script\'s byte cap (#808 round 1, 4)', () => {
  it('during the handshake (a cold era cache): too large for the script, which is then spent', async () => {
    await connect()
    // A new object: its era cache is empty, so the call probes first; 64 bytes don't hold the probe's answer.
    w.evict(id('opn'))
    const big: ScriptClient = { graphql: async () => ok({ data: 'x'.repeat(MAX_READ_BYTES - 64 - 2) }) }
    const api = apiFor(big)
    await api.graphql('{ shop { name } }')
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(toolCalls()).toEqual([])
    await expect(api.graphql('{ shop { name } }')).rejects.toThrow(CODE_BYTES_MESSAGE)
  })

  it('during the handshake, at the SDK: the handshake cut short by the budget is too_large, and the era cache stays', async () => {
    // A 2025 server: even with its era cached, each call starts its own session (`initialize`), which 10 bytes can't hold.
    const url = `https://${HOSTS.legacy}/mcp`
    const deps: SdkDeps = { upstream: fx.fetch, now: () => w.clock.ms, eras: new EraCache(), timeoutMs: 2_000 }
    const target = { endpoint: url, generation: 1, credential: null }
    const tool = { name: 'notes_search', inputSchema: { type: 'object' as const } }
    expect(await sdkCallTool(deps, target, { tool, args: { query: 'a' }, mode: 'read' })).toMatchObject({ kind: 'ok', era: 'legacy' })
    expect(deps.eras.get(url, 1, w.clock.ms)).toEqual({ kind: 'legacy' })
    const out = await sdkCallTool(deps, target, { tool, args: { query: 'b' }, mode: 'read', budget: { bytes: 10, ms: 10_000 } })
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large', sent: 'no' })
    expect(deps.eras.get(url, 1, w.clock.ms)).toEqual({ kind: 'legacy' })
  })

  it('before a retry: the retry refused by the budget is too_large, not the earlier answer read as malformed; the era stays cached', async () => {
    const url = `${MODERN}/input/mcp`
    const deps: SdkDeps = { upstream: fx.fetch, now: () => w.clock.ms, eras: new EraCache(), timeoutMs: 2_000 }
    const target = { endpoint: url, generation: 1, credential: null }
    const tool = { name: 'ask_state', inputSchema: { type: 'object' as const, properties: { topic: { type: 'string' } }, required: ['topic'] } }
    // Learn the era, and how many bytes the first answer (`input_required`, state only) takes.
    const whole = await sdkCallTool(deps, target, { tool, args: { topic: 'a' }, mode: 'read' })
    expect(whole).toMatchObject({ kind: 'ok' })
    const again = await sdkCallTool(deps, target, { tool, args: { topic: 'b' }, mode: 'read' })
    const first = again.wire.find(e => e.rpc === 'tools/call')!.bytes!
    expect(again.wire.filter(e => e.rpc === 'tools/call')).toHaveLength(2)
    // Exactly the first answer's bytes: the retry would start with nothing left.
    const out = await sdkCallTool(deps, target, { tool, args: { topic: 'c' }, mode: 'read', budget: { bytes: first, ms: 10_000 } })
    expect(out).toMatchObject({ kind: 'error', reason: 'too_large' })
    expect(deps.eras.get(url, 1, w.clock.ms)).not.toBeNull()
  })
})

describe('a stale list\'s refresh inside a script is held to its budget and charged (#808 round 1, 5)', () => {
  it('each call on a stale list refreshes it first: the script is charged every byte read, the lists included', async () => {
    await connect()
    let wire = 0
    let lists = 0
    through = async (req, next) => {
      if (await isList(req)) lists++
      const res = await next(req)
      wire += enc.encode(await res.clone().text()).byteLength
      return res
    }
    const api = apiFor()
    for (const q of ['fern', 'kestrel']) {
      w.clock.ms += LIST_TTL_MS + 1
      await api.call('opn', 'notes_search', { query: q })
    }
    expect(lists).toBeGreaterThanOrEqual(2)
    expect(api.bytes).toBe(wire)
  })

  it('a refresh past the script\'s bytes: too large for the script, nothing called, and the connection stays live for everyone', async () => {
    await connect()
    const big: ScriptClient = { graphql: async () => ok({ data: 'x'.repeat(MAX_READ_BYTES - 64 - 2) }) }
    const api = apiFor(big)
    await api.graphql('{ shop { name } }')
    w.clock.ms += LIST_TTL_MS + 1
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(toolCalls()).toEqual([])
    expect(record('opn')).toMatchObject({ state: 'live', lastError: null })
    // The control: a fresh script reads (the refresh on its own budget stores the list).
    expect(await apiFor().call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
  })
})

describe('a script\'s refresh, refused or not stored, is still the script\'s (#808 round 2)', () => {
  it('a list answer refused unread by its Content-Length: too large for the script, which is then spent', async () => {
    await connect()
    // Real servers send Content-Length (the fixture doesn't): with it, an answer past what is left is refused unread.
    through = async (req, next) => {
      const res = await next(req)
      const body = new Uint8Array(await res.arrayBuffer())
      const headers = new Headers(res.headers)
      headers.set('Content-Length', String(body.byteLength))
      return new Response(body, { status: res.status, headers })
    }
    const big: ScriptClient = { graphql: async () => ok({ data: 'x'.repeat(MAX_READ_BYTES - 64 - 2) }) }
    const api = apiFor(big)
    await api.graphql('{ shop { name } }')
    w.clock.ms += LIST_TTL_MS + 1
    await expect(api.call('opn', 'notes_search', { query: 'fern' })).rejects.toThrow(CODE_BYTES_MESSAGE)
    expect(toolCalls()).toEqual([])
    await expect(api.graphql('{ shop { name } }')).rejects.toThrow(CODE_BYTES_MESSAGE)
  })

  it('a refresh read in full but not stored (past the snapshot\'s tool cap) is charged every byte it read', async () => {
    await connect()
    let wire = 0
    let bent = false
    through = async (req, next) => {
      const list = await isList(req)
      let res = await next(req)
      if (list && !bent && res.headers.get('Content-Type')?.includes('json')) {
        // The server now lists 250 tools: read whole, refused by the snapshot's cap, so nothing is stored.
        const msg = (await res.json()) as { result: { tools: unknown[]; nextCursor?: string } }
        delete msg.result.nextCursor
        msg.result.tools.push(...Array.from({ length: 250 }, (_, i) => ({ name: `extra_${i}`, inputSchema: { type: 'object' } })))
        res = new Response(JSON.stringify(msg), { status: 200, headers: { 'Content-Type': 'application/json' } })
        bent = true
      }
      wire += enc.encode(await res.clone().text()).byteLength
      return res
    }
    const api = apiFor()
    w.clock.ms += LIST_TTL_MS + 1
    await api.call('opn', 'notes_search', { query: 'fern' }).catch((e: Error) => console.log('ERR', e.message, api.bytes))
    expect(bent).toBe(true)
    expect(api.bytes).toBe(wire)
    expect(toolCalls()).toEqual([])
  })
})
