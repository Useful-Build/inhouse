// The connect reads the turn cache keeps for a turn's `tools/list` (egress/hub.ts `keepConnect`), against a fake
// ReadGateway. Ways it can fail, written first:
//  1. a reconnect that reads no list (the hub failed, or no store is set up) leaves the list from before it, so the
//     turn's later lists answer what the hub listed before the reconnect;
//  2. one very large list, or many large ones, grow the isolate's heap past a fixed bound;
//  3. a list the hub says is short (a connection it couldn't read in time) is kept, so the turn's later lists and the
//     runner's baseline go without that connection's tools.
import { beforeEach, describe, expect, it } from 'vitest'
import type { ToolInfo } from '../../hub/index/contract.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { CONNECT_READ_MAX_BYTES, CONNECT_READS_KEEP_MAX, CONNECT_READS_MAX_BYTES, HUB_TURN_CACHE_MS, HubTurnCache, handleHub, resetKnownToolsForTests, type HubEgressLog, type HubRouteDeps } from './hub.ts'

beforeEach(() => resetKnownToolsForTests())

const GRANT: RunGrant = {
  turnId: 't_turn1', runId: 'r_run1', chatId: 'chat-a', memberId: 'm_alice', sessionId: '00000000-0000-4000-8000-00000000000a',
  model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000,
}
const tool = (name: string): ToolInfo => ({ name, connector: 'shopify', description: `${name}.`, inputSchema: { type: 'object' }, source: 'shopify', trust: 'own' })
const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }
const LIST = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
const rpc = (body: unknown) => new Request('http://egress.internal/hub/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('a reconnect that reads no list', () => {
  it.each([
    ['the binding throws', async (): Promise<unknown> => { throw new Error('hub down') }, 503],
    ['no store is set up', async (): Promise<unknown> => ({ ok: false, error: { code: 'not_configured', message: 'x' } }), 200],
  ])('(%s) forgets the turn\'s earlier read: the lists after it read the hub', async (_, failing, status) => {
    const logs: HubEgressLog[] = []
    let names = ['orders_search', 'products_get']
    let list = async (): Promise<unknown> => ({ ok: true, value: names.map(tool) })
    let reads = 0
    const deps: HubRouteDeps = {
      hub: { listTools: async () => (reads++, (await list()) as never), callTool: async () => ({ ok: true, value: { data: null } }) },
      now: () => 1_800_000_000_000, requestId: () => 'req-1', log: e => void logs.push(e), turnCache: new HubTurnCache(),
    }
    const send = async (body: unknown) => handleHub(rpc(body), GRANT, deps)
    const listed = async () => ((await (await send(LIST)).json()) as { result: { tools: { name: string }[] } }).result.tools.map(t => t.name)
    expect((await send(INIT)).status).toBe(200)
    expect(await listed()).toEqual(['orders_search', 'products_get'])
    const listing = list
    list = failing
    expect((await send(INIT)).status).toBe(status)
    list = listing
    names = ['orders_search']
    expect(await listed()).toEqual(['orders_search'])
    expect(logs.at(-1)).toMatchObject({ method: 'tools/list', connect_hit: false })
    expect(reads).toBe(3)
  })
})

