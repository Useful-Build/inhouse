// The sync's tool rows (migration 0800's `tool_connection_tools`), on the real migrations, with
// a fake hub. Every expected value is written by hand. Ways it can fail, written down first:
//  1. a change gives no line, or two (a rerun, two syncs at once, or a sync that read the hub earlier but committed later
//     after a newer one moved the row on), or a notice more than once, or a notice for a tool nobody confirmed;
//  2. the rows aren't the hub's word (a tool the hub dropped kept, a hash or mode not copied), or survive a tombstone;
//  3. a failure between the connection's row and its tool rows leaves one without the other;
//  4. an 'absent' tombstone lands on a row a prepare wrote after the sync read the list;
//  5. the freshness stamp is the request's start, not the moment the hub answered.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../../hub/index/contract.ts'
import { lastLineId, linesSince, reqId } from './test-support.ts'
import { openStores } from './stores.ts'
import { renderNotice } from '../notices/render.ts'
import { changeOf, syncConnections } from './tool-connections.ts'
import type { HubConnection, ToolRow } from './tool-connections.ts'

const db = env.DB
const T = 1_800_000_000_000
const H1 = '1'.repeat(64)
const H2 = '2'.repeat(64)
let u = 0
const slug = () => `h${++u}${Math.random().toString(36).slice(2, 7)}`

type HubTool = HubConnection['tools'][number]
const tool = (s: string, name: string, over: Partial<HubTool> = {}): HubTool => ({ name, hubName: `${s}_${name}`, defHash: H1, mode: 'new', hidden: null, ...over })
const conn = (s: string, tools: HubTool[], over: Partial<HubConnection> = {}): HubConnection => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, trusted: false,
  paused: false, state: 'needs_review', list: { fetchedAtMs: T - 5, ttlMs: 60_000, complete: true }, tools, owner: null, ...over,
})
const hubOf = (answer: unknown) => ({ listConnections: async (_scope: CallerScope) => answer as HubResult<never> })
const sync = (value: unknown[], nowMs = T, extra: Partial<Parameters<typeof syncConnections>[0]> = {}) =>
  syncConnections({ db, hub: hubOf({ ok: true, value }), requestId: reqId(), now: () => nowMs, log: () => {}, ...extra })
const toolRows = async (id: string) => (await db.prepare('SELECT * FROM tool_connection_tools WHERE account_id = ? ORDER BY name').bind(id).all<ToolRow>()).results
const lines = async (since: number, id: string) =>
  (await linesSince(db, since)).filter(l => l.target_id === id && l.action === 'connection.tool_changed').map(l => JSON.parse(l.args_json) as Record<string, unknown>)
const updatedLines = async (since: number, id: string) =>
  (await linesSince(db, since)).filter(l => l.target_id === id && l.action === 'connection.tools_updated').map(l => JSON.parse(l.args_json) as Record<string, unknown>)
const notices = async () => (await db.prepare("SELECT id, audience, template, fields_json, link_json FROM notices WHERE id LIKE 'tool-changed-%'").all<Record<string, string>>()).results

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections'), db.prepare("DELETE FROM notices WHERE id LIKE 'tool-changed-%'")])
})

describe('what a tool\'s state tells', () => {
  it('a new tool, a hidden one by its reason, and nothing for a reviewed tool in use', () => {
    expect(changeOf({ mode: 'new', hidden: null })).toBe('new')
    expect(changeOf({ mode: 'read', hidden: 'changed' })).toBe('changed')
    expect(changeOf({ mode: 'off', hidden: 'gone' })).toBe('gone')
    expect(changeOf({ mode: 'new', hidden: 'rejected' })).toBe('rejected')
    expect(changeOf({ mode: 'read', hidden: null })).toBeNull()
    expect(changeOf({ mode: 'off', hidden: null })).toBeNull()
    // A tool the hub added as Needs approval is told as new; the same mode by an Admin's word tells nothing.
    expect(changeOf({ mode: 'ask', hidden: null, added: true })).toBe('new')
    expect(changeOf({ mode: 'ask', hidden: null })).toBeNull()
  })
})

