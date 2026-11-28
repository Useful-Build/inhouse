// Stage 1 M4-R2 (N35; section 6 of the M4 plan) on the test build: routes 160 to 169 and 171 through the real Worker,
// its access matrix and the test hub's real SignIn objects. Connections are on in the test build (CONNECTIONS_ON's test
// switch); the product-shaped refusal (`connections_off`) is proven in server/api/tool-connections/registry.test.ts,
// where the build can be stood in for. Each test prepares and removes its own `mcp:<unique>` connection (an open
// address on the MCP fixtures' host: prepared, never called). It would fail if:
//  - a Member or an Admin prepared, edited or removed a connection, or a Member read one;
//  - a route a later package fills answered anything but 503 `not_built`;
//  - the Tools list didn't show a prepared connection with the hub's state, or still showed a removed one;
//  - a removed connection left no tombstone, or its copy, its lines or its detail outlived it at the hub.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError, me } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'

const inhouse = actor('inhouse')
const admin = actor('admin')
const member = actor('memberA')

/** A slug no other test or run takes (a removed slug is never prepared again). */
const unique = () => `e2e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
const open = `https://${HOSTS.modern}/open/mcp`
const body = (slug: string, over: Record<string, unknown> = {}) => ({
  slug, name: 'Probe desk', about: 'Tickets and replies', adminMaySignIn: false,
  binding: { transport: 'https', path: 'none', destinations: { mcp: open, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
  ...over,
})

async function prepare(request: APIRequestContext, slug: string, over: Record<string, unknown> = {}) {
  const r = await call(request, inhouse, 'POST', '/api/tools/connections', { json: body(slug, over) })
  expect(r.status, r.text).toBe(201)
  return r.json as Record<string, any>
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}
const linesFor = (mark: number, id: string) => auditAfter(mark).filter(l => l.target_id === id)

test('every route a later package fills answers 503 not_built to the Inhouse team, and to an Admin where it reads', async ({ request }) => {
  const id = 'mcp:e2enobody'
  const unfilled: [string, string, unknown?][] = [
    ['POST', '/api/tools/connections/detect', { url: open }],
    ['PUT', `/api/tools/connections/${id}/trusted`, { trusted: true, ifRev: 1 }],
    ['POST', `/api/tools/connections/${id}/signin/start`, {}],
    ['PUT', `/api/tools/connections/${id}/credential`, { kind: 'key', key: 'sk_test_e2e' }],
    ['POST', `/api/tools/connections/${id}/check`, {}],
    ['GET', `/api/tools/connections/${id}/tools`],
    ['PUT', `/api/tools/connections/${id}/tools`, { generation: 1, ifRev: 1, tools: [{ name: 'x', defHash: 'a'.repeat(64), mode: 'read' }] }],
  ]
  for (const [method, path, json] of unfilled) {
    const r = await call(request, inhouse, method, path, json === undefined ? {} : { json })
    expectError(r, 503, 'unavailable', 'not_built')
  }
  expectError(await call(request, admin, 'GET', `/api/tools/connections/${id}/tools`), 503, 'unavailable', 'not_built')
})

test('a Member and an Admin can\'t prepare, edit or remove; a Member can\'t read', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  const made = await prepare(request, slug)
  try {
    const mark = auditMax()
    for (const [who, reason] of [[member, undefined], [admin, 'admin_read_only']] as const) {
      expectError(await call(request, who, 'POST', '/api/tools/connections', { json: body(unique()) }), 403, 'forbidden', reason)
      expectError(await call(request, who, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: made.rev, name: 'Taken over' } }), 403, 'forbidden', reason)
      expectError(await call(request, who, 'DELETE', `/api/tools/connections/${id}`), 403, 'forbidden', reason)
    }
    expectError(await call(request, member, 'GET', `/api/tools/connections/${id}`), 403, 'forbidden')
    // Nothing changed: the Inhouse team reads it as it was, and no line names it.
    const r = await call(request, inhouse, 'GET', `/api/tools/connections/${id}`)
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
  const inhouseId = (await me(request, inhouse)).memberId as string
  const mark = auditMax()
  const made = await prepare(request, slug, { adminMaySignIn: true })
  try {
    expect(made).toMatchObject({
      id, slug, name: 'Probe desk', about: 'Tickets and replies', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null,
      trusted: false, adminMaySignIn: true, paused: false, state: 'needs_review', list: null,
    })
    expect(made.destinations).toMatchObject({ mcp: open })

    // An Admin reads it (route 162); the Tools page lists it with the hub's state, not in `connected`.
    const read = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
    expect(read.status, read.text).toBe(200)
    expect(read.json).toMatchObject({ id, name: 'Probe desk', state: 'needs_review', trusted: false })
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.status, page.text).toBe(200)
    expect(page.json.details[id]).toMatchObject({ accountId: id, name: 'Probe desk', desc: 'Tickets and replies', paused: false, connection: { id, state: 'needs_review', path: 'none', trusted: false, adminMaySignIn: true, changed: 0 } })
    expect(page.json.connected).not.toContain(id)
    expect(readSql('SELECT name, state, removed FROM tool_connections WHERE account_id = ?', id)).toEqual([{ name: 'Probe desk', state: 'needs_review', removed: null }])

    // Edit: the text, and the Admin's right through the hub (the revision moves).
    const edited = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: 1, name: 'Desk', adminMaySignIn: false } })
    expect(edited.status, edited.text).toBe(200)
    expect(edited.json).toMatchObject({ name: 'Desk', adminMaySignIn: false, rev: 2 })
    const stale = await call(request, inhouse, 'PUT', `/api/tools/connections/${id}`, { json: { ifRev: 1, name: 'Late' } })
    expect(stale.status, stale.text).toBe(409)

    // Remove: the hub forgets it, the copy keeps a tombstone, and nothing lists it.
    const removed = await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)
    expect(removed.status, removed.text).toBe(200)
    expect(removed.json).toEqual({ revoked: true })
    expectError(await call(request, inhouse, 'GET', `/api/tools/connections/${id}`), 404, 'not_found')
    expect((await call(request, inhouse, 'DELETE', `/api/tools/connections/${id}`)).status).toBe(404)
    const after = await call(request, member, 'GET', '/api/tools')
    expect(Object.keys(after.json.details)).not.toContain(id)
    expect(readSql('SELECT name, removed FROM tool_connections WHERE account_id = ?', id)).toEqual([{ name: 'Desk', removed: 'removed' }])
    // The slug stays taken: the hub refuses it, nothing written.
    expectError(await call(request, inhouse, 'POST', '/api/tools/connections', { json: body(slug) }), 400, 'invalid')

    expect(linesFor(mark, id).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['connection.prepared', inhouseId, { accountId: id, transport: 'https', path: 'none', generation: 1 }],
      ['connection.changed', inhouseId, { accountId: id, changed: ['name', 'admin_may_sign_in'] }],
      ['connection.removed', inhouseId, { accountId: id, revoked: true }],
    ])
  } finally {
    await remove(request, id)
  }
})
