// Snapshot, confirm and drift end to end in the hub: the gateway's routes 168 and 169, the
// connection's object, connectionCall with drift.ts's hooks, against the fixture servers. Every "nothing reached the
// server" claim is read from the fixtures' own request log, with a control in the same test that the path ran.
// Ways it could go wrong, written first: a partial list replacing the snapshot; a failed
// refresh marking tools `gone`; a stale list still callable; a confirm that ignores the generation; a new tool callable;
// an updated tool that stops working or loses its mode; a confirm brought back by a remove and a new prepare; a list read
// before a confirm stored over it; a refresh sent again and again while the server is down.
import type { Tool } from '@modelcontextprotocol/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { LIST_TTL_MS, MODERN_KEY } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { CONNECTION_CAPS } from '../index/contract'
import { ConnectionViewSchema } from '../index/schemas'
import type { Upstream } from '../oauth/http'
import type { ConnectionCallRequest } from './call'
import * as G from './gateway'
import { objectOps, type ConnectionHooks } from './hooks'
import { LAST_READ_STEP_MS, checkRecord, viewOf, withCredential, type ConnectionRecord } from './record'
import { callFresh, LIST_TTL } from './snapshot'
import { binding, ConnWorld, deferred, fixtureResolver, firstAdmin, server } from './testing/kit'

const MODERN = `https://${HOSTS.modern}`
const ID = 'mcp:helpdesk'
const KEY_HOOK: ConnectionHooks['credentialFor'] = async () => ({ ok: true, value: { credential: { header: 'X-Api-Key', value: MODERN_KEY }, cls: 'key' } })

let fx: McpFixtures
let w: ConnWorld
/** Every request goes through here first (a test plants an answer or holds one). */
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const reached = (url: string) => {
  const u = new URL(url)
  return fx.log.for(u.host, u.pathname)
}
const count = (url: string, rpc: string) => reached(url).filter(e => e.rpc === rpc).length

async function prepare(url: string, path: 'none' | 'key' = 'none') {
  const p = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(url, { path }) })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  if (path === 'key') w.hooks.credentialFor = KEY_HOOK
}
/** Route 168: refreshed first when stale, then the stored snapshot. */
const tools = () => G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })
const hashOf = (name: string) => record().tools.find(t => t.name === name)!.defHash
/** Route 169 for the tools named, at the record's generation and revision now (or the ones given). */
const confirm = (modes: Record<string, 'read' | 'write' | 'off'>, over: { generation?: number; ifRev?: number } = {}) =>
  G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId: ID, generation: over.generation ?? record().generation, ifRev: over.ifRev ?? record().policyRev,
    tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: hashOf(name), mode })),
  })
const call = (req: ConnectionCallRequest) => w.core(ID).connectionCall(ID, req)
const read = (tool: string, args: Record<string, unknown> = { id: 'n1' }) => call({ kind: 'read', tool, args })
/** A read as the read path makes it (the list refreshed first when stale, then the call: snapshot.ts `callFresh`). */
const freshRead = (tool: string, args: Record<string, unknown> = { id: 'n1' }) => {
  const core = w.core(ID)
  return callFresh({ read: () => record(), now: () => w.clock.ms, call: req => core.connectionCall(ID, req), commit: () => null }, { kind: 'read', tool, args })
}
const later = (ms: number) => {
  w.clock.ms += ms
}

