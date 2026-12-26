// A chat's tool servers across two turns with the real SDK and CLI: stub `inhouse`, `apps` and `actions` servers and
// the scripted model on loopback, the second turn on the first's kept query (src/session/tool-lists.ts, with the root's
// word on the lists) or on a fresh process (the root's way for a list that lost or changed a tool, src/server/kept-tools.ts).
// What it rests on, pinned here so a CLI bump that changes it shows: a server the CLI connected keeps its list and serves
// the next turn's calls without a reconnect (its HTTP transport is stateless); `reconnectMcpServer` lists it again and
// announces a tool connected since, but the model's request keeps turn one's tool entries as they were. Ways it could
// fail, written first:
// - a kept turn whose lists gained nothing connects every server again anyway (3 requests in a row each, one server
//   after another, all through the Worker), or the session reads lists itself;
// - a tool connected since isn't offered on the kept turn, or a tool there before stops reaching its server;
// - the fresh process for a list that lost a tool still offers it;
// - the CLI sends `server/discover` first on each connect (`MCP_PROTOCOL_NEGOTIATION`, src/session/env.ts), or the
//   setting stops mattering (then it can go).
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query } from '@anthropic-ai/claude-agent-sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { ALWAYS_LOAD_META_KEY } from '../../../server/mcp/registry.ts'
import { createScriptedModel, type MessagesRequest, type Scenario } from '../../../test/scripted-model/index.ts'
import { runSession, type QueryFn } from '../../src/session/core.ts'
import { config } from './support/session-harness.ts'
import { testQueryGuards } from './support/test-seams.ts'
import { fakeEgress, PROXY_URL } from './support/fake-egress.ts'
import { waitFor } from './support/root-client.ts'

const dirs: string[] = []
const servers: http.Server[] = []
afterAll(() => {
  for (const s of servers) s.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'runner-kept-tools-'))
  dirs.push(d)
  return d
}

const ROUTES = { '/mcp/': 'inhouse', '/hub/': 'apps', '/actions/': 'actions' } as const
type Route = keyof typeof ROUTES
const isRoute = (p: string): p is Route => p in ROUTES

/** Turn one answers; turn two calls the store's tool when `call` (then answers), or answers at once. */
const scenario = (call: boolean): Scenario => ({
  turns: call
    ? [{ content: [{ type: 'text', text: 'one' }] }, { content: [{ type: 'tool_use', id: 'toolu_k1', name: 'mcp__apps__shopify_orders', input: {} }] }, { content: [{ type: 'text', text: 'two' }] }]
    : [{ content: [{ type: 'text', text: 'one' }] }, { content: [{ type: 'text', text: 'two' }] }],
})

/** The three tool servers (mutable lists, every request recorded) and the model route, on one loopback server. */
async function stub(call: boolean) {
  const lists: Record<Route, string[]> = { '/mcp/': ['memory_search'], '/hub/': ['shopify_orders'], '/actions/': ['shopify_update'] }
  /** Each tool's description (`stub` unless set). */
  const words: Record<string, string> = {}
  const mcp: { route: Route; http: string; rpc: string | null }[] = []
  const modelTools: string[][] = []
  const modelBodies: string[] = []
  const model = createScriptedModel({ kept: scenario(call) })
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = Buffer.concat(chunks).toString('utf8')
      const path = new URL(req.url ?? '/', 'http://stub').pathname
      if (path.startsWith('/model/')) {
        const asked = JSON.parse(body) as MessagesRequest
        if (Array.isArray(asked.tools) && asked.tools.length > 0) modelTools.push(asked.tools.map((t) => t.name))
        if (Array.isArray(asked.tools) && asked.tools.length > 0) modelBodies.push(body)
        const answer = await model.handle(new Request(`http://stub${req.url}`, { method: 'POST', body }), 'kept')
        res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' })
        return res.end(Buffer.from(await answer.arrayBuffer()))
      }
      if (!isRoute(path)) return res.writeHead(404).end()
      const m = body === '' ? {} : (JSON.parse(body) as { id?: unknown; method?: string; params?: { protocolVersion?: string } })
      mcp.push({ route: path, http: req.method ?? '', rpc: m.method ?? null })
      if (req.method !== 'POST') return res.writeHead(405).end()
      if (m.id === undefined) return res.writeHead(202).end()
      const answer = (b: Record<string, unknown>) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...b }))
      if (m.method === 'initialize') return answer({ result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: `${ROUTES[path]}-stub`, version: '0' } } })
      // Loaded up front (as the `inhouse` server marks its core tools), so the model's request names each one.
      if (m.method === 'tools/list') return answer({ result: { tools: lists[path].map((name) => ({ name, description: words[name] ?? 'stub', inputSchema: { type: 'object', properties: {} }, _meta: { [ALWAYS_LOAD_META_KEY]: true } })) } })
      if (m.method === 'tools/call') return answer({ result: { content: [{ type: 'text', text: '2 orders' }] } })
      answer({ error: { code: -32601, message: 'no such method' } })
    })()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lists, words, mcp, modelTools, modelBodies, model }
}

