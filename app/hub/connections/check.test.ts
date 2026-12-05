// The connection check (connections/check.ts, Stage 1 M4-D, N39) over real connection objects and M4-F's fixtures, in plain
// Node. M4-D owns the wire proof with the `none` path; the credentialed paths are exercised here with a test credential
// hook standing in for M4-B and M4-O1a (their own packages prove their hooks). Every claim about what was sent is read
// from the fixtures' request log. Ways it can fail, written first (N53's plants for D):
//  1. a tool called (the fixture's call log and the log's `tools/call` lines);
//  2. a credential on the second half's requests, or the second half skipped (an open server would pass the check);
//  3. the second half reusing the first's session or era cache (it must be a fresh client);
//  4. a settings query dropped from the request with no credential, or sent to another endpoint on the origin;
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
import { McpFetchRefused, type Upstream } from '../oauth/http'
import { prepareConnection } from './gateway'
import { anonymousListing, checkConnection, listingOfHubError, listingOfSdk, runCheck, upstreamOver, type Listing } from './check'
import { connectionHooks, objectOps } from './hooks'
import { CONNECT_REASONS } from './reasons'
import { binding, ConnWorld, inhouse, KEYED, OPEN, server } from './testing/kit'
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
  const r = await prepareConnection(w.deps(), server, { actor: inhouse, slug, adminMaySignIn: false, binding: b })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return `mcp:${slug}`
}
const check = (w: ConnWorld, accountId: string, opts: { timeoutMs?: number } = {}) => checkConnection({ deps: w.deps() }, { accountId }, opts)
const refusedWith = (r: HubResult<unknown>): string => {
  expect(r.ok).toBe(false)
  const e = (r as { ok: false; error: { code: string; message: string } }).error
  expect(e.code).toBe('connect_refused')
  return e.message.slice('connect refused by the provider: '.length)
}
const lines = (fx: McpFixtures, host = HOSTS.modern) => fx.log.entries.filter(e => e.host === host).map(e => `${e.method} ${e.path} ${e.rpc ?? ''} ${e.credential}`.trim())

