// The ReadGateway's ready list and call with tools connected by address, over a fake
// `ConnectionReads` (connections/read.test.ts runs the real one against the fixtures). Ways it could go wrong, written
// first:
//  - a compiled tool listed without `trust: 'own'` (the egress would then run the leak guard on Shopify) or a
//    connection's tool listed as `own` (the leak guard skipped);
//  - the per-call lookup of a compiled name reading connections, or a connection name reading every connection;
//  - a connection's tool that takes a compiled tool's name shadowing it (one name, two tools);
//  - a connection's oversize answer or its own error text reaching the egress;
//  - with no connections, anything changing for the compiled tools.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { CallerScope } from '../index/contract'
import {
  buildRegistry, callReadyTool, CONNECTION_TOO_LARGE, listReadyTools, MAX_RESULT_BYTES, toolNameForLog,
  type ConnectionReadAnswer, type ConnectionReads, type ConnectionReadTool, type ConnectorModule, type ReadyGatewayDeps,
} from './registry'

const scope: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-1' }
const shopify: ConnectorModule = {
  id: 'shopify', accountId: 'shopify:store', apiVersion: '2026-10',
  scopes: { read: ['read_orders', 'read_returns'], required: ['read_returns'] },
  tools: [{ name: 'orders_list', description: 'Lists orders.', mode: 'read', input: z.strictObject({ limit: z.number().int().max(50) }), run: async (_c, input) => ({ ok: true, value: { echoed: input } }) }],
}

const tool = (name: string, over: Partial<ConnectionReadTool> = {}): ConnectionReadTool => ({ name, accountId: `mcp:${name.split('_')[0]}`, trusted: false, description: `${name} text`, inputSchema: { type: 'object' }, ...over })

/** A fake connections half: what it lists, what each call answers, and every list and call it was asked. */
function fakeConnections(listed: ConnectionReadTool[], answer: (name: string) => Awaited<ReturnType<ConnectionReads['call']>> = () => ({ ok: true, value: { texts: ['hi'], dropped: 0 } })) {
  const asked: { list: (string | undefined)[]; call: { name: string; args: unknown }[] } = { list: [], call: [] }
  const reads: ConnectionReads = {
    list: async name => {
      asked.list.push(name)
      return name === undefined ? listed : listed.filter(t => t.name === name)
    },
    call: async (name, args) => {
      asked.call.push({ name, args })
      return answer(name)
    },
  }
  return { reads, asked }
}

const deps = (connections?: ConnectionReads): ReadyGatewayDeps => ({
  registry: buildRegistry([shopify]),
  isConfigured: () => true,
  shopifyFor: () => ({ graphql: async () => ({ ok: true, value: { data: null } }) }),
  nowMs: () => 0,
  isReady: async () => ({ ready: true }),
  ...(connections ? { connections } : {}),
})

describe('the name a call logs', () => {
  it('is a compiled tool\'s, or one a connection\'s record held; any other is `unknown`', () => {
    const registry = buildRegistry([shopify])
    expect(toolNameForLog(registry, 'orders_list')).toBe('orders_list')
    expect(toolNameForLog(registry, 'notes_search', true)).toBe('notes_search')
    expect(toolNameForLog(registry, 'notes_search')).toBe('unknown')
  })
})

