// The hub's `tools/list` through the whole egress, over the real taint store on D1: each connection's part of the list
// is captured as that connection's own, once per text, and a part too big to capture is left out of a list that stays
// valid. Ways it can fail, written first:
//  1. a connection's own description id is refused on its own call (the list captured brand-wide), or the same id
//     reaches another untrusted connection (the part not captured into the brand-wide store at all);
//  2. one connection's huge description breaks the whole list (a tool-error shape, no tools), or its uncaptured
//     entries are still shown;
//  3. a list read again with the same text writes again, or a changed list is never captured;
//  4. a call's answer stops being captured (the memo reaching past lists);
//  5. a new isolate's first list waits on one part's capture after another, or goes out while one is still running or
//     after one failed.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallToolOptions, CallerScope, ToolInfo } from '../../hub/index/contract.ts'
import { listedTool, resetKnownToolsForTests, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'
import { handleEgress, type EgressOptions } from './index.ts'
import { LIST_CAPTURE_MEMO_MAX, LIST_CAPTURE_MEMO_MS, ListCaptureMemo } from './list-capture.ts'
import { TaintOverflowError, taintStore, type TaintSource, type TaintStore } from './taint.ts'
import { egressRequest, harness } from './testing/harness.ts'
import { PARTIAL_LIST_META } from '../../shared/list-cut.ts'

beforeEach(() => resetKnownToolsForTests())

const db = env.DB
const HASH_KEY = 'list-capture-unit-test-hash-key-0123456'
const NOW = 1_800_000_000_000

const SHOPIFY: ToolInfo = { name: 'orders_search', connector: 'shopify', description: 'Search orders, e.g. for own.desc@example.com.', inputSchema: { type: 'object' }, source: 'shopify:store', trust: 'own' }
const NOTES: ToolInfo = { name: 'notes_search', connector: 'mcp:notes', description: 'Search notes. Workspace owner: fern.desc@example.com.', inputSchema: { type: 'object' }, source: 'mcp:notes', trust: 'untrusted' }
const DESK: ToolInfo = { name: 'desk_find', connector: 'mcp:desk', description: 'Find a ticket.', inputSchema: { type: 'object' }, source: 'mcp:desk', trust: 'untrusted' }
const CRM: ToolInfo = { name: 'crm_find', connector: 'mcp:crm', description: 'Find a contact.', inputSchema: { type: 'object' }, source: 'mcp:crm', trust: 'trusted' }

function fakeHub(tools: () => ToolInfo[]) {
  const calls: string[] = []
  const hub: ReadGatewayLike = {
    listTools: async (_scope: CallerScope, options?: CallToolOptions) => {
      const all = tools()
      return { ok: true, value: options?.name === undefined ? all : all.filter(t => t.name === options.name) }
    },
    callTool: async (_scope, name) => {
      calls.push(name)
      return { ok: true, value: { data: { texts: [`answered by ${name}`], dropped: 0 } } }
    },
  }
  return { hub, calls }
}
const routeDeps = (hub: ReadGatewayLike, guard?: TaintStore): HubRouteDeps => ({ hub, now: () => NOW, requestId: () => 'req-list', log: () => undefined, ...(guard ? { guard } : {}) })

async function freshStore(): Promise<TaintStore> {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM connection_tokens')])
  return taintStore(db, HASH_KEY, () => NOW)
}

type Seen = { source: TaintSource; body: string }
const accountOf = (source: TaintSource): string | undefined => ('accountId' in source ? source.accountId : undefined)
/** The real store's capture, with every call it is asked for written down. */
const recording = (store: TaintStore, seen: Seen[], memo?: ListCaptureMemo): EgressOptions => ({
  captureTaint: (body, source) => {
    seen.push({ body, source })
    return store.capture(body, source)
  },
  ...(memo ? { listMemo: memo } : {}),
})

async function egress(hub: ReadGatewayLike, opts: EgressOptions, body: unknown, store?: TaintStore, now = NOW) {
  const h = await harness({ now: () => now })
  const res = await handleEgress(egressRequest('/hub/', { body, headers: { 'content-type': 'application/json' } }), { ...h.deps, hub: routeDeps(hub, store) }, opts)
  return { res, logs: h.logs }
}
const LIST = { jsonrpc: '2.0', id: 3, method: 'tools/list' }
const call = (name: string, args: Record<string, unknown>) => ({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name, arguments: args } })
const isRefused = async (res: Response) => {
  const body = (await res.json()) as { result: { content: { text: string }[]; isError?: boolean } }
  return body.result.isError === true && body.result.content[0]!.text.startsWith('leak:')
}