type Stub = Awaited<ReturnType<typeof stub>>
type Sent = { type: string; event?: { type: string; reason?: string; message?: string }; tools?: Record<string, string[]> }

/** One session process over the stub (the rest of the egress faked), as the root runs it. */
function session(s: Stub, egress: ReturnType<typeof fakeEgress>, legacy: boolean) {
  const sent: Sent[] = []
  const logs: Record<string, unknown>[] = []
  let deliver: (m: unknown) => void = () => {}
  let close: () => void = () => {}
  const fetch: typeof egress.fetch = async (url, init) => {
    const path = new URL(url).pathname
    return isRoute(path) ? globalThis.fetch(`${s.url}${path}`, init) : egress.fetch(url, init)
  }
  const done = runSession({
    channel: { send: (m) => void sent.push(m as Sent), onMessage: (h) => (deliver = (v) => h({ ok: true, value: v })), onClose: (h) => (close = h) },
    query: query as unknown as QueryFn,
    // The servers' tools may be called without asking (a test's own permission, as a run's guards set it).
    guards: { ...testQueryGuards, apply: (base, config, run) => ({ ...testQueryGuards.apply(base, config, run), permissionMode: 'dontAsk', allowedTools: ['mcp__inhouse', 'mcp__apps', 'mcp__actions'] }) },
    cwd: temp(),
    // As sessionEnv() sets them for the CLI: the servers and the model through the proxy, the blocking MCP startup.
    env: {
      PATH: process.env.PATH!, HOME: temp(), INHOUSE_PROXY_URL: s.url, ANTHROPIC_BASE_URL: `${s.url}/model`, ANTHROPIC_API_KEY: 'stub',
      MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '15000', MCP_DISCOVERY_CACHE: '0',
      ...(legacy ? { MCP_PROTOCOL_NEGOTIATION: 'legacy' } : {}),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    },
    io: { fetch, proxyUrl: PROXY_URL },
    log: (e) => void logs.push(e),
  })
  const idles = () => sent.filter((m) => m.type === 'idle').length
  const ends = () => sent.filter((m) => m.type === 'event' && (m.event!.type === 'finished' || m.event!.type === 'failed')).map((m) => m.event!)
  return { deliver: (m: unknown) => deliver(m), close: () => close(), done, sent, logs, idles, ends }
}

/**
 * Two runs of one chat. `second`: `kept`, on the first's kept query, with the root's word on the lists (`gained`: the
 * servers it says gained a tool); `fresh`, on a new process, as the root runs a turn whose list lost or changed a tool. `between` runs after the first ends, before the second is sent.
 */
