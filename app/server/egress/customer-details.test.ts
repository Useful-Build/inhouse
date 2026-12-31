// Customer details at the egress: the gate on the real D1 tables, and the `hub` route with it against a fake
// ReadGateway that, like the hub, lists and runs the read only for a scope carrying the word. Ways it can fail, written
// down first:
//  1. a turn that may not read them carries the word to the hub, or its call of the read reaches the hub at all: an
//     Admin's block, a routine's or a job's run, a resumed turn, a task in a Slack thread, a member that isn't a person;
//  2. the block is read once and kept, so it only holds from the next turn;
//  3. a turn that may read them doesn't carry the word (the read is off for every brand);
//  4. an answer that names a customer reaches the model with no line in the access log, or the line holds a name or an
//     email;
//  5. a listing read while allowed is used again for the same turn after the block;
//  6. the gate can't be read and the call goes on as if it were allowed, or as if nothing were wrong.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CallerScope, HubResult, ToolInfo } from '../../hub/index/contract.ts'
import { CUSTOMER_DETAILS_SETTING } from '../../shared/contract/settings-table.ts'
import { readCustomerDetails } from '../db/customer-reads.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { customerDetailsGate, customerOf, readsCustomerDetails, type CustomerDetailsGate } from './customer-details.ts'
import { HubTurnCache, handleHub, resetKnownToolsForTests, type HubRouteDeps, type ReadGatewayLike } from './hub.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const PERSON = 'm_cd_person'
const SERVICE = 'm_cd_service'
const CHAT = 'c_cd_app'
const SLACK_CHAT = 'c_cd_slack'
const DM_CHAT = 'c_cd_dm'
const NAME = 'Ada Example'
const EMAIL = 'ada.example@example.com'

const GRANT: RunGrant = {
  turnId: 't_cd_turn', runId: 'r_cd_run', chatId: CHAT, memberId: PERSON, sessionId: '00000000-0000-4000-8000-0000000000cd',
  model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: 4_102_444_800_000, personAsking: true, requestId: 'req-cd',
}

const setting = (value: unknown) => db.prepare(
  "INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_cd_person', 'req-cd-set') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json",
).bind(CUSTOMER_DETAILS_SETTING, JSON.stringify(value)).run()
const rows = async () => (await db.prepare('SELECT at_ms, member_id, chat_id, turn_id, req_id, tool, customer_id FROM customer_data_reads ORDER BY id').all()).results

beforeEach(async () => {
  resetKnownToolsForTests()
  await db.batch([
    db.prepare('DELETE FROM customer_data_reads'),
    db.prepare("DELETE FROM settings WHERE owner = 'brand' AND key = ?").bind(CUSTOMER_DETAILS_SETTING),
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Test person', 1)").bind(PERSON),
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'service', NULL, 'active', 'Test service', 1)").bind(SERVICE),
    ...[CHAT, SLACK_CHAT, DM_CHAT].map(id => db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'x', 1, 1)").bind(id, PERSON)),
    db.prepare("INSERT OR IGNORE INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, 'C0CUSTOM01', '1.1', '1.1', 1, 1)").bind(SLACK_CHAT),
    db.prepare("INSERT OR IGNORE INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES (?, 'D0CUSTOM01', '2.1', '2.1', 0, 1)").bind(DM_CHAT),
  ])
})

describe('the gate, on the real tables (failures 1 to 3)', () => {
  const gate = customerDetailsGate(db)
  it("a person's own message in their own task may read them, with no setting stored or with it on", async () => {
    expect(await gate.allowed(GRANT)).toBe(true)
    await setting(true)
    expect(await gate.allowed(GRANT)).toBe(true)
  })
  it("an Admin's block refuses, and so does any stored value that isn't the switch's", async () => {
    await setting(false)
    expect(await gate.allowed(GRANT)).toBe(false)
    for (const odd of ['on', 1, {}, []]) {
      await setting(odd)
      expect(await gate.allowed(GRANT), JSON.stringify(odd)).toBe(false)
    }
  })
  it('the block holds from the very next call, and lifts the same way', async () => {
    expect(await gate.allowed(GRANT)).toBe(true)
    await setting(false)
    expect(await gate.allowed(GRANT)).toBe(false)
    await setting(true)
    expect(await gate.allowed(GRANT)).toBe(true)
  })
  it("a turn that isn't a person's own message never may: a routine's or a job's run, a resumed turn", async () => {
    const { personAsking: _, ...run } = GRANT
    expect(await gate.allowed(run)).toBe(false)
  })
  it('a task in a Slack thread never may, in a channel or in a direct message', async () => {
    expect(await gate.allowed({ ...GRANT, chatId: SLACK_CHAT })).toBe(false)
    expect(await gate.allowed({ ...GRANT, chatId: DM_CHAT })).toBe(false)
  })
  it("a member that isn't a person, or one that doesn't exist, never may", async () => {
    expect(await gate.allowed({ ...GRANT, memberId: SERVICE })).toBe(false)
    expect(await gate.allowed({ ...GRANT, memberId: 'm_cd_nobody' })).toBe(false)
  })
})

