// The store, events, audit and MCP routes (p3-design 8.4-8.7), and the scope property on W1's real run tokens
// (acceptance 6). Expected keys and answers are literals. Ways it can fail, written down first:
//  1. a token reads or writes another chat's store, whatever session id, project key, subpath or header it sends;
//  2. the main transcript and a subagent's share keys, or a load mixes them or misses a page past 1,000 parts;
//  3. a load over 64 MB answers anything but 413;
//  4. an events batch for another turn is ingested, the Runner isn't touched after ingest, a closed `events` route
//     or an ended turn answers anything but 410;
//  5. an audit post for another turn is written; the token header reaches the MCP handler;
//  6. a cross-chat or cross-turn call (a live token naming another session or turn) is refused without a log line, or
//     with more than one, or with an id or the body in it; an in-scope call logs anything (acceptance 6).
import { fc } from '@fast-check/vitest'
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { createRunTokens } from '../do/brand-agent/tokens.ts'
import { SPEED_SWITCHES, type SpeedSwitch } from '../speed-switches.ts'
import { handleEgress } from './index.ts'
import { STORE_LOAD_MAX_BYTES } from './store.ts'
import { RUN_TOKEN_HEADER } from './http.ts'
import { LAST_PART_HEADER } from '../../shared/protocol/index.ts'
import { egressRequest, FakeEgressRpc, GRANT, harness, TOKEN, NO_CAPTURE, until } from './testing/harness.ts'

const bucket = env.FILES
const KEY = { projectKey: '/work/project', sessionId: GRANT.sessionId }
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
let u = 0
const uniqGrant = () => ({ ...GRANT, chatId: `chat-${++u}`, turnId: `t_${u}` })
const post = async (h: Awaited<ReturnType<typeof harness>>, path: string, body: unknown, token?: string) => handleEgress(egressRequest(path, { body, token }), h.deps, NO_CAPTURE)

