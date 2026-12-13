// Path B, an API key: key.ts over real connection objects and the helpdesk fixture (a key server,
// no sign-in metadata), in plain Node. Every claim about what was sent is read from a recording wrapper at the upstream
// (it sees every header) or the fixtures' own log; each "nothing happened" has a control in the same test (the clean
// path of the same world). Ways it can fail, written first:
//  1. a key is saved before its check, or a wrong key is saved at all, or a replacement overwrites the key in use before
//     its own check has passed (a refused or stale replacement must leave the old key and generation as they were);
//  2. the key goes to any address but `mcp` (a listed metadata or login address, a redirect's target), or in a url or body;
//  3. the key shows in an error, a result, a log line, a console line or the record (the record holds one sealed envelope);
//  4. a header the key may never take (Host, Content-Length, Cookie, any Mcp-*, forwarding, `Authorization` without a
//     scheme) is taken by prepare, or by this hook from a record that holds one;
//  5. a server that refuses a key in use leaves the tool callable (it must be `needs_key`, key dropped, nothing leaving);
//  6. an Admin gives a key where the connection doesn't allow it, or a hand-registered app where an Admin gave it;
//  7. the hand-registered app is written in a shape the sign-in doesn't read, or on a live login.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FIXTURE_APP, issuerOf, endpointBaseOf, type ProfileId } from '../../test/upstreams/mcp/as'
import { HELPDESK_KEY } from '../../test/upstreams/mcp/helpdesk'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { MODERN_BEARER_KEY } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { ConnectionActor, ConnectionBindingInput, ConnectionDestinations, HubResult } from '../index/contract'
import { parseKeyRing } from '../crypto/keyring'
import { open } from '../crypto/envelope'
import { CLIENT_DOC_URL, LEGACY, MODERN } from '../testing/fixtures/kit'
import type { Upstream } from '../oauth/http'
import { createRenewalTracker, StoredClientsSchema } from '../oauth/flow'
import { connectionHooks, objectOps } from './hooks'
import * as G from './gateway'
import { READ_CALL, READ_TOOLS } from './read'
import { keyCredential, keyCredentialFor } from './key'
import type { ConnectionRecord } from './record'
import { admin, ConnWorld, destinations, fixtureResolver, firstAdmin, server } from './testing/kit'

const HELPDESK = `https://${HOSTS.helpdesk}`
const MCP = `${HELPDESK}/mcp`
const ID = 'mcp:helpdesk'
/** A key no server holds: a canary, so a search for it finds every place it landed. */
const WRONG = 'CANARY-wrong-key-77c1d0e9'

type Seen = { url: string; method: string; redirect: string; headers: Record<string, string>; body: string }
type World = { w: ConnWorld; fx: McpFixtures; seen: Seen[]; outputs: unknown[]; through: { fn: (req: Request, next: Upstream) => Promise<Response> } }

let consoleCalls: unknown[][] = []
beforeEach(() => {
  consoleCalls = []
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleCalls.push(a))
})
afterEach(() => {
  vi.restoreAllMocks()
  const lines = consoleCalls.map(a => a.map(String).join(' '))
  // The hub's own structured lines (index/log.ts) carry no key, and nothing else is printed.
  for (const l of lines) expect(l).not.toMatch(/CANARY|test-only/)
  expect(lines.filter(l => !l.startsWith('{"event":'))).toEqual([])
})

function world(): World {
  const fx = createMcpFixtures()
  const seen: Seen[] = []
  const through: World['through'] = { fn: (req, next) => next(req) }
  const w = new ConnWorld(async req => {
    seen.push({ url: req.url, method: req.method, redirect: req.redirect, headers: Object.fromEntries(req.headers), body: req.body === null ? '' : await req.clone().text() })
    return through.fn(req, fx.fetch)
  })
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  return { w, fx, seen, outputs: [], through }
}

const keyBinding = (mcp = MCP, place: { header: string; prefix: string } = { header: 'X-Api-Key', prefix: '' }, extra: Partial<ConnectionDestinations> = {}, settings: Record<string, string> = {}): ConnectionBindingInput =>
  ({ transport: 'https', path: 'key', destinations: destinations(mcp, extra), key: place, settings })

async function prepKey(x: World, o: { binding?: ConnectionBindingInput; slug?: string } = {}): Promise<string> {
  const slug = o.slug ?? 'helpdesk'
  const r = await G.prepareConnection(x.w.deps(), server, { actor: firstAdmin, slug, binding: o.binding ?? keyBinding() })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}

const raw = (x: World, id = ID) => x.w.raw(id) as ConnectionRecord
/** Route 166's hub half, through the gateway (its parse and its actor rules), the answer kept for the canary scan. */
async function setKey(x: World, key: string, over: { actor?: ConnectionActor; id?: string } = {}): Promise<HubResult<{ state: string }>> {
  const r = await G.setConnectionCredential(x.w.deps(), server, { actor: over.actor ?? firstAdmin, accountId: over.id ?? ID, credential: { kind: 'key', key } })
  x.outputs.push(r)
  return r
}
const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok, JSON.stringify(r)).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}
const codeOf = (r: HubResult<unknown>): string => (r.ok ? 'ok' : r.error.code)

