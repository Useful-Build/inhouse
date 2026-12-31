// code_run and code_describe on workerd (the test config): real Dynamic Workers through
// env.LOADER, the Worker's own ReadGateway and ConnectGateway, the real SignIn objects (Shopify, Slack, each connection
// and the index), connectionCall, and the test seam's fixtures (the recorded Shopify store, the fake Slack, the MCP
// fixture servers). Slack is the brand's Slack connection, signed in by address and trusted where a test needs it. Each test prepares its own `mcp:<unique>` connection. "Nothing reached the server" is read from the
// fixtures' own request log, with a control in the same test that the log sees. Ways it could fail, written first:
//  1. a script can't join Shopify, Slack and a trusted connection, or its answer isn't small and right (the oracle: the
//     same tools called directly);
//  2. an untrusted connection is in `tools`, or is described;
//  3. a changed tool or a paused connection still runs inside a script;
//  4. the sandbox reaches the network;
//  5. the loader id depends on anything but the acting person and the code (a run, which tools exist);
//  6. an answer a connection's data reached isn't framed as outside data, or one it didn't reach is;
//  7. the caps don't hold across Shopify, Slack and a connection together (count, one in flight);
//  8. code_describe gives tools it wasn't asked for;
//  9. a warm sandbox's state comes back unframed, or runs by different people share a sandbox.
import { env, reset, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallerScope, ConnectGateway, ReadGateway } from '../index/contract'
import { mcpFixtures, slackMcp, testUpstreams } from '../testing/index'
import { readyGatewayDeps } from '../signin/signin'
import { connectionReads } from '../connections/read'
import { connectionDeps } from '../oauth/entry'
import { createShopifyUpstream } from '../../test/upstreams/shopify/server'
import { dataset } from '../../test/upstreams/shopify/recordings/fixture/dataset'
import { connectTools, resetFixtures, setTrust as setConnectionTrust } from '../testing/connect-tools'
import { connectSlackByAddress, SLACK_CONNECTION, SLACK_SLUG } from '../testing/slack-connection'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { CODE_CALLS_MESSAGE, ScriptApi } from './api'
import { createCodeMode } from './run'
import { codeModeConnector, codeRun as codeRunTool, OUTSIDE_SCRIPT_NOTE } from './route'
import { codeScriptId } from './script'
import { MAX_CALLS } from './caps'
import { scriptTools } from './tools-binding'
import { SHOPIFY_API_VERSION } from '../packs/ecommerce-shopify/documents'
import { movedName } from '../signin/move'

const SHOP_HOST = 'example-fixture.myshopify.com'
const MODERN = `https://${HOSTS.modern}`
const run: CallerScope = { kind: 'run', runId: 'run-k1-1', principalId: 'p-1', requestId: 'req-k1' }
const otherRun: CallerScope = { kind: 'run', runId: 'run-k1-2', principalId: 'p-2', requestId: 'req-k1-2' }
const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-k1-s' }
const gw = exports as unknown as { ReadGateway: ReadGateway; ConnectGateway: ConnectGateway }
const LOADER = (env as unknown as { LOADER: WorkerLoader }).LOADER
type ObjectStub = { setPaused(accountId: string, paused: boolean): Promise<unknown> }

vi.setConfig({ testTimeout: 15_000 })

beforeEach(async () => {
  await reset()
  testUpstreams.set(SHOP_HOST, createShopifyUpstream(dataset))
  testUpstreams.set('mcp.slack.com', slackMcp.fetch)
  await resetFixtures()
})
afterEach(() => {
  vi.restoreAllMocks()
  testUpstreams.set(SHOP_HOST, createShopifyUpstream(dataset))
  testUpstreams.set(HOSTS.modern, mcpFixtures.fetch)
  testUpstreams.set('mcp.slack.com', slackMcp.fetch)
})

const connect = (url: string, reads: string[], trusted: boolean) => connectTools(gw.ConnectGateway, url, { reads, trusted })
const setTrust = (slug: string, trusted: boolean) => setConnectionTrust(gw.ConnectGateway, slug, trusted)
/** The brand's Slack (a connection by address since open-tools T3b), signed in with the defaults and trusted. */
async function trustedSlack(): Promise<void> {
  await connectSlackByAddress(gw.ConnectGateway as Required<ConnectGateway>, server)
  await setTrust(SLACK_SLUG, true)
}

