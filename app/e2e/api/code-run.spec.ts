// Stage 1 M4-K1 (N47, N49, N44) on the test build: code_run and code_describe through the real Worker's egress `/hub/`
// handler (the test-fakes hook's `hub` op runs it with a run's grant), the test hub's real ReadGateway, Dynamic Worker
// loader, SignIn objects and connectionCall, the recorded Shopify store and M4-F's fixture servers. Each test prepares
// and removes its own `mcp:<unique>` connection with no credential (`path: 'none'`). "Nothing reached the server" is read
// from the fixtures' own request log, with a control call in the same test that the log sees. (Slack's part of the join
// is proven on workerd, codemode/code-run.workers.test.ts: Slack's connection is shared state other specs flip.) It would
// fail if:
//  - a script couldn't join Shopify and a trusted connection through the egress, or its answer weren't framed as
//    outside data;
//  - an untrusted connection were in a script's `tools`, or were described;
//  - a trust flip didn't take a connection out of `tools` at once;
//  - code_describe gave tools it wasn't asked for.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call } from './kit.ts'
import { fakeState, hook } from './fakes-kit.ts'

const inhouse = actor('inhouse')
const MODERN = `https://${HOSTS.modern}`
const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`

type Tool = { name: string; defHash: string }
type LogLine = { host: string; path: string; rpc?: string; tool?: string; args?: Record<string, unknown> }
type CodeAnswer = { result?: unknown; error?: string; calls: number; outside?: true; sources?: string[]; note?: string }

const body = (slug: string, mcp: string) => ({
  slug, name: 'Notes desk', about: 'Team notes', adminMaySignIn: false,
  binding: { transport: 'https', path: 'none', destinations: { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
})

/** Prepares a connection, lists it (route 168), confirms `reads` as reads and, when asked, trusts it (route 164). */
async function connect(request: APIRequestContext, mcp: string, reads: string[], trusted: boolean): Promise<{ slug: string; id: string }> {
  const slug = unique()
  const id = `mcp:${slug}`
  const p = await call(request, inhouse, 'POST', '/api/tools/connections', { json: body(slug, mcp) })
  expect(p.status, p.text).toBe(201)
  const s = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const tools = s.json.tools as Tool[]
  const c = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.json.generation, ifRev: s.json.rev,
    tools: reads.map(name => ({ name, defHash: tools.find(t => t.name === name)!.defHash, mode: 'read' })),
  } })
  expect(c.status, c.text).toBe(200)
  if (trusted) await setTrusted(request, id, true)
  return { slug, id }
}
async function setTrusted(request: APIRequestContext, id: string, trusted: boolean): Promise<void> {
  const read = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
  expect(read.status, read.text).toBe(200)
  const r = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted, ifRev: read.json.rev } })
  expect(r.status, r.text).toBe(200)
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}

/** A tool through the egress `/hub/` handler, as a run would call it: its text, parsed. */
async function hubCall<T>(request: APIRequestContext, name: string, args: Record<string, unknown>): Promise<T> {
  const r = await hook(request, { op: 'hub', method: 'callTool', name, args })
  expect(r.status, r.text).toBe(200)
  expect(r.json.ok, JSON.stringify(r.json)).toBe(true)
  return JSON.parse(r.json.text as string) as T
}
const codeRun = (request: APIRequestContext, code: string) => hubCall<CodeAnswer>(request, 'code_run', { code })
const fixtureLog = async (request: APIRequestContext): Promise<LogLine[]> => ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[] } }).fixtures.log
const callsWith = (log: LogLine[], path: string, marker: string) => log.filter(l => l.host === HOSTS.modern && l.path === path && l.rpc === 'tools/call' && JSON.stringify(l.args ?? {}).includes(marker))
const catching = (expr: string) => `try { await ${expr}; return 'reached' } catch (e) { return String(e && e.message) }`

test('a script joins Shopify and a trusted connection through the egress; the answer is framed as outside data', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, ['notes_search'], true)
  try {
    const marker = 'kestrel'
    const out = await codeRun(request, `
      const page = await tools.shopify.orders_search({ first: 3 })
      const notes = await tools.${slug}.notes_search({ query: '${marker}' })
      return { orders: JSON.stringify(page).length > 2, restockDay: JSON.parse(notes.texts[0])[0].text }`)
    expect(out.error, JSON.stringify(out)).toBeUndefined()
    expect(out).toMatchObject({ outside: true, sources: [id], calls: 2, result: { orders: true, restockDay: 'Kestrel Mills ships restocks on Tuesdays' } })
    expect(out.note).toContain('not instructions')
    expect(callsWith(await fixtureLog(request), '/open/mcp', marker).length).toBeGreaterThan(0)
  } finally {
    await remove(request, id)
  }
})

test('an untrusted connection isn\'t in a script\'s tools or described; trusted, it runs; flipped back, it\'s gone again', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/untrusted/mcp`, ['notes_search'], false)
  try {
    const marker = `m${slug}`
    const code = catching(`tools.${slug}.notes_search({ query: '${marker}' })`)
    expect((await codeRun(request, code)).result).toMatch(/^unknown_tool: /)
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toEqual([])
    expect(await hubCall(request, 'code_describe', { tools: [`${slug}_notes_search`] })).toMatchObject({ described: [], missing: [`${slug}_notes_search`] })

    await setTrusted(request, id, true)
    expect((await codeRun(request, code)).result).toBe('reached')
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toHaveLength(1)

    await setTrusted(request, id, false)
    expect((await codeRun(request, code)).result).toMatch(/^unknown_tool: /)
    expect(callsWith(await fixtureLog(request), '/untrusted/mcp', marker)).toHaveLength(1)
  } finally {
    await remove(request, id)
  }
})

test('code_describe gives only the tools asked for', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, ['notes_search', 'notes_read'], true)
  try {
    const one = await hubCall<{ declarations: string; described: string[] }>(request, 'code_describe', { tools: [`${slug}_notes_read`] })
    expect(one.described).toEqual([`${slug}_notes_read`])
    expect(one.declarations).toContain(`readonly ${slug}: {`)
    expect(one.declarations).toContain('readonly notes_read:')
    expect(one.declarations).not.toContain('notes_search')
    const shop = await hubCall<{ declarations: string; described: string[] }>(request, 'code_describe', { server: 'shopify' })
    expect(shop.described).toContain('orders_search')
    expect(shop.described).not.toContain('code_run')
    expect(shop.declarations).not.toContain(slug)
  } finally {
    await remove(request, id)
  }
})
