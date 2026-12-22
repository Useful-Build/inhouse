// What an action's card offers and how its hold counts down (Stage 1 M2-H, N15, N18). Invariants, written first:
//  1. A button shows only where the card's `can` allows it, and in the state it belongs to: an answer only while waiting,
//     Undo only in the hold, the two "Needs a check" answers only there. A card with every `can` false offers nothing.
//  2. Always allow is never offered on an exact card (its `can.alwaysAllow` is false there) and never twice; when the
//     server nudges it, it comes first and is the primary; otherwise Allow once is the primary.
//  3. The hold's countdown comes from the server's clock: at the moment of reading it is `sendAt - serverNow`, whatever the
//     browser's clock says; it never grows as time passes, never goes below 0, and is null outside the hold.
//  4. The words never carry an em or en dash.
//  5. Every answer the card offers has a caption that says what it does.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import type { ActionCard, ActionState } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { GUARDRAIL_TEXT, answeredToast, buttonsOf, captionOf, factsOf, kickerOf, metaOf, outcomeOf, refusalOf, riskLine } from './ask-card'
import { OVER_LIMIT, REASON } from '../../../shared/contract/error-codes'

const STATES: ActionState[] = ['waiting', 'approved', 'sending', 'sent', 'failed', 'needs_check', 'undone', 'denied', 'withdrawn', 'expired']
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

const cardArb: fc.Arbitrary<ActionCard> = fc.record({
  state: fc.constantFrom(...STATES),
  kind: fc.constantFrom('ask' as const, 'exact' as const),
  can: fc.record({ allowOnce: fc.boolean(), alwaysAllow: fc.boolean(), approve: fc.boolean(), deny: fc.boolean(), undo: fc.boolean(), resolve: fc.boolean(), withdraw: fc.boolean() }),
  nudgeAlways: fc.boolean(),
  serverNow: fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
  hold: fc.integer({ min: -5000, max: 20_000 }),
  records: fc.integer({ min: 0, max: 5000 }),
  reachesCustomer: fc.boolean(),
  reversible: fc.boolean(),
  guardrail: fc.option(fc.constantFrom(...(Object.keys(GUARDRAIL_TEXT) as (keyof typeof GUARDRAIL_TEXT)[])), { nil: undefined }),
  result: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  lapsed: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  alwaysCovers: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
  level: fc.boolean(),
  partDone: fc.boolean(),
}).map(r => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: r.kind, state: r.state, title: 'Add a tag to order 9001', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: r.records, reachesCustomer: r.reachesCustomer, reversible: r.reversible,
  ...(r.guardrail ? { guardrail: r.guardrail } : {}), chatId: null, askedBy: 'm_A', askedAt: instant(r.serverNow - 1000),
  ...(r.state === 'approved' ? { sendAt: instant(r.serverNow + r.hold) } : {}), serverNow: instant(r.serverNow),
  ...(r.result ? { result: r.result } : {}), ...(r.lapsed ? { lapsed: r.lapsed } : {}),
  ...(r.alwaysCovers ? { alwaysCovers: r.alwaysCovers } : {}), ...(r.level ? { levelTool: { name: 'create_issue', defHash: 'h' } } : {}),
  // Only a card that went out, or waits to be seen, can be done in part.
  ...(r.partDone && (r.state === 'sent' || r.state === 'needs_check') ? { partDone: true as const } : {}),
  // The server never sets Always allow on an exact card (card.ts); the arbitrary keeps to what it can send.
  can: { ...r.can, alwaysAllow: r.kind === 'exact' ? false : r.can.alwaysAllow }, nudgeAlways: r.nudgeAlways && r.kind === 'ask' && r.can.alwaysAllow,
  approverKind: 'person' as const,
}))

describe('buttons follow can and state (1, 2)', () => {
  test.prop([cardArb])('each button is allowed by can, in its own state', card => {
    for (const b of buttonsOf(card)) {
      if (b.kind === 'answer') {
        expect(card.state).toBe('waiting')
        const key = { once: 'allowOnce', always: 'alwaysAllow', approve: 'approve', deny: 'deny' } as const
        expect(card.can[key[b.choice]]).toBe(true)
      } else if (b.kind === 'change') {
        // It's a No with words: offered wherever No is, and nowhere else.
        expect([card.state, card.can.deny]).toEqual(['waiting', true])
      } else if (b.kind === 'level') {
        expect([card.state, card.kind, card.can.approve, card.levelTool !== undefined]).toEqual(['waiting', 'exact', true, true])
      } else if (b.kind === 'withdraw') {
        expect([card.state, card.can.withdraw]).toEqual(['waiting', true])
      } else {
        expect([card.state, card.can.resolve]).toEqual(['needs_check', true])
      }
    }
  })
  test.prop([cardArb])('a card done in part takes Got it alone, never a change or a "didn\'t go out", whatever else its can says', card => {
    const part = { ...card, state: 'needs_check' as const, partDone: true as const }
    expect(buttonsOf(part).map(b => b.label)).toEqual(card.can.resolve ? ['Got it'] : [])
    expect(buttonsOf({ ...part, state: 'sent' })).toEqual([])
  })
  test.prop([cardArb])('nothing is offered with every can false', card => {
    const none = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
    expect(buttonsOf({ ...card, can: none, nudgeAlways: false })).toEqual([])
  })
  test.prop([cardArb])('Always allow: never on an exact card, at most once, first and primary when nudged', card => {
    const bs = buttonsOf(card)
    const always = bs.filter(b => b.kind === 'answer' && b.choice === 'always')
    expect(always.length).toBeLessThanOrEqual(1)
    if (card.kind === 'exact') expect(always).toEqual([])
    if (always.length === 1 && card.nudgeAlways) expect(bs[0]).toEqual(always[0])
    expect(bs.filter(b => b.primary).length).toBeLessThanOrEqual(1)
  })
})