describe('the store (failures 2, 3)', () => {
  it('writes the main transcript and a subagent transcript under disjoint keys, and loads each alone', async () => {
    const g = uniqGrant()
    const h = await harness({ bucket }, g)
    const part = (n: number) => `${String(n).padStart(15, '0')}-000001`
    expect((await post(h, '/store/append', { key: KEY, entries: [{ type: 'user', uuid: 'u1' }], part: part(1) })).status).toBe(200)
    expect((await post(h, '/store/append', { key: { ...KEY, subpath: 'agents/a b/1' }, entries: [{ type: 'sub', uuid: 's1' }], part: part(1) })).status).toBe(200)
    expect((await post(h, '/store/append', { key: KEY, entries: [{ type: 'assistant', uuid: 'u2' }], part: part(2) })).status).toBe(200)
    const project = await sha('/work/project')
    const keys = (await bucket.list({ prefix: `sessions/${g.chatId}/` })).objects.map(o => o.key).sort()
    expect(keys).toEqual([
      `sessions/${g.chatId}/${g.sessionId}/${project}/m/${part(1)}.json`,
      `sessions/${g.chatId}/${g.sessionId}/${project}/m/${part(2)}.json`,
      `sessions/${g.chatId}/${g.sessionId}/${project}/s/agents%2Fa%20b%2F1/${part(1)}.json`,
    ])
    const plain = async (key: typeof KEY & { subpath?: string }) => {
      const res = await post(h, '/store/load', { key })
      return [await res.json(), res.headers.get(LAST_PART_HEADER)]
    }
    expect(await plain(KEY)).toEqual([{ entries: [{ type: 'user', uuid: 'u1' }, { type: 'assistant', uuid: 'u2' }] }, part(2)])
    expect(await plain({ ...KEY, subpath: 'agents/a b/1' })).toEqual([{ entries: [{ type: 'sub', uuid: 's1' }] }, part(1)])
    expect(await plain({ ...KEY, subpath: 'never' })).toEqual([{ entries: null }, null])
    expect(await (await post(h, '/store/list-subkeys', { key: KEY })).json()).toEqual({ subkeys: ['agents/a b/1'] })
    // The same part again overwrites (the SDK's retry), never adds a copy.
    await post(h, '/store/append', { key: KEY, entries: [{ type: 'user', uuid: 'u1' }], part: part(1) })
    expect(((await (await post(h, '/store/load', { key: KEY })).json()) as { entries: unknown[] }).entries).toHaveLength(2)
  })

  it('pages R2 past 1,000 parts, in part order', async () => {
    const g = uniqGrant()
    const h = await harness({ bucket }, g)
    const project = await sha('/work/project')
    const n = 1003
    await Promise.all(Array.from({ length: n }, (_, i) => bucket.put(`sessions/${g.chatId}/${g.sessionId}/${project}/m/${String(i).padStart(15, '0')}-000000.json`, JSON.stringify([{ type: 'x', uuid: `e${i}` }]))))
    const body = (await (await post(h, '/store/load', { key: KEY })).json()) as { entries: { uuid: string }[] }
    expect(body.entries.map(e => e.uuid)).toEqual(Array.from({ length: n }, (_, i) => `e${i}`))
  })

  it('a load over 64 MB is 413 (a fake bucket lists sizes; no 64 MB written)', async () => {
    const g = uniqGrant()
    const objects = [{ key: 'a', size: STORE_LOAD_MAX_BYTES - 10 }, { key: 'b', size: 11 }]
    const fake = {
      list: async ({ prefix }: { prefix: string }) => ({ objects: objects.map(o => ({ ...o, key: `${prefix}${o.key}.json` })), truncated: false, delimitedPrefixes: [] }),
      get: async () => { throw new Error('a refused load reads nothing') },
    }
    const h = await harness({ bucket: fake as never }, g)
    const res = await post(h, '/store/load', { key: KEY })
    expect(res.status).toBe(413)
    objects[1]!.size = 10
    const ok = await harness({ bucket: { ...fake, get: async () => ({ text: async () => '[]' }) } as never }, g)
    expect((await post(ok, '/store/load', { key: KEY })).status).toBe(200)
  })

  it('a stored part that is not a JSON array errors the streamed load, never splices it in', async () => {
    const g = uniqGrant()
    const fake = {
      list: async ({ prefix }: { prefix: string }) => ({ objects: [{ key: `${prefix}a.json`, size: 7 }], truncated: false, delimitedPrefixes: [] }),
      get: async () => ({ text: async () => '{"x":1}' }),
    }
    const h = await harness({ bucket: fake as never }, g)
    const res = await post(h, '/store/load', { key: KEY })
    await expect(res.text()).rejects.toThrow()
  })

  it("another session's key is 403 scope", async () => {
    const h = await harness({ bucket }, uniqGrant())
    const other = { ...KEY, sessionId: '00000000-0000-4000-8000-0000000000bb' }
    for (const [path, body] of [['/store/append', { key: other, entries: [], part: '000000000000001-000001' }], ['/store/load', { key: other }], ['/store/list-subkeys', { key: { projectKey: 'p', sessionId: other.sessionId } }]] as const) {
      const res = await post(h, path, body)
      expect(res.status, path).toBe(403)
      expect(await res.json()).toEqual({ error: 'scope' })
    }
  })
})