describe('a new tool is never callable; a confirmed one is', () => {
  it('after the first list every tool is `new` and nothing runs; once confirmed as a read, the read reaches the server', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    const t = await tools()
    expect(t.ok && t.value.tools.map(x => [x.name, x.mode, x.hidden])).toEqual([
      ['notes_search', 'new', null], ['notes_read', 'new', null], ['notes_write', 'new', null], ['region_lookup', 'new', null],
    ])
    // Nothing confirmed: the connection isn't live, so nothing runs at all.
    expect(record().state).toBe('needs_review')
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'not_configured' }, sent: 'no' })
    // Live with another tool confirmed, the new one still never runs (beforeCall).
    expect(await confirm({ notes_search: 'read' })).toMatchObject({ ok: true })
    expect(record().state).toBe('live')
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(0)
    // The control: confirmed, it runs (and a write tool confirmed `off` still can't be written).
    expect(await confirm({ notes_read: 'read', notes_write: 'off' })).toMatchObject({ ok: true })
    expect(await read('notes_read')).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(1)
    expect(await call({ kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: { generation: record().generation, defHash: hashOf('notes_write'), policyRev: record().policyRev, authority: 'approval' } }))
      .toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(1)
  })

  it('route 168 answers the stored snapshot: exactly the text the model reads, and no list while it is fresh', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    const first = await tools()
    const lists = count(url, 'tools/list')
    const again = await tools()
    expect(again).toEqual(first)
    expect(count(url, 'tools/list')).toBe(lists)
    expect(first.ok && first.value.tools.find(x => x.name === 'notes_search')).toMatchObject({ title: 'Search notes', description: 'Search the team notes by text.', readOnlyHint: true })
  })
})

describe('the last read a connection answered (`lastReadAtMs`)', () => {
  it('is stamped by a read the server answered, at most once a minute, and never by a refused read, a write or a list', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    expect(record().lastReadAtMs).toBeUndefined()
    await confirm({ notes_read: 'read', notes_write: 'off' })
    // Refused before it reaches the server (a write tool confirmed off): no stamp.
    expect(await read('notes_write')).toMatchObject({ ok: false })
    expect(record().lastReadAtMs).toBeUndefined()
    expect(await read('notes_read')).toMatchObject({ ok: true })
    const first = w.clock.ms
    expect(record().lastReadAtMs).toBe(first)
    // Inside the step the record is not written again; past it the stamp moves.
    later(LAST_READ_STEP_MS - 1)
    expect(await read('notes_read')).toMatchObject({ ok: true })
    expect(record().lastReadAtMs).toBe(first)
    later(1)
    // The list has gone stale by now, so this read refreshes it first (a list stamps nothing itself).
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    expect(record().lastReadAtMs).toBe(first + LAST_READ_STEP_MS)
    expect(checkRecord(record())).toEqual({ ok: true })
    expect(viewOf(record())).toMatchObject({ lastReadAtMs: first + LAST_READ_STEP_MS, lastError: null, stepUp: [] })
    expect(ConnectionViewSchema.safeParse(viewOf(record())).success).toBe(true)
  })
})

describe('an updated tool keeps its mode and keeps working (the fixture\'s changing tool)', () => {
  it('the next refresh after the server changes it keeps it a read at the new hash, and the read reaches the server with no Admin', async () => {
    const url = `${MODERN}/changing/mcp`
    await prepare(url)
    await tools()
    const before = hashOf('notes_read')
    await confirm({ notes_read: 'read', notes_search: 'read' })
    expect(await read('notes_read')).toMatchObject({ ok: true })
    expect(fx.setToolsVersion(url, 2)).toBe(true)
    later(LIST_TTL_MS)
    // Stale now: a call is refused until a refresh, and nothing reaches the server.
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    await tools()
    const t = record().tools.find(x => x.name === 'notes_read')!
    expect(t).toMatchObject({ hidden: null, mode: 'read', confirmedHash: t.defHash })
    expect(t.defHash).not.toBe(before)
    expect(t.description).toContain('UPSTREAM TEXT')
    const calls = count(url, 'tools/call')
    expect(await read('notes_read')).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(calls + 1)
    // The unchanged tool still runs, and the connection is still live.
    expect(await read('notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(record().state).toBe('live')
    // An Admin's confirm made on the old text is still refused as stale: they reread the tool before setting it.
    expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: record().generation, ifRev: record().policyRev, tools: [{ name: 'notes_read', defHash: before, mode: 'off' }] }))
      .toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(record().tools.find(x => x.name === 'notes_read')).toMatchObject({ mode: 'read' })
  })

  it('a HeaderMismatch answer makes the list stale, so the next call refreshes first', async () => {
    const url = `${MODERN}/header-drift/mcp`
    await prepare(url)
    await tools()
    await confirm({ region_lookup: 'read' })
    expect(await read('region_lookup', { region: 'eu' })).toMatchObject({ ok: false, error: { code: 'definition_changed' } })
    expect(record().list).toMatchObject({ complete: false })
    const calls = count(url, 'tools/call')
    expect(await read('region_lookup', { region: 'eu' })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls)
  })

  it('a HeaderMismatch answer still makes the list stale when another tool is confirmed while the call is out', async () => {
    const url = `${MODERN}/header-drift/mcp`
    await prepare(url)
    await tools()
    await confirm({ region_lookup: 'read', notes_search: 'read' })
    const answered = deferred()
    const release = deferred()
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await next(req)
      if (body.method === 'tools/call') {
        answered.resolve()
        await release.promise
      }
      return res
    }
    const pending = read('region_lookup', { region: 'eu' })
    await answered.promise
    expect(await confirm({ notes_search: 'off' })).toMatchObject({ ok: true })
    release.resolve()
    expect(await pending).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'unknown' })
    expect(record().list).toMatchObject({ complete: false })
  })
})

