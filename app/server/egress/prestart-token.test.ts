// A prestart token (tokens.ts `mintPrestart`) through the egress's dispatch, on real run tokens. It exists so a new chat's
// spare can connect its tool servers before the turn. Ways it could fail, written down first:
//  1. it can't do what a connect needs: `initialize`, `notifications/initialized` and `tools/list` on `/mcp/`, `/hub/`
//     and `/actions/`, as its own person in its own chat;
//  2. it can call a tool (on any of the three), or send anything else (a batch, a GET, an unknown method), and the call
//     reaches the route's handler or the hub;
//  3. it opens any other route: the model, the chat's files or store, its events or audit;
//  4. a refused tool-route call is a 401, which the CLI reads as a sign-in to walk (its connect would slow down);
//  5. it outlives a spare, or a person's removal leaves it working;
//  6. a resumed spare's (it also reads its chat's transcript) writes to the store, reads another chat's or session's
//     transcript, calls a tool, opens any other route, or outlives a spare.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import { LAST_PART_HEADER } from '../../shared/protocol/index.ts'
import { createRunTokens, hashRunToken, PRESTART_TOKEN_TTL_MS, type RunTokens } from '../do/brand-agent/tokens.ts'
import { SPARE_LIFE_MS } from '../../shared/protocol/spare.ts'
import { sessionKey } from '../db/r2-keys.ts'
import type { ActionsRouteDeps } from './actions.ts'
import type { EgressDeps } from './deps.ts'
import type { HubRouteDeps, ReadGatewayLike } from './hub.ts'
import { handleEgress, LIST_ONLY_METHODS, LIST_ONLY_STORE_OPS } from './index.ts'
import { egressRequest, FakeEgressRpc, harness, NO_CAPTURE } from './testing/harness.ts'