describe('which tools and answers count', () => {
  it('the customer lookup is the one read that answers customer details', () => {
    expect(readsCustomerDetails('customer_lookup')).toBe(true)
    for (const other of ['orders_search', 'disputes_search', 'analytics_query', 'code_run', 'customer_lookup ', '']) expect(readsCustomerDetails(other), other).toBe(false)
  })
  it("an answer names a customer by Shopify's own id, or says it found none; any other answer is refused, never read as none", () => {
    expect(customerOf({ customer: { id: 'gid://shopify/Customer/7001', name: NAME } })).toBe('7001')
    expect(customerOf({ customer: null, why: 'no_customer_with_email' })).toBeNull()
    for (const other of [{ customer: { id: 'gid://shopify/Order/7001', name: NAME } }, { customer: { id: 7001 } }, { customer: { name: NAME } }, { customer: NAME }, { customer: { id: `gid://shopify/Customer/7001?email=${EMAIL}` } }, { customers: [{ name: NAME }] }, {}, null, 'x', []]) {
      expect(() => customerOf(other), JSON.stringify(other)).toThrow(/^customer read: /)
    }
  })
})

// The hub as it is: the read is listed and run only for a scope that carries the word.
const OWN = { connector: 'shopify', inputSchema: { type: 'object' }, source: 'shopify:store', trust: 'own' } as const
const ORDERS: ToolInfo = { ...OWN, name: 'orders_search', description: 'Search orders.' }
const LOOKUP: ToolInfo = { ...OWN, name: 'customer_lookup', description: 'Look up a customer.' }
const FOUND = { customer: { id: 'gid://shopify/Customer/7001', name: NAME, email: EMAIL, orders: 7, repeatBuyer: true } }

interface Fake {
  deps: HubRouteDeps
  scopes: CallerScope[]
  calls: string[]
  answer: unknown
}
function fake(customers: CustomerDetailsGate | undefined = customerDetailsGate(db)): Fake {
  const f: Fake = { scopes: [], calls: [], answer: FOUND, deps: undefined as unknown as HubRouteDeps }
  const listed = (scope: CallerScope) => (scope.kind === 'run' && scope.customerDetails === true ? [ORDERS, LOOKUP] : [ORDERS])
  const hub: ReadGatewayLike = {
    listTools: async (scope, opts) => {
      f.scopes.push(scope)
      const name = (opts as { name?: string } | undefined)?.name
      return { ok: true, value: listed(scope).filter(t => name === undefined || t.name === name) } as HubResult<ToolInfo[]>
    },
    callTool: async (scope, name) => {
      f.scopes.push(scope)
      f.calls.push(name)
      if (!listed(scope).some(t => t.name === name)) return { ok: false, error: { code: 'unknown_tool', message: 'x' } } as HubResult<{ data: unknown }>
      return { ok: true, value: { data: f.answer } } as HubResult<{ data: unknown }>
    },
  }
  let n = 0
  f.deps = { hub, now: () => NOW, requestId: () => `req-${++n}`, log: () => {}, turnCache: new HubTurnCache(), ...(customers ? { customers } : {}) }
  return f
}
const post = async (f: Fake, grant: RunGrant, method: string, params?: unknown) => {
  const res = await handleHub(new Request('http://egress.internal/hub/', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }) }), grant, f.deps)
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: { message: string } } }
}
const names = (r: Awaited<ReturnType<typeof post>>) => r.body.result!.tools!.map(t => t.name)
const lookup = (f: Fake, grant: RunGrant) => post(f, grant, 'tools/call', { name: 'customer_lookup', arguments: { email: EMAIL } })
const worded = (f: Fake) => f.scopes.filter(s => s.kind === 'run' && s.customerDetails === true).length