describe('the ready list with connections', () => {
  it('a compiled tool is `own` with its account as source; a connection\'s carries the hub\'s trust and its account', async () => {
    const { reads } = fakeConnections([tool('notes_search'), tool('crm_find', { trusted: true })])
    expect(await listReadyTools(deps(reads))).toEqual([
      { name: 'orders_list', connector: 'shopify', description: 'Lists orders.', inputSchema: expect.any(Object), source: 'shopify:store', trust: 'own' },
      { name: 'notes_search', connector: 'mcp:notes', description: 'notes_search text', inputSchema: { type: 'object' }, source: 'mcp:notes', trust: 'untrusted' },
      { name: 'crm_find', connector: 'mcp:crm', description: 'crm_find text', inputSchema: { type: 'object' }, source: 'mcp:crm', trust: 'trusted' },
    ])
  })

  it('with no connections half (or none listed), the compiled list is exactly as before plus `source` and `trust`', async () => {
    const without = await listReadyTools(deps())
    expect(await listReadyTools(deps(fakeConnections([]).reads))).toEqual(without)
    expect(without.map(t => t.name)).toEqual(['orders_list'])
  })

  it('a name asks only its own side: a compiled name never reads connections, a connection name only its own', async () => {
    const { reads, asked } = fakeConnections([tool('notes_search'), tool('crm_find')])
    expect((await listReadyTools(deps(reads), { name: 'orders_list' })).map(t => t.name)).toEqual(['orders_list'])
    expect(asked.list).toEqual([])
    expect((await listReadyTools(deps(reads), { name: 'crm_find' })).map(t => t.name)).toEqual(['crm_find'])
    expect(asked.list).toEqual(['crm_find'])
  })

  it('a connection tool whose name a compiled tool holds is never listed, and the call runs the compiled one', async () => {
    const { reads, asked } = fakeConnections([tool('orders_list', { accountId: 'mcp:orders' }), tool('notes_search')])
    expect((await listReadyTools(deps(reads))).filter(t => t.name === 'orders_list')).toEqual([expect.objectContaining({ trust: 'own', source: 'shopify:store' })])
    expect(await callReadyTool(deps(reads), scope, 'orders_list', { limit: 1 })).toEqual({ ok: true, value: { data: { echoed: { limit: 1 } } } })
    expect(asked.call).toEqual([])
  })
})