describe('a remove and a new prepare do not bring a confirm back', () => {
  it('a lost object: removed, prepared again, the same name and hash list as `new` and nothing runs', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    const hash = hashOf('notes_read')
    await confirm({ notes_read: 'read' })
    expect(await read('notes_read')).toMatchObject({ ok: true })
    // The object loses its storage (the hub keeps no backup): the index still lists it, so a remove takes it out.
    w.stores.delete(ID)
    w.evict(ID)
    expect(await G.removeConnection(w.deps(), server, { actor: firstAdmin, accountId: ID })).toMatchObject({ ok: true })
    await prepare(url)
    await tools()
    expect(record().tools.find(t => t.name === 'notes_read')).toMatchObject({ defHash: hash, mode: 'new', confirmedHash: null, confirmedGen: null })
    expect(record().state).toBe('needs_review')
    await confirm({ notes_search: 'read' })
    const calls = count(url, 'tools/call')
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls)
  })

  it('a confirm for another generation is refused, and nothing changes', async () => {
    await prepare(`${MODERN}/open/mcp`)
    await tools()
    const before = record()
    expect(await confirm({ notes_read: 'read' }, { generation: before.generation + 1 })).toMatchObject({ ok: false, error: { code: 'connect_stale', message: expect.stringContaining('generation') } })
    expect(await confirm({ notes_read: 'read' }, { ifRev: before.policyRev + 1 })).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    expect(record()).toEqual(before)
  })
})

