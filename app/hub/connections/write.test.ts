// MCP write call and confirmed write-tool listing tests: wire counts for every branch against both
// fixture eras (2026-07-28 modern and 2025-11-25 legacy), zero-POST refusals (`sent: 'no'`), legacy fresh session per
// write, `listWriteTools`, and fast-check properties. Every "nothing left" assertion is read from the fixtures' request
// log with a positive control in the same suite.
import fc from 'fast-check'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS, MODERN_KEY } from '../../test/upstreams/mcp/modern'
import { FIXTURE_DOMAIN, HOSTS } from '../../test/upstreams/mcp/wire'
import { err } from '../index/errors'
import { WRITE_RESULT_MAX_BYTES, WriteResultSchema, WriteToolInfoSchema } from '../index/schemas'
import { MCP_MAX_BYTES, type Upstream } from '../oauth/http'
import type { ConnectionCallRequest } from './call'
import * as G from './gateway'
import { objectOps, type ConnectionHooks } from './hooks'
import { checkRecord, isWriteMode, withCredential, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { binding, ConnWorld, deferred, firstAdmin, run, server } from './testing/kit'
import { LIST_DEADLINE_MS } from './list-budget'
import { cutUtf8, writeResultOf, writeTool, writeToolsOf } from './write'

// The node project ships the deployable manifests (none); these tests also see the fixtures', as the workers project does,
// so `/lossy-known/mcp` is a server a manifest knows and `/lossy/mcp` one it doesn't.
vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const { FIXTURE_MANIFESTS } = await import('../connectors/mcp/manifests/fixtures')
  return { ...real, loadManifests: async () => [...real.MANIFESTS, ...FIXTURE_MANIFESTS] }
})

const MODERN_OPEN = `https://${HOSTS.modern}/open/mcp`
const MODERN_KEYED = `https://${HOSTS.modern}/key/mcp`
const MODERN_LOSSY = `https://${HOSTS.modern}/lossy/mcp`
const MODERN_LOSSY_KNOWN = `https://${HOSTS.modern}/lossy-known/mcp`
const MODERN_LOSSY_CATALOG = `https://${HOSTS.modern}/lossy-catalog/mcp`
const MODERN_HEADER_DRIFT = `https://${HOSTS.modern}/header-drift/mcp`
const LEGACY_OPEN = `https://${HOSTS.legacy}/mcp`
const LEGACY_SSE = `https://${HOSTS.legacy}/sse/mcp`

const ID = 'mcp:helpdesk'
const KEY_HOOK: ConnectionHooks['credentialFor'] = async () => ({
  ok: true,
  value: { credential: { header: 'X-Api-Key', value: MODERN_KEY }, cls: 'key' },
})

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = { ...objectOps }
})

const record = (accountId = ID): ConnectionRecord => w.raw(accountId) as ConnectionRecord
const put = (r: ConnectionRecord, accountId = ID) => {
  expect(checkRecord(r)).toEqual({ ok: true })
  w.store(accountId).put('record', r)
}
const reached = (url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname)
}
const toolCalls = (url: string) => reached(url).filter(e => e.rpc === 'tools/call').length

async function prepareAndConfirm(
  url: string,
  opts: { slug?: string; path?: 'none' | 'key'; modes?: Record<string, 'read' | 'write' | 'off'> } = {},
) {
  const slug = opts.slug ?? 'helpdesk'
  const accountId = `mcp:${slug}`
  const path = opts.path ?? 'none'
  const p = await G.prepareConnection(w.deps(), server, {
    actor: firstAdmin,
    slug,
    binding: binding(url, { path }),
  })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  if (path === 'key') {
    w.hooks.credentialFor = KEY_HOOK
    // A keyed connection starts in `waiting_key` until a credential is saved (`needs_review`).
    put(withCredential(record(accountId), 'key', { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, 'needs_review'), accountId)
  }
  const listed = await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId })
  expect(listed.ok, JSON.stringify(listed)).toBe(true)
  const r = record(accountId)
  const modes = opts.modes ?? { notes_write: 'write', notes_search: 'read' }
  const confirmed = await G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin,
    accountId,
    generation: r.generation,
    ifRev: r.policyRev,
    tools: Object.entries(modes).map(([name, mode]) => ({
      name,
      defHash: r.tools.find(t => t.name === name)!.defHash,
      mode,
    })),
  })
  expect(confirmed.ok, JSON.stringify(confirmed)).toBe(true)
  fx.log.clear()
  fx.modern.writes.length = 0
  fx.legacy.writes.length = 0
  return accountId
}

function writeReq(
  tool = 'notes_write',
  args: Record<string, unknown> = { folder: 'ops', text: 'ship it' },
  accountId = ID,
): Extract<ConnectionCallRequest, { kind: 'write' }> {
  const r = record(accountId)
  const t = r.tools.find(x => x.name === tool)!
  return {
    kind: 'write',
    tool,
    args,
    expect: { generation: r.generation, defHash: t.defHash, policyRev: r.policyRev, authority: 'approval' },
  }
}

/** Intercepts only `tools/call` POSTs and lets handshake/discover requests reach the fixture normally. */
function onToolCall(handler: (body: { id?: unknown }, req: Request, next: Upstream) => Promise<Response> | Response) {
  through = async (req, next) => {
    if (req.method === 'POST') {
      const parsed = (await req.clone().json().catch(() => null)) as { method?: unknown; id?: unknown } | null
      if (parsed?.method === 'tools/call') return handler(parsed, req, next)
    }
    return next(req)
  }
}

