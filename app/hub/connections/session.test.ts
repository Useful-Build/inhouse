// Reads on a 2025 server share the session the connection's last read left (call.ts over connectors/mcp/sdk.ts
// `EraCache`), against the fixture servers. Every count is read from the fixture's own request log.
// Ways it can fail (each turns a test here red): every read running its own handshake; a session kept across a pause,
// past its idle limit, after a read that failed on it or under a token since renewed; a session the server dropped
// failing the read.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { SESSION_IDLE_MS } from '../connectors/mcp/sdk'
import type { Upstream } from '../oauth/http'
import * as G from './gateway'
import { objectOps } from './hooks'
import type { ConnectionRecord } from './record'
import { callFresh } from './snapshot'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'

const URL_2025 = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const reached = () => fx.log.for(HOSTS.legacy, '/mcp')
const count = (rpc: string) => reached().filter(e => e.rpc === rpc).length
const read = () => w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_read', args: { id: 'n1' } })
/** A read as the read path makes it: the list refreshed first when stale. */
const freshRead = () => {
  const core = w.core(ID)
  return callFresh({ read: () => record(), now: () => w.clock.ms, call: req => core.connectionCall(ID, req), commit: () => null }, { kind: 'read', tool: 'notes_read', args: { id: 'n1' } })
}

/** Connected, `notes_read` confirmed a read, and one read made: how many handshakes that took. */
async function live(): Promise<number> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(URL_2025, { path: 'none' }) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })).ok).toBe(true)
  const tool = record().tools.find(t => t.name === 'notes_read')!
  expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: record().generation, ifRev: record().policyRev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
  expect(await read()).toMatchObject({ ok: true })
  return count('initialize')
}

describe('reads on a 2025 server share one session', () => {
  it('the second read sends only its call; a pause, an idle session or a failed read starts a new one', async () => {
    const first = await live()
    const before = reached().length
    expect(await read()).toMatchObject({ ok: true })
    expect(reached().slice(before).map(e => e.rpc)).toEqual(['tools/call'])
    // A pause is a new policy: the read after it starts its own session, and the next read reuses that.
    await w.core(ID).setPaused(ID, true)
    await w.core(ID).setPaused(ID, false)
    expect(await read()).toMatchObject({ ok: true })
    expect(await read()).toMatchObject({ ok: true })
    expect(count('initialize')).toBe(first + 1)
    // Idle past the limit: not offered again (the list is stale by then too: its refresh has its own session, on the
    // era the first list found).
    w.clock.ms += SESSION_IDLE_MS
    expect(await freshRead()).toMatchObject({ ok: true })
    expect([count('initialize'), count('server/discover')]).toEqual([first + 3, 1])
    // A read that fails on the kept session drops it.
    through = async (req, next) => ((await req.clone().text()).includes('"tools/call"') ? new Response('', { status: 500 }) : next(req))
    expect(await read()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    through = (req, next) => next(req)
    expect(await read()).toMatchObject({ ok: true })
    expect(count('initialize')).toBe(first + 4)
  })

  it('a renewed token starts its own session: the kept one is offered only with the token it was made under', async () => {
    const first = await live()
    // A sign-in's token, as the record holds it (sealed): the call's mark is its key id and nonce, never its text.
    const withToken = (iv: string) => w.store(ID).put('record', { ...record(), binding: { ...record().binding, path: 'key' }, token: { kid: 'k1', iv, ct: 'c' } })
    w.hooks.credentialFor = async () => ({ ok: true, value: { credential: { header: 'X-Api-Key', value: 'any' }, cls: 'key' } })
    withToken('n1')
    expect(await read()).toMatchObject({ ok: true })
    expect(await read()).toMatchObject({ ok: true })
    expect(count('initialize')).toBe(first + 1)
    withToken('n2')
    expect(await read()).toMatchObject({ ok: true })
    expect(await read()).toMatchObject({ ok: true })
    expect(count('initialize')).toBe(first + 2)
  })

  it('a session the server no longer knows: the read starts a new one and is sent once more, and the next read reuses that', async () => {
    const first = await live()
    fx.legacy.sessions.clear()
    const before = reached().length
    expect(await read()).toMatchObject({ ok: true })
    expect(reached().slice(before).map(e => e.rpc)).toEqual(['tools/call', 'initialize', 'notifications/initialized', 'tools/call'])
    expect(await read()).toMatchObject({ ok: true })
    expect([count('initialize'), count('tools/call')]).toEqual([first + 1, 4])
  })
})
