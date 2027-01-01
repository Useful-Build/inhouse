// The `inhouse` MCP server's wire. Ways it can fail, written down first:
//  1. a JSON-RPC message answered wrong: an unknown method, bad params, a notification or a client response not 202
//     with no body, a batch or a broken body not refused, GET or DELETE not 405, a foreign Origin or protocol version let
//     through, `initialize` not negotiating (echo a version it speaks, else its newest);
//  2. `tools/list` not exactly the approved 20, or the always-loaded seven wrong (names and the seven are literals here, from
//     agent-tools, never read from the registry), or a tool without an object input schema;
//  3. an unknown tool not a protocol error; bad
//     arguments not a tool error the agent can read;
//  4. a routine's run (the system row) saving a "person" fact;
//  5. a description that promises what the server doesn't do (history over routine runs; notifications by email).
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { handleMcp } from './index.ts'
import type { McpScope } from './index.ts'
import { dataOf } from './test-support.ts'
import { imageChoices, NO_IMAGE_CHOICES } from '../../../shared/image-models.ts'
import { TOOL_HANDLERS } from '../tools/index.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const SCOPE: McpScope = { memberId: 'm_system', chatId: 'c_wire', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' }

const THE_20 = [
  'memory_search', 'memory_save', 'memory_update', 'memory_forget', 'memory_list',
  'approval_request', 'approval_get', 'approval_list', 'approval_withdraw',
  'question_ask',
  // The connect card (connect from chat).
  'connect_propose',
  'routine_create', 'routine_list', 'routine_update', 'routine_delete', 'routine_run_now',
  'history_search', 'history_read',
  'notification_send',
  // The read-only member lookup.
  'member_find',
  // Brand skills.
  'skill_save',
  // The Library tools.
  'library_search', 'library_get', 'library_delete',
  // A job a connected tool started comes back to the chat.
  'check_back',
  // What to reorder, and what a person said about buying it.
  'supply_get', 'supply_save', 'purchase_order_close',
  // New pictures and edits, and which of them are the answer's results.
  'make_image', 'remove_background', 'show_images',
]
// v17: these always load; `approval_request` is found by tool search (the Actions line's tools carry the usual asking).
// `check_back` too: the turn that started a job often ends without a tool search, so a deferred one was never called.
const ALWAYS_LOADED = ['memory_search', 'memory_save', 'question_ask', 'routine_create', 'history_search', 'notification_send', 'check_back']

const post = (body: string, headers: Record<string, string> = {}, scope = SCOPE) =>
  handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } }), scope, { db, now: () => NOW })
const rpc = async (msg: unknown, headers: Record<string, string> = {}, scope = SCOPE) => {
  const res = await post(JSON.stringify(msg), headers, scope)
  const text = await res.text()
  return { status: res.status, body: text === '' ? null : (JSON.parse(text) as Record<string, unknown>), type: res.headers.get('Content-Type') }
}
const call = async (name: string, args: unknown, scope = SCOPE) => {
  const r = await rpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }, {}, scope)
  return (r.body as { result: { isError?: boolean; structuredContent?: Record<string, unknown>; content: { type: string; text: string }[] } }).result
}

