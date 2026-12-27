// The copy of the tools connected by address (migration 0800), on the real migrations, with a fake
// hub. Every expected value is written by hand. Ways it can fail, written down first:
//  1. the sync believes the copy over the hub: a row that says something else (trusted, state, a revision) stays;
//  2. a rerun writes again (a second line, a second notice), or a failure between two writes leaves rows a rerun can't
//     bring to the clean run's;
//  3. a removed connection has no tombstone, or a stale list brings a removed one back, or a connection whose entry
//     can't be read is tombstoned;
//  4. an older read moves a row back to an older revision;
//  5. something the hub's answer carries beyond the listed facts (an address, a setting, a key) reaches the copy, a
//     backup or an export;
//  6. a refused or unreadable answer writes anything.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SYNC_JOB, type CallerScope, type ConnectionView, type HubResult } from '../../hub/index/contract.ts'
import { backup } from '../../ops/backup/backup.ts'
import { planExport, runExport } from '../../ops/export/export.ts'
import { SYSTEM_MEMBER_ID } from './ids.ts'
import { lastLineId, linesSince, person, reqId, withBarrier } from './test-support.ts'
import { openStores } from './stores.ts'
import { recordToolsLeftOut, syncConnections, toolConnectionStore } from './tool-connections.ts'
import type { HubConnection, ToolConnectionRow } from './tool-connections.ts'

const db = env.DB
const T = 1_800_000_000_000
const store = toolConnectionStore({ db })
let u = 0
const slug = () => `t${++u}${Math.random().toString(36).slice(2, 7)}`

