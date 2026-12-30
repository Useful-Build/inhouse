import { fc, test } from '@fast-check/vitest'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { connectors } from '../connectors/index'
import type { CallerScope } from '../index/contract'
import { err } from '../index/errors'
import {
  buildRegistry,
  callReadTool,
  callReadyTool,
  listReadTools,
  listReadyTools,
  MAX_RESULT_BYTES,
  refusedArgDetail,
  toolNameForLog,
  type ConnectionReads,
  type ConnectionReadTool,
  type ConnectorModule,
  type GatewayDeps,
  type Readiness,
  type ReadyGatewayDeps,
  type Registry,
  type ToolDef,
} from './registry'
import { FIXTURE_ACCOUNT, fixtureConnector } from './testing/fixture-connector'

const HUB = fileURLToPath(new URL('..', import.meta.url).href)
/** Where connector routes live, relative to app/hub. */
const ROUTE_GLOBS = ['packs/*/route.ts', 'codemode/route.ts', 'connectors/*/route.ts']

const scope: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-1' }

const tool = (over: Partial<ToolDef<any>> = {}): ToolDef<any> => ({
  name: 'orders_list',
  description: 'Lists orders.',
  mode: 'read',
  input: z.strictObject({ limit: z.number().int().max(50) }),
  run: async (_ctx, input) => ({ ok: true, value: { echoed: input } }),
  ...over,
})
const mod = (over: Partial<ConnectorModule> = {}): ConnectorModule => ({
  id: 'shopify',
  accountId: 'shopify:store',
  apiVersion: '2026-10',
  scopes: { read: ['read_orders', 'read_returns'], required: ['read_returns'] },
  tools: [tool()],
  ...over,
})

