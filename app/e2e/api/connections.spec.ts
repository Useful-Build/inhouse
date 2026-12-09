// Stage 1 M4-R2 (N35; section 6 of the M4 plan) on the test build: routes 160 to 169 and 171 through the real Worker,
// its access matrix and the test hub's real SignIn objects. Each test prepares and removes its own `mcp:<unique>`
// connection. A sign-in round trip runs with no browser: the test-fakes hook's `authorize` op has the fixture login
// server's "person" approve the authorize address the start answered, and the redirect it gives is replayed as the
// caller. It would fail if:
//  - a Member prepared, edited, removed or read a connection, or reached any step of the ladder or its return;
//  - an Admin couldn't run the whole ladder (detect, prepare, sign in or key, check, confirm,
//    trust, pause, disconnect, remove), or an Admin's sign-in came back anywhere but the brand's host;
//  - a sign-in someone started could be finished by someone else;
//  - a read worked between the login and the confirm;
//  - the Tools list didn't show a prepared connection with the hub's state, or still showed a removed one;
//  - a removed connection left no tombstone, or its copy, its lines or its detail outlived it at the hub;
//  - a step left no audit line naming who did it.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectConflict, expectError, me, withNewAdmin } from './kit.ts'
import type { Actor, Reply } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { hook } from './fakes-kit.ts'

const admin = actor('admin')
const member = actor('memberA')

/** A slug no other test or run takes. */
const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
const open = `https://${HOSTS.modern}/open/mcp`
const body = (slug: string, over: Record<string, unknown> = {}) => ({
  slug, name: 'Probe desk', about: 'Tickets and replies',
  binding: { transport: 'https', path: 'none', destinations: { mcp: open, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  ...over,
})

async function prepare(request: APIRequestContext, slug: string, over: Record<string, unknown> = {}) {
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: body(slug, over) })
  expect(r.status, r.text).toBe(201)
  return r.json as Record<string, any>
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}
const linesFor = (mark: number, id: string) => auditAfter(mark).filter(l => l.target_id === id)

test('a Member can\'t prepare, edit, remove or read', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await prepare(request, slug)
  try {
    const mark = auditMax()
    expectError(await call(request, member, 'POST', '/api/tools/connections', { json: body(unique()) }), 403, 'forbidden')
    expectError(await call(request, member, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: made.rev, name: 'Taken over' } }), 403, 'forbidden')
    expectError(await call(request, member, 'DELETE', `/api/tools/connections/${id}`), 403, 'forbidden')
    expectError(await call(request, member, 'GET', `/api/tools/connections/${id}`), 403, 'forbidden')
    // Nothing changed: an Admin reads it as it was, and no line names it.
    const r = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ name: 'Probe desk', rev: made.rev })
    expect(linesFor(mark, id)).toEqual([])
  } finally {
    await remove(request, id)
  }
})

test('prepare, read, list on the Tools page, edit and remove: the hub\'s word throughout, a tombstone at the end', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const adminId = (await me(request, admin)).memberId as string
  const mark = auditMax()
  const made = await prepare(request, slug)
  try {
    expect(made).toMatchObject({
      id, slug, name: 'Probe desk', about: 'Tickets and replies', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null,
      trusted: false, paused: false, state: 'needs_review', list: null,
    })
    expect(made.destinations).toMatchObject({ mcp: open })

    // An Admin reads it (route 162); the Tools page lists it with the hub's state, not in `connected`.
    const read = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
    expect(read.status, read.text).toBe(200)
    expect(read.json).toMatchObject({ id, name: 'Probe desk', state: 'needs_review', trusted: false })
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.status, page.text).toBe(200)
    expect(page.json.details[id]).toMatchObject({ accountId: id, name: 'Probe desk', desc: 'Tickets and replies', paused: false, connection: { id, state: 'needs_review', path: 'none', trusted: false, changed: 0 } })
    expect(page.json.connected).not.toContain(id)
    expect(readSql('SELECT name, state, removed FROM tool_connections WHERE account_id = ?', id)).toEqual([{ name: 'Probe desk', state: 'needs_review', removed: null }])

    // Edit: the text alone, checked against the hub's revision, which doesn't move; a stale one changes nothing.
    const edited = await call(request, admin, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: 1, name: 'Desk' } })
    expect(edited.status, edited.text).toBe(200)
    expect(edited.json).toMatchObject({ name: 'Desk', rev: 1 })
    // A valid revision the record never reached: past the shape check, refused as stale.
    // The 409 carries the record as it is now: the edit above, never the refused name.
    expect(expectConflict(await call(request, admin, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: edited.json.rev + 1, name: 'Late' } }))).toMatchObject({ id, name: 'Desk', rev: 1 })

    // Remove: the hub forgets it, the copy keeps a tombstone, and nothing lists it.
    const removed = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect(removed.status, removed.text).toBe(200)
    expect(removed.json).toEqual({ revoked: true })
    expectError(await call(request, admin, 'GET', `/api/tools/connections/${id}`), 404, 'not_found')
    expect((await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)).status).toBe(404)
    const after = await call(request, member, 'GET', '/api/tools')
    expect(Object.keys(after.json.details)).not.toContain(id)
    expect(readSql('SELECT name, removed FROM tool_connections WHERE account_id = ?', id)).toEqual([{ name: 'Desk', removed: 'removed' }])
    // The removed name can be prepared again: a new connection at a later generation, with this prepare's words.
    const again = await prepare(request, slug)
    expect(again).toMatchObject({ id, name: 'Probe desk', state: 'needs_review', trusted: false, list: null })
    expect(again.generation).toBeGreaterThan(1)
    expect(readSql('SELECT name, removed FROM tool_connections WHERE account_id = ?', id)).toEqual([{ name: 'Probe desk', removed: null }])

    expect(linesFor(mark, id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['connection.prepared', adminId, { accountId: id, transport: 'https', path: 'none', generation: 1 }],
      ['connection.changed', adminId, { accountId: id, changed: ['name'] }],
      ['connection.removed', adminId, { accountId: id, revoked: true }],
      ['connection.prepared', adminId, { accountId: id, transport: 'https', path: 'none', generation: again.generation }],
    ])
  } finally {
    await remove(request, id)
  }
})