const conn = (s: string, over: Partial<HubConnection> = {}): HubConnection => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, trusted: false,
  paused: false, state: 'needs_review', list: null, tools: [], owner: null, ...over,
})
const view = (s: string, over: Partial<ConnectionView> = {}): ConnectionView => ({
  accountId: `mcp:${s}`, slug: s, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null,
  destinations: { mcp: `https://${s}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
  era: null, settings: {}, trusted: false, paused: false, state: 'needs_review', list: null, owner: null, ...over,
})
/** A hub whose list answers `value` (or the given result), recording each scope it was asked with. */
const hubOf = (answer: unknown) => {
  const scopes: CallerScope[] = []
  return { scopes, hub: { listConnections: async (scope: CallerScope) => { scopes.push(scope); return answer as HubResult<never> } } }
}
const sync = (answer: unknown, extra: Partial<Parameters<typeof syncConnections>[0]> = {}) =>
  syncConnections({ db, ...hubOf(answer), requestId: reqId(), now: () => T, log: () => {}, ...extra })
const rowsOf = async (ids: readonly string[]): Promise<ToolConnectionRow[]> =>
  (await db.prepare(`SELECT * FROM tool_connections WHERE account_id IN (${ids.map(() => '?').join(', ')}) ORDER BY account_id`).bind(...ids).all<ToolConnectionRow>()).results
/** A tool the hub lists, under a name of its own on the hub. */
const tool = (name: string, mode: 'new' | 'read' | 'write', over: Record<string, unknown> = {}) => ({ name, hubName: `x${++u}_${name}`, defHash: 'c'.repeat(64), mode, hidden: null, ...over })
const toolsOf = async (id: string) => (await db.prepare('SELECT name, mode FROM tool_connection_tools WHERE account_id = ? ORDER BY name').bind(id).all()).results
const toolRowsOf = async (id: string) => (await db.prepare('SELECT * FROM tool_connection_tools WHERE account_id = ? ORDER BY name').bind(id).all()).results
/** The notices about these connections, by the connection each names. */
const noticesOf = async (ids: readonly string[]) =>
  (await db.prepare("SELECT json_extract(fields_json, '$.connection') AS c FROM notices WHERE c IN (SELECT value FROM json_each(?)) ORDER BY c").bind(JSON.stringify(ids)).all<{ c: string }>()).results.map(n => n.c)
/** An Admin (the routes' writer). */
let adminId = ''
const at = (nowMs = T) => ({ actorId: adminId, requestId: reqId(), nowMs })

beforeAll(async () => {
  const s = `ad-r2-${Math.random().toString(36).slice(2, 8)}`
  adminId = await person(openStores(env), { email: `${s}@example.test`, subject: s, role: 'admin' })
})

beforeEach(async () => {
  // Rows from earlier tests are tombstoned by any sync that doesn't name them, which is right but noisy: start clean.
  await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections')])
})

describe('the sync copies the hub (failure 1)', () => {
  it('a new connection gets a row with the hub\'s facts and the slug as its name; a rerun writes nothing', async () => {
    const a = slug()
    const r = await sync({ ok: true, value: [conn(a, { state: 'live', trusted: true, list: { fetchedAtMs: T - 5, ttlMs: 60_000, complete: true } })] })
    expect(r).toMatchObject({ ok: true, writes: 1, listed: [{ hub: { accountId: `mcp:${a}` }, text: { name: a, about: '' } }] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{
      account_id: `mcp:${a}`, slug: a, name: a, about: '', transport: 'https', path: 'none', connector: null, state: 'live', trusted: 1,
      admin_may_sign_in: 0, paused: 0, generation: 1, policy_rev: 1, list_fetched_at_ms: T - 5, list_ttl_ms: 60_000, list_complete: 1,
      prepared_generation: null, synced_at_ms: T, removed: null, removed_at_ms: null, rev: 1,
    }])
    expect(await sync({ ok: true, value: [conn(a, { state: 'live', trusted: true, list: { fetchedAtMs: T - 5, ttlMs: 60_000, complete: true } })] })).toMatchObject({ ok: true, writes: 0 })
    expect((await rowsOf([`mcp:${a}`]))[0]!.rev).toBe(1)
  })

  it('a row that says something else is rewritten to the hub\'s word, every fact (the copy is never believed)', async () => {
    const a = slug()
    const list = { fetchedAtMs: T - 5, ttlMs: 60_000, complete: true }
    await sync({ ok: true, value: [conn(a, { list })] })
    // The copy is tampered with: trusted, live, unpaused, another list's freshness. The hub still says otherwise. (The
    // list's fetch time orders writes like the generation and revision, so the tampered one is older.)
    await db.prepare("UPDATE tool_connections SET trusted = 1, state = 'live', admin_may_sign_in = 1, list_fetched_at_ms = 1, list_ttl_ms = 1, list_complete = 0 WHERE account_id = ?").bind(`mcp:${a}`).run()
    expect(await sync({ ok: true, value: [conn(a, { paused: true, list })] })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ trusted: 0, state: 'needs_review', admin_may_sign_in: 0, paused: 1, list_fetched_at_ms: T - 5, list_ttl_ms: 60_000, list_complete: 1 }])
  })

  it('reads with a server scope and keeps the name and about line a prepare wrote', async () => {
    const a = slug()
    await store.prepared(view(a), { name: 'Help desk', about: 'Tickets and replies' }, at())
    const h = hubOf({ ok: true, value: [conn(a, { state: 'live' })] })
    const r = await syncConnections({ db, hub: h.hub, requestId: 'req-scope', now: () => T, log: () => {} })
    // The hub recovers only on this job's read (hub connections/recover.ts), so the name is the contract's.
    expect(h.scopes).toEqual([{ kind: 'server', job: SYNC_JOB, requestId: 'req-scope' }])
    expect(r).toMatchObject({ ok: true, listed: [{ text: { name: 'Help desk', about: 'Tickets and replies' } }] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ name: 'Help desk', about: 'Tickets and replies', state: 'live' }])
  })
})

describe("the egress's mark of tools left out (`tools_left_out`, not the hub's word)", () => {
  it('is written only where it changes, the sync carries it to the screens and never writes it, and a new row starts unmarked', async () => {
    const [a, b] = [slug(), slug()]
    const live = (s: string, fetchedAtMs: number) => conn(s, { state: 'live', list: { fetchedAtMs, ttlMs: 60_000, complete: true } })
    expect(await sync({ ok: true, value: [live(a, T - 5), live(b, T - 5)] })).toMatchObject({ listed: [{ toolsLeftOut: false }, { toolsLeftOut: false }] })
    await recordToolsLeftOut(db, new Map([[`mcp:${a}`, true], [`mcp:${b}`, false], ['mcp:nobody', true]]))
    expect((await rowsOf([`mcp:${a}`, `mcp:${b}`])).map(r => [r.account_id, r.tools_left_out, r.rev])).toEqual([[`mcp:${a}`, 1, 1], [`mcp:${b}`, 0, 1]].sort())
    // A newer list from the hub rewrites the facts and keeps the mark: only the egress's next list says whether it fits.
    const r = await sync({ ok: true, value: [live(a, T - 1), live(b, T - 1)] })
    expect(r).toMatchObject({ ok: true, writes: 2 })
    expect(r.ok && r.listed.map(l => [l.hub.accountId, l.toolsLeftOut])).toEqual([[`mcp:${a}`, true], [`mcp:${b}`, false]].sort())
    expect((await rowsOf([`mcp:${a}`]))[0]!.tools_left_out).toBe(1)
    await recordToolsLeftOut(db, new Map([[`mcp:${a}`, false]]))
    expect((await rowsOf([`mcp:${a}`]))[0]!.tools_left_out).toBe(0)
  })
})

describe('a known address earns its vendor logo, carried and never stored', () => {
  it('Slack and a catalog address carry their key; an unknown address carries none, and no address is kept', async () => {
    const [a, b, c] = [slug(), slug(), slug()]
    const dest = (mcp: string) => ({ ...view(a).destinations!, mcp })
    const r = await sync({ ok: true, value: [view(a, { destinations: dest('https://mcp.slack.com/mcp') }), view(b, { destinations: dest('https://mcp.klaviyo.com/mcp') }), view(c, { destinations: dest('https://mcp.larkdesk.example/mcp') })].map(v => ({ ...v, tools: [] })) })
    if (!r.ok) throw new Error(r.code)
    const byId = new Map(r.listed.map(l => [l.hub.accountId, l.hub]))
    expect(byId.get(`mcp:${a}`)).toMatchObject({ logo: 'slack' })
    expect(byId.get(`mcp:${b}`)).toMatchObject({ logo: 'klaviyo' })
    expect(byId.get(`mcp:${c}`)).not.toHaveProperty('logo')
    expect(JSON.stringify(r.listed)).not.toContain('mcp.slack.com')
  })

  it('a hub\'s unreadable entry carries the owner the copy knows (none when the copy does not), so a leftover can be retried', async () => {
    const [a, b, c] = [slug(), slug(), slug()]
    await sync({ ok: true, value: [conn(a, { owner: adminId }), conn(b)] })
    const r = await sync({ ok: true, value: [
      { accountId: `mcp:${a}`, unreadable: 'upstream_unavailable' },
      { accountId: `mcp:${b}`, unreadable: 'upstream_unavailable' },
      { accountId: `mcp:${c}`, unreadable: 'upstream_unavailable' },
    ] })
    if (!r.ok) throw new Error(r.code)
    expect(Object.fromEntries(r.unreadable.map(u => [u.accountId, u.owner]))).toEqual({
      [`mcp:${a}`]: adminId, [`mcp:${b}`]: null, [`mcp:${c}`]: null,
    })
  })

  it('a destinations field the hub sends in another shape costs the logo only; the connection still lists', async () => {
    const [a, b] = [slug(), slug()]
    const odd = (s: string, destinations: unknown) => ({ ...view(s), destinations, tools: [] }) as unknown as ReturnType<typeof view>
    const r = await sync({ ok: true, value: [odd(a, { metadata: [] }), odd(b, 'unreadable')] })
    if (!r.ok) throw new Error(r.code)
    const byId = new Map(r.listed.map(l => [l.hub.accountId, l.hub]))
    expect([...byId.keys()].sort()).toEqual([`mcp:${a}`, `mcp:${b}`].sort())
    expect(byId.get(`mcp:${a}`)).not.toHaveProperty('logo')
    expect(byId.get(`mcp:${b}`)).not.toHaveProperty('logo')
  })

  it('a fetched icon\'s hash is carried only without a logo (the bundled logo wins); a shape we can\'t read is no icon', async () => {
    const [a, b, c] = [slug(), slug(), slug()]
    const dest = (mcp: string) => ({ ...view(a).destinations!, mcp })
    const icon = { icon: '0123456789abcdef', iconDue: true }
    const r = await sync({ ok: true, value: [
      { ...view(a, { destinations: dest('https://mcp.larkdesk.example/mcp') }), tools: [], ...icon },
      { ...view(b, { destinations: dest('https://mcp.klaviyo.com/mcp') }), tools: [], ...icon },
      { ...view(c, { destinations: dest('https://mcp.larkdesk.example/mcp') }), tools: [], icon: '<script>', iconDue: 'yes' },
    ] as unknown as ReturnType<typeof view>[] })
    if (!r.ok) throw new Error(r.code)
    const byId = new Map(r.listed.map(l => [l.hub.accountId, l.hub]))
    expect(byId.get(`mcp:${a}`)).toMatchObject(icon)
    expect(byId.get(`mcp:${b}`)).toMatchObject({ logo: 'klaviyo' })
    expect(byId.get(`mcp:${b}`)).not.toHaveProperty('icon')
    expect(byId.get(`mcp:${c}`)).not.toHaveProperty('icon')
    expect(byId.get(`mcp:${c}`)).not.toHaveProperty('iconDue')
  })
})

describe('a failure between any two writes (failure 2)', () => {
  /** The comparable part of a row: everything but the write's stamp. */
  const plain = (rows: ToolConnectionRow[]) => rows.map(({ req_id: _r, ...rest }) => rest)

  it('for each write k: fail before it, rerun, and the rows, lines and notices equal one clean run\'s', async () => {
    const [a, b, c, gone] = [slug(), slug(), slug(), slug()]
    const ids = [a, b, c, gone].map(s => `mcp:${s}`)
    // a's confirmed tool comes back changed and c's new one is changed too, so each owes one line and one notice.
    const [mine, theirs] = [tool('t1', 'read'), tool('t1', 'read', { hidden: 'changed' })]
    const before = [conn(a, { tools: [mine] }), conn(b), conn(gone)]
    const after = { ok: true, value: [conn(a, { state: 'live', policyRev: 2, tools: [{ ...mine, defHash: 'd'.repeat(64), hidden: 'changed' }] }), conn(b), conn(c, { state: 'waiting_key', path: 'key', tools: [theirs] })] }
    const setUp = async () => {
      await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections'), db.prepare("DELETE FROM notices WHERE template LIKE 'connection_%'")])
      await sync({ ok: true, value: before })
      // b's copy says something else, so it's rewritten too.
      await db.prepare("UPDATE tool_connections SET trusted = 1 WHERE account_id = ?").bind(`mcp:${b}`).run()
    }
    const counts = async (since: number) => {
      const lines = (await linesSince(db, since)).filter(l => ids.includes(l.target_id ?? ''))
      return { lines: lines.length, notices: await noticesOf(ids), tools: await Promise.all(ids.map(toolRowsOf)) }
    }

    // The clean run: a (state and revision), b (tampered copy), c (new) and gone's tombstone: four writes.
    await setUp()
    const cleanSince = await lastLineId(db)
    expect(await sync(after)).toMatchObject({ ok: true, writes: 4 })
    const clean = plain(await rowsOf(ids))
    const cleanCounts = await counts(cleanSince)
    // One line and one notice each for a and c; b's tools didn't change and gone has no hub word.
    expect(cleanCounts).toMatchObject({ lines: 2, notices: [`mcp:${a}`, `mcp:${c}`].sort(), tools: [[{ hidden: 'changed', def_hash: 'd'.repeat(64) }], [], [{ hidden: 'changed' }], []] })
    expect(clean.find(r => r.account_id === `mcp:${gone}`)).toMatchObject({ removed: 'absent', removed_at_ms: T })
    // A rerun of the clean run writes nothing more.
    expect(await sync(after)).toMatchObject({ ok: true, writes: 0 })
    expect(await counts(cleanSince)).toEqual(cleanCounts)

    for (let k = 0; k < 4; k++) {
      await setUp()
      const since = await lastLineId(db)
      await expect(sync(after, { beforeBatch: n => { if (n === k) throw new Error(`planted failure before write ${k}`) } })).rejects.toThrow(`write ${k}`)
      const rerun = await sync(after)
      expect(rerun, `k = ${k}`).toMatchObject({ ok: true, writes: 4 - k })
      expect(plain(await rowsOf(ids)), `k = ${k}`).toEqual(clean)
      expect(await counts(since), `k = ${k}`).toEqual(cleanCounts)
      // And once more: nothing.
      expect(await sync(after), `k = ${k}`).toMatchObject({ ok: true, writes: 0 })
      expect(await counts(since), `k = ${k}`).toEqual(cleanCounts)
    }
  })

  it('a failed batch takes its line and notice with it (one batch per connection)', async () => {
    const a = slug()
    const since = await lastLineId(db)
    const changed = tool('t1', 'read', { hidden: 'changed' })
    // Two tools under one hub name: the second row breaks the table's unique index, after the line and the notice.
    await expect(sync({ ok: true, value: [conn(a, { tools: [changed, { ...changed, name: 't2' }] })] })).rejects.toThrow('D1 failed')
    expect(await rowsOf([`mcp:${a}`])).toEqual([])
    expect((await linesSince(db, since)).filter(l => l.target_id === `mcp:${a}`)).toEqual([])
    expect(await noticesOf([`mcp:${a}`])).toEqual([])
    // The same tool alone does write all three.
    expect(await sync({ ok: true, value: [conn(a, { tools: [changed] })] })).toMatchObject({ ok: true, writes: 1 })
    expect((await linesSince(db, since)).filter(l => l.target_id === `mcp:${a}`)).toHaveLength(1)
    expect(await noticesOf([`mcp:${a}`])).toEqual([`mcp:${a}`])
  })
})

describe('a sync of one connection (`only`, routes 169 and 164)', () => {

  it('writes only the named connection, with the full sync\'s rows; the others and the tombstones are left alone', async () => {
    const [a, b, gone] = [slug(), slug(), slug()]
    await sync({ ok: true, value: [conn(a, { tools: [tool('t1', 'new')] }), conn(b, { tools: [tool('t1', 'new')] }), conn(gone)] })
    const others = await rowsOf([`mcp:${b}`, `mcp:${gone}`])
    // The hub moved a (a confirm) and b, and no longer names `gone`.
    const answer = { ok: true, value: [conn(a, { policyRev: 2, tools: [tool('t1', 'write')] }), conn(b, { policyRev: 2, state: 'live', tools: [tool('t1', 'read')] })] }
    expect(await sync(answer, { only: `mcp:${a}` })).toMatchObject({ ok: true, writes: 1 })
    expect(await toolsOf(`mcp:${a}`)).toEqual([{ name: 't1', mode: 'write' }])
    expect(await rowsOf([`mcp:${b}`, `mcp:${gone}`])).toEqual(others)
    expect(await toolsOf(`mcp:${b}`)).toEqual([{ name: 't1', mode: 'new' }])
    // The full sync after it writes what is left (b, and gone's tombstone), and nothing for a: no second line.
    expect(await sync(answer)).toMatchObject({ ok: true, writes: 2 })
    expect(await sync(answer)).toMatchObject({ ok: true, writes: 0 })
  })

  it('asks the hub for the named connection alone, and a hub that answers only it writes what one that ignores the option does', async () => {
    const [a, b] = [slug(), slug()]
    const answer = { ok: true, value: [conn(a, { policyRev: 2, state: 'live' }), conn(b, { policyRev: 2, state: 'live' })] }
    const asked: unknown[] = []
    // A hub that knows the option: the named connection's entry only.
    const hub = {
      listConnections: async (_s: CallerScope, options?: { only?: string }) => {
        asked.push(options)
        return { ok: true, value: answer.value.filter(c => options?.only === undefined || c.accountId === options.only) } as HubResult<never>
      },
    }
    await sync({ ok: true, value: [conn(a), conn(b)] })
    const r = await syncConnections({ db, hub, requestId: reqId(), now: () => T, log: () => {}, only: `mcp:${a}` })
    expect(asked).toEqual([{ only: `mcp:${a}` }])
    const narrowed = await rowsOf([`mcp:${a}`, `mcp:${b}`])
    // The same start, a hub from before the option (it lists every connection): the same rows and the same answer.
    await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections')])
    await sync({ ok: true, value: [conn(a), conn(b)] })
    const old = await sync(answer, { only: `mcp:${a}` })
    const strip = (rows: ToolConnectionRow[]) => rows.map(({ req_id: _r, ...rest }) => rest)
    expect(strip(await rowsOf([`mcp:${a}`, `mcp:${b}`]))).toEqual(strip(narrowed))
    expect(old).toEqual(r)
    expect(narrowed).toMatchObject([{ policy_rev: 2, state: 'live' }, { policy_rev: 1, state: 'needs_review' }])
    // The full sync asks with no option.
    asked.length = 0
    await syncConnections({ db, hub, requestId: reqId(), now: () => T, log: () => {} })
    expect(asked).toEqual([undefined])
  })

  it('the named connection the list no longer names is tombstoned `absent`; a list that names it again takes it back', async () => {
    const [a, b] = [slug(), slug()]
    await sync({ ok: true, value: [conn(a), conn(b)] })
    expect(await sync({ ok: true, value: [] }, { only: `mcp:${a}` })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toMatchObject([{ removed: 'absent' }, { removed: null }])
    expect(await sync({ ok: true, value: [conn(a)] }, { only: `mcp:${a}` })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: null }])
  })

  it('a removed tombstone and an older revision are refused as in the full sync (nothing written)', async () => {
    const [a, b] = [slug(), slug()]
    await sync({ ok: true, value: [conn(a, { policyRev: 3 }), conn(b, { policyRev: 3 })] })
    await store.removed(`mcp:${a}`, true, 0, at())
    const before = await rowsOf([`mcp:${a}`, `mcp:${b}`])
    expect(await sync({ ok: true, value: [conn(a, { policyRev: 9 })] }, { only: `mcp:${a}` })).toMatchObject({ ok: true, writes: 0 })
    expect(await sync({ ok: true, value: [conn(b, { policyRev: 2, state: 'live' })] }, { only: `mcp:${b}` })).toMatchObject({ ok: true, writes: 0 })
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toEqual(before)
  })

  it('a failure before the batch writes nothing for the connection, and a rerun gives the clean run\'s rows, line and notice once', async () => {
    const a = slug()
    const id = `mcp:${a}`
    const first = { ok: true, value: [conn(a, { state: 'live', tools: [tool('t1', 'read')] })] }
    // Confirmed read, then the tool changes under it (a reviewed tool now hidden): a line and an admin notice.
    const moved = { ok: true, value: [conn(a, { state: 'live', policyRev: 2, tools: [tool('t1', 'read', { defHash: 'd'.repeat(64), hidden: 'changed' })] })] }
    const counts = async (since: number) => ({
      lines: (await linesSince(db, since)).filter(l => l.target_id === id).map(l => l.action),
      notices: (await db.prepare("SELECT COUNT(*) AS n FROM notices WHERE template = 'connection_one_tool_changed' AND link_json LIKE ?").bind(`%${id}%`).first<number>('n')),
    })
    await sync(first)
    const cleanSince = await lastLineId(db)
    const noticesBefore = (await counts(cleanSince)).notices!
    expect(await sync(moved, { only: id })).toMatchObject({ ok: true, writes: 1 })
    const clean = { rows: await rowsOf([id]), tools: await db.prepare('SELECT name, mode, hidden, def_hash FROM tool_connection_tools WHERE account_id = ?').bind(id).all() }
    const cleanCounts = await counts(cleanSince)
    expect(cleanCounts.lines).toEqual(['connection.tool_changed'])
    expect(cleanCounts.notices).toBe(noticesBefore! + 1)

    await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections')])
    await db.prepare('DELETE FROM notices WHERE template = \'connection_one_tool_changed\'').run()
    await sync(first)
    const since = await lastLineId(db)
    await expect(sync(moved, { only: id, beforeBatch: () => { throw new Error('planted failure before the write') } })).rejects.toThrow('planted')
    expect(await toolsOf(id)).toEqual([{ name: 't1', mode: 'read' }])
    expect((await counts(since)).lines).toEqual([])
    expect(await sync(moved, { only: id })).toMatchObject({ ok: true, writes: 1 })
    const rerun = { rows: await rowsOf([id]), tools: await db.prepare('SELECT name, mode, hidden, def_hash FROM tool_connection_tools WHERE account_id = ?').bind(id).all() }
    const strip = (r: typeof clean) => ({ rows: r.rows.map(({ req_id: _r, synced_at_ms: _s, ...x }) => x), tools: r.tools.results })
    expect(strip(rerun)).toEqual(strip(clean))
    expect((await counts(since)).lines).toEqual(['connection.tool_changed'])
    expect(await sync(moved, { only: id })).toMatchObject({ ok: true, writes: 0 })
    expect(await sync(moved)).toMatchObject({ ok: true, writes: 0 })
    expect((await counts(since)).lines).toEqual(['connection.tool_changed'])
  })

  it('a personal connection\'s tool change is told to its owner alone; everyone\'s to the Admins', async () => {
    const [mine, team] = [slug(), slug()]
    const moved = (s: string, owner: string | null) => [
      conn(s, { state: 'live', owner, tools: [tool('t1', 'read')] }),
      conn(s, { state: 'live', owner, policyRev: 2, tools: [tool('t1', 'read', { defHash: 'e'.repeat(64), hidden: 'changed' })] }),
    ] as const
    for (const [s, owner] of [[mine, adminId], [team, null]] as const) {
      const [before, after] = moved(s, owner)
      await sync({ ok: true, value: [before] }, { only: `mcp:${s}` })
      await sync({ ok: true, value: [after] }, { only: `mcp:${s}` })
    }
    const told = async (s: string) => (await db.prepare(
      "SELECT audience, audience_member_id FROM notices WHERE template = 'connection_one_tool_changed' AND link_json LIKE ?",
    ).bind(`%mcp:${s}%`).all()).results
    expect(await told(mine)).toEqual([{ audience: 'member', audience_member_id: adminId }])
    expect(await told(team)).toEqual([{ audience: 'admins', audience_member_id: null }])
  })
})

describe("a connection whose login ended is told once, to who can bring it back", () => {
  const readTool = { name: 'search', hubName: `y${Math.random().toString(36).slice(2, 7)}_search`, defHash: 'c'.repeat(64), mode: 'read' as const, hidden: null }
  const told = async (s: string) => (await db.prepare(
    'SELECT template, audience, audience_member_id, link_json, waiting FROM notices WHERE link_json LIKE ? ORDER BY at_ms, id',
  ).bind(`%"mcp:${s}"%`).all()).results
  const list = (c: HubConnection) => ({ ok: true, value: [c] })

  it.each([['sign_in_again', 'signin', 'connection_signin_ended'], ['needs_key', 'key', 'connection_key_ended']] as const)('%s: one notice, however many syncs see it, at once or later', async (state, path, template) => {
    for (const [owner, to] of [[null, { audience: 'admins', audience_member_id: null }], [adminId, { audience: 'member', audience_member_id: adminId }]] as const) {
      const s = slug()
      const live = conn(s, { path, owner, state: 'live', tools: [{ ...readTool, hubName: `${s}_search` }] })
      await sync(list(live))
      expect(await told(s)).toEqual([])
      const ended = list({ ...live, state })
      await Promise.all([sync(ended), sync(ended)])
      await sync(ended)
      expect(await told(s)).toEqual([{ template, ...to, link_json: JSON.stringify({ to: 'tool', key: `mcp:${s}` }), waiting: 0 }])
    }
  })

  it('a tool that was not answering counts as one that worked; the next login that ends is told again', async () => {
    const s = slug()
    const at = (generation: number, state: HubConnection['state']) => sync(list(conn(s, { path: 'signin', generation, state })))
    await at(1, 'unavailable')
    await at(1, 'sign_in_again')
    await at(2, 'live')
    await at(2, 'sign_in_again')
    expect(await told(s)).toHaveLength(2)
  })

  it('nothing is told for a connection first seen that way, one never signed in, or an Admin replacing its app (a new generation)', async () => {
    const [fresh, waiting, replaced] = [slug(), slug(), slug()]
    await sync(list(conn(fresh, { path: 'signin', state: 'sign_in_again' })))
    await sync(list(conn(waiting, { path: 'signin', state: 'waiting_signin' })))
    await sync(list(conn(waiting, { path: 'signin', state: 'sign_in_again' })))
    await sync(list(conn(replaced, { path: 'signin', state: 'live' })))
    await sync(list(conn(replaced, { path: 'signin', state: 'sign_in_again', generation: 2 })))
    for (const s of [fresh, waiting, replaced]) expect(await told(s)).toEqual([])
  })

  it('a stale sync that read the hub before the row was last written tells nothing', async () => {
    const s = slug()
    await sync(list(conn(s, { path: 'signin', state: 'live' })), { now: () => T + 10 })
    await sync(list(conn(s, { path: 'signin', state: 'sign_in_again' })), { now: () => T })
    expect(await told(s)).toEqual([])
  })
})

describe('tombstones (failure 3)', () => {
  it('a connection the list no longer names is tombstoned `absent`, and taken back when a list names it again', async () => {
    const [a, b] = [slug(), slug()]
    await sync({ ok: true, value: [conn(a), conn(b)] })
    expect(await sync({ ok: true, value: [conn(a)] })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${b}`])).toMatchObject([{ removed: 'absent', removed_at_ms: T }])
    // A second sync without it writes nothing more.
    expect(await sync({ ok: true, value: [conn(a)] })).toMatchObject({ ok: true, writes: 0 })
    // The hub lists it again (it had skipped a broken object): the copy follows the hub.
    expect(await sync({ ok: true, value: [conn(a), conn(b)] })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${b}`])).toMatchObject([{ removed: null, removed_at_ms: null }])
  })

  it('a `removed` tombstone (route 171) is never taken back by a list read before the remove', async () => {
    const a = slug()
    await sync({ ok: true, value: [conn(a, { generation: 3, policyRev: 4 })] })
    await store.removed(`mcp:${a}`, true, 0, at())
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: 'removed', removed_at_ms: T }])
    await sync({ ok: true, value: [conn(a, { generation: 3, policyRev: 4 })] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: 'removed' }])
    // And an absent tombstone never replaces it.
    await sync({ ok: true, value: [] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: 'removed' }])
  })

  it('an entry that can\'t be read keeps its row; one whose account can\'t be read stops every tombstone this pass', async () => {
    const [a, b] = [slug(), slug()]
    await sync({ ok: true, value: [conn(a), conn(b)] })
    const logs: Record<string, unknown>[] = []
    // a's entry is malformed but names its account; b is missing: b goes, a stays as it was.
    expect(await sync({ ok: true, value: [{ ...conn(a), state: 'bogus' }] }, { log: e => logs.push(e) })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toMatchObject([{ removed: null, state: 'needs_review' }, { removed: 'absent' }])
    expect(logs).toEqual([{ event: 'tool_connection_unreadable', accountId: `mcp:${a}` }])
    // An entry with no readable account: nothing is tombstoned (the hub may still hold a and b).
    const c = slug()
    await sync({ ok: true, value: [conn(a), conn(c)] })
    expect(await sync({ ok: true, value: [{ nonsense: true }] })).toMatchObject({ ok: true, writes: 0 })
    expect(await rowsOf([`mcp:${a}`, `mcp:${c}`])).toMatchObject([{ removed: null }, { removed: null }])
  })
})

describe('revisions only move forward (failure 4)', () => {
  it('at the same revision, a sync that started earlier doesn\'t undo a later one\'s state', async () => {
    const a = slug()
    await sync({ ok: true, value: [conn(a, { state: 'live' })] }, { now: () => T + 10 })
    await sync({ ok: true, value: [conn(a, { state: 'needs_review' })] }, { now: () => T + 5 })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ state: 'live', synced_at_ms: T + 10 }])
  })

  it('a removed tombstone holds the hub\'s tombstone generation: nothing read before the remove brings it back, a newer prepare of the slug does', async () => {
    const a = slug()
    const id = `mcp:${a}`
    await sync({ ok: true, value: [conn(a, { generation: 3, policyRev: 4 })] })
    // The sync read the hub at generation 4 (a credential change), then the remove landed before its batch.
    const r = await sync({ ok: true, value: [conn(a, { generation: 4, policyRev: 5, state: 'live' })] }, {
      // The hub's tombstone is past the generation-4 record it removed.
      beforeBatch: async () => { await store.removed(id, true, 5, at()) },
    })
    expect(r).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([id])).toMatchObject([{ removed: 'removed', generation: 5 }])
    // A later sync naming it at or below the tombstone writes nothing either (no row, no tool), nor a route 161 retry.
    expect(await sync({ ok: true, value: [conn(a, { generation: 5, policyRev: 1, state: 'live', tools: [tool('t1', 'new')] })] })).toMatchObject({ ok: true, writes: 0 })
    expect(await toolsOf(id)).toEqual([])
    await store.prepared(view(a, { generation: 4 }), { name: 'Stale', about: '' }, at())
    expect(await rowsOf([id])).toMatchObject([{ removed: 'removed', generation: 5 }])
    // The slug prepared again starts past the tombstone (the hub's record): route 161's write takes the row back.
    await store.prepared(view(a, { generation: 6 }), { name: 'Back', about: '' }, at())
    expect(await rowsOf([id])).toMatchObject([{ removed: null, generation: 6, name: 'Back' }])
  })

  it('a remove takes the connection\'s own tokens with it; a newer generation the sync copies over the tombstone takes the slug as its name, no about line', async () => {
    const [a, b] = [slug(), slug()]
    const [id, other] = [`mcp:${a}`, `mcp:${b}`]
    await store.prepared(view(a), { name: 'Old notes', about: 'The old server\'s words' }, at())
    const tokens = (account: string) => db.prepare('SELECT COUNT(*) AS n FROM connection_tokens WHERE account_id = ?').bind(account).first<number>('n')
    await db.batch([id, other].map((acc, i) => db.prepare('INSERT INTO connection_tokens (account_id, digest, seen_at_ms) VALUES (?, ?, ?)').bind(acc, `d${i}${a}`.padEnd(32, '0').slice(0, 32), T)))
    await store.removed(id, true, 2, at())
    expect([await tokens(id), await tokens(other)]).toEqual([0, 1])
    // Route 161's own write was lost; the sync meets the slug's next generation first.
    expect(await sync({ ok: true, value: [conn(a, { generation: 3 })] })).toMatchObject({ ok: true, writes: 1 })
    expect(await rowsOf([id])).toMatchObject([{ removed: null, generation: 3, name: a, about: '' }])
    await db.prepare('DELETE FROM connection_tokens WHERE account_id = ?').bind(other).run()
  })

  it('a remove that never reached the copy still takes the own tokens: by the sync\'s `absent` tombstone, or by a newer generation\'s prepare; a retried prepare keeps them', async () => {
    const [a, b] = [slug(), slug()]
    const [ida, idb] = [`mcp:${a}`, `mcp:${b}`]
    const tokens = (account: string) => db.prepare('SELECT COUNT(*) AS n FROM connection_tokens WHERE account_id = ?').bind(account).first<number>('n')
    const seen = (acc: string, k: number) => db.prepare('INSERT INTO connection_tokens (account_id, digest, seen_at_ms) VALUES (?, ?, ?)').bind(acc, `e${k}${acc}`.padEnd(32, '0').slice(0, 32), T).run()
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    await store.prepared(view(b), { name: 'Desk', about: '' }, at())
    await seen(ida, 1)
    await seen(idb, 1)
    // The hub no longer lists a: its tombstone takes a's tokens, b's stay.
    expect(await sync({ ok: true, value: [conn(b)] })).toMatchObject({ ok: true, writes: 1 })
    expect([await tokens(ida), await tokens(idb)]).toEqual([0, 1])
    // b's prepare answered again (the same generation) keeps them; the name prepared afresh (generation 4) takes them.
    await store.prepared(view(b), { name: 'Desk', about: '' }, at())
    expect(await tokens(idb)).toBe(1)
    await store.prepared(view(b, { generation: 4 }), { name: 'Other desk', about: '' }, at())
    expect(await tokens(idb)).toBe(0)
  })

  it('the links a connection\'s tools returned go with it, as its tokens do: on a remove, on the sync\'s `absent` tombstone and on a newer generation\'s prepare; a retried prepare keeps them, and another connection\'s stay', async () => {
    const [a, b, c] = [slug(), slug(), slug()]
    const [ida, idb, idc] = [`mcp:${a}`, `mcp:${b}`, `mcp:${c}`]
    const links = (account: string) => db.prepare('SELECT COUNT(*) AS n FROM chat_tool_links WHERE account_id = ?').bind(account).first<number>('n')
    const seen = (acc: string, chat: string) => db.prepare('INSERT INTO chat_tool_links (chat_id, digest, account_id, seen_at_ms) VALUES (?, ?, ?, ?)').bind(chat, `f${acc}${chat}`.padEnd(32, '0').slice(0, 32), acc, T).run()
    for (const s of [a, b, c]) await store.prepared(view(s), { name: 'Notes', about: '' }, at())
    for (const id of [ida, idb, idc]) { await seen(id, 'chat-1'); await seen(id, 'chat-2') }
    await store.removed(ida, true, 2, at())
    expect([await links(ida), await links(idb), await links(idc)]).toEqual([0, 2, 2])
    // The hub no longer lists b: its tombstone takes b's links in every chat.
    expect(await sync({ ok: true, value: [conn(c)] })).toMatchObject({ ok: true })
    expect([await links(idb), await links(idc)]).toEqual([0, 2])
    await store.prepared(view(c), { name: 'Notes', about: '' }, at())
    expect(await links(idc)).toBe(2)
    await store.prepared(view(c, { generation: 4 }), { name: 'Other notes', about: '' }, at())
    expect(await links(idc)).toBe(0)
  })

  it('a write that lands between the sync\'s read and its batch wins: the statement refuses the older facts, and its tools, line and notice with them', async () => {
    for (const [name, meanwhile] of [
      ['a newer policy revision', 'policy_rev = 3'],
      ['the same revision, written later', `synced_at_ms = ${T + 10}`],
    ] as const) {
      const a = slug()
      await sync({ ok: true, value: [conn(a)] })
      const since = await lastLineId(db)
      const r = await sync({ ok: true, value: [conn(a, { policyRev: name === 'a newer policy revision' ? 2 : 1, state: 'live', tools: [tool('t1', 'read', { hidden: 'changed' })] })] }, {
        beforeBatch: async () => { await db.prepare(`UPDATE tool_connections SET state = 'sign_in_again', ${meanwhile} WHERE account_id = ?`).bind(`mcp:${a}`).run() },
      })
      expect(r, name).toMatchObject({ ok: true, writes: 1 })
      expect(await rowsOf([`mcp:${a}`]), name).toMatchObject([{ state: 'sign_in_again' }])
      expect((await linesSince(db, since)).filter(l => l.target_id === `mcp:${a}`), name).toEqual([])
      expect([await toolsOf(`mcp:${a}`), await noticesOf([`mcp:${a}`])], name).toEqual([[], []])
    }
  })

  it('a stale or removed connection writes nothing, its tools included', async () => {
    const [a, b] = [slug(), slug()]
    await sync({ ok: true, value: [conn(a, { generation: 3, policyRev: 4 }), conn(b, { generation: 2, policyRev: 1 })] }, { now: () => T + 10 })
    await store.removed(`mcp:${b}`, true, 0, at())
    const since = await lastLineId(db)
    const tools = () => [tool('t1', 'read', { hidden: 'changed' })]
    for (const [generation, policyRev] of [[2, 9], [3, 3], [3, 4]] as const) {
      // The last one is the same revision, read before the row's write (an earlier clock).
      expect(await sync({ ok: true, value: [conn(a, { generation, policyRev, state: 'live', tools: tools() }), conn(b, { generation: 2, policyRev: 1, tools: tools() })] }, { now: () => T + 5 })).toMatchObject({ ok: true, writes: 0 })
    }
    const ids = [`mcp:${a}`, `mcp:${b}`]
    expect((await linesSince(db, since)).filter(l => ids.includes(l.target_id ?? ''))).toEqual([])
    expect([await noticesOf(ids), await toolsOf(ids[0]!), await toolsOf(ids[1]!)]).toEqual([[], [], []])
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toMatchObject([{ generation: 3, policy_rev: 4, state: 'needs_review' }, { removed: 'removed' }])
  })

  it('an older generation or policy revision doesn\'t move a row back; the same revision may change the state', async () => {
    const a = slug()
    await sync({ ok: true, value: [conn(a, { generation: 2, policyRev: 5, state: 'live' })] })
    await sync({ ok: true, value: [conn(a, { generation: 2, policyRev: 4, state: 'needs_review' })] })
    await sync({ ok: true, value: [conn(a, { generation: 1, policyRev: 9, state: 'needs_review' })] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ generation: 2, policy_rev: 5, state: 'live' }])
    await sync({ ok: true, value: [conn(a, { generation: 2, policyRev: 5, state: 'sign_in_again' })] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ generation: 2, policy_rev: 5, state: 'sign_in_again' }])
    await sync({ ok: true, value: [conn(a, { generation: 3, policyRev: 1, state: 'waiting_signin', path: 'signin' })] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ generation: 3, policy_rev: 1, state: 'waiting_signin', path: 'signin' }])
  })
})

describe('nothing but the listed facts reaches the copy, a backup or an export (failure 5)', () => {
  const CANARY = 'sk_live_CANARY_r2'
  it('a hub answer carrying an address, settings and a key: none of it in D1, the backup or the brand export', async () => {
    const a = slug()
    const hostile = {
      ...conn(a, { path: 'key', state: 'live' }),
      destinations: { mcp: `https://${CANARY.toLowerCase().replaceAll('_', '-')}.example.com/mcp`, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
      settings: { tenant: CANARY }, key: CANARY, client: { secret: CANARY }, era: 'modern',
    }
    expect(await sync({ ok: true, value: [hostile] })).toMatchObject({ ok: true, writes: 1 })
    // A route's own write, with a view that carries the same.
    const b = slug()
    await store.prepared(view(b, { settings: { tenant: CANARY }, destinations: { ...view(b).destinations!, mcp: `https://canary-${b}.example.com/${CANARY}` } }), { name: 'Billing', about: 'Invoices' }, at())
    const all = JSON.stringify((await db.prepare('SELECT * FROM tool_connections').all()).results)
    expect(all).toContain(`mcp:${a}`)
    expect(all).toContain('Billing')
    expect(all.toLowerCase()).not.toContain('canary')

    const bucket = env.FILES as R2Bucket
    const manifest = await backup({ db, bucket, nowMs: T })
    const listed = await bucket.list({ prefix: `backups/d1/${manifest.backupId}/` })
    let dumped = ''
    for (const o of listed.objects) dumped += await (await bucket.get(o.key))!.text()
    expect(dumped).toContain(`mcp:${a}`)
    expect(dumped.toLowerCase()).not.toContain('canary')

    const plan = await planExport({ db, bucket, at: { actorId: SYSTEM_MEMBER_ID, requestId: reqId(), nowMs: T } }, { kind: 'brand' })
    if (!('ok' in plan)) throw new Error(`export refused: ${plan.refused}`)
    const exported = await new Response(runExport({ db, bucket, at: { actorId: SYSTEM_MEMBER_ID, requestId: reqId(), nowMs: T } }, plan.ok)).text()
    expect(exported).toContain(`mcp:${b}`)
    expect(exported).toContain('Invoices')
    expect(exported.toLowerCase()).not.toContain('canary')
  })
})

