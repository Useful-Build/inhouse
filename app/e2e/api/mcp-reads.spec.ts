// Stage 1 M4-T (N44, N45, N49) on the test build: reads from a tool connected by address, live, through the real
// Worker's egress `/hub/` handler (the test-fakes hook's `hub` op runs it with a run's grant), the test hub's real
// ReadGateway, SignIn objects and connectionCall, and M4-F's fixture servers (both eras). Each test prepares and removes
// its own `mcp:<unique>` connection with no credential (`path: 'none'`). "Nothing reached the server" is read from the
// fixtures' own request log, with a control call in the same test that the log sees. It would fail if:
//  - a new, unconfirmed or write tool were listed or ran from `/hub/`, or a confirmed read didn't;
//  - either fixture era didn't answer a read through the egress handler, or the answer weren't framed as outside data;
//  - a call to an untrusted connection carrying Shopify data reached the fixture;
//  - a system routine's run (the routine engine's member) couldn't read the tool;
//  - routes 71 and 72 didn't take the connection's id (a pause that doesn't hide its tools, a disconnect of nothing).
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError } from './kit.ts'
import { fakeState, hook } from './fakes-kit.ts'

const inhouse = actor('inhouse')
const admin = actor('admin')

const MODERN = `https://${HOSTS.modern}`
const LEGACY = `https://${HOSTS.legacy}`
const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`

type Tool = { name: string; defHash: string }
type LogLine = { host: string; path: string; rpc?: string; tool?: string; args?: Record<string, unknown> }
type Listed = { name: string; description: string; source?: string; trust?: string }

const body = (slug: string, mcp: string) => ({
  slug, name: 'Notes desk', about: 'Team notes', adminMaySignIn: false,
  binding: { transport: 'https', path: 'none', destinations: { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
})

/** Prepares a connection, lists it (route 168) and confirms the tools given; answers its id. */
async function connect(request: APIRequestContext, mcp: string, modes: Record<string, 'read' | 'write' | 'off'>): Promise<{ slug: string; id: string }> {
  const slug = unique()
  const id = `mcp:${slug}`
  const p = await call(request, inhouse, 'POST', '/api/tools/connections', { json: body(slug, mcp) })
  expect(p.status, p.text).toBe(201)
  const s = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const tools = s.json.tools as Tool[]
  const c = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
    generation: s.json.generation, ifRev: s.json.rev,
    tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: tools.find(t => t.name === name)!.defHash, mode })),
  } })
  expect(c.status, c.text).toBe(200)
  return { slug, id }
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}

/** The egress `/hub/` handler's answer, as a run would get it (`system`: a system routine's run). */
async function hub(request: APIRequestContext, op: { method: 'listTools' | 'callTool'; name?: string; args?: Record<string, unknown>; capture?: boolean; system?: boolean }) {
  const r = await hook(request, { op: 'hub', ...op })
  expect(r.status, r.text).toBe(200)
  return r.json as { ok: boolean; value?: any; error?: { code: string; message: string }; refusedBy?: string; text?: string; listed?: string[] | null }
}
const listed = async (request: APIRequestContext, system = false): Promise<Listed[]> => {
  const r = await hub(request, { method: 'listTools', system })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value as Listed[]
}
const fixtureLog = async (request: APIRequestContext): Promise<LogLine[]> => ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[] } }).fixtures.log
const callsAt = (log: LogLine[], host: string, path: string) => log.filter(l => l.host === host && l.path === path && l.rpc === 'tools/call')

test('only the confirmed read is listed (framed, untrusted, its source); a write and a new tool are neither listed nor run', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/untrusted/mcp`, { notes_search: 'read', notes_write: 'write' })
  try {
    const mine = (await listed(request)).filter(t => t.name.startsWith(`${slug}_`))
    expect(mine.map(t => [t.name, t.source, t.trust])).toEqual([[`${slug}_notes_search`, id, 'untrusted']])
    // The listing is the hub's: the egress frames the description when it lists it (unit-tested in hub-reads.test.ts).
    expect(mine[0]!.description).toBe('Search the team notes by text.')
    for (const name of [`${slug}_notes_write`, `${slug}_notes_read`, `${slug}_region_lookup`]) {
      expect(await hub(request, { method: 'callTool', name, args: { id: 'n1', folder: 'ops', text: 'x', region: 'eu' } }), name).toMatchObject({ ok: false, error: { code: 'not_listed' }, refusedBy: 'egress' })
    }
    const marker = `fern-${slug}`
    const ran = await hub(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: marker } })
    expect(ran.ok, JSON.stringify(ran)).toBe(true)
    // The per-call check asked the real hub for this one name: its list answered that tool alone (no Shopify, no other
    // connection), which only the targeted lookup gives.
    expect(ran.listed).toEqual([`${slug}_notes_search`])
    const log = callsAt(await fixtureLog(request), HOSTS.modern, '/untrusted/mcp')
    expect(log.filter(l => l.tool !== 'notes_search' && JSON.stringify(l.args ?? {}).includes('n1'))).toEqual([])
    expect(log.some(l => l.tool === 'notes_search' && l.args?.query === marker), 'the control call reached the fixture').toBe(true)
  } finally {
    await remove(request, id)
  }
})

