// Stage 1 M4-H (N43; routes 168 and 169) on the test build: a connection's stored tool snapshot, its confirm, and the
// fixture's changing tool hidden end to end, through the real Worker, its access matrix, the test hub's real SignIn
// objects and the modern MCP fixture's `/changing/mcp` (a plant chosen by its path: notes_read changes once the test
// switches that address). Each test prepares and removes its own `mcp:<unique>` connection; the tests that switch the
// shared address run one at a time and switch it back. It would fail if:
//  - a list wasn't stored whole, or a new tool came back as anything but `new`;
//  - a confirm took another generation or hash, or wrote no line, or a Member could confirm (a Member reads the snapshot);
//  - the changed tool stayed visible after the next refresh, or the Tools page didn't say so after the next sync;
//  - the change gave no line or notice, or more than one of either.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { actor, call, expectError } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { hook } from './fakes-kit.ts'

const admin = actor('admin')
const member = actor('memberA')

test.describe.configure({ mode: 'serial' })

const unique = () => `e2e${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`
const CHANGING = `https://${HOSTS.modern}/changing/mcp`
const body = (slug: string) => ({
  slug, name: 'Notes desk', about: 'Team notes',
  binding: { transport: 'https', path: 'none', destinations: { mcp: CHANGING, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
})
const toolsVersion = async (request: APIRequestContext, version: 1 | 2) => {
  const r = await hook(request, { op: 'set', fixtures: { toolsVersion: { address: CHANGING, version } } })
  expect(r.status, r.text).toBe(200)
}
async function prepare(request: APIRequestContext, slug: string) {
  const r = await call(request, admin, 'POST', '/api/tools/connections', { json: body(slug) })
  expect(r.status, r.text).toBe(201)
  return r.json as Record<string, any>
}
async function remove(request: APIRequestContext, id: string) {
  const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
  expect([200, 404], r.text).toContain(r.status)
}
type Tool = { name: string; hubName: string; defHash: string; mode: string; hidden: string | null; description: string }
const snapshot = async (request: APIRequestContext, id: string, who = admin) => {
  const r = await call(request, who, 'GET', `/api/tools/connections/${id}/tools`)
  expect(r.status, r.text).toBe(200)
  return r.json as { generation: number; rev: number; list: { fetchedAt: { ms: number }; ttlMs: number; complete: boolean } | null; tools: Tool[] }
}
const toolOf = (s: { tools: Tool[] }, name: string) => s.tools.find(t => t.name === name)!
/** The notice's id (db/tool-connections.ts) for one changed tool: the change and the hub state it was read in. */
const noticeId = (id: string, tool: string, defHash: string, change: string, at: { generation: number; rev: number; list: { fetchedAt: { ms: number } } | null }) =>
  `tool-changed-${createHash('sha256').update(`${id}|${JSON.stringify([[tool, defHash, change]])}|${at.generation}|${at.rev}|${at.list?.fetchedAt.ms ?? 'none'}`).digest('hex').slice(0, 40)}`

test.afterEach(async ({ request }) => {
  await toolsVersion(request, 1)
})

test('the fixture\'s changing tool is hidden end to end, and the Tools page says so after the next sync (one line, one notice)', async ({ request }) => {
  // The stored list stays fresh for the fixture's 60 s `ttlMs` (no op moves the hub's clock), so this test waits it out.
  test.setTimeout(180_000)
  await toolsVersion(request, 1)
  const slug = unique()
  const id = `mcp:${slug}`
  const mark = auditMax()
  await prepare(request, slug)
  try {
    // Route 168 refreshes the never-listed snapshot and answers what it stored: every tool `new`.
    const first = await snapshot(request, id)
    expect(first.list).toMatchObject({ complete: true, ttlMs: 60_000 })
    expect(first.tools.map(t => [t.name, t.hubName, t.mode, t.hidden])).toEqual([
      ['notes_search', `${slug}_notes_search`, 'new', null], ['notes_read', `${slug}_notes_read`, 'new', null],
      ['notes_write', `${slug}_notes_write`, 'new', null], ['region_lookup', `${slug}_region_lookup`, 'new', null],
    ])
    const before = toolOf(first, 'notes_read').defHash

    // An Admin confirms two reads for what it saw; the connection is live.
    const confirmed = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: {
      generation: first.generation, ifRev: first.rev,
      tools: [{ name: 'notes_read', defHash: before, mode: 'read' }, { name: 'notes_search', defHash: toolOf(first, 'notes_search').defHash, mode: 'read' }],
    } })
    expect(confirmed.status, confirmed.text).toBe(200)
    expect(confirmed.json).toEqual({ rev: first.rev + 1 })
    const page = await call(request, member, 'GET', '/api/tools')
    expect(page.json.details[id]).toMatchObject({ connection: { id, state: 'live', changed: 0 } })

    // The server changes notes_read. Once the stored list is stale (its ttlMs), route 168 refreshes it and hides the tool.
    await toolsVersion(request, 2)
    await expect.poll(async () => toolOf(await snapshot(request, id), 'notes_read').hidden, { timeout: 120_000, intervals: [5_000], message: 'the changed tool is hidden' }).toBe('changed')
    const hiddenAt = await snapshot(request, id)
    const after = toolOf(hiddenAt, 'notes_read')
    expect(after).toMatchObject({ mode: 'read', confirmedHash: before })
    expect(after.defHash).not.toBe(before)

    // The next sync (the Tools page's): the page says so, and the copy holds the hub's word.
    const synced = await call(request, member, 'GET', '/api/tools')
    expect(synced.json.details[id]).toMatchObject({ connection: { id, changed: 1 } })
    expect(readSql('SELECT name, def_hash, mode, hidden FROM tool_connection_tools WHERE account_id = ? AND name = ?', id, 'notes_read'))
      .toEqual([{ name: 'notes_read', def_hash: after.defHash, mode: 'read', hidden: 'changed' }])
    // Again: nothing more. One line and one notice for the change, whoever synced.
    await call(request, member, 'GET', '/api/tools')
    const changes = auditAfter(mark).filter(l => l.target_id === id && l.action === 'connection.tool_changed').map(l => JSON.parse(l.args_json))
    expect(changes.filter(c => c.change === 'changed')).toEqual([{ accountId: id, tool: `${slug}_notes_read`, defHash: after.defHash, change: 'changed' }])
    expect(readSql('SELECT audience, template FROM notices WHERE id = ?', noticeId(id, 'notes_read', after.defHash, 'changed', hiddenAt))).toEqual([{ audience: 'admins', template: 'connection_one_tool_changed' }])

    // Confirmed again for the new hash: visible, and the page says nothing changed.
    const now = await snapshot(request, id)
    const again = await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { generation: now.generation, ifRev: now.rev, tools: [{ name: 'notes_read', defHash: after.defHash, mode: 'read' }] } })
    expect(again.status, again.text).toBe(200)
    expect((await call(request, member, 'GET', '/api/tools')).json.details[id]).toMatchObject({ connection: { changed: 0, state: 'live' } })
  } finally {
    await remove(request, id)
  }
})

