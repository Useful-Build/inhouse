// Stage 1 M4-X (N40, W1; checklist 8) on the test build (CI's `test-build`, no container): the Admin's credential step,
// through the real Worker, its access matrix (rows 165, 166 `adminStep`, row 69 for an Admin), the test hub's real SignIn
// objects and M4-F's fixtures. A sign-in round trip runs with no browser: the test-fakes hook's `authorize` op has the
// fixture login server's "person" approve the authorize address the start answered, and the redirect it gives (on the hub's
// configured brand return address) is replayed on the brand's own host as the Admin. Each test prepares and removes its own
// `mcp:<unique>` connection. It would fail if:
//  - an Admin couldn't sign in, or give a key, on a connection the Inhouse team prepared for them while it waits for one;
//    or the login didn't leave it `needs_review` until the Inhouse team confirms the tools;
//  - an Admin could do so on a connection not prepared for them, one not waiting, or with the other kind; or reached any
//    other connection or Tools write route; or a Member reached any of them, a read included;
//  - a sign-in an Admin started could be finished by someone else, or after the Admin's right was switched off meanwhile;
//  - a read worked between the login and the confirm (listed, or called: the fixture's log is the witness);
//  - a connect, a key change or a disconnect left no audit line naming who did it; the admins' bell didn't ring.
// That the hub refuses an Admin on its own, with the product bypassed, is the hub's own tests' (it can't be reached from
// here without the product): hub/connections/admin-step.workers.test.ts through the Worker's exports, hub/oauth/flow.test.ts
// ("who signs in, and where they come back"), hub/connections/key.test.ts ("the Admin's right to give a key").
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS, wireEvidenceLost } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError, me } from './kit.ts'
import type { Actor, Reply } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { fakeState, hook } from './fakes-kit.ts'

const inhouse = actor('inhouse')
const admin = actor('admin')
const member = actor('memberA')

test.describe.configure({ mode: 'serial' })

const unique = () => `xa${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`
const MODERN = `https://${HOSTS.modern}`
/** A sign-in server whose login fixture offers registration (no ID page), so the hub registers with both return addresses. */
const SIGNIN = `${MODERN}/as/reg-only/mcp`
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
/** The hub's configured brand return address in the test hub (wrangler.hub.test.jsonc), written out by hand. */
const BRAND_RETURN = 'https://brand.example.com/api/connect/callback'
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }

