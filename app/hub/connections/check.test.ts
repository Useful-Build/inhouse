// The connection check (connections/check.ts) over real connection objects and the fixtures, in plain
// Node. The wire proof is with the `none` path; the credentialed paths are exercised here with a test credential
// hook standing in for the key and sign-in senders (their own tests prove their hooks). Every claim about what was sent is read
// from the fixtures' request log. Ways it can fail, written first:
//  1. a tool called (the fixture's call log and the log's `tools/call` lines);
//  2. a second list with no credential sent, or a server turned away because it also answers with none (or its answer
//     with none isn't a 401 or 403): neither says anything of the credential, and both refused servers that work;
//  3. an open connection's list sent with a credential, or reusing a session or era cache (it is a fresh client);
//  4. a settings query dropped from the list, or sent to another endpoint on the origin;
//  5. a refusal that isn't one listed reason, or that carries what a server said.
// Control for the "nothing happened" claims: the log holds the lists the check is expected to send.
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { MODERN_KEY } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { HubResult } from '../index/contract'
import { ok } from '../index/errors'
import type { McpFailure } from '../connectors/mcp/sdk'
import { MCP_LIST_MAX_BYTES, McpFetchRefused, type Upstream } from '../oauth/http'
import { prepareConnection } from './gateway'
import { anonymousListing, checkConnection, listingOfSdk, runCheck, upstreamOver } from './check'
import { listingOfHubError, type Listing } from './listing'
import { connectionHooks, objectOps } from './hooks'
import { CONNECT_REASONS } from './reasons'
import { binding, ConnWorld, firstAdmin, KEYED, OPEN, server } from './testing/kit'
import { guardedSender, type GuardedSend } from './send'
import { fixtureResolver } from './testing/kit'
import { LEGACY, MODERN } from '../testing/fixtures/kit'

const KEY_HOOK = (key: string): typeof connectionHooks.credentialFor => async () => ok({ credential: { header: 'X-Api-Key', value: key }, cls: 'key' as const })

function world(upstream?: Upstream, fx: McpFixtures = createMcpFixtures()) {
  const w = new ConnWorld(upstream ?? fx.fetch)
  w.ops = objectOps
  w.hooks = { ...connectionHooks, credentialFor: KEY_HOOK(MODERN_KEY) }
  return { w, fx }
}
const prep = async (w: ConnWorld, slug: string, b = binding()) => {
  const r = await prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: b })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}
const check = (w: ConnWorld, accountId: string, opts: { timeoutMs?: number } = {}) => checkConnection({ deps: w.deps() }, { accountId, actor: firstAdmin }, opts)
const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}
const lines = (fx: McpFixtures, host = HOSTS.modern) => fx.log.entries.filter(e => e.host === host).map(e => `${e.method} ${e.path} ${e.rpc ?? ''} ${e.credential}`.trim())