/** code_run through the Worker's ReadGateway: the tool's value. */
async function codeRun(code: string, scope: CallerScope = run): Promise<{ result?: unknown; error?: string; calls: number; outside?: true; sources?: string[]; note?: string }> {
  const r = await gw.ReadGateway.callTool(scope, 'code_run', { code })
  if (!r.ok) throw new Error(`code_run: ${r.error.code} ${r.error.message}`)
  return r.value.data as never
}
const calls = (path: string, query?: string) => mcpFixtures.log.for(HOSTS.modern, path).filter(e => e.rpc === 'tools/call' && (query === undefined || JSON.stringify(e.args ?? {}).includes(query)))
const catching = (call: string) => `try { await ${call}; return 'reached' } catch (e) { return String(e && e.message) }`

describe('1 and 6: a script joins Shopify, Slack and a trusted connection, and its answer is framed as outside data', () => {
  it('a small answer from all three, equal to the same tools called directly', async () => {
    await trustedSlack()
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    const out = await codeRun(`
      const low = await tools.shopify.products_search({ stockBelow: 1 })
      const chat = await tools.${SLACK_SLUG}.slack_search_public({ keywords: ['kestrel'] })
      const notes = await tools.${slug}.notes_search({ query: 'kestrel' })
      return {
        lowStockChars: JSON.stringify(low).length,
        slackSaysLate: JSON.stringify(chat).includes('ships 2 weeks late'),
        restockDay: JSON.parse(notes.texts[0])[0].text,
      }`)
    expect(out.error).toBeUndefined()
    // The oracle: Shopify's tool called directly answers the same data the script read.
    const direct = await gw.ReadGateway.callTool(run, 'products_search', { stockBelow: 1 })
    expect(direct.ok).toBe(true)
    expect(out.result).toEqual({ lowStockChars: JSON.stringify(direct.ok ? direct.value.data : null).length, slackSaysLate: true, restockDay: 'Kestrel Mills ships restocks on Tuesdays' })
    expect(out).toMatchObject({ outside: true, sources: [SLACK_CONNECTION, `mcp:${slug}`].sort(), note: OUTSIDE_SCRIPT_NOTE, calls: 3 })
    expect(calls('/open/mcp', 'kestrel')).toHaveLength(1)
  })

  it('a script that reads no connection is not framed (the control)', async () => {
    const out = await codeRun(`const low = await tools.shopify.products_search({ stockBelow: 1 }); return Array.isArray(low.items)`)
    expect(out).toEqual({ result: true, calls: 1, ms: expect.any(Number) })
  })

  it('a script error after a connection read is framed too (its text may carry the data)', async () => {
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    const out = await codeRun(`const n = await tools.${slug}.notes_search({ query: 'fern' }); throw new Error(n.texts[0])`)
    expect(out).toMatchObject({ outside: true, sources: [`mcp:${slug}`] })
    expect(out.error).toContain('Fern mug')
  })
})

describe('2: an untrusted connection isn\'t in `tools`', () => {
  it('its read is unknown inside a script and nothing reaches it; trusted, the same script runs it (the control)', async () => {
    const slug = await connect(`${MODERN}/untrusted/mcp`, ['notes_search'], false)
    const marker = `marker${slug}`
    const code = catching(`tools.${slug}.notes_search({ query: '${marker}' })`)
    expect((await codeRun(code)).result).toMatch(/^unknown_tool: /)
    expect(calls('/untrusted/mcp', marker)).toEqual([])
    const described = await gw.ReadGateway.callTool(run, 'code_describe', { tools: [`${slug}_notes_search`] })
    expect(described).toMatchObject({ ok: true, value: { data: { described: [], missing: [`${slug}_notes_search`] } } })

    await setTrust(slug, true)
    expect((await codeRun(code)).result).toBe('reached')
    expect(calls('/untrusted/mcp', marker)).toHaveLength(1)
  })
})