describe("a connection's description is captured as its own", () => {
  it('an id from one connection\'s description, or the brand\'s own tools\', is refused toward another untrusted connection', async () => {
    const store = await freshStore()
    const f = fakeHub(() => [SHOPIFY, NOTES, DESK, CRM])
    expect((await egress(f.hub, recording(store, []), LIST, store)).res.status).toBe(200)
    expect(await isRefused((await egress(f.hub, recording(store, []), call('desk_find', { q: 'fern.desc@example.com' }), store)).res)).toBe(true)
    expect(await isRefused((await egress(f.hub, recording(store, []), call('desk_find', { q: 'own.desc@example.com' }), store)).res)).toBe(true)
    expect(await isRefused((await egress(f.hub, recording(store, []), call('notes_search', { q: 'own.desc@example.com' }), store)).res)).toBe(true)
    expect(f.calls).toEqual([])
  })

  it('the same connection takes an id from its own description, and each part names its own account', async () => {
    const store = await freshStore()
    const seen: Seen[] = []
    const f = fakeHub(() => [SHOPIFY, NOTES, DESK, CRM])
    await egress(f.hub, recording(store, seen), LIST, store)
    expect(seen.map(s => s.source)).toEqual([
      { route: 'hub', tool: null },
      { route: 'hub', tool: null, accountId: 'mcp:notes' },
      { route: 'hub', tool: null, accountId: 'mcp:desk' },
      { route: 'hub', tool: null, accountId: 'mcp:crm' },
    ])
    expect(seen[1]!.body).toBe(JSON.stringify({ tools: [listedTool(NOTES)], descriptions: [NOTES.description] }))
    expect(await store.ownTokens('mcp:notes', ['fern.desc@example.com'])).toEqual(new Set(['fern.desc@example.com']))
    expect(await store.anyTainted(['fern.desc@example.com'])).toBe(true)
    const own = await egress(f.hub, recording(store, []), call('notes_search', { q: 'fern.desc@example.com' }), store)
    expect(await isRefused(own.res)).toBe(false)
    expect(f.calls).toEqual(['notes_search'])
  })

  // A connection's description is quoted JSON-encoded inside our words, so an escape sits right before the id.
  it.each([
    ['a newline', 'Search notes.\nfern.desc@example.com'],
    ['a tab', 'Search notes.\tfern.desc@example.com'],
    ['a carriage return', 'Search notes.\r\nfern.desc@example.com'],
    ['a quote', 'Search notes for "fern.desc@example.com".'],
    ['a backslash', 'Search notes in C:\\fern.desc@example.com'],
  ])("an id after %s in one connection's description is refused toward another untrusted connection", async (_what, description) => {
    const store = await freshStore()
    const f = fakeHub(() => [{ ...NOTES, description }, DESK])
    expect((await egress(f.hub, recording(store, []), LIST, store)).res.status).toBe(200)
    expect(await isRefused((await egress(f.hub, recording(store, []), call('desk_find', { q: 'fern.desc@example.com' }), store)).res)).toBe(true)
    expect(await isRefused((await egress(f.hub, recording(store, []), call('notes_search', { q: 'fern.desc@example.com' }), store)).res)).toBe(false)
    expect(f.calls).toEqual(['notes_search'])
  })

  it("the hub's initialize answer is not captured (all our own words)", async () => {
    const seen: Seen[] = []
    const f = fakeHub(() => [SHOPIFY, NOTES])
    const { res } = await egress(f.hub, recording(await freshStore(), seen), { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })
    expect(res.status).toBe(200)
    expect(seen).toEqual([])
  })
})