describe('freshness (N43)', () => {
  /** Answers every page of a list with the given `ttlMs` values (page n gets ttls[n], or the last). */
  const ttlPlant = (ttls: number[]) => {
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string; params?: { cursor?: string } }
      const res = await next(req)
      if (body.method !== 'tools/list' || !res.ok) return res
      const n = body.params?.cursor === undefined ? 0 : Number(body.params.cursor.replace('page-', '')) / 2
      const page = (await res.json()) as { result: Record<string, unknown> }
      return Response.json({ ...page, result: { ...page.result, ttlMs: ttls[Math.min(n, ttls.length - 1)] } })
    }
  }

  it('a `ttlMs` of 0 (the official SDK server\'s default): fresh for a call for 60 s, then each call refreshes first and then goes out', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([0])
    await prepare(url)
    await tools()
    expect(record().list).toMatchObject({ ttlMs: 0, complete: true })
    await confirm({ notes_read: 'read' })
    // Within the call floor the list is fresh for a call: it goes out without a new list.
    const lists = count(url, 'tools/list')
    later(LIST_TTL.callFloorMs - 1)
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    expect([count(url, 'tools/call'), count(url, 'tools/list')]).toEqual([1, lists])
    // Past it, a call that didn't refresh is refused, and nothing reaches the server.
    later(1)
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(1)
    // The call path refreshes first, and the refresh made for the call lets that call out: twice, two lists, two calls.
    const discovers = count(url, 'server/discover')
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    later(LIST_TTL.callFloorMs)
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(3)
    // One whole list (every page) before each call, on the era the first list found: no new probe.
    expect([count(url, 'tools/list'), count(url, 'server/discover')]).toEqual([lists + 4, discovers])
  })

  it('a token holds only briefly, and only for a list at least as new as it names: a late one or a future one is refused', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([0])
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    const fetched = record().list!.fetchedAtMs
    later(LIST_TTL.callFloorMs)
    // A token naming a list newer than the stored one: refused.
    expect(await call({ kind: 'read', tool: 'notes_read', args: { id: 'n1' }, refreshed: { fetchedAtMs: fetched + 1, untilMs: fetched + LIST_TTL.callGraceMs } })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    later(LIST_TTL.callGraceMs)
    expect(await call({ kind: 'read', tool: 'notes_read', args: { id: 'n1' }, refreshed: { fetchedAtMs: fetched, untilMs: fetched + LIST_TTL.callGraceMs } })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
    expect(count(url, 'tools/call')).toBe(0)
  })

  it('two calls at once on a `ttlMs` 0 server: a newer list stored while the first is in flight doesn\'t fail it after it was sent', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([0])
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    const reached = deferred()
    const release = deferred()
    const plant = through
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await plant(req, next)
      if (body.method === 'tools/call' && count(url, 'tools/call') === 1) {
        reached.resolve()
        await release.promise
      }
      return res
    }
    later(1)
    const a = freshRead('notes_read')
    await reached.promise
    later(1)
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    release.resolve()
    expect(await a).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(2)
  })

  it('a refresh whose store a confirm overtook gives no token, even at the same instant: the call is refused and sends nothing', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([0])
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    // The list has answered and is being hashed when the confirm lands: its store is refused by the fence.
    const listing = deferred()
    const release = deferred()
    const after = w.hooks.afterCall
    w.hooks.afterCall = async ctx => {
      if (ctx.request.kind === 'list' && ctx.result.ok) {
        listing.resolve()
        await release.promise
      }
      return after(ctx)
    }
    later(LIST_TTL.callFloorMs)
    const pending = freshRead('notes_read')
    await listing.promise
    expect(await confirm({ notes_search: 'read' })).toMatchObject({ ok: true })
    release.resolve()
    expect(await pending).toMatchObject({ ok: false, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(0)
  })

  it('route 168 on a `ttlMs` 0 server lists again only after a short floor, never on every read', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([0])
    await prepare(url)
    await tools()
    const lists = count(url, 'tools/list')
    await tools()
    later(LIST_TTL.readFloorMs - 1)
    await tools()
    expect(count(url, 'tools/list')).toBe(lists)
    later(1)
    await tools()
    expect(count(url, 'tools/list')).toBeGreaterThan(lists)
  })

  it('a list shorter-lived than the call\'s own awaits: the refresh made for the call still lets it out', async () => {
    const url = `${MODERN}/open/mcp`
    ttlPlant([1])
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    w.resolvePublic = async host => {
      later(5)
      return fixtureResolver(host)
    }
    const r = await freshRead('notes_read')
    expect(r, JSON.stringify(r)).toMatchObject({ ok: true })
  })

  it('a refresh that fails gives the call no token: it is refused, and nothing reaches the server', async () => {
    const url = `${MODERN}/list-fails/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    fx.setToolsVersion(url, 2)
    // Past the failed refresh's grace (within it the last whole list still holds: the test below).
    later(LIST_TTL_MS + LIST_TTL.failedGraceMs)
    const calls = count(url, 'tools/call')
    expect(await freshRead('notes_read')).toMatchObject({ ok: false, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls)
  })

  it('a mixed-freshness page set: the list is as fresh as its stalest page', async () => {
    ttlPlant([120_000, 70_000, 90_000])
    await prepare(`${MODERN}/open/mcp`)
    await tools()
    expect(record().list).toMatchObject({ ttlMs: 70_000, complete: true })
    await confirm({ notes_read: 'read' })
    later(69_999)
    expect(await read('notes_read')).toMatchObject({ ok: true })
    later(1)
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' } })
  })

  it('a credential change flips the list: stale at once, refreshed under the new generation, and every confirm still holds (the same binding)', async () => {
    const url = `${MODERN}/key/mcp`
    await prepare(url, 'key')
    w.store(ID).put('record', { ...record(), state: 'needs_review' })
    await tools()
    await confirm({ notes_read: 'read' })
    expect(await read('notes_read')).toMatchObject({ ok: true })
    const changed = withCredential(record(), 'key', { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, 'needs_review')
    expect(checkRecord(changed)).toEqual({ ok: true })
    w.store(ID).put('record', changed)
    expect(record().list).toBeNull()
    const calls = count(url, 'tools/call')
    // The list was fetched under the old key: nothing goes until it is read again under the new one.
    expect(await read('notes_read')).toMatchObject({ ok: false, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls)
    await tools()
    expect(record().list).toMatchObject({ complete: true })
    // The binding is the same, so the confirm made under the old key holds: the tool keeps its mode, shows as it was,
    // and the connection is live again with no Admin step.
    expect(record().tools.find(t => t.name === 'notes_read')).toMatchObject({ mode: 'read', hidden: null, confirmedGen: changed.generation - 1 })
    expect(record().state).toBe('live')
    expect(await read('notes_read')).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(calls + 1)
  })
})

describe('a failed refresh marks nothing gone, and past its 10-minute grace blocks calls', () => {
  it('within the grace: a confirmed read still runs on the last whole list, the state stays live, a new tool still never runs', async () => {
    const url = `${MODERN}/list-fails/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    const held = record().tools
    fx.setToolsVersion(url, 2)
    later(LIST_TTL_MS)
    const calls = count(url, 'tools/call')
    // The call's refresh fails; the last whole list still lets the confirmed read out, and the failure is recorded.
    expect(await freshRead('notes_read')).toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(calls + 1)
    expect(record()).toMatchObject({ state: 'live', lastError: { code: 'upstream_unavailable' } })
    expect(record().tools).toEqual(held)
    // The grace never makes an unconfirmed tool callable (drift.ts checks the confirm against the held list).
    expect(await read('notes_search', { query: 'fern' })).toMatchObject({ ok: false, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls + 1)
    // To its last instant, then refused.
    later(LIST_TTL.failedGraceMs - 1)
    expect(await read('notes_read')).toMatchObject({ ok: true })
    later(1)
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls + 2)
  })

  it('a list read whole and refused (its confirmed tools outgrew the snapshot) gets no grace: the next call is refused, and a later unreachable server doesn\'t bring it back', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    // A duplicate name or a list past the caps is stored now (the first kept, the rest counted), so the one list still
    // refused whole is one whose confirmed tools no longer fit: enough of them to pass the byte cap once each grows.
    const pads = Array.from({ length: Math.ceil(CONNECTION_CAPS.snapshotBytes / 60_000) + 1 }, (_, i) => `pad_${String(i).padStart(3, '0')}`)
    let grown = false
    let down = false
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      if (body.method === 'tools/list' && down) return new Response('upstream unavailable', { status: 503 })
      const res = await next(req)
      if (body.method !== 'tools/list' || !res.ok) return res
      const page = (await res.json()) as { result: { tools: Tool[] } }
      const padded = pads.map((name): Tool => ({ name, description: 'A pad.', inputSchema: { type: 'object', ...(grown ? { $comment: 'x'.repeat(60_000) } : {}) } }))
      return Response.json({ ...page, result: { ...page.result, tools: [...page.result.tools, ...padded] } })
    }
    await tools()
    await confirm({ notes_read: 'read', ...Object.fromEntries(pads.map(name => [name, 'off' as const])) })
    const held = record().tools
    grown = true
    later(LIST_TTL_MS)
    const calls = count(url, 'tools/call')
    expect(await freshRead('notes_read')).toMatchObject({ ok: false, sent: 'no' })
    expect(record()).toMatchObject({ state: 'unavailable', lastError: { code: 'result_too_large' }, list: { complete: false } })
    expect(record().tools).toEqual(held)
    down = true
    later(LIST_TTL.retryAfterFailureMs)
    expect(await freshRead('notes_read')).toMatchObject({ ok: false, sent: 'no' })
    expect(record()).toMatchObject({ lastError: { code: 'upstream_unavailable' }, list: { complete: false } })
    expect(count(url, 'tools/call')).toBe(calls)
  })

  it('page 2 fails past the grace: the snapshot is as it was, calls are refused, the state says so, and no new refresh for 30 s', async () => {
    const url = `${MODERN}/list-fails/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read', notes_write: 'off' })
    const held = record().tools
    expect(await read('notes_read')).toMatchObject({ ok: true })
    fx.setToolsVersion(url, 2)
    later(LIST_TTL_MS + LIST_TTL.failedGraceMs)
    await tools()
    expect(record().tools).toEqual(held)
    expect(record().tools.some(t => t.hidden === 'gone')).toBe(false)
    expect(record()).toMatchObject({ state: 'unavailable', lastError: { code: 'upstream_unavailable' } })
    const calls = count(url, 'tools/call')
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(calls)
    // Not tried again for 30 s; then tried, and once the server answers whole the connection is live again.
    const lists = count(url, 'tools/list')
    later(LIST_TTL.retryAfterFailureMs - 1)
    await tools()
    expect(count(url, 'tools/list')).toBe(lists)
    later(1)
    fx.setToolsVersion(url, 1)
    await tools()
    expect(count(url, 'tools/list')).toBeGreaterThan(lists)
    expect(record()).toMatchObject({ state: 'live', lastError: null })
    expect(await read('notes_read')).toMatchObject({ ok: true })
  })
})

describe('a call racing a confirm sees one or the other', () => {
  it('the confirm lands before the last check: the read is stopped and nothing reaches the server', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read', notes_search: 'read' })
    const gate = deferred<boolean>()
    const asked = deferred()
    w.resolvePublic = async () => {
      asked.resolve()
      return gate.promise
    }
    const pending = read('notes_read')
    await asked.promise
    // A confirm that concerns the read's own tool (another tool's confirm lets it finish: call.test.ts).
    expect(await confirm({ notes_read: 'off' })).toMatchObject({ ok: true })
    gate.resolve(true)
    expect(await pending).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(0)
  })

  it('the confirm lands after the send: the request left under the old confirm, and its answer is dropped (sent: unknown)', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read', notes_search: 'read' })
    const answered = deferred()
    const release = deferred()
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await next(req)
      if (body.method === 'tools/call') {
        answered.resolve()
        await release.promise
      }
      return res
    }
    const rev = record().policyRev
    const pending = read('notes_read')
    await answered.promise
    expect(count(url, 'tools/call')).toBe(1)
    expect(await confirm({ notes_read: 'off' })).toMatchObject({ ok: true, value: { policyRev: rev + 1 } })
    release.resolve()
    expect(await pending).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'unknown' })
    expect(count(url, 'tools/call')).toBe(1)
  })

  it('a list read before a confirm is never stored over it', async () => {
    const url = `${MODERN}/changing/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    fx.setToolsVersion(url, 2)
    later(LIST_TTL_MS)
    const answered = deferred()
    const release = deferred()
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await next(req)
      if (body.method === 'tools/list') {
        answered.resolve()
        await release.promise
      }
      return res
    }
    const refresh = tools()
    await answered.promise
    // The reviewer confirms another tool meanwhile (a new policyRev).
    expect(await confirm({ notes_search: 'read' })).toMatchObject({ ok: true })
    const confirmedNow = record()
    release.resolve()
    await refresh
    expect(record().tools).toEqual(confirmedNow.tools)
    expect(record().list).toEqual(confirmedNow.list)
  })
})

