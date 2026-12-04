// #810 (taken by M4-K3): a script's read on a stale list whose refresh lists more tools than a snapshot holds (the
// 200-tool cap). The list was read whole; only holding it was refused. So the script's call is refused for that, in its
// own words (`upstream_rejected`), and the script is not spent: before, it read as "4 MiB read per script" and every
// later call in the script was refused too. Over the real connection stack and M4-F's modern fixture, its list answer
// grown past the cap on the wire.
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
import { LIST_TTL } from '../connections/snapshot'
import type { ConnectionRecord } from '../connections/record'
import { binding, ConnWorld, inhouse, server } from '../connections/testing/kit'
import { CODE_BYTES_MESSAGE, ScriptApi } from './api'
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
  expect((await G.prepareConnection(w.deps(), server, { actor: inhouse, slug: 'opn', adminMaySignIn: false, binding: binding(OPEN) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: inhouse, accountId: ID })).ok).toBe(true)
  const r = record()
  expect((await G.confirmConnectionTools(w.deps(), server, { actor: inhouse, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'notes_search', defHash: r.tools.find(t => t.name === 'notes_search')!.defHash, mode: 'read' }] })).ok).toBe(true)
  expect((await G.setTrusted(w.deps(), server, { actor: inhouse, accountId: ID, trusted: true, ifRev: record().policyRev })).ok).toBe(true)
}

function apiFor(): ScriptApi {
  const shopify = { graphql: async () => ok({ data: null }) }
  const deps: ReadyGatewayDeps = {
    registry: buildRegistry(connectors as readonly HubConnector[]),
    isConfigured: () => true,
    shopifyFor: () => shopify,
    nowMs: () => w.clock.ms,
    isReady: async () => ({ ready: true, policies: [] }),
    mcpFor: () => ({ call: async () => ok({ content: [] }) }),
    connections: connectionReads(w.deps(), true),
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

describe('a refresh past the 200-tool cap inside a script (#810)', () => {
  it('is refused as the server\'s list, not as the script\'s bytes, and the script reads on', async () => {
    await connect()
    const api = apiFor()
    growLists(CONNECTION_CAPS.snapshotTools)
    w.clock.ms += LIST_TTL_MS + 1
    const refused = await api.call('opn', 'notes_search', { query: 'fern' }).then(() => 'reached', (e: Error) => e.message)
    expect(refused).toMatch(/^upstream_rejected: /)
    expect(refused).not.toBe(CODE_BYTES_MESSAGE)
    expect(toolCalls()).toEqual([])
    // The script isn't spent: once the list fits again (and the failed list's back-off has passed), its next call reads.
    through = (req, next) => next(req)
    w.clock.ms += LIST_TTL.retryAfterFailureMs
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
    expect(toolCalls()).toHaveLength(1)
  })

  it('the control: a list grown by 10 tools is stored and the call reads', async () => {
    await connect()
    const api = apiFor()
    growLists(10)
    w.clock.ms += LIST_TTL_MS + 1
    expect(await api.call('opn', 'notes_search', { query: 'fern' })).toMatchObject({ dropped: 0 })
  })
})
