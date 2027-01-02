// @vitest-environment jsdom
// Approvals on a computer, where every card is one height. Ways it could break, written first:
//  - a yes covers a line that's behind Show all: a payment taken as an order ships, a custom tool's input, a cut message;
//  - a whole fix is approved in its panel while a step's items load, after they failed to, or with a long value folded;
//  - how much a call is for goes behind Show all;
//  - the second press of a double one on Approve answers in the panel that just opened;
//  - a harmless card, or a risky one that shows everything, needs two presses;
//  - a note, a warning or a lapsed line is counted as a row, or goes behind Show all;
//  - a clicked card shows no ring, or the keys stop working once the panel is open;
//  - a number picks an answer on a question the keyboard isn't on, or while someone types their own words;
//  - own words are offered where the server refuses them, or Back loses them.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard, ActionStep, Question } from '../../agent/types'

const fake = vi.hoisted(() => ({ actions: vi.fn(), action: vi.fn(), answerAction: vi.fn(), actionItems: vi.fn(), questions: vi.fn(), answerQuestion: vi.fn(), approvals: new Set<() => void>(), phone: false }))
vi.mock('../../agent', () => ({
  demo: null,
  agent: {
    subscribe: () => () => undefined, actions: fake.actions, action: fake.action, answerAction: fake.answerAction, actionItems: fake.actionItems, questions: fake.questions, answerQuestion: fake.answerQuestion,
    onActionUpdated: () => () => undefined, onQuestionUpdated: () => () => undefined, onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    me: () => ({ memberId: 'm_Admin', can: { editTechnical: false } }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined, useBrandPerson: () => true, publishAsks: () => undefined }))
vi.mock('../../state/store', () => {
  const ui = () => ({ phone: fake.phone, go: () => undefined, openChat: () => undefined, showToast: () => undefined, dismissToast: () => undefined })
  return { useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: ReturnType<typeof ui>) => unknown) => pick(ui()), useCtx: () => ({ data: { people: { members: [] }, chat: { chats: [] } }, agent: { chatTitles: {} } }) }
})
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { Board } = await import('./Board')
const { useAgentAsks } = await import('./use-agent-asks')
await import('../chat/CardSheet')
const Page = () => createElement(Board, { asks: useAgentAsks() })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (n: number, o: Partial<ActionCard> = {}): ActionCard => ({
  id: `ac_${String(n).padStart(22, 'A')}`, rev: 1, kind: 'exact', state: 'waiting', title: `Tag order ${n}`, lines: ['Tag: VIP'], tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1,
  reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_Admin', askedAt: at(1000), serverNow: at(2000), can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})
const PAYS = 'If the store takes payment when an order ships, this takes it.'
const ship = (n: number, o: Partial<ActionCard> = {}) => card(n, {
  title: `Mark order ${n} as shipped`, guardrail: 'customer', reversible: false,
  lines: ['Everything that still ships from your own locations is marked shipped. What a fulfillment service ships is left alone.', 'No tracking number.', 'The customer isn’t emailed.', PAYS], ...o,
})
const question = (o: Partial<Question> = {}): Question => ({
  id: 'q_CCCCCCCCCCCCCCCCCCCCCC', state: 'open', question: 'Which box size?', options: ['Small', 'Large'], chatId: null, askedAt: at(1000), expiresAt: at(9000), answer: null, answeredBy: null, answeredAt: null, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers()
  for (const f of [fake.actions, fake.action, fake.answerAction, fake.actionItems, fake.questions, fake.answerQuestion]) f.mockReset()
  fake.approvals.clear(); fake.phone = false
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.useRealTimers() })
const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
const wait = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms) }); await flush() }
const start = async (cards: ActionCard[], questions: Question[] = []) => {
  fake.actions.mockImplementation(async () => cards); fake.questions.mockImplementation(async () => questions)
  fake.answerAction.mockImplementation(async (id: string, _rev: number, choice: string) => ({ ...cards.find(c => c.id === id)!, state: choice === 'deny' ? 'denied' : 'approved', rev: 2, can: NONE }))
  await act(async () => root.render(createElement(Page))); await flush()
}
const key = async (k: string) => {
  await act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
  await flush()
}
const click = async (b: Element | null | undefined) => { if (!(b instanceof HTMLElement)) throw new Error('nothing to click'); await act(async () => { b.focus(); b.click() }); await flush() }
const request = (title: string) => [...host.querySelectorAll<HTMLElement>('[data-request]')].find(r => r.getAttribute('aria-label')!.includes(title))!
const yes = (within: ParentNode) => within.querySelector('[data-card-answer="approve"]')
const panel = () => document.querySelector<HTMLElement>('[data-card-sheet]')
const rowsIn = (within: ParentNode) => [...within.querySelectorAll('[data-row]')].map(r => r.textContent)