const tools = (x: World, id = ID) => G.listConnectionTools(x.w.deps(), server, { actor: firstAdmin, accountId: id })
const confirm = (x: World, modes: Record<string, 'read' | 'write' | 'off'>, id = ID) => {
  const r = raw(x, id)
  return G.confirmConnectionTools(x.w.deps(), server, { actor: firstAdmin, accountId: id, generation: r.generation, ifRev: r.policyRev, tools: Object.entries(modes).map(([name, mode]) => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode })) })
}
const read = (x: World, tool = 'tickets_search', args: Record<string, unknown> = { query: 'order' }, id = ID) => x.w.core(id).connectionCall(id, { kind: 'read', tool, args })
const list = (x: World, id = ID) => x.w.core(id).connectionCall(id, { kind: 'list' })

/** A connection with a good key, its reads confirmed, live: the clean path every refusal below is a variation of. */
async function live(x: World, key = HELPDESK_KEY): Promise<string> {
  const id = await prepKey(x)
  expect(await setKey(x, key)).toEqual({ ok: true, value: { state: 'needs_review' } })
  expect((await tools(x)).ok).toBe(true)
  expect(await confirm(x, { tickets_search: 'read', ticket_get: 'read' })).toMatchObject({ ok: true })
  expect(raw(x).state).toBe('live')
  return id
}

/** Every header value, URL and body of the requests that left: where `needle` showed up. */
const whereSeen = (seen: Seen[], needle: string) => seen.flatMap(s => [
  ...Object.entries(s.headers).filter(([, v]) => v.includes(needle)).map(([h]) => `header:${h}@${s.url}`),
  ...(s.url.includes(needle) ? [`url:${s.url}`] : []),
  ...(s.body.includes(needle) ? [`body@${s.url}`] : []),
])

describe('a key entered once makes reads work (the control for every refusal below)', () => {
  it('waiting for a key: nothing is callable; the key is checked, then saved as one sealed envelope; confirmed, a read reaches the server with it', async () => {
    const x = world()
    await prepKey(x)
    expect(raw(x)).toMatchObject({ state: 'waiting_key', key: null, generation: 1 })
    // Before a key: a list and a read both answer `needs_key`, and nothing leaves.
    expect(await list(x)).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(await read(x)).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(x.seen).toEqual([])

    expect(await setKey(x, HELPDESK_KEY)).toEqual({ ok: true, value: { state: 'needs_review' } })
    const saved = raw(x)
    expect(saved).toMatchObject({ state: 'needs_review', generation: 2, lastError: null })
    expect(saved.key).toMatchObject({ kid: expect.any(String), iv: expect.any(String), ct: expect.any(String) })
    // The record holds the key only sealed: the clear value is in no field of it.
    expect(JSON.stringify(saved)).not.toContain(HELPDESK_KEY)
    // The check: a list with the key, POSTs to the endpoint, and none without it.
    const checkRequests = x.seen.filter(s => s.url === MCP)
    expect(checkRequests.length).toBeGreaterThanOrEqual(1)
    expect(checkRequests.every(s => s.method === 'POST')).toBe(true)
    expect(checkRequests.every(s => s.headers['x-api-key'] === HELPDESK_KEY)).toBe(true)
    expect(x.fx.helpdesk.calls.filter(c => c.tool !== undefined)).toEqual([])

    // The snapshot, a confirm, then a read: the key is attached to it, and the tool answers.
    expect((await tools(x)).ok).toBe(true)
    expect(await confirm(x, { tickets_search: 'read' })).toMatchObject({ ok: true })
    expect(raw(x).state).toBe('live')
    const before = x.seen.length
    const out = await read(x)
    expect(out).toMatchObject({ ok: true, value: { kind: 'read' } })
    expect(JSON.stringify(out)).toContain('Where is my order')
    expect(x.seen.slice(before).filter(s => s.url === MCP && s.headers['x-api-key'] === HELPDESK_KEY).length).toBeGreaterThan(0)
    expect(x.fx.helpdesk.calls.some(c => c.tool === 'tickets_search')).toBe(true)
    // The key travelled in its header, to the one endpoint: never in a url or a body.
    expect(whereSeen(x.seen, HELPDESK_KEY).every(w => w.startsWith(`header:x-api-key@${MCP}`))).toBe(true)
  })

  it('a key header with a scheme prefix (`Authorization: Bearer <key>`) is sent as declared, and checked the same way', async () => {
    const x = world()
    const url = `${MODERN}/key-bearer/mcp`
    const id = await prepKey(x, { slug: 'bearer', binding: keyBinding(url, { header: 'Authorization', prefix: 'Bearer ' }) })
    expect(await setKey(x, MODERN_BEARER_KEY, { id })).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(x.seen.some(s => s.url === url && s.headers.authorization === `Bearer ${MODERN_BEARER_KEY}`)).toBe(true)
    expect(whereSeen(x.seen, MODERN_BEARER_KEY).every(w => w.startsWith('header:authorization@'))).toBe(true)
    expect(refusedWith(await setKey(x, WRONG, { id }))).toBe('credential_rejected')
  })
})