describe('the rule (runCheck)', () => {
  const refused: () => Promise<Listing> = async () => ({ ok: false, reason: 'credential_rejected' })
  const down: () => Promise<Listing> = async () => ({ ok: false, reason: 'unreachable' })

  it('a failed list ends it with that reason; a hub refusal is answered as it is', async () => {
    expect(refusedWith(await runCheck(refused))).toBe('credential_rejected')
    expect(refusedWith(await runCheck(down))).toBe('unreachable')
    const gone = { code: 'not_built' as const, message: 'not built yet' }
    expect(await runCheck(async () => ({ ok: false, passthrough: gone }))).toEqual({ ok: false, error: gone })
  })

  it('every way the SDK or the hub can fail a list maps to one listed reason', () => {
    const sdk: McpFailure[] = ['blocked', 'unauthorized', 'forbidden', 'insufficient_scope', 'rate_limited', 'unavailable', 'lost', 'too_large', 'malformed', 'header_mismatch', 'version', 'rejected', 'tool_error', 'needs_input', 'over_budget']
    for (const reason of sdk) {
      const l = listingOfSdk({ kind: 'error', reason, sent: 'no', wire: [] })
      expect(l.ok === false && 'reason' in l && (CONNECT_REASONS as readonly string[]).includes(l.reason), reason).toBe(true)
    }
    for (const code of ['needs_key', 'credentials_rejected', 'scope_mismatch', 'upstream_unavailable', 'upstream_rejected', 'upstream_version_mismatch', 'upstream_malformed', 'rate_limited', 'result_too_large', 'invalid_args'] as const) {
      const l = listingOfHubError({ code, message: 'x' })
      expect(l.ok === false && 'reason' in l && (CONNECT_REASONS as readonly string[]).includes(l.reason), code).toBe(true)
    }
    // An unreadable answer from the hub is the same reason as one the SDK reads as malformed, and not a refusal.
    expect(listingOfHubError({ code: 'upstream_malformed', message: 'x' })).toEqual({ ok: false, reason: 'list_unreadable' })
    // Only a 401 or a 403 counts as a refusal for want of a credential; any other rejection is not proof.
    for (const reason of ['unauthorized', 'forbidden', 'insufficient_scope'] as const) expect(listingOfSdk({ kind: 'error', reason, sent: 'no', wire: [] })).toEqual({ ok: false, reason: 'credential_rejected' })
    for (const reason of ['rejected', 'unavailable', 'lost', 'rate_limited', 'malformed', 'too_large', 'over_budget'] as const) expect(listingOfSdk({ kind: 'error', reason, sent: 'no', wire: [] })).not.toMatchObject({ reason: 'credential_rejected' })
  })
})

describe('the check on the `none` path: it lists, and calls nothing', () => {
  it('an open modern server: one list, no credential, no tool call', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'open')
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    // Control: the lists really went (a probe and every page), each with no credential.
    expect(lines(fx)).toEqual([
      'POST /open/mcp server/discover none',
      'POST /open/mcp tools/list none',
      'POST /open/mcp tools/list none',
    ])
    expect(fx.log.entries.filter(e => e.rpc === 'tools/call' || e.tool !== undefined)).toEqual([])
    expect(fx.modern.calls).toEqual([])
    expect(fx.modern.writes).toEqual([])
  })

  it('an open 2025 server too: a handshake and a list, no call', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'legacy', binding(`${LEGACY}/mcp`))
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    expect(fx.legacy.calls).toEqual([])
    expect(fx.log.entries.filter(e => e.rpc === 'tools/call')).toEqual([])
    expect(fx.log.entries.some(e => e.rpc === 'tools/list')).toBe(true)
  })

  it('a refused connection leaves nothing in the record: no state change, no new generation, no tool', async () => {
    const { w } = world(async () => new Response('x', { status: 503 }))
    const id = await prep(w, 'down')
    const before = JSON.stringify(w.raw(id))
    expect(refusedWith(await check(w, id))).toBe('unreachable')
    expect(JSON.stringify(w.raw(id))).toBe(before)
  })

  it('a live open connection stores the refreshed list and advances fetchedAtMs even within the TTL floor', async () => {
    const { w, fx } = world()
    const endpoint = `${MODERN}/changing/mcp`
    const id = await prep(w, 'openlive', binding(endpoint))
    const { confirmConnectionTools, listConnectionTools } = await import('./gateway')
    const initial = await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })
    expect(initial.ok).toBe(true)
    if (!initial.ok) return
    const confirmed = await confirmConnectionTools(w.deps(), server, {
      actor: firstAdmin,
      accountId: id,
      generation: initial.value.generation,
      ifRev: initial.value.policyRev,
      tools: initial.value.tools.map(t => ({ name: t.name, defHash: t.defHash, mode: t.start ?? 'off' })),
    })
    expect(confirmed.ok).toBe(true)
    const beforeMs = initial.value.list!.fetchedAtMs
    const beforeHashes = initial.value.tools.map(t => [t.name, t.defHash])
    // Only 1 s later (well under both TTL and readFloorMs): the server's tools change, and Check now stores them.
    w.clock.ms += 1_000
    expect(fx.modern.setToolsVersion(endpoint, 2)).toBe(true)
    // Counts only: one of the four was updated, and it keeps the level it had.
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4, changes: { added: 0, addedAsk: 0, updated: 1, updatedAsk: 0, removed: 0 } } })
    const stored = await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, stored: true })
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    expect(stored.value.tools.map(t => [t.name, t.defHash])).not.toEqual(beforeHashes)
    expect(stored.value.list!.fetchedAtMs).toBe(beforeMs + 1_000)
    // The same list again changes nothing, and says so (never as an answer with no counts).
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4, changes: { added: 0, addedAsk: 0, updated: 0, updatedAsk: 0, removed: 0 } } })
  })
})

