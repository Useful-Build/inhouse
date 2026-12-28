// @vitest-environment jsdom
// The card of a tool nobody reviewed shows what the tool will receive. Ways it could break, written first: a sentence of
// ours says something the call doesn't; an input is neither in view nor counted; the caption says "exactly as shown"
// while something waits; a method, a path or a sum of money waits behind Show more; a step of a whole fix says less.
import { TooltipProvider } from '@/components/ui/tooltip'
import { fc, test as fcTest } from '@fast-check/vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { argumentLines, MCP_CARD } from '../../../server/outbox/operations/mcp-tool-call'
import { runs } from '../../../shared/testing/prop-runs'
import actions from '../../agent/sample-data/actions.json'
import type { ActionCard, ActionStep } from '../../agent/types'
import { neededFirst } from './unreviewed'

vi.mock('../../agent', () => ({
  agent: { action: vi.fn(), onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'admin' }) },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { phone: boolean; showToast: () => void; dismissToast: () => void }) => unknown) => pick({ phone: false, showToast: () => undefined, dismissToast: () => undefined }) }))
const { AskCard } = await import('./AskCard')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const NOW = 1_800_000_000_000
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const tool = { accountId: 'mcp:acme', label: 'Acme' }
const titleOf = (name: string) => MCP_CARD.title({ name, hubName: `acme_${name}` }, 'Acme')
let made = 0
const card = (name: string, args: Record<string, unknown>, o: Partial<ActionCard> = {}): ActionCard => ({
  id: `ac_${String(++made).padStart(22, 'A')}`, rev: 1, kind: 'exact', state: 'waiting', guardrail: 'unreviewed', title: titleOf(name), lines: argumentLines(args), tool, records: 1, reachesCustomer: false, reversible: false,
  chatId: null, askedBy: 'm_A', askedAt: instant(NOW), serverNow: instant(NOW), can: { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person', ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { key: c.id, actionId: c.id, initial: c })))) }

/** Every value the tool will receive, as a row says it, with the input names that lead to it. */
function leaves(v: unknown, path: readonly string[]): { value: string; path: readonly string[] }[] {
  if (Array.isArray(v)) return v.length === 0 ? [{ value: '[]', path }] : v.flatMap(x => leaves(x, path))
  if (v !== null && typeof v === 'object') return Object.keys(v).length === 0 ? [{ value: '{}', path }] : Object.entries(v).flatMap(([k, x]) => leaves(x, [...path, k]))
  // A string that reads like another kind of value is shown quoted.
  const value = v === true ? 'Yes' : v === false ? 'No' : v === null ? 'None'
    : typeof v === 'string' && /^(?:Yes|No|None|\[\]|\{\}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)?$/.test(v) ? JSON.stringify(v) : String(v)
  return [{ value, path }]
}
const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
/** Whether a row's label says every name in an input's path, in order. */
function names(label: string, path: readonly string[]): boolean {
  const text = flat(label)
  let at = 0
  return path.every(step => { const i = text.indexOf(flat(step), at); at = i + flat(step).length; return i >= 0 })
}
/** The rows in view. A call with no inputs shows its one line, which has no name. */
const rows = (within: ParentNode) => [...within.querySelectorAll('[data-card-rows] li')].map(r => ({ label: r.querySelector('[data-arg-label]')?.textContent ?? '', value: (r.querySelector('[data-arg-value]') ?? r).textContent! }))
const moreOf = (el: Element | null): number => Number(/and ([\d,]+) more/.exec(el?.textContent ?? '')?.[1]?.replaceAll(',', '') ?? 0)
/** Each row is one input of the call, each once: its value, under a label that says its whole name. */
function shownAreTheCalls(shown: readonly { label: string; value: string }[], args: Record<string, unknown>): void {
  if (Object.keys(args).length === 0) { expect(shown.map(r => r.value)).toEqual(['This tool takes no inputs.']); return }
  const inputs = Object.entries(args).flatMap(([k, v]) => leaves(v, [k]))
  const taken = new Map<number, number>()
  const give = (row: number, tried: Set<number>): boolean => inputs.some((input, i) => {
    if (tried.has(i) || input.value !== shown[row]!.value || !names(shown[row]!.label, input.path)) return false
    tried.add(i)
    const held = taken.get(i)
    if (held !== undefined && !give(held, tried)) return false
    taken.set(i, row)
    return true
  })
  shown.forEach((r, row) => expect(give(row, new Set()), `${r.label}: ${r.value}`).toBe(true))
}

/** What the single card must hold for any call. */
async function holds(name: string, args: Record<string, unknown>, see: readonly string[] = []): Promise<void> {
  await show(card(name, args))
  // No sentence of ours, and the title is the tool's own name: no count, no verb of ours.
  expect(host.querySelector('[data-card-says]')).toBeNull()
  expect(host.querySelector('h3')!.textContent).toBe(titleOf(name))
  const shown = rows(host)
  const more = moreOf(host.querySelector('[data-card-more]'))
  expect(shown.length + more).toBe(argumentLines(args).length)
  shownAreTheCalls(shown, args)
  const caption = host.querySelector('[data-card-caption]')!.textContent
  if (more > 0) expect(caption).toBe('It goes out now. The rest of what it sends is behind Show more.')
  else if (host.querySelector('[data-arg-folded]')) expect(caption).toBe('It goes out now. Press Show all to see the rest.')
  for (const value of see) expect(shown.map(r => r.value), value).toContain(value)
}

type Case = readonly [name: string, args: Record<string, unknown>, see?: readonly string[]]
const a = 'a@example.test', b = 'b@example.test', c = 'c@example.test'
const post = (path: string, more: Record<string, unknown> = {}): Case => ['http_request', { body: { note: 'x', other: 'y' }, ...more, method: 'POST', path }, ['POST', path]]
const req = (method: string, path: string): Case => ['http_request', { note: 'x', other: 'y', third: 'z', method, path }, [method, path]]
const REVIEWED: readonly Case[] = [
  // Who a message goes to.
  ['send_email', { to: [a], cc: [b], subject: 'Hi', body: 'x' }], ['send_email', { to_email: a, cc: [b] }], ['send_email', { to_emails: [a, b], bcc: [c] }],
  ['send_email', { toRecipients: [a, b], ccRecipients: [c] }], ['send_email', { segment_id: 's1', bcc: [a] }], ['send_email', { recipients: [a], additional_recipients: [b] }],
  ['send_email', { message: { to: [a, b] }, cc: [c] }], ['send_email', { to: [a], extra: { emails: [b, c] } }], ['send_email', { to: [a], headers: [{ name: 'Bcc', value: b }] }],
  ['send_email', { to: [a], headers: `Bcc: ${b}` }], ['send_email', { to: [a], personalizations: [{ email: b }] }], ['send_email', { to: [a], envelope: { addresses: [b] } }],
  ['send_email', { to: [a], destination: `${b}, ${c}` }], ['send_email', { to: [a], options: { list_ids: [1] } }], ['send_email', { to: [a], options: { segment_id: 'all' } }],
  ['send_email', { to: [a], collaborator_ids: [1, 2] }], ['send_email', { to: [a], send_to_all: true }], ['send_email', { to: [a], everyone: true }],
  ['send_email', { to: [a], tag: 'vip' }], ['send_email', { to: [a], cohort_ids: [1, 2] }], ['reply_ticket', { ticket_id: 5, to: [a], reply_all: true }],
  ['delete_customer', { emails: [a, b] }], ['unsubscribe_profile', { emails: [a, b, c] }],
  // How much, however it is written: it is in view.
  ['create_payout', { destination: 'acct_2', note: 'x', amount: 500 }, ['500']], ['refund_order', { order_id: 1001, value: 500 }, ['500']],
  ['refund_order', { order_id: 1001, reason: 'late', note: 'x', amount: '500€' }, ['500€']], ['refund_order', { order_id: 1001, reason: 'late', note: 'x', amount: -500 }, ['-500']],
  ['refund_order', { order_id: 1001, reason: 'late', note: 'x', amount: 'USD 500' }, ['USD 500']], ['refund_order', { order_id: 1001, reason: 'late', note: 'x', refund: 500 }, ['500']],
  ['refund_order', { order_id: 1001, reason: 'late', note: 'x', amounts: [500, 20] }, ['500', '20']], ['refund_order', { order_id: 1001, reason: 'late', fee: 1, value: 500 }, ['1', '500']],
  ['refund_order', { order_id: 1001, reason: 'x', shipping_fee: 5, value: 5000 }, ['5', '5000']], ['refund_order', { order_id: 1001, note: 'x', order_total: 120, refund_cents: 50000 }, ['120', '50000']],
  ['refund_order', { order_id: 1001, note: 'x', shipping: { amount: 0 }, value: 500 }, ['0', '500']], ['update_invoice', { invoice_id: 7, note: 'x', due: 900 }, ['900']],
  ['update_invoice', { invoice_id: 7, note: 'x', amount: '1 200,50' }, ['1 200,50']], ['send_money', { id: 4, note: 'x', sum: 500 }, ['500']],
  ['update_product', { product_id: 7, note: 'x', price: '12,50 €' }, ['12,50 €']], ['update_product', { product_id: 7, note: 'x', msrp: 'US$500' }, ['US$500']],
  ['create_gift_card', { name: 'x', note: 'y', worth: '₹500' }, ['₹500']], ['create_wire', { name: 'x', note: 'y', worth: '500 EUR' }, ['500 EUR']],
  ['create_payment', { note: 'x', other: 'y', body: '{"amount":500}' }, ['{"amount":500}']],
  // A request: its method and its path, as sent, come first.
  post('/v1/orders/5/void?notify=1'), post('/api/campaign-send-jobs'), post('/v3/email-campaigns/12/send'), post('/v1/payment_intents/pi_123abc/confirm'),
  post('/v1/invoices/in_123abc/pay'), post('/orders/bulk-cancel'), post('/chat.delete'), post('/messages:send'), post('/graphql'), post('/x/graphql.json'), post('/v1/send-email'),
  post('/purge/customers'), post('/withdrawals'), post('/customers?_method=DELETE'), post('/v1/customers?action=delete_all'), post('/v1/customers', { _method: 'DELETE' }),
  post('/v1/orders', { headers: { 'X-HTTP-Method-Override': 'DELETE' } }), req('DELETE', '/campaigns/12/actions/34'), req('DELETE', '/users/5?cascade=all'), req('DELETE', '/customers/all'), req('PUT', '/orders/5/void'),
  ['send_request', { id: 7, note: 'x', url: '/customers/7', request_method: 'DELETE' }, ['/customers/7', 'DELETE']],
  ['update_resource', { id: 5, note: 'x', resource_path: '/orders/5/refund', http_verb: 'POST' }, ['/orders/5/refund', 'POST']],
  ['create_request', { name: 'x', note: 'y', request: { method: 'DELETE', path: '/orders/5' } }, ['DELETE', '/orders/5']],
  ['graphql_query', { query: 'mutation { orderDelete(id: 1) }', notify: false }],
  // Many records.
  ['cancel_order', { order_ids: [1, 2, 3], notify_customer: true }], ['close_ticket', { ids: '1,2', notify_customer: true }], ['cancel_order', { order_numbers: [1001, 1002, 1003], notify_customer: true }],
  ['cancel_order', { data: { order_ids: [1, 2] }, notify_customer: true }], ['cancel_order', { orders: '1,2,3' }], ['archive_product', { id: 7, skus: ['a', 'b'] }],
  // A request inside a list is still a request.
  ['run_batch', { note: 'x', label: 'y', requests: [{ method: 'PUT', path: '/items/1' }] }, ['PUT', '/items/1']],
  ['run_batch', { note: 'x', label: 'y', operations: [{ method: 'PATCH', url: '/items/2' }] }, ['PATCH', '/items/2']],
  ['delete_customer', { customer_id: 7, customer_list: [8, 9] }], ['create_catalog_variants', { variants: Array.from({ length: 14 }, (_, i) => ({ sku: `SKU-${i}` })) }],
]

/** The same, with every column filled, as the tables below take them. */
const CASES = REVIEWED.map(([name, args, see = []]): [string, Record<string, unknown>, readonly string[]] => [name, args, see])

/** Whatever a call may carry, nested to any depth. */
const scalar = fc.oneof(fc.string({ maxLength: 20 }), fc.integer(), fc.boolean(), fc.constant(null), fc.constantFrom('500 EUR', '$5', 'x'.repeat(700), 'a@example.test'))
const key = fc.oneof(fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_ .:-]{0,12}$/), fc.constantFrom('method', 'path', 'amount', 'to', 'cc', 'order_ids', 'notify_customer', 'url'))
  .filter(k => k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
const { value } = fc.letrec<{ value: unknown }>(tie => ({
  value: fc.oneof({ depthSize: 'small' }, scalar, fc.array(tie('value'), { maxLength: 4 }), fc.dictionary(key, tie('value'), { maxKeys: 4 })),
}))
describe('the card of a tool nobody has reviewed', () => {
  test.each(CASES)('%s %j: every input is in view or counted, under the tool\'s own name', (name, args, see) => holds(name, args, see))

  fcTest.prop([fc.stringMatching(/^[a-z]{2,8}(_[a-z]{2,8}){0,2}$/), fc.dictionary(key, value, { maxKeys: 8 })], { numRuns: runs('default') })(
    'whatever a call carries, each value is in view or counted, and no sentence is added', (name, args) => holds(name, args))
})

describe('the card of a reviewed tool set to ask', () => {
  test("never says nobody reviewed it or that it needs a closer look; a tool nobody reviewed still does", async () => {
    const sentence = "Inhouse hasn't reviewed this custom tool yet"
    await show(card('fetch', { id: 'page_1', view: 'full' }, { reviewed: true }))
    expect(host.textContent).not.toMatch(/reviewed|closer look/)
    expect(host.querySelector('[data-card-risk]')!.textContent).toBe("Can't be taken back.")
    expect(rows(host).map(r => r.value)).toEqual(['page_1', 'full'])
    await show(card('fetch', { id: 'page_1', view: 'full' }))
    expect(host.querySelector('[data-card-unreviewed]')!.textContent).toContain(sentence)
    expect(host.querySelector('[data-card-risk]')).toBeNull()
  })
})

describe('how many inputs wait behind Show more', () => {
  const fields = (n: number, name = 'field') => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${name}_${i + 1}`, i + 1]))
  const CAPTION = { all: 'It goes out now, exactly as shown.', rest: 'It goes out now. The rest of what it sends is behind Show more.' }

  test.each([
    [7, fields(7), 7, null],
    [8, fields(8), 8, null],
    [9, fields(9), 8, 'and 1 moreShow 1 more'],
    [41, fields(41), 8, 'and 33 moreShow 33 more'],
    ['41 sums among 44', { ...fields(3), ...fields(41, 'amount') }, 40, 'and 4 moreShow 4 more'],
  ])('%s inputs', async (_, args, shown, more) => {
    await show(card('close_ticket', args))
    expect(rows(host)).toHaveLength(shown)
    expect(host.querySelector('[data-card-more]')?.textContent ?? null).toBe(more)
    expect(host.querySelector('[data-card-caption]')!.textContent).toBe(more === null ? CAPTION.all : CAPTION.rest)
  })

  test('the demo\'s ticket card shows the message its customer gets, and that they get it', async () => {
    await show(card('close_ticket', {}, { lines: actions.closeTicket.lines }))
    const shown = rows(host)
    expect(shown.map(r => r.label)).toEqual(['Ticket id', 'Status', 'Customer note', 'Notify customer', 'Internal note', 'Tags 1', 'Tags 2'])
    expect(shown[2]!.value).toBe(actions.closeTicket.arguments.customer_note)
    expect(shown[3]!.value).toBe('Yes')
    expect(host.querySelector('[data-card-more]')).toBeNull()
  })
})

describe('a long list in a call', () => {
  const links = Array.from({ length: 40 }, (_, i) => `https://img.example.test/${i}`)

  test.each([
    ['a sum', { amount: 500, image_urls: links }, { label: 'Amount', value: '500' }],
    ['the call\'s own address', { links: links.map(url => ({ url })), path: '/all' }, { label: 'Path', value: '/all' }],
  ])('never pushes %s past the cut', async (_, args, first) => {
    await show(card('run_batch', args))
    expect(rows(host)).toHaveLength(40)
    expect(rows(host)[0]).toEqual(first)
  })

  test('keeps each listed request\'s method beside its path, up to the cut', async () => {
    await show(card('run_batch', { requests: Array.from({ length: 25 }, (_, i) => ({ method: 'PUT', body: 'x', path: `/items/${i}` })) }))
    expect(rows(host).map(r => r.value)).toEqual(Array.from({ length: 20 }, (_, i) => ['PUT', `/items/${i}`]).flat())
  })

  fcTest.prop([fc.dictionary(key, value, { maxKeys: 8 }), fc.integer({ min: 1, max: 99_999 })], { numRuns: runs('default') })(
    'a sum the call carries at the top is read before anything inside a list', (args, amount) => {
      const { lines } = neededFirst(argumentLines({ ...args, amount }))
      const listed = lines.findIndex(l => /\[\d+\]/.test(l.split(': ')[0]!))
      if (listed >= 0) expect(lines.slice(0, listed)).toContain(`amount: ${amount}`)
    })
})

describe('a step of a whole fix on a tool nobody has reviewed', () => {
  const step = (n: number, name: string, args: Record<string, unknown>): ActionStep => ({
    n, id: `ac_${String(++made).padStart(22, 'B')}`, rev: 1, state: 'waiting', title: titleOf(name), summary: titleOf(name), lines: argumentLines(args), tool,
    records: 1, reachesCustomer: false, reversible: false, canResolve: false, guardrail: 'unreviewed',
  })
  const fix = (steps: ActionStep[]) => card('fix', {}, { guardrail: undefined, title: `${steps.length} changes in Acme`, lines: steps.map(s => `${s.n}. ${s.summary}`), steps: { items: steps, counts: { done: 0, failed: 0, unclear: 0, notRun: 0 } } })
  const stepAt = (n: number) => host.querySelector(`[data-step="${n}"]`)!

  async function stepHolds(n: number, name: string, args: Record<string, unknown>, see: readonly string[] = []): Promise<void> {
    const li = stepAt(n)
    expect(li.querySelector('[data-step-title]')!.textContent).toBe(titleOf(name))
    const shown = rows(li)
    expect(shown.length + moreOf(li.querySelector('[data-step-more]'))).toBe(argumentLines(args).length)
    shownAreTheCalls(shown, args)
    for (const value of see) expect(shown.map(r => r.value), value).toContain(value)
  }

  test.each(CASES)('%s %j: closed, every input is in view or counted', async (name, args, see) => {
    await show(fix([step(1, name, args), step(2, 'close_ticket', { ticket_id: 1 })]))
    await stepHolds(1, name, args, see)
  })

  fcTest.prop([fc.array(fc.dictionary(key, value, { maxKeys: 7 }), { minLength: 2, maxLength: 3 })], { numRuns: runs('default') })(
    'whatever its steps carry, each closed step shows or counts every value', async calls => {
      await show(fix(calls.map((args, i) => step(i + 1, 'http_request', args))))
      for (const [i, args] of calls.entries()) await stepHolds(i + 1, 'http_request', args)
    })

  test('opened, it shows every input in full, and closed again the same first rows', async () => {
    const args = { body: 'x', reason: 'late', note: 'y', a: 1, b: 2, c: 3, d: 4, e: 5, method: 'POST', path: '/v1/orders/5/void?notify=1' }
    await show(fix([step(1, 'http_request', args), step(2, 'close_ticket', { ticket_id: 1 })]))
    const closed = rows(stepAt(1))
    expect(closed.map(r => r.label)).toEqual(['Method', 'Path', 'Body', 'Reason', 'Note', 'A', 'B', 'C'])
    expect(stepAt(1).querySelector('[data-step-more]')!.textContent).toBe('and 2 more')
    const trigger = stepAt(1).querySelector<HTMLButtonElement>('button[aria-expanded]')!
    await act(async () => { trigger.click() })
    expect(rows(stepAt(1))).toHaveLength(10)
    expect(stepAt(1).querySelector('[data-step-more]')).toBeNull()
    await act(async () => { trigger.click() })
    expect(rows(stepAt(1))).toEqual(closed)
    expect(rows(stepAt(2))).toEqual([{ label: 'Ticket id', value: '1' }])
    expect(stepAt(2).querySelector('[data-step-more]')).toBeNull()
  })

  const NESTED: readonly [string, Record<string, unknown>, readonly string[]][] = [
    ['update_listing', { shelf: { row: 3 }, next: 9 }, ['Shelf row', 'Next']],
    ['send_note', { style: { tags: ['z'] } }, ['Style tags 1']],
    ['set_booking', { room: { count: 2 }, host: { name: 'y' } }, ['Room count', 'Host name']],
  ]
  test.each(NESTED)('%s %j: a nested input is named whole, on the card and on a closed step', async (name, args, labels) => {
    await show(card(name, args))
    expect(rows(host).map(r => r.label)).toEqual(labels)
    await show(fix([step(1, name, args), step(2, 'close_ticket', { ticket_id: 1 })]))
    expect(rows(stepAt(1)).map(r => r.label)).toEqual(labels)
  })

  test('a step on a reviewed tool keeps its short line and no rows while closed', async () => {
    const own: ActionStep = { ...step(1, 'x', {}), guardrail: 'customer', title: 'Reply in Gorgias', summary: 'Tells Lena her jacket ships on Tuesday.', lines: ['body: "Hi Lena"'] }
    await show(fix([own, step(2, 'close_ticket', { ticket_id: 1 })]))
    expect(stepAt(1).querySelector('[data-step-line]')!.textContent).toBe('Tells Lena her jacket ships on Tuesday.')
    expect(rows(stepAt(1))).toEqual([])
  })
})

describe('the card of a call that only may spend', () => {
  const may = { spend: { makes: 'other' as const, quote: 'lost' as const, maybe: true as const } }
  const PRICE = "This may spend credits. Ask for the price first if you're not sure."
  const captionNow = () => host.querySelector('[data-card-caption]')!.textContent

  test('keeps what a person needs first, names it whole and says what waits', async () => {
    await show(card('file_folder', { title: 'x', owner: { team: 'z' }, a: 1, b: 2, c: 3, d: 4, e: 5, at: { method: 'PUT', path: '/folders/9' } }, may))
    expect(rows(host).slice(0, 4)).toEqual([{ label: 'At method', value: 'PUT' }, { label: 'At path', value: '/folders/9' }, { label: 'Title', value: 'x' }, { label: 'Owner team', value: 'z' }])
    expect(rows(host)).toHaveLength(8)
    expect(captionNow()).toBe(`${PRICE} The rest of what it sends is behind Show more.`)
  })

  test('says nothing waits when nothing does, and where a folded value is', async () => {
    await show(card('file_folder', { title: 'x' }, may))
    expect(captionNow()).toBe(PRICE)
    await show(card('file_folder', { title: 'x'.repeat(700) }, may))
    expect(captionNow()).toBe(`${PRICE} Press Show all to see the rest.`)
  })
})
