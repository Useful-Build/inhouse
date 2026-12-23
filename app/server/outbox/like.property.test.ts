// `like` on a card (like.ts), over random stored rows of every operation. Ways it can go wrong, written first:
//  L1. a card that must be answered alone carries it (money, a spend, a guardrail, can't be taken back, reaches a customer,
//      a batch, an unreviewed tool), or one this viewer can't answer now does;
//  L2. two cards share a key though something besides their record differs (the operation, the account, any argument);
//  L3. two cards alike in all but their record don't share one, so nothing ever groups.
// The oracle reads the drawn row with literals of its own, never shared/alone.ts.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import type { ActionCard } from '../../shared/contract/actions.ts'
import { cardOf } from './card.ts'
import { groupCard } from './group/card.ts'
import { OPERATIONS } from './operations/index.ts'
import type { WriteOperationKey } from './operations/types.ts'
import type { OutboxActionRow } from './types.ts'

const NOW = 1_800_000_000_000
const ME = 'm_like_me'
const gid = (kind: string) => fc.integer({ min: 1, max: 3 }).map(n => `gid://shopify/${kind}/${n}`)
const orders = fc.uniqueArray(gid('Order'), { minLength: 1, maxLength: 2 })
const tags = fc.constantFrom(['VIP'], ['vip'], ['VIP', 'Gift'], ['Gift', 'VIP'])
const stock = { inventoryItemId: gid('InventoryItem'), locationId: gid('Location'), quantity: fc.integer({ min: 1, max: 2 }) }

/** The operations whose cards can be alike, each with the argument that names its record. */
const RECORD: Partial<Record<WriteOperationKey, string>> = {
  'shopify.order.tag_add': 'orderIds', 'shopify.order.tag_remove': 'orderIds', 'shopify.inventory.restock': 'inventoryItemId',
  'shopify.product.stop_overselling': 'variantId', 'shopify.product.allow_overselling': 'variantId',
}
const ARGS: { readonly [K in WriteOperationKey]?: fc.Arbitrary<Record<string, unknown>> } = {
  'shopify.order.tag_add': fc.record({ orderIds: orders, tags }), 'shopify.order.tag_remove': fc.record({ orderIds: orders, tags }),
  'shopify.inventory.restock': fc.record({ ...stock, reason: fc.constantFrom('restock', 'received') }),
  'shopify.inventory.reduce': fc.record({ ...stock, reason: fc.constant('damaged') }),
  'shopify.product.stop_overselling': fc.record({ variantId: gid('ProductVariant') }), 'shopify.product.allow_overselling': fc.record({ variantId: gid('ProductVariant') }),
  'mcp.tool.call': fc.constant({ tool: 'write', arguments: { text: 'hi' } }),
}
const KEYS = Object.keys(OPERATIONS) as WriteOperationKey[]

interface Drawn { op: WriteOperationKey; args: Record<string, unknown>; account: string; guardrail: string | null; mine: boolean; open: boolean; batch: boolean; spend: boolean; money: boolean; exact: boolean }
const drawn: fc.Arbitrary<Drawn> = fc.oneof({ weight: 3, arbitrary: fc.constantFrom(...KEYS.filter(k => k in RECORD)) }, { weight: 1, arbitrary: fc.constantFrom(...KEYS) }).chain(op => fc.record({
  op: fc.constant(op), args: ARGS[op] ?? fc.constant({ any: 1 }), account: fc.constantFrom('shopify:a', 'shopify:b'),
  guardrail: fc.oneof({ weight: 5, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: fc.constantFrom('money', 'customer', 'destructive', 'access', 'bulk', 'count', 'unreviewed', 'browser') }),
  mine: rarelyNot(), open: rarelyNot(), batch: rarely(), spend: rarely(), money: rarely(), exact: fc.boolean(),
}))
function rarely() { return fc.integer({ min: 0, max: 9 }).map(n => n === 0) }
function rarelyNot() { return rarely().map(x => !x) }

