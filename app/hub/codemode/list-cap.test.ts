// A script's read on a stale list whose refresh lists more tools than a snapshot holds. The list was read whole and
// is stored up to the cap, the tools already held first, so the script's call reads on and the script is not spent
// (a list past the cap once read as "4 MiB read per script" and refused every later call in the script too). Over the
// real connection stack and the modern fixture, its list answer grown past the cap on the wire.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope } from '../index/contract'
import { CONNECTION_CAPS } from '../index/contract'
import { ok } from '../index/errors'
import type { Upstream } from '../oauth/http'
import { buildRegistry, type HubConnector, type ReadyGatewayDeps } from '../registry/registry'
import { connectors } from '../connectors/index'
import * as G from '../connections/gateway'
import { objectOps } from '../connections/hooks'
import { connectionReads } from '../connections/read'
import type { ConnectionRecord } from '../connections/record'
import { binding, ConnWorld, firstAdmin, server } from '../connections/testing/kit'
import { ScriptApi } from './api'
import { scriptTools } from './tools-binding'

const OPEN = `https://${HOSTS.modern}/open/mcp`
const run: CallerScope = { kind: 'run', runId: 'run-cap', principalId: 'p-1', requestId: 'req-cap' }
const ID = 'mcp:opn'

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
const toolCalls = () => fx.log.for(HOSTS.modern, '/open/mcp').filter(e => e.rpc === 'tools/call')

async function connect(): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'opn', binding: binding(OPEN) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })).ok).toBe(true)
  const r = record()
  expect((await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: r.tools.find(t => t.name === 'notes_search')!.defHash, mode: 'read' }] })).ok).toBe(true)
  expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: record().policyRev })).ok).toBe(true)
}

function apiFor(): ScriptApi {
  const shopify = { graphql: async () => ok({ data: null }) }
  const deps: ReadyGatewayDeps = {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    shopifyFor: () => shopify,
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true }),
    connections: connectionReads(w.deps(), undefined),
  }
  return new ScriptApi(shopify, '2026-10', {}, scriptTools(deps, run))
}

/** Every list from now on carries `extra` more tools on its last page (a well-formed list). */
function growLists(extra: number): void {
  through = async (req, next) => {
    const list = (await req.clone().text()).includes('"tools/list"')
    const res = await next(req)
    if (!list) return res
    const body = (await res.json()) as { result: { tools: unknown[]; nextCursor?: string } }
    // The list's last page only (the fixture pages it): each name once.
    if (body.result.nextCursor !== undefined) return new Response(JSON.stringify(body), { status: res.status, headers: res.headers })
    for (let i = 0; i < extra; i += 1) body.result.tools.push({ name: `extra_${i}`, description: 'x', inputSchema: { type: 'object' } })
    const headers = new Headers(res.headers)
    headers.delete('Content-Length')
    return new Response(JSON.stringify(body), { status: res.status, headers })
  }
}

describe('a refresh past the snapshot\'s tool cap inside a script', () => {
  it('is stored up to the cap with the tool in use kept, the rest counted, and the script reads on', async () => {
    await connect()
    const api = apiFor()
    const before = record().tools.length
    growLists(CONNECTION_CAPS.snapshotTools)
    w.clock.ms += LIST_TTL_MS + 1
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
    expect(toolCalls()).toHaveLength(1)
    const r = record()
    expect(r.tools).toHaveLength(CONNECTION_CAPS.snapshotTools)
    expect(r.notStored).toBe(before)
    expect(r.tools.find(t => t.name === 'notes_search')).toMatchObject({ mode: 'read', hidden: null })
    expect(r.lastError).toBeNull()
    // The script isn't spent: its next call reads too.
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
    expect(toolCalls()).toHaveLength(2)
  })

  it('the control: a list grown by 10 tools is stored and the call reads', async () => {
    await connect()
    const api = apiFor()
    growLists(10)
    w.clock.ms += LIST_TTL_MS + 1
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
  })
})