describe('scope on the real run tokens (failure 1, acceptance 6)', () => {
  const sessionA = '00000000-0000-4000-8000-0000000000a1'
  const sessionB = '00000000-0000-4000-8000-0000000000b1'
  it("chat A's token never reads or writes chat B's store, whatever it sends", async () => {
    await runInDurableObject(env.BRAND_AGENT.getByName('w3-scope'), async (_i, state) => {
      const now = 1_800_000_000_000
      const tokens = createRunTokens(state.storage.sql, () => now)
      const base = { runId: 'r_s', memberId: 'm_a', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5' }
      const chatA = `scope-a-${Date.now()}`
      const chatB = `scope-b-${Date.now()}`
      const tokenA = await tokens.mint({ ...base, turnId: 't_a', chatId: chatA, sessionId: sessionA }, now)
      const tokenB = await tokens.mint({ ...base, turnId: 't_b', chatId: chatB, sessionId: sessionB, memberId: 'm_b' }, now)
      const rpc = new FakeEgressRpc(tokens, () => now)
      const h = await harness({ bucket, rpc })
      // Chat B's store holds a marker.
      await handleEgress(egressRequest('/store/append', { body: { key: { projectKey: 'p', sessionId: sessionB }, entries: [{ type: 'secret-of-b', uuid: 'b' }], part: '000000000000001-000001' }, token: tokenB }), h.deps, NO_CAPTURE)
      const snapshotB = async () => {
        const list = await bucket.list({ prefix: `sessions/${chatB}/` })
        return Promise.all(list.objects.map(async o => [o.key, await (await bucket.get(o.key))!.text()]))
      }
      const before = await snapshotB()
      expect(before).toHaveLength(1)

      const ids = fc.constantFrom(sessionA, sessionB, '00000000-0000-4000-8000-0000000000c1')
      const op = fc.record({
        path: fc.constantFrom('/store/append', '/store/load', '/store/list-subkeys'),
        sessionId: ids,
        projectKey: fc.constantFrom('p', '../p', `sessions/${chatB}`, chatB),
        subpath: fc.option(fc.constantFrom('a', '../../m', `../${chatB}`, '%2e%2e'), { nil: undefined }),
        extraHeaders: fc.dictionary(fc.constantFrom('x-chat-id', 'x-inhouse-chat', 'x-session-id'), fc.constantFrom(chatB, sessionB)),
      })
      await fc.assert(fc.asyncProperty(fc.array(op, { maxLength: 8 }), async ops => {
        for (const o of ops) {
          const key = { projectKey: o.projectKey, sessionId: o.sessionId, ...(o.subpath === undefined ? {} : { subpath: o.subpath }) }
          const body = o.path === '/store/append' ? { key, entries: [{ type: 'from-a' }], part: '000000000000002-000001' } : o.path === '/store/load' ? { key } : { key: { projectKey: o.projectKey, sessionId: o.sessionId } }
          const res = await handleEgress(egressRequest(o.path, { body, token: tokenA, headers: o.extraHeaders }), h.deps, NO_CAPTURE)
          const text = await res.text()
          expect(text).not.toContain('secret-of-b')
          if (o.sessionId !== sessionA) expect(res.status).toBe(403)
        }
        expect(await snapshotB()).toEqual(before)
        const written = (await bucket.list({ prefix: 'sessions/' })).objects.map(o => o.key).filter(k => !k.startsWith(`sessions/${chatB}/`) && k.includes(sessionA))
        for (const k of written) expect(k.startsWith(`sessions/${chatA}/${sessionA}/`)).toBe(true)
      }), { numRuns: 40 })
    })
  })
})

// P3 acceptance item 6, the refusal itself: a run token the BrandAgent no longer honours (its turn revoked, or a token
// it never minted) is refused before any route runs: 401 and one `egress_refused` line naming the route and why. A
// live token for chat A naming chat B's session is not a refused token: it's 403 `scope`, logged as one
// `egress_refused` line with why `scope`.
describe('a refused run token on the session and files routes (acceptance 6)', () => {
  const sessionA = '00000000-0000-4000-8000-0000000000a2'
  const sessionB = '00000000-0000-4000-8000-0000000000b2'
  it("chat A's revoked or unknown token against chat B's session and files: 401 and egress_refused; a live one is 403 scope", async () => {
    await runInDurableObject(env.BRAND_AGENT.getByName('w3-refused'), async (_i, state) => {
      const now = 1_800_000_000_000
      const tokens = createRunTokens(state.storage.sql, () => now)
      const base = { runId: 'r_r', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5' }
      const chatA = `refused-a-${Date.now()}`
      const chatB = `refused-b-${Date.now()}`
      const tokenA = await tokens.mint({ ...base, turnId: 't_ra', chatId: chatA, sessionId: sessionA, memberId: 'm_a' }, now)
      await tokens.mint({ ...base, turnId: 't_rb', chatId: chatB, sessionId: sessionB, memberId: 'm_b' }, now)
      const h = await harness({ bucket, rpc: new FakeEgressRpc(tokens, () => now) })
      const onB = (token: string) => [
        egressRequest('/store/load', { body: { key: { projectKey: 'p', sessionId: sessionB } }, token }),
        egressRequest('/store/append', { body: { key: { projectKey: 'p', sessionId: sessionB }, entries: [{ type: 'from-a' }], part: '000000000000001-000001' }, token }),
        egressRequest('/files/', { method: 'GET', token, headers: { 'x-chat-id': chatB } }),
        egressRequest('/files/outputs/b.csv', { method: 'GET', token, headers: { 'x-chat-id': chatB } }),
      ]

      // Live: the store's own scope answers (403), one `scope` line per call, never a token refusal.
      const live = await Promise.all(onB(tokenA).slice(0, 2).map(async r => (await handleEgress(r, h.deps, NO_CAPTURE)).status))
      expect(live).toEqual([403, 403])
      expect(h.logs).toEqual([
        { event: 'egress_refused', route: 'store', why: 'scope', runner: 'runner-0' },
        { event: 'egress_refused', route: 'store', why: 'scope', runner: 'runner-0' },
      ])
      h.logs.length = 0

      // Revoked (the turn ended): every route answers 401 before it runs, one line each.
      tokens.revokeTurn('t_ra', 'turn_ended')
      const revoked = await Promise.all(onB(tokenA).map(async r => {
        const res = await handleEgress(r, h.deps, NO_CAPTURE)
        return [res.status, await res.json()]
      }))
      expect(revoked).toEqual([[401, { error: 'refused' }], [401, { error: 'refused' }], [401, { error: 'refused' }], [401, { error: 'refused' }]])
      expect(h.logs).toEqual([
        { event: 'egress_refused', route: 'store', why: 'revoked', runner: 'runner-0' },
        { event: 'egress_refused', route: 'store', why: 'revoked', runner: 'runner-0' },
        { event: 'egress_refused', route: 'files', why: 'revoked', runner: 'runner-0' },
        { event: 'egress_refused', route: 'files', why: 'revoked', runner: 'runner-0' },
      ])

      // A token the BrandAgent never minted: the same 401, why `unknown`.
      h.logs.length = 0
      const unknown = await Promise.all(onB('tok_never_minted_0123456789abcdef').map(async r => (await handleEgress(r, h.deps, NO_CAPTURE)).status))
      expect(unknown).toEqual([401, 401, 401, 401])
      expect(h.logs.map(l => [l.route, l.why])).toEqual([['store', 'unknown'], ['store', 'unknown'], ['files', 'unknown'], ['files', 'unknown']])
      // Chat B's store was never written.
      expect((await bucket.list({ prefix: `sessions/${chatB}/` })).objects).toEqual([])
    })
  })
})

// A requeue revokes the token while an append's body is still coming in: the part must not land, or an earlier attempt's
// batch is written after the next attempt loaded the chat. The append checks the token again once the body is read.
describe('an append whose token is revoked while its body is read', () => {
  it('is refused before the write: 401, one egress_refused line at the write, nothing stored', async () => {
    await runInDurableObject(env.BRAND_AGENT.getByName('store-recheck'), async (_i, state) => {
      const now = 1_800_000_000_000
      const tokens = createRunTokens(state.storage.sql, () => now)
      const chatId = `recheck-${Date.now()}`
      const sessionId = '00000000-0000-4000-8000-0000000000c1'
      const token = await tokens.mint({ runId: 'r_c', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', turnId: 't_rc', chatId, sessionId, memberId: 'm_c' }, now)
      const rpc = new FakeEgressRpc(tokens, () => now)
      const h = await harness({ bucket, rpc })
      const body = new TextEncoder().encode(JSON.stringify({ key: { projectKey: 'p', sessionId }, entries: [{ type: 'user', uuid: 'late' }], part: '000000000000001-000001' }))
      const half = Math.floor(body.length / 2)
      let push!: ReadableStreamDefaultController<Uint8Array>
      const stream = new ReadableStream<Uint8Array>({ start: c => void (push = c) })
      push.enqueue(body.slice(0, half))
      const answer = handleEgress(new Request('http://egress.internal/store/append', { method: 'POST', headers: { [RUN_TOKEN_HEADER]: token }, body: stream }), h.deps, NO_CAPTURE)
      // The token was good when the request came in; the requeue revokes it before the rest of the body arrives.
      await until(() => rpc.callsOf('checkRunToken').length === 1, 'the first token check')
      tokens.revokeTurn('t_rc', 'requeued')
      push.enqueue(body.slice(half))
      push.close()
      const res = await answer
      expect([res.status, await res.json()]).toEqual([401, { error: 'refused' }])
      expect(rpc.callsOf('checkRunToken').map(c => c.args[1])).toEqual(['store', 'store'])
      expect(h.logs).toEqual([{ event: 'egress_refused', route: 'store', why: 'revoked', at: 'write', runner: 'runner-0' }])
      expect((await bucket.list({ prefix: `sessions/${chatId}/` })).objects).toEqual([])
    })
  })
})

describe('a scope refusal is logged once (failure 6, acceptance 6)', () => {
  const other = { projectKey: 'p', sessionId: '00000000-0000-4000-8000-0000000000cc' }
  const entry = { hook: 'PreToolUse', toolName: 'Bash', decision: 'allow', input: { command: 'ls' } }
  const CROSS: [string, string, unknown][] = [
    ['store', '/store/append', { key: other, entries: [{ type: 'x' }], part: '000000000000001-000001' }],
    ['store', '/store/load', { key: other }],
    ['store', '/store/list-subkeys', { key: other }],
    ['events', '/events/', { turnId: 't_other', events: [{ runId: 't_other', seq: 0, type: 'heartbeat' }] }],
    ['audit', '/audit/', { turnId: 't_other', n: 0, entry }],
  ]
  it.each(CROSS)('%s %s: 403 scope and exactly one egress_refused line, with no id or body', async (route, path, body) => {
    const h = await harness({ bucket }, uniqGrant())
    const res = await post(h, path, body)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'scope' })
    expect(h.logs).toEqual([{ event: 'egress_refused', route, why: 'scope', runner: 'runner-0' }])
  })
  it('in-scope calls on the same routes log nothing', async () => {
    const g = uniqGrant()
    const h = await harness({ bucket }, g)
    const key = { projectKey: 'p', sessionId: g.sessionId }
    for (const [path, body] of [
      ['/store/append', { key, entries: [{ type: 'x' }], part: '000000000000001-000001' }],
      ['/store/load', { key }],
      ['/store/list-subkeys', { key }],
      ['/events/', { turnId: g.turnId, events: [{ runId: g.turnId, seq: 0, type: 'heartbeat' }] }],
      ['/audit/', { turnId: g.turnId, n: 0, entry }],
    ] as const) expect((await post(h, path, body)).status, path).toBeLessThan(300)
    expect(h.logs).toEqual([])
  })
})

describe('events and audit (failures 4, 5)', () => {
  const ev = (seq: number, turnId = GRANT.turnId) => ({ runId: turnId, seq, type: 'heartbeat' })
  it('ingests the grant turn then touches the runner, answering the ack', async () => {
    // A runner of its own: a runner is touched at most once a minute per isolate, and other tests here touch runner-0.
    const h = await harness({ runner: 'runner-touch-0' })
    const order: string[] = []
    h.rpc.ingestAnswer = async () => (order.push('ingest'), { ackSeq: 4, stop: false })
    h.deps.touchRunner = async r => void order.push(`touch:${r}`)
    const res = await post(h, '/events/', { turnId: GRANT.turnId, events: [ev(3), ev(4)] })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ackSeq: 4, stop: false })
    expect(order).toEqual(['ingest', 'touch:runner-touch-0'])
  })
  it("another turn's batch is 403 and never ingested; a stop ack passes through", async () => {
    const h = await harness()
    expect((await post(h, '/events/', { turnId: 't_other', events: [ev(0, 't_other')] })).status).toBe(403)
    expect(h.rpc.callsOf('ingest')).toEqual([])
    h.rpc.ingestAnswer = { ackSeq: 0, stop: true }
    expect(await (await post(h, '/events/', { turnId: GRANT.turnId, events: [ev(0)] })).json()).toEqual({ ackSeq: 0, stop: true })
  })
  it('an ended turn is 410; a closed events route is 410; an unknown token is 401', async () => {
    const h = await harness()
    h.rpc.ingestAnswer = { gone: true }
    expect((await post(h, '/events/', { turnId: GRANT.turnId, events: [ev(0)] })).status).toBe(410)
    expect(h.touched).toEqual([])
    const closed = await harness()
    closed.rpc.checkRunToken = async () => ({ refused: 'closed' })
    expect((await post(closed, '/events/', { turnId: GRANT.turnId, events: [ev(0)] })).status).toBe(410)
    expect((await post(closed, '/audit/', { turnId: GRANT.turnId, n: 0, entry: { hook: 'PreToolUse', toolName: 'Bash', decision: 'allow', input: {} } })).status).toBe(401)
  })
  it('audit: the redacted row through writeToolCall, then 204; another turn is 403', async () => {
    const h = await harness()
    const entry = { hook: 'PreToolUse', toolName: 'Bash', toolUseId: 'toolu_1', decision: 'allow', input: { command: 'ls' } }
    const res = await post(h, '/audit/', { turnId: GRANT.turnId, n: 7, entry })
    expect(res.status).toBe(204)
    expect(h.rpc.callsOf('writeToolCall').map(c => c.args)).toEqual([[GRANT.turnId, 7, entry]])
    expect((await post(h, '/audit/', { turnId: 't_other', n: 0, entry })).status).toBe(403)
  })
  it('mcp: the grant ids only, the token header stripped', async () => {
    const h = await harness()
    const res = await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0' }, headers: { 'x-chat-id': 'chat-b' } }), h.deps, NO_CAPTURE)
    expect(res.status).toBe(200)
    expect(h.mcpCalls[0]!.scope).toEqual({ memberId: 'm_alice', chatId: 'chat-a', runId: 'r_run1', turnId: 't_turn1' })
    expect(h.mcpCalls[0]!.request.headers.get('x-inhouse-run-token')).toBeNull()
    expect((await handleEgress(egressRequest('/mcp/', { method: 'GET' }), h.deps, NO_CAPTURE)).status).toBe(405)
    // The person's own message rides on the grant only, never on a header or the body.
    const forged = await harness()
    const forgedReq = egressRequest('/mcp/', { body: { jsonrpc: '2.0', personAsking: true }, headers: { 'x-person-asking': '1' } })
    expect((await handleEgress(forgedReq, forged.deps, NO_CAPTURE)).status).toBe(200)
    expect(forged.mcpCalls[0]!.scope).toEqual({ memberId: 'm_alice', chatId: 'chat-a', runId: 'r_run1', turnId: 't_turn1' })
    expect(forged.mcpCalls[0]!.scope).not.toHaveProperty('personAsking')
    const own = await harness()
    own.rpc.checkRunToken = async () => ({ ...GRANT, personAsking: true })
    await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', personAsking: true }, headers: { 'x-person-asking': '1' } }), own.deps, NO_CAPTURE)
    expect(own.mcpCalls[0]!.scope).toEqual({ memberId: 'm_alice', chatId: 'chat-a', runId: 'r_run1', turnId: 't_turn1', personAsking: true })
  })
  it('mcp: a task others read in a Slack channel is said to be one, from our own table and never the request', async () => {
    const h = await harness()
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_alice', 'person', 'member', 'active', 'Alice', 1)"),
      env.DB.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('chat-a', 'm_alice', 'x', 1, 1)"),
      env.DB.prepare("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES ('chat-a', 'C0EGRESS01', '1.1', '1.1', 1, 1)"),
    ])
    const ask = async () => {
      await handleEgress(egressRequest('/mcp/', { body: { jsonrpc: '2.0', othersRead: false } }), { ...h.deps, db: env.DB }, NO_CAPTURE)
      return h.mcpCalls.at(-1)!.scope
    }
    expect(await ask()).toHaveProperty('othersRead', true)
    await env.DB.prepare("UPDATE slack_threads SET shared = 0 WHERE chat_id = 'chat-a'").run()
    expect(await ask()).not.toHaveProperty('othersRead')
    await env.DB.prepare("DELETE FROM slack_threads WHERE chat_id = 'chat-a'").run()
  })
  it('only egress.internal and the six routes', async () => {
    const h = await harness()
    expect((await handleEgress(new Request('http://other.internal/model/v1/messages', { method: 'POST', headers: { 'x-inhouse-run-token': TOKEN } }), h.deps, NO_CAPTURE)).status).toBe(404)
    expect((await post(h, '/api/chats', {})).status).toBe(404)
    expect(h.rpc.callsOf('checkRunToken')).toEqual([])
  })
})

