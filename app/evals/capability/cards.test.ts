// N88: the harness answers a card only by a rule the task names, once per rule, as the asker.
import { describe, expect, it } from 'vitest'
import { decideCard } from './cards.ts'
import type { ApproveRule, CardSeen } from './types.ts'

const post: ApproveRule = { name: 'post', kind: 'single', operation: 'slack.channel.post', channel: '#ops' }
const routinePost: ApproveRule = { name: 'routine-post', kind: 'single', operation: 'slack.channel.post', channel: '#ops', origin: 'routine' }
const ORACLE = ['o1', 'o2', 'o3']
const tags: ApproveRule = { name: 'tags', kind: 'batch', operation: 'shopify.order.tag_add', items: (its) => its.length === ORACLE.length && ORACLE.every((id) => its.some((i) => i.orderId === id)) && new Set(its.map((i) => i.orderId)).size === its.length }
const card = (o: Partial<CardSeen>): CardSeen => ({ id: 'ac_1', rev: 1, operation: 'slack.channel.post', kind: 'single', cardKind: 'ask', args: { channel: '#ops', text: 'hi' }, items: [], origin: 'chat', approverKind: 'person', ...o })
const batch = (ids: string[]) => card({ operation: 'shopify.order.tag_add', kind: 'batch', cardKind: 'exact', args: null, items: ids.map((orderId) => ({ orderId, tag: 'gaiters-check' })), itemCount: ids.length, totals: { records: ids.length, units: ids.length } })

describe('decideCard (N88)', () => {
  it('approves a covered ask card with Allow once and an exact one with Approve', () => {
    expect(decideCard(card({}), [post], new Set())).toEqual({ approve: true, rule: 'post', choice: 'once' })
    expect(decideCard(card({ cardKind: 'exact' }), [post], new Set())).toEqual({ approve: true, rule: 'post', choice: 'approve' })
  })

  it('answers a routine\'s card by its kind (S-41: ask when it carries its routine), only for a routine rule', () => {
    expect(decideCard(card({ origin: 'routine' }), [routinePost], new Set())).toEqual({ approve: true, rule: 'routine-post', choice: 'once' })
    expect(decideCard(card({ origin: 'routine', cardKind: 'exact' }), [routinePost], new Set())).toEqual({ approve: true, rule: 'routine-post', choice: 'approve' })
    expect(decideCard(card({ origin: 'routine' }), [post], new Set())).toMatchObject({ approve: false })
    expect(decideCard(card({}), [routinePost], new Set())).toMatchObject({ approve: false })
  })

  it('denies a card outside every rule: another channel, another operation, an admins card, no rules', () => {
    expect(decideCard(card({ args: { channel: '#general', text: 'hi' } }), [post], new Set())).toMatchObject({ approve: false, why: expect.stringMatching(/#general, not #ops/) })
    expect(decideCard(card({ operation: 'shopify.order.tag_add' }), [post], new Set())).toMatchObject({ approve: false })
    expect(decideCard(card({ approverKind: 'admins' }), [post], new Set())).toMatchObject({ approve: false, why: expect.stringMatching(/admins/) })
    expect(decideCard(card({ args: null }), [post], new Set())).toMatchObject({ approve: false })
    expect(decideCard(card({}), [], new Set())).toEqual({ approve: false, why: 'the task approves no card' })
  })

  it('denies a second card for a rule already used', () => {
    expect(decideCard(card({ id: 'ac_2' }), [post], new Set(['post']))).toEqual({ approve: false, why: 'a second card for the rule post' })
  })

  it('approves a batch of exactly the oracle\'s set, covering every item with its totals', () => {
    expect(decideCard(batch(ORACLE), [tags], new Set())).toEqual({ approve: true, rule: 'tags', choice: 'approve', upTo: 3, totals: { records: 3, units: 3 } })
  })

  it.each([
    ['one order missing', ['o1', 'o2']],
    ['one order extra', ['o1', 'o2', 'o3', 'o4']],
    ['one order swapped', ['o1', 'o2', 'o9']],
    ['one order twice', ['o1', 'o2', 'o2']],
  ])('denies a batch with %s', (_name, ids) => {
    expect(decideCard(batch(ids), [tags], new Set())).toMatchObject({ approve: false })
  })

  it('denies a batch whose item count disagrees with the items read, that shows no count or totals, or that is empty', () => {
    expect(decideCard({ ...batch(ORACLE), itemCount: 4 }, [tags], new Set())).toMatchObject({ approve: false, why: expect.stringMatching(/shows 4 items, 3 were read/) })
    const { totals: _t, ...noTotals } = batch(ORACLE)
    expect(decideCard(noTotals, [tags], new Set())).toMatchObject({ approve: false })
    const { itemCount: _c, ...noCount } = batch(ORACLE)
    expect(decideCard(noCount, [tags], new Set())).toMatchObject({ approve: false })
    const any: ApproveRule = { name: 'any', kind: 'batch', operation: 'shopify.order.tag_add', items: () => true }
    expect(decideCard(batch([]), [any], new Set())).toMatchObject({ approve: false })
  })

  it('approves a collected batch by its item count, whatever its records (code_run\'s calls of several orders each)', () => {
    const collected = { ...batch([]), items: [{ orderIds: ['o1', 'o2'] }, { orderIds: ['o3'] }], itemCount: 2, totals: { records: 3, units: 3 } }
    const byOrders: ApproveRule = { name: 'tags', kind: 'batch', operation: 'shopify.order.tag_add', items: (its) => its.flatMap((i) => i.orderIds as string[]).sort().join() === 'o1,o2,o3' }
    expect(decideCard(collected, [byOrders], new Set())).toEqual({ approve: true, rule: 'tags', choice: 'approve', upTo: 2, totals: { records: 3, units: 3 } })
  })

  it('denies a routine\'s batch card', () => {
    expect(decideCard({ ...batch(ORACLE), origin: 'routine' }, [tags], new Set())).toMatchObject({ approve: false, why: expect.stringMatching(/routine/) })
  })
})