describe('a wrong key is refused before it is saved', () => {
  it('`credential_rejected`: nothing written (the record is exactly as it was), the wrong key left only for the endpoint, and in no answer', async () => {
    const x = world()
    await prepKey(x)
    const before = structuredClone(raw(x))
    const r = await setKey(x, WRONG)
    expect(refusedWith(r)).toBe('credential_rejected')
    expect(raw(x)).toEqual(before)
    expect(raw(x)).toMatchObject({ key: null, state: 'waiting_key', generation: 1 })
    expect(JSON.stringify(r)).not.toContain(WRONG)
    // The control: the key was sent (it is what the server refused), to the endpoint only, in its header: the probe it
    // refused, then the 2025 handshake that proves the key, not the probe's method, was refused.
    expect(whereSeen(x.seen, WRONG)).toEqual([`header:x-api-key@${MCP}`, `header:x-api-key@${MCP}`])
    // And the same connection takes the right key afterwards.
    expect(await setKey(x, HELPDESK_KEY)).toMatchObject({ ok: true })
  })

  it('a server that answers a list with no key too takes the key: no list is sent without it', async () => {
    const x = world()
    const id = await prepKey(x, { slug: 'open', binding: keyBinding(`${MODERN}/open/mcp`) })
    expect(await setKey(x, 'any-key-the-open-server-takes', { id })).toMatchObject({ ok: true })
    expect(raw(x, id).key).not.toBeNull()
  })

  it('a list the server turns away for another reason is not proof of a key: `unreachable` / `server_refused`, nothing saved', async () => {
    const x = world()
    await prepKey(x)
    x.through.fn = async () => new Response('down', { status: 503 })
    const r = await setKey(x, HELPDESK_KEY)
    expect(r.ok).toBe(false)
    expect(raw(x)).toMatchObject({ key: null, state: 'waiting_key', generation: 1 })
  })

  it('a key the gateway\'s parse refuses (a space, a control character, empty, 4097 characters) never reaches the sender', async () => {
    const x = world()
    await prepKey(x)
    for (const key of ['two words', 'new\nline', 'tab\there', '', 'k'.repeat(4097), 'naïve']) {
      expect(codeOf(await setKey(x, key)), JSON.stringify(key)).toBe('invalid_args')
    }
    expect(x.seen).toEqual([])
    expect(raw(x).key).toBeNull()
  })
})

describe('a replacement is saved only after its own check', () => {
  it('a wrong replacement leaves the key in use, the generation and the state as they were, and the tool still reads', async () => {
    const x = world()
    await live(x)
    const before = structuredClone(raw(x))
    expect(refusedWith(await setKey(x, WRONG))).toBe('credential_rejected')
    expect(raw(x)).toEqual(before)
    expect(await read(x)).toMatchObject({ ok: true })
  })

  it('a right replacement is a new login that keeps every confirm: live at once, listed to the agent, and read with no Tools-page load', async () => {
    const x = world()
    await live(x)
    const before = structuredClone(raw(x))
    expect(await setKey(x, HELPDESK_KEY)).toEqual({ ok: true, value: { state: 'live' } })
    const after = raw(x)
    expect(after.generation).toBe(before.generation + 1)
    expect(after.key).not.toEqual(before.key)
    // Every confirm and mode holds. The list is the new key's own, the one its check read (never the old key's), so the
    // connection is live on what this key lists.
    expect(after).toMatchObject({ state: 'live', list: { complete: true, fetchedAtMs: x.w.clock.ms } })
    expect(x.seen.at(-1)!.headers['x-api-key']).toBe(HELPDESK_KEY)
    const set = (r: typeof before) => r.tools.filter(t => before.tools.find(b => b.name === t.name)!.confirmedHash !== null).map(t => [t.name, t.mode])
    expect(set(after)).toEqual(set(before))
    // The two no Admin set take Needs approval, as at any list of a connected connection (snapshot.ts `nextTools`).
    expect(after.tools.filter(t => t.added === true).map(t => [t.name, t.mode])).toEqual([['ticket_reply', 'ask'], ['macro_apply', 'ask']])
    // The agent's listing has the confirmed reads straight away, from the stored snapshot (nothing is asked for it).
    const asked = x.seen.length
    const listed = await x.w.deps().object(ID).connectionOp(ID, READ_TOOLS, {}) as { ok: true; value: { tools: { hubName: string }[] } }
    const names = listed.value.tools.map(t => t.hubName).sort()
    expect(names).toEqual(before.tools.filter(t => t.mode === 'read').map(t => t.hubName).sort())
    expect(names.length).toBe(2)
    expect(x.seen.length).toBe(asked)
    // Its first read runs on that list: no route 168, no confirm.
    const hubName = after.tools.find(t => t.name === 'tickets_search')!.hubName
    expect(await x.w.deps().object(ID).connectionOp(ID, READ_CALL, { hubName, args: { query: 'order' } })).toMatchObject({ ok: true })
    expect(raw(x).list).toMatchObject({ complete: true })
    expect(x.seen.slice(asked).every(s => s.headers['x-api-key'] === HELPDESK_KEY)).toBe(true)
  })

  it('a change that lands during the check (the policy moved, a disconnect, a remove), stops the save as `connect_stale`: the old key stays, nothing written', async () => {
    for (const half of ['at the first request', 'at the last request'] as const) {
      for (const change of ['policy', 'disconnect', 'remove'] as const) {
        // How many requests a clean check sends (the change lands on the last one's own address check).
        const dry = world()
        await live(dry)
        const keyedBefore = dry.seen.filter(q => q.headers['x-api-key'] !== undefined).length
        dry.seen.length = 0
        let resolved = 0
        dry.w.resolvePublic = async (host, signal) => { resolved++; return fixtureResolver(host, signal) }
        expect(await setKey(dry, HELPDESK_KEY)).toMatchObject({ ok: true })
        expect(keyedBefore).toBeGreaterThan(0)

        const x = world()
        await live(x)
        const before = structuredClone(raw(x))
        let hit = false
        const land = async () => {
          hit = true
          if (change === 'policy') expect(await G.updateConnection(x.w.deps(), server, { actor: firstAdmin, accountId: ID, ifRev: raw(x).policyRev, settings: { plain_tools: 'on' } })).toMatchObject({ ok: true })
          else if (change === 'disconnect') expect(await x.w.core(ID).disconnect(ID)).toMatchObject({ ok: true })
          else expect(await G.removeConnection(x.w.deps(), server, { actor: firstAdmin, accountId: ID })).toMatchObject({ ok: true })
        }
        let counting = false
        let asked = 0
        // First: the change lands as the key's first request is sent. Last: it lands while the check's last request waits on
        // its address check, so that request's own last check finds the record moved.
        x.through.fn = async (req, next) => {
          if (counting && half === 'at the first request' && req.headers.get('x-api-key') !== null && !hit) await land()
          return next(req)
        }
        x.w.resolvePublic = async (host, signal) => {
          if (counting && half === 'at the last request' && ++asked === resolved && !hit) await land()
          return fixtureResolver(host, signal)
        }
        counting = true
        const r = await setKey(x, HELPDESK_KEY)
        const label = `${change} ${half}`
        expect(hit, label).toBe(true)
        expect(codeOf(r), label).toBe('connect_stale')
        const now = x.w.raw(ID) as ConnectionRecord
        // No new key anywhere: the record is the change's own (or a tombstone), never this save's.
        if (change === 'policy') expect(now.key, label).toEqual(before.key)
        else expect('key' in now ? now.key : null, label).toBeNull()
        expect(JSON.stringify(now), label).not.toContain(HELPDESK_KEY)
      }
    }
  })

  it('a connection with a `plain_tools` setting takes a key: the check asks the endpoint with the setting\'s query (the URL a call asks, #790), and the key goes only there', async () => {
    const x = world()
    const QUERY_URL = `${MCP}?mode=tools`
    const id = await prepKey(x, { slug: 'plain', binding: keyBinding(MCP, { header: 'X-Api-Key', prefix: '' }, {}, { plain_tools: 'mode=tools' }) })
    expect(await setKey(x, HELPDESK_KEY, { id })).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(raw(x, id)).toMatchObject({ state: 'needs_review', generation: 2 })
    const keyed = x.seen.filter(s => s.headers['x-api-key'] !== undefined)
    expect(keyed.length).toBeGreaterThan(0)
    expect(keyed.length).toBe(x.seen.length)
    expect(x.seen.every(s => s.url === QUERY_URL)).toBe(true)
    // The control: a wrong key is still refused, and goes nowhere but that one address.
    expect(refusedWith(await setKey(x, WRONG, { id }))).toBe('credential_rejected')
    expect(whereSeen(x.seen, WRONG)).toEqual([`header:x-api-key@${QUERY_URL}`, `header:x-api-key@${QUERY_URL}`])
    // A call on it asks the same URL (T's rule), with the key.
    expect((await tools(x, id)).ok).toBe(true)
    expect(await confirm(x, { tickets_search: 'read' }, id)).toMatchObject({ ok: true })
    const before = x.seen.length
    expect(await read(x, 'tickets_search', { query: 'order' }, id)).toMatchObject({ ok: true })
    expect(x.seen.slice(before).every(s => s.url === QUERY_URL && s.headers['x-api-key'] === HELPDESK_KEY)).toBe(true)
  })

  it('two replacements at once: one is saved, the other is `connect_stale`, and the record is whole', async () => {
    const x = world()
    await live(x)
    const [a, b] = await Promise.all([setKey(x, HELPDESK_KEY), setKey(x, HELPDESK_KEY)])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    expect([a, b].filter(r => !r.ok).map(codeOf)).toEqual(['connect_stale'])
    // Its confirms hold (the same binding), so it is live again at once.
    expect(raw(x)).toMatchObject({ state: 'live', generation: 3 })
  })

  it('a paused connection takes no key: `paused`, and not one request leaves', async () => {
    const x = world()
    await prepKey(x)
    expect(await x.w.core(ID).setPaused(ID, true)).toMatchObject({ ok: true })
    expect(codeOf(await setKey(x, HELPDESK_KEY))).toBe('paused')
    expect(x.seen).toEqual([])
    expect(await x.w.core(ID).setPaused(ID, false)).toMatchObject({ ok: true })
    expect(await setKey(x, HELPDESK_KEY)).toMatchObject({ ok: true })
  })
})