describe('a list answered before a confirm, stored after it', () => {
  it('the confirm lands while the answer is being hashed: the list is never stored over it (the call\'s fence)', async () => {
    const url = `${MODERN}/changing/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    fx.setToolsVersion(url, 2)
    later(LIST_TTL_MS)
    const atStore = deferred()
    const release = deferred()
    const after = w.hooks.afterCall
    w.hooks.afterCall = async ctx => {
      if (ctx.request.kind === 'list' && ctx.result.ok) {
        atStore.resolve()
        await release.promise
      }
      return after(ctx)
    }
    const refresh = tools()
    await atStore.promise
    expect(await confirm({ notes_search: 'read' })).toMatchObject({ ok: true })
    const confirmedNow = record()
    release.resolve()
    await refresh
    expect(record()).toEqual(confirmedNow)
  })
})

describe('a schema the bounds can\'t read (#788)', () => {
  it('a `$ref` that isn\'t a valid escape: the tool is rejected, route 168 answers, and the list is stored', async () => {
    const url = `${MODERN}/open/mcp`
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await next(req)
      if (body.method !== 'tools/list') return res
      const page = (await res.json()) as { result: { tools: Tool[] } }
      return Response.json({ ...page, result: { ...page.result, tools: page.result.tools.map(t => (t.name === 'notes_read' ? { ...t, inputSchema: { type: 'object', $defs: { a: { type: 'string' } }, properties: { id: { $ref: '#/$defs/%ZZ' } } } } : t)) } })
    }
    await prepare(url)
    const t = await tools()
    expect(t.ok).toBe(true)
    expect(record().tools.find(x => x.name === 'notes_read')).toMatchObject({ hidden: 'rejected' })
    expect(record().list).toMatchObject({ complete: true })
  })
})

describe('a refresh stopped by a change is not a failure (#788)', () => {
  /** Holds the next tools/list until `release`; `listing` resolves once it is held. */
  const holdList = () => {
    const listing = deferred()
    const release = deferred()
    let held = false
    const plant = through
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      if (body.method === 'tools/list' && !held) {
        held = true
        listing.resolve()
        await release.promise
      }
      return plant(req, next)
    }
    return { listing: listing.promise, release: () => release.resolve() }
  }

  it.each([
    ['a confirm', async () => { await confirm({ notes_search: 'read' }) }],
    ['a pause', async () => { await w.core(ID).setPaused(ID, true) }],
  ])('%s landing during route 168\'s refresh: no failure recorded, the connection stays live, no backoff', async (_name, change) => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read' })
    later(LIST_TTL_MS)
    const h = holdList()
    const refresh = tools()
    await h.listing
    await change()
    h.release()
    await refresh
    expect(record()).toMatchObject({ state: 'live', lastError: null })
  })

  it('a list read before a newer one, stored after it, never puts the list time back or the tools with it', async () => {
    const url = `${MODERN}/changing/mcp`
    await prepare(url)
    await tools()
    // Two confirmed, so the connection is live (the state, and so the call's fence, stays the same).
    await confirm({ notes_read: 'read', notes_search: 'read' })
    later(LIST_TTL_MS)
    // The older list answers first but stores last.
    const atStore = deferred()
    const release = deferred()
    const after = w.hooks.afterCall
    let n = 0
    w.hooks.afterCall = async ctx => {
      if (ctx.request.kind === 'list' && ++n === 1) {
        atStore.resolve()
        await release.promise
      }
      return after(ctx)
    }
    const older = w.core(ID).connectionCall(ID, { kind: 'list' })
    await atStore.promise
    fx.setToolsVersion(url, 2)
    later(10)
    expect(await w.core(ID).connectionCall(ID, { kind: 'list' })).toMatchObject({ ok: true })
    const newer = record()
    expect(newer.tools.find(t => t.name === 'notes_read')).toMatchObject({ hidden: null, description: expect.stringContaining('UPSTREAM TEXT') })
    release.resolve()
    await older
    expect(record().list).toEqual(newer.list)
    expect(record().tools).toEqual(newer.tools)
  })

  it('a refusal of our own (a write\'s pin) doesn\'t mark the list stale; only an answer from the server does', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_write: 'write' })
    const r = record()
    w.hooks.write = async ctx => ctx.send()
    // Our own last check refuses it mid-call (the tool is hidden meanwhile, the fence unchanged): nothing was sent.
    const gate = deferred<boolean>()
    const asked = deferred()
    w.resolvePublic = async () => {
      asked.resolve()
      return gate.promise
    }
    const pending = call({ kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: { generation: r.generation, defHash: hashOf('notes_write'), policyRev: r.policyRev, authority: 'approval' } })
    await asked.promise
    w.store(ID).put('record', { ...record(), tools: record().tools.map(t => (t.name === 'notes_write' ? { ...t, hidden: 'changed' as const } : t)) })
    gate.resolve(true)
    expect(await pending).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(record().list).toMatchObject({ complete: true })
  })
})

describe('a refresh stopped before it is sent (#788)', () => {
  it('a missing credential: recorded as a failure, so it isn\'t tried again for 30 s', async () => {
    const url = `${MODERN}/key/mcp`
    await prepare(url, 'key')
    w.store(ID).put('record', { ...record(), state: 'needs_review' })
    w.hooks.credentialFor = async () => ({ ok: false, error: { code: 'needs_key', message: 'needs a key' } })
    await tools()
    expect(record().lastError).toMatchObject({ code: 'needs_key' })
    let asked = 0
    w.hooks.credentialFor = async () => {
      asked++
      return { ok: false, error: { code: 'needs_key', message: 'needs a key' } }
    }
    await tools()
    expect(asked).toBe(0)
    later(LIST_TTL.retryAfterFailureMs)
    await tools()
    expect(asked).toBe(1)
  })
})

describe('#659: a tool the SDK leaves out is `rejected` by name, never `gone`', () => {
  it('a confirmed tool that gains a bad x-mcp-header declaration is hidden as rejected, its text not kept', async () => {
    const url = `${MODERN}/open/mcp`
    let bad = false
    through = async (req, next) => {
      const body = (await req.clone().json().catch(() => ({}))) as { method?: string }
      const res = await next(req)
      if (body.method !== 'tools/list' || !bad) return res
      const page = (await res.json()) as { result: { tools: Tool[] } }
      return Response.json({ ...page, result: { ...page.result, tools: page.result.tools.map(t => (t.name === 'notes_read' ? { ...t, inputSchema: { type: 'object', properties: { id: { type: 'number', 'x-mcp-header': 'Id' } } } } : t)) } })
    }
    await prepare(url)
    await tools()
    await confirm({ notes_read: 'read', notes_search: 'read' })
    bad = true
    later(LIST_TTL_MS)
    await tools()
    expect(record().tools.find(t => t.name === 'notes_read')).toMatchObject({ hidden: 'rejected', description: '', inputSchema: {}, mode: 'read' })
    expect(await read('notes_read')).toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
  })
})

describe('the write pin (N46)', () => {
  it('a write approved on an older definition still goes out (the approval follows the tool); a stale policy revision is refused before anything leaves', async () => {
    const url = `${MODERN}/open/mcp`
    await prepare(url)
    await tools()
    await confirm({ notes_write: 'write' })
    const r = record()
    w.hooks.write = async ctx => ctx.send()
    expect(await call({ kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: { generation: r.generation, defHash: hashOf('notes_write'), policyRev: r.policyRev - 1, authority: 'approval' } }))
      .toMatchObject({ ok: false, error: { code: 'definition_changed' }, sent: 'no' })
    expect(count(url, 'tools/call')).toBe(0)
    // Pinned to a hash the tool no longer has (the server updated it during the hold): it goes, once.
    expect(await call({ kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: { generation: r.generation, defHash: 'f'.repeat(64), policyRev: r.policyRev, authority: 'approval' } }))
      .toMatchObject({ ok: true })
    expect(count(url, 'tools/call')).toBe(1)
  })
})
