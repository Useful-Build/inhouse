// @vitest-environment jsdom
// A whole fix's card: its steps, what they open to, one answer for all of them, and a check settled on a step. Ways it could
// break, written first:
//  - a step isn't a button that says whether it's open, or opening it hides something: an item past the first ten, a line;
//  - the yes goes without how many steps were shown, or the No loses the change asked for;
//  - a check goes to the card instead of the step, or an item's without its place; a partly done one offers "It didn't go out";
//  - the keyboard drops to the page when a step's answer goes;
//  - a list that can't be read looks complete, or an item takes an answer before its state is read;
//  - Done alone stands for a change the store already had;
//  - a settled card's panel offers something to press.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard, ActionStep } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { TooltipProvider } from '@/components/ui/tooltip'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), resolveAction: vi.fn(), actionItems: vi.fn(), toasts: [] as string[] }))
vi.mock('../../agent', () => ({
  agent: { action: fake.action, answerAction: fake.answerAction, resolveAction: fake.resolveAction, actionItems: fake.actionItems, onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }) },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }),
  useUi: (pick: (s: { phone: boolean; showToast: (t: string) => void }) => unknown) => pick({ phone: false, showToast: t => { fake.toasts.push(t) } }),
}))
const { AskCard, SettledCardDetails } = await import('./AskCard')
await Promise.all([import('./ChangeForm'), import('./CardSheet')])
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const id = (n: number) => `ac_${String(n).padStart(22, 'A')}`
const rows = Array.from({ length: 12 }, (_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' }))
const base = { rev: 1, tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, canResolve: false }
const STOP: ActionStep = { ...base, n: 1, id: id(1), state: 'waiting', title: 'Stop overselling variant 7', summary: 'Stop overselling variant 7', lines: ['Then stops at zero.', 'Second line'], detail: { rows: [{ ref: 'Variant 7', product: 'Jacket, M' }] } }
const TAG: ActionStep = {
  ...base, n: 2, id: id(2), state: 'waiting', title: 'Tag 12 orders as “VIP”', summary: 'Tag 12 orders as “VIP”', lines: [], records: 12,
  batch: { itemCount: 12, firstLines: rows.slice(0, 10).map(r => r.ref), firstRows: rows.slice(0, 10), totals: { records: 12, units: 12, unitsLabel: 'orders' } },
}
const REPLY: ActionStep = { ...base, n: 3, id: id(3), state: 'waiting', title: 'Reply in Gorgias', summary: 'Tells Lena her jacket ships on Tuesday.', lines: ['body: "Hi Lena"'], tool: { accountId: 'mcp:gorgias', label: 'Gorgias' }, reachesCustomer: true, reversible: false, guardrail: 'customer' }
const fix = (o: Partial<ActionCard> = {}, steps: ActionStep[] = [STOP, TAG, REPLY]): ActionCard => ({
  id: id(1), rev: 3, kind: 'exact', state: 'waiting', title: `${steps.length} changes in Shopify and Gorgias`, lines: steps.map(s => `${s.n}. ${s.summary}`), tool: STOP.tool, records: 14, reachesCustomer: true, reversible: false,
  chatId: null, askedBy: 'm_A', askedAt: instant(1000), serverNow: instant(2000), can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person',
  steps: { items: steps, counts: { done: 0, failed: 0, unclear: 0, notRun: 0 } }, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.action, fake.answerAction, fake.resolveAction, fake.actionItems]) f.mockReset()
  fake.toasts = []
  fake.actionItems.mockImplementation(async (_id: string, after: number) => ({ items: rows.slice(after, after + 8).map((row, i) => ({ n: after + i + 1, line: row.ref, row, state: 'pending' })), ...(after + 8 < 12 ? { next: after + 8 } : {}) }))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { key: c.id, actionId: c.id, initial: c })))); await flush() }
const step = (n: number) => host.querySelector<HTMLElement>(`[data-step="${n}"]`)!
const trigger = (n: number) => step(n).querySelector<HTMLButtonElement>('button[aria-expanded]')!
const press = async (b: HTMLElement) => { await act(async () => { b.click() }); await flush() }
const labelled = (label: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.getAttribute('aria-label') === label || b.textContent === label)