describe('the hub route with the gate', () => {
  it('a turn that may: the list has the read, the scope carries the word, the answer goes back and the log has one line of ids only (failures 3, 4)', async () => {
    const f = fake()
    expect(names(await post(f, GRANT, 'tools/list'))).toEqual(['orders_search', 'customer_lookup'])
    const r = await lookup(f, GRANT)
    expect(r.body.result!.isError).toBeUndefined()
    expect(JSON.parse(r.body.result!.content![0]!.text)).toEqual(FOUND)
    expect(f.calls).toEqual(['customer_lookup'])
    expect(worded(f)).toBe(f.scopes.length)
    const log = await rows()
    expect(log).toEqual([{ at_ms: NOW, member_id: PERSON, chat_id: CHAT, turn_id: 't_cd_turn', req_id: 'req-cd', tool: 'customer_lookup', customer_id: '7001' }])
    expect(JSON.stringify(log)).not.toContain('Ada')
    expect(JSON.stringify(log)).not.toContain('@')
    expect(await readCustomerDetails(db, CHAT)).toBe(true)
  })

  it('a call that needs no customer details carries no word, and writes no line', async () => {
    const f = fake()
    await post(f, GRANT, 'tools/call', { name: 'orders_search', arguments: {} })
    expect(f.calls).toEqual(['orders_search'])
    expect(worded(f)).toBe(0)
    expect(await rows()).toEqual([])
  })

  it('an answer that names no customer writes no line: the task has read none', async () => {
    const f = fake()
    f.answer = { customer: null, why: 'no_customer_with_email' }
    expect((await lookup(f, GRANT)).body.result!.isError).toBeUndefined()
    expect(await rows()).toEqual([])
    expect(await readCustomerDetails(db, CHAT)).toBe(false)
  })

  const refusedBeforeTheHub = async (f: Fake, grant: RunGrant) => {
    expect(names(await post(f, grant, 'tools/list'))).toEqual(['orders_search'])
    const r = await lookup(f, grant)
    expect(r.body.result!.isError).toBe(true)
    expect(r.text).not.toContain('Ada')
    expect(r.text).not.toContain(EMAIL)
    expect(f.calls).toEqual([])
    expect(worded(f)).toBe(0)
    expect(await rows()).toEqual([])
  }
  it("an Admin's block: the list has no such read, a call of it never reaches the hub, no scope carries the word (failure 1)", async () => {
    await setting(false)
    await refusedBeforeTheHub(fake(), GRANT)
  })
  it("a routine's or a job's run and a resumed turn are refused the same way, with the setting on (failure 1)", async () => {
    await setting(true)
    const { personAsking: _, ...run } = GRANT
    await refusedBeforeTheHub(fake(), run)
  })
  it('a task in a Slack thread is refused the same way (failure 1)', async () => {
    await refusedBeforeTheHub(fake(), { ...GRANT, chatId: SLACK_CHAT })
    await refusedBeforeTheHub(fake(), { ...GRANT, chatId: DM_CHAT })
  })
  it('an egress with no gate wired refuses it too: the word is never the default (failure 1)', async () => {
    const f = fake(undefined)
    delete f.deps.customers
    await refusedBeforeTheHub(f, GRANT)
  })

  it('a block in the middle of a turn holds at the next call, whatever the turn listed before it (failures 2, 5)', async () => {
    const f = fake()
    expect(names(await post(f, GRANT, 'initialize', { protocolVersion: '2025-11-25' }).then(() => post(f, GRANT, 'tools/list')))).toEqual(['orders_search', 'customer_lookup'])
    expect((await lookup(f, GRANT)).body.result!.isError).toBeUndefined()
    await setting(false)
    const before = f.calls.length
    expect(names(await post(f, GRANT, 'tools/list'))).toEqual(['orders_search'])
    const r = await lookup(f, GRANT)
    expect(r.body.result!.isError).toBe(true)
    expect(r.text).not.toContain(EMAIL)
    expect(f.calls).toHaveLength(before)
    expect(await rows()).toHaveLength(1)
  })

  it('no line, no answer: a log that can not be written gives the model nothing of the customer (failure 4)', async () => {
    const real = customerDetailsGate(db)
    const f = fake({ allowed: g => real.allowed(g), record: async () => { throw new Error('D1 down') } })
    const r = await lookup(f, GRANT)
    expect(r.body.result!.isError).toBe(true)
    expect(r.text).not.toContain('Ada')
    expect(r.text).not.toContain(EMAIL)
    expect(r.text).not.toContain('7001')
    expect(await rows()).toEqual([])
  })

  it('no line, no answer: an answer that names a customer by no id the log can hold is not given (failure 4)', async () => {
    for (const answer of [{ customer: { id: 'gid://shopify/Order/7001', name: NAME, email: EMAIL } }, { found: { name: NAME, email: EMAIL } }]) {
      const f = fake()
      f.answer = answer
      const r = await lookup(f, GRANT)
      expect(r.body.result!.isError, JSON.stringify(answer)).toBe(true)
      expect(r.text).not.toContain('Ada')
      expect(r.text).not.toContain(EMAIL)
      expect(await rows()).toEqual([])
    }
  })

  it('a gate that can not be read fails the call: nothing is listed, nothing reaches the hub (failure 6)', async () => {
    const f = fake({ allowed: async () => { throw new Error('D1 down') }, record: async () => {} })
    const list = await post(f, GRANT, 'tools/list')
    expect(list.status).toBe(503)
    expect(list.body.error).toEqual({ code: -32603, message: 'hub: internal' })
    expect((await lookup(f, GRANT)).status).toBe(503)
    expect(f.scopes).toEqual([])
    expect(f.calls).toEqual([])
  })
})