describe('a list the hub says is short', () => {
  it('is never kept: the turn\'s next list reads the hub again, a short answer carries the mark, and a whole one is kept', async () => {
    const logs: HubEgressLog[] = []
    let answer: Record<string, unknown> = { ok: true, value: [tool('orders_search')], partial: true }
    let reads = 0
    const deps: HubRouteDeps = {
      hub: { listTools: async () => (reads++, answer as never), callTool: async () => ({ ok: true, value: { data: null } }) },
      now: () => 1_800_000_000_000, requestId: () => 'req-1', log: e => void logs.push(e), turnCache: new HubTurnCache(),
    }
    const send = async (body: unknown) => handleHub(rpc(body), GRANT, deps)
    const list = async () => ((await (await send(LIST)).json()) as { result: { tools: { name: string }[]; _meta?: Record<string, unknown> } }).result
    expect((await send(INIT)).status).toBe(200)
    expect(logs.at(-1)).toMatchObject({ method: 'initialize', list_partial: true })
    expect(logs.at(-1)).not.toHaveProperty('connect_kept')
    // Still short: read again, and marked for the runner.
    expect(await list()).toEqual({ tools: [expect.objectContaining({ name: 'orders_search' })], _meta: { [PARTIAL_LIST_META]: true } })
    expect(logs.at(-1)).toMatchObject({ method: 'tools/list', connect_hit: false, list_partial: true })
    expect(reads).toBe(2)
    // The connection answers again: the list is whole, unmarked, and a reconnect keeps it for the turn.
    answer = { ok: true, value: [tool('orders_search'), tool('klaviyo_profiles_get')] }
    expect(await list()).toEqual({ tools: [expect.objectContaining({ name: 'orders_search' }), expect.objectContaining({ name: 'klaviyo_profiles_get' })] })
    expect(logs.at(-1)).not.toHaveProperty('list_partial')
    expect((await send(INIT)).status).toBe(200)
    expect(logs.at(-1)).toMatchObject({ method: 'initialize', connect_kept: true })
    expect((await list()).tools).toHaveLength(2)
    expect(logs.at(-1)).toMatchObject({ method: 'tools/list', connect_hit: true })
    expect(reads).toBe(4)
  })
})