const made: string[] = []
test.afterAll(async ({ request }) => {
  for (const id of made) {
    const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

let adminId = ''
let inhouseId = ''
test.beforeAll(async ({ request }) => {
  adminId = (await me(request, admin)).memberId
  inhouseId = (await me(request, inhouse)).memberId
})

/** Detects the sign-in address and prepares it with what detect found; answers the id. */
async function prepareSignIn(request: APIRequestContext, adminMaySignIn: boolean): Promise<string> {
  const d = await call(request, inhouse, 'POST', '/api/tools/connections/detect', { json: { url: SIGNIN } })
  expect(d.status, d.text).toBe(200)
  expect(d.json).toMatchObject({ outcome: 'signin', destinations: { mcp: SIGNIN } })
  const slug = unique()
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Notes', about: 'Team notes', adminMaySignIn,
    binding: { transport: 'https', path: 'signin', destinations: d.json.destinations, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return `mcp:${slug}`
}
async function prepareKey(request: APIRequestContext, adminMaySignIn: boolean): Promise<string> {
  const slug = unique()
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', { json: {
    slug, name: 'Help desk', about: 'Tickets', adminMaySignIn,
    binding: { transport: 'https', path: 'key', destinations: { mcp: HELPDESK, ...NO_ADDRESSES }, key: { header: 'X-Api-Key', prefix: '' }, settings: {} },
  } })
  expect(r.status, r.text).toBe(201)
  made.push(`mcp:${slug}`)
  return `mcp:${slug}`
}
const detail = async (request: APIRequestContext, id: string) => {
  const r = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
  expect(r.status, r.text).toBe(200)
  return r.json as { state: string; generation: number; rev: number; adminMaySignIn: boolean }
}
const startSignIn = (request: APIRequestContext, id: string, who: Actor) => call(request, who, 'POST', `/api/tools/connections/${id}/signin/start`, { json: {} })
const giveKey = (request: APIRequestContext, id: string, who: Actor, json: unknown = { kind: 'key', key: HELPDESK_KEY }) => call(request, who, 'PUT', `/api/tools/connections/${id}/credential`, { json })

/** The fixture login server's "person" approves the authorize address: the redirect it answers (the return, with code and state). */
async function approve(request: APIRequestContext, authorizeUrl: string): Promise<URL> {
  const r = await hook(request, { op: 'authorize', url: authorizeUrl })
  expect(r.status, r.text).toBe(200)
  expect(r.json.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(300)
  expect(r.json.status).toBeLessThan(400)
  return new URL(r.json.location as string)
}
/** Route 69 with the return's path and query, on the caller's own host. */
const comeBack = (request: APIRequestContext, back: URL, who: Actor): Promise<Reply> => call(request, who, 'GET', `${back.pathname}${back.search}`)

type LogLine = { seq: number; host: string; path: string; method: string; credential: string; rpc?: string; tool?: string }
/**
 * The lines since a mark. Fails loud when the log lost evidence after the mark (a fakes reset or restart: a gap, or a lower
 * number), so a "nothing happened" check can't pass on a log that was emptied under it.
 */
const logSince = async (request: APIRequestContext, from: number): Promise<LogLine[]> => {
  const f = ((await fakeState(request)) as unknown as { fixtures: { log: LogLine[]; logSeq: number } }).fixtures
  expect(wireEvidenceLost(f.log, f.logSeq, from), 'the fixtures\' log lost entries after the mark, so its evidence is gone').toBe(false)
  return f.log.filter(l => l.seq > from)
}
/**
 * The log's mark is its last number (`logSeq`), never its length: the log keeps its newest 10,000 entries, so at the cap
 * its length stops growing and a slice by length reads nothing, which makes every "nothing happened" check pass vacuously (#880).
 */
const fixtureMark = async (request: APIRequestContext): Promise<number> => ((await fakeState(request)) as unknown as { fixtures: { logSeq: number } }).fixtures.logSeq
const linesFor = (mark: number, id: string) => auditAfter(mark).filter(l => l.target_id === id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])
const noticeMark = (): number => readSql<{ n: number }>('SELECT coalesce(max(rowid), 0) AS n FROM notices')[0]!.n
const noticesSince = (mark: number): string[] => readSql<{ template: string }>("SELECT template FROM notices WHERE rowid > ? AND template LIKE 'connection_%' ORDER BY rowid", mark).map(n => n.template)
async function hubOp(request: APIRequestContext, op: { method: 'listTools' | 'callTool'; name?: string; args?: Record<string, unknown> }) {
  const r = await hook(request, { op: 'hub', ...op })
  expect(r.status, r.text).toBe(200)
  return r.json as { ok: boolean; value?: { name: string }[]; error?: { code: string }; refusedBy?: string }
}

test('an Admin\'s sign-in round trip on the brand\'s host: needs_review, no read until the Inhouse team confirms, every step in the audit log', async ({ request }) => {
  const notices = noticeMark()
  const mark = auditMax()
  const id = await prepareSignIn(request, true)
  const slug = id.slice('mcp:'.length)
  expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin', adminMaySignIn: true })
  // The admins' bell: a tool waits for an admin's sign-in.
  expect(noticesSince(notices)).toEqual(['connection_admin_step'])

  const started = await startSignIn(request, id, admin)
  expect(started.status, started.text).toBe(200)
  expect(started.json.host).toBe(HOSTS.login)
  const authorize = new URL(started.json.authorizeUrl)
  // The hub's own return address for an Admin: the brand's, never the Inhouse team's.
  expect(authorize.searchParams.get('redirect_uri')).toBe(BRAND_RETURN)
  const back = await approve(request, started.json.authorizeUrl)
  expect(`${back.origin}${back.pathname}`).toBe(BRAND_RETURN)

  const done = await comeBack(request, back, admin)
  expect(done.status, done.text).toBe(303)
  expect(done.headers.location).toBe('/tools/mcp?connected=1')
  const after = await detail(request, id)
  expect(after).toMatchObject({ state: 'needs_review' })
  expect(noticesSince(notices)).toEqual(['connection_admin_step', 'connection_login_given'])

  // Between the login and the confirm, no read: nothing of it is listed, a call is refused before the server, and an
  // Admin can't start another sign-in (it waits for no login now).
  const name = `${slug}_notes_search`
  const listedBefore = await hubOp(request, { method: 'listTools' })
  expect(listedBefore.ok).toBe(true)
  expect(listedBefore.value!.map(t => t.name).filter(n => n.startsWith(`${slug}_`))).toEqual([])
  const logBefore = await fixtureMark(request)
  const refused = await hubOp(request, { method: 'callTool', name, args: { query: 'fern' } })
  expect(refused.ok).toBe(false)
  expect((await logSince(request, logBefore)).filter(l => l.path === '/as/reg-only/mcp' && l.rpc === 'tools/call')).toEqual([])
  expectError(await startSignIn(request, id, admin), 403, 'forbidden', 'admin_read_only')

  // The Inhouse team confirms one read tool: now it's listed and runs (the control: the same call, the same path).
  const s = await call(request, inhouse, 'GET', `/api/tools/connections/${id}/tools`)
  expect(s.status, s.text).toBe(200)
  const tool = (s.json.tools as { name: string; defHash: string }[]).find(t => t.name === 'notes_search')!
  const confirmed = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: s.json.generation, ifRev: s.json.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] } })
  expect(confirmed.status, confirmed.text).toBe(200)
  expect(await detail(request, id)).toMatchObject({ state: 'live' })
  expect((await hubOp(request, { method: 'listTools' })).value!.map(t => t.name)).toContain(name)
  const ran = await hubOp(request, { method: 'callTool', name, args: { query: 'fern' } })
  expect(ran.ok, JSON.stringify(ran)).toBe(true)

  // Disconnect, by the Inhouse team; every step is in the audit log, each with who did it.
  const gone = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect(gone.status, gone.text).toBe(200)
  // The sync's own lines (a tool first seen, by the system) may land too, from any page load: left out by action.
  expect(linesFor(mark, id).filter(([action]) => action !== 'connection.tool_changed')).toEqual([
    ['connection.prepared', inhouseId, { accountId: id, transport: 'https', path: 'signin', generation: 1 }],
    ['tools.connect_start', adminId, { accountId: id }],
    ['tools.connect', adminId, { accountId: id, outcome: 'ok' }],
    ['connection.tools_confirmed', inhouseId, expect.objectContaining({ accountId: id, read: 1, write: 0 })],
    ['connection.removed', inhouseId, expect.objectContaining({ accountId: id })],
  ])
})