describe('JSON-RPC over POST, literal pairs (failure 1)', () => {
  it('GET and DELETE are 405 with Allow: POST, and nothing else runs', async () => {
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const res = await handleMcp(new Request('http://egress.internal/mcp/', { method }), SCOPE, { db })
      expect(res.status, method).toBe(405)
      expect(res.headers.get('Allow')).toBe('POST')
      expect(await res.text()).toBe('')
    }
  })
  it('refuses any Origin with 403, and an unsupported MCP-Protocol-Version with 400', async () => {
    expect(await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example' })).toEqual({ status: 403, type: 'application/json', body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Origin not allowed' } } })
    expect(await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '1999-01-01' })).toEqual({ status: 400, type: 'application/json', body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Unsupported MCP-Protocol-Version' } } })
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '2025-11-25' })).status).toBe(200)
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200)
  })
  it('a body that is not JSON is a parse error; a batch, a wrong jsonrpc, a null id or a shapeless message is invalid', async () => {
    const res = await post('{"jsonrpc": "2.0", "id": 1,')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    expect(await rpc([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).toEqual({ status: 400, type: 'application/json', body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Batches are not supported: send one message per POST' } } })
    for (const bad of [{ jsonrpc: '1.0', id: 1, method: 'ping' }, { id: 1, method: 'ping' }, 'ping', 42, null, { jsonrpc: '2.0' }, { jsonrpc: '2.0', id: 1 }]) {
      expect(await rpc(bad), JSON.stringify(bad)).toEqual({ status: 400, type: 'application/json', body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } } })
    }
    for (const id of [null, 1.5, { a: 1 }, true]) {
      expect((await rpc({ jsonrpc: '2.0', id, method: 'ping' })).body, JSON.stringify(id)).toEqual({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request: id must be a string or an integer' } })
    }
  })
  it('a notification and a client response are 202 with no body', async () => {
    expect(await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual({ status: 202, body: null, type: null })
    expect(await rpc({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } })).toEqual({ status: 202, body: null, type: null })
    expect(await rpc({ jsonrpc: '2.0', id: 9, result: {} })).toEqual({ status: 202, body: null, type: null })
    expect(await rpc({ jsonrpc: '2.0', id: 9, error: { code: 1, message: 'x' } })).toEqual({ status: 202, body: null, type: null })
  })
  it('an unknown method is -32601; params that are not an object are -32602', async () => {
    expect(await rpc({ jsonrpc: '2.0', id: 1, method: 'resources/list' })).toEqual({ status: 200, type: 'application/json', body: { jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'Method not found: resources/list' } } })
    expect((await rpc({ jsonrpc: '2.0', id: 'x', method: 'tools/list', params: [1] })).body).toEqual({ jsonrpc: '2.0', id: 'x', error: { code: -32602, message: 'params must be an object' } })
  })
  it('ping answers an empty result with the same id', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 'a-1', method: 'ping' })).body).toEqual({ jsonrpc: '2.0', id: 'a-1', result: {} })
  })
  it('initialize echoes a version it speaks, else answers its newest; no version is -32602', async () => {
    const init = async (protocolVersion: unknown) => (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 't', version: '1' } } })).body
    const result = (v: string) => ({ jsonrpc: '2.0', id: 1, result: { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'inhouse', version: '1.0.0' } } })
    expect(await init('2025-11-25')).toEqual(result('2025-11-25'))
    expect(await init('2025-06-18')).toEqual(result('2025-06-18'))
    expect(await init('2025-03-26')).toEqual(result('2025-03-26'))
    expect(await init('2024-11-05')).toEqual(result('2025-11-25'))
    expect(await init('1.0.0')).toEqual(result('2025-11-25'))
    expect(await init(undefined)).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'initialize needs params.protocolVersion' } })
  })
})

describe('tools/list (failure 2)', () => {
  it('exactly the 20, in order, the seven marked always-load, each with an object input schema', async () => {
    const { body } = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (body as { result: { tools: { name: string; inputSchema: { type: string }; _meta?: Record<string, unknown>; annotations: Record<string, unknown> }[] } }).result.tools
    expect(tools.map(t => t.name)).toEqual(THE_20)
    expect(tools.filter(t => t._meta?.['anthropic/alwaysLoad'] === true).map(t => t.name)).toEqual(ALWAYS_LOADED)
    expect(Object.keys((tools.find(t => t.name === 'question_ask')!.inputSchema as unknown as { properties: Record<string, unknown> }).properties).sort()).toEqual(['questions'])
    for (const t of tools) {
      expect(t.inputSchema.type, t.name).toBe('object')
      if (!ALWAYS_LOADED.includes(t.name)) expect(t._meta, t.name).toBeUndefined()
    }
    expect(tools.filter(t => t.annotations.readOnlyHint === true).map(t => t.name)).toEqual(['memory_search', 'memory_list', 'approval_get', 'approval_list', 'routine_list', 'history_search', 'history_read', 'member_find', 'library_search', 'supply_get'])
    expect(tools.filter(t => t.annotations.destructiveHint === true).map(t => t.name)).toEqual(['memory_forget', 'approval_withdraw', 'routine_delete', 'library_delete'])
  })
})