describe('the connect reads\' byte bound', () => {
  it('keeps no connect read over the per-read byte cap, and a too-large reconnect forgets the earlier read', () => {
    const c = new HubTurnCache()
    c.keepConnect('a', ['small'], 0)
    // A string's JSON adds its two quotes: this one weighs the cap exactly, one more character is over it.
    const atCap = 'x'.repeat(CONNECT_READ_MAX_BYTES - 2)
    c.keepConnect('a', atCap, 0)
    expect(c.connectRead('a', 0)).toEqual({ value: atCap })
    expect(c.connectBytes).toBe(CONNECT_READ_MAX_BYTES)
    c.keepConnect('a', `${atCap}x`, 0)
    expect(c.connectRead('a', 0)).toBeUndefined()
    expect([c.connectSize, c.connectBytes]).toEqual([0, 0])
    // A character past Latin-1 takes two bytes: half the cap of them is over it.
    c.keepConnect('b', '中'.repeat(CONNECT_READ_MAX_BYTES / 2), 0)
    expect([c.connectSize, c.connectBytes]).toEqual([0, 0])
  })

  it("keeps a list as heavy as a large brand's (hundreds of tools with long descriptions, one character past Latin-1 doubling its weight): its turn's lists read the hub once", async () => {
    const logs: HubEgressLog[] = []
    const large = Array.from({ length: 700 }, (_, i) => ({ ...tool(`tool_${i}`), description: `${i === 0 ? '中' : ''}${'d'.repeat(1000)}` }))
    const weight = JSON.stringify(large).length * 2
    expect(weight).toBeGreaterThan(1024 * 1024)
    expect(weight).toBeLessThan(CONNECT_READ_MAX_BYTES)
    let reads = 0
    const deps: HubRouteDeps = {
      hub: { listTools: async () => (reads++, { ok: true, value: large } as never), callTool: async () => ({ ok: true, value: { data: null } }) },
      now: () => 1_800_000_000_000, requestId: () => 'req-1', log: e => void logs.push(e), turnCache: new HubTurnCache(),
    }
    expect((await handleHub(rpc(INIT), GRANT, deps)).status).toBe(200)
    expect(logs.at(-1)).toEqual({ event: 'egress_hub', method: 'initialize', code: 'ok', ms: 0, turnId: 't_turn1', connect_bytes: weight, connect_kept: true })
    // The CLI's own list after its connect, then the runner's baseline read.
    for (const _ of [0, 1]) {
      const listed = (await (await handleHub(rpc(LIST), GRANT, deps)).json()) as { result: { tools: unknown[] } }
      expect(listed.result.tools).toHaveLength(large.length)
      expect(logs.at(-1)).toMatchObject({ method: 'tools/list', connect_hit: true })
    }
    expect(reads, countGuard("for one turn's connect and its two lists, a large brand's", "reads of the hub's whole list", 'server/egress/hub-connect-reads.test.ts')).toBe(1)
  })

  it("keeps a list as heavy as house's measured one (about 2.2 MB of weight), so its turn's lists don't read the hub again", () => {
    const c = new HubTurnCache()
    const house = [{ ...tool('orders_search'), description: `中${'d'.repeat(1_122_765 - 120)}` }]
    const weight = JSON.stringify(house).length * 2
    expect(weight).toBeGreaterThan(2_200_000)
    expect(c.keepConnect('house', house, 0)).toEqual({ bytes: weight, kept: true })
    expect(c.connectRead('house', 0)).toEqual({ value: house })
  })

  it("a connect whose list is over the cap says what it weighs and that it wasn't kept, so the lists that then read the hub are explained", async () => {
    const logs: HubEgressLog[] = []
    const heavy = [{ ...tool('orders_search'), description: 'd'.repeat(CONNECT_READ_MAX_BYTES) }]
    const deps: HubRouteDeps = {
      hub: { listTools: async () => ({ ok: true, value: heavy }) as never, callTool: async () => ({ ok: true, value: { data: null } }) },
      now: () => 1_800_000_000_000, requestId: () => 'req-1', log: e => void logs.push(e), turnCache: new HubTurnCache(),
    }
    expect((await handleHub(rpc(INIT), GRANT, deps)).status).toBe(200)
    expect(logs.at(-1)).toEqual({ event: 'egress_hub', method: 'initialize', code: 'ok', ms: 0, turnId: 't_turn1', connect_bytes: JSON.stringify(heavy).length, connect_kept: false })
    expect((await handleHub(rpc(LIST), GRANT, deps)).status).toBe(200)
    expect(logs.at(-1)).toEqual({ event: 'egress_hub', method: 'tools/list', code: 'ok', ms: 0, turnId: 't_turn1', connect_hit: false })
    // No turn cache, nothing to keep: the line says nothing of a weight nobody measured.
    const { turnCache: _, ...bare } = deps
    await handleHub(rpc(INIT), GRANT, bare)
    expect(logs.at(-1)).toEqual({ event: 'egress_hub', method: 'initialize', code: 'ok', ms: 0, turnId: 't_turn1' })
  })

  it(`keeps at most ${CONNECT_READS_MAX_BYTES} bytes of connect reads in all, dropping the oldest past it`, () => {
    const c = new HubTurnCache()
    const big = 'x'.repeat(CONNECT_READ_MAX_BYTES - 2)
    const fit = CONNECT_READS_MAX_BYTES / CONNECT_READ_MAX_BYTES
    expect(fit).toBeLessThan(CONNECT_READS_KEEP_MAX)
    for (let i = 0; i <= fit; i++) c.keepConnect(`k${i}`, big, 0)
    expect([c.connectSize, c.connectBytes]).toEqual([fit, CONNECT_READS_MAX_BYTES])
    expect(c.connectRead('k0', 0)).toBeUndefined()
    expect(c.connectRead(`k${fit}`, 0)).toEqual({ value: big })
    // A read that is replaced or expires gives its bytes back.
    const small = JSON.stringify(['small']).length
    c.keepConnect(`k${fit}`, ['small'], 0)
    expect(c.connectBytes).toBe(CONNECT_READS_MAX_BYTES - CONNECT_READ_MAX_BYTES + small)
    c.keepConnect('later', ['small'], HUB_TURN_CACHE_MS)
    expect([c.connectSize, c.connectBytes]).toEqual([1, small])
  })
})