test('who reads and who confirms; a confirm for another generation or hash changes nothing', async ({ request }) => {
  const slug = unique()
  const id = `mcp:${slug}`
  await prepare(request, slug)
  try {
    const s = await snapshot(request, id, admin)
    // A Member reads the same snapshot (the Permissions tab shows where each tool stands) and can't change it.
    const read = await call(request, member, 'GET', `/api/tools/connections/${id}/tools`)
    expect(read.status, read.text).toBe(200)
    expect(read.json.tools).toEqual(s.tools)
    const json = { generation: s.generation, ifRev: s.rev, tools: [{ name: 'notes_read', defHash: toolOf(s, 'notes_read').defHash, mode: 'read' }] }
    expectError(await call(request, member, 'PUT', `/api/tools/connections/${id}/tools`, { json }), 403, 'forbidden')
    expectError(await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { ...json, generation: s.generation + 1 } }), 409, 'conflict')
    expectError(await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { ...json, tools: [{ ...json.tools[0], defHash: 'f'.repeat(64) }] } }), 409, 'conflict')
    expectError(await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json: { ...json, ifRev: s.rev + 1 } }), 409, 'conflict')
    expect(toolOf(await snapshot(request, id), 'notes_read')).toMatchObject({ mode: 'new', confirmedHash: null })
    // The control: the same confirm, right, is taken.
    expect((await call(request, admin, 'PUT', `/api/tools/connections/${id}/tools`, { json })).status).toBe(200)
    expect(toolOf(await snapshot(request, id), 'notes_read')).toMatchObject({ mode: 'read', confirmedHash: json.tools[0]!.defHash })
    expectError(await call(request, admin, 'GET', '/api/tools/connections/mcp:e2enobodyhere/tools'), 404, 'not_found')
  } finally {
    await remove(request, id)
  }
})