describe("make_image in the list, as the brand's Admins set it", () => {
  type Images = NonNullable<Parameters<typeof handleMcp>[2]['images']>
  const listed = async (choices?: Images['choices']) => {
    const unused = async () => { throw new Error('not called') }
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), SCOPE, { db, ...(choices ? { images: { choices, make: unused, cutOut: unused, choose: unused } } : {}) })
    return ((await res.json()) as { result: { tools: { name: string; description: string; inputSchema: { properties: Record<string, { enum?: string[]; default?: string }> } }[] } }).result.tools
  }
  it('names only the models that are on, with their default; no other tool changes', async () => {
    const [usual, own] = [await listed(async () => NO_IMAGE_CHOICES), await listed(async () => imageChoices({ 'im:default': 'nano', 'im:flux:on': 'off' }))]
    const image = own.find(t => t.name === 'make_image')!
    expect(image.inputSchema.properties.model).toMatchObject({ default: 'google/nano-banana-3', enum: ['openai/gpt-image-2.6-flare', 'openai/gpt-image-2.6-sunburst', 'openai/gpt-image-2.5-sunburst', 'google/nano-banana-3', 'meta/muse-image-2.0'] })
    expect(image.description).toContain("Leave `model` out for the brand's default. Each model's strengths: `openai/gpt-image-2.6-flare` is about")
    expect(image.description).toContain('`google/nano-banana-3` is the default, ')
    expect(own.filter(t => t !== image)).toEqual(usual.filter(t => t.name !== 'make_image'))
  })
  it('switched off, or unread for a moment, the whole list is as usual: the call itself refuses', async () => {
    const usual = await listed()
    expect(await listed(async () => null)).toEqual(usual)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await listed(async () => { throw new Error('d1 down') })).toEqual(usual)
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'mcp_image_choices_unread' }))
    logged.mockRestore()
  })
})

describe('tools/call (failure 3)', () => {
  it('an unknown tool is a protocol error (-32602); bad arguments are a tool error the agent reads', async () => {
    expect((await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'memory_delete', arguments: {} } })).body).toEqual({ jsonrpc: '2.0', id: 3, error: { code: -32602, message: 'Unknown tool: memory_delete' } })
    expect((await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} })).body).toEqual({ jsonrpc: '2.0', id: 3, error: { code: -32602, message: 'Unknown tool: (no name)' } })
    for (const args of [{ scope: 'team', text: 'x' }, { scope: 'brand' }, { scope: 'brand', text: '' }, { scope: 'brand', text: 'x'.repeat(501) }, { scope: 'brand', text: 'ok', memberId: 'm_other' }]) {
      const r = await call('memory_save', args)
      expect(r.isError, JSON.stringify(args)).toBe(true)
      expect(dataOf(r), JSON.stringify(args)).toEqual({ error: 'invalid_arguments' })
    }
  })
  it("bad arguments are answered with the tool's own input fields, so the next call can be right", async () => {
    const r = await call('routine_create', { name: 'Stock', days: '["mon"]' })
    const [said, fields] = r.content[0]!.text.split(' Its input fields: ')
    expect(said).toContain("The arguments don't fit routine_create: ")
    expect(JSON.parse(fields!)).toMatchObject({
      required: expect.arrayContaining(['instruction', 'time']),
      properties: { days: { anyOf: [{ const: 'daily' }, { const: 'weekdays' }, { type: 'array', items: { enum: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] } }] }, missed: { enum: ['skip', 'catch_up'] } },
    })
    // The model reads `message` in place of the text.
    expect(r.structuredContent!.message).toBe(r.content[0]!.text)
  })
})

describe("a routine's run (the system row, A1's ask H) (failure 4)", () => {
  it('never saves a person fact, and still saves a brand fact, waiting', async () => {
    const before = await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE scope = 'person'").first<number>('n')
    const r = await call('memory_save', { scope: 'person', text: 'Prefers weekly stock summaries' })
    expect(r.isError).toBe(true)
    expect(dataOf(r)).toEqual({ error: 'person_scope_in_routine' })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE scope = 'person'").first<number>('n')).toBe(before)
    const ok = await call('memory_save', { scope: 'brand', text: 'Routine checks stock at six' })
    expect(ok.isError).toBeUndefined()
    expect(await db.prepare("SELECT status, created_by FROM memories WHERE text = 'Routine checks stock at six'").first()).toEqual({ status: 'waiting', created_by: 'm_system' })
  })
})