const jsonRes = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

describe.each([
  { era: 'modern' as const, url: MODERN_OPEN },
  { era: 'legacy' as const, url: LEGACY_OPEN },
])('wire counts for every branch ($era)', ({ era, url }) => {
  it('clean answer: 1 tools/call POST, ok: true, safe ref omits upstream body, which travels apart as the result', async () => {
    await prepareAndConfirm(url)
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: true, value: { kind: 'write', era } })
    expect(toolCalls(url)).toBe(1)
    expect(era === 'modern' ? fx.modern.writes : fx.legacy.writes).toHaveLength(1)
    const mapped = writeResultOf('helpdesk_notes_write', res)
    expect(mapped).toEqual({ ok: true, value: { ref: 'helpdesk_notes_write ran', result: '{"written":true,"folder":"ops"}' } })
    expect(mapped.ok && mapped.value.ref).not.toContain('written')
  })

  it("isError with text: 1 tools/call POST, an answer marked as the tool's error; the result says so and carries its text", async () => {
    await prepareAndConfirm(url)
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          ...(era === 'modern' ? { resultType: 'complete' } : {}),
          content: [{ type: 'text', text: 'upstream boom' }],
          isError: true,
        },
      })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: true, value: { kind: 'write', isError: true, era } })
    expect(toolCalls(url)).toBe(1)
    // It went out and was answered: sent, with the error named in our ref and the server's text as its result.
    expect(writeResultOf('helpdesk_notes_write', res)).toEqual({ ok: true, value: { ref: 'helpdesk_notes_write answered with an error', result: 'upstream boom', isError: true } })
    expect(record().state).toBe('live')
  })

  it('isError with no text: 1 tools/call POST, upstream_rejected, sent: unknown', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({ jsonrpc: '2.0', id: body.id, result: { ...(era === 'modern' ? { resultType: 'complete' } : {}), content: [], isError: true } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('JSON-RPC error: 1 tools/call POST, upstream_rejected, sent: unknown', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'internal boom' } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('401 on tools/call: 1 POST, credentials_rejected, sent: unknown, never retried', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'credentials_rejected' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('403 plain and 403 insufficient_scope: 1 POST each, sent: unknown, never retried', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response(null, { status: 403 })
    })
    expect(await w.core(ID).connectionCall(ID, writeReq())).toMatchObject({
      ok: false,
      error: { code: 'upstream_rejected' },
      sent: 'unknown',
    })
    expect(toolCalls(url)).toBe(1)

    fx.log.clear()
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response(null, { status: 403, headers: { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="notes:write"' } })
    })
    expect(await w.core(ID).connectionCall(ID, writeReq())).toMatchObject({
      ok: false,
      error: { code: 'scope_mismatch' },
      sent: 'unknown',
    })
    expect(toolCalls(url)).toBe(1)
    // An open connection has no sign-in to ask the scope at: nothing is remembered for one.
    expect(record().stepUp).toBeUndefined()
  })

  it('HeaderMismatch (-32020): 1 POST, definition_changed, sent: unknown, marks list stale', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({ jsonrpc: '2.0', id: body.id, error: { code: -32020, message: 'HeaderMismatch' } }, 400)
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
    expect(record().list?.complete).toBe(false)
  })

  it('input_required (state-only and with question): 1 POST each, sent: unknown', async () => {
    await prepareAndConfirm(url)
    // On 2026-07-28 modern, MRTR answers `needs_input` (never retried on a write); on 2025-11-25 legacy, MRTR is not in
    // the protocol so the SDK rejects the shape as malformed (`upstream_malformed`), still 1 POST and `sent: 'unknown'`.
    const expectedCode = era === 'modern' ? 'needs_input' : 'upstream_malformed'
    // State-only: a read would retry once, a write NEVER retries.
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({ jsonrpc: '2.0', id: body.id, result: { resultType: 'input_required', requestState: 'opaque-state-1' } })
    })
    expect(await w.core(ID).connectionCall(ID, writeReq())).toMatchObject({
      ok: false,
      error: { code: expectedCode },
      sent: 'unknown',
    })
    expect(toolCalls(url)).toBe(1)

    fx.log.clear()
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({
        jsonrpc: '2.0',
        id: body.id,
        result: { resultType: 'input_required', inputRequests: { confirm: { type: 'boolean' } } },
      })
    })
    expect(await w.core(ID).connectionCall(ID, writeReq())).toMatchObject({
      ok: false,
      error: { code: expectedCode },
      sent: 'unknown',
    })
    expect(toolCalls(url)).toBe(1)
  })

  it('timeout: 1 POST, upstream_unavailable, sent: unknown', async () => {
    w.timeoutMs = 80
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Promise<Response>((_resolve, reject) => {
        req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('lost answer (dropped stream): 1 POST, upstream_unavailable, sent: unknown', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(': keepalive\n\n'))
          c.close()
        },
      })
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('oversize answer: 1 POST, result_too_large, sent: unknown', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response('x'.repeat(MCP_MAX_BYTES + 128), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(MCP_MAX_BYTES + 128) },
      })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'result_too_large' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('malformed answer: 1 POST, upstream_malformed, sent: unknown', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response('not json at all', { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_malformed' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)
  })

  it('restart after an unclear send: 1 POST total, zero resends after DO eviction and alarm', async () => {
    await prepareAndConfirm(url)
    onToolCall(async (_body, req, next) => {
      await next(req)
      return new Response(': dropped\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(url)).toBe(1)

    // Evict the SignIn core (simulated DO restart over the same persisted store) and run its alarm.
    w.evict(ID)
    const fresh = w.core(ID)
    await fresh.alarm()
    expect(await fresh.getConnection(ID)).toMatchObject({ ok: true, value: { accountId: ID } })
    expect(toolCalls(url)).toBe(1)
  })
})

// A write's answer is kept as a read's is. Ways it could break: a long answer cut at the old 16 KiB, a
// structuredContent-only answer lost, the same JSON sent twice, or an answer past the cap refused when it went out already.
describe('a write\'s answer is kept as a read\'s (128 KB, structuredContent kept)', () => {
  const answer = (content: { type: 'text'; text: string }[], structuredContent?: Record<string, unknown>, isError = false) =>
    onToolCall(async (body, req, next) => {
      await next(req)
      return jsonRes({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', content, ...(structuredContent ? { structuredContent } : {}), ...(isError ? { isError: true } : {}) } })
    })
  const valueOf = async () => {
    const mapped = writeResultOf('helpdesk_notes_write', await w.core(ID).connectionCall(ID, writeReq()))
    expect(WriteResultSchema.safeParse(mapped).success).toBe(true)
    return mapped.ok ? mapped.value : undefined
  }
  const resultOf = async () => (await valueOf())?.result

  it('the answer\'s tool links ride beside the result: only on a reviewed server, only its link hosts, kept when the result is cut, never an error\'s', async () => {
    const link = `https://app.${FIXTURE_DOMAIN}/notes/n1`
    const structured = { note: { url: link, endpoint: `https://${HOSTS.modern}/notes/n1`, elsewhere: 'https://evil.example.com/x', body: `see ${link}/prose` } }
    await prepareAndConfirm(MODERN_LOSSY_KNOWN)
    answer([{ type: 'text', text: 'saved' }], structured)
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: true, value: { kind: 'write', links: [link] } })
    expect(writeResultOf('helpdesk_notes_write', res)).toMatchObject({ ok: true, value: { ref: 'helpdesk_notes_write ran', links: [link] } })
    // A result cut at the cap keeps its links: each was a whole value of what the server sent.
    answer([{ type: 'text', text: 'x'.repeat(WRITE_RESULT_MAX_BYTES + 1) }], structured)
    expect(await valueOf()).toMatchObject({ ref: 'helpdesk_notes_write ran', links: [link] })
    answer([{ type: 'text', text: 'Folder is locked.' }], structured, true)
    const failed = await valueOf()
    expect(failed).toMatchObject({ ref: 'helpdesk_notes_write answered with an error', isError: true })
    expect(failed).not.toHaveProperty('links')
  })

  it('a server with no review gives no tool links, whatever its answer holds', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    answer([{ type: 'text', text: 'saved' }], { url: `https://app.${FIXTURE_DOMAIN}/notes/n1` })
    const value = await valueOf()
    expect(value).toMatchObject({ ref: 'helpdesk_notes_write ran' })
    expect(value).not.toHaveProperty('links')
  })

  it('a 100 KB answer arrives whole', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const page = 'Campaign draft, section by section. '.repeat(2_850)
    expect(new TextEncoder().encode(page).length).toBeGreaterThan(100 * 1024)
    answer([{ type: 'text', text: page }])
    expect(await resultOf()).toBe(page)
  })

  it('a 300 KB answer is cut within 128 KB, its last line saying how much was left out', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    answer([{ type: 'text', text: 'x'.repeat(300 * 1024) }])
    const result = (await resultOf())!
    expect(new TextEncoder().encode(result).length).toBeLessThanOrEqual(WRITE_RESULT_MAX_BYTES)
    expect(result).toMatch(/cut here: \d+ more bytes$/)
  })

  it('structuredContent is kept: alone, beside other text, and once when a text part already is that JSON', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    answer([], { id: 'cmp_7', status: 'draft' })
    expect(await resultOf()).toBe('{"id":"cmp_7","status":"draft"}')
    answer([{ type: 'text', text: 'Saved.' }], { id: 'cmp_7' })
    expect(await resultOf()).toBe('Saved.\n\n{"id":"cmp_7"}')
    answer([{ type: 'text', text: '{"id":"cmp_7"}' }], { id: 'cmp_7' })
    expect(await resultOf()).toBe('{"id":"cmp_7"}')
  })

  it('a 70 KB answer whose text part echoes its structuredContent arrives once and whole, not cut', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const structured = { id: 'cmp_7', sections: Array.from({ length: 700 }, (_, i) => `Section ${i}: ${'draft copy '.repeat(8)}`) }
    const json = JSON.stringify(structured)
    // Fits the cap once, not twice.
    expect(new TextEncoder().encode(json).length * 2).toBeGreaterThan(WRITE_RESULT_MAX_BYTES)
    answer([{ type: 'text', text: json }], structured)
    expect(await resultOf()).toBe(json)
  })

  it('a 300 KB error answer is cut the same way and keeps its mark and its ref', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    answer([{ type: 'text', text: 'x'.repeat(300 * 1024) }], undefined, true)
    const value = (await valueOf())!
    expect(value).toMatchObject({ ref: 'helpdesk_notes_write answered with an error', isError: true })
    expect(new TextEncoder().encode(value.result!).length).toBeLessThanOrEqual(WRITE_RESULT_MAX_BYTES)
    expect(value.result).toMatch(/cut here: \d+ more bytes$/)
  })

  it('a 70 KB error whose text part echoes its structuredContent arrives once, whole and marked', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const structured = { code: 'locked', folders: Array.from({ length: 700 }, (_, i) => `Folder ${i}: ${'is locked '.repeat(8)}`) }
    const json = JSON.stringify(structured)
    expect(new TextEncoder().encode(json).length * 2).toBeGreaterThan(WRITE_RESULT_MAX_BYTES)
    answer([{ type: 'text', text: json }], structured, true)
    expect(await valueOf()).toEqual({ ref: 'helpdesk_notes_write answered with an error', result: json, isError: true })
  })
})