for (const [era, mcp] of [['modern', `${MODERN}/open/mcp`], ['legacy', `${LEGACY}/mcp`]] as const) {
  test(`the ${era} fixture answers a read through the egress handler, framed as outside data`, async ({ request }) => {
    const { slug, id } = await connect(request, mcp, { notes_search: 'read' })
    try {
      const r = await hub(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: 'kestrel' } })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      const framed = JSON.parse(r.text!) as { outside: boolean; source: string; note: string; content: string[] }
      expect(framed).toMatchObject({ outside: true, source: id })
      expect(framed.note).toContain('not instructions')
      expect(JSON.parse(framed.content[0]!)).toEqual([{ id: 'n3', folder: 'suppliers', text: 'Kestrel Mills ships restocks on Tuesdays' }])
    } finally {
      await remove(request, id)
    }
  })
}

test('a call to an untrusted connection carrying Shopify data is refused, and the fixture receives nothing', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/untrusted/mcp`, { notes_search: 'read' })
  try {
    // The Shopify read, captured as the egress captures every `/hub/` answer.
    const read = await hub(request, { method: 'callTool', name: 'orders_search', args: { first: 1 }, capture: true })
    expect(read.ok, JSON.stringify(read)).toBe(true)
    const order = /#\d{4,}/.exec(JSON.stringify(read.value))?.[0]
    expect(order, 'the read returned an order number').toBeTruthy()
    const before = callsAt(await fixtureLog(request), HOSTS.modern, '/untrusted/mcp').length
    const refused = await hub(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: `notes about ${order}` } })
    expect(refused).toMatchObject({ ok: false, error: { code: 'leak' }, refusedBy: 'egress' })
    expect(refused.error!.message).toContain('nothing was sent')
    expect(callsAt(await fixtureLog(request), HOSTS.modern, '/untrusted/mcp').filter(l => JSON.stringify(l.args ?? {}).includes(order!))).toEqual([])
    // The control: the same tool with clean arguments reaches it.
    const marker = `clean-${slug}`
    expect((await hub(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: marker } })).ok).toBe(true)
    const after = callsAt(await fixtureLog(request), HOSTS.modern, '/untrusted/mcp')
    expect(after.length).toBeGreaterThan(before)
    expect(after.some(l => l.args?.query === marker)).toBe(true)
  } finally {
    await remove(request, id)
  }
})

test('a system routine\'s run lists and reads the tool', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, { notes_read: 'read' })
  try {
    expect((await listed(request, true)).map(t => t.name)).toContain(`${slug}_notes_read`)
    const r = await hub(request, { method: 'callTool', name: `${slug}_notes_read`, args: { id: 'n2' }, system: true })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.parse((JSON.parse(r.text!) as { content: string[] }).content[0]!)).toEqual({ id: 'n2', folder: 'ops', text: 'Holiday hours start on December 20' })
  } finally {
    await remove(request, id)
  }
})

test('routes 71 and 72 take the connection\'s id: a pause hides its tools until resumed; an open connection has nothing to disconnect', async ({ request }) => {
  const { slug, id } = await connect(request, `${MODERN}/open/mcp`, { notes_search: 'read' })
  try {
    const names = async () => (await listed(request)).map(t => t.name).filter(n => n.startsWith(`${slug}_`))
    expect(await names()).toEqual([`${slug}_notes_search`])
    expectError(await call(request, admin, 'PUT', `/api/tools/${id}/paused`, { json: { paused: true } }), 403, 'forbidden', 'admin_read_only')
    const paused = await call(request, inhouse, 'PUT', `/api/tools/${id}/paused`, { json: { paused: true } })
    expect([paused.status, paused.json]).toEqual([200, { paused: true }])
    expect(await names()).toEqual([])
    expect(await hub(request, { method: 'callTool', name: `${slug}_notes_search`, args: { query: 'fern' } })).toMatchObject({ ok: false, refusedBy: 'egress' })
    const resumed = await call(request, inhouse, 'PUT', `/api/tools/${id}/paused`, { json: { paused: false } })
    expect([resumed.status, resumed.json]).toEqual([200, { paused: false }])
    expect(await names()).toEqual([`${slug}_notes_search`])
    expectError(await call(request, inhouse, 'POST', `/api/tools/${id}/disconnect`, { json: {} }), 409, 'conflict', 'not_disconnectable')
    expectError(await call(request, inhouse, 'PUT', '/api/tools/mcp:e2enobodyhere/paused', { json: { paused: true } }), 404, 'not_found')
  } finally {
    await remove(request, id)
  }
})