describe('a risky card with something behind Show all', () => {
  test('an order marked shipped is never approved with the payment line out of sight', async () => {
    await start([ship(1)])
    const c = request('order 1')
    expect(c.textContent).not.toContain(PAYS)
    expect(c.querySelector('[data-show-all]')!.textContent).toBe('Show all 4')
    await click(yes(c))
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(rowsIn(panel()!)).toHaveLength(4)
    expect(panel()!.textContent).toContain(PAYS)
    // The second press of a double one was meant for the card: the panel's answers are out of its reach.
    expect(yes(panel()!)!.closest('[inert]')).not.toBeNull()
    await wait(500)
    expect(yes(panel()!)!.closest('[inert]')).toBeNull()
    await click(yes(panel()!))
    expect(fake.answerAction.mock.calls.map(x => x[2])).toEqual(['approve'])
  })

  test('the same from the keyboard, and A, N, Up and Down work in the panel', async () => {
    await start([ship(1), ship(2)])
    await key('ArrowDown'); await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
    const list = panel()!.querySelector<HTMLElement>('[data-sheet-list]')!
    const scrolled = vi.fn(); list.scrollBy = scrolled as typeof list.scrollBy
    await key('ArrowDown')
    expect(scrolled).toHaveBeenCalledTimes(1)
    await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
    await wait(500); await key('a')
    expect(fake.answerAction.mock.calls.map(x => [x[0], x[2]])).toEqual([[ship(1).id, 'approve']])
    expect(panel()).toBeNull()
    await wait(500)
    // Given with the keyboard, the answer takes it on to the next request.
    expect(document.activeElement?.closest('[data-request]')?.getAttribute('aria-label')).toBe('Mark order 2 as shipped')
    await click(request('order 2').querySelector('[data-show-all]'))
    await wait(500); await key('n')
    expect(fake.answerAction.mock.calls.at(-1)!.slice(0, 3)).toEqual([ship(2).id, 1, 'deny'])
  })

  test('a custom tool’s card too', async () => {
    await start([card(1, { title: 'send_note in Acme', guardrail: 'unreviewed', reversible: false, lines: ['to: "ada"', 'text: "hi"', 'urgent: true', 'charge: 40'] })])
    await click(yes(host))
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(rowsIn(panel()!)).toHaveLength(4)
  })

  test('a text that doesn’t show whole counts as out of sight', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.hasAttribute('data-fit') ? 200 : 0 })
    await start([card(1, { title: 'Post to #ops', guardrail: 'customer', lines: ['A long message. '.repeat(40).trim()] })])
    expect(host.querySelector('[data-show-all]')!.textContent).toBe('Show all')
    await click(yes(host))
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(panel()).not.toBeNull()
  })

  test('No is given in place', async () => {
    await start([ship(1)])
    await click(host.querySelector('[data-card-answer="deny"]'))
    expect(fake.answerAction.mock.calls.map(x => x[2])).toEqual(['deny'])
  })
})