describe('a refused or unreadable answer writes nothing (failure 6)', () => {
  it('a hub error, a malformed answer and a throw each answer a code and write nothing', async () => {
    const a = slug()
    await sync({ ok: true, value: [conn(a)] })
    const before = await rowsOf([`mcp:${a}`])
    expect(await sync({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } })).toEqual({ ok: false, code: 'upstream_unavailable' })
    expect(await sync({ nonsense: 1 })).toEqual({ ok: false, code: 'internal' })
    const thrown = await syncConnections({ db, hub: { listConnections: async () => { throw new Error('gone') } }, requestId: reqId(), now: () => T, log: () => {} })
    expect(thrown).toEqual({ ok: false, code: 'upstream_unavailable' })
    expect(await rowsOf([`mcp:${a}`])).toEqual(before)
  })
})

describe('the routes\' writes', () => {
  it('route 161\'s write: one prepared line per generation, a retried prepare writes no second, a later generation writes its own', async () => {
    const a = slug()
    const since = await lastLineId(db)
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    // A sync placeholder before the prepare's write doesn't swallow the line: a fresh slug, synced first.
    const b = slug()
    await sync({ ok: true, value: [conn(b)] })
    await store.prepared(view(b), { name: 'Desk', about: 'Help' }, at())
    const lines = (await linesSince(db, since)).filter(l => [`mcp:${a}`, `mcp:${b}`].includes(l.target_id ?? ''))
    expect(lines.map(l => [l.action, l.target_id, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['connection.prepared', `mcp:${a}`, adminId, { accountId: `mcp:${a}`, transport: 'https', path: 'none', generation: 1 }],
      ['connection.prepared', `mcp:${b}`, adminId, { accountId: `mcp:${b}`, transport: 'https', path: 'none', generation: 1 }],
    ])
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toMatchObject([{ name: 'Notes', prepared_generation: 1 }, { name: 'Desk', about: 'Help', prepared_generation: 1 }])
  })

  it('route 163\'s write: the text and facts, and a line naming the parts; none named, no line', async () => {
    const a = slug()
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    const since = await lastLineId(db)
    await store.changed(view(a, { policyRev: 2, settings: { region: 'eu' } }), { about: 'Shared notes' }, ['about', 'settings'], at())
    await store.changed(view(a, { policyRev: 2, settings: { region: 'eu' } }), {}, [], at())
    const lines = (await linesSince(db, since)).filter(l => l.target_id === `mcp:${a}`)
    expect(lines.map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['connection.changed', { accountId: `mcp:${a}`, changed: ['about', 'settings'] }]])
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ name: 'Notes', about: 'Shared notes', admin_may_sign_in: 0, policy_rev: 2 }])
  })

  it('route 163\'s write on an absent tombstone takes it back; an older revision keeps the facts but the text and line land', async () => {
    const a = slug()
    await store.prepared(view(a, { generation: 2, policyRev: 5, state: 'live' }), { name: 'Notes', about: '' }, at())
    await sync({ ok: true, value: [] })
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: 'absent' }])
    const since = await lastLineId(db)
    await store.changed(view(a, { generation: 2, policyRev: 4, state: 'needs_review' }), { name: 'Desk' }, ['name'], at())
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: null, removed_at_ms: null, name: 'Desk', generation: 2, policy_rev: 5, state: 'live' }])
    expect((await linesSince(db, since)).filter(l => l.target_id === `mcp:${a}`).map(l => l.action)).toEqual(['connection.changed'])
  })

  it('route 161\'s write takes back a removed tombstone only at a generation past it', async () => {
    const a = slug()
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    await store.removed(`mcp:${a}`, true, 2, at())
    await store.prepared(view(a), { name: 'Back', about: '' }, at())
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: 'removed', name: 'Notes', generation: 2 }])
    await store.prepared(view(a, { generation: 3 }), { name: 'Back', about: '' }, at())
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: null, name: 'Back', generation: 3 }])
    // And an older remove landing late never tombstones the newer row.
    await store.removed(`mcp:${a}`, true, 2, at())
    expect(await rowsOf([`mcp:${a}`])).toMatchObject([{ removed: null, generation: 3 }])
  })

  it('route 171\'s write: a removed tombstone and one line; removing again writes nothing; no row: the line alone', async () => {
    const a = slug()
    await store.prepared(view(a), { name: 'Notes', about: '' }, at())
    const since = await lastLineId(db)
    await store.removed(`mcp:${a}`, false, 0, at())
    await store.removed(`mcp:${a}`, false, 0, at())
    const b = slug()
    await store.removed(`mcp:${b}`, true, 0, at())
    const lines = (await linesSince(db, since)).filter(l => [`mcp:${a}`, `mcp:${b}`].includes(l.target_id ?? ''))
    expect(lines.map(l => [l.action, l.target_id, JSON.parse(l.args_json)])).toEqual([
      ['connection.removed', `mcp:${a}`, { accountId: `mcp:${a}`, revoked: false }],
      ['connection.removed', `mcp:${b}`, { accountId: `mcp:${b}`, revoked: true }],
    ])
    expect(await rowsOf([`mcp:${a}`, `mcp:${b}`])).toMatchObject([{ removed: 'removed' }])
  })

  it('two removals of a connection with no copy row write one tombstone and one line, even when both read no row first', async () => {
    const a = slug()
    const id = `mcp:${a}`
    const since = await lastLineId(db)
    // Two DBs whose first batch matching `when` waits until both have reached it, then both run.
    let arrived = 0
    let open!: () => void
    const gate = new Promise<void>(r => { open = r })
    const meet = () => { if (++arrived === 2) open(); return gate }
    const when = /INSERT INTO audit_log/
    await Promise.all([
      toolConnectionStore({ db: withBarrier(db, when, meet) }).removed(id, true, 2, at()),
      toolConnectionStore({ db: withBarrier(db, when, meet) }).removed(id, true, 2, at()),
    ])
    const lines = (await linesSince(db, since)).filter(l => l.target_id === id)
    expect(lines.map(l => l.action)).toEqual(['connection.removed'])
    expect(await rowsOf([id])).toMatchObject([{ removed: 'removed', generation: 2 }])
  })
})

// The Admin's hand-off is gone: nothing rings the admins' bell for a connection that waits for a credential.
describe('no connection notices', () => {
  const mark = async () => (await db.prepare('SELECT coalesce(max(rowid), 0) AS n FROM notices').first<{ n: number }>())!.n

  it('routes 161 and 163 write no notice, whatever the connection waits for; the old hand-off column is written 0', async () => {
    const since = await mark()
    const ids: string[] = []
    for (const state of ['waiting_signin', 'waiting_key'] as const) {
      const a = slug()
      ids.push(`mcp:${a}`)
      const path = state === 'waiting_key' ? 'key' : 'signin'
      await store.prepared(view(a, { state, path }), { name: 'Desk', about: '' }, at())
      await store.changed(view(a, { policyRev: 2, state, path, settings: { region: 'eu' } }), {}, ['settings'], at())
    }
    expect((await db.prepare('SELECT count(*) AS n FROM notices WHERE rowid > ?').bind(since).first<{ n: number }>())!.n).toBe(0)
    expect((await rowsOf(ids)).map(r => r.admin_may_sign_in)).toEqual([0, 0])
  })
})