describe('a connection that worked and stopped answering', () => {
  /** Live on the server's four tools, then past every grace with the server down, so the check that fails leaves it `unavailable`. */
  async function stopped(path: 'none' | 'key') {
    const fx = createMcpFixtures()
    let down = false
    const { w } = world(async req => (down ? new Response('x', { status: 503 }) : fx.fetch(req)), fx)
    const endpoint = `${MODERN}/changing/mcp`
    const id = await prep(w, `down${path}`, binding(endpoint, { path }))
    // A key's save is key.ts's own test; here the record is past it, waiting for its first confirm.
    w.store(id).put('record', { ...(w.raw(id) as object), state: 'needs_review' })
    const { confirmConnectionTools, listConnectionTools } = await import('./gateway')
    const read = async (stored: boolean) => {
      const r = await listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, ...(stored ? { stored: true as const } : {}) })
      if (!r.ok) throw new Error(JSON.stringify(r))
      return r.value
    }
    const first = await read(false)
    expect(await confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id, generation: first.generation, ifRev: first.policyRev, tools: first.tools.map(t => ({ name: t.name, defHash: t.defHash, mode: t.start ?? 'off' })) })).toMatchObject({ ok: true })
    w.clock.ms += 3 * 3_600_000
    down = true
    expect(refusedWith(await check(w, id))).toBe('unreachable')
    expect(w.raw(id)).toMatchObject({ state: 'unavailable' })
    down = false
    fx.log.clear()
    return { w, fx, id, endpoint, read }
  }

  it.each(['none', 'key'] as const)('path %s: the next check that answers is stored, makes it live again and counts against the list it held', async path => {
    const { w, fx, id, endpoint, read } = await stopped(path)
    expect(fx.modern.setToolsVersion(endpoint, 2)).toBe(true)
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4, changes: { added: 0, addedAsk: 0, updated: 1, updatedAsk: 0, removed: 0 } } })
    expect(w.raw(id)).toMatchObject({ state: 'live', lastError: null })
    expect((await read(true)).list!.fetchedAtMs).toBe(w.clock.ms)
    expect(fx.log.entries.every(e => e.credential === path)).toBe(true)
  })

  it.each(['none', 'key'] as const)('path %s: paused, it is refused and nothing leaves', async path => {
    const { w, fx, id } = await stopped(path)
    expect(await w.core(id).setPaused(id, true)).toMatchObject({ ok: true })
    expect(await check(w, id)).toMatchObject({ ok: false, error: { code: 'paused' } })
    expect(fx.log.entries).toEqual([])
  })
})