describe('descriptions promise only what P3 does (failure 5)', () => {
  it('history covers own chats only; notifications go to the bell, a listed channel by the Slack post rule, never email', async () => {
    const { body } = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const d = Object.fromEntries((body as { result: { tools: { name: string; description: string }[] } }).result.tools.map(t => [t.name, t.description]))
    expect(d.history_search).not.toMatch(/routine|run\b|activity/i)
    expect(d.history_read).not.toMatch(/routine|run\b/i)
    // The description: the bell for members; a listed channel's post follows the
    // same rule as any Slack post (a person's OK unless a standing permission covers it), and no stage is named; email named
    // only to rule it out. It never promises a post goes out on its own.
    expect(d.notification_send).toContain('reaches their bell in the app (never a Slack DM, never email)')
    expect(d.notification_send).toContain("`to.channels` takes the names of channels the brand's admin listed: each post follows the same rule as any Slack post, so it waits for a person's OK in Approvals unless a standing permission covers that channel (then it posts with no card to answer); while Slack posts are off (or Slack isn't connected) it goes to the bell instead, and the result says so.")
    expect(d.notification_send).not.toMatch(/reaches the bell for now|posts (?:right away|at once|immediately)/)
    expect(d.notification_send).not.toMatch(/\b(?:Watch|Act|Run|stage)\b/)
    expect(d.notification_send.replace('never email', '')).not.toMatch(/email/i)
  })
})

describe('a stored Watch stage changes nothing here (M2-F; it was the P8a S switch)', () => {
  it('memory_save runs with Watch stored', async () => {
    await db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = 'stage'").run()
    await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'stage', '\"Watch\"', 1, 0, 'm_x', 'r-watch')").run()
    const saved = await call('memory_save', { scope: 'brand', text: 'We restock on Fridays at Watch.' })
    expect(saved.isError).toBeFalsy()
  })
})

describe('the live notice after a call', () => {
  const withNotice = (changed: (lists: readonly string[], scope: typeof SCOPE) => Promise<void>) => async (name: string, args: unknown) => {
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }) }), SCOPE, { db, now: () => NOW, changed })
    return ((await res.json()) as { result: { isError?: boolean } }).result
  }
  it("a call that succeeded sends its tool's lists as the run's person; a refusal and a read send none", async () => {
    const sent: unknown[] = []
    const callWith = withNotice(async (lists, scope) => { sent.push([lists, scope.memberId]) })
    expect((await callWith('memory_save', { scope: 'brand', text: 'Live notices name the list.' })).isError).toBeUndefined()
    expect(sent).toEqual([[['memory', 'notifications'], 'm_system']])
    expect((await callWith('memory_save', { scope: 'person', text: 'A refused person fact' })).isError).toBe(true)
    expect((await callWith('memory_search', { query: 'live' })).isError).toBeUndefined()
    expect(sent).toHaveLength(1)
  })
  it('a failed notice is logged and the call still answers what the tool did', async () => {
    const callWith = withNotice(async () => { throw new Error('object unreachable') })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await callWith('memory_save', { scope: 'brand', text: 'Saved even when the notice fails.' })).isError).toBeUndefined()
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ event: 'live_notice_failed', tool: 'memory_save' }))
    } finally { logged.mockRestore() }
    expect(await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE text = 'Saved even when the notice fails.'").first<number>('n')).toBe(1)
  })
})

describe('the request id a tool call carries', () => {
  it('the turn\'s own (the grant\'s) when the scope has one; a fresh mcp- id per call when it has none', async () => {
    const spy = vi.spyOn(TOOL_HANDLERS.get('memory_list')!, 'call')
    try {
      await call('memory_list', {}, { ...SCOPE, requestId: 'req-turn' })
      await call('memory_list', {})
      const ids = spy.mock.calls.map(c => (c[1] as { requestId: string }).requestId)
      expect(ids[0]).toBe('req-turn')
      expect(ids[1]).toMatch(/^mcp-[0-9a-f-]{36}$/)
    } finally {
      spy.mockRestore()
    }
  })
})