// ---------- an Admin runs every step; a Member none ----------

const MODERN = `https://${HOSTS.modern}`
/** A sign-in server whose login fixture offers registration (no ID page), so the hub registers with both return addresses. */
const SIGNIN = `${MODERN}/as/reg-only/mcp`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
/** The hub's configured brand return address in the test hub (wrangler.hub.test.jsonc), written out by hand. */
const BRAND_RETURN = 'https://brand.example.com/api/connect/callback'
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }

const detail = async (request: APIRequestContext, id: string) => {
  const r = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { state: string; generation: number; rev: number }
}
const startSignIn = (request: APIRequestContext, id: string, who: Actor) => call(request, who, 'POST', `/api/tools/connections/${id}/signin/start`, { json: {} })
const giveKey = (request: APIRequestContext, id: string, who: Actor) => call(request, who, 'PUT', `/api/tools/connections/${id}/credential`, { json: { kind: 'key', key: HELPDESK_KEY } })
/** The fixture login server's "person" approves the authorize address: the redirect it answers (the return, with code and state). */
async function approve(request: APIRequestContext, authorizeUrl: string): Promise<URL> {
  const r = await hook(request, { op: 'authorize', url: authorizeUrl })
  expect(r.status, r.text).toBe(200)
  expect(r.json.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(300)
  expect(r.json.status).toBeLessThan(400)
  return new URL(r.json.location as string)
}
/** Route 69 with the return's path and query, as the caller. */
const comeBack = (request: APIRequestContext, back: URL, who: Actor): Promise<Reply> => call(request, who, 'GET', `${back.pathname}${back.search}`)
async function hubOp(request: APIRequestContext, op: { method: 'listTools' | 'callTool'; name?: string; args?: Record<string, unknown> }) {
  const r = await hook(request, { op: 'hub', ...op })
  expect(r.status, r.text).toBe(200)
  return r.json as { ok: boolean; value?: { name: string }[]; error?: { code: string }; refusedBy?: string }
}
const actionsBy = (mark: number, id: string) => linesFor(mark, id).filter(l => l.action !== 'connection.tool_changed').map(l => [l.action, l.actor_id])

test('an Admin runs the whole ladder on a sign-in: detect, prepare, sign in on the brand\'s host, check, confirm, trust, pause, remove', async ({ request }) => {
  const adminId = (await me(request, admin)).memberId as string
  const mark = auditMax()
  const d = await call(request, admin, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  expect(d.json).toMatchObject({ outcome: 'signin', destinations: { mcp: SIGNIN } })
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes', about: 'Team notes', binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin' })
    const started = await startSignIn(request, id, admin)
    expect(started.status, started.text).toBe(200)
    // The hub's own return address for an Admin: the brand's.
    expect(new URL(started.json.authorizeUrl).searchParams.get('redirect_uri')).toBe(BRAND_RETURN)
    const back = await approve(request, started.json.authorizeUrl)
    expect(`${back.origin}${back.pathname}`).toBe(BRAND_RETURN)
    const done = await comeBack(request, back, admin)
    expect(done.status, done.text).toBe(303)
    expect(done.headers.location).toBe('/tools/mcp?connected=1')
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review' })

    // Between the login and the confirm, no read: nothing of it is listed.
    const name = `${slug}_notes_search`
    expect((await hubOp(request, { method: 'listTools' })).value!.map(t => t.name).filter(n => n.startsWith(`${slug}_`))).toEqual([])

    const checked = await call(request, admin, 'POST', `/api/tools/connections/${id}/check`, { json: {} })
    expect(checked.status, checked.text).toBe(200)
    const s = await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`)
    expect(s.status, s.text).toBe(200)
    const tool = (s.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_search')!
    const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: s.json.generation, ifRev: s.json.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] } })
    expect(confirmed.status, confirmed.text).toBe(200)
    expect(await detail(request, id)).toMatchObject({ state: 'live' })
    expect((await hubOp(request, { method: 'listTools' })).value!.map(t => t.name)).toContain(name)

    const { rev } = await detail(request, id)
    const trusted = await call(request, admin, 'PUT', `/api/tools/connections/${id}/trusted`, { json: { trusted: true, ifRev: rev } })
    expect(trusted.status, trusted.text).toBe(200)
    const paused = await call(request, admin, 'PUT', `/api/tools/${id}/paused`, { json: { paused: true } })
    expect([paused.status, paused.json]).toEqual([200, { paused: true }])
    const gone = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect(gone.status, gone.text).toBe(200)

    // Every step is in the audit log, each by the Admin (the check writes nothing).
    expect(actionsBy(mark, id)).toEqual([
      ['connection.prepared', adminId], ['tools.connect_start', adminId], ['tools.connect', adminId], ['connection.tools_confirmed', adminId],
      ['connection.trusted', adminId], ['tools.pause', adminId], ['connection.removed', adminId],
    ])
  } finally {
    await remove(request, id)
  }
})

test('an Admin gives a key and disconnects, each line naming them', async ({ request }) => {
  const adminId = (await me(request, admin)).memberId as string
  const mark = auditMax()
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Help desk', about: 'Tickets',
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    const given = await giveKey(request, id, admin)
    expect(given.status, given.text).toBe(204)
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review' })
    const cut = await call(request, admin, 'POST', `/api/tools/${id}/disconnect`, { json: {} })
    expect(cut.status, cut.text).toBe(200)
    expect(actionsBy(mark, id)).toEqual([['connection.prepared', adminId], ['connection.credential', adminId], ['tools.disconnect', adminId]])
  } finally {
    await remove(request, id)
  }
})

test('a Member is refused on every step: the ladder, a read included, the credential and the return', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Help desk', about: 'Tickets',
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    const mark = auditMax()
    const routes: [string, string, unknown?][] = [
      ['POST', '/api/tools/connections/detect', { url: SIGNIN }],
      ['POST', '/api/tools/connections', body(unique())],
      ['GET', `/api/tools/connections/${id}`],
      ['PUT', `/api/tools/connections/${id}`, { ifRev: 1, name: 'Mine' }],
      ['PUT', `/api/tools/connections/${id}/trusted`, { trusted: true, ifRev: 1 }],
      ['POST', `/api/tools/connections/${id}/signin/start`, {}],
      ['PUT', `/api/tools/connections/${id}/credential`, { kind: 'key', key: HELPDESK_KEY }],
      ['POST', `/api/tools/connections/${id}/check`, {}],
      ['PUT', `/api/tools/connections/${id}/tools`, { generation: 1, ifRev: 1, tools: [] }],
      ['DELETE', `/api/tools/connections/${id}`],
      ['PUT', `/api/tools/${id}/paused`, { paused: true }],
      ['POST', `/api/tools/${id}/disconnect`, {}],
      ['GET', '/api/connect/callback?code=c&state=s'],
    ]
    for (const [method, path, json] of routes) expectError(await call(request, member, method, path, json === undefined ? {} : { json }), 403, 'forbidden')
    // The one read a Member makes (row 168): the tools and their permissions, for the tool page's Permissions tab.
    const tools = await call(request, member, 'GET', `/api/tools/connections/${id}/tools`)
    expect(tools.status, tools.text).toBe(200)
    expect(tools.json).toMatchObject({ generation: 1, tools: [] })
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_key' })
    expect(linesFor(mark, id)).toEqual([])
  } finally {
    await remove(request, id)
  }
})

test('a sign-in an Admin started can\'t be finished by someone else', async ({ request }) => {
  const d = await call(request, admin, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes', about: 'Team notes', binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  try {
    // The state binds the member, and it's spent by whoever presents it: another Admin presenting the
    // Admin's return is refused, the Admin can't finish it after, and the connection still waits.
    const first = await startSignIn(request, id, admin)
    expect(first.status, first.text).toBe(200)
    const back = await approve(request, first.json.authorizeUrl)
    const stolen = await withNewAdmin(request, 'signin-other', other => comeBack(request, back, other))
    expect(stolen.status, stolen.text).toBe(303)
    expect(stolen.headers.location).toMatch(/connect_error=/)
    expect((await comeBack(request, back, admin)).headers.location).toMatch(/connect_error=/)
    expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin' })
    expectError(await comeBack(request, back, member), 403, 'forbidden')
    // The control: the same Admin's fresh sign-in goes through.
    const again = await startSignIn(request, id, admin)
    expect(again.status, again.text).toBe(200)
    expect((await comeBack(request, await approve(request, again.json.authorizeUrl), admin)).headers.location).toBe('/tools/mcp?connected=1')
    expect(await detail(request, id)).toMatchObject({ state: 'needs_review' })
  } finally {
    await remove(request, id)
  }
})