describe('modern fixture plants directly (lossy, header-drift, revoked key)', () => {
  it('/lossy/mcp: a write sends 1 POST and is sent: unknown; a read of a server no manifest knows is sent once too', async () => {
    await prepareAndConfirm(MODERN_LOSSY)
    const wRes = await w.core(ID).connectionCall(ID, writeReq())
    expect(wRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(MODERN_LOSSY)).toBe(1)
    // The fixture actually executed the write once before dropping the answer; no second POST ran.
    expect(fx.modern.writes).toHaveLength(1)

    // Its read is a read only on the server's word: one POST, its lost answer not asked for again (sdk.test.ts has the
    // control, a read sent twice when it may be).
    fx.log.clear()
    const rRes = await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'mug' } })
    expect(rRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(MODERN_LOSSY)).toBe(1)
  })

  it('/lossy-known/mcp: a read of a server a manifest knows is sent again when its answer is lost (2 POSTs, ok)', async () => {
    await prepareAndConfirm(MODERN_LOSSY_KNOWN)
    const rRes = await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'mug' } })
    expect(rRes.ok, JSON.stringify(rRes)).toBe(true)
    expect(toolCalls(MODERN_LOSSY_KNOWN)).toBe(2)
    // Its write still goes out once.
    fx.log.clear()
    const wRes = await w.core(ID).connectionCall(ID, writeReq())
    expect(wRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(MODERN_LOSSY_KNOWN)).toBe(1)
  })

  it('/lossy-catalog/mcp: a manifest that classes no tool makes no read ours: it is a read on the server\'s word, sent once', async () => {
    await prepareAndConfirm(MODERN_LOSSY_CATALOG)
    const rRes = await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'mug' } })
    expect(rRes).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(toolCalls(MODERN_LOSSY_CATALOG)).toBe(1)
  })

  it('/header-drift/mcp: real HeaderMismatch gives 1 POST, definition_changed, sent: unknown, no list retry', async () => {
    await prepareAndConfirm(MODERN_HEADER_DRIFT)
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'unknown' })
    expect(toolCalls(MODERN_HEADER_DRIFT)).toBe(1)
    expect(reached(MODERN_HEADER_DRIFT).filter(e => e.rpc === 'tools/list')).toHaveLength(0)
    expect(record().list?.complete).toBe(false)
  })

  it('/key/mcp with revoked key after list: 1 POST, needs_key, sent: unknown', async () => {
    await prepareAndConfirm(MODERN_KEYED, { path: 'key' })
    fx.revokeKey('modern')
    const res = await w.core(ID).connectionCall(ID, writeReq())
    expect(res).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'unknown' })
    expect(toolCalls(MODERN_KEYED)).toBe(1)
  })
})