describe('one line and one notice per change, once (failure 1)', () => {
  it('the fixture\'s changing tool: new, confirmed, changed, confirmed again; each change one line, the hidden confirmed tool one notice', async () => {
    const s = slug()
    const id = `mcp:${s}`
    const since = await lastLineId(db)
    // First list: two new tools. Two lines, no notice (nobody confirmed them).
    await sync([conn(s, [tool(s, 'notes_read'), tool(s, 'notes_search')])])
    expect(await lines(since, id)).toEqual([
      { accountId: id, tool: `${s}_notes_read`, defHash: H1, change: 'new' },
      { accountId: id, tool: `${s}_notes_search`, defHash: H1, change: 'new' },
    ])
    expect(await notices()).toEqual([])
    // Confirmed (a new policy revision): rows follow, no line (route 169 wrote its own).
    const confirmed = [tool(s, 'notes_read', { mode: 'read' }), tool(s, 'notes_search', { mode: 'read' })]
    await sync([conn(s, confirmed, { policyRev: 2, state: 'live' })], T + 1)
    expect((await lines(since, id)).length).toBe(2)
    expect((await toolRows(id)).map(r => [r.name, r.mode, r.hidden])).toEqual([['notes_read', 'read', null], ['notes_search', 'read', null]])
    // The server changed notes_read: hidden, one line, one notice to the admins.
    const changed = [tool(s, 'notes_read', { mode: 'read', defHash: H2, hidden: 'changed' }), confirmed[1]!]
    await sync([conn(s, changed, { policyRev: 2, state: 'live' })], T + 2)
    expect((await lines(since, id)).slice(2)).toEqual([{ accountId: id, tool: `${s}_notes_read`, defHash: H2, change: 'changed' }])
    expect(await notices()).toEqual([expect.objectContaining({ audience: 'admins', template: 'connection_one_tool_changed', fields_json: JSON.stringify({ connection: id }), link_json: JSON.stringify({ to: 'tool', key: id }) })])
    // A rerun: nothing more.
    expect(await sync([conn(s, changed, { policyRev: 2, state: 'live' })], T + 3)).toMatchObject({ ok: true, writes: 0 })
    expect((await lines(since, id)).length).toBe(3)
    expect((await notices()).length).toBe(1)
    // Confirmed again for H2: visible, no new line or notice.
    await sync([conn(s, [tool(s, 'notes_read', { mode: 'read', defHash: H2 }), confirmed[1]!], { policyRev: 3, state: 'live' })], T + 4)
    expect((await lines(since, id)).length).toBe(3)
    expect((await notices()).length).toBe(1)
    expect((await toolRows(id))[0]).toMatchObject({ def_hash: H2, mode: 'read', hidden: null, synced_at_ms: T + 4 })
  })

  it('a tool the hub added as Needs approval after connect: one `new` line and no notice, once, across a rerun, two syncs at once and the Admin\'s own confirm', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live' })])
    const since = await lastLineId(db)
    const added = [tool(s, 'a', { mode: 'read' }), tool(s, 'later', { mode: 'ask', added: true })]
    await Promise.all([sync([conn(s, added, { state: 'live' })], T + 1), sync([conn(s, added, { state: 'live' })], T + 1)])
    expect(await lines(since, id)).toEqual([{ accountId: id, tool: `${s}_later`, defHash: H1, change: 'new' }])
    expect((await toolRows(id)).map(r => [r.name, r.mode, r.hidden])).toEqual([['a', 'read', null], ['later', 'ask', null]])
    expect(await sync([conn(s, added, { state: 'live' })], T + 2)).toMatchObject({ ok: true, writes: 0 })
    // An Admin sets it Always allow (the hub's mark is gone): the row follows, and route 169's own line is the only one.
    await sync([conn(s, [tool(s, 'a', { mode: 'read' }), tool(s, 'later', { mode: 'read' })], { state: 'live', policyRev: 2 })], T + 3)
    expect((await lines(since, id)).length).toBe(1)
    expect(await notices()).toEqual([])
    // A tool that waited as `new` before the hub added it was already told: no second line for it.
    const w = slug()
    await sync([conn(w, [tool(w, 'a', { mode: 'read' }), tool(w, 'waited')], { state: 'live' })], T + 4)
    const from = await lastLineId(db)
    await sync([conn(w, [tool(w, 'a', { mode: 'read' }), tool(w, 'waited', { mode: 'ask', added: true })], { state: 'live' })], T + 5)
    expect(await lines(from, `mcp:${w}`)).toEqual([])
    expect((await toolRows(`mcp:${w}`)).map(r => [r.name, r.mode])).toEqual([['a', 'read'], ['waited', 'ask']])
  })

  it('gone and rejected: a reviewed tool that leaves or breaks its bounds gets a line and is counted in the notice; a new rejected one a line only', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a', { mode: 'read' }), tool(s, 'b', { mode: 'write' })], { state: 'live' })])
    const since = await lastLineId(db)
    await sync([conn(s, [tool(s, 'a', { mode: 'read', hidden: 'gone' }), tool(s, 'b', { mode: 'write', hidden: 'rejected', defHash: H2 }), tool(s, 'c', { hidden: 'rejected' })], { state: 'needs_review' })], T + 1)
    expect(await lines(since, id)).toEqual([
      { accountId: id, tool: `${s}_a`, defHash: H1, change: 'gone' },
      { accountId: id, tool: `${s}_b`, defHash: H2, change: 'rejected' },
      { accountId: id, tool: `${s}_c`, defHash: H1, change: 'rejected' },
    ])
    expect(await notices()).toEqual([expect.objectContaining({ template: 'connection_tools_changed', fields_json: JSON.stringify({ connection: id, tools: 2 }) })])
  })

  it('one sync that changes many confirmed tools: a line each and one notice per connection naming it and the count; a rerun tells nothing', async () => {
    const [s, t] = [slug(), slug()]
    const names = Array.from({ length: 12 }, (_, i) => `tool_${String(i).padStart(2, '0')}`)
    const reviewed = (c: string, n: readonly string[], over: Partial<HubTool> = {}) => conn(c, n.map(x => tool(c, x, { mode: 'read', ...over })), { state: 'live' })
    await sync([reviewed(s, names), reviewed(t, ['a', 'b'])])
    const since = await lastLineId(db)
    // The servers behind both connections changed every tool (a new release, say): all hidden in one sync.
    const changed = [reviewed(s, names, { defHash: H2, hidden: 'changed' }), reviewed(t, ['a', 'b'], { defHash: H2, hidden: 'changed' })]
    await sync(changed, T + 1)
    expect((await lines(since, `mcp:${s}`)).length).toBe(12)
    expect((await lines(since, `mcp:${t}`)).length).toBe(2)
    const told = await notices()
    expect(told.map(n => [n.template, JSON.parse(n.fields_json), JSON.parse(n.link_json).key]).sort()).toEqual([
      ['connection_tools_changed', { connection: `mcp:${s}`, tools: 12 }, `mcp:${s}`],
      ['connection_tools_changed', { connection: `mcp:${t}`, tools: 2 }, `mcp:${t}`],
    ].sort())
    // The bell names each connection (its copy's name, the slug for one the browser never named) and the count.
    const { rows, names: shown } = await openStores(env).notices.list({ id: 'm_admin', admin: true })
    expect(rows.filter(r => r.id.startsWith('tool-changed-')).map(r => renderNotice(r, shown).text).sort()).toEqual([
      `${s} has 12 tools waiting for a check. Your Inhouse agent won't use them until Inhouse reads the tools again`,
      `${t} has 2 tools waiting for a check. Your Inhouse agent won't use them until Inhouse reads the tools again`,
    ].sort())
    // A rerun of the same list, and a later list with the same changes: no line, no notice.
    expect(await sync(changed, T + 2)).toMatchObject({ ok: true, writes: 0 })
    await sync(changed.map(c => ({ ...c, list: { fetchedAtMs: T + 50, ttlMs: 60_000, complete: true } })), T + 3)
    expect((await lines(since, `mcp:${s}`)).length).toBe(12)
    expect((await notices()).length).toBe(2)
    // One more tool changes later: one notice, for that one.
    const later = [...names.slice(0, 11).map(x => tool(s, x, { mode: 'read', defHash: H2, hidden: 'changed' })), tool(s, names[11]!, { mode: 'read', hidden: 'gone' })]
    await sync([conn(s, later, { state: 'live', list: { fetchedAtMs: T + 60, ttlMs: 60_000, complete: true } })], T + 4)
    expect((await notices()).map(n => JSON.parse(n.fields_json)).filter(f => f.connection === `mcp:${s}`)).toEqual(
      expect.arrayContaining([{ connection: `mcp:${s}` }, { connection: `mcp:${s}`, tools: 12 }]))
    expect((await notices()).length).toBe(3)
  })

  it('two syncs at once that read the same change: one line, one notice', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live' })])
    const since = await lastLineId(db)
    const changed = [conn(s, [tool(s, 'a', { mode: 'read', defHash: H2, hidden: 'changed' })], { state: 'live' })]
    // Both read the copy before either writes: each holds the change ready.
    let readB!: () => void
    const bRead = new Promise<void>(r => { readB = r })
    let releaseB!: () => void
    const bGo = new Promise<void>(r => { releaseB = r })
    const a = sync(changed, T + 1, { beforeBatch: async () => { await bRead } })
    const b = sync(changed, T + 2, { beforeBatch: async () => { readB(); await bGo } })
    await a
    releaseB()
    await b
    expect(await lines(since, id)).toEqual([{ accountId: id, tool: `${s}_a`, defHash: H2, change: 'changed' }])
    expect((await notices()).length).toBe(1)
  })

  it('two syncs at once that read one change in two lists (a refresh between their reads): one line, one notice', async () => {
    const s = slug()
    const id = `mcp:${s}`
    const list = (at: number) => ({ fetchedAtMs: at, ttlMs: 60_000, complete: true })
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live', list: list(T - 10) })])
    const since = await lastLineId(db)
    const changedAt = (at: number) => [conn(s, [tool(s, 'a', { mode: 'read', defHash: H2, hidden: 'changed' })], { state: 'live', list: list(at) })]
    let readB!: () => void
    const bRead = new Promise<void>(r => { readB = r })
    let releaseB!: () => void
    const bGo = new Promise<void>(r => { releaseB = r })
    const a = sync(changedAt(T), T + 1, { beforeBatch: async () => { await bRead } })
    const b = sync(changedAt(T + 5), T + 2, { beforeBatch: async () => { readB(); await bGo } })
    await a
    releaseB()
    await b
    expect(await lines(since, id)).toEqual([{ accountId: id, tool: `${s}_a`, defHash: H2, change: 'changed' }])
    expect((await notices()).length).toBe(1)
  })

  it('a sync that read an older list but commits later never puts the rows back, so the change isn\'t written again', async () => {
    const s = slug()
    const id = `mcp:${s}`
    const list = (at: number) => ({ fetchedAtMs: at, ttlMs: 60_000, complete: true })
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live', list: list(T - 10) })])
    const since = await lastLineId(db)
    const hidden = [conn(s, [tool(s, 'a', { mode: 'read', defHash: H2, hidden: 'changed' })], { state: 'live', list: list(T) })]
    const visible = [conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live', list: list(T - 10) })]
    await sync(hidden, T + 1)
    // The older list, its answer arriving last (a later stamp): refused, by the hub's own list time.
    await sync(visible, T + 2)
    expect(await toolRows(id)).toMatchObject([{ def_hash: H2, hidden: 'changed' }])
    await sync(hidden, T + 3)
    expect(await lines(since, id)).toEqual([{ accountId: id, tool: `${s}_a`, defHash: H2, change: 'changed' }])
    expect((await notices()).length).toBe(1)
  })

  it('a change that comes back is written again, each time: changed, back, changed; gone, back, gone', async () => {
    const s = slug()
    const id = `mcp:${s}`
    const at = (n: number, tools: HubTool[], state: HubConnection['state'] = 'live') => conn(s, tools, { state, list: { fetchedAtMs: T + n, ttlMs: 60_000, complete: true } })
    const a = (over: Partial<HubTool> = {}) => tool(s, 'a', { mode: 'read', ...over })
    await sync([at(0, [a()])], T)
    const since = await lastLineId(db)
    await sync([at(1, [a({ defHash: H2, hidden: 'changed' })], 'needs_review')], T + 1)
    await sync([at(2, [a()])], T + 2)
    await sync([at(3, [a({ defHash: H2, hidden: 'changed' })], 'needs_review')], T + 3)
    await sync([at(4, [a({ hidden: 'gone' })], 'needs_review')], T + 4)
    await sync([at(5, [a()])], T + 5)
    await sync([at(6, [a({ hidden: 'gone' })], 'needs_review')], T + 6)
    // Back at the first hash and in use is an update of its own: its own line, no notice.
    expect((await lines(since, id)).map(l => l.change)).toEqual(['changed', 'changed', 'gone', 'gone'])
    expect(await updatedLines(since, id)).toEqual([{ accountId: id, count: 1 }])
    expect((await notices()).length).toBe(4)
  })

  it('tools the server updated keep their mode: one line for the connection saying how many, written once, and no notice', async () => {
    const s = slug()
    const id = `mcp:${s}`
    const before = (await notices()).length
    await sync([conn(s, [tool(s, 'a', { mode: 'read' }), tool(s, 'w', { mode: 'write' }), tool(s, 'x', { mode: 'read' })])], T)
    const since = await lastLineId(db)
    const updated = conn(s, [tool(s, 'a', { mode: 'read', defHash: H2 }), tool(s, 'w', { mode: 'write', defHash: H2 }), tool(s, 'x', { mode: 'read' })], { list: { fetchedAtMs: T + 1, ttlMs: 60_000, complete: true } })
    await sync([updated], T + 1)
    // The same list read again (a second sync) says nothing more.
    await sync([updated], T + 2)
    expect(await updatedLines(since, id)).toEqual([{ accountId: id, count: 2 }])
    expect(await lines(since, id)).toEqual([])
    expect((await notices()).length).toBe(before)
    expect((await toolRows(id)).map(r => [r.name, r.mode, r.hidden, r.def_hash])).toEqual([['a', 'read', null, H2], ['w', 'write', null, H2], ['x', 'read', null, H1]])
    // A later sync that updates one more tool writes its own line.
    await sync([conn(s, [tool(s, 'a', { mode: 'read', defHash: H2 }), tool(s, 'w', { mode: 'write', defHash: H2 }), tool(s, 'x', { mode: 'read', defHash: H2 })], { list: { fetchedAtMs: T + 3, ttlMs: 60_000, complete: true } })], T + 3)
    expect(await updatedLines(since, id)).toEqual([{ accountId: id, count: 2 }, { accountId: id, count: 1 }])
  })
})