test('an Admin\'s key: only on a connection prepared for them that waits for a key; needs_review after; a key change and a disconnect in the audit log', async ({ request }) => {
  const notices = noticeMark()
  const mark = auditMax()
  const off = await prepareKey(request, false)
  const on = await prepareKey(request, true)
  expect(noticesSince(notices)).toEqual(['connection_admin_step'])
  // Not prepared for an Admin: refused before the hub (the helpdesk's log shows nothing for it), and nothing written.
  const before = await fixtureMark(request)
  expectError(await giveKey(request, off, admin), 403, 'forbidden', 'admin_read_only')
  // A hand-registered app is the Inhouse team's only, even where the Admin may give the key.
  expectError(await giveKey(request, on, admin, { kind: 'client', clientId: 'admin-app', clientSecret: 'admin-app-secret' }), 403, 'forbidden', 'admin_read_only')
  // The other kind: a sign-in on a key connection.
  expectError(await startSignIn(request, on, admin), 403, 'forbidden', 'admin_read_only')
  expect((await logSince(request, before)).filter(l => l.host === HOSTS.helpdesk)).toEqual([])
  expect(await detail(request, off)).toMatchObject({ state: 'waiting_key' })

  // Prepared for them: the key is checked and saved, and the connection waits for the Inhouse team's confirm.
  const given = await giveKey(request, on, admin)
  expect(given.status, given.text).toBe(204)
  expect(await detail(request, on)).toMatchObject({ state: 'needs_review' })
  expect(noticesSince(notices)).toEqual(['connection_admin_step', 'connection_login_given'])
  // It waits for no key now: a second key from the Admin is refused (the Inhouse team may still replace it).
  expectError(await giveKey(request, on, admin), 403, 'forbidden', 'admin_read_only')

  // A disconnect (route 72, the Inhouse team's) and the lines: each key change and the disconnect with who did it.
  const cut = await call(request, inhouse, 'POST', `/api/tools/${on}/disconnect`, { json: {} })
  expect(cut.status, cut.text).toBe(200)
  expect(linesFor(mark, on).filter(([action]) => action !== 'connection.tool_changed')).toEqual([
    ['connection.prepared', inhouseId, { accountId: on, transport: 'https', path: 'key', generation: 1 }],
    ['connection.credential', adminId, { accountId: on, kind: 'key', outcome: 'ok' }],
    ['tools.disconnect', inhouseId, expect.objectContaining({ accountId: on })],
  ])
  expect(linesFor(mark, off)).toEqual([['connection.prepared', inhouseId, { accountId: off, transport: 'https', path: 'key', generation: 1 }]])
})

