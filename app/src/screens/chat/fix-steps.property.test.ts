// What each step of a whole fix says, for any card the server can send. Ways it could lie, written first:
//  1. a step, or the card, says Done when it isn't: failed, unclear, partly done, or never run;
//  2. a done step that sent nothing (it was already so) doesn't say it, or a step that failed, is unclear, was partly done or was stopped hides the server's reason;
//  3. the card is approved as if it were one change: its button or its answer doesn't name how many steps it showed, or it
//     offers Always allow, a level or Undo;
//  4. a step partly done could be marked as not sent;
//  5. something that can't be taken back, reaches customers or moves money isn't said before the yes, with its step;
//  6. the words carry an em or en dash.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { ActionCardSchema, ActionStepStateSchema } from '../../../shared/contract/actions'
import type { ActionCard, ActionState, ActionStep } from '../../agent/types'
import { buttonsOf, captionOf, coversOf, kickerOf, kickerTone, metaOf, outcomeOf, answeredAs } from './ask-card'
import { stepAsks, stepLine, stepsRisk, stepStatus } from './fix-steps'

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const id = (n: number) => `ac_${String(n).padStart(22, 'A')}`
const words = fc.constantFrom('Sent.', 'It didn’t go out.', 'The tool refused it.', 'The order was already on hold in Shopify.', 'Sent. 1 of 2 went out')
const stepArb = fc.record({
  state: fc.constantFrom(...ActionStepStateSchema.options), partDone: fc.boolean(), result: words, lapsed: fc.option(words, { nil: undefined }),
  records: fc.integer({ min: 1, max: 40 }), reachesCustomer: fc.boolean(), reversible: fc.boolean(), money: fc.boolean(),
  batch: fc.option(fc.integer({ min: 0, max: 2 }), { nil: undefined }), label: fc.constantFrom('Shopify', 'Gorgias'), canResolve: fc.boolean(),
})
/** The group's state from its steps, as group/read.ts works it out. */
function groupState(steps: readonly ActionStep[]): ActionState {
  const n = (s: ActionStep['state']) => steps.filter(x => x.state === s).length
  if (n('waiting') === steps.length) return 'waiting'
  if (n('queued') === steps.length) return 'approved'
  if (n('sending') > 0 || (n('queued') > 0 && n('needs_check') === 0)) return 'sending'
  if (n('needs_check') > 0) return 'needs_check'
  return n('done') === steps.length ? 'sent' : n('not_run') === steps.length ? 'denied' : 'failed'
}
const cardArb: fc.Arbitrary<ActionCard> = fc.record({ steps: fc.array(stepArb, { minLength: 2, maxLength: 10 }), waits: fc.boolean(), admins: fc.boolean() }).map(({ steps, waits, admins }) => {
  const items = steps.map((s, i): ActionStep => {
    const state = waits ? 'waiting' as const : s.state === 'waiting' ? 'not_run' as const : s.state
    const ended = state === 'done' || state === 'failed' || state === 'needs_check'
    return {
      n: i + 1, id: id(i + 1), rev: 2, state, title: `Change ${i + 1}`, lines: [`Line ${i + 1}`], summary: `Change ${i + 1}`, tool: { accountId: `${s.label.toLowerCase()}:x`, label: s.label },
      records: s.records, reachesCustomer: s.reachesCustomer, reversible: s.reversible, canResolve: s.canResolve && state === 'needs_check', ...(s.money ? { guardrail: 'money' as const } : {}),
      ...(s.batch !== undefined ? { batch: { itemCount: 2, firstLines: ['a', 'b'], firstRows: [{ ref: 'Order 1', change: 'add VIP' }, { ref: 'Order 2', change: 'add VIP' }], totals: { records: 2, units: 2, unitsLabel: 'orders' }, ...(state === 'failed' && s.batch > 0 ? { failedCount: s.batch } : {}) } } : {}),
      ...(ended ? { result: s.result } : {}), ...(s.partDone && (state === 'failed' || state === 'needs_check') ? { partDone: true as const } : {}), ...(state === 'not_run' && s.lapsed ? { lapsed: s.lapsed } : {}),
    }
  })
  const n = (s: ActionStep['state']) => items.filter(x => x.state === s).length
  const state = groupState(items)
  return ActionCardSchema.parse({
    id: id(1), rev: 9, kind: 'exact', state, title: `${items.length} changes in Shopify`, lines: items.map(s => s.title), tool: items[0]!.tool, records: 1, reachesCustomer: false, reversible: true,
    chatId: null, askedBy: 'm_A', askedAt: instant(1000), serverNow: instant(2000), nudgeAlways: false, approverKind: admins ? 'admins' : 'person',
    can: { allowOnce: false, alwaysAllow: false, approve: state === 'waiting', deny: state === 'waiting', undo: false, resolve: false, withdraw: false },
    steps: { items, counts: { done: n('done'), failed: n('failed'), unclear: n('needs_check'), notRun: n('not_run') } },
  })
})