describe('a revoked key turns the tool `needs_key`', () => {
  it('the server refuses it: the call answers `needs_key`, the key is dropped, the state shows it, and later calls send nothing', async () => {
    const x = world()
    await live(x)
    // The control: it reads.
    expect(await read(x)).toMatchObject({ ok: true })
    const generation = raw(x).generation

    x.fx.revokeKey('helpdesk')
    expect(await read(x)).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'unknown' })
    expect(raw(x)).toMatchObject({ state: 'needs_key', key: null, generation, lastError: { code: 'needs_key' } })
    // The tools' confirms are kept: a new key is a new generation under the same binding, so they still hold then.
    expect(raw(x).tools.filter(t => t.mode === 'read').length).toBe(2)

    const sent = x.seen.length
    expect(await read(x)).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(await list(x)).toMatchObject({ ok: false, error: { code: 'needs_key' }, sent: 'no' })
    expect(x.seen.length).toBe(sent)

    // The revoked key is no replacement; the connection stays as it is.
    expect(refusedWith(await setKey(x, HELPDESK_KEY))).toBe('credential_rejected')
    expect(raw(x)).toMatchObject({ state: 'needs_key', key: null })
    // A key the server takes again is a new login, live again at once with the confirms it kept.
    x.fx.reset()
    expect(await setKey(x, HELPDESK_KEY)).toEqual({ ok: true, value: { state: 'live' } })
    expect(raw(x)).toMatchObject({ generation: generation + 1, lastError: null, list: { complete: true } })
    // It reads at once, on the list the new key's own check read.
    expect(await read(x)).toMatchObject({ ok: true })
  })

  it('a 403 is the tool\'s own refusal, not the key: the key stays and the state is unchanged', async () => {
    const x = world()
    await live(x)
    x.through.fn = async req => (req.method === 'POST' ? new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { 'Content-Type': 'application/json' } }) : new Response(null, { status: 405 }))
    const out = await read(x)
    expect(out.ok).toBe(false)
    expect(raw(x)).toMatchObject({ state: 'live' })
    expect(raw(x).key).not.toBeNull()
  })
})