describe('the rows are the hub\'s word (failure 2)', () => {
  it('a tool the hub dropped goes; a tombstone takes every row with it; a stale sync writes none', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a'), tool(s, 'b')])])
    await sync([conn(s, [tool(s, 'a')])], T + 1)
    expect((await toolRows(id)).map(r => r.name)).toEqual(['a'])
    // Stale (an older generation): refused whole, its tools included.
    await sync([conn(s, [tool(s, 'a'), tool(s, 'zz')], { generation: 1, policyRev: 1 }), conn(slug(), [])], T - 100)
    expect((await toolRows(id)).map(r => r.name)).toEqual(['a'])
    // The hub no longer names it: absent, and no tool row left.
    await sync([], T + 2)
    expect(await toolRows(id)).toEqual([])
    // Named again: taken back, its tools with it.
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })])], T + 3)
    expect((await toolRows(id)).map(r => [r.name, r.mode])).toEqual([['a', 'read']])
    // Route 171's remove: the tombstone and no tool row.
    await openStores(env).toolConnections.removed(id, true, 0, { actorId: 'm_system', requestId: reqId(), nowMs: T + 4 })
    expect(await toolRows(id)).toEqual([])
  })
})

describe('a newer write that lands between the sync\'s read and its batch (failure 1)', () => {
  it('the copy refuses the older facts, and its tool rows, line and notice go with them (every statement is guarded)', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live' })])
    const since = await lastLineId(db)
    const changed = [conn(s, [tool(s, 'a', { mode: 'read', defHash: H2, hidden: 'changed' })], { state: 'live' })]
    // Route 163's write lands after this sync read the copy: a newer policy revision.
    const newer = async () => {
      await openStores(env).toolConnections.changed({ ...conn(s, [], { policyRev: 2, state: 'live' }), destinations: null, era: null, settings: {} }, {}, [], { actorId: 'm_system', requestId: reqId(), nowMs: T + 2 })
    }
    expect(await sync(changed, T + 1, { beforeBatch: newer })).toMatchObject({ ok: true, writes: 1 })
    expect(await db.prepare('SELECT policy_rev FROM tool_connections WHERE account_id = ?').bind(id).first('policy_rev')).toBe(2)
    expect(await toolRows(id)).toMatchObject([{ def_hash: H1, hidden: null }])
    expect(await lines(since, id)).toEqual([])
    expect(await notices()).toEqual([])
  })
})