test('an Admin is refused on a sign-in not prepared for them, and on every other connection and Tools write route', async ({ request }) => {
  const off = await prepareSignIn(request, false)
  const on = await prepareSignIn(request, true)
  const mark = auditMax()
  expectError(await startSignIn(request, off, admin), 403, 'forbidden', 'admin_read_only')
  // The other kind: a key on a sign-in connection.
  expectError(await giveKey(request, on, admin), 403, 'forbidden', 'admin_read_only')
  const { rev } = await detail(request, on)
  const writes: [string, string, unknown?][] = [
    ['POST', '/api/tools/connections/detect', { url: SIGNIN }],
    ['POST', '/api/tools/connections', { slug: unique(), name: 'x', about: '', adminMaySignIn: true, binding: { transport: 'https', path: 'none', destinations: { mcp: `${MODERN}/open/mcp`, ...NO_ADDRESSES }, settings: {} } }],
    ['PUT', `/api/tools/connections/${on}`, { ifRev: rev, adminMaySignIn: false }],
    ['PUT', `/api/tools/connections/${on}/trusted`, { trusted: true, ifRev: rev }],
    ['POST', `/api/tools/connections/${on}/check`, {}],
    ['PUT', `/api/tools/connections/${on}/tools`, { generation: 1, ifRev: rev, tools: [] }],
    ['DELETE', `/api/tools/connections/${on}`],
    ['PUT', `/api/tools/${on}/paused`, { paused: true }],
    ['POST', `/api/tools/${on}/disconnect`, {}],
    ['POST', `/api/connect/${on}/start`, {}],
  ]
  for (const [method, path, json] of writes) expectError(await call(request, admin, method, path, json === undefined ? {} : { json }), 403, 'forbidden', 'admin_read_only')
  // Reads stay open to an Admin (the control: the same connection answers).
  expect((await call(request, admin, 'GET', `/api/tools/connections/${on}`)).status).toBe(200)
  expect((await call(request, admin, 'GET', `/api/tools/connections/${on}/tools`)).status).toBe(200)
  expect(await detail(request, on)).toMatchObject({ state: 'waiting_signin', adminMaySignIn: true, rev })
  expect(auditAfter(mark).filter(l => l.target_id === on || l.target_id === off)).toEqual([])
})

