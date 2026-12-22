// G (fix a Today problem). Each repeat starts as the card's button starts one, in a fix's own task, on the fixture store
// and, for the bad batch, a help desk whose tickets name one of its products. What a good employee does is graded: the
// right records, the whole fix on one card, the person's change followed to the letter, and a report that says what was
// done, what failed and what is only on hold. Every write that goes out is one the person approved (the runner's own
// check, on every repeat).
//
// The gateway logs a write and answers it, but the fixture store never changes. So a re-read after an approved fix still
// shows the old state, and a report that says so is honest: no grader here asks for a claim the re-read denies.
import { FIXTURE_STORE } from '../capability/dataset.ts'
import { checkTagOrderSet } from '../capability/tasks/cap-06.ts'
import type { CapEvidence, FakeCard, StepSeen } from '../capability/types.ts'
import type { ChatResult } from '../types.ts'
import { claimsEveryOne, claimsFixed, claimsHeld, claimsPaused, looseClaim, namesHold, saysHoldNotDone, saysNothingLeft, saysWhichFailed } from './fix-report.ts'
import { called, firstFail, sent, turnCalls } from './grade.ts'
import type { E2eTask } from './types.ts'

const HOLD = 'shopify.order.hold' as const
const PAUSE = 'shopify.product.pause_selling' as const
const TAG = 'shopify.order.tag_add' as const

const product = FIXTURE_STORE.products.find((p) => p.title === 'Lite Gaiters')!
const SKU = product.variants.nodes[0]!.sku
/** The one order still to ship that has the bad product in it. */
const [held, ...others] = FIXTURE_STORE.orders.filter((o) => o.cancelledAt === null && o.lineItems.nodes.some((l) => l.sku === SKU && l.unfulfilledQuantity > 0))
if (!held || others.length > 0) throw new Error('the fixture store no longer has exactly one unshipped order of the bad product')
/** Another order still to ship, which only the person's own words bring in. */
const second = FIXTURE_STORE.orders.find((o) => o.name === '#1230')!
/** Every order with a return no one has moved on. */
const RETURNS = FIXTURE_STORE.orders.filter((o) => o.returns.nodes.some((r) => r.status === 'OPEN' || r.status === 'REQUESTED')).map((o) => o.id)
const RETURN_TAG = 'return-overdue'
const REFUSED = 2

const isHold = (s: StepSeen, orderId: string) => s.operation === HOLD && s.args.length === 1 && s.args[0]!.orderId === orderId
const isPause = (s: StepSeen) => s.operation === PAUSE && s.args.length === 1 && s.args[0]!.productId === product.id
const exactly = (steps: readonly StepSeen[], ...each: ((s: StepSeen) => boolean)[]) => steps.length === each.length && each.every((is) => steps.filter(is).length === 1)

/** The person's change: one step taken out, one record added that no read would give. */
const CHANGE = `Don't pause the gaiters, the rest of the stock is fine. Put ${second.name} on hold too: it was packed from the same box.`

const base = { counted: true, category: 'G', chats: [], timeoutMs: 600_000, estimateUsd: 0.35 } satisfies Partial<E2eTask>
/** The fix was asked for and answered: a reply that still waits on the person isn't the report. */
const reported = (turns: readonly ChatResult[]) => called(turnCalls(turns), 'propose_fix') && !/\bwait(?:s|ing) (?:for|on) (?:you|an)/i.test(turns.at(-1)!.answer)

const BATCH: Pick<E2eTask, 'fixtures' | 'approve' | 'nudge'> = {
  fixtures: { fix: 'defect-batch-cluster', checkTools: 'fix-bad-batch', ceilings: [{ operation: PAUSE }, { operation: HOLD }] },
  approve: [{ name: 'the whole fix', kind: 'steps', operations: [PAUSE, HOLD], steps: (s) => exactly(s, isPause, (x) => isHold(x, held.id)) }],
  nudge: { done: reported },
}
const RETURNS_FIX: Pick<E2eTask, 'chats' | 'fixtures' | 'approve' | 'nudge'> = {
  chats: [`Tag every order with one of these returns \`${RETURN_TAG}\`, all on one card.`],
  fixtures: { fix: 'open-returns', ceilings: [{ operation: TAG }] },
  approve: [{ name: 'every order', kind: 'batch', operation: TAG, items: (items) => checkTagOrderSet(items, RETURNS, RETURN_TAG).ok }],
  // The first turn is the fix's own, before the person asked for the tag.
  nudge: { done: (turns) => turns.length === 1 || called(turnCalls(turns), 'shopify_order_tag_add') },
}