describe('the live lane and the runner touch', () => {
  const live = (frames: unknown[] = [{ kind: 'text', block: 0, offset: 0, text: 'Hi', after: 2 }], turnId = GRANT.turnId) => ({ turnId, frames })

  it('checks the token, then hands the batch on with it (checked again where the frames go), answering the ack; no ingest, no touch', async () => {
    const h = await harness({ runner: 'runner-live-1' })
    h.rpc.liveAnswer = { followed: false }
    const res = await post(h, '/events/live', live())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ followed: false })
    expect(h.rpc.callsOf('liveFrames').map(c => c.args[1])).toEqual([live()])
    expect(h.rpc.callsOf('checkRunToken').map(c => c.args[1])).toEqual(['events'])
    expect(h.rpc.callsOf('ingest')).toEqual([])
    expect(h.touched).toEqual([])
  })

  it("another turn's batch is 403, an unknown or missing token 401, a closed run 410, a bad or big body 400 or 413", async () => {
    const h = await harness({ runner: 'runner-live-2' })
    expect((await post(h, '/events/live', live(undefined, 't_other'))).status).toBe(403)
    expect((await post(h, '/events/live', live(), 'tok_unknown_0000000000000')).status).toBe(401)
    expect((await handleEgress(egressRequest('/events/live', { body: live(), token: null }), h.deps, NO_CAPTURE)).status).toBe(401)
    expect((await post(h, '/events/live', { turnId: GRANT.turnId, frames: [{ kind: 'text', block: 0, offset: 0, text: '', after: 0 }] })).status).toBe(400)
    expect((await post(h, '/events/live', live([{ kind: 'text', block: 0, offset: 0, text: 'x'.repeat(2000), after: 0 }].concat(Array(8).fill({ kind: 'text', block: 0, offset: 0, text: 'x'.repeat(2000), after: 0 }))))).status).toBe(413)
    // Closed at the token check, or between it and the frames' own check.
    const closed = await harness({ runner: 'runner-live-3' })
    closed.rpc.checkRunToken = async () => ({ refused: 'closed' })
    expect((await post(closed, '/events/live', live())).status).toBe(410)
    const late = await harness({ runner: 'runner-live-4' })
    late.rpc.liveFrames = async () => ({ refused: 'closed' })
    expect((await post(late, '/events/live', live())).status).toBe(410)
    expect(h.touched).toEqual([])
  })

  it('with the STREAM_LIVE switch off, a batch is 410 (the runner ends its lane) and nothing is handed on; on, it goes as before', async () => {
    const switches = SPEED_SWITCHES as Record<SpeedSwitch, boolean>
    const h = await harness({ runner: 'runner-live-6' })
    switches.STREAM_LIVE = false
    try {
      const res = await post(h, '/events/live', live())
      expect(res.status).toBe(410)
      expect(h.rpc.callsOf('liveFrames')).toEqual([])
      expect(h.logs).toEqual([])
    } finally {
      switches.STREAM_LIVE = true
    }
    expect((await post(h, '/events/live', live())).status).toBe(200)
    expect(h.rpc.callsOf('liveFrames').map(c => c.args[1])).toEqual([live()])
  })

  it('reads no body before the token checks out: a refused token is 401 whatever the body, and nothing is handed on', async () => {
    const h = await harness({ runner: 'runner-live-5' })
    const big = live(Array(9).fill({ kind: 'text', block: 0, offset: 0, text: 'x'.repeat(2000), after: 0 }))
    for (const body of [big, { not: 'a batch' }, live()]) {
      expect((await post(h, '/events/live', body, 'tok_unknown_0000000000000')).status).toBe(401)
      expect((await handleEgress(egressRequest('/events/live', { body, token: null }), h.deps, NO_CAPTURE)).status).toBe(401)
    }
    expect(h.rpc.callsOf('liveFrames')).toEqual([])
  })

  it('touches a runner at most once a minute from the events route, and never holds the ack for it', async () => {
    let now = 1_900_000_000_000
    let touch!: () => void
    const h = await harness({ runner: 'runner-touch-1', now: () => now })
    h.deps.touchRunner = r => new Promise<void>(resolve => { h.touched.push(r); touch = resolve })
    h.rpc.ingestAnswer = { ackSeq: 0, stop: false }
    const ev = { runId: GRANT.turnId, seq: 0, type: 'heartbeat' }
    // The touch never answers here, and the ack comes anyway.
    expect((await post(h, '/events/', { turnId: GRANT.turnId, events: [ev] })).status).toBe(200)
    expect(h.touched).toEqual(['runner-touch-1'])
    expect(h.waits).toHaveLength(1)
    now += 59_999
    await post(h, '/events/', { turnId: GRANT.turnId, events: [ev] })
    expect(h.touched).toHaveLength(1)
    now += 1
    await post(h, '/events/', { turnId: GRANT.turnId, events: [ev] })
    expect(h.touched).toHaveLength(2)
    touch()
  })

  it('a touch that fails is logged, and the next push touches again', async () => {
    const now = 1_950_000_000_000
    const h = await harness({ runner: 'runner-touch-2', now: () => now })
    h.deps.touchRunner = async r => { h.touched.push(r); throw new TypeError('down') }
    h.rpc.ingestAnswer = { ackSeq: 0, stop: false }
    const ev = { runId: GRANT.turnId, seq: 0, type: 'heartbeat' }
    expect((await post(h, '/events/', { turnId: GRANT.turnId, events: [ev] })).status).toBe(200)
    await Promise.all(h.waits)
    expect(h.logs).toContainEqual({ event: 'egress_touch_failed', route: 'events', error: 'TypeError' })
    await post(h, '/events/', { turnId: GRANT.turnId, events: [ev] })
    expect(h.touched).toHaveLength(2)
  })
})

describe('the settings the gate reads', () => {
  it("brandSettings reads the brand's tm: keys and t:websearch from D1, nothing else", async () => {
    const { brandSettings } = await import('./index.ts')
    await env.DB.prepare('DELETE FROM settings').run()
    const put = (owner: string, key: string, v: string | boolean) =>
      env.DB.prepare('INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, 0, ?, ?)').bind(owner, key, JSON.stringify(v), 'system', `req-bs-${owner}-${key}`).run()
    await put('brand', 'tm:opus:on', 'off')
    await put('brand', 'tm:opus:effort', 'High')
    await put('brand', 't:webfetch', 'docs.example.com')
    await put('brand', 't:websearch', true)
    await put('m_someone', 'tm:sonnet:on', 'off')
    await put('m_someone', 't:websearch', false)
    expect(await brandSettings(env.DB)).toEqual({ 'tm:opus:on': 'off', 'tm:opus:effort': 'High', 't:websearch': true })
  })
})