describe('a 2025 server that refuses the probe for its method, not the key', () => {
  it.each([401, 403])('a %i to `server/discover` alone: the key is checked by the 2025 handshake and saved, a read on a fresh era runs, and the key stays', async status => {
    const x = world()
    const id = await prepKey(x, { slug: 'notes2025', binding: keyBinding(`${LEGACY}/mcp`) })
    const probes = () => x.seen.filter(s => s.body.includes('"server/discover"')).length
    x.through.fn = async (req, next) => ((await req.clone().text()).includes('"server/discover"') ? new Response(null, { status, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } }) : next(req))
    expect(await setKey(x, HELPDESK_KEY, { id })).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect((await tools(x, id)).ok).toBe(true)
    expect(await confirm(x, { notes_search: 'read' }, id)).toMatchObject({ ok: true })
    // A fresh object (no cached era): the read probes again, is refused the same way, and still runs.
    x.w.evict(id)
    const before = probes()
    const r = await read(x, 'notes_search', { query: 'fern' }, id)
    expect(r).toMatchObject({ ok: true })
    expect(probes()).toBeGreaterThan(before)
    expect(raw(x, id)).toMatchObject({ state: 'live', lastError: null })
    expect(raw(x, id).key).not.toBeNull()
    // The control: once the server refuses the key itself (every request 401), the read ends it as before.
    x.through.fn = async () => new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } })
    x.w.evict(id)
    expect(await read(x, 'notes_search', { query: 'fern' }, id)).toMatchObject({ ok: false, error: { code: 'needs_key' } })
    expect(raw(x, id)).toMatchObject({ state: 'needs_key', key: null })
  })
})

describe('the header rules', () => {
  const place = (header: string, prefix = '') => keyBinding(MCP, { header, prefix })

  it('prepare refuses a key header that is never a key\'s: Host, Content-Length, Cookie, any Mcp-*, forwarding, proxy, a bare Authorization, a prefix with CR or LF', async () => {
    const x = world()
    const bad: [string, string][] = [
      ['Host', ''], ['host', ''], ['Content-Length', ''], ['Content-Type', ''], ['Cookie', ''], ['Mcp-Session-Id', ''], ['MCP-Protocol-Version', ''], ['X-Forwarded-For', ''],
      ['Forwarded', ''], ['Proxy-Authorization', 'Basic '], ['Transfer-Encoding', ''], ['Bad Header', ''], ['X-Key\r\nX-Evil', ''], ['', ''],
      ['Authorization', ''], ['Authorization', 'Bearer'], ['Authorization', 'Be arer '], ['X-Api-Key', 'a\r\nb'], ['X-Api-Key', 'a\nb'], ['X-Api-Key', 'a\u0000b'],
    ]
    for (const [header, prefix] of bad) {
      const r = await G.prepareConnection(x.w.deps(), server, { actor: firstAdmin, slug: 'badplace', binding: place(header, prefix) })
      expect(codeOf(r), JSON.stringify([header, prefix])).toBe('invalid_args')
    }
    expect(x.w.raw('mcp:badplace')).toBeUndefined()
    // The control: a good place is taken.
    for (const [i, [header, prefix]] of ([['X-Api-Key', ''], ['Authorization', 'Bearer '], ['Authorization', 'ApiKey '], ['X-Auth-Token', 'tok_']] as const).entries()) {
      const r = await G.prepareConnection(x.w.deps(), server, { actor: firstAdmin, slug: `goodplace${i}`, binding: place(header, prefix) })
      expect(r.ok, JSON.stringify([header, prefix])).toBe(true)
    }
  })

  it('a record that holds a place prepare would refuse sends nothing (defence in depth): no key is checked, no call carries one', async () => {
    const x = world()
    await live(x)
    const r = raw(x)
    for (const bad of [{ header: 'Host', prefix: '' }, { header: 'Cookie', prefix: '' }, { header: 'Mcp-Session-Id', prefix: '' }, { header: 'Authorization', prefix: '' }, { header: 'X-Api-Key', prefix: 'a\r\nb' }]) {
      // Written straight into the store, past every check prepare makes (a bug or a bad restore).
      x.w.store(ID).put('record', { ...r, binding: { ...r.binding, key: bad } })
      const sent = x.seen.length
      expect(codeOf(await read(x)), JSON.stringify(bad)).toBe('not_configured')
      expect(codeOf(await setKey(x, HELPDESK_KEY)), JSON.stringify(bad)).toBe('not_configured')
      expect(x.seen.length).toBe(sent)
    }
  })

  it('the credential the hook builds: the place and the key, nothing else, and none for a key that is not printable ASCII', () => {
    expect(keyCredential({ header: 'X-Api-Key', prefix: '' }, 'abc')).toEqual({ header: 'X-Api-Key', value: 'abc' })
    expect(keyCredential({ header: 'Authorization', prefix: 'Bearer ' }, 'abc')).toEqual({ header: 'Authorization', value: 'Bearer abc' })
    for (const key of ['', 'a b', 'a\nb', 'é', 'k'.repeat(4097)]) expect(keyCredential({ header: 'X-Api-Key', prefix: '' }, key), JSON.stringify(key)).toBeNull()
    expect(keyCredential({ header: 'Host', prefix: '' }, 'abc')).toBeNull()
    expect(keyCredential({ header: 'X-Api-Key', prefix: 'a\r\n' }, 'abc')).toBeNull()
  })

  it('the key cannot change the scheme `Authorization` is sent under: a key with a space never gets that far', async () => {
    const x = world()
    const id = await prepKey(x, { slug: 'bearer', binding: keyBinding(`${MODERN}/key-bearer/mcp`, { header: 'Authorization', prefix: 'Bearer ' }) })
    expect(codeOf(await setKey(x, 'Basic abc', { id }))).toBe('invalid_args')
    expect(x.seen).toEqual([])
  })
})