describe.each([
  { era: 'modern' as const, url: MODERN_OPEN },
  { era: 'legacy' as const, url: LEGACY_OPEN },
])('pre-send refusals: sent: no with zero POSTs ($era)', ({ url }) => {
  it('stale generation, policyRev, pause, missing credential, refused destination, stale list; control passes', async () => {
    await prepareAndConfirm(url)
    const valid = writeReq()

    // Stale generation
    expect(
      await w.core(ID).connectionCall(ID, { ...valid, expect: { ...valid.expect, generation: valid.expect.generation + 1 } }),
    ).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(reached(url)).toEqual([])

    // Stale policyRev (e.g. a trust flip during the hold)
    const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: record().policyRev })
    expect(flipped.ok).toBe(true)
    expect(await w.core(ID).connectionCall(ID, valid)).toMatchObject({
      ok: false,
      error: { code: 'definition_changed' },
      sent: 'no',
    })
    expect(reached(url)).toEqual([])

    // Refresh pins to current policyRev for the next checks
    const current = writeReq()

    // Pause
    await w.core(ID).setPaused(ID, true)
    expect(await w.core(ID).connectionCall(ID, current)).toMatchObject({ ok: false, error: { code: 'paused' }, sent: 'no' })
    expect(reached(url)).toEqual([])
    await w.core(ID).setPaused(ID, false)

    // Update pins after pause/unpause bumped policyRev
    const afterUnpause = writeReq()

    // Refused destination via DNS returning non-public
    w.resolvePublic = async () => false
    expect(await w.core(ID).connectionCall(ID, afterUnpause)).toMatchObject({
      ok: false,
      error: { code: 'upstream_unavailable' },
      sent: 'no',
    })
    expect(reached(url)).toEqual([])
    w.resolvePublic = async () => true

    // Refused destination via private IP in binding. No write can store this binding (checkRecord
    // runs bindingRefusal), so it's put raw: a record from before that check is still refused by the call itself.
    const saved = record()
    const priv: ConnectionRecord = {
      ...saved,
      binding: { ...saved.binding, destinations: { ...saved.binding.destinations!, mcp: 'https://10.0.0.7/mcp' } },
    }
    expect(checkRecord(priv)).toEqual({ ok: false, reason: 'binding refused' })
    w.store(ID).put('record', priv)
    expect(await w.core(ID).connectionCall(ID, afterUnpause)).toMatchObject({
      ok: false,
      error: { code: 'invalid_args' },
      sent: 'no',
    })
    expect(reached(url)).toEqual([])
    put(saved)

    // Stale list
    const savedClock = w.clock.ms
    w.clock.ms += Math.max(LIST_TTL_MS, 300_000) + 1
    expect(await w.core(ID).connectionCall(ID, afterUnpause)).toMatchObject({
      ok: false,
      error: { code: 'upstream_unavailable' },
      sent: 'no',
    })
    expect(reached(url)).toEqual([])
    w.clock.ms = savedClock

    // Read-only tool called as write
    const readTool = record().tools.find(t => t.name === 'notes_search')!
    expect(
      await w.core(ID).connectionCall(ID, {
        kind: 'write',
        tool: 'notes_search',
        args: { query: 'mug' },
        expect: { generation: record().generation, defHash: readTool.defHash, policyRev: record().policyRev, authority: 'approval' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect(reached(url)).toEqual([])

    // Control: the exact same connection with valid pins succeeds with 1 POST
    expect(await w.core(ID).connectionCall(ID, afterUnpause)).toMatchObject({ ok: true, value: { kind: 'write' } })
    expect(toolCalls(url)).toBe(1)
  })

  it('missing credential: sent: no, zero POSTs', async () => {
    await prepareAndConfirm(url, { path: 'key' })
    w.hooks.credentialFor = async () => err('needs_key', 'missing')
    expect(await w.core(ID).connectionCall(ID, writeReq())).toMatchObject({
      ok: false,
      error: { code: 'needs_key' },
      sent: 'no',
    })
    expect(reached(url)).toEqual([])
  })
})

describe('legacy write starts its own session', () => {
  it.each([LEGACY_OPEN, LEGACY_SSE])('%s: each write opens a fresh session distinct from list, read, and earlier writes', async url => {
    await prepareAndConfirm(url)
    // Run a read first (creates a read session)
    const r = await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'mug' } })
    expect(r.ok).toBe(true)
    const readSession = fx.legacy.calls.at(-1)!.session
    fx.log.clear()

    // First write
    const w1 = await w.core(ID).connectionCall(ID, writeReq())
    expect(w1).toMatchObject({ ok: true, value: { kind: 'write', era: 'legacy' } })
    const w1Session = fx.legacy.calls.at(-1)!.session
    expect(w1Session).not.toBe(readSession)
    expect(reached(url).map(e => e.rpc)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
    fx.log.clear()

    // Second write: must start another fresh session, never reusing w1's
    const w2 = await w.core(ID).connectionCall(ID, writeReq())
    expect(w2).toMatchObject({ ok: true, value: { kind: 'write', era: 'legacy' } })
    const w2Session = fx.legacy.calls.at(-1)!.session
    expect(w2Session).not.toBe(w1Session)
    expect(w2Session).not.toBe(readSession)
    expect(reached(url).map(e => e.rpc)).toEqual(['initialize', 'notifications/initialized', 'tools/call'])
  })
})

