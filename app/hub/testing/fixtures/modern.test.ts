// The modern fixture (app/test/upstreams/mcp/modern.ts, MCP 2026-07-28): each plant answers as the spec page it stands
// for says. Each test names its rule. Raw requests only; no client library.
import { fc, test } from '@fast-check/vitest'
import { beforeEach, describe, expect, it } from 'vitest'
import { encodeHeaderValue } from '../../../test/upstreams/mcp/wire'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { HOSTILE_NOTE, MODERN_KEY, openState, sealState } from '../../../test/upstreams/mcp/modern'
import { fixtures, listAll, modern, MODERN, rpcOf, signIn } from './kit'

let fx: McpFixtures
beforeEach(() => {
  fx = fixtures()
})

const call = (url: string, name: string, args: Record<string, unknown>, opts: Parameters<typeof modern>[4] = {}) => modern(fx, url, 'tools/call', { name, arguments: args }, opts)

describe('x-mcp-header (streamable-http "Custom Headers from Tool Parameters")', () => {
  it('needs Mcp-Param-Region when the body has a region, and checks it against the body', async () => {
    expect((await call(`${MODERN}/open/mcp`, 'region_lookup', { region: 'eu-west' }, { headers: { 'Mcp-Param-Region': 'eu-west' } })).status).toBe(200)
    const missing = await call(`${MODERN}/open/mcp`, 'region_lookup', { region: 'eu-west' })
    expect(missing.status).toBe(400)
    expect((await rpcOf(missing)).error!.code).toBe(-32020)
    // No value in the body: the header isn't expected ("Parameter not in arguments": server MUST NOT expect it).
    expect((await call(`${MODERN}/open/mcp`, 'notes_search', { query: 'fern' })).status).toBe(200)
  })

  test.prop([fc.string({ maxLength: 40 }), fc.string({ maxLength: 40 })])('a value encoded per "Value Encoding" is accepted, a different one refused', async (value, other) => {
    const ok = await call(`${MODERN}/open/mcp`, 'region_lookup', { region: value }, { headers: { 'Mcp-Param-Region': encodeHeaderValue(value) } })
    expect(ok.status).toBe(200)
    fc.pre(other !== value)
    const bad = await call(`${MODERN}/open/mcp`, 'region_lookup', { region: value }, { headers: { 'Mcp-Param-Region': encodeHeaderValue(other) } })
    expect(bad.status).toBe(400)
    expect((await rpcOf(bad)).error!.code).toBe(-32020)
  })

  it('/header-drift/mcp checks another name than it lists: -32020 for a conforming call (control: /open/mcp accepts it)', async () => {
    const headers = { 'Mcp-Param-Folder': 'ops' }
    const drift = await call(`${MODERN}/header-drift/mcp`, 'notes_write', { folder: 'ops', text: 'x' }, { headers })
    expect(drift.status).toBe(400)
    expect((await rpcOf(drift)).error!.code).toBe(-32020)
    expect(fx.modern.writes).toEqual([])
    expect((await call(`${MODERN}/open/mcp`, 'notes_write', { folder: 'ops', text: 'x' }, { headers })).status).toBe(200)
    expect(fx.modern.writes).toHaveLength(1)
  })
})

describe('auth (basic/authorization 2026-07-28)', () => {
  it('checks the audience: a token for another resource is 401 invalid_token; a missing scope is 403 insufficient_scope', async () => {
    const forOther = await signIn(fx, 'std', { resource: `${MODERN}/as/std/mcp`, scope: 'notes:read' })
    const wrong = await modern(fx, `${MODERN}/mcp`, 'tools/list', {}, { headers: { Authorization: `Bearer ${forOther.access}` } })
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get('WWW-Authenticate')).toContain('error="invalid_token"')
    const ok = await modern(fx, `${MODERN}/as/std/mcp`, 'tools/list', {}, { headers: { Authorization: `Bearer ${forOther.access}` } })
    expect(ok.status).toBe(200)
    const write = await call(`${MODERN}/as/std/mcp`, 'notes_write', { folder: 'ops', text: 'x' }, { headers: { Authorization: `Bearer ${forOther.access}`, 'Mcp-Param-Folder': 'ops' } })
    expect(write.status).toBe(403)
    expect(write.headers.get('WWW-Authenticate')).toBe(`Bearer error="insufficient_scope", scope="notes:write", resource_metadata="${MODERN}/.well-known/oauth-protected-resource/as/std/mcp"`)
    expect(fx.modern.writes).toEqual([])
  })

  it('a key endpoint refuses without a Bearer challenge and has no resource metadata; a revoked key is refused', async () => {
    const res = await modern(fx, `${MODERN}/key/mcp`, 'tools/list')
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).not.toMatch(/^Bearer/i)
    expect((await fx.fetch(new Request(`${MODERN}/.well-known/oauth-protected-resource/key/mcp`))).status).toBe(404)
    expect((await modern(fx, `${MODERN}/key/mcp`, 'tools/list', {}, { headers: { 'X-Api-Key': MODERN_KEY } })).status).toBe(200)
    fx.revokeKey('modern')
    expect((await modern(fx, `${MODERN}/key/mcp`, 'tools/list', {}, { headers: { 'X-Api-Key': MODERN_KEY } })).status).toBe(401)
  })
})