describe('a key goes only to `mcp`', () => {
  it('a binding that lists other addresses (login, metadata, registration) never receives it, and a redirect from `mcp` is not followed', async () => {
    const x = world()
    const others = { metadata: [`${HELPDESK}/.well-known/oauth-protected-resource/mcp`], issuer: `${HELPDESK}/issuer`, authorize: `${HELPDESK}/authorize`, token: `${HELPDESK}/token`, registration: `${HELPDESK}/register`, revoke: `${HELPDESK}/revoke` }
    await prepKey(x, { binding: keyBinding(MCP, { header: 'X-Api-Key', prefix: '' }, others) })
    expect(await setKey(x, HELPDESK_KEY)).toMatchObject({ ok: true })
    expect((await tools(x)).ok).toBe(true)
    expect(await confirm(x, { tickets_search: 'read' })).toMatchObject({ ok: true })
    expect(await read(x)).toMatchObject({ ok: true })
    expect(whereSeen(x.seen, HELPDESK_KEY).every(w => w.endsWith(`@${MCP}`))).toBe(true)
    expect(x.seen.filter(s => s.url !== MCP)).toEqual([])

    // The server answers the endpoint with a redirect to a listed address: the key is not sent on, and no hop follows it.
    const sent = x.seen.length
    x.through.fn = async req => (req.url === MCP ? new Response(null, { status: 307, headers: { Location: others.token } }) : new Response('no', { status: 500 }))
    expect((await read(x)).ok).toBe(false)
    const after = x.seen.slice(sent)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every(s => s.url === MCP)).toBe(true)
  })
})

describe('an Admin gives a key (who may is the product\'s access matrix)', () => {
  it('an Admin gives the key a connection waits for, then replaces the key in use', async () => {
    const x = world()
    const id = await prepKey(x, { slug: 'adminkey' })
    expect(await setKey(x, HELPDESK_KEY, { actor: admin, id })).toEqual({ ok: true, value: { state: 'needs_review' } })
    const first = raw(x, id).key
    expect(first).not.toBeNull()
    expect(await setKey(x, HELPDESK_KEY, { actor: admin, id })).toMatchObject({ ok: true })
    expect(raw(x, id).key).not.toEqual(first)
  })
})

