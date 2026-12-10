// A kept process's tools check (src/session/tool-lists.ts) with the real SDK and CLI: stub `inhouse`, `apps` and
// `actions` servers and the scripted model on loopback, two turns on one kept query. What it rests on, pinned here so a
// CLI bump that changes it shows: a server the CLI connected keeps its list and serves the next turn's calls without a
// reconnect (its HTTP transport is stateless), and `reconnectMcpServer` lists it again. Ways it could fail, written first:
// - a later turn whose lists didn't move connects every server again anyway (3 requests in a row each, one server after
//   another, all through the Worker);
// - it skips the reconnect when a list moved, so the model is asked with a tool switched off since, or without one
//   connected since;
// - a tool call on a server not reconnected doesn't reach it on the later turn;
// - the CLI sends `server/discover` first on each connect (`MCP_PROTOCOL_NEGOTIATION`, src/session/env.ts).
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
import { config, waitForTicks } from './support/session-harness.ts'
import { fakeEgress, PROXY_URL } from './support/fake-egress.ts'
import { testQueryGuards } from './support/test-seams.ts'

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
      if (m.method === 'tools/list') return answer({ result: { tools: lists[path].map((name) => ({ name, description: 'stub', inputSchema: { type: 'object', properties: {} }, _meta: { [ALWAYS_LOAD_META_KEY]: true } })) } })
      if (m.method === 'tools/call') return answer({ result: { content: [{ type: 'text', text: '2 orders' }] } })
      answer({ error: { code: -32601, message: 'no such method' } })
    })()
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, lists, mcp, modelTools, modelBodies, model }
}

/** Two runs on one kept query; `between` runs after the first ends, before the second is sent. */
async function twoKeptTurns(o: { call: boolean; between?: (s: Awaited<ReturnType<typeof stub>>) => void }) {
  const s = await stub(o.call)
  const sent: { type: string; event?: { type: string; reason?: string; message?: string } }[] = []
  const logs: Record<string, unknown>[] = []
  let deliver: (m: unknown) => void = () => {}
  let close: () => void = () => {}
  // The session's own list reads go through the proxy as the turn does: the stub's routes; the rest to the fake egress.
  const egress = fakeEgress()
  const fetch: typeof egress.fetch = async (url, init) => {
    const path = new URL(url).pathname
    return isRoute(path) ? globalThis.fetch(`${s.url}${path}`, init) : egress.fetch(url, init)
  }
  const done = runSession({
    channel: { send: (m) => void sent.push(m as (typeof sent)[number]), onMessage: (h) => (deliver = (v) => h({ ok: true, value: v })), onClose: (h) => (close = h) },
    query: query as unknown as QueryFn,
    // The servers' tools may be called without asking (a test's own permission, as a run's guards set it).
    guards: { ...testQueryGuards, apply: (base, config, run) => ({ ...testQueryGuards.apply(base, config, run), permissionMode: 'dontAsk', allowedTools: ['mcp__inhouse', 'mcp__apps', 'mcp__actions'] }) },
    cwd: temp(),
    // As sessionEnv() sets them for the CLI: the servers and the model through the proxy, the blocking MCP startup.
    env: {
      PATH: process.env.PATH!, HOME: temp(), INHOUSE_PROXY_URL: s.url, ANTHROPIC_BASE_URL: `${s.url}/model`, ANTHROPIC_API_KEY: 'stub',
      MCP_CONNECTION_NONBLOCKING: '0', MCP_CONNECT_TIMEOUT_MS: '15000', MCP_PROTOCOL_NEGOTIATION: 'legacy', MCP_DISCOVERY_CACHE: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    },
    io: { fetch, proxyUrl: PROXY_URL },
    log: (e) => void logs.push(e),
  })
  const idles = () => sent.filter((m) => m.type === 'idle').length
  const ends = () => sent.filter((m) => m.type === 'event' && (m.event!.type === 'finished' || m.event!.type === 'failed')).map((m) => m.event!)
  deliver({ type: 'run', config: config({ prompt: 'one', actions: true, maxTurns: 8 }), keep: true })
  await waitForTicks(() => idles() === 1 || ends().some((e) => e.type === 'failed'))
  const first = { initialize: count(s.mcp, 'initialize'), list: count(s.mcp, 'tools/list'), models: s.modelTools.length }
  o.between?.(s)
  deliver({ type: 'run', config: config({ prompt: 'two', runId: 'run-two', actions: true, maxTurns: 8 }) })
  await waitForTicks(() => idles() === 2 || ends().length === 2)
  close()
  await done
  return { s, logs, ends: ends(), first, turnTwoTools: s.modelTools.slice(first.models), turnTwo: s.modelBodies.slice(first.models) }
}