describe('writeTool defense-in-depth when called directly', () => {
  it('refuses mismatched pins or throws from send() as sent: unknown', async () => {
    await prepareAndConfirm(MODERN_OPEN)
    const r = record()
    const req = writeReq()
    let called = 0
    const badGen = await writeTool({
      record: r,
      request: { ...req, expect: { ...req.expect, generation: r.generation + 1 } },
      fence: { generation: r.generation, policyRev: r.policyRev, state: r.state },
      send: async () => {
        called++
        return { ok: true, value: { kind: 'write', result: { content: [] }, dropped: 0, era: 'modern' } }
      },
    })
    expect(badGen).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(called).toBe(0)

    const threw = await writeTool({
      record: r,
      request: req,
      fence: { generation: r.generation, policyRev: r.policyRev, state: r.state },
      send: async () => {
        called++
        throw new Error('boom')
      },
    })
    expect(threw).toMatchObject({ ok: false, error: { code: 'internal' }, sent: 'unknown' })
    expect(called).toBe(1)
  })
})

describe('listWriteTools (N46)', () => {
  it('empty index answers ok([]) with zero upstream requests; run scope is refused', async () => {
    expect(await G.listWriteTools(w.deps(), run)).toEqual({
      ok: false,
      error: { code: 'invalid_args', message: 'invalid arguments: scope' },
    })
    expect(await G.listWriteTools(w.deps(), server)).toEqual({ ok: true, value: [] })
    expect(fx.log.entries).toEqual([])
  })

  it('lists only confirmed, unhidden write tools of live, unpaused connections (modern and legacy), never calls upstream', async () => {
    const id1 = await prepareAndConfirm(MODERN_OPEN, { slug: 'modernone', modes: { notes_write: 'write', notes_search: 'read', notes_read: 'off' } })
    const id2 = await prepareAndConfirm(LEGACY_OPEN, { slug: 'legacytwo', modes: { notes_write: 'write', notes_search: 'read' } })
    fx.log.clear()

    const res = await G.listWriteTools(w.deps(), server)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value).toHaveLength(2)
    for (const item of res.value) expect(WriteToolInfoSchema.safeParse(item).success).toBe(true)
    expect(res.value.map(t => ({ accountId: t.accountId, name: t.name, hubName: t.hubName, trusted: t.trusted }))).toEqual([
      { accountId: id2, name: 'notes_write', hubName: 'legacytwo_notes_write', trusted: false },
      { accountId: id1, name: 'notes_write', hubName: 'modernone_notes_write', trusted: false },
    ])
    expect(fx.log.entries).toEqual([])

    // Trust flip updates trusted and policyRev immediately
    const flipped = await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: id1, trusted: true, ifRev: record(id1).policyRev })
    expect(flipped.ok).toBe(true)
    const afterTrust = await G.listWriteTools(w.deps(), server)
    expect(afterTrust.ok && afterTrust.value.find(t => t.accountId === id1)).toMatchObject({
      trusted: true,
      policyRev: record(id1).policyRev,
    })

    // Paused connection is excluded
    await w.core(id1).setPaused(id1, true)
    const afterPause = await G.listWriteTools(w.deps(), server)
    expect(afterPause.ok && afterPause.value.map(t => t.accountId)).toEqual([id2])

    // Hidden ('changed') tool is excluded
    const r2 = record(id2)
    put({ ...r2, tools: r2.tools.map(t => (t.name === 'notes_write' ? { ...t, hidden: 'changed' } : t)) }, id2)
    const afterHide = await G.listWriteTools(w.deps(), server)
    expect(afterHide).toEqual({ ok: true, value: [] })

    // Restored and with a new key: the confirm holds, so the tool is listed again
    const rekeyed = withCredential(r2, 'key', { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, 'live')
    put(rekeyed, id2)
    expect(await G.listWriteTools(w.deps(), server)).toMatchObject({ ok: true, value: [{ accountId: id2 }] })

    // Zero upstream calls across all listWriteTools reads
    expect(fx.log.entries).toEqual([])
  })

  it('skips a broken connection without failing the list for healthy connections', async () => {
    const id1 = await prepareAndConfirm(MODERN_OPEN, { slug: 'healthy' })
    const id2 = await prepareAndConfirm(LEGACY_OPEN, { slug: 'broken' })
    w.around = async (accountId, method, fn) => {
      if (accountId === id2 && method === 'connectionOp') throw new Error('object crashed')
      return fn()
    }
    const res = await G.listWriteTools(w.deps(), server)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value.map(t => t.accountId)).toEqual([id1])
    expect(res).toMatchObject({ partial: true })
    w.around = (_accountId, _method, fn) => fn()
    expect(await G.listWriteTools(w.deps(), server)).not.toHaveProperty('partial')
  })

  it('skips a connection whose object never answers at the deadline, logs it, and leaves no timer behind', async () => {
    const id1 = await prepareAndConfirm(MODERN_OPEN, { slug: 'healthy' })
    const id2 = await prepareAndConfirm(LEGACY_OPEN, { slug: 'hung' })
    const hung = deferred()
    w.around = async (accountId, method, fn) => (accountId === id2 && method === 'connectionOp' ? hung.promise.then(fn) : fn())
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      let settled = false
      const listed = G.listWriteTools(w.deps(), server).finally(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(LIST_DEADLINE_MS - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const res = await listed
      expect(res.ok && res.value.map(t => t.accountId)).toEqual([id1])
      expect(res).toMatchObject({ ok: true, partial: true })
      expect(spy.mock.calls.map(c => String(c[0]))).toEqual([`{"event":"hub_internal","accountId":"${id2}","code":"write_tools_timeout"}`])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      hung.resolve()
      spy.mockRestore()
      vi.useRealTimers()
    }
  })

  it("one connection's tools alone never wait on another that hangs, and are a whole answer; one the index doesn't list has none", async () => {
    const id1 = await prepareAndConfirm(MODERN_OPEN, { slug: 'healthy' })
    const id2 = await prepareAndConfirm(LEGACY_OPEN, { slug: 'hung' })
    const asked: string[] = []
    w.around = async (accountId, method, fn) => {
      if (method === 'connectionOp') asked.push(accountId)
      return accountId === id2 && method === 'connectionOp' ? new Promise<never>(() => {}) : fn()
    }
    const res = await G.listWriteTools(w.deps(), server, { only: id1 })
    expect(res).toMatchObject({ ok: true, value: [{ accountId: id1, name: 'notes_write' }] })
    expect(res).not.toHaveProperty('partial')
    expect(await G.listWriteTools(w.deps(), server, { only: 'mcp:madeup' })).toEqual({ ok: true, value: [] })
    expect(asked).toEqual([id1])
    expect(await G.listWriteTools(w.deps(), server, { only: 'shopify:store' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })

  it('writeToolsOf lists 1 callable write tool when live, listed and unpaused; empty for every non-live state, unlisted or paused', () => {
    const hash = 'a'.repeat(64)
    const liveRec: ConnectionRecord = {
      v: 4,
      kind: 'mcp_runtime',
      accountId: 'mcp:slug',
      slug: 'slug',
      removed: false,
      generation: 1,
      policyRev: 2,
      binding: {
        transport: 'https',
        path: 'none',
        connector: null,
        destinations: { mcp: MODERN_OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
        key: null,
        era: 'modern',
        settings: {},
      },
      key: null,
      client: null,
      token: null,
      refresh: null,
      tools: [{
        name: 'notes_write',
        hubName: 'slug_notes_write',
        title: null,
        description: 'Add a note.',
        inputSchema: { type: 'object', properties: {} },
        readOnlyHint: false,
        defHash: hash,
        mode: 'write',
        confirmedHash: hash,
        confirmedGen: 1,
        hidden: null,
      }],
      list: null,
      trusted: false,
      paused: false,
      state: 'live',
      preparedBy: 'mem_test',
      preparedAtMs: 1,
      lastError: null,
      listed: true,
    }
    // Positive control: live, listed, unpaused with 1 callable write tool lists 1.
    expect(writeToolsOf(liveRec)).toHaveLength(1)
    // Every non-live state lists nothing.
    for (const state of ['waiting_signin', 'waiting_key', 'needs_review', 'sign_in_again', 'needs_key', 'unavailable'] as const) {
      expect(writeToolsOf({ ...liveRec, state }), state).toEqual([])
    }
    // Unlisted lists nothing.
    expect(writeToolsOf({ ...liveRec, listed: false })).toEqual([])
    // Paused lists nothing.
    expect(writeToolsOf({ ...liveRec, paused: true })).toEqual([])
  })
})

describe('exhaustive matrix and properties (fast-check)', () => {
  it('the result cut keeps whole characters: a prefix of the text, within the bytes, and as long as fits', () => {
    const bytes = (t: string) => new TextEncoder().encode(t).byteLength
    fc.assert(fc.property(fc.string({ unit: 'binary', maxLength: 200 }), fc.nat(400), (text, max) => {
      const cut = cutUtf8(text, max)
      const chars = [...text]
      const kept = [...cut].length
      expect(bytes(cut)).toBeLessThanOrEqual(max)
      expect(chars.slice(0, kept).join('')).toBe(cut)
      if (kept < chars.length) expect(bytes(chars.slice(0, kept + 1).join(''))).toBeGreaterThan(max)
    }))
  })

  it('write invariant across all 140 era x gate x outcome combinations: refused => 0 POSTs & sent: no; sent => 1 POST & (ok iff clean, else sent: unknown)', async () => {
    const eras = ['modern', 'legacy'] as const
    // `older_hash`: pinned to a definition the server has since updated. The approval follows the tool, so it is sent.
    const gates = ['pass', 'stale_gen', 'older_hash', 'stale_rev', 'paused', 'not_write', 'hidden_changed'] as const
    const sends = (gate: (typeof gates)[number]) => gate === 'pass' || gate === 'older_hash'
    const outcomes = ['ok', 'isError', 'rpc_error', '401', '403', 'header_mismatch', 'input_required_state', 'lost', 'oversize', 'malformed'] as const

    for (const era of eras) {
      for (const gate of gates) {
        for (const outcome of outcomes) {
          fx = createMcpFixtures()
          through = (req, next) => next(req)
          w = new ConnWorld(req => through(req, fx.fetch))
          w.ops = { ...objectOps }
          const url = era === 'modern' ? MODERN_OPEN : LEGACY_OPEN
          await prepareAndConfirm(url)

          let req = writeReq()
          if (gate === 'stale_gen') req = { ...req, expect: { ...req.expect, generation: req.expect.generation + 1 } }
          else if (gate === 'older_hash') req = { ...req, expect: { ...req.expect, defHash: '0'.repeat(64) } }
          else if (gate === 'stale_rev') req = { ...req, expect: { ...req.expect, policyRev: req.expect.policyRev + 1 } }
          else if (gate === 'paused') await w.core(ID).setPaused(ID, true)
          else if (gate === 'not_write') {
            const readTool = record().tools.find(t => t.name === 'notes_search')!
            req = { kind: 'write', tool: 'notes_search', args: { query: 'x' }, expect: { generation: record().generation, defHash: readTool.defHash, policyRev: record().policyRev, authority: 'approval' } }
          } else if (gate === 'hidden_changed') {
            const r = record()
            put({ ...r, tools: r.tools.map(t => (t.name === 'notes_write' ? { ...t, hidden: 'changed' } : t)) })
          }

          if (outcome !== 'ok') {
            onToolCall(async (body, request, next) => {
              await next(request)
              switch (outcome) {
                case 'isError':
                  return jsonRes({
                    jsonrpc: '2.0',
                    id: body.id,
                    result: { ...(era === 'modern' ? { resultType: 'complete' } : {}), content: [{ type: 'text', text: 'err' }], isError: true },
                  })
                case 'rpc_error':
                  return jsonRes({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'err' } })
                case '401':
                  return new Response(null, { status: 401 })
                case '403':
                  return new Response(null, { status: 403 })
                case 'header_mismatch':
                  return jsonRes({ jsonrpc: '2.0', id: body.id, error: { code: -32020, message: 'HeaderMismatch' } }, 400)
                case 'input_required_state':
                  return jsonRes({ jsonrpc: '2.0', id: body.id, result: { resultType: 'input_required', requestState: 's1' } })
                case 'lost':
                  return new Response(': dropped\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
                case 'oversize':
                  return new Response('x'.repeat(MCP_MAX_BYTES + 16), { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(MCP_MAX_BYTES + 16) } })
                case 'malformed':
                  return new Response('not-json', { status: 200, headers: { 'Content-Type': 'application/json' } })
              }
            })
          }

          const res = await w.core(ID).connectionCall(ID, req)
          const posts = toolCalls(url)
          const label = `${era}/${gate}/${outcome}`
          if (!sends(gate)) {
            expect(posts, label).toBe(0)
            expect(res.ok, label).toBe(false)
            if (!res.ok) expect(res.sent, label).toBe('no')
          } else {
            expect(posts, label).toBe(1)
            if (outcome === 'ok' || outcome === 'isError') {
              // A tool's own error with text is an answer (marked), as clean as any: it went out and was answered.
              expect(res.ok, label).toBe(true)
              if (res.ok) expect(res.value.kind === 'write' && res.value.isError === true, label).toBe(outcome === 'isError')
            } else {
              expect(res.ok, label).toBe(false)
              if (!res.ok) expect(res.sent, label).toBe('unknown')
            }
          }
        }
      }
    }
  })

  it('writeToolsOf only ever returns confirmed, unhidden write tools of live, listed, unpaused connections', () => {
    const hashA = 'a'.repeat(64)
    const hashB = 'b'.repeat(64)
    const toolForGen = (generation: number): fc.Arbitrary<ConnectionToolRecord> => {
      const callableTool: fc.Arbitrary<ConnectionToolRecord> = fc.record({
        name: fc.constantFrom('t_one', 't_two', 't_three'),
        hubName: fc.constantFrom('slug_t_one', 'slug_t_two', 'slug_t_three'),
        title: fc.constant(null),
        description: fc.constant('desc'),
        inputSchema: fc.constant({ type: 'object', properties: {} }),
        readOnlyHint: fc.constant(null),
        defHash: fc.constant(hashA),
        mode: fc.constant('write' as const),
        confirmedHash: fc.constant(hashA),
        confirmedGen: fc.constant(generation),
        hidden: fc.constant(null),
      })
      const uncallableTool: fc.Arbitrary<ConnectionToolRecord> = fc.record({
        name: fc.constantFrom('t_one', 't_two', 't_three'),
        hubName: fc.constantFrom('slug_t_one', 'slug_t_two', 'slug_t_three'),
        title: fc.constant(null),
        description: fc.constant('desc'),
        inputSchema: fc.constant({ type: 'object', properties: {} }),
        readOnlyHint: fc.constant(null),
        defHash: fc.constantFrom(hashA, hashB),
        mode: fc.constantFrom('new', 'read', 'write', 'ask', 'off'),
        confirmedHash: fc.constantFrom(hashA, hashB, null),
        confirmedGen: fc.constantFrom(1, 2, null),
        hidden: fc.constantFrom('changed', 'gone', 'rejected', null),
      })
      return fc.oneof({ weight: 4, arbitrary: callableTool }, { weight: 1, arbitrary: uncallableTool })
    }
    fc.assert(
      fc.property(
        fc.constantFrom(1, 2).chain(generation =>
          fc.record({
            generation: fc.constant(generation),
            listed: fc.boolean(),
            paused: fc.boolean(),
            trusted: fc.boolean(),
            state: fc.constantFrom('waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable'),
            policyRev: fc.integer({ min: 1, max: 10 }),
            tools: fc.array(toolForGen(generation), { minLength: 1, maxLength: 5 }),
          }),
        ),
        checkWriteToolsOf,
      ),
      { numRuns: 100 },
    )
  })

  it('a write tool confirmed in an earlier generation, for the hash it has now, is still a write tool', () => {
    // The property's shrunk counterexample from seed -770369067: a new sign-in or key moved the connection to
    // generation 2, and the tool confirmed in generation 1 keeps its confirm, as decision 0033 says.
    const tool = (hash: string, confirmedGen: number): ConnectionToolRecord => ({
      name: 't_one',
      hubName: 'slug_t_one',
      title: null,
      description: 'desc',
      inputSchema: { type: 'object', properties: {} },
      readOnlyHint: null,
      defHash: hash,
      mode: 'write',
      confirmedHash: hash,
      confirmedGen,
      hidden: null,
    })
    checkWriteToolsOf({
      generation: 2,
      listed: true,
      paused: false,
      trusted: false,
      state: 'live',
      policyRev: 1,
      tools: [tool('b'.repeat(64), 1), tool('a'.repeat(64), 2)],
    })
    expect(writeToolsOf(writeToolsRecord({ generation: 2, listed: true, paused: false, trusted: false, state: 'live', policyRev: 1, tools: [tool('b'.repeat(64), 1)] }))).toHaveLength(1)
  })
})

type WriteToolsCase = {
  generation: number
  listed: boolean
  paused: boolean
  trusted: boolean
  state: ConnectionRecord['state']
  policyRev: number
  tools: ConnectionToolRecord[]
}

function writeToolsRecord({ generation, listed, paused, trusted, state, policyRev, tools }: WriteToolsCase): ConnectionRecord {
  return {
    v: 4,
    kind: 'mcp_runtime',
    accountId: 'mcp:slug',
    slug: 'slug',
    removed: false,
    generation,
    policyRev,
    binding: { transport: 'https', path: 'none', connector: null, destinations: { mcp: MODERN_OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, key: null, era: 'modern', settings: {} },
    key: null,
    client: null,
    token: null,
    refresh: null,
    tools,
    list: null,
    trusted,
    paused,
    state,
    preparedBy: 'mem_test',
    preparedAtMs: 1,
    lastError: null,
    listed,
  }
}

/**
 * The model of `writeToolsOf`: only a live, listed, unpaused connection offers write tools, and a tool counts when it
 * is a write tool (On or Ask), unhidden, and confirmed for the definition hash it has now. The generation it was
 * confirmed in plays no part: a confirm lasts the connection's life, through a new sign-in or key.
 */
function checkWriteToolsOf(c: WriteToolsCase): void {
  const out = writeToolsOf(writeToolsRecord(c))
  if (!c.listed || c.paused || c.state !== 'live') {
    expect(out).toEqual([])
    return
  }
  const counts = (t: ConnectionToolRecord) => isWriteMode(t.mode) && t.hidden === null && t.confirmedHash !== null && t.confirmedHash === t.defHash
  expect(out).toHaveLength(c.tools.filter(counts).length)
  for (const item of out) {
    expect(WriteToolInfoSchema.safeParse(item).success).toBe(true)
    expect(item.generation).toBe(c.generation)
    expect(item.policyRev).toBe(c.policyRev)
    expect(item.trusted).toBe(c.trusted)
  }
}