describe('a whole fix says what became of each step', () => {
  test.prop([cardArb])('only a step that is done says Done, and the card only when every one is (1)', card => {
    for (const s of card.steps!.items) expect(stepStatus(card, s).word === 'Done').toBe(s.state === 'done')
    const all = card.steps!.items.every(s => s.state === 'done')
    expect(kickerOf(card) === 'Done').toBe(all)
    expect(kickerTone(card) === 'good').toBe(all)
  })
  test.prop([cardArb])('a stop gives its reason and where it was (2)', card => {
    for (const s of card.steps!.items) {
      const { why, word } = stepStatus(card, s)
      if (s.state === 'failed' || s.state === 'needs_check') expect(why).toContain(s.result!.replace(/\.$/, ''))
      if (s.state === 'done') expect(why).toBe(s.result!.startsWith('Sent.') ? null : s.result)
      if (s.partDone) expect(word).toBe('Partly done')
      if (s.state === 'not_run' && card.state !== 'denied') expect([word, why]).toEqual(["Didn't run", s.lapsed ?? null])
    }
    if (card.state === 'failed' || card.state === 'needs_check') expect(kickerOf(card)).toBe(`Stopped at step ${card.steps!.items.find(s => s.state !== 'done')!.n}`)
  })
  test.prop([cardArb])('one yes, for as many steps as it showed (3)', card => {
    const n = card.steps!.items.length
    expect(buttonsOf(card).map(b => b.label)).toEqual(card.state === 'waiting' ? [`Approve all ${n} steps`, 'Change something', 'No'] : [])
    expect(coversOf(card)).toEqual({ steps: n })
    // An own card that somehow offered more is still answered as a whole.
    const more = { ...card, kind: 'ask' as const, can: { ...card.can, allowOnce: true, alwaysAllow: true }, levelTool: { name: 'x', defHash: 'h' } }
    expect(buttonsOf(more).filter(b => b.kind === 'level' || (b.kind === 'answer' && (b.choice === 'once' || b.choice === 'always')))).toEqual([])
  })
  test.prop([cardArb])('a step is settled only where this person may, and only while it is unclear (4)', card => {
    for (const s of card.steps!.items) expect(stepAsks(s)).toBe(s.canResolve && s.state === 'needs_check')
  })
  test.prop([cardArb])('before the yes, each step that reaches customers, moves money or stays done is named (5)', card => {
    const risk = stepsRisk(card)
    if (card.state !== 'waiting') { expect(risk).toBeNull(); return }
    const said = (risk ?? '').split(/(?<=\.) /)
    for (const s of card.steps!.items) {
      const own = said.find(x => (/^Steps? ([\d, and]+) /.exec(x)?.[1] ?? '').split(/, | and /).includes(String(s.n))) ?? ''
      expect([/money/.test(own), /customers/.test(own), /can't be taken back/.test(own)]).toEqual([s.guardrail === 'money', s.reachesCustomer, !s.reversible])
    }
  })
  test.prop([cardArb])('no dash in our words (6)', card => {
    const all = [kickerOf(card), metaOf(card).kicker, outcomeOf(card) ?? '', stepsRisk(card) ?? '', ...card.steps!.items.flatMap(s => [stepLine(s) ?? '', stepStatus(card, s).word ?? '']), ...buttonsOf(card).map(b => captionOf(card, b.key).text)].join(' ')
    expect(all).not.toMatch(/[–—]/)
  })
  test.prop([cardArb])('an answer shows at once on every step, and never as done', card => {
    expect(answeredAs(card, 'approved').steps!.items.every(s => s.state === 'queued')).toBe(true)
    expect(answeredAs(card, 'denied').steps!.items.every(s => s.state === 'not_run')).toBe(true)
  })
})

describe('the short line under a step', () => {
  const step = (o: Partial<ActionStep>): ActionStep => ({ n: 1, id: id(1), rev: 1, state: 'waiting', title: 'T', lines: ['First line', 'Second line'], summary: 'T', tool: { accountId: 'shopify:x', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, canResolve: false, ...o })
  const order = (n: number, customer: string) => ({ rows: [{ ref: `Order ${n}`, order: `#${n}`, customer, amount: '$20.00' }] })
  const batch = (n: number, details: boolean) => ({
    itemCount: n, firstLines: [], firstRows: Array.from({ length: Math.min(n, 10) }, (_, i) => ({ ref: `Order ${i + 1}`, change: 'add VIP' })), totals: { records: n, units: n, unitsLabel: 'orders' },
    ...(details ? { firstDetails: Array.from({ length: Math.min(n, 10) }, (_, i) => order(i + 1, `Person ${i + 1}`)) } : {}),
  })
  test.each<[string, Partial<ActionStep>, string | null]>([
    ['a connected tool in plain words', { summary: 'Sends a reply to ticket 12.' }, 'Sends a reply to ticket 12.'],
    ['what a setting does', {}, 'First line'],
    ['one order: whose and how much', { detail: order(4895, 'Aiko Tanaka') }, 'Aiko Tanaka, $20.00'],
    ['a product the title already names', { detail: { rows: [{ ref: 'Variant 7', product: 'Jacket' }] } }, 'First line'],
    ['a batch: whose orders', { batch: batch(5, true) }, 'Person 1, Person 2 and 3 more'],
    ['a batch of two', { batch: batch(2, true) }, 'Person 1 and Person 2'],
    ['a batch the store wasn’t read for', { batch: batch(450, false) }, 'Order 1, Order 2 and 448 more'],
    ['a tool nobody reviewed: its first argument', { guardrail: 'unreviewed', lines: ['ticket_id: "12"', 'body: "Hi"'] }, 'Ticket id: "12"'],
    ['nothing past the title', { lines: [] }, null],
  ])('%s', (_what, o, line) => { expect(stepLine(step(o))).toBe(line) })
})

describe('a step’s own words', () => {
  const step = (o: Partial<ActionStep>): ActionStep => ({
    n: 1, id: id(1), rev: 2, state: 'done', title: 'Restock', lines: ['Location: 601'], summary: 'Restock', tool: { accountId: 'shopify:x', label: 'Shopify' },
    records: 1, reachesCustomer: false, reversible: true, canResolve: false, ...o,
  })
  test.prop([fc.constant(null)], { numRuns: 1 })('names a stock location, and says a done hold found a part already gone', () => {
    expect(stepLine(step({ detail: { rows: [{ ref: 'Location 601', product: 'Main warehouse' }] } }))).toBe('Location: Main warehouse')
    expect(stepStatus({ state: 'sent' }, step({ result: 'Sent. order 1042 put on hold, part of it had already shipped' })).why).toBe('Part of it had already shipped.')
  })
})