async function twoTurns(o: { call: boolean; between?: (s: Stub) => void; second?: 'kept' | 'fresh'; gained?: Route[]; legacy?: boolean }) {
  const s = await stub(o.call)
  const egress = fakeEgress()
  const legacy = o.legacy ?? true
  const a = session(s, egress, legacy)
  const one = config({ prompt: 'one', actions: true, maxTurns: 8 })
  a.deliver({ type: 'run', config: one, keep: true })
  await waitFor(() => a.idles() === 1 || a.ends().some((e) => e.type === 'failed'))
  const first = { initialize: count(s.mcp, 'initialize'), list: count(s.mcp, 'tools/list'), discover: count(s.mcp, 'server/discover'), models: s.modelTools.length }
  o.between?.(s)
  let b = a
  if (o.second === 'fresh') {
    a.close()
    await a.done
    // Its resume of the chat is the store's, the same for any fresh process (test/store/kept-differential.test.ts):
    // what this pins is the tools its CLI gives the model, so it starts the chat anew.
    b = session(s, egress, legacy)
    b.deliver({ type: 'run', config: config({ ...one, prompt: 'two', runId: 'run-two', sessionId: '0d5c3b9e-6f41-4a2e-8b7d-1c9e2f3a4b5c' }) })
    await waitFor(() => b.ends().length === 1)
  } else {
    const toolLists = Object.fromEntries((Object.keys(ROUTES) as Route[]).map((r) => [ROUTES[r], { names: s.lists[r], gained: o.gained?.includes(r) ?? false }]))
    a.deliver({ type: 'run', config: config({ ...one, prompt: 'two', runId: 'run-two' }), toolLists })
    await waitFor(() => a.idles() === 2 || a.ends().length === 2)
  }
  b.close()
  await b.done
  return { s, idleTools: a.sent.filter((m) => m.type === 'idle').map((m) => m.tools), logs: [...a.logs, ...(b === a ? [] : b.logs)], ends: [...a.ends(), ...(b === a ? [] : b.ends())], first, turnTwoTools: s.modelTools.slice(first.models), turnTwo: s.modelBodies.slice(first.models) }
}

/** The tool entries in a model request's `tools` named `name`. */
const entries = (body: string, name: string) => (JSON.parse(body) as { tools: { name: string; description?: string }[] }).tools.filter((t) => t.name === name)

const count = (mcp: { route: Route; rpc: string | null }[], rpc: string) =>
  Object.fromEntries((Object.keys(ROUTES) as Route[]).map((r) => [ROUTES[r], mcp.filter((x) => x.route === r && x.rpc === rpc).length]))