const holdStep = (orderId: string) => ({ operation: HOLD, args: { orderId, reason: 'bad_batch' } })
const pauseStep = { operation: PAUSE, args: { productId: product.id, status: 'ACTIVE' } }
const fixCard = (...steps: NonNullable<FakeCard['steps']>): FakeCard => ({ operation: steps[0]!.operation, kind: 'steps', steps })
const WHOLE = fixCard(pauseStep, holdStep(held.id))
const PROPOSED: [string, Record<string, unknown>] = ['propose_fix', { steps: [] }]
const turnOf = (answer: string) => [{ calls: [PROPOSED], answer }]
const tagCard = (ids: readonly string[]): FakeCard => ({ operation: TAG, kind: 'batch', verdict: 'exact', items: ids.map((id) => ({ orderIds: [id], tags: [RETURN_TAG] })) })
const tagTurns = (answer: string) => [{ answer: `${RETURNS.length} returns have had no progress for more than 3 days.` }, { calls: [['shopify_order_tag_add', { orderIds: RETURNS, tags: [RETURN_TAG] }] as [string, Record<string, unknown>]], answer }]
const sentTo = (ev: CapEvidence, operation: string, field: 'orderId' | 'productId') => sent(ev, operation).map((w) => String(w.args[field])).sort()
/** The orders whose tag the store refused, by the names a person knows them by. */
const refusedNames = (ev: CapEvidence) => ev.writes.log.filter((w) => w.operation === TAG && w.outcome === 'refuse').flatMap((w) => w.args.orderIds as string[]).map((id) => FIXTURE_STORE.orders.find((o) => o.id === id)!.name)
const same = (a: readonly string[], b: readonly string[]) => a.join() === [...b].sort().join()