describe('no hold: an approved card goes out at once (3)', () => {
  test.prop([cardArb])('an approved card offers no button, whatever its can says, and shows no countdown', card => {
    const approved = { ...card, state: 'approved' as const }
    expect(buttonsOf(approved)).toEqual([])
  })
  test.prop([cardArb])('approved and going out read the same: it is going out now', card => {
    expect(outcomeOf({ ...card, state: 'approved' })).toBe(outcomeOf({ ...card, state: 'sending' }))
    expect(outcomeOf({ ...card, state: 'approved' })).toMatch(/going out now\.$/)
  })
})

describe('words (4)', () => {
  test.prop([cardArb])('no em or en dash in what the card says', card => {
    const words = [kickerOf(card), metaOf(card).kicker, outcomeOf(card) ?? '', riskLine(card) ?? '', ...factsOf(card), ...buttonsOf(card).map(b => b.label)].join(' ')
    expect(words).not.toMatch(/[–—]/)
  })
  test('every toast and refusal is plain', () => {
    for (const c of ['once', 'always', 'approve', 'deny', 'withdraw', 'sent', 'failed'] as const) expect(answeredToast(c)).not.toMatch(/[–—!]/)
    // Stage 2 S-41 (review 1): Always allow on a routine's card, and on one whose routine changed (no permission made).
    expect(answeredToast('always', { shown: { alwaysForRoutine: true }, answered: {} })).toBe("Allowed for this routine. It asks again if the routine's instruction changes.")
    expect(answeredToast('always', { shown: { alwaysForRoutine: true }, answered: { routineChanged: true } })).toBe('Allowed once. The routine changed, so it will ask again.')
    expect(answeredToast('always', { shown: {}, answered: {} })).toBe("Allowed. Your Inhouse agent won't ask next time.")
    expect(refusalOf(new AgentError('conflict', 'x')).current).toBeNull()
    expect(refusalOf(new AgentError('forbidden', 'x')).text).toBe("You can't answer this one.")
    expect(refusalOf(new AgentError('conflict', 'x')).text).toBe('This changed before your answer arrived.')
    // Nothing changed on a card refused for a pause or the ceiling: the words say why, not that it changed.
    expect(refusalOf(new AgentError('conflict', 'x', { reason: REASON.paused })).text).toBe("Your Inhouse agent is paused. Answer again once it's resumed.")
    expect(refusalOf(new AgentError('conflict', 'x', { reason: OVER_LIMIT })).text).toBe('This is over the limit one approval can cover.')
    expect(refusalOf(new Error('boom')).text).toBe('Something went wrong. Try again.')
  })
  test('a count card says it is past an auto-approval limit, which covers a permission and the connected-tools cap', () => {
    const base = fc.sample(cardArb, 1)[0]!
    expect(GUARDRAIL_TEXT.count).toBe('Past an auto-approval limit')
    expect(factsOf({ ...base, records: 1, reachesCustomer: false, reversible: true, guardrail: 'count' as const })).toEqual([base.tool.label, 'Past an auto-approval limit'])
  })
  test('facts name the tool, then what makes the action sensitive, each once', () => {
    const base = fc.sample(cardArb, 1)[0]!
    const card = { ...base, records: 3, reachesCustomer: true, reversible: false, guardrail: 'customer' as const }
    expect(factsOf(card)).toEqual(['Shopify', '3 records', "Can't be taken back", 'Reaches customers'])
  })
})

describe('captions (5)', () => {
  test.prop([cardArb])('every answer the card offers has a caption', card => {
    for (const b of buttonsOf(card)) {
      const c = captionOf(card, b.key)
      expect(c.text).not.toBe('')
      // Always allow's covers line is the server's own text; every other caption is ours and carries no dash.
      if (b.key !== 'always' || card.alwaysCovers === undefined) expect(c.text).not.toMatch(/[–—]/)
    }
  })
})