describe('a whole fix', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' }))
  const items = { items: rows.map((row, i) => ({ n: i + 1, line: row.ref, row, state: 'pending' })) }
  const of = { rev: 1, state: 'waiting' as const, tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, canResolve: false }
  const TAG: ActionStep = { ...of, n: 1, id: 'ac_TAG', title: 'Tag 12 orders', summary: 'Tag 12 orders', lines: [], batch: { itemCount: 12, firstLines: [], firstRows: rows.slice(0, 10), totals: { records: 12, units: 12, unitsLabel: 'orders' } } }
  const LONG = `${'A long message. '.repeat(44)}The end.`
  const SEND: ActionStep = { ...of, n: 2, id: 'ac_SEND', title: 'Send in Acme', summary: 'Send in Acme', lines: ['to: "ada"', `body: ${JSON.stringify(LONG)}`, 'amount: 500'], tool: { accountId: 'mcp:acme', label: 'Acme' }, guardrail: 'unreviewed', reversible: false }
  const open = async (...steps: ActionStep[]) => {
    await start([card(1, { title: '2 changes', lines: [], reversible: false, steps: { items: steps, counts: { done: 0, failed: 0, unclear: 0, notRun: 0 } } })])
    await click(yes(host)); await wait(500)
  }
  const button = () => yes(panel()!) as HTMLButtonElement

  test('takes no yes while a step’s items load, and a No all the same', async () => {
    let done!: (page: typeof items) => void
    fake.actionItems.mockReturnValue(new Promise(r => { done = r }))
    await open(TAG, SEND)
    expect(panel()!.textContent).toContain('Loading 10 of 12.')
    await click(button()); await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(panel()!.textContent).toContain('You can approve once every row has loaded.')
    expect(panel()!.querySelector<HTMLButtonElement>('[data-card-answer="deny"]')!.disabled).toBe(false)
    await act(async () => { done(items) }); await flush()
    expect(panel()!.querySelectorAll('[data-item]')).toHaveLength(12)
    await click(button())
    expect(fake.answerAction.mock.calls.map(x => [x[2], x[3]])).toEqual([['approve', { steps: 2 }]])
  })

  test('takes no yes after that failed, until it’s tried again', async () => {
    fake.actionItems.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(items)
    await open(TAG, SEND)
    expect(panel()!.querySelector('[role="alert"]')).not.toBeNull()
    await click(button())
    expect(fake.answerAction).not.toHaveBeenCalled()
    await click([...panel()!.querySelectorAll('button')].find(b => b.textContent === 'Try again'))
    await click(button())
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
  })

  test('shows a long value and every input whole, with nothing to unfold or close', async () => {
    await open({ ...SEND, n: 1, lines: [...SEND.lines, ...Array.from({ length: 45 }, (_, i) => `field_${i}: "x"`)] }, { ...SEND, id: 'ac_2' })
    expect(panel()!.querySelectorAll('[data-step="1"] [data-arg]')).toHaveLength(48)
    expect(panel()!.textContent).toContain(LONG)
    expect(panel()!.querySelector('[data-arg-folded], [data-arg-show-all], [data-args-show-all], [aria-expanded]')).toBeNull()
  })

  test('says a custom tool’s amount on the card', async () => {
    fake.actionItems.mockResolvedValue(items)
    await start([card(1, { title: '2 changes', lines: [], reversible: false, steps: { items: [TAG, SEND], counts: { done: 0, failed: 0, unclear: 0, notRun: 0 } } })])
    expect(host.querySelector('[data-step="2"]')!.textContent).toContain('Amount: 500')
  })
})

describe('one press is enough', () => {
  test('for a risky card that shows everything, and for a harmless one with more behind Show all', async () => {
    await start([ship(1, { lines: ['No tracking number.', PAYS] }), card(2, { lines: ['a', 'b', 'c', 'd', 'e'] })])
    expect(request('order 1').querySelector('[data-show-all]')).toBeNull()
    await click(yes(request('order 1'))); await wait(500)
    expect(request('order 2').querySelector('[data-show-all]')!.textContent).toBe('Show all 5')
    await click(yes(request('order 2')))
    expect(fake.answerAction).toHaveBeenCalledTimes(2)
  })
  test('a phone draws the card in full, with no panel first', async () => {
    fake.phone = true
    await start([ship(1)])
    expect(host.textContent).toContain(PAYS)
    await click(yes(host))
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
  })
})

describe('what stands on the card', () => {
  test('three rows in the server’s order; a note and a lapsed line always show and are never counted', async () => {
    await start([card(1, { lines: ['one', 'two', 'three', 'four'], lapsed: 'It went back to waiting.', detail: { rows: [], note: 'Read a day ago.' } })])
    expect(rowsIn(host)).toEqual(['one', 'two', 'three'])
    for (const t of ['It went back to waiting.', 'Read a day ago.', 'and 1 more', 'Show all 4']) expect(host.textContent).toContain(t)
    await click(host.querySelector('[data-show-all]'))
    expect(rowsIn(panel()!)).toEqual(['one', 'two', 'three', 'four'])
    for (const t of ['It went back to waiting.', 'Read a day ago.']) expect(panel()!.textContent).toContain(t)
  })
  test('writing what to change takes no row away: the card grows instead', async () => {
    // Too tall for the page's one height, and never for a card that grows.
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.classList.contains('basis-0') ? 200 : 0 })
    await start([card(1, { lines: ['Tag: VIP', 'Tag: Gift', 'Tag: Wholesale'] })])
    expect(rowsIn(host)).toEqual(['Tag: VIP'])
    await click(host.querySelector('[data-card-answer="change"]'))
    expect(rowsIn(host)).toEqual(['Tag: VIP', 'Tag: Gift', 'Tag: Wholesale'])
  })

  test('with room for one row, it’s how much the call is for', async () => {
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) { return this.classList.contains('basis-0') ? 200 : 0 })
    await start([card(1, { title: 'pay in Acme', guardrail: 'unreviewed', movesMoney: true, lines: ['customer: "ada"', 'description: "Trail tee"', 'currency: "usd"', 'amount: 4200'] })])
    expect(rowsIn(host)).toEqual(['Amount4200'])
  })

  test('a clicked card is the marked one, and only it', async () => {
    await start([card(1), card(2)])
    await click(request('order 2'))
    expect([...host.querySelectorAll('[data-at]')].map(r => r.getAttribute('aria-label'))).toEqual(['Tag order 2'])
    expect(request('order 2').className).toContain('data-at:outline-2')
  })
})