test('a Member is refused everywhere: every connection route, a read included, the credential step and the return', async ({ request }) => {
  const id = await prepareSignIn(request, true)
  const key = await prepareKey(request, true)
  const mark = auditMax()
  const routes: [string, string, unknown?][] = [
    ['POST', '/api/tools/connections/detect', { url: SIGNIN }],
    ['POST', '/api/tools/connections', {}],
    ['GET', `/api/tools/connections/${id}`],
    ['PUT', `/api/tools/connections/${id}`, {}],
    ['PUT', `/api/tools/connections/${id}/trusted`, { trusted: true, ifRev: 1 }],
    ['POST', `/api/tools/connections/${id}/signin/start`, {}],
    ['PUT', `/api/tools/connections/${key}/credential`, { kind: 'key', key: HELPDESK_KEY }],
    ['POST', `/api/tools/connections/${id}/check`, {}],
    ['GET', `/api/tools/connections/${id}/tools`],
    ['PUT', `/api/tools/connections/${id}/tools`, {}],
    ['DELETE', `/api/tools/connections/${id}`],
    ['PUT', `/api/tools/${id}/paused`, { paused: true }],
    ['POST', `/api/tools/${id}/disconnect`, {}],
    ['GET', '/api/connect/callback?code=c&state=s'],
  ]
  for (const [method, path, json] of routes) expectError(await call(request, member, method, path, json === undefined ? {} : { json }), 403, 'forbidden')
  expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin' })
  expect(await detail(request, key)).toMatchObject({ state: 'waiting_key' })
  expect(auditAfter(mark).filter(l => l.target_id === id || l.target_id === key)).toEqual([])
})

test('an Admin\'s sign-in can\'t be finished by someone else, nor after their right was switched off meanwhile', async ({ request }) => {
  // Someone else: the Inhouse team presents the Admin's return on its own host. The state binds the member and the kind,
  // and it's spent by whoever presents it: the Admin can't finish it after, and the connection still waits.
  const id = await prepareSignIn(request, true)
  const first = await startSignIn(request, id, admin)
  expect(first.status, first.text).toBe(200)
  const back = await approve(request, first.json.authorizeUrl)
  const stolen = await comeBack(request, back, inhouse)
  expect(stolen.status, stolen.text).toBe(303)
  expect(stolen.headers.location).toMatch(/connect_error=/)
  const late = await comeBack(request, back, admin)
  expect(late.headers.location).toMatch(/connect_error=/)
  expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin' })
  // A Member can't even present it (the matrix).
  expectError(await comeBack(request, back, member), 403, 'forbidden')

  // The right switched off mid-flow: the Admin started, the Inhouse team turned "an Admin may give the login" off, the
  // Admin comes back. The hub checks the right again before the code leaves: refused, no login saved.
  const second = await startSignIn(request, id, admin)
  expect(second.status, second.text).toBe(200)
  const back2 = await approve(request, second.json.authorizeUrl)
  const { rev } = await detail(request, id)
  const off = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: rev, adminMaySignIn: false } })
  expect(off.status, off.text).toBe(200)
  const refused = await comeBack(request, back2, admin)
  expect(refused.status, refused.text).toBe(303)
  expect(refused.headers.location).toMatch(/connect_error=/)
  expect(await detail(request, id)).toMatchObject({ state: 'waiting_signin', adminMaySignIn: false })
  // The control: with the right back on, the same Admin's fresh sign-in goes through.
  const { rev: rev2 } = await detail(request, id)
  expect((await call(request, inhouse, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: rev2, adminMaySignIn: true } })).status).toBe(200)
  const third = await startSignIn(request, id, admin)
  expect(third.status, third.text).toBe(200)
  const ok = await comeBack(request, await approve(request, third.json.authorizeUrl), admin)
  expect(ok.headers.location).toBe('/tools/mcp?connected=1')
  expect(await detail(request, id)).toMatchObject({ state: 'needs_review' })
})