describe('one batch per connection (failure 3)', () => {
  it('a failed batch leaves neither the connection\'s row nor its tool rows, lines or notices; a rerun writes them once', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a', { mode: 'read' })], { state: 'live' })])
    const since = await lastLineId(db)
    const changed = [conn(s, [tool(s, 'a', { mode: 'read', defHash: H2, hidden: 'changed' })], { state: 'live', policyRev: 2 })]
    // A second tool under the first one's hub name breaks the table's unique index, late in the batch.
    const broken = [{ ...changed[0]!, tools: [...changed[0]!.tools, tool(s, 'b', { hubName: `${s}_a` })] }]
    await expect(sync(broken, T + 1)).rejects.toThrow('D1 failed')
    expect(await toolRows(id)).toMatchObject([{ def_hash: H1, hidden: null }])
    expect(await lines(since, id)).toEqual([])
    expect(await notices()).toEqual([])
    await sync(changed, T + 2)
    expect(await toolRows(id)).toMatchObject([{ def_hash: H2, hidden: 'changed' }])
    expect((await lines(since, id)).length).toBe(1)
    expect((await notices()).length).toBe(1)
  })
})

describe('freshness (failures 4 and 5)', () => {
  it('an absent tombstone never lands on a row written while the sync was asking the hub', async () => {
    const s = slug()
    const id = `mcp:${s}`
    let clock = T
    const hub = { listConnections: async () => {
      // The prepare lands while the sync waits on the hub (written at T + 5, after the hub answered it), and the sync's
      // answer was read before it, so it doesn't name the new connection.
      await openStores(env).toolConnections.prepared({ ...conn(s, []), destinations: null, era: null, settings: {} }, { name: 'Desk', about: '' }, { actorId: 'm_system', requestId: reqId(), nowMs: T + 5 })
      clock = T + 10
      return { ok: true as const, value: [] } as never
    } }
    await syncConnections({ db, hub, requestId: reqId(), now: () => clock, log: () => {} })
    expect(await db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first('removed')).toBeNull()
  })

  it('an absent tombstone never lands on a row written after the sync read the list', async () => {
    const s = slug()
    const id = `mcp:${s}`
    // A prepare's write at T + 10; a sync whose list was read at T + 5 (before the prepare) doesn't name it.
    await openStores(env).toolConnections.prepared({ ...conn(s, []), destinations: null, era: null, settings: {} }, { name: 'Desk', about: '' }, { actorId: 'm_system', requestId: reqId(), nowMs: T + 10 })
    await sync([], T + 5)
    expect(await db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first('removed')).toBeNull()
    // The control: a sync that read the list after the write tombstones it.
    await sync([], T + 20)
    expect(await db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first('removed')).toBe('absent')
  })

  it('the stamp is read after the hub answered, not at the request\'s start', async () => {
    const s = slug()
    let clock = T
    const hub = { listConnections: async () => {
      clock = T + 50 // the hub answers later than the request started
      return { ok: true as const, value: [conn(s, [])] } as never
    } }
    await syncConnections({ db, hub, requestId: reqId(), now: () => clock, log: () => {} })
    expect(await db.prepare('SELECT synced_at_ms FROM tool_connections WHERE account_id = ?').bind(`mcp:${s}`).first('synced_at_ms')).toBe(T + 50)
  })

  it('an entry the hub names as unreadable keeps its row and tools, and is logged with its code', async () => {
    const s = slug()
    const id = `mcp:${s}`
    await sync([conn(s, [tool(s, 'a')])])
    const logged: Record<string, unknown>[] = []
    await sync([{ accountId: id, unreadable: 'internal' }], T + 1, { log: e => { logged.push(e) } })
    expect(await db.prepare('SELECT removed FROM tool_connections WHERE account_id = ?').bind(id).first('removed')).toBeNull()
    expect((await toolRows(id)).map(r => r.name)).toEqual(['a'])
    expect(logged).toEqual([{ event: 'tool_connection_unreadable', accountId: id, code: 'internal' }])
  })
})