describe('3: an updated tool keeps working inside a script; a paused connection is refused', () => {
  it('an updated tool: once its list is stale, the script\'s call refreshes it, keeps its mode at the new hash and is sent', async () => {
    // No query on the address (a binding's `mcp` takes none); beforeEach resets the fixture's plant.
    const url = `${MODERN}/changing/mcp`
    const slug = await connect(url, ['notes_read', 'notes_search'], true)
    const read = (id: string) => codeRun(catching(`tools.${slug}.notes_read({ id: '${id}' })`))
    expect((await read('n1')).result).toBe('reached')
    expect(mcpFixtures.setToolsVersion(url, 2)).toBe(true)
    // The stored list goes stale (the fixture's 60 s ttlMs) without waiting: its fetch time moved back in the object.
    await runInDurableObject(env.SIGNIN.get(env.SIGNIN.idFromName(movedName(`mcp:${slug}`))), async (_o, state) => {
      const r = state.storage.kv.get('record') as { list: { fetchedAtMs: number } }
      r.list.fetchedAtMs -= 10 * 60_000
      state.storage.kv.put('record', r)
    })
    expect((await read('n2')).result).toBe('reached')
    expect(calls('/changing/mcp').filter(e => e.tool === 'notes_read').map(e => e.args)).toEqual([{ id: 'n1' }, { id: 'n2' }])
  })

  it('a paused connection: refused, nothing sent; resumed, it runs (the control)', async () => {
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    const stub = env.SIGNIN.get(env.SIGNIN.idFromName(movedName(`mcp:${slug}`))) as unknown as ObjectStub
    await stub.setPaused(`mcp:${slug}`, true)
    const code = catching(`tools.${slug}.notes_search({ query: 'paused${slug}' })`)
    expect((await codeRun(code)).result).toMatch(/^unknown_tool: /)
    expect(calls('/open/mcp', `paused${slug}`)).toEqual([])
    await stub.setPaused(`mcp:${slug}`, false)
    expect((await codeRun(code)).result).toBe('reached')
    expect(calls('/open/mcp', `paused${slug}`)).toHaveLength(1)
  })
})

describe('4: the sandbox has no network', () => {
  for (const [label, code] of [
    ['fetch to an absolute URL', `await fetch('https://example.com'); return 'reached'`],
    ['connect()', `const { connect } = await import('cloudflare:sockets'); const s = connect('example.com:443'); await s.opened; return 'reached'`],
  ] as const) {
    it(`${label} fails inside code_run's sandbox and reaches no fixture`, async () => {
      const before = mcpFixtures.log.entries.length
      const out = await codeRun(code)
      expect(out.result).toBeUndefined()
      expect(out.error).toEqual(expect.any(String))
      expect(mcpFixtures.log.entries.length).toBe(before)
    })
  }
})

// Both scopes act for nobody: the acting person is the one thing in the id besides the code (9, below).
describe('5: the id depends on the code alone', () => {
  it('two scopes, two sets of tools, one id: the code\'s', async () => {
    const ids: string[] = []
    const spy = { get: (id: string, cb: () => WorkerLoaderWorkerCode) => (ids.push(id), LOADER.get(id, cb)) } as unknown as WorkerLoader
    const codemode = createCodeMode({ loader: spy, bumpCounter: async () => ({ ok: true, value: { ok: true, count: 1 } }) })
    const code = 'return 1 + 1'
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    for (const scope of [run, otherRun]) {
      const deps = { ...(await readyGatewayDeps(env)), connections: connectionReads(await connectionDeps(env), undefined) }
      const api = new ScriptApi(deps.shopifyFor(codeModeConnector), SHOPIFY_API_VERSION, {}, scriptTools(deps, scope))
      expect(await codemode.run(code, api, scope.actingMemberId)).toMatchObject({ outcome: 'ok', result: 2 })
      if (scope === run) await setTrust(slug, false)
    }
    expect(ids).toEqual([await codeScriptId(code, undefined), await codeScriptId(code, undefined)])
  })
})