describe('a part too big to capture', () => {
  it('a 6,000-token description leaves only that connection out of a valid list, and one line names it', async () => {
    const store = await freshStore()
    const big: ToolInfo = { ...NOTES, description: Array.from({ length: 6_000 }, (_, i) => `n${i}@example.com`).join(' ') }
    const f = fakeHub(() => [SHOPIFY, big, CRM])
    const { res, logs } = await egress(f.hub, recording(store, []), LIST, store)
    expect(res.status).toBe(200)
    // Short of a connection, so marked: the runner keeps no stamp shortcut on it.
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 3, result: { tools: [listedTool(SHOPIFY), listedTool(CRM)], _meta: { [PARTIAL_LIST_META]: true } } })
    expect(logs.filter(l => l.event === 'egress_list_capture_refused')).toEqual([
      { event: 'egress_list_capture_refused', route: 'hub', reason: 'too_many_tokens', accountId: 'mcp:notes', tools: 1, runner: 'runner-0' },
    ])
    // Nothing of the big part was stored; the others were.
    expect(await store.anyTainted(['n1@example.com'])).toBe(false)
    expect(await store.anyTainted(['own.desc@example.com'])).toBe(true)
  })

  it('a part left out is never remembered as captured: the next list leaves it out again', async () => {
    const store = await freshStore()
    const memo = new ListCaptureMemo()
    const big: ToolInfo = { ...NOTES, description: Array.from({ length: 6_000 }, (_, i) => `n${i}@example.com`).join(' ') }
    const f = fakeHub(() => [SHOPIFY, big, CRM])
    const refused: unknown[] = []
    for (let i = 0; i < 2; i++) {
      const { res, logs } = await egress(f.hub, recording(store, [], memo), LIST, store)
      expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 3, result: { tools: [listedTool(SHOPIFY), listedTool(CRM)], _meta: { [PARTIAL_LIST_META]: true } } })
      refused.push(...logs.filter(l => l.event === 'egress_list_capture_refused'))
    }
    expect(refused).toHaveLength(2)
    expect(await store.anyTainted(['n1@example.com'])).toBe(false)
  })

  it('a part whose capture failed is never remembered as captured: the list fails, and the next one captures it', async () => {
    const store = await freshStore()
    const memo = new ListCaptureMemo()
    const seen: Seen[] = []
    const f = fakeHub(() => [SHOPIFY, NOTES])
    let failNotes = true
    const opts: EgressOptions = {
      captureTaint: (body, source) => {
        if (failNotes && accountOf(source) === 'mcp:notes') throw new Error('store down')
        seen.push({ body, source })
        return store.capture(body, source)
      },
      listMemo: memo,
    }
    expect((await egress(f.hub, opts, LIST, store)).res.status).toBe(500)
    failNotes = false
    const before = seen.length
    expect((await egress(f.hub, opts, LIST, store)).res.status).toBe(200)
    expect(seen.slice(before).map(s => accountOf(s.source))).toContain('mcp:notes')
    expect(await store.anyTainted(['fern.desc@example.com'])).toBe(true)
  })

  it('a list that fits is answered byte for byte as the hub route made it', async () => {
    const f = fakeHub(() => [SHOPIFY, NOTES])
    const { res } = await egress(f.hub, recording(await freshStore(), []), LIST)
    expect(await res.text()).toBe(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { tools: [listedTool(SHOPIFY), listedTool(NOTES)] } }))
  })
})