function card(d: Drawn, id: string): ActionCard {
  const row = {
    id, rev: 1, state: d.open ? 'waiting' : 'denied', verdict: d.exact || d.guardrail !== null ? 'exact' : 'ask', guardrail: d.guardrail, origin: 'chat', via: 'tool',
    asked_by: d.mine ? ME : 'm_like_other', approver: d.mine ? ME : 'm_like_other', approver_kind: 'person', chat_id: 'c_like', tool_use_id: null, routine_id: null, kind: d.batch ? 'batch' : 'single',
    account_id: d.op === 'mcp.tool.call' ? 'mcp:notes' : d.account, account_gen: 1, operation: d.op, records: 1, units: 1, items_n: d.batch ? 1 : 0,
    scope_json: JSON.stringify({ tool: 'write', defHash: 'b'.repeat(64) }), args_json: JSON.stringify(d.args), detail_json: null, result_json: null, lapsed_reason: null, change_note: null, grant_id: null,
    send_at_ms: null, approved_at_ms: null, final_at_ms: null, created_at_ms: NOW, expires_at_ms: NOW + 1000,
    card_json: JSON.stringify({ title: 'A change', lines: [], label: 'Shopify', nudge: false, always: { what: 'changing it' }, ...(d.spend || d.money ? { spend: { makes: 'image', ...(d.money ? { money: true } : {}) } } : {}) }),
  } as unknown as OutboxActionRow
  return cardOf(row, { memberId: ME, role: 'member' }, NOW, d.batch ? { firstLines: ['x'], firstRows: [{ ref: '', change: 'x' }], firstDetails: [null], same: null, failed: 0 } : undefined)
}

const mayGroup = (d: Drawn): boolean => d.op in RECORD && d.guardrail === null && d.mine && d.open && !d.batch && !d.spend && !d.money
const withoutRecord = (d: Drawn) => ({ op: d.op, account: d.account, rest: Object.fromEntries(Object.entries(d.args).filter(([k]) => k !== RECORD[d.op])) })
const equal = (a: unknown, b: unknown) => { try { expect(a).toEqual(b); return true } catch { return false } }

describe('like requests', () => {
  test.prop([drawn, drawn], { numRuns: runs('default') })('only a card that may be answered with others is marked, and two share a mark exactly when all but their record is the same (L1 to L3)', (a, b) => {
    const [x, y] = [card(a, 'ac_like0000000000000000a0'), card(b, 'ac_like0000000000000000b0')]
    expect(x.like !== undefined).toBe(mayGroup(a))
    expect(y.like !== undefined).toBe(mayGroup(b))
    if (x.like && y.like) expect(x.like.key === y.like.key).toBe(equal(withoutRecord(a), withoutRecord(b)))
  })

  const tag = (order: number, name = 'VIP'): Drawn => ({ op: 'shopify.order.tag_add', args: { orderIds: [`gid://shopify/Order/${order}`], tags: [name] }, account: 'shopify:a', guardrail: null, mine: true, open: true, batch: false, spend: false, money: false, exact: false })

  test('two orders with one tag are alike, another tag is not', () => {
    expect(card(tag(1), 'ac_like0000000000000000a0').like).toEqual(card(tag(2), 'ac_like0000000000000000b0').like)
    expect(card(tag(1), 'ac_like0000000000000000a0').like?.key).not.toBe(card(tag(1, 'Gift'), 'ac_like0000000000000000b0').like?.key)
  })

  test("a whole fix never carries its first step's mark", () => {
    const own = card(tag(1), 'ac_like0000000000000000a0')
    expect(own.like).toBeDefined()
    expect(groupCard(own, [{ state: 'waiting', done: 0, group_step: 1 } as never], [own])).not.toHaveProperty('like')
  })

  test("only these operations name a record, each its own", () => {
    for (const e of Object.values(OPERATIONS)) expect(e.recordArg, e.key).toBe(RECORD[e.key])
  })
})