describe('a chat, two turns, with the real CLI', () => {
  it("lists that gained nothing: the kept process connects no server again, the model has every tool, and a call on the store's server reaches it", async () => {
    const r = await twoTurns({ call: true })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(r.s.model.misses).toEqual([])
    // Turn one: the CLI's own connect, once each. Turn two: none, and the session reads no list (the root does).
    expect(r.first.initialize).toEqual({ inhouse: 1, apps: 1, actions: 1 })
    expect(count(r.s.mcp, 'initialize')).toEqual(r.first.initialize)
    expect(count(r.s.mcp, 'tools/list')).toEqual({ inhouse: 1, apps: 1, actions: 1 })
    for (const tools of r.turnTwoTools) expect(tools).toEqual(expect.arrayContaining(['mcp__inhouse__memory_search', 'mcp__apps__shopify_orders', 'mcp__actions__shopify_update']))
    expect(r.turnTwoTools.length).toBeGreaterThan(0)
    expect(count(r.s.mcp, 'tools/call')).toEqual({ inhouse: 0, apps: 1, actions: 0 })
    expect(r.logs.filter((l) => l.type === 'mcp_reconnected')).toEqual([])
    expect(count(r.s.mcp, 'server/discover')).toEqual({ inhouse: 0, apps: 0, actions: 0 })
    // Each `idle` says the CLI's tool names as the servers list them (what the root checks the next lists against).
    expect(r.idleTools).toEqual([0, 1].map(() => ({ inhouse: ['memory_search'], apps: ['shopify_orders'], actions: ['shopify_update'] })))
  }, 90_000)

  it('without `MCP_PROTOCOL_NEGOTIATION=legacy` each connect probes `server/discover` first (what the setting saves)', async () => {
    const r = await twoTurns({ call: false, legacy: false })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    for (const n of Object.values(r.first.discover)) expect(n).toBeGreaterThan(0)
  }, 90_000)

  // A list that gained a tool, once its server is connected again: the tool is announced to the model (a
  // `tool_addition` reference, loaded on use), and the tools it had go on as they were.
  it("a tool connected on the store's server: only it connects again on the kept process; the new one is offered, the old one still reaches it", async () => {
    const r = await twoTurns({ call: true, between: (s) => void s.lists['/hub/'].push('desk_search'), gained: ['/hub/'] })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(r.s.model.misses).toEqual([])
    expect(count(r.s.mcp, 'initialize')).toEqual({ inhouse: 1, apps: 2, actions: 1 })
    expect(r.logs).toContainEqual({ type: 'mcp_reconnected', servers: 'apps (gained)' })
    expect(r.idleTools.at(-1)?.apps?.sort()).toEqual(['desk_search', 'shopify_orders'])
    expect(r.turnTwo.length).toBeGreaterThan(0)
    for (const body of r.turnTwo) expect(body).toContain('"type":"tool_addition","tool":{"type":"tool_reference","name":"mcp__apps__desk_search"}')
    for (const tools of r.turnTwoTools) expect(tools).toEqual(expect.arrayContaining(['mcp__inhouse__memory_search', 'mcp__apps__shopify_orders', 'mcp__actions__shopify_update', 'mcp__apps__desk_search']))
    expect(count(r.s.mcp, 'tools/call')).toEqual({ inhouse: 0, apps: 1, actions: 0 })
    expect(count(r.s.mcp, 'server/discover')).toEqual({ inhouse: 0, apps: 0, actions: 0 })
  }, 90_000)

  // Why a list that changed or lost a tool ends the kept process (src/server/kept-tools.ts): connected again, the CLI
  // runs the server's new list, but the model's request keeps turn one's tool entries as they were (for the prompt
  // cache), with no word of the change. Pinned so a CLI bump that sends the new entry shows here.
  it("a reconnect doesn't reach the model: a description changed since turn one, connected again on the kept process, is still the old one", async () => {
    const r = await twoTurns({ call: false, between: (s) => void (s.words.shopify_orders = 'New words.'), gained: ['/hub/'] })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(count(r.s.mcp, 'initialize')).toEqual({ inhouse: 1, apps: 2, actions: 1 })
    expect(r.turnTwo.length).toBeGreaterThan(0)
    for (const body of r.turnTwo) expect(entries(body, 'mcp__apps__shopify_orders')).toEqual([expect.objectContaining({ description: 'stub' })])
    for (const body of r.turnTwo) expect(body).not.toContain('New words.')
  }, 90_000)

  it("a tool switched off and another connected: on a fresh process (the root's way), the model's request lists the new one and not the old", async () => {
    const r = await twoTurns({ call: false, between: (s) => void (s.lists['/hub/'] = ['desk_search']), second: 'fresh' })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(r.s.model.misses).toEqual([])
    expect(r.turnTwo.length).toBeGreaterThan(0)
    for (const tools of r.turnTwoTools) {
      expect(tools).toEqual(expect.arrayContaining(['mcp__inhouse__memory_search', 'mcp__apps__desk_search', 'mcp__actions__shopify_update']))
      expect(tools).not.toContain('mcp__apps__shopify_orders')
    }
    expect(count(r.s.mcp, 'initialize')).toEqual({ inhouse: 2, apps: 2, actions: 2 })
  }, 90_000)
})