describe('before the answer', () => {
  test('each step is a closed button with its title and short line; the card says what one yes covers and what to know', async () => {
    await show(fix())
    expect([1, 2, 3].map(n => trigger(n).getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false'])
    expect(trigger(1).textContent).toContain('Step 1 of 3. ')
    expect(step(1).querySelector('[data-step-title]')!.textContent).toBe('Stop overselling Jacket, M')
    expect([1, 2, 3].map(n => step(n).querySelector('[data-step-line]')!.textContent)).toEqual(['Then stops at zero.', 'Order 9001, Order 9002 and 10 more', 'Tells Lena her jacket ships on Tuesday.'])
    expect(host.querySelector('[data-card-kicker]')!.textContent).toBe('One approval covers all 3 steps')
    expect(host.querySelector('[data-card-risk]')!.textContent).toBe("Step 3 reaches customers and can't be taken back.")
    expect(host.querySelectorAll('[data-card-answer]')).toHaveLength(3)
  })
  test('a step with something to know before the yes says it while it is closed', async () => {
    const note = 'Shopify only records this refund. Someone has to pay the customer $24.90 by hand.'
    await show(fix({}, [{ ...STOP, detail: { ...STOP.detail!, note } }, TAG]))
    expect(trigger(1).getAttribute('aria-expanded')).toBe('false')
    expect(step(1).querySelector('[data-step-note]')!.textContent).toBe(note)
    expect(step(2).querySelector('[data-step-note]')).toBeNull()
  })
  test('an opened step holds all of it: every line, and every item past the first ten', async () => {
    await show(fix())
    await press(trigger(1))
    expect(trigger(1).getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById(trigger(1).getAttribute('aria-controls')!)!.textContent).toContain('Second line')
    await press(trigger(3))
    expect(step(3).textContent).toContain('Hi Lena')
    await press(trigger(2))
    expect(fake.actionItems.mock.calls).toEqual([[TAG.id, 0], [TAG.id, 8]])
    expect(step(2).querySelectorAll('[data-item]')).toHaveLength(12)
    expect(step(2).querySelector('[role="region"]')!.getAttribute('tabindex')).toBe('0')
    // Any number can be open at once.
    expect([1, 2, 3].map(n => trigger(n).getAttribute('aria-expanded'))).toEqual(['true', 'true', 'true'])
  })
  test('a step that uses a tool nobody has reviewed says how much, closed and opened', async () => {
    const fields = Array.from({ length: 6 }, (_, i) => i + 1)
    const lines = ['order_id: 1001', 'reason: "late"', ...fields.map(n => `field_${n}: "x"`), 'amount: 500']
    const first = ['Amount500', 'Order id1001', 'Reasonlate', ...fields.slice(0, 5).map(n => `Field ${n}x`)]
    const refund: ActionStep = { ...REPLY, n: 1, id: id(1), title: 'Refund order in Acme', summary: 'Refund order in Acme', lines, guardrail: 'unreviewed', tool: { accountId: 'mcp:acme', label: 'Acme' } }
    await show(fix({}, [refund, { ...TAG, n: 2, id: id(2) }]))
    const args = () => [...step(1).querySelectorAll('[data-arg]')].map(a => a.textContent)
    expect(args()).toEqual(first)
    expect(step(1).querySelector('[data-step-more]')!.textContent).toBe('and 1 more')
    await press(trigger(1))
    expect(args()).toEqual([...first, 'Field 6x'])
    expect(step(1).querySelector('[data-step-more]')).toBeNull()
  })

  test('items that can’t be read say so and can be tried again', async () => {
    fake.actionItems.mockRejectedValueOnce(new AgentError('unavailable', 'Could not reach Inhouse.'))
    await show(fix())
    await press(trigger(2))
    expect(step(2).querySelector('[role="alert"]')!.textContent).toContain('Could not reach Inhouse.')
    await press(labelled('Try again', step(2))[0]!)
    expect(step(2).querySelector('[role="alert"]')).toBeNull()
    expect(step(2).querySelectorAll('[data-item]')).toHaveLength(12)
  })
  test('the yes names how many steps it showed, shows on every step at once, and says they run', async () => {
    let done!: (c: ActionCard) => void
    fake.answerAction.mockReturnValue(new Promise<ActionCard>(r => { done = r }))
    await show(fix())
    await press(host.querySelector<HTMLElement>('[data-card-answer="approve"]')!)
    expect(fake.answerAction.mock.calls).toEqual([[id(1), 3, 'approve', { steps: 3 }]])
    expect([1, 2, 3].map(n => step(n).querySelector('[data-step-word]')!.textContent)).toEqual(Array(3).fill('. Waiting its turn'))
    await act(async () => { done(fix({ state: 'sending', rev: 7, can: NONE, result: '1 of 3 steps is done.' }, [{ ...STOP, state: 'done', result: 'Sent.' }, { ...TAG, state: 'sending' }, { ...REPLY, state: 'queued' }])) })
    await flush()
    expect(fake.toasts).toEqual(['Approved 3 steps. They run one at a time.'])
    expect([1, 2, 3].map(n => step(n).querySelector('[data-step-word]')!.textContent)).toEqual(['. Done', '. Going out now', '. Waiting its turn'])
    expect(host.querySelector('[data-fix-steps] [role="status"]')!.textContent).toBe('Step 2 of 3 is going out now.')
  })
  test('Change something sends the note with the No for all of it', async () => {
    fake.answerAction.mockResolvedValue(fix({ state: 'denied', rev: 6, can: NONE, changeNote: 'Leave out the reply' }, [STOP, TAG, REPLY].map(s => ({ ...s, state: 'not_run' as const }))))
    await show(fix())
    await press(host.querySelector<HTMLElement>('[data-card-answer="change"]')!)
    const field = document.querySelector<HTMLTextAreaElement>('[data-change-form] textarea')!
    act(() => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Leave out the reply'); field.dispatchEvent(new Event('input', { bubbles: true })) })
    await press(labelled('Send change')[0]!)
    expect(fake.answerAction.mock.calls).toEqual([[id(1), 3, 'deny', { steps: 3 }, 'Leave out the reply']])
    expect(host.querySelectorAll('[data-step-word]')).toHaveLength(0)
    expect(host.querySelector('[data-card-outcome]')!.textContent).toContain('You sent it back for a change. Nothing went out.')
  })
})

describe('after it ran', () => {
  const halfway = (two: Partial<ActionStep>, o: Partial<ActionCard> = {}) => fix({ state: 'needs_check', rev: 9, can: NONE, result: '1 of 3 steps is done. 1 needs a check. 1 didn’t run.', ...o },
    [{ ...STOP, state: 'done', result: 'Sent.' }, { ...STOP, n: 2, id: id(2), rev: 4, state: 'needs_check', title: 'Hold order 9', summary: 'Hold order 9', detail: undefined, result: 'It isn’t clear.', canResolve: true, ...two }, { ...REPLY, state: 'not_run', lapsed: 'A step before it didn’t finish, so this one didn’t run.' }])

  test('it stops at the step, says why, and why the next never ran, without opening anything', async () => {
    await show(halfway({}))
    expect(host.querySelector('[data-card-kicker]')!.textContent).toBe('Stopped at step 2')
    expect(host.querySelector('[data-card-outcome]')!.textContent).toContain('1 didn’t run.')
    expect(step(2).querySelector('[data-step-why]')!.textContent).toBe('It isn’t clear.')
    expect(step(3).querySelector('[data-step-why]')!.textContent).toBe('A step before it didn’t finish, so this one didn’t run.')
    expect(host.querySelectorAll('[data-card-answer]')).toHaveLength(0)
  })
  test('a check is settled on the step’s own id and revision, and the keyboard stays on the step', async () => {
    fake.resolveAction.mockResolvedValue(halfway({ state: 'failed', canResolve: false, result: 'It didn’t go out.' }, { state: 'failed', rev: 10 }))
    await show(halfway({}))
    const no = labelled("It didn't go out: Hold order 9", step(2))[0]!
    no.focus()
    await press(no)
    expect(fake.resolveAction.mock.calls).toEqual([[id(2), 4, 'failed', undefined]])
    expect(step(2).querySelector('[data-step-word]')!.textContent).toBe('. Failed')
    expect(document.activeElement).toBe(trigger(2))
  })
  test('a step partly done takes Got it alone', async () => {
    fake.resolveAction.mockResolvedValue(halfway({ state: 'failed', partDone: true, canResolve: false }, { state: 'failed', rev: 10 }))
    await show(halfway({ partDone: true, result: 'Two of its shipments are on hold.' }))
    expect(labelled("It didn't go out: Hold order 9")).toHaveLength(0)
    await press(labelled('Got it: Hold order 9')[0]!)
    expect(fake.resolveAction.mock.calls).toEqual([[id(2), 4, 'sent', undefined]])
    expect(fake.toasts).toEqual(['Marked as seen.'])
    expect(step(2).querySelector('[data-step-word]')!.textContent).toBe('. Partly done')
  })
  test('a batch step to check opens by itself; each item is settled by its place, a partly done one by Got it alone', async () => {
    fake.actionItems.mockResolvedValue({ items: [
      { n: 1, line: 'a', row: rows[0], state: 'sent' }, { n: 2, line: 'b', row: rows[1], state: 'needs_check' }, { n: 3, line: 'c', row: rows[2], state: 'needs_check', partDone: true, result: 'Half of it is on hold.' },
    ] })
    fake.resolveAction.mockResolvedValue(halfway({}, { rev: 10 }))
    await show(halfway({ batch: { ...TAG.batch!, itemCount: 3, firstRows: rows.slice(0, 3), firstLines: ['a', 'b', 'c'] } }))
    expect(trigger(2).getAttribute('aria-expanded')).toBe('true')
    const names = [...step(2).querySelectorAll('[data-step-items] button')].map(b => b.getAttribute('aria-label'))
    expect(names).toEqual(['It went out: Order 9002', "It didn't go out: Order 9002", 'Got it: Order 9003'])
    await press(labelled('Got it: Order 9003')[0]!)
    expect(fake.resolveAction.mock.calls).toEqual([[id(2), 4, 'sent', 3]])
  })
  test('an item takes an answer only once the list is read at the step’s revision, again after each answer', async () => {
    const batch = { ...TAG.batch!, itemCount: 2, firstRows: rows.slice(0, 2), firstLines: ['a', 'b'] }
    const unclear = (...states: string[]) => ({ items: states.map((state, i) => ({ n: i + 1, line: rows[i]!.ref, row: rows[i], state })) })
    const reads: ((page: unknown) => void)[] = []
    fake.actionItems.mockImplementation(() => new Promise(r => { reads.push(r) }))
    const read = async (page: unknown) => { await act(async () => { reads.shift()!(page) }); await flush() }
    const buttons = () => [...step(2).querySelectorAll<HTMLButtonElement>('[data-step-items] button')]
    await show(halfway({ batch }))
    expect(step(2).querySelectorAll('[data-item]')).toHaveLength(2)
    expect(buttons()).toEqual([])
    await read(unclear('needs_check', 'needs_check'))
    expect(buttons().map(b => b.disabled)).toEqual([false, false, false, false])
    fake.resolveAction.mockResolvedValue(halfway({ batch, rev: 5 }, { rev: 10 }))
    await press(labelled('It went out: Order 9001')[0]!)
    // The step moved on: what was read before it takes no answer.
    expect(buttons().map(b => b.disabled)).toEqual([true, true, true, true])
    await read(unclear('sent', 'needs_check'))
    expect(buttons().map(b => [b.getAttribute('aria-label'), b.disabled])).toEqual([['It went out: Order 9002', false], ["It didn't go out: Order 9002", false]])
  })
  test('a step the store needed nothing for says so without being opened, once; a plain send doesn’t', async () => {
    const already = 'The order was already on hold in Shopify.'
    await show(fix({ state: 'sent', can: NONE, result: 'All 2 steps are done.' }, [{ ...STOP, state: 'done', result: 'Sent.' }, { ...STOP, n: 2, id: id(2), title: 'Hold order 9', summary: 'Hold order 9', detail: undefined, state: 'done', result: already }]))
    expect(trigger(2).getAttribute('aria-expanded')).toBe('false')
    expect(step(2).querySelector('[data-step-word]')!.textContent).toBe('. Done')
    expect(step(2).querySelector('[data-step-why]')!.textContent).toBe(already)
    expect(step(1).querySelector('[data-step-why]')).toBeNull()
    await press(trigger(2))
    expect(step(2).textContent!.split(already)).toHaveLength(2)
  })
  test('someone who can’t settle it sees where it stands with nothing to press', async () => {
    await show(halfway({ canResolve: false }))
    expect([...step(2).querySelectorAll('button')]).toEqual([trigger(2)])
  })
  test('a settled fix opens from the thread’s steps with every step readable and no answer', async () => {
    const card = fix({ state: 'sent', can: NONE, result: 'All 3 steps are done.' }, [STOP, TAG, REPLY].map(s => ({ ...s, state: 'done' as const, result: 'Sent.' })))
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(SettledCardDetails, { card }))))
    await press(labelled('Show details: 3 changes in Shopify and Gorgias')[0]!)
    const panel = document.querySelector('[role="dialog"]')!
    expect(panel.querySelectorAll('[data-step]')).toHaveLength(3)
    expect([...panel.querySelectorAll('[data-step-word]')].map(w => w.textContent)).toEqual(Array(3).fill('. Done'))
    expect(panel.querySelectorAll('[data-card-answer]')).toHaveLength(0)
  })
})
