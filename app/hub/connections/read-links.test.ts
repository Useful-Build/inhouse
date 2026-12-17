// A connection read's tool links (connectors/mcp/manifests `toolLinksOf`), through the ReadGateway, the connection's own
// object, connectionCall and the fixture servers. Ways it could go wrong, written first:
//  - a server no manifest reviews, or a host its manifest doesn't name, gives links;
//  - the links are lost when the answer is cut at the cap (the cut rebuilds the answer);
//  - a script's read or a tool's own error carries links.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { FIXTURE_DOMAIN, HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import * as G from './gateway'
import { objectOps } from './hooks'
import { connectionReads } from './read'
import { MAX_RESULT_BYTES } from '../registry/registry'
import type { ConnectionRecord } from './record'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'

// The node project ships the deployable manifests; these tests also see the fixtures', as the workers project does, so
// `/lossy-known/mcp` is a server whose review names a link host and `/open/mcp` one no manifest knows.
vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const { FIXTURE_MANIFESTS } = await import('../connectors/mcp/manifests/fixtures')
  return { ...real, loadManifests: async () => [...real.MANIFESTS, ...FIXTURE_MANIFESTS] }
})

const KNOWN = `https://${HOSTS.modern}/lossy-known/mcp`
const UNKNOWN = `https://${HOSTS.modern}/open/mcp`
const LINK = `https://app.${FIXTURE_DOMAIN}/notes/n1`
const STRUCTURED = { notes: [{ url: LINK, api: `https://${HOSTS.modern}/notes/n1`, elsewhere: 'https://evil.example.com/x', body: `see ${LINK}/prose` }] }

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (slug: string): ConnectionRecord => w.raw(`mcp:${slug}`) as ConnectionRecord
async function ready(slug: string, url: string) {
  const p = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: binding(url) })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  const t = await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: `mcp:${slug}` })
  expect(t.ok, JSON.stringify(t)).toBe(true)
  const r = record(slug)
  const c = await G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId: `mcp:${slug}`, generation: r.generation, ifRev: r.policyRev,
    tools: [{ name: 'notes_search', defHash: r.tools.find(x => x.name === 'notes_search')!.defHash, mode: 'read' }],
  })
  expect(c.ok, JSON.stringify(c)).toBe(true)
}
/** Every `tools/call` is answered with `result` instead of the fixture's own. */
const answering = (result: Record<string, unknown>) => async (req: Request, next: Upstream) => {
  const body = req.method === 'POST' ? ((await req.clone().json().catch(() => null)) as { id?: unknown; method?: string } | null) : null
  if (body?.method !== 'tools/call') return next(req)
  return Response.json({ jsonrpc: '2.0', id: body.id, result: { resultType: 'complete', ...result } })
}
const reads = () => connectionReads(w.deps(), undefined)

describe("a read's tool links", () => {
  it('a reviewed server\'s answer carries its links on the reviewed host only; the texts are as before', async () => {
    await ready('notes', KNOWN)
    through = answering({ content: [{ type: 'text', text: 'One note.' }], structuredContent: STRUCTURED })
    expect(await reads().call('notes_notes_search', { query: 'fern' })).toEqual({ ok: true, value: { texts: ['One note.'], structuredContent: STRUCTURED, dropped: 0, links: [LINK] } })
  })

  it('a server no manifest reviews gives none', async () => {
    await ready('open', UNKNOWN)
    through = answering({ content: [{ type: 'text', text: 'One note.' }], structuredContent: STRUCTURED })
    const r = await reads().call('open_notes_search', { query: 'fern' })
    expect(r).toMatchObject({ ok: true, value: { texts: ['One note.'] } })
    expect(r.ok && 'links' in r.value).toBe(false)
  })

  it('an answer cut at the cap keeps its links', async () => {
    await ready('notes', KNOWN)
    through = answering({ content: [{ type: 'text', text: 'Row. '.repeat(60_000) }], structuredContent: STRUCTURED })
    const r = await reads().call('notes_notes_search', { query: 'fern' })
    expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true)
    if (!r.ok) return
    expect(r.value.texts.at(-1)).toMatch(/^cut here: \d+ more bytes$/)
    expect(new TextEncoder().encode(JSON.stringify({ ...r.value, links: undefined })).byteLength).toBeLessThanOrEqual(MAX_RESULT_BYTES)
    expect(r.value.links).toEqual([LINK])
  })

  it("a tool's own error and a script's read carry none", async () => {
    await ready('notes', KNOWN)
    through = answering({ content: [{ type: 'text', text: 'Invalid query.' }], structuredContent: STRUCTURED, isError: true })
    const failed = await reads().call('notes_notes_search', { query: 'fe' })
    expect(failed).toMatchObject({ ok: true, value: { isError: true } })
    expect(failed.ok && 'links' in failed.value).toBe(false)
    through = answering({ content: [{ type: 'text', text: 'One note.' }], structuredContent: STRUCTURED })
    const script = await reads().call('notes_notes_search', { query: 'fern' }, { budget: { bytes: 4 * 1024 * 1024, ms: 20_000 } })
    expect(script).toMatchObject({ ok: true, value: { texts: ['One note.'] } })
    expect(script.ok && 'links' in script.value).toBe(false)
  })
})