describe('the check with a credential', () => {
  it('a key server: listed with the key, and nothing sent without it', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'keyed', binding(KEYED, { path: 'key' }))
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    expect(lines(fx)).toEqual([
      'POST /key/mcp server/discover key',
      'POST /key/mcp tools/list key',
      'POST /key/mcp tools/list key',
    ])
    expect(fx.modern.calls).toEqual([])
  })

  it('a server that also answers with no credential is connected: the credential still goes only to it', async () => {
    const { w, fx } = world()
    // The open fixture standing in for a server that opens its list without a sign-in too, behind a key place.
    const id = await prep(w, 'unprotected', binding(OPEN, { path: 'key' }))
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    expect(fx.log.entries.filter(e => e.credential === 'none')).toEqual([])
    expect(fx.log.entries.filter(e => e.rpc === 'tools/call')).toEqual([])
  })

  it('a key the server refuses is `credential_rejected`', async () => {
    const { w, fx } = world()
    w.hooks = { ...connectionHooks, credentialFor: KEY_HOOK('not-the-key') }
    const id = await prep(w, 'wrongkey', binding(KEYED, { path: 'key' }))
    expect(refusedWith(await check(w, id))).toBe('credential_rejected')
    expect(fx.log.entries.every(e => e.credential === 'key')).toBe(true)
  })

  it('a server that answers a 503 or a 400 JSON-RPC error with no credential is connected: no list is sent without it', async () => {
    for (const anon of [() => new Response('busy', { status: 503 }), () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad params' } }, { status: 400 })]) {
      const fx = createMcpFixtures()
      let bare = 0
      const upstream: Upstream = async req => (req.headers.get('X-Api-Key') === null ? (bare++, anon()) : fx.fetch(req))
      const { w } = world(upstream, fx)
      const id = await prep(w, `quirky${bare}`, binding(KEYED, { path: 'key' }))
      expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
      expect(bare).toBe(0)
    }
  })

  it('what the hub itself can\'t answer is answered as it is: a key path with no key held (M4-B: `credential_rejected`, nothing sent), a connection nobody has', async () => {
    const fx = createMcpFixtures()
    const built = new ConnWorld(fx.fetch)
    built.ops = objectOps
    const id = await prep(built, 'nokey', binding(KEYED, { path: 'key' }))
    expect(refusedWith(await check(built, id))).toBe('credential_rejected')
    expect(fx.log.entries).toEqual([])
    expect(await check(built, 'mcp:nobody')).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
})

describe('a paused or unlisted connection with no credential sends nothing', () => {
  it('paused: refused `paused`, and not one request leaves (control: the same connection unpaused is checked)', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'paused')
    expect(await w.core(id).setPaused(id, true)).toMatchObject({ ok: true })
    expect(await check(w, id)).toEqual({ ok: false, error: { code: 'paused', message: 'connector paused' } })
    expect(fx.log.entries).toEqual([])
    expect(await w.core(id).setPaused(id, false)).toMatchObject({ ok: true })
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    expect(fx.log.entries.length).toBeGreaterThan(0)
  })

  it('unlisted: refused `not_configured`, and not one request leaves', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'unlisted')
    w.store(id).put('record', { ...(w.raw(id) as object), listed: false })
    expect(await check(w, id)).toMatchObject({ ok: false, error: { code: 'not_configured' } })
    expect(fx.log.entries).toEqual([])
  })
})