const NOW = 1_800_000_000_000
const json = { 'content-type': 'application/json' }
const rpc = (method: string, extra: Record<string, unknown> = {}) => ({ jsonrpc: '2.0', id: 7, method, ...extra })
const init = rpc('initialize', { params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cli', version: '1' } } })
const initialized = { jsonrpc: '2.0', method: 'notifications/initialized' }
const call = rpc('tools/call', { params: { name: 'note', arguments: {} } })
const ROUTES = ['/mcp/', '/hub/', '/actions/'] as const

/** The egress over real tokens in a fresh BrandAgent's SQLite, with a hub that records every scope it is asked as. */
async function onTokens(test: (t: { tokens: RunTokens; deps: EgressDeps; logs: Record<string, unknown>[]; scopes: CallerScope[]; mcpCalls: unknown[]; clock: { now: number } }) => Promise<void>) {
  const stub = env.BRAND_AGENT.getByName(`prestart-token-${crypto.randomUUID()}`)
  await runInDurableObject(stub, async (_obj, state) => {
    const clock = { now: NOW }
    const tokens = createRunTokens(state.storage.sql, () => clock.now)
    const h = await harness({ rpc: new FakeEgressRpc(tokens, () => clock.now) })
    const scopes: CallerScope[] = []
    const hub: ReadGatewayLike = {
      listTools: async scope => {
        scopes.push(scope)
        return { ok: true, value: [] } satisfies HubResult<ToolInfo[]>
      },
      callTool: async scope => {
        scopes.push(scope)
        return { ok: true, value: { data: null } }
      },
    }
    const hubDeps: HubRouteDeps = { hub, now: () => 0, requestId: () => 'req-1', log: e => void h.logs.push(e as unknown as Record<string, unknown>) }
    const actions: ActionsRouteDeps = { db: env.DB, rpc: h.rpc, now: () => 0, sleep: async () => {}, requestId: () => 'req-1', log: e => void h.logs.push(e) }
    const deps: EgressDeps = { ...h.deps, now: () => clock.now, hub: hubDeps, actions }
    await test({ tokens, deps, logs: h.logs, scopes, mcpCalls: h.mcpCalls, clock })
  })
}

const ask = (deps: EgressDeps, path: string, token: string, init: { body?: unknown; method?: string } = {}) =>
  handleEgress(egressRequest(path, { headers: json, token, ...init }), deps, NO_CAPTURE)

describe('a prestart token', () => {
  it("connects and lists on each tool route, as its own person in its own chat, and lives a spare's life", () => onTokens(async ({ tokens, deps, scopes, mcpCalls, clock }) => {
    expect(LIST_ONLY_METHODS).toEqual(['initialize', 'notifications/initialized', 'tools/list'])
    const token = await tokens.mintPrestart({ chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a' }, NOW)
    for (const path of ROUTES) {
      for (const body of [init, initialized, rpc('tools/list')]) {
        const res = await ask(deps, path, token, { body })
        expect(res.status, `${path} ${body.method}`).toBe(body === initialized ? (path === '/mcp/' ? 200 : 202) : 200)
        if (body !== initialized && path !== '/mcp/') expect(await res.json(), `${path} ${body.method}`).toHaveProperty('result')
      }
    }
    // The hub and the inhouse server see the grant's person and chat, and ids no turn has.
    expect(scopes.length).toBeGreaterThan(0)
    for (const s of scopes) expect(s).toMatchObject({ kind: 'run', principalId: 'm_alice', runId: expect.stringMatching(/^prestart-/) })
    expect(mcpCalls).toHaveLength(3)
    for (const c of mcpCalls as { scope: Record<string, unknown> }[]) expect(c.scope).toMatchObject({ memberId: 'm_alice', chatId: 'chat-a', turnId: expect.stringMatching(/^prestart-/) })
    expect(PRESTART_TOKEN_TTL_MS).toBe(SPARE_LIFE_MS)
    clock.now = NOW + PRESTART_TOKEN_TTL_MS
    expect((await ask(deps, '/hub/', token, { body: rpc('tools/list') })).status).toBe(401)
  }))

  it('calls no tool and sends nothing else on any tool route: refused before the handler, never as a 401', () => onTokens(async ({ tokens, deps, logs, scopes, mcpCalls }) => {
    const token = await tokens.mintPrestart({ chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a' }, NOW)
    for (const path of ROUTES) {
      for (const body of [call, rpc('ping'), rpc('server/discover'), [rpc('tools/list')], 'not json']) {
        const res = await ask(deps, path, token, { body })
        expect(res.status, `${path} ${JSON.stringify(body)}`).toBe(200)
        expect(await res.json()).toEqual({ jsonrpc: '2.0', id: typeof body === 'object' && !Array.isArray(body) ? 7 : null, error: { code: -32601, message: 'Not before the turn.' } })
      }
      expect((await ask(deps, path, token, { method: 'GET' })).status).toBe(405)
    }
    expect(scopes).toEqual([])
    expect(mcpCalls).toEqual([])
    const refused = logs.filter(l => l.event === 'egress_refused')
    expect(refused).toHaveLength(ROUTES.length * 6)
    expect(new Set(refused.map(l => `${l.route} ${l.why}`))).toEqual(new Set(['mcp list_only']))
    expect(new Set(refused.map(l => l.path ?? 'mcp'))).toEqual(new Set(['mcp', 'hub', 'actions']))
  }))

  it("opens no other route: the model, the chat's files and store, its events and audit are refused as closed", () => onTokens(async ({ tokens, deps }) => {
    const token = await tokens.mintPrestart({ chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a' }, NOW)
    const upstream: unknown[] = []
    const d: EgressDeps = { ...deps, upstream: (path, init) => (upstream.push(path), Promise.resolve(Response.json({ init: !!init }))) }
    for (const path of ['/model/v1/messages', '/files/inputs/a.txt', '/store/load', '/events/push', '/audit/entry']) {
      // A closed `events` route is the 410 a run's own closed route gives; every other refusal is the 401.
      expect((await ask(d, path, token, { body: { model: 'claude-sonnet-5-6' } })).status, path).toBe(path.startsWith('/events/') ? 410 : 401)
    }
    for (const admitOneCall of [true, false]) expect((await ask({ ...d, admitOneCall }, '/model/v1/messages', token, { body: { model: 'claude-sonnet-5-6' } })).status).toBe(401)
    expect(upstream).toEqual([])
  }))

  it("is revoked with its person, and another person's stays as it was", () => onTokens(async ({ tokens, deps }) => {
    const token = await tokens.mintPrestart({ chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a' }, NOW)
    const other = await tokens.mintPrestart({ chatId: 'chat-b', memberId: 'm_bob', sessionId: '00000000-0000-4000-8000-00000000000b' }, NOW)
    tokens.revokeMember('m_alice', 'removed')
    expect((await ask(deps, '/hub/', token, { body: rpc('tools/list') })).status).toBe(401)
    expect((await ask(deps, '/hub/', other, { body: rpc('tools/list') })).status).toBe(200)
  }))

  describe("a resumed spare's, which also reads its chat's transcript", () => {
    const SESSION = '00000000-0000-4000-8000-00000000000a'
    const OTHER_SESSION = '00000000-0000-4000-8000-00000000000c'
    const KEY = { projectKey: '/work/project', sessionId: SESSION }
    const sha = async (v: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map(b => b.toString(16).padStart(2, '0')).join('')
    const PART = '000000000000001-000001'
    /** One stored part of a session's main transcript, written straight to R2 (as a run's append left it). */
    const seed = async (chatId: string, sessionId: string, entries: unknown[]) =>
      env.FILES.put(sessionKey(chatId, sessionId, await sha(KEY.projectKey), 'm', PART), JSON.stringify(entries))
    const withBucket = (deps: EgressDeps): EgressDeps => ({ ...deps, bucket: env.FILES })

    it('reads its own session, never another chat\'s or session\'s, and writes nothing', () => onTokens(async ({ tokens, deps, logs }) => {
      expect(LIST_ONLY_STORE_OPS).toEqual(['/store/load', '/store/list-subkeys'])
      const chat = `resumed-${crypto.randomUUID()}`
      await seed(chat, SESSION, [{ type: 'user', uuid: 'mine' }])
      await seed(chat, OTHER_SESSION, [{ type: 'user', uuid: 'another session' }])
      await seed(`${chat}-other`, SESSION, [{ type: 'user', uuid: 'another chat' }])
      const d = withBucket(deps)
      const token = await tokens.mintPrestart({ chatId: chat, memberId: 'm_alice', sessionId: SESSION }, NOW, true)
      const load = await ask(d, '/store/load', token, { body: { key: KEY } })
      expect(load.status).toBe(200)
      expect(await load.json()).toEqual({ entries: [{ type: 'user', uuid: 'mine' }] })
      expect(load.headers.get(LAST_PART_HEADER)).toBe(PART)
      expect((await ask(d, '/store/list-subkeys', token, { body: { key: KEY } })).status).toBe(200)
      // Another session of its chat: refused by the store's own scope. Another chat's can't even be named: the key's chat
      // is always the grant's.
      expect((await ask(d, '/store/load', token, { body: { key: { ...KEY, sessionId: OTHER_SESSION } } })).status).toBe(403)
      // An append is refused before its body is read, and the transcript is as it was.
      const append = await ask(d, '/store/append', token, { body: { key: KEY, entries: [{ type: 'user', uuid: 'written' }], part: '000000000000002-000001' } })
      expect(append.status).toBe(403)
      expect(await (await ask(d, '/store/load', token, { body: { key: KEY } })).json()).toEqual({ entries: [{ type: 'user', uuid: 'mine' }] })
      expect(logs.filter(l => l.event === 'egress_refused' && l.why === 'list_only').map(l => l.route)).toEqual(['store'])
      // Its grant is its own person, chat and session, list-only.
      expect(tokens.check(await hashRunToken(token), 'store', NOW)).toMatchObject({ chatId: chat, memberId: 'm_alice', sessionId: SESSION, listOnly: true })
    }))

    it('calls no tool, opens no other route, and lives a spare\'s life', () => onTokens(async ({ tokens, deps, scopes, mcpCalls, clock }) => {
      const chat = `resumed-${crypto.randomUUID()}`
      await seed(chat, SESSION, [{ type: 'user', uuid: 'mine' }])
      const upstream: unknown[] = []
      const d: EgressDeps = { ...withBucket(deps), upstream: (path, init) => (upstream.push(path), Promise.resolve(Response.json({ init: !!init }))) }
      const token = await tokens.mintPrestart({ chatId: chat, memberId: 'm_alice', sessionId: SESSION }, NOW, true)
      for (const path of ROUTES) {
        expect((await ask(d, path, token, { body: rpc('tools/list') })).status, path).toBe(200)
        expect(await (await ask(d, path, token, { body: call })).json(), path).toMatchObject({ error: { code: -32601 } })
      }
      expect(mcpCalls.filter(c => (c as { method?: string }).method === 'tools/call')).toEqual([])
      expect(scopes.every(s => s.kind === 'run')).toBe(true)
      for (const path of ['/model/v1/messages', '/files/inputs/a.txt', '/events/push', '/audit/entry']) {
        expect((await ask(d, path, token, { body: { model: 'claude-sonnet-5-6' } })).status, path).toBe(path.startsWith('/events/') ? 410 : 401)
      }
      expect(upstream).toEqual([])
      clock.now = NOW + PRESTART_TOKEN_TTL_MS
      expect((await ask(d, '/store/load', token, { body: { key: KEY } })).status).toBe(401)
    }))
  })
})