describe('the rule (runCheck)', () => {
  const listed = (n: number): (() => Promise<Listing>) => async () => ({ ok: true, listed: n })
  const refused: () => Promise<Listing> = async () => ({ ok: false, reason: 'credential_rejected', refused: true })
  const unproven: () => Promise<Listing> = async () => ({ ok: false, reason: 'unreachable', refused: false })
  const never: () => Promise<Listing> = async () => {
    throw new Error('called')
  }

  it('an open connection is one list and skips the second half', async () => {
    expect(await runCheck({ path: 'none', withCredential: listed(3), withoutCredential: never })).toEqual({ ok: true, value: { listed: 3 } })
  })

  it('a credentialed connection passes only when the list with no credential is refused', async () => {
    expect(await runCheck({ path: 'key', withCredential: listed(3), withoutCredential: refused })).toEqual({ ok: true, value: { listed: 3 } })
    expect(refusedWith(await runCheck({ path: 'signin', withCredential: listed(3), withoutCredential: listed(3) }))).toBe('open_without_credential')
    // A timeout or a 5xx is not a refusal: not proven.
    expect(refusedWith(await runCheck({ path: 'key', withCredential: listed(3), withoutCredential: unproven }))).toBe('anonymous_unproven')
  })

  it('a failed first list ends it with that reason, before the second half is asked', async () => {
    expect(refusedWith(await runCheck({ path: 'key', withCredential: refused, withoutCredential: never }))).toBe('credential_rejected')
    const gone = { code: 'not_built' as const, message: 'not built yet' }
    expect(await runCheck({ path: 'key', withCredential: async () => ({ ok: false, passthrough: gone }), withoutCredential: never })).toEqual({ ok: false, error: gone })
    expect(await runCheck({ path: 'key', withCredential: listed(1), withoutCredential: async () => ({ ok: false, passthrough: gone }) })).toEqual({ ok: false, error: gone })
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
    // #695: an unreadable answer from the hub is the same reason as one the SDK reads as malformed, and not a refusal.
    expect(listingOfHubError({ code: 'upstream_malformed', message: 'x' })).toEqual({ ok: false, reason: 'list_unreadable', refused: false })
    // Only a 401 or a 403 counts as a refusal for want of a credential; any other rejection is not proof.
    for (const reason of ['unauthorized', 'forbidden', 'insufficient_scope'] as const) expect(listingOfSdk({ kind: 'error', reason, sent: 'no', wire: [] })).toMatchObject({ refused: true })
    for (const reason of ['rejected', 'unavailable', 'lost', 'rate_limited', 'malformed', 'too_large', 'over_budget'] as const) expect(listingOfSdk({ kind: 'error', reason, sent: 'no', wire: [] })).toMatchObject({ refused: false })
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
})

describe('the check with a credential', () => {
  it('a key server: listed with the key, then refused with none, from a fresh client', async () => {
    const { w, fx } = world()
    const id = await prep(w, 'keyed', binding(KEYED, { path: 'key' }))
    expect(await check(w, id)).toEqual({ ok: true, value: { listed: 4 } })
    // The credentialed list, then the second half: its own probe with no credential, refused at once (no session or era reused).
    expect(lines(fx)).toEqual([
      'POST /key/mcp server/discover key',
      'POST /key/mcp tools/list key',
      'POST /key/mcp tools/list key',
      'POST /key/mcp server/discover none',
    ])
    expect(fx.modern.calls).toEqual([])
  })

  it('a server that answers with no credential is refused: `open_without_credential`', async () => {
    const { w, fx } = world()
    // The open fixture standing in for a server whose protection was never switched on, behind a key place.
    const id = await prep(w, 'unprotected', binding(OPEN, { path: 'key' }))
    expect(refusedWith(await check(w, id))).toBe('open_without_credential')
    // Control: the second half ran, with no credential, and listed.
    const anon = fx.log.entries.filter(e => e.credential === 'none' && e.rpc === 'tools/list')
    expect(anon.length).toBeGreaterThan(0)
    expect(fx.log.entries.filter(e => e.rpc === 'tools/call')).toEqual([])
  })

  it('a key the server refuses is `credential_rejected`, and the second half is never asked', async () => {
    const { w, fx } = world()
    w.hooks = { ...connectionHooks, credentialFor: KEY_HOOK('not-the-key') }
    const id = await prep(w, 'wrongkey', binding(KEYED, { path: 'key' }))
    expect(refusedWith(await check(w, id))).toBe('credential_rejected')
    expect(fx.log.entries.every(e => e.credential === 'key')).toBe(true)
  })

  it('a second half that can\'t be answered is not proof: `anonymous_unproven`', async () => {
    const fx = createMcpFixtures()
    const upstream: Upstream = async req => (req.headers.get('X-Api-Key') === null ? new Response('busy', { status: 503 }) : fx.fetch(req))
    const { w } = world(upstream, fx)
    const id = await prep(w, 'flaky', binding(KEYED, { path: 'key' }))
    expect(refusedWith(await check(w, id))).toBe('anonymous_unproven')
  })

  it('a rejection that isn\'t a 401 or a 403 is not proof either: a 400 JSON-RPC error with no credential is `anonymous_unproven`', async () => {
    const fx = createMcpFixtures()
    const upstream: Upstream = async req => (req.headers.get('X-Api-Key') === null
      ? Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad params' } }, { status: 400 })
      : fx.fetch(req))
    const { w } = world(upstream, fx)
    const id = await prep(w, 'quirky', binding(KEYED, { path: 'key' }))
    expect(refusedWith(await check(w, id))).toBe('anonymous_unproven')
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

describe('the second half\'s upstream', () => {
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

describe('known-server settings on the request with no credential', () => {
  const settings = { plain_tools: 'mode=tools' }
  const spy = (fx: McpFixtures) => {
    const urls: string[] = []
    const upstream: Upstream = req => {
      urls.push(req.url)
      return fx.fetch(req)
    }
    return { urls, upstream }
  }

  it('the code-mode fixture lists plain tools, on both steps; a second endpoint on its origin is asked for nothing', async () => {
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

  it('the anonymous half reads nothing past the list: a body that is huge is `answer_too_large`', async () => {
    const send = guardedSender({ destinations: () => null, upstream: async () => async () => new Response(new Uint8Array(6 * 1024 * 1024), { status: 200, headers: { 'Content-Type': 'application/json' } }), resolvePublic: fixtureResolver, bound: false })
    expect(await anonymousListing(send, 'https://big.example.com/mcp')).toMatchObject({ ok: false, reason: 'answer_too_large' })
  })
})