describe('a question', () => {
  const STEPS = [{ question: 'Which stores?', options: ['Every store', 'Online only'] }, { question: 'How far ahead?', options: ['2 weeks', '4 weeks'] }]
  const own = () => host.querySelector<HTMLInputElement>('[data-question-own] input')
  const type = (words: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(own(), words)
    own()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = async () => { await act(async () => { host.querySelector('[data-question-own]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) }); await flush() }
  const heading = () => host.querySelector('h3')!.textContent

  test('number keys pick its answers, each shown a moment before the next question; on a card they do nothing', async () => {
    fake.answerQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Online only', answers: ['Online only', '2 weeks'], answeredBy: 'm_Admin' }))
    await start([card(1)], [question({ question: 'Which stores?', options: STEPS[0]!.options, steps: STEPS })])
    await key('2')
    expect(host.querySelector('[data-picked]')).toBeNull()
    await key('ArrowDown'); await key('2')
    expect(host.querySelector('[data-picked]')!.getAttribute('data-question-option')).toBe('2')
    await key('1')
    expect(heading()).toBe('Which stores?')
    await wait(420)
    expect(heading()).toBe('How far ahead?')
    await key('9'); await key('1')
    expect(fake.answerQuestion).toHaveBeenCalledWith(question().id, { answers: ['Online only', '2 weeks'] })
  })

  test('with less motion asked for, the next question comes at once', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }))
    await start([], [question({ question: 'Which stores?', options: STEPS[0]!.options, steps: STEPS })])
    fake.answerQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Every store', answers: ['Every store', '4 weeks'], answeredBy: 'm_Admin' }))
    await key('ArrowDown'); await key('1')
    expect(heading()).toBe('How far ahead?')
    // The second press of a quick double one was meant for the question before.
    await key('1')
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    await wait(420); await key('2')
    expect(fake.answerQuestion).toHaveBeenCalledWith(question().id, { answers: ['Every store', '4 weeks'] })
    vi.unstubAllGlobals()
  })

  test('Something else: Send shows once there are words, the keys type into it, and Back brings the words back', async () => {
    fake.answerQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Only Leeds', answers: ['Only Leeds', '4 weeks'], answeredBy: 'm_Admin' }))
    await start([], [question({ question: 'Which stores?', options: STEPS[0]!.options, steps: STEPS })])
    expect(host.querySelector('[data-question-own] button')).toBeNull()
    await click(own()); await key('1')
    expect(host.querySelector('[data-picked]')).toBeNull()
    await type('  '); await send()
    expect(heading()).toBe('Which stores?')
    await type(' Only Leeds ')
    expect(host.querySelector('[data-question-own] button')!.textContent).toBe('Send')
    await send(); await wait(420)
    expect([heading(), own()!.value]).toEqual(['How far ahead?', ''])
    await click([...host.querySelectorAll('button')].find(b => b.textContent === 'Back'))
    expect(own()!.value).toBe('Only Leeds')
    await send(); await wait(420); await click(host.querySelector('[data-question-option="2"]'))
    expect(fake.answerQuestion).toHaveBeenCalledWith(question().id, { answers: [{ text: 'Only Leeds' }, '4 weeks'] })
  })

  test('no own words where the server takes one of the options only', async () => {
    await start([], [question({ optionsOnly: true })])
    expect([own(), host.querySelectorAll('[data-question-option]').length]).toEqual([null, 2])
  })
})

describe('a read after a live notice that fails', () => {
  test('is tried again until it lands, so a card settled elsewhere leaves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await start([card(1)])
    fake.action.mockRejectedValue(new Error('offline'))
    fake.actions.mockImplementation(async () => [])
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(request('order 1')).toBeDefined()
    expect(warn).toHaveBeenCalled()
    fake.action.mockResolvedValue(card(1, { state: 'sent', rev: 4, can: NONE }))
    await wait(2000)
    expect(host.querySelectorAll('[data-request]')).toHaveLength(0)
    const reads = fake.actions.mock.calls.length
    await wait(60_000)
    expect(fake.actions.mock.calls.length).toBe(reads)
  })
})