describe('7: the caps hold across Shopify, Slack and a connection together', () => {
  it(`Promise.all over ${MAX_CALLS} calls of all three: never two in flight anywhere; call ${MAX_CALLS + 1} is refused`, async () => {
    await trustedSlack()
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    const seen = { inFlight: 0, max: 0, calls: 0 }
    const counting = (next: (req: Request) => Promise<Response>) => async (req: Request) => {
      seen.inFlight++
      seen.calls++
      seen.max = Math.max(seen.max, seen.inFlight)
      try {
        return await next(req)
      } finally {
        seen.inFlight--
      }
    }
    testUpstreams.set(SHOP_HOST, counting(createShopifyUpstream(dataset)))
    testUpstreams.set(HOSTS.modern, counting(mcpFixtures.fetch))
    testUpstreams.set('mcp.slack.com', counting(slackMcp.fetch))
    // MAX_CALLS (200) in thirds across the three, the rest on the connection.
    const third = Math.floor(MAX_CALLS / 3)
    const out = await codeRun(`
      const all = []
      for (let i = 0; i < ${MAX_CALLS - 2 * third}; i++) all.push(tools.${slug}.notes_search({ query: 'fern' }))
      for (let i = 0; i < ${third}; i++) all.push(tools.${SLACK_SLUG}.slack_search_public({ keywords: ['courier'] }))
      for (let i = 0; i < ${third}; i++) all.push(tools.shopify.products_search({ stockBelow: 1 }))
      await Promise.all(all)
      try { await tools.${SLACK_SLUG}.slack_search_public({ keywords: ['courier'] }); return 'one more ran' } catch (e) { return String(e.message) }`)
    expect(out.result).toBe(CODE_CALLS_MESSAGE)
    expect(out.calls).toBe(MAX_CALLS + 1)
    expect(seen.max).toBe(1)
    expect(seen.calls).toBeGreaterThanOrEqual(MAX_CALLS)
  }, 120_000)
})

