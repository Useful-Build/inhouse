// A purchase order through the `actions` route and back to the agent. Ways it can fail:
//  1. the tool is listed before the store's stock was read, or asks for more than the products and how many;
//  2. an order nobody can make yet makes a card, or asks the hub about an account it doesn't have;
//  3. the agent is told the order "went out", or isn't told to write the message to the supplier.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { auditText } from '../../shared/audit-text.ts'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { ASKER, fresh, outbox, rowOf, world } from '../outbox/test-support.ts'
import { enabledOperations } from '../prompt/connected.ts'
import { ORDER_NEXT, outcome } from '../prompt/outcome.ts'
import { readStock, sendOrder, variant } from '../stock/testing/support.ts'
import { callAction, handleActions } from './actions.ts'
import type { ActionsRouteDeps } from './actions.ts'

const db = env.DB
const T0 = Date.parse('2026-11-16T12:30:00Z')
const CHAT = 'c_po_route'
const TOOL = 'purchase_order_create'
const grant = (turnId: string): RunGrant => ({
  turnId, runId: 'r_po', chatId: CHAT, memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000d2', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
})
function setup() {
  const rpc = new FakeBrandAgentRpc()
  const clock = { now: T0 }
  const turnId = `t_po_${fresh('t')}`
  rpc.admitActionAnswer = () => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_po', chatId: CHAT, ownerId: ASKER, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: true, untilMs: T0 + 165_000 }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = []
  const w = { rpc, turnId, tick: null as ((now: number) => Promise<void>) | null }
  const deps: ActionsRouteDeps = { db, rpc, now: () => clock.now, requestId: () => fresh('req'), log: () => {}, sleep: async ms => { clock.now += ms; await w.tick?.(clock.now) } }
  return Object.assign(w, { deps })
}
const tools = async (w: ReturnType<typeof setup>) => {
  const res = await handleActions(new Request('http://egress.internal/actions/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), grant(w.turnId), w.deps)
  return ((await res.json()) as { result: { tools: { name: string; inputSchema: { properties: object } }[] } }).result.tools
}
const lines = [{ variant_id: variant(1), quantity: 996 }]
const read = (cost: number | undefined) => readStock(T0, [{ id: 1, sku: 'RIDGE-30', title: 'Ridge 30L Pack', sold: 294, available: 190, vendor: 'Kestrel Supply', ...(cost === undefined ? {} : { cost }) }])

beforeEach(async () => {
  await world(db)
  await db.batch(['purchase_order_lines', 'purchase_orders', 'product_supply', 'stock_sales_days', 'stock_levels', 'permission_ceiling'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Stock', 1, 1)").bind(CHAT, ASKER).run()
})

describe('purchase_order_create on the actions route', () => {
  it('is offered once the stock was read, with only the products and how many to give (failure 1)', async () => {
    const w = setup()
    expect([await tools(w), await enabledOperations(db)]).toEqual([[], []])
    await read(3850)
    const [tool, ...rest] = await tools(w)
    expect([tool!.name, Object.keys(tool!.inputSchema.properties), rest]).toEqual([TOOL, ['lines', 'expected_on'], []])
    expect(await enabledOperations(db)).toEqual(['purchase_order.create'])
  })
  it('makes no card while something is missing, and says what (failure 2)', async () => {
    await read(undefined)
    const w = setup()
    expect(await callAction(grant(w.turnId), TOOL, { lines, expected_on: '2026-11-30' }, w.deps)).toMatchObject({ isError: true, structuredContent: { error: 'invalid_args', message: expect.stringContaining("there's no unit cost for Ridge 30L Pack") } })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first('n')).toBe(0)
  })
  it('waits for the yes, and then tells the agent the order was made and what to write (failures 2, 3)', async () => {
    await read(3850)
    const w = setup()
    w.tick = async now => {
      const row = await db.prepare('SELECT id, rev, state FROM outbox_actions').first<{ id: string; rev: number; state: string }>()
      if (row?.state === 'waiting') await outbox(db, () => now).answer({ memberId: ASKER, role: 'member' }, row.id, { choice: 'approve', ifRev: row.rev })
      if (row?.state === 'approved') await sendOrder(row.id, now)
    }
    const r = await callAction(grant(w.turnId), TOOL, { lines, expected_on: '2026-11-30' }, w.deps)
    const { id } = (await db.prepare('SELECT id FROM outbox_actions').first<{ id: string }>())!
    expect(r.structuredContent).toMatchObject({ status: 'sent', message: `Done. PO-1 is ready. Nothing was sent to Kestrel Supply. Its file is in this task and the Library. ${ORDER_NEXT}. (approval_id: ${id})` })
    expect(await rowOf(db, id)).toMatchObject({ operation: 'purchase_order.create', account_id: 'inhouse', state: 'sent' })
    expect(w.rpc.calls.map(c => c.method)).not.toContain('hubAccounts')
  })
  it('says the same in a later turn, and never that it went out', () => {
    expect(outcome('sent', 'PO-1 is ready.', false, null, true)).toBe(`was made (PO-1 is ready.). ${ORDER_NEXT}`)
    expect(outcome('failed', null, false, 'upstream_unavailable', true)).toBe("wasn't made, and nothing was saved")
  })
  it('the activity log names it as what it is', () => {
    expect(auditText({ action: 'action.requested', actionId: `ac_${'A'.repeat(22)}`, verdict: 'exact', operation: 'purchase_order.create', guardrail: 'money', origin: 'chat', records: 1, units: 1 }, () => null)).toMatchObject({ detail: 'Make a purchase order: needs an exact approval, it commits the brand to a purchase' })
  })
})