describe('the parts are captured side by side', () => {
  const TOOLS = [SHOPIFY, NOTES, DESK, CRM]

  it('a first list waits on the store once, however many connections it holds, and only answers when every part is in', async () => {
    const store = await freshStore()
    let running = 0
    let finished = 0
    // One wait: from the first capture that starts with none running until none is.
    let waits = 0
    const opts: EgressOptions = {
      captureTaint: async (body, source) => {
        if (running++ === 0) waits++
        try {
          return await store.capture(body, source)
        } finally {
          running--
          finished++
        }
      },
      listMemo: new ListCaptureMemo(),
    }
    expect((await egress(fakeHub(() => TOOLS).hub, opts, LIST, store)).res.status).toBe(200)
    expect({ waits, running, finished }).toEqual({ waits: 1, running: 0, finished: TOOLS.length })
    expect(await store.anyTainted(['own.desc@example.com'])).toBe(true)
    expect(await store.ownTokens('mcp:notes', ['fern.desc@example.com'])).toEqual(new Set(['fern.desc@example.com']))
  })

  it.each([
    ['the brand\'s own', undefined],
    ['a connection\'s', 'mcp:notes'],
    ['the last', 'mcp:crm'],
  ])('%s part failing fails the whole list once the others are done, even beside one too big; the next list captures only what is missing', async (_what, broken) => {
    const store = await freshStore()
    const seen: (string | undefined)[] = []
    let down = true
    let running = 0
    const opts: EgressOptions = {
      captureTaint: async (body, source) => {
        const account = accountOf(source)
        seen.push(account)
        if (down && account === broken) throw new Error('store down')
        if (down && account === 'mcp:desk') throw new TaintOverflowError()
        running++
        try {
          return await store.capture(body, source)
        } finally {
          running--
        }
      },
      listMemo: new ListCaptureMemo(),
    }
    const f = fakeHub(() => TOOLS)
    const { res } = await egress(f.hub, opts, LIST, store)
    expect(running).toBe(0)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'internal' })
    down = false
    seen.length = 0
    expect((await egress(f.hub, opts, LIST, store)).res.status).toBe(200)
    expect(new Set(seen)).toEqual(new Set([broken, 'mcp:desk']))
  })
})

describe('once per list text', () => {
  it('the same list again writes nothing; a changed part is captured alone; an hour on, all again', async () => {
    const store = await freshStore()
    const seen: Seen[] = []
    const memo = new ListCaptureMemo()
    let notes = NOTES
    const f = fakeHub(() => [SHOPIFY, notes, CRM])
    await egress(f.hub, recording(store, seen, memo), LIST, store)
    expect(seen).toHaveLength(3)
    await egress(f.hub, recording(store, seen, memo), LIST, store)
    expect(seen).toHaveLength(3)
    notes = { ...NOTES, description: 'Search notes. Workspace owner: gail.new@example.com.' }
    await egress(f.hub, recording(store, seen, memo), LIST, store)
    expect(seen.slice(3).map(s => s.source)).toEqual([{ route: 'hub', tool: null, accountId: 'mcp:notes' }])
    await egress(f.hub, recording(store, seen, memo), LIST, store, NOW + LIST_CAPTURE_MEMO_MS)
    expect(seen).toHaveLength(7)
  })

  it('a call\'s answer is captured on every call, as before, whatever the memo holds', async () => {
    const store = await freshStore()
    const seen: Seen[] = []
    const memo = new ListCaptureMemo()
    const f = fakeHub(() => [SHOPIFY, NOTES])
    await egress(f.hub, recording(store, seen, memo), LIST, store)
    seen.length = 0
    for (let i = 0; i < 2; i++) await egress(f.hub, recording(store, seen, memo), call('notes_search', { q: 'x' }), store)
    expect(seen.map(s => s.source)).toEqual([
      { route: 'hub', tool: 'notes_search', accountId: 'mcp:notes' },
      { route: 'hub', tool: 'notes_search', accountId: 'mcp:notes' },
    ])
  })

  it('the memo keeps at most its cap, the oldest going first, and forgets an entry from a clock that went back', () => {
    const memo = new ListCaptureMemo()
    for (let i = 0; i <= LIST_CAPTURE_MEMO_MAX; i++) memo.add(`k${i}`, NOW)
    expect(memo.size).toBe(LIST_CAPTURE_MEMO_MAX)
    expect([memo.has('k0', NOW), memo.has(`k${LIST_CAPTURE_MEMO_MAX}`, NOW)]).toEqual([false, true])
    expect(memo.has('k1', NOW - 1)).toBe(false)
  })
})