describe('a connection call through the ready gateway', () => {
  it('runs inside its connection (the arguments as given) and answers its shape as data', async () => {
    const { reads, asked } = fakeConnections([tool('notes_search')])
    expect(await callReadyTool(deps(reads), scope, 'notes_search', { query: 'fern' })).toEqual({ ok: true, value: { data: { texts: ['hi'], dropped: 0 } } })
    expect(asked.call).toEqual([{ name: 'notes_search', args: { query: 'fern' } }])
  })

  it('arguments that aren\'t an object are refused before the connection is asked', async () => {
    const { reads, asked } = fakeConnections([tool('notes_search')])
    for (const args of [null, [1], 'x', 3]) expect(await callReadyTool(deps(reads), scope, 'notes_search', args)).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(asked.call).toEqual([])
  })

  it('its refusal is rebuilt from the code alone (our name, never its own text); an unknown code is internal', async () => {
    const { reads } = fakeConnections([], name => (name === 'notes_bad' ? { ok: false, error: { code: 'nope' as never, message: 'UPSTREAM TEXT' } } : { ok: false, error: { code: 'upstream_rejected', message: 'UPSTREAM TEXT', retryAfterMs: 5 } }))
    expect(await callReadyTool(deps(reads), scope, 'notes_search', {})).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: notes_search', retryAfterMs: 5 } })
    expect(await callReadyTool(deps(reads), scope, 'notes_bad', {})).toEqual({ ok: false, error: { code: 'internal', message: 'internal error: notes_bad' } })
  })

  it('an invalid_args refusal keeps the argument its object named for the same tool; any other text is our name alone', async () => {
    const answers: Record<string, string> = {
      notes_search: 'invalid arguments: notes_search; argument query',
      notes_other: 'invalid arguments: notes_search; argument query',
      notes_odd: 'invalid arguments: notes_odd; argument a b',
      notes_bare: 'UPSTREAM TEXT',
    }
    const { reads } = fakeConnections([], name => ({ ok: false, error: { code: 'invalid_args', message: answers[name]! } }))
    expect(await callReadyTool(deps(reads), scope, 'notes_search', {})).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: notes_search; argument query' } })
    for (const name of ['notes_other', 'notes_odd', 'notes_bare'])
      expect(await callReadyTool(deps(reads), scope, name, {}), name).toEqual({ ok: false, error: { code: 'invalid_args', message: `invalid arguments: ${name}` } })
  })

  it('the backstop: an answer still over the cap when it reaches the gateway (the object cuts first, read.ts) is refused with the fixed hint', async () => {
    const big: ConnectionReadAnswer = { texts: ['x'.repeat(MAX_RESULT_BYTES)], dropped: 0 }
    const { reads } = fakeConnections([], () => ({ ok: true, value: big }))
    expect(await callReadyTool(deps(reads), scope, 'notes_search', {})).toEqual({ ok: false, error: { code: 'result_too_large', message: `result too large: notes_search; ${CONNECTION_TOO_LARGE}` } })
  })

  it("an answer at the cap that names its files still answers: the media list rides beside it and isn't counted", async () => {
    const texts = ['x'.repeat(MAX_RESULT_BYTES - 64)]
    const media = { hosts: ['media-bucket.storage.example'], urls: Array.from({ length: 32 }, (_, i) => `https://media-bucket.storage.example/runs/7/${i}.png?X-Sig=${'s'.repeat(900)}`) }
    const { reads } = fakeConnections([], () => ({ ok: true, value: { texts, dropped: 0, media } }))
    expect(await callReadyTool(deps(reads), scope, 'notes_search', {})).toEqual({ ok: true, value: { data: { texts, dropped: 0, media } } })
    // The answer's own size is still held: the same list beside one over the cap is refused.
    const over = fakeConnections([], () => ({ ok: true, value: { texts: ['x'.repeat(MAX_RESULT_BYTES)], dropped: 0, media } }))
    expect(await callReadyTool(deps(over.reads), scope, 'notes_search', {})).toMatchObject({ ok: false, error: { code: 'result_too_large' } })
  })

  it('the cap is on the answer alone: one cut to the cap keeps its tool links and passes; over the cap it is refused with them too', async () => {
    const links = Array.from({ length: 64 }, (_, i) => `https://app.example.com/notes/${String(i).padStart(4, '0')}?sig=${'a'.repeat(1900)}`)
    const answer = (text: string): ConnectionReadAnswer => ({ texts: [text], dropped: 0 })
    const fits = 'x'.repeat(MAX_RESULT_BYTES - new TextEncoder().encode(JSON.stringify(answer(''))).byteLength)
    expect(new TextEncoder().encode(JSON.stringify(answer(fits))).byteLength).toBe(MAX_RESULT_BYTES)
    const { reads } = fakeConnections([], () => ({ ok: true, value: { ...answer(fits), links } }))
    expect(await callReadyTool(deps(reads), scope, 'notes_search', {})).toEqual({ ok: true, value: { data: { ...answer(fits), links } } })
    const over = fakeConnections([], () => ({ ok: true, value: { ...answer(`${fits}x`), links } }))
    expect(await callReadyTool(deps(over.reads), scope, 'notes_search', {})).toMatchObject({ ok: false, error: { code: 'result_too_large' } })
  })

  it('without a connections half, any other name is unknown_tool, as before', async () => {
    expect(await callReadyTool(deps(), scope, 'notes_search', {})).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
})

describe('a built-in tool switched off for the turn (`off`)', () => {
  // Code mode's shape: its own tool on Shopify's account, run without it while a trusted connection lists a read.
  const script: ConnectorModule = {
    ...shopify, orTrustedConnection: true,
    tools: [{ name: 'code_run', description: 'Runs a script.', mode: 'read', input: z.strictObject({}), run: async ctx => ctx.shopify.graphql('{ shop { name } }') }],
  }
  const offDeps = (connections?: ConnectionReads): ReadyGatewayDeps & { asked: string[] } => {
    const asked: string[] = []
    return { ...deps(connections), registry: buildRegistry([shopify, script]), isReady: async id => { asked.push(id); return { ready: true } }, off: new Set(['shopify:store']), asked }
  }

  it('isn\'t listed and a call is refused before its account is asked, as with no account; with it on, both as before', async () => {
    const d = offDeps()
    expect(await listReadyTools(d)).toEqual([])
    expect(await callReadyTool(d, scope, 'orders_list', { limit: 1 })).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: shopify' } })
    expect(d.asked).toEqual([])
    const on = { ...d, off: new Set(['mcp:notes']) }
    expect((await listReadyTools(on)).map(t => t.name)).toEqual(['orders_list', 'code_run'])
    expect(await callReadyTool(on, scope, 'orders_list', { limit: 1 })).toMatchObject({ ok: true })
  })

  it('code mode runs only beside a trusted connection, and its Shopify client is refused there', async () => {
    const { reads } = fakeConnections([tool('crm_find', { trusted: true })])
    const d = offDeps(reads)
    expect((await listReadyTools(d)).map(t => t.name)).toEqual(['code_run', 'crm_find'])
    expect(await callReadyTool(d, scope, 'code_run', {})).toEqual({ ok: false, error: { code: 'not_configured', message: 'connector not configured: code_run' } })
    expect(d.asked).toEqual([])
  })
})
