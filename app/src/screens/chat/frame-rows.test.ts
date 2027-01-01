// What a card on Approvals says in its one height. Ways it could break, written first:
//  - a row is dropped, moved out of the server's order, or a warning is counted as one of the three;
//  - a card that moves money, reaches a customer or can't be undone counts as harmless, so a yes covers a line nobody saw;
//  - a price row says its product twice, or a text that holds an arrow is drawn as a price.
import { fc, test as prop } from '@fast-check/vitest'
import { describe, expect, test } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { frameRisk, frameRows, frameWarnings, isRisky, messageOf, oneFact } from './frame-rows'

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'waiting', title: 'Tag order 1', lines: ['Tag: VIP'], tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1,
  reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_A', askedAt: at(1000), serverNow: at(2000), can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})
const words = (c: ActionCard) => frameRows(c).map(r => (r.kind === 'line' ? r.text : r.kind === 'input' ? `${r.label}: ${r.value}` : [r.view.ref, r.view.main].filter(Boolean).join(' ')))

describe('the rows', () => {
  prop.prop([fc.array(fc.stringMatching(/^[a-z]{1,12}$/), { maxLength: 9 })], { numRuns: runs('default') })('every line of the server is a row, in its order', lines => {
    expect(words(card({ lines }))).toEqual(lines)
  })
  test('a custom tool’s inputs are rows in the order it sent them, none moved up', () => {
    const c = card({ guardrail: 'unreviewed', lines: ['note: "hello"', 'to: "ada@example.test"', 'amount: 40'] })
    expect(frameRows(c).map(r => r.kind === 'input' && r.value)).toEqual(['hello', 'ada@example.test', '40'])
  })
  test('a missing price is a warning, never a row', () => {
    const c = card({ guardrail: 'money', lines: ['Model: fast'], spend: { makes: 'image' } as unknown as ActionCard['spend'] })
    for (const w of frameWarnings(c)) expect(words(c).join()).not.toContain(w)
  })
})

describe('one fact, or a message', () => {
  const price = (lines: string[]) => frameRows(card({ title: 'Change prices on product 5001', lines, detail: { rows: [{ ref: 'Product 5001', product: 'Trail tee' }, { ref: 'Variant 7001', product: 'Trail tee, M' }] } }))
  test('a single price shows as it was and as it will be, its product named once', () => {
    const rows = price(['Variant 7001: $32.00 → $22.40'])
    expect(oneFact(rows, 1)).toEqual({ change: { from: '$32.00', to: '$22.40' }, of: 'Trail tee, M, 30% lower' })
    expect(oneFact(rows, 2)).toBeNull()
  })
  test('a short line is large; a long one, and any post to Slack, is a message; an arrow in a text is only text', () => {
    const long = 'Order 4821 was released on Nov 12 and still shows as not picked.'
    expect(oneFact(frameRows(card({ lines: ['10% off'] })), 1)).toEqual({ text: '10% off' })
    expect(messageOf(card(), frameRows(card({ lines: [long] })))).toBe(long)
    expect(messageOf(card({ tool: { accountId: 'slack:bot', label: 'Slack' } }), frameRows(card({ lines: ['Move it: $5 → $4'] })))).toBe('Move it: $5 → $4')
    expect(frameRows(card({ lines: ['Move it: $5 → $4'] }))).toEqual([{ kind: 'line', text: 'Move it: $5 → $4' }])
  })
})

describe('whether a yes needs every row in view', () => {
  test.each<[string, Partial<ActionCard>, boolean]>([
    ['a tag', {}, false], ['many tags', { guardrail: 'bulk' }, false], ['a count over its limit', { guardrail: 'count' }, false],
    ['money', { movesMoney: true }, true], ['a refund', { guardrail: 'money' }, true], ['a customer', { reachesCustomer: true }, true], ['one not taken back', { reversible: false }, true],
    ['access', { guardrail: 'access' }, true], ['a custom tool', { guardrail: 'unreviewed' }, true], ['bulk that reaches customers', { guardrail: 'bulk', reachesCustomer: true }, true],
  ])('%s: %s', (_, o, risky) => { expect(isRisky(card(o))).toBe(risky) })
  test('the risk stands beside Show all without its full stop', () => {
    expect(frameRisk(card({ reversible: false }))).toMatch(/[^.]$/)
    expect(frameRisk(card())).toBeNull()
  })
})