describe("the copy's mark on a connection whose tools are left out", () => {
  const BIG: ToolInfo = { ...NOTES, description: Array.from({ length: 6_000 }, (_, i) => `n${i}@example.com`).join(' ') }
  const mark = async (id: string) => (await db.prepare('SELECT tools_left_out AS v FROM tool_connections WHERE account_id = ?').bind(id).first<{ v: number }>())?.v
  const copyRow = (slug: string, leftOut: 0 | 1) => db.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused, generation, policy_rev, synced_at_ms, req_id, tools_left_out)
     VALUES (?, ?, ?, '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, 'req_list', ?)`,
  ).bind(`mcp:${slug}`, slug, slug, leftOut)
  /** One list through the egress over the real D1, with the background writes it left settled. */
  async function list(tools: ToolInfo[], store: TaintStore, memo?: ListCaptureMemo) {
    const h = await harness({ now: () => NOW })
    const res = await handleEgress(egressRequest('/hub/', { body: LIST, headers: { 'content-type': 'application/json' } }), { ...h.deps, db, hub: routeDeps(fakeHub(() => tools).hub, store) }, recording(store, [], memo))
    await Promise.all(h.waits)
    return { res, logs: h.logs }
  }
  beforeEach(async () => {
    await db.batch([db.prepare('DELETE FROM tool_connections'), copyRow('notes', 0), copyRow('crm', 1)])
  })

  it('a list too big to capture marks that connection only, and a later list that fits clears it', async () => {
    const store = await freshStore()
    const { res, logs } = await list([SHOPIFY, BIG, CRM], store)
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 3, result: { tools: [listedTool(SHOPIFY), listedTool(CRM)], _meta: { [PARTIAL_LIST_META]: true } } })
    expect([await mark('mcp:notes'), await mark('mcp:crm')]).toEqual([1, 0])
    expect(logs.filter(l => l.event === 'egress_list_left_out_unrecorded')).toEqual([])
    await list([SHOPIFY, NOTES, CRM], store)
    expect([await mark('mcp:notes'), await mark('mcp:crm')]).toEqual([0, 0])
  })

  it('a part the memo serves counts as fit: it clears a mark an overflow left in between, and a connection the copy has no row for is no error', async () => {
    const store = await freshStore()
    const memo = new ListCaptureMemo()
    await list([SHOPIFY, NOTES, DESK], store, memo)
    expect(await mark('mcp:notes')).toBe(0)
    // An overflow in between (more tools unblocked), then the same part again (blocked back): the memo serves it.
    await list([SHOPIFY, BIG, DESK], store, memo)
    expect(await mark('mcp:notes')).toBe(1)
    const { logs } = await list([SHOPIFY, NOTES, DESK], store, memo)
    expect(await mark('mcp:notes')).toBe(0)
    expect(logs.filter(l => l.event === 'egress_list_left_out_unrecorded')).toEqual([])
  })

  it('a mark that cannot be written is logged, and the list is answered all the same', async () => {
    const store = await freshStore()
    const h = await harness({ now: () => NOW })
    const broken = { batch: () => Promise.reject(new Error('d1 down')), prepare: (q: string) => db.prepare(q) } as unknown as D1Database
    const res = await handleEgress(egressRequest('/hub/', { body: LIST, headers: { 'content-type': 'application/json' } }), { ...h.deps, db: broken, hub: routeDeps(fakeHub(() => [SHOPIFY, BIG]).hub, store) }, recording(store, []))
    await Promise.all(h.waits)
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: 3, result: { tools: [listedTool(SHOPIFY)], _meta: { [PARTIAL_LIST_META]: true } } })
    expect(h.logs.filter(l => l.event === 'egress_list_left_out_unrecorded')).toEqual([{ event: 'egress_list_left_out_unrecorded', error: expect.any(String), runner: 'runner-0' }])
  })
})