describe('buildRegistry startup rules', () => {
  // Each case differs from the valid mod() in one way only, and names the exact message its rule throws.
  const bad: [string, ConnectorModule[], string][] = [
    ['a name not resource_action', [mod({ tools: [tool({ name: 'orders' })] })], 'tool name "orders" isn\'t resource_action'],
    ['a camelCase name', [mod({ tools: [tool({ name: 'ordersList' })] })], 'tool name "ordersList" isn\'t resource_action'],
    ['a duplicate name across connectors', [mod(), mod()], 'duplicate tool name "orders_list"'],
    ['a write mode', [mod({ tools: [tool({ mode: 'write' as 'read' })] })], 'tool "orders_list" isn\'t mode read'],
    ['a non-strict object', [mod({ tools: [tool({ input: z.object({ limit: z.number() }) })] })], 'tool "orders_list" input isn\'t a strict z.object'],
    ['a loose object', [mod({ tools: [tool({ input: z.looseObject({ limit: z.number() }) })] })], 'tool "orders_list" input isn\'t a strict z.object'],
    ['a non-object input', [mod({ tools: [tool({ input: z.string() })] })], 'tool "orders_list" input isn\'t a strict z.object'],
    ['an input JSON Schema cannot express', [mod({ tools: [tool({ input: z.strictObject({ d: z.date() }) })] })], 'tool "orders_list" input can\'t convert to JSON Schema'],
    ['a description over 1,024 characters', [mod({ tools: [tool({ description: 'x'.repeat(1025) })] })], 'tool "orders_list" description must be 1 to 1024 characters'],
    ['an empty description', [mod({ tools: [tool({ description: '' })] })], 'tool "orders_list" description must be 1 to 1024 characters'],
    ['a bad connector id', [mod({ id: 'Shopify' })], 'bad connector id "Shopify"'],
    ['a bad account id', [mod({ accountId: 'shopify:Store!' })], 'bad account id in connector "shopify"'],
    ['a scope outside read_*', [mod({ scopes: { read: ['read_orders', 'read_returns', 'write_orders'], required: ['read_returns'] } })], 'scope "write_orders" in connector "shopify" isn\'t read_*'],
    ['required not within read', [mod({ scopes: { read: ['read_orders'], required: ['read_returns'] } })], 'required scope "read_returns" in connector "shopify" isn\'t in its read list'],
    ['shopify without read_returns required', [mod({ scopes: { read: ['read_orders', 'read_returns'], required: [] } })], 'the shopify connector must require read_returns'],
    [
      'two connectors disagreeing on one account’s scopes',
      [mod(), mod({ scopes: { read: ['read_products', 'read_returns'], required: ['read_returns'] } })],
      'connectors disagree on the scopes of account "shopify:store"',
    ],
  ]
  for (const [name, modules, message] of bad) {
    it(`throws on ${name}`, () => {
      expect(() => buildRegistry(modules)).toThrow(new Error(`hub registry: ${message}`))
    })
  }

  it('accepts a good module and converts its input to JSON Schema', () => {
    const r = buildRegistry([mod()])
    expect(r.tools.get('orders_list')!.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
    expect(() => buildRegistry([fixtureConnector])).not.toThrow()
    expect(() => buildRegistry([mod({ tools: [tool({ description: 'x'.repeat(1024) })] })])).not.toThrow()
  })
})

describe('registry completeness', () => {
  it('every connector route on disk is in connectors/index.ts', async () => {
    const listed = new Set<unknown>(connectors)
    const routes = globSync(ROUTE_GLOBS, { cwd: HUB })
    expect(routes).not.toEqual([])
    for (const path of routes) {
      const exports = (await import(/* @vite-ignore */ join(HUB, path))) as Record<string, unknown>
      const modules = Object.values(exports).filter(v => typeof v === 'object' && v !== null && 'tools' in v && 'accountId' in v)
      expect(modules.length, `${path} exports no connector module`).toBeGreaterThan(0)
      for (const m of modules) expect(listed.has(m), `${path} isn't listed in connectors/index.ts`).toBe(true)
    }
  })

  it('the connector list never takes in test code: no testing/ import and no fixture account', () => {
    const source = readFileSync(join(HUB, 'connectors/index.ts'), 'utf8')
    expect(source).not.toMatch(/from\s+['"][^'"]*\/testing\//)
    expect((connectors as readonly ConnectorModule[]).some(m => m.accountId === FIXTURE_ACCOUNT)).toBe(false)
  })
})

describe('the read gateway logic (property 9)', () => {
  const deps = (registry: Registry, configured = true, calls: string[] = []): GatewayDeps => ({
    registry,
    isConfigured: () => configured,
    shopifyFor: () => ({
      graphql: async document => {
        calls.push(document)
        return { ok: true, value: { data: null } }
      },
    }),
    nowMs: () => 0,
  })

  /** A registry that skipped buildRegistry's rules, as a later module with another mode could reach the gateway. */
  const withMode = (mode: string): Registry => {
    const base = buildRegistry([mod({ tools: [tool({ run: async ctx => ctx.shopify.graphql('{ a }') })] })])
    const t = base.tools.get('orders_list')!
    return { ...base, tools: new Map([['orders_write', { ...t, name: 'orders_write', mode }], ['orders_list', t]]) }
  }

  test.prop([fc.string({ minLength: 1, maxLength: 10 }).filter(m => m !== 'read')])(
    'listTools never shows and callTool never runs a tool that is not read',
    async mode => {
      const calls: string[] = []
      const registry = withMode(mode)
      expect(listReadTools(deps(registry, true, calls)).map(t => t.name)).toEqual(['orders_list'])
      const r = await callReadTool(deps(registry, true, calls), scope, 'orders_write', { limit: 1 })
      expect(r).toEqual({ ok: false, error: { code: 'write_refused', message: 'writes are refused: orders_write' } })
      expect(calls).toEqual([])
    },
  )

  it('unknown tool, bad args and an unconfigured connector', async () => {
    const registry = buildRegistry([mod()])
    const unknown = await callReadTool(deps(registry), scope, 'orders_lost', {})
    expect(!unknown.ok && unknown.error.code).toBe('unknown_tool')
    const badArgs = await callReadTool(deps(registry), scope, 'orders_list', { limit: 500 })
    expect(!badArgs.ok && badArgs.error.code).toBe('invalid_args')
    const extra = await callReadTool(deps(registry), scope, 'orders_list', { limit: 1, more: true })
    expect(!extra.ok && extra.error.code).toBe('invalid_args')
    expect(listReadTools(deps(registry, false))).toEqual([])
    const nc = await callReadTool(deps(registry, false), scope, 'orders_list', { limit: 1 })
    expect(!nc.ok && nc.error.code).toBe('not_configured')
  })

  test.prop([fc.integer({ min: 0, max: 2 * MAX_RESULT_BYTES })])('a compiled tool\'s result over MAX_RESULT_BYTES is result_too_large, never truncated', async size => {
    const registry = buildRegistry([mod({ tools: [tool({ run: async () => ({ ok: true, value: 'é'.repeat(size) }) })] })])
    const r = await callReadTool(deps(registry), scope, 'orders_list', { limit: 1 })
    const bytes = new TextEncoder().encode(JSON.stringify('é'.repeat(size))).byteLength
    if (bytes > MAX_RESULT_BYTES) expect(!r.ok && r.error.code).toBe('result_too_large')
    else expect(r).toEqual({ ok: true, value: { data: 'é'.repeat(size) } })
  })

  it("a tool's own error is rebuilt from its code: upstream text never passes, retryAfterMs does", async () => {
    const leak = 'raw upstream body: {"errors":"Invalid API key shpat_0123"}'
    const failing = (error: unknown) => buildRegistry([mod({ tools: [tool({ run: async () => ({ ok: false, error }) as never })] })])
    const r = await callReadTool(deps(failing({ code: 'rate_limited', message: leak, retryAfterMs: 1500 })), scope, 'orders_list', { limit: 1 })
    expect(r).toEqual(err('rate_limited', 'orders_list', 1500))
    const bogus = await callReadTool(deps(failing({ code: leak, message: leak, retryAfterMs: -1 })), scope, 'orders_list', { limit: 1 })
    expect(bogus).toEqual(err('internal', 'orders_list'))
    expect(JSON.stringify([r, bogus])).not.toContain('shpat_')
  })

  it('a log line names a registered tool, else a fixed unknown', () => {
    const registry = buildRegistry([mod()])
    expect(toolNameForLog(registry, 'orders_list')).toBe('orders_list')
    expect(toolNameForLog(registry, 'orders_lost')).toBe('unknown')
    expect(toolNameForLog(registry, 'secret_token_value')).toBe('unknown')
  })

  it('lists the tool with its connector and JSON Schema', () => {
    const [info] = listReadTools(deps(buildRegistry([mod()])))
    expect(info).toMatchObject({ name: 'orders_list', connector: 'shopify', description: 'Lists orders.' })
    expect(info!.inputSchema).toMatchObject({ type: 'object' })
  })
})

describe('a tool described by an optional scope', () => {
  const scopes = { read: ['read_orders', 'read_returns', 'read_all_orders'], required: ['read_orders', 'read_returns'] }
  const withScope = { scope: 'read_all_orders', description: 'Lists every order.' }

  it('is refused at startup unless its connector reads the scope without requiring it, and the text fits', () => {
    expect(() => buildRegistry([mod({ scopes, tools: [tool({ withScope })] })])).not.toThrow()
    for (const bad of [{ ...withScope, scope: 'read_products' }, { ...withScope, scope: 'read_orders' }, { ...withScope, description: '' }, { ...withScope, description: 'x'.repeat(1025) }])
      expect(() => buildRegistry([mod({ scopes, tools: [tool({ withScope: bad })] })]), JSON.stringify(bad).slice(0, 80)).toThrow(/orders_list/)
  })

  it('an account switched off for the turn is not asked for its scopes', async () => {
    const asked: string[] = []
    const base = {
      registry: buildRegistry([mod({ scopes, tools: [tool({ withScope })] })]), isConfigured: () => true, shopifyFor: () => ({ graphql: async () => err('internal') }), nowMs: () => 0,
      isReady: async (): Promise<Readiness> => ({ ready: true }), grantedScopes: async (id: string) => { asked.push(id); return ['read_all_orders'] },
    }
    expect(await listReadyTools({ ...base, off: new Set(['shopify:store']) })).toEqual([])
    expect(asked).toEqual([])
    expect((await listReadyTools(base)).map(t => t.description)).toEqual(['Lists every order.'])
  })
})

describe('refusedArgDetail: a connection read\'s refusal keeps our name and an argument\'s name only', () => {
  it('keeps `<name>; argument <key>` for the same name; anything else is the name alone', () => {
    expect(refusedArgDetail('team_slack_read', 'invalid arguments: team_slack_read; argument channel_id')).toBe('team_slack_read; argument channel_id')
    for (const m of ['invalid arguments: other_slack_read; argument channel_id', 'invalid arguments: team_slack_read; argument a b', 'invalid arguments: team_slack_read', 'invalid arguments: destination_address', undefined, 42])
      expect(refusedArgDetail('team_slack_read', m), String(m)).toBe('team_slack_read')
  })
})

describe('code mode\'s check reads the connections once, beside readiness', () => {
  // Code mode's shape: its tool on Shopify's account, run without it while a trusted connection lists a read tool.
  const codeRun = tool({ name: 'code_run', input: z.strictObject({}), run: async ctx => ctx.shopify.graphql('{ shop { name } }') })
  const codeMode = mod({ tools: [codeRun], orTrustedConnection: true })
  const trusted: ConnectionReadTool = { name: 'crm_find', accountId: 'mcp:crm', trusted: true, description: 'Finds.', inputSchema: { type: 'object' } }
  const untrusted: ConnectionReadTool = { ...trusted, name: 'notes_search', accountId: 'mcp:notes', trusted: false }
  type Shop = 'unconfigured' | 'paused' | 'ready'
  /** A brand: Shopify's state and its connections, counting every object it is asked of (readiness and each list). */
  function brand(shop: Shop, listed: ConnectionReadTool[], gate?: Promise<void>) {
    const asked = { ready: 0, list: [] as (string | undefined)[] }
    const connections: ConnectionReads = {
      list: async name => {
        asked.list.push(name)
        return name === undefined ? listed : listed.filter(t => t.name === name)
      },
      call: async () => ({ ok: true, value: { texts: [], dropped: 0 } }),
    }
    const deps: ReadyGatewayDeps = {
      registry: buildRegistry([mod(), codeMode]),
      isConfigured: () => shop !== 'unconfigured',
      shopifyFor: () => ({ graphql: async () => ({ ok: true, value: { data: { shop: 'live' } } }) }),
      nowMs: () => 0,
      isReady: async (): Promise<Readiness> => {
        asked.ready++
        await gate
        return shop === 'ready' ? { ready: true } : { ready: false, code: 'paused' }
      },
      connections,
    }
    return { deps, asked }
  }

  it('without Shopify set up: one connections read per check, and readiness never asked', async () => {
    const listCheck = brand('unconfigured', [trusted])
    expect((await listReadyTools(listCheck.deps, { name: 'code_run' })).map(t => t.name)).toEqual(['code_run'])
    expect(listCheck.asked).toEqual({ ready: 0, list: [undefined] })
    const call = brand('unconfigured', [trusted])
    expect(await callReadyTool(call.deps, scope, 'code_run', {})).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: code_run' } })
    expect(call.asked).toEqual({ ready: 0, list: [undefined] })
  })

  it('with Shopify set up, the list is asked before readiness answers (not after it), and only once', async () => {
    let open!: () => void
    const gate = new Promise<void>(r => (open = r))
    const listCheck = brand('paused', [trusted], gate)
    const listed = listReadyTools(listCheck.deps, { name: 'code_run' })
    const call = brand('paused', [trusted], gate)
    const called = callReadyTool(call.deps, scope, 'code_run', {})
    const whole = brand('paused', [trusted], gate)
    const all = listReadyTools(whole.deps)
    await Promise.resolve()
    for (const b of [listCheck, call, whole]) expect(b.asked).toEqual({ ready: 1, list: [undefined] })
    open()
    expect((await listed).map(t => t.name)).toEqual(['code_run'])
    expect(await called).toEqual({ ok: false, error: { code: 'paused', message: 'connector paused: code_run' } })
    expect((await all).map(t => t.name)).toEqual(['code_run', 'crm_find'])
    for (const b of [listCheck, call, whole]) expect(b.asked).toEqual({ ready: 1, list: [undefined] })
  })

  // Every case answers as before the reads ran together: listed and run with a ready Shopify; else only beside a trusted
  // connection's read tool, and then Shopify's client refuses with Shopify's own code.
  const cases: [Shop, ConnectionReadTool[], boolean, unknown][] = [
    ['ready', [], true, { ok: true, value: { data: { data: { shop: 'live' } } } }],
    ['ready', [untrusted], true, { ok: true, value: { data: { data: { shop: 'live' } } } }],
    ['paused', [trusted], true, { ok: false, error: { code: 'paused', message: 'connector paused: code_run' } }],
    ['paused', [untrusted], false, { ok: false, error: { code: 'paused', message: 'connector paused: shopify' } }],
    ['paused', [], false, { ok: false, error: { code: 'paused', message: 'connector paused: shopify' } }],
    ['unconfigured', [trusted], true, { ok: false, error: { code: 'not_configured', message: 'connector not configured: code_run' } }],
    ['unconfigured', [untrusted], false, { ok: false, error: { code: 'not_configured', message: 'connector not configured: shopify' } }],
    ['unconfigured', [], false, { ok: false, error: { code: 'not_configured', message: 'connector not configured: shopify' } }],
  ]
  it.each(cases)('Shopify %s, connections %j: listed %s, and the call answers as before', async (shop, listed, shown, answer) => {
    expect((await listReadyTools(brand(shop, listed).deps, { name: 'code_run' })).some(t => t.name === 'code_run')).toBe(shown)
    expect(await callReadyTool(brand(shop, listed).deps, scope, 'code_run', {})).toEqual(answer)
  })
})