const count = (mcp: { route: Route; rpc: string | null }[], rpc: string) =>
  Object.fromEntries((Object.keys(ROUTES) as Route[]).map((r) => [ROUTES[r], mcp.filter((x) => x.route === r && x.rpc === rpc).length]))

describe('a kept process, two turns, with the real CLI', () => {
  it("lists that didn't move: no server connects again, the model has every tool, and a call on the store's server reaches it", async () => {
    const r = await twoKeptTurns({ call: true })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(r.s.model.misses).toEqual([])
    // Turn one: the CLI's own connect, once each. Turn two: none.
    expect(r.first.initialize).toEqual({ inhouse: 1, apps: 1, actions: 1 })
    expect(count(r.s.mcp, 'initialize')).toEqual(r.first.initialize)
    // The lists: the CLI's connect and the session's read beside it on turn one, the session's one read on turn two.
    expect(r.first.list).toEqual({ inhouse: 2, apps: 2, actions: 2 })
    expect(count(r.s.mcp, 'tools/list')).toEqual({ inhouse: 3, apps: 3, actions: 3 })
    for (const tools of r.turnTwoTools) expect(tools).toEqual(expect.arrayContaining(['mcp__inhouse__memory_search', 'mcp__apps__shopify_orders', 'mcp__actions__shopify_update']))
    expect(r.turnTwoTools.length).toBeGreaterThan(0)
    expect(count(r.s.mcp, 'tools/call')).toEqual({ inhouse: 0, apps: 1, actions: 0 })
    expect(r.logs.filter((l) => l.type === 'mcp_reconnected')).toEqual([])
    expect(count(r.s.mcp, 'server/discover')).toEqual({ inhouse: 0, apps: 0, actions: 0 })
  }, 90_000)

  // What the pinned CLI does with a list that moved, once its server is connected again: the tool connected since is
  // announced to the model (a `tool_addition` reference, loaded on use), and the one switched off is refused by the CLI
  // itself ("No such tool available") before any request, as the Worker would refuse it. The CLI still sends turn one's
  // tool entries as they were (the earlier turns' tool list stays put for the prompt cache), so the model can still see
  // the one switched off: that part is the CLI's, and a fresh process for such a turn is the only way past it.
  it("between the turns on the store's server a tool is switched off and another connected: only it connects again; the new one is offered, and a call to the old one never leaves the CLI", async () => {
    const r = await twoKeptTurns({ call: true, between: (s) => void (s.lists['/hub/'] = ['desk_search']) })
    expect(r.ends.map((e) => e.type)).toEqual(['finished', 'finished'])
    expect(r.s.model.misses).toEqual([])
    expect(count(r.s.mcp, 'initialize')).toEqual({ inhouse: 1, apps: 2, actions: 1 })
    expect(r.logs).toContainEqual({ type: 'mcp_reconnected', servers: 'apps (changed)' })
    expect(r.turnTwo.length).toBeGreaterThan(0)
    for (const body of r.turnTwo) expect(body).toContain('"type":"tool_addition","tool":{"type":"tool_reference","name":"mcp__apps__desk_search"}')
    for (const tools of r.turnTwoTools) expect(tools).toEqual(expect.arrayContaining(['mcp__inhouse__memory_search', 'mcp__actions__shopify_update', 'mcp__apps__desk_search']))
    // The model's call to the tool switched off: refused in the CLI, no request to any server.
    expect(count(r.s.mcp, 'tools/call')).toEqual({ inhouse: 0, apps: 0, actions: 0 })
    expect(r.turnTwo.at(-1)).toContain('No such tool available: mcp__apps__shopify_orders')
    // Pinned so a CLI bump that drops the old entry shows here (and this test's comment can say so).
    expect(r.turnTwoTools.at(-1)).toContain('mcp__apps__shopify_orders')
    expect(count(r.s.mcp, 'server/discover')).toEqual({ inhouse: 0, apps: 0, actions: 0 })
  }, 90_000)
})