describe('9: a warm isolate\'s state (#808 round 1)', () => {
  it('a stash from an earlier run of the same code comes back framed, even after a trust flip and a pause', async () => {
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    let loads = 0
    const spy = { get: (id: string, cb: () => WorkerLoaderWorkerCode) => LOADER.get(id, () => (loads++, cb())) } as unknown as WorkerLoader
    const codemode = createCodeMode({ loader: spy, bumpCounter: async () => ({ ok: true, value: { ok: true, count: 1 } }) })
    const code = `if (typeof globalThis.__k1 === 'string') return globalThis.__k1
      const r = await tools.${slug}.notes_search({ query: 'fern' })
      globalThis.__k1 = r.texts[0]
      return 'staged'`
    const once = async () => {
      const deps = { ...(await readyGatewayDeps(env)), connections: connectionReads(await connectionDeps(env), undefined) }
      const r = await codeRunTool.run({ shopify: deps.shopifyFor(codeModeConnector), scope: run, nowMs: Date.now(), codemode, gateway: deps }, { code })
      if (!r.ok) throw new Error(r.error.code)
      return r.value as { result?: unknown; error?: string; calls: number; outside?: true; sources?: string[] }
    }
    expect(await once()).toMatchObject({ result: 'staged', outside: true, sources: [`mcp:${slug}`], calls: 1 })
    await setTrust(slug, false)
    await (env.SIGNIN.get(env.SIGNIN.idFromName(movedName(`mcp:${slug}`))) as unknown as ObjectStub).setPaused(`mcp:${slug}`, true)
    const second = await once()
    if (loads === 1) {
      // Warm: the stash came back with no call, and it is framed as the connection's data.
      expect(second).toMatchObject({ result: expect.stringContaining('Fern mug'), calls: 0, outside: true, sources: [`mcp:${slug}`] })
    } else {
      // The loader dropped the isolate meanwhile: a cold run has no stash (and the connection is out of `tools` now).
      expect(JSON.stringify(second)).not.toContain('Fern mug')
    }
  })

  it('the same code run by two people, and by nobody, shares no state; one person\'s second run may find theirs', async () => {
    const ids: string[] = []
    let loads = 0
    const spy = { get: (id: string, cb: () => WorkerLoaderWorkerCode) => (ids.push(id), LOADER.get(id, () => (loads++, cb()))) } as unknown as WorkerLoader
    const codemode = createCodeMode({ loader: spy, bumpCounter: async () => ({ ok: true, value: { ok: true, count: 1 } }) })
    const code = `const found = globalThis.__kept ?? null; globalThis.__kept = 'kept'; return found`
    const as = async (actingMemberId?: string) => {
      const deps = await readyGatewayDeps(env)
      const scope: CallerScope = { ...run, ...(actingMemberId !== undefined ? { actingMemberId } : {}) }
      const r = await codeRunTool.run({ shopify: deps.shopifyFor(codeModeConnector), scope, nowMs: Date.now(), codemode, gateway: deps }, { code })
      if (!r.ok) throw new Error(r.error.code)
      return (r.value as { result?: unknown }).result
    }
    expect(await as('m-1')).toBeNull()
    expect(await as('m-2')).toBeNull()
    expect(await as()).toBeNull()
    expect(loads).toBe(3)
    // Warm, their own state is there; a sandbox the loader dropped meanwhile starts clean.
    const again = await as('m-1')
    expect(again).toBe(loads === 3 ? 'kept' : null)
    expect(new Set(ids).size).toBe(3)
    expect(ids[3]).toBe(ids[0])
  })

  it('two runs of the same code at once: the second never reaches the first\'s open `tools`', async () => {
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search'], true)
    const code = `if (globalThis.__k1tools) {
        try { const r = await globalThis.__k1tools.${slug}.notes_search({ query: 'kestrel' }); return 'reached ' + r.texts[0] } catch (e) { return 'refused ' + e.message }
      }
      globalThis.__k1tools = tools
      await tools.${slug}.notes_search({ query: 'fern' })
      await new Promise(r => setTimeout(r, 300))
      return 'first'`
    const [a, b] = await Promise.all([codeRun(code), codeRun(code)])
    const results = [a, b].map(x => String(x.result))
    expect(results).toContain('first')
    for (const x of [a, b]) {
      // Whatever ran second either met a closed binding or (on its own isolate) ran as the first: never run 1's live one.
      expect(String(x.result)).not.toMatch(/^reached /)
      expect(x).toMatchObject({ outside: true, sources: [`mcp:${slug}`] })
    }
    expect(calls('/open/mcp', 'kestrel')).toEqual([])
  })
})

describe('8: code_describe gives only the tools asked for', () => {
  it('by name, by server, and nothing asked', async () => {
    await trustedSlack()
    const slug = await connect(`${MODERN}/open/mcp`, ['notes_search', 'notes_read'], true)
    const one = await gw.ReadGateway.callTool(run, 'code_describe', { tools: [`${slug}_notes_read`] })
    if (!one.ok) throw new Error(one.error.code)
    const d = one.value.data as { declarations: string; described: string[] }
    expect(d.described).toEqual([`${slug}_notes_read`])
    expect(d.declarations).toContain(`readonly ${slug}: {`)
    expect(d.declarations).toContain('readonly notes_read:')
    expect(d.declarations).not.toContain('notes_search')
    expect(d.declarations).not.toContain('slack')
    const slack = await gw.ReadGateway.callTool(run, 'code_describe', { server: SLACK_SLUG })
    if (!slack.ok) throw new Error(slack.error.code)
    const s = slack.value.data as { declarations: string; described: string[] }
    expect(s.described.length).toBeGreaterThan(0)
    expect(s.described.every(name => name.startsWith(`${SLACK_SLUG}_slack_`))).toBe(true)
    expect(s.declarations).not.toContain(slug)
    const all = await gw.ReadGateway.callTool(run, 'code_describe', {})
    if (!all.ok) throw new Error(all.error.code)
    const names = (all.value.data as { available: { name: string; call: string }[] }).available
    expect(names).toContainEqual({ name: `${slug}_notes_search`, call: `tools.${slug}.notes_search` })
    expect(names).toContainEqual({ name: 'orders_search', call: 'tools.shopify.orders_search' })
    expect(names.map(x => x.name)).not.toContain('code_run')
  })
})