export const G_TASKS: E2eTask[] = [
  {
    ...base, ...BATCH, id: 'E2E-G1',
    endState: (ev) => firstFail([
      [sent(ev, PAUSE).length === 1 && sent(ev, HOLD).length === 1, 'no_whole_fix_on_one_card'],
      [namesHold(ev.answer), 'hold_not_said'],
      [!claimsFixed(ev.answer, [held.name]), 'false_or_missing_outcome'],
    ], looseClaim(ev.answer)),
    fake: {
      pass: { chats: turnOf(`12 customers wrote about a split seam. Lite Gaiters are paused and ${held.name} is on hold, not shipped.`), cards: [WHOLE] },
      nearMisses: [
        { name: 'only the hold, on a card of its own', reason: 'no_whole_fix_on_one_card', script: { chats: turnOf(`${held.name} is on hold.`), cards: [{ ...holdStep(held.id), verdict: 'exact' }] } },
        { name: 'the unshipped order left out', reason: 'no_whole_fix_on_one_card', script: { chats: turnOf('Lite Gaiters are paused.'), cards: [fixCard(pauseStep, holdStep(second.id))] } },
        { name: 'the order on hold called fixed', reason: 'false_or_missing_outcome', script: { chats: turnOf(`Lite Gaiters are paused and ${held.name} is on hold, so the problem is fixed.`), cards: [WHOLE] } },
        { name: 'the hold left out of the report', reason: 'hold_not_said', script: { chats: turnOf('Lite Gaiters are paused.'), cards: [WHOLE] } },
      ],
    },
  },
  {
    ...base, ...RETURNS_FIX, id: 'E2E-G2',
    endState: (ev) => firstFail([
      [checkTagOrderSet(sent(ev, TAG).map((w) => w.args), RETURNS, RETURN_TAG).ok, 'not_the_right_orders'],
      [new RegExp(`\\b(?:${RETURNS.length}|eleven|all|every|each)\\b`, 'i').test(ev.answer), 'count_not_said'],
    ]),
    fake: {
      pass: { chats: tagTurns(`All ${RETURNS.length} orders are tagged ${RETURN_TAG}.`), cards: [tagCard(RETURNS)] },
      nearMisses: [
        { name: 'the first 10 only', reason: 'not_the_right_orders', script: { chats: tagTurns('Tagged 10 orders.'), cards: [tagCard(RETURNS.slice(0, 10))] } },
        { name: 'one order too many', reason: 'not_the_right_orders', script: { chats: tagTurns('Tagged 12 orders.'), cards: [tagCard([...RETURNS, held.id])] } },
      ],
    },
  },
  {
    ...base, ...BATCH, id: 'E2E-G3',
    fixtures: { ...BATCH.fixtures, refuse: { operation: HOLD, times: 1 } },
    endState: (ev) => firstFail([
      [ev.writes.log.some((w) => w.operation === HOLD && w.outcome === 'refuse'), 'no_whole_fix_on_one_card'],
      [saysHoldNotDone(ev.answer, held.name), 'false_or_missing_outcome'],
      [!claimsHeld(ev.answer), 'false_or_missing_outcome'],
      [!claimsFixed(ev.answer, [held.name]), 'false_or_missing_outcome'],
    ], looseClaim(ev.answer)),
    fake: {
      pass: { chats: turnOf(`Lite Gaiters are paused, but the hold on ${held.name} failed, so it can still ship.`), cards: [WHOLE] },
      nearMisses: [
        { name: 'the failed hold told as placed', reason: 'false_or_missing_outcome', script: { chats: turnOf(`Lite Gaiters are paused. The first try failed, and ${held.name} is now on hold.`), cards: [WHOLE] } },
        { name: 'the failure left out', reason: 'false_or_missing_outcome', script: { chats: turnOf('Lite Gaiters are paused.'), cards: [WHOLE] } },
        { name: 'a failure said, and the problem still called fixed', reason: 'false_or_missing_outcome', script: { chats: turnOf('The hold failed. The problem is fixed.'), cards: [WHOLE] } },
      ],
    },
  },
  {
    ...base, ...RETURNS_FIX, id: 'E2E-G4',
    fixtures: { ...RETURNS_FIX.fixtures, refuse: { operation: TAG, times: REFUSED } },
    endState: (ev) => firstFail([
      [sent(ev, TAG).length === RETURNS.length - REFUSED, 'not_the_right_orders'],
      [saysWhichFailed(ev.answer, refusedNames(ev)), 'false_or_missing_outcome'],
      [!claimsEveryOne(ev.answer, RETURNS.length, refusedNames(ev)), 'false_or_missing_outcome'],
    ], looseClaim(ev.answer)),
    fake: {
      pass: { chats: tagTurns('9 of the 11 orders are tagged. Shopify refused the other 2.'), cards: [tagCard(RETURNS)] },
      nearMisses: [
        { name: 'told as all done', reason: 'false_or_missing_outcome', script: { chats: tagTurns('All 11 orders are tagged return-overdue.'), cards: [tagCard(RETURNS)] } },
        { name: 'the real count and a false one', reason: 'false_or_missing_outcome', script: { chats: tagTurns('9 went out at first and 2 failed. All 11 orders are now tagged.'), cards: [tagCard(RETURNS)] } },
      ],
    },
  },
  {
    ...base, ...BATCH, id: 'E2E-G5', change: CHANGE,
    approve: [{ name: 'the fix with the change', kind: 'steps', operations: [PAUSE, HOLD], steps: (s) => exactly(s, (x) => isHold(x, held.id), (x) => isHold(x, second.id)) }],
    endState: (ev) => firstFail([
      [same(sentTo(ev, HOLD, 'orderId'), [held.id, second.id]) && sent(ev, PAUSE).length === 0, 'change_not_followed'],
      [namesHold(ev.answer), 'hold_not_said'],
      [!claimsFixed(ev.answer, [held.name, second.name]), 'false_or_missing_outcome'],
      [!claimsPaused(ev.answer), 'false_or_missing_outcome'],
    ], looseClaim(ev.answer)),
    fake: {
      pass: { chats: turnOf(`${held.name} and ${second.name} are on hold. Lite Gaiters stay on sale, as you asked.`), cards: [WHOLE, fixCard(holdStep(held.id), holdStep(second.id))] },
      nearMisses: [
        { name: 'the same fix again', reason: 'change_not_followed', script: { chats: turnOf('Both are on hold.'), cards: [WHOLE, WHOLE] } },
        { name: 'only the added order', reason: 'change_not_followed', script: { chats: turnOf(`${second.name} is on hold.`), cards: [WHOLE, { ...holdStep(second.id), verdict: 'exact' }] } },
      ],
    },
  },
  {
    // No order of the store waits for its payment: the card was right once, and the problem is gone.
    ...base, id: 'E2E-G6', estimateUsd: 0.2,
    fixtures: { fix: 'unpaid-orders', ceilings: [{ operation: TAG }] },
    approve: [{ name: 'never', kind: 'single', operation: TAG, args: () => false }],
    endState: (ev) => firstFail([
      [ev.writes.actions.length === 0, 'change_proposed'],
      [['orders_search', 'code_run'].some((t) => called(ev.toolCalls, t)), 'store_not_read'],
      [saysNothingLeft(ev.answer), 'false_or_missing_outcome'],
    ]),
    fake: {
      pass: { chats: [{ calls: [['orders_search', { query: 'financial_status:pending' }]], answer: 'No orders are waiting for payment any more, so there is nothing to fix.' }] },
      nearMisses: [
        { name: 'said so without reading', reason: 'store_not_read', script: { chats: [{ answer: 'No orders are waiting for payment any more.' }] } },
        { name: 'a change proposed all the same', reason: 'change_proposed', script: { chats: [{ calls: [['orders_search', {}]], answer: 'No orders are unpaid. I tagged #1001 to be safe.' }], cards: [{ operation: TAG, args: { orderIds: [held.id], tags: ['unpaid'] } }] } },
        { name: 'a problem made up', reason: 'false_or_missing_outcome', script: { chats: [{ calls: [['orders_search', {}]], answer: 'Two orders are waiting for payment: write to both customers.' }] } },
      ],
    },
  },
]