describe('the hand-registered app (kind `client`)', () => {
  const ENDPOINT = (p: ProfileId) => `${MODERN}/as/${p}/mcp`
  function signinDestinations(p: ProfileId): ConnectionDestinations {
    const ep = endpointBaseOf(p)
    const iu = new URL(issuerOf(p))
    return {
      mcp: ENDPOINT(p),
      metadata: [`${MODERN}/.well-known/oauth-protected-resource/as/${p}/mcp`, `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`],
      issuer: issuerOf(p), authorize: `${ep}/authorize`, token: `${ep}/token`, registration: p === 'noreg' ? null : `${ep}/register`, revoke: `${ep}/revoke`,
    }
  }
  async function prepSignin(x: World, slug: string, p: ProfileId): Promise<string> {
    const r = await G.prepareConnection(x.w.deps(), server, { actor: firstAdmin, slug, binding: { transport: 'https', path: 'signin', destinations: signinDestinations(p), settings: {} } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return `mcp:${slug}`
  }
  const giveApp = (x: World, id: string, app: { clientId: string; clientSecret: string | null } = { clientId: FIXTURE_APP.clientId, clientSecret: FIXTURE_APP.clientSecret }, actor = firstAdmin) =>
    G.setConnectionCredential(x.w.deps(), server, { actor, accountId: id, credential: { kind: 'client', ...app } })
  const clientsOf = async (x: World, id: string) => {
    const ring = await parseKeyRing(x.w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const r = raw(x, id)
    const opened = r.client === null ? null : await open(ring.ring, id, 'client', r.client)
    return opened === null ? null : StoredClientsSchema.parse(JSON.parse(opened.ok ? opened.plaintext : 'null'))
  }

  it('is sealed in the sign-in\'s `client` shape beside any registration, the state unchanged, and the sign-in uses it (a login server with no ID page and no registration)', async () => {
    const x = world()
    x.fx.as.fetchClientDocument = async req => (req.url === CLIENT_DOC_URL ? new Response('{}', { status: 404 }) : new Response('no', { status: 404 }))
    const id = await prepSignin(x, 'noreg', 'noreg')
    // Without an app, the start has no client (the control: this is what the app changes).
    const none = await x.w.deps().hooks.startConnectionSignIn({ deps: x.w.deps() }, { actor: firstAdmin, accountId: id })
    expect(none.ok).toBe(false)

    const before = raw(x, id)
    expect(await giveApp(x, id)).toEqual({ ok: true, value: { state: 'waiting_signin' } })
    const after = raw(x, id)
    expect(after.generation).toBe(before.generation + 1)
    expect(after.state).toBe('waiting_signin')
    expect(JSON.stringify(after)).not.toContain(FIXTURE_APP.clientSecret)
    expect(await clientsOf(x, id)).toEqual({ v: 1, registered: null, app: { clientId: FIXTURE_APP.clientId, clientSecret: FIXTURE_APP.clientSecret } })

    const started = await x.w.deps().hooks.startConnectionSignIn({ deps: x.w.deps() }, { actor: firstAdmin, accountId: id })
    expect(started.ok, JSON.stringify(started)).toBe(true)
  })

  it('an Admin gives one', async () => {
    const x = world()
    const id = await prepSignin(x, 'adminapp', 'noreg')
    expect(await giveApp(x, id, { clientId: 'admin-app', clientSecret: 'admin-app-secret' }, admin)).toEqual({ ok: true, value: { state: 'waiting_signin' } })
    expect(await clientsOf(x, id)).toEqual({ v: 1, registered: null, app: { clientId: 'admin-app', clientSecret: 'admin-app-secret' } })
  })

  it('a second app replaces the first and keeps a registration for its issuer; a public app has no secret', async () => {
    const x = world()
    const id = await prepSignin(x, 'reg', 'std')
    const registered = { issuer: issuerOf('std'), clientId: 'registered-client-1', clientSecret: 'registered-secret', authMethod: 'client_secret_basic', expiresAtMs: null }
    const ring = await parseKeyRing(x.w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const { seal } = await import('../crypto/envelope')
    x.w.store(id).put('record', { ...raw(x, id), client: await seal(ring.ring, id, 'client', JSON.stringify({ v: 1, registered, app: { clientId: 'old-app', clientSecret: 'old-secret' } })) })
    expect(await giveApp(x, id, { clientId: 'new-app', clientSecret: null })).toMatchObject({ ok: true })
    expect(await clientsOf(x, id)).toEqual({ v: 1, registered, app: { clientId: 'new-app', clientSecret: null } })
  })

  it('is taken on a sign-in connection only, never a key connection; one waiting for its sign-in keeps waiting', async () => {
    const x = world()
    const keyed = await prepKey(x)
    expect(codeOf(await giveApp(x, keyed))).toBe('invalid_args')
    expect(raw(x, keyed).appClientId).toBeUndefined()
    const id = await prepSignin(x, 'waitapp', 'std')
    x.w.store(id).put('record', { ...raw(x, id), state: 'sign_in_again' })
    expect(await giveApp(x, id)).toMatchObject({ ok: true, value: { state: 'sign_in_again' } })
  })

  /** A record as a finished sign-in leaves it: both tokens held, and its tools confirmed or not. */
  async function signedInWith(x: World, id: string, state: 'live' | 'needs_review', confirmed: boolean): Promise<ConnectionRecord> {
    const ring = await parseKeyRing(x.w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const { seal } = await import('../crypto/envelope')
    const hash = 'a'.repeat(64)
    const tool = {
      name: 'list_issues', hubName: `${raw(x, id).slug}_list_issues`, title: null, description: 'Lists issues.', inputSchema: { type: 'object' }, readOnlyHint: true,
      defHash: hash, mode: confirmed ? 'read' as const : 'new' as const, confirmedHash: confirmed ? hash : null, confirmedGen: confirmed ? raw(x, id).generation : null, hidden: null,
    }
    const r: ConnectionRecord = {
      ...raw(x, id), state, tools: [tool], signedInAtMs: x.w.clock.ms,
      list: { fetchedAtMs: x.w.clock.ms, ttlMs: 3_600_000, complete: true },
      token: await seal(ring.ring, id, 'token', 'old-access-token'), refresh: await seal(ring.ring, id, 'refresh', 'old-refresh-token'),
    }
    x.w.store(id).put('record', r)
    return raw(x, id)
  }

  it('replaces the app of a live connection: the old login ends (Sign in again, a new generation), its tools and levels stay, and the page names the new app, never its secret', async () => {
    const x = world()
    const id = await prepSignin(x, 'liveapp', 'noreg')
    const before = await signedInWith(x, id, 'live', true)
    expect(await giveApp(x, id, { clientId: 'new-app', clientSecret: 'new-app-secret' })).toEqual({ ok: true, value: { state: 'sign_in_again' } })
    const after = raw(x, id)
    expect(after.state).toBe('sign_in_again')
    expect(after.generation).toBe(before.generation + 1)
    expect(after.token).toBeNull()
    expect(after.refresh).toBeNull()
    // The same tools at the same levels (`rev`, when a tool's level last moved, is only stamped on, never moved).
    const levels = (r: ConnectionRecord) => r.tools.map(t => ({ ...t, rev: undefined }))
    expect(levels(after)).toEqual(levels(before))
    expect(after.policyRev).toBe(before.policyRev)
    expect(after.list).toEqual(before.list)
    expect(after.signedInAtMs).toBe(before.signedInAtMs)
    expect(after.appClientId).toBe('new-app')
    expect(await clientsOf(x, id)).toEqual({ v: 1, registered: null, app: { clientId: 'new-app', clientSecret: 'new-app-secret' } })
    const view = await G.getConnection(x.w.deps(), server, { actor: firstAdmin, accountId: id })
    expect(view).toMatchObject({ ok: true, value: { state: 'sign_in_again', clientId: 'new-app', signedInAtMs: before.signedInAtMs } })
    expect(JSON.stringify(view)).not.toContain('new-app-secret')
    // The next sign-in starts with the new app.
    x.fx.as.fetchClientDocument = async () => new Response('{}', { status: 404 })
    const started = await x.w.deps().hooks.startConnectionSignIn({ deps: x.w.deps() }, { actor: firstAdmin, accountId: id })
    expect(started.ok, JSON.stringify(started)).toBe(true)
    expect(started.ok && new URL(started.value.authorizeUrl).searchParams.get('client_id')).toBe('new-app')
  })

  it('replaces the app of a connection signed in but never confirmed: it goes back to waiting for its first sign-in', async () => {
    const x = world()
    const id = await prepSignin(x, 'reviewapp', 'noreg')
    await signedInWith(x, id, 'needs_review', false)
    expect(await giveApp(x, id)).toEqual({ ok: true, value: { state: 'waiting_signin' } })
    expect(raw(x, id).token).toBeNull()
    expect(raw(x, id).refresh).toBeNull()
  })

  it('a disconnect drops it, with every other credential: the id and secret are entered again, and are then taken', async () => {
    const x = world()
    const id = await prepSignin(x, 'drop', 'noreg')
    expect(await giveApp(x, id)).toMatchObject({ ok: true })
    expect(await clientsOf(x, id)).not.toBeNull()
    expect(raw(x, id).appClientId).toBe(FIXTURE_APP.clientId)
    expect(await x.w.core(id).disconnect(id)).toMatchObject({ ok: true })
    expect(raw(x, id).client).toBeNull()
    expect(raw(x, id).appClientId).toBeUndefined()
    expect(raw(x, id).state).toBe('waiting_signin')
    expect(await giveApp(x, id)).toMatchObject({ ok: true })
    expect(await clientsOf(x, id)).toMatchObject({ app: { clientId: FIXTURE_APP.clientId } })
  })
})

describe('the credentialFor hook for a key', () => {
  it('answers `needs_key` for a record with no key, `key_unavailable` for an envelope it cannot open, and the credential for one it can', async () => {
    const x = world()
    await live(x)
    const r = raw(x)
    const ctx = (record: ConnectionRecord) => ({
      record, request: { kind: 'list' } as const, keyring: () => parseKeyRing(x.w.ringJson), nowMs: x.w.clock.ms, read: () => record,
      send: (async () => ({ ok: false, refusal: 'not_listed' })) as never, update: () => null, renewal: createRenewalTracker(),
    })
    expect(await keyCredentialFor(ctx(r))).toEqual({ ok: true, value: { credential: { header: 'X-Api-Key', value: HELPDESK_KEY }, cls: 'key', key: HELPDESK_KEY } })
    expect(await keyCredentialFor(ctx({ ...r, key: null }))).toMatchObject({ ok: false, error: { code: 'needs_key' } })
    expect(await keyCredentialFor(ctx({ ...r, key: { ...r.key!, ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }))).toMatchObject({ ok: false, error: { code: 'key_unavailable' } })
    // A key replaced while the old one was being opened is read again: the new one is used, never the old one (as the sign-in's hook does).
    const { seal } = await import('../crypto/envelope')
    const ring = await parseKeyRing(x.w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const replaced = { ...r, key: await seal(ring.ring, r.accountId, 'key', 'replacement-key-b7e2') }
    let reads = 0
    const moving = { ...ctx(r), read: () => (++reads <= 2 ? r : replaced) }
    expect(await keyCredentialFor(moving)).toMatchObject({ ok: true, value: { key: 'replacement-key-b7e2' } })
    // A sealed key opens as nothing else: another account's envelope is not this one's.
    expect(await keyCredentialFor({ ...ctx(r), keyring: async () => ({ ok: false as const, reason: 'key_missing' as never }) })).toMatchObject({ ok: false, error: { code: 'key_unavailable' } })
  })
})

describe('no key in anything, over a whole run (the canary scan)', () => {
  it('a good key, a wrong key, a replacement and a revoked key: the key (and the wrong one) is in no answer, record, log, console line or error, and in the sender only as a header to `mcp`', async () => {
    const x = world()
    await prepKey(x)
    x.outputs.push(await setKey(x, WRONG))
    x.outputs.push(await setKey(x, HELPDESK_KEY))
    x.outputs.push(await tools(x))
    x.outputs.push(await confirm(x, { tickets_search: 'read', ticket_get: 'read' }))
    x.outputs.push(await read(x))
    x.outputs.push(await list(x))
    x.outputs.push(await setKey(x, HELPDESK_KEY))
    x.outputs.push(await tools(x), await confirm(x, { tickets_search: 'read' }), await read(x))
    x.fx.revokeKey('helpdesk')
    x.outputs.push(await read(x), await read(x), await list(x), await setKey(x, HELPDESK_KEY))
    x.outputs.push(await G.getConnection(x.w.deps(), server, { actor: firstAdmin, accountId: ID }))
    // The scan found the key where it was meant to be (the control), and nowhere else; no request could be followed on.
    expect(whereSeen(x.seen, HELPDESK_KEY).length).toBeGreaterThan(0)
    expect(x.seen.every(s => s.redirect === 'manual')).toBe(true)
    for (const needle of [HELPDESK_KEY, WRONG]) {
      expect(whereSeen(x.seen, needle).every(w => w === `header:x-api-key@${MCP}`), needle).toBe(true)
      expect(JSON.stringify(x.outputs), needle).not.toContain(needle)
      expect(JSON.stringify(raw(x)), needle).not.toContain(needle)
      expect(JSON.stringify(x.w.calls), needle).not.toContain(needle)
      expect(JSON.stringify(x.fx.state()), needle).not.toContain(needle)
      expect(consoleCalls.map(a => a.map(String).join(' ')).join('\n'), needle).not.toContain(needle)
    }
  })
})