describe('the open connection\'s upstream', () => {
  it('sends a POST as a POST and refuses anything else instead of turning it into one', async () => {
    const send = vi.fn(async (_req: Parameters<GuardedSend>[0]) => ({ ok: true as const, response: new Response('{}') }))
    const up = upstreamOver(send as unknown as GuardedSend)
    await up(new Request('https://x.example.com/mcp', { method: 'POST', body: '{}' }))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![0]).toMatchObject({ method: 'POST', cls: 'none' })
    for (const method of ['GET', 'DELETE', 'PUT']) {
      await expect(up(new Request('https://x.example.com/mcp', { method })), method).rejects.toBeInstanceOf(McpFetchRefused)
    }
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('known-server settings on an open connection\'s list', () => {
  const settings = { plain_tools: 'mode=tools' }
  const spy = (fx: McpFixtures) => {
    const urls: string[] = []
    const upstream: Upstream = req => {
      urls.push(req.url)
      return fx.fetch(req)
    }
    return { urls, upstream }
  }

  it('the code-mode fixture lists plain tools; a second endpoint on its origin is asked for nothing', async () => {
    const fx = createMcpFixtures()
    const { urls, upstream } = spy(fx)
    const { w } = world(upstream, fx)
    const id = await prep(w, 'codemode', binding(`${MODERN}/codemode/mcp`, { settings }))
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    expect(urls.length).toBeGreaterThan(1)
    expect(urls.every(u => u === `${MODERN}/codemode/mcp?mode=tools`)).toBe(true)
    urls.length = 0
    const other = await prep(w, 'codeother', binding(`${MODERN}/codemode-other/mcp`))
    expect(await check(w, other)).toEqual({ ok: true, value: { listed: 1 } })
    expect(urls.every(u => u === `${MODERN}/codemode-other/mcp`)).toBe(true)
    // Control: without the setting the same endpoint lists its own code mode only (the setting is what made the difference).
    const plain = await prep(w, 'codeplain', binding(`${MODERN}/codemode/mcp`))
    expect(await check(w, plain)).toEqual({ ok: true, value: { listed: 1 } })
  })

  it('an unusable setting is `settings_invalid` and nothing is sent', async () => {
    const fx = createMcpFixtures()
    const { w } = world(undefined, fx)
    const id = await prep(w, 'badsetting', binding(OPEN, { settings: { plain_tools: 'mode=tools&x=1' } }))
    fx.log.clear()
    expect(refusedWith(await check(w, id))).toBe('settings_invalid')
    expect(fx.log.entries).toEqual([])
  })
})

describe('a refusal carries no request or response text', () => {
  const CANARY = 'CANARY_SECRET_77c2'
  const arbText = fc.string({ maxLength: 40 }).map(s => `${CANARY}${s}`)
  const arbAnswer = fc.record({
    status: fc.constantFrom(200, 400, 401, 403, 404, 405, 429, 500, 503),
    type: fc.constantFrom('application/json', 'text/html', 'text/plain', 'text/event-stream'),
    body: fc.oneof(
      arbText,
      arbText.map(t => JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: t } })),
      arbText.map(t => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: t, inputSchema: { type: 'object' } }] } })),
      arbText.map(t => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -1, message: t } })}\n\n`),
    ),
  })

  test.prop([fc.array(arbAnswer, { minLength: 1, maxLength: 5 }), fc.constantFrom<'none' | 'key'>('none', 'key')], { numRuns: 100 })(
    'whatever a server says, the answer is a count or one listed reason',
    async (answers, path) => {
      let n = 0
      const upstream: Upstream = async () => {
        const a = answers[Math.min(n++, answers.length - 1)]!
        return new Response(a.body, { status: a.status, headers: { 'Content-Type': a.type, 'WWW-Authenticate': `Bearer error_description="${CANARY}"` } })
      }
      const { w } = world(upstream)
      w.timeoutMs = 50 // a server that never finishes an answer costs its deadline, not seconds
      const id = await prep(w, 'hostile', binding('https://hostile.example.com/mcp', { path }))
      const r = await check(w, id, { timeoutMs: 50 })
      expect(JSON.stringify(r)).not.toContain(CANARY)
      if (r.ok) expect(Number.isInteger(r.value.listed)).toBe(true)
      else if (r.error.code === 'connect_refused') expect((CONNECT_REASONS as readonly string[]).map(c => `connect refused by the provider: ${c}`)).toContain(r.error.message)
      else expect(['not_built', 'internal', 'not_configured']).toContain(r.error.code)
    },
    60_000,
  )

  it('the list with no credential reads nothing past the list: a body past the list page cap is `answer_too_large`', async () => {
    const send = guardedSender({ destinations: () => null, upstream: async () => async () => new Response(new Uint8Array(MCP_LIST_MAX_BYTES + 1), { status: 200, headers: { 'Content-Type': 'application/json' } }), resolvePublic: fixtureResolver, bound: false })
    expect(await anonymousListing(send, 'https://big.example.com/mcp')).toMatchObject({ ok: false, reason: 'answer_too_large' })
  })
})