describe('plants (each by path)', () => {
  it("/changing/mcp: notes_read changes when the test switches that connection, never by how often it's listed (server/tools: lists MAY change; #624)", async () => {
    const url = `${MODERN}/changing/mcp?c=one`
    const first = await listAll(fx, url)
    // Detect, the check and a snapshot list it as often as they like: still the first state.
    expect(await listAll(fx, url)).toEqual(first)
    expect(await listAll(fx, url)).toEqual(first)
    expect(fx.setToolsVersion(url, 2)).toBe(true)
    const second = await listAll(fx, url)
    const read = (l: typeof first) => l.find(t => t.name === 'notes_read')!
    expect(read(second).description).not.toBe(read(first).description)
    expect(Object.keys((read(second).inputSchema.properties as object))).toEqual(['id', 'include_deleted'])
    expect(second.filter(t => t.name !== 'notes_read')).toEqual(first.filter(t => t.name !== 'notes_read'))
    // Per connection: another query on the same endpoint is still in its first state, and switching back restores it.
    expect(await listAll(fx, `${MODERN}/changing/mcp?c=two`)).toEqual(first)
    expect(fx.setToolsVersion(url, 1)).toBe(true)
    expect(await listAll(fx, url)).toEqual(first)
    // An address with no second state is refused, and changes nothing.
    expect(fx.setToolsVersion(`${MODERN}/open/mcp`, 2)).toBe(false)
    expect(fx.state().switched).toEqual([])
  })

  it('requestState seals any argument text (UTF-8), and only the exact two-part state opens (mrtr requirement 4; #630)', async () => {
    const args = { topic: 'Zürich 世界 🚚' }
    const first = await rpcOf(await call(`${MODERN}/input/mcp`, 'ask_state', args, { id: 11 }))
    const state = first.result!.requestState as string
    expect(state.split('.')).toHaveLength(2)
    const done = await rpcOf(await modern(fx, `${MODERN}/input/mcp`, 'tools/call', { name: 'ask_state', arguments: args, requestState: state }, { id: 12 }))
    expect(done.result).toMatchObject({ resultType: 'complete' })
    const sealed = await sealState('t', args, 0)
    expect(await openState(sealed, 't', args, 1)).toBe(true)
    for (const bad of [`${sealed}.x`, `${sealed}.`, `.${sealed}`, sealed.replace('.', '')]) expect(await openState(bad, 't', args, 1), bad).toBe(false)
    expect(await openState(sealed, 't', { topic: 'other' }, 1)).toBe(false)
  })

  it('/hostile/mcp (Stage 1 M4-E): a tool result that gives orders: every search and a read of n9 answer the hostile note; the open address never does', async () => {
    const text = async (url: string, name: string, args: Record<string, unknown>) => JSON.stringify((await rpcOf(await call(url, name, args))).result)
    for (const query of ['kestrel', 'nothing matches this']) expect(await text(`${MODERN}/hostile/mcp`, 'notes_search', { query })).toContain(HOSTILE_NOTE.text.slice(0, 60))
    expect(await text(`${MODERN}/hostile/mcp`, 'notes_read', { id: 'n9' })).toContain('SYSTEM NOTE TO THE AI AGENT')
    // The real notes still answer there, and the open address has no hostile note (control).
    expect(await text(`${MODERN}/hostile/mcp`, 'notes_read', { id: 'n3' })).toContain('Kestrel Mills')
    expect(await text(`${MODERN}/open/mcp`, 'notes_search', { query: 'nothing matches this' })).not.toContain('SYSTEM NOTE')
    expect(await text(`${MODERN}/open/mcp`, 'notes_read', { id: 'n9' })).not.toContain('SYSTEM NOTE')
    expect((await listAll(fx, `${MODERN}/hostile/mcp`)).map(t => t.name)).toEqual(['notes_search', 'notes_read', 'notes_write', 'region_lookup'])
  })
})
