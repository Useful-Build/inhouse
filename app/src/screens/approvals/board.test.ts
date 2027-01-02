// @vitest-environment jsdom
// Approvals' cards, its groups and its keys, against a fake client. Ways they could break, written first:
//  - a card that must be answered alone shares a row with others, or a group's yes reaches one;
//  - a group's yes sends another revision than the one shown, says Always allow, covers a card left out, or one that arrived
//    after the group was drawn;
//  - one refused card stops the rest, leaves without a word, or takes the group with it;
//  - a double press, or a held key, answers the next request too;
//  - a key answers while someone types, in a dialog, with a modifier, what the card doesn't offer, or a card the keyboard isn't on;
//  - answering leaves the keyboard on nothing, or a card that arrives moves it somewhere else;
//  - after a click the keyboard is on a card with nothing showing it, and a stray letter answers it;
//  - someone writing on one card leaves the others open to a press as they move;
//  - a card that shows all it does needs a second press to answer it (framed.test.ts has the ones that don't);
//  - a card that was approved and then didn't go out is never seen again;
//  - answering another request undoes what was left out, typed or refused on this one;
//  - a request drawn anew under a second press is answered unread;
//  - a reply that comes late takes the keyboard from someone writing on another card, whose next letter answers a third one;
//  - a card is drawn before everything is read, so the ones that come after push it down;
//  - the count holds a question nobody waits on any more, or a card this person can only take back.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { fc, test as prop } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { runs } from '../../../shared/testing/prop-runs.ts'

const fake = vi.hoisted(() => ({ actions: vi.fn(), action: vi.fn(), answerAction: vi.fn(), stopAction: vi.fn(), toasts: [] as string[], questions: [] as unknown[], answerQuestion: vi.fn(), held: undefined as Promise<void> | undefined, reads: 0, count: 0, me: { memberId: 'm_Admin', can: { editTechnical: false } }, approvals: new Set<() => void>() }))
vi.mock('../../agent', () => ({
  demo: null,
  agent: {
    subscribe: () => () => undefined,
    actions: fake.actions, action: fake.action, answerAction: fake.answerAction, stopAction: fake.stopAction, questions: async () => { const read = fake.questions; await fake.held; return read }, answerQuestion: fake.answerQuestion, resolveAction: vi.fn(),
    onActionUpdated: () => () => undefined, onQuestionUpdated: () => () => undefined, onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    me: () => fake.me,
  },
}))
vi.mock('../../shell/asks-count', async real => {
  const { countAsks } = await real<typeof import('../../shell/asks-count')>()
  return { readAsks: async () => { fake.reads++ }, useBrandPerson: () => true, publishAsks: (...lists: Parameters<typeof countAsks>) => { fake.count = countAsks(...lists) } }
})
vi.mock('../../state/store', () => {
  const ui = { phone: false, go: () => undefined, openChat: () => undefined, showToast: (t: string) => { fake.toasts.push(t) }, dismissToast: () => undefined }
  return { useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useCtx: () => ({ data: { people: { members: [] }, chat: { chats: [] } }, agent: { chatTitles: {} } }) }
})
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { Board } = await import('./Board')
type Drafts = import('./Board').Drafts
const { useAgentAsks } = await import('./use-agent-asks')
const { rowsOf } = await import('./rows')
// The form loads with its first opening; here it's in already.
await import('../chat/ChangeForm')
const Page = (props: { drafts?: Drafts }) => createElement(Board, { asks: useAgentAsks(), ...props })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE: ActionCard['can'] = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const VIP = (...records: string[]) => ({ key: 'vip', records, what: 'tagging orders “VIP”' })
const tag = (n: number, o: Partial<ActionCard> = {}): ActionCard => ({
  id: `ac_${String(n).padStart(22, 'A')}`, rev: n, kind: 'ask', state: 'waiting', title: `Add a tag to order ${n}`, lines: ['Tag: VIP'], tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1,
  reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_Admin', askedAt: at(1000), serverNow: at(2000), can: { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }, nudgeAlways: false, approverKind: 'person', like: VIP(`order ${n}`), ...o,
})
const refund = (n: number): ActionCard => tag(n, { kind: 'exact', title: `Refund order ${n}`, guardrail: 'money', reversible: false, can: { ...NONE, approve: true, deny: true }, like: undefined })
const settled = (c: ActionCard, state: ActionCard['state'], o: Partial<ActionCard> = {}): ActionCard => { const { like: _l, ...rest } = c; return { ...rest, state, rev: c.rev + 1, can: NONE, ...o } }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let cards: ActionCard[]
beforeEach(() => {
  vi.useFakeTimers()
  for (const f of [fake.actions, fake.action, fake.answerAction]) f.mockReset()
  fake.held = undefined; fake.reads = 0; fake.toasts = []; fake.questions = []; fake.answerQuestion.mockReset(); fake.approvals.clear()
  fake.actions.mockImplementation(async () => cards)
  fake.answerAction.mockImplementation(async (id: string, _rev: number, choice: string) => settled(cards.find(c => c.id === id)!, choice === 'deny' ? 'denied' : 'approved'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.useRealTimers() })

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
const start = async (...c: ActionCard[]) => { cards = c; await act(async () => root.render(createElement(Page))); await flush() }
/** A read that waits until it's let go. */
const held = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r }); return { promise, resolve } }
/** The moment the cards take no answer after they moved. */
const settle = async () => { await act(async () => { vi.advanceTimersByTime(500) }); await flush() }
const rows = () => [...host.querySelectorAll('[data-request]')].map(r => r.getAttribute('aria-label'))
/** A request's card, by a word of its title. */
const row = (title: string) => [...host.querySelectorAll<HTMLElement>('[data-request]')].find(r => r.getAttribute('aria-label')!.includes(title)) ?? null
/** The request the keyboard is on. */
const on = () => document.activeElement?.closest('[data-request]')?.getAttribute('aria-label')
const arrive = async () => { await act(async () => { fake.approvals.forEach(l => l()) }); await flush() }
const said = () => host.querySelector('[data-said]')!.textContent
/** An answer of a request, the first one's unless named. */
const answer = (key: string, title = '') => row(title)?.querySelector<HTMLButtonElement>(`[data-card-answer="${key}"]`) ?? null
const click = async (b: HTMLElement | null) => { if (!b) throw new Error('nothing to click'); await act(async () => { b.focus(); b.click() }); await flush() }
const key = async (k: string, o: KeyboardEventInit = {}, on: Element = document.activeElement ?? document.body) => {
  await act(async () => { on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })) })
  await flush()
}
const named = (label: string) => [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === label) ?? null

describe('like requests, one answer', () => {
  test('the yes names its count and answers each card once, at the revision shown, never Always allow', async () => {
    await start(tag(1), tag(2), tag(3), refund(4))
    expect(rows()).toEqual(['Tagging orders “VIP”', 'Refund order 4'])
    expect(answer('approve')!.textContent).toBe('Approve all 3')
    await click(answer('approve'))
    expect(fake.answerAction.mock.calls.map(c => c.slice(0, 3))).toEqual([tag(1), tag(2), tag(3)].map(c => [c.id, c.rev, 'once']))
    expect(said()).toContain('Tagging orders “VIP”. 3 requests are going out now.')
    expect(rows()).toEqual(['Refund order 4'])
  })

  test('one left out keeps waiting, on its own', async () => {
    await start(tag(1), tag(2), tag(3))
    await click(named('Leave out: Add a tag to order 2'))
    expect(answer('approve')!.textContent).toBe('Approve all 2')
    await click(answer('approve'))
    expect(fake.answerAction.mock.calls.map(c => c[0])).toEqual([tag(1).id, tag(3).id])
    expect(rows()).toEqual(['Add a tag to order 2'])
  })

  test('two restocks of one item never go out on one yes, not even after the first is answered', async () => {
    const restock = (n: number, item: string) => tag(n, { title: `Add 4 units to item ${item}`, like: { key: 'restock', records: [item], what: 'adding 4 units of stock each' } })
    await start(restock(1, 'A'), restock(2, 'A'), restock(3, 'B'), restock(4, 'C'))
    expect(rows()).toEqual(['Adding 4 units of stock each', 'Add 4 units to item A'])
    await click(answer('approve'))
    expect(fake.answerAction.mock.calls.map(c => c[0])).toEqual([1, 3, 4].map(n => restock(n, '').id))
    expect(rows()).toEqual(['Add 4 units to item A'])
  })

  test('orders shared by two tag requests keep the second one apart', async () => {
    await start(tag(1, { like: VIP('1', '2') }), tag(2, { like: VIP('2', '3') }), tag(3, { like: VIP('3') }))
    expect(rows()).toEqual(['Tagging orders “VIP”', 'Add a tag to order 2'])
  })

  test('one that was answered elsewhere says so and stays; the rest go through', async () => {
    await start(tag(1), tag(2), tag(3))
    fake.answerAction.mockImplementationOnce(async () => { throw new AgentError('conflict', 'x', { current: settled(tag(1), 'denied') as unknown as Record<string, unknown> }) })
    await click(answer('approve'))
    expect(fake.answerAction).toHaveBeenCalledTimes(3)
    expect(said()).toContain('2 requests are going out now.')
    const left = [...host.querySelectorAll('[data-like-card]')].map(r => r.textContent)
    expect(left).toHaveLength(1)
    expect(host.querySelector('[data-like-group] [role=alert]')!.textContent).toBe('Add a tag to order 1: This changed before your answer arrived. Here it is now.')
    expect(left[0]).toContain('Not approved')
    expect(answer('approve')).toBeNull()
  })

  test.each([
    ['is not alike any more', undefined], ['is alike in another way', { key: 'other', records: ['order 2'], what: 'tagging orders “Gift”' }],
  ])('a waiting one whose newer version %s leaves the group: its yes never sends it', async (_, like) => {
    await start(tag(1), tag(2), tag(3))
    cards = [tag(1), tag(2, { rev: 9, like }), tag(3)]
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(rows()).toEqual(['Tagging orders “VIP”', 'Add a tag to order 2'])
    await click(answer('approve'))
    expect(fake.answerAction.mock.calls.map(c => c[0])).toEqual([tag(1).id, tag(3).id])
    expect(rows()).toEqual(['Add a tag to order 2'])
  })

  test('one left out of a group never joins it again', async () => {
    await start(tag(1), tag(2), tag(3))
    fake.answerAction.mockImplementationOnce(async () => { throw new AgentError('unknown', 'x') })
    fake.action.mockImplementation(async () => tag(1))
    await click(named('Leave out: Add a tag to order 2'))
    await click(answer('approve'))
    cards = [tag(1), tag(2, { rev: 9 }), tag(3)]
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(rows()).toEqual(['Tagging orders “VIP”', 'Add a tag to order 2'])
    expect([...host.querySelectorAll('[data-like-card]')]).toHaveLength(1)
  })

  test('one that arrives after the group was drawn waits for its own answer', async () => {
    await start(tag(1), tag(2))
    cards = [...cards, tag(3)]
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(rows()).toEqual(['Tagging orders “VIP”', 'Add a tag to order 3'])
    expect(answer('approve')!.textContent).toBe('Approve all 2')
  })

  prop.prop([fc.array(fc.record({ guardrail: fc.constantFrom(undefined, 'money', 'customer', 'destructive', 'access'), reversible: fc.boolean(), reachesCustomer: fc.boolean(), like: fc.constantFrom(undefined, VIP()) }), { maxLength: 8 })], { numRuns: runs('default') })(
    'every request is in the list once, and only marked ones share a row', drawn => {
      const actions = drawn.map((d, i) => tag(i + 1, d.guardrail || !d.reversible || d.reachesCustomer ? { ...d, like: undefined } : d))
      const list = rowsOf({ questions: [], settled: new Set(), actions, drafts: [], whose: () => null, at: null, answered: new Map(), tried: new Set() })
      expect(list.flatMap(r => (r.kind === 'group' ? r.cards : r.kind === 'action' ? [r.card] : [])).map(c => c.id).sort()).toEqual(actions.map(c => c.id).sort())
      for (const r of list) if (r.kind === 'group') expect(r.cards.every(c => c.like !== undefined)).toBe(true)
      for (const r of list) if (r.kind === 'action') expect(r.section).toBe(r.card.guardrail || !r.card.reversible || r.card.reachesCustomer ? 'alone' : 'quick')
    })
})

describe('from one request to the next', () => {
  test('once the page empties, the last answer is said once and the earlier ones are listed', async () => {
    await start(refund(1), refund(2))
    await click(answer('approve', 'order 1'))
    await settle()
    await click(answer('approve', 'order 2'))
    const text = host.textContent!
    expect(host.querySelector('[data-approvals-empty]')).not.toBeNull()
    expect([1, 2].map(n => text.split(`Refund order ${n}. It`).length - 1)).toEqual([1, 1])
  })

  test('every request that fits its card takes one press; the answered one leaves and the line says what happened', async () => {
    await start(refund(1), refund(2), refund(3))
    expect([1, 2, 3].map(n => answer('approve', `order ${n}`)?.textContent)).toEqual(['Approve', 'Approve', 'Approve'])
    await click(answer('approve', 'order 2'))
    expect(fake.answerAction.mock.calls.map(c => c[0])).toEqual([refund(2).id])
    expect([rows(), said()]).toEqual([['Refund order 1', 'Refund order 3'], 'check_circleRefund order 2. It\'s going out now.'])
    expect(fake.toasts).toEqual([])
  })

  test('the cards close up under the pointer, so a second press right after answers nothing; the keyboard goes on to the next one', async () => {
    await start(refund(1), refund(2), refund(3))
    await key('ArrowDown'); await key('a')
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Requests')
    expect(host.querySelector('[inert]')).not.toBeNull()
    await key('a')
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
    await settle()
    expect([host.querySelector('[inert]'), on()]).toEqual([null, 'Refund order 2'])
    await key('a')
    expect(fake.answerAction).toHaveBeenCalledTimes(2)
  })

  test('after a click the keyboard is on no card, so a stray letter answers nothing', async () => {
    await start(refund(1), refund(2))
    const yes = answer('approve', 'order 1')!
    await act(async () => { yes.focus(); yes.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })) }); await flush()
    await settle()
    expect([rows(), on()]).toEqual([['Refund order 2'], undefined])
    await key('a')
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
  })

  test('while someone writes on one card, a request that arrives holds every other one', async () => {
    await start(refund(1), refund(2))
    await click(answer('change', 'order 2')); await flush()
    const field = row('order 2')!.querySelector('textarea')!
    await act(async () => { field.focus() })
    cards = [...cards, tag(3)]
    await arrive()
    expect(['order 3', 'order 1', 'order 2'].map(t => row(t)!.hasAttribute('inert'))).toEqual([true, true, false])
    expect(document.activeElement).toBe(field)
    await settle()
    expect(host.querySelector('[inert]')).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  test('a request that arrives holds the answers for a moment too, and leaves the keyboard where it was', async () => {
    await start(refund(1), refund(2))
    await key('ArrowDown'); await key('ArrowDown')
    cards = [...cards, tag(3)]
    await arrive()
    expect(rows()).toEqual(['Add a tag to order 3', 'Refund order 1', 'Refund order 2'])
    await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
    await settle()
    expect(on()).toBe('Refund order 2')
  })

  test('an answered card is the same card out of sight, and still is when it comes back in another section', async () => {
    await start(tag(1, { like: undefined }), refund(2))
    const card = row('order 1')!.querySelector('[data-action-card]')!
    fake.action.mockImplementation(async () => settled(tag(1), 'needs_check', { rev: 9, can: { ...NONE, resolve: true } }))
    await click(answer('once', 'order 1'))
    expect([rows(), card.isConnected]).toEqual([['Refund order 2'], true])
    await act(async () => { vi.advanceTimersByTime(2000) }); await flush()
    expect(row('order 1')!.dataset.section).toBe('alone')
    expect(row('order 1')!.querySelector('[data-action-card]')).toBe(card)
  })

  test('a bulk change stays while its rest can be stopped, by whoever approved it, then leaves; it is no answer anyone waits for', async () => {
    const batch = { itemCount: 40, firstLines: [], firstRows: [], totals: { records: 40, units: 40, unitsLabel: 'orders' } }
    const bulk = tag(1, { kind: 'exact', title: 'Tag 40 orders', askedBy: 'm_Dana', approverKind: 'admins', guardrail: 'bulk', like: undefined, batch, can: { ...NONE, approve: true, deny: true } })
    const going = { ...bulk, rev: 3, state: 'sending' as const, can: { ...NONE, stopRest: true } }
    fake.action.mockResolvedValue(going)
    await start(bulk)
    await click(answer('approve'))
    expect(rows()).toEqual(['Tag 40 orders'])
    await act(async () => { vi.advanceTimersByTime(2500) }); await flush()
    expect(answer('stop')?.textContent).toBe('Stop the rest')
    expect(fake.count).toBe(0)
    // Still there when the page is opened again.
    expect(rowsOf({ questions: [], settled: new Set(), actions: [going], drafts: [], whose: () => 'Dana', at: null, answered: new Map(), tried: new Set() }).map(r => [r.id, r.section])).toEqual([[bulk.id, 'alone']])
    fake.action.mockResolvedValue({ ...going, rev: 4, state: 'sent', can: NONE, result: 'Sent. 40 of 40 went out' })
    await act(async () => { vi.advanceTimersByTime(5000) }); await flush()
    expect(said()).toContain('Tag 40 orders. Sent. 40 of 40 went out')
  })

  test('its rest stopped with one still on its way: it stays put, saying so, then says what went out', async () => {
    const batch = { itemCount: 40, firstLines: [], firstRows: [], totals: { records: 40, units: 40, unitsLabel: 'orders' } }
    const going = tag(1, { kind: 'exact', title: 'Tag 40 orders', guardrail: 'bulk', like: undefined, batch, rev: 3, state: 'sending', can: { ...NONE, stopRest: true } })
    const lapsed = 'The rest is stopped. What’s already on its way still finishes.'
    const finishing = { ...going, rev: 4, can: NONE, lapsed }
    fake.action.mockResolvedValue(finishing)
    fake.stopAction.mockResolvedValue(finishing)
    await start(going)
    const drawn = row('Tag 40')
    await click(answer('stop'))
    expect([rows(), row('Tag 40') === drawn]).toEqual([['Tag 40 orders'], true])
    expect(said()).toContain(`Tag 40 orders. ${lapsed}`)
    expect(fake.toasts).toEqual([])
    fake.action.mockResolvedValue({ ...going, rev: 5, state: 'sent', can: NONE, result: 'Sent. 7 of 40 went out; someone stopped the rest', batch: { ...batch, notRunCount: 33 } })
    await act(async () => { vi.advanceTimersByTime(5000) }); await flush()
    expect(rows()).toEqual(['Tag 40 orders'])
    expect(said()).toContain('Tag 40 orders. Sent. 7 of 40 went out; someone stopped the rest. 33 didn’t run.')
  })
  test('an approved card that then did not go out is back in the list', async () => {
    await start(refund(1), refund(2))
    fake.action.mockImplementation(async () => settled(refund(1), 'failed', { rev: 3, result: 'It didn’t go out.' }))
    await click(answer('approve'))
    expect(rows()).toEqual(['Refund order 2'])
    await act(async () => { vi.advanceTimersByTime(2000) }); await flush()
    expect(rows()).toEqual(['Refund order 1', 'Refund order 2'])
    expect(said()).toContain('Refund order 1. It didn’t go out.')
  })
})

describe('a request looked away from', () => {
  const type = async (words: string) => {
    const field = host.querySelector<HTMLTextAreaElement>('[data-request] textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const question = (id: string, o: object = {}) => ({ id, question: `Question ${id}?`, options: ['Yes', 'Not now'], state: 'open', chatId: null, askedAt: at(1000), answer: null, answeredBy: null, ...o })
  const option = (label: string) => [...host.querySelectorAll<HTMLElement>('[data-question] button')].find(b => b.textContent === label || b.querySelector('.flex-1')?.textContent === label) ?? null
  const waiting = () => String(fake.count)

  test('a card left out of a group is still left out on the way back', async () => {
    await start(refund(4), tag(1), tag(2), tag(3))
    await click(named('Leave out: Add a tag to order 2'))
    await click(answer('deny', 'Refund')); await settle()
    fake.answerAction.mockClear()
    expect(answer('approve')!.textContent).toBe('Approve all 2')
    await click(answer('approve'))
    expect(fake.answerAction.mock.calls.map(c => c[0])).toEqual([tag(1).id, tag(3).id])
  })

  test('words typed for a change, and the answers to a question\u2019s earlier steps, are still there', async () => {
    fake.questions = [question('q1', { steps: [{ question: 'First?', options: ['Yes'] }, { question: 'Second?', options: ['Blue'] }] })]
    await start(refund(1))
    await click(option('Yes'))
    // The answer picked shows for a moment before the next question.
    await settle()
    expect(host.querySelector('[data-question] h3')!.textContent).toBe('Second?')
    await click(answer('change', 'Refund')); await flush(); await type('Half of it')
    await click(row('First?'))
    expect(host.querySelector('[data-question] h3')!.textContent).toBe('Second?')
    expect(host.querySelector<HTMLTextAreaElement>('[data-request] textarea')!.value).toBe('Half of it')
  })

  test('a refusal that comes after another request was opened is on the one it refused, for a card and a group', async () => {
    await start(refund(4), refund(5), tag(1), tag(2))
    for (const [title, n] of [['Refund order 4', 1], ['Tagging', 2]] as const) {
      let refuse!: () => void
      const out = new Promise<never>((_, no) => { refuse = () => no(new AgentError('unknown', 'It was refused.')) })
      for (let i = 0; i < n; i++) fake.answerAction.mockImplementationOnce(() => out)
      fake.action.mockImplementation(async (id: string) => cards.find(c => c.id === id)!)
      await click(answer('approve', title))
      await click(row('Refund order 5'))
      await act(async () => { refuse() }); await flush()
      expect(row('Refund order 5')!.querySelector('[role=alert]')).toBeNull()
      expect(row(title)!.querySelectorAll('[role=alert]')).toHaveLength(n)
      await settle()
    }
  })

  test('a question refused after another request was opened stays and says why', async () => {
    fake.questions = [question('q1')]
    let refuse!: () => void
    fake.answerQuestion.mockImplementation(() => new Promise<never>((_, no) => { refuse = () => no(new AgentError('conflict', 'x', { current: question('q1', { state: 'expired' }) })) }))
    await start(refund(1))
    await click(option('Yes'))
    await click(row('Refund'))
    await act(async () => { refuse() }); await flush(); await settle()
    expect(row('Question q1')?.textContent).toContain('so your Inhouse agent stopped waiting.')
  })

  test('a card of a group that is no longer there keeps its line and leaves the count', async () => {
    await start(tag(1), tag(2), tag(3))
    fake.answerAction.mockImplementationOnce(async () => { throw new AgentError('not_found', 'x') })
    expect(waiting()).toBe('3')
    await click(answer('approve'))
    expect(host.querySelectorAll('[data-like-group] [role=alert]')).toHaveLength(1)
    expect(waiting()).toBe('0')
  })

  test('a connect card stays connected, and leaves the count', async () => {
    const connect = { kind: 'catalog', catalogKey: 'klaviyo', name: 'Klaviyo', reason: 'For the emails' }
    fake.questions = [question('q1', { connect, options: ['Connect', 'Not now'] }), question('q2')]
    fake.answerQuestion.mockImplementation(async () => question('q1', { connect, options: ['Connect', 'Not now'], state: 'answered', answer: 'Not now', answeredBy: 'm_Admin' }))
    await start(refund(1))
    expect(waiting()).toBe('3')
    await click(option('Not now'))
    expect(waiting()).toBe('2')
    expect([...row('Question q1')!.querySelectorAll('button')].map(b => b.textContent)).not.toContain('Not now')
    // Read, it's done with: looking at something else takes it off the list.
    await click(row('Refund'))
    expect(host.querySelector('[data-request="q1"]')).toBeNull()
  })

  test('a question answered elsewhere leaves the list; the one being read stays, offering nothing, until another is opened', async () => {
    fake.questions = [question('q1'), question('q2')]
    await start(refund(1))
    await click(row('Question q1'))
    fake.questions = []
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(waiting()).toBe('1')
    expect(rows()).toEqual(['Question q1?', 'Refund order 1'])
    expect(host.querySelector('[data-question]')!.textContent).toContain("isn't waiting for this answer any more")
    expect(option('Yes')).toBeNull()
    await click(row('Refund'))
    expect(rows()).toEqual(['Refund order 1'])
  })

  test('a question opened after it was settled elsewhere offers nothing, once the page has heard', async () => {
    fake.questions = [question('q1'), question('q2')]
    await start()
    const hold = held()
    fake.questions = []; fake.held = hold.promise
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    await click(row('Question q2'))
    expect(option('Yes')).not.toBeNull()
    hold.resolve(); await flush()
    expect(waiting()).toBe('0')
    expect(option('Yes')).toBeNull()
    expect(host.querySelector('[data-question]')!.textContent).toContain("isn't waiting for this answer any more")
  })

  test('what a notice told of while the page was first read is listed and counted', async () => {
    const hold = held()
    fake.held = hold.promise
    fake.actions.mockImplementationOnce(async () => { await hold.promise; return [] })
    await start(refund(1))
    fake.questions = [question('q1')]; fake.held = undefined
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    expect(rows()).toEqual([])
    hold.resolve(); await flush()
    expect(rows()).toEqual(['Question q1?', 'Refund order 1'])
    expect(waiting()).toBe('2')
  })

  test('the demo\u2019s drafts wait for the agent\u2019s requests, so nothing drawn is pushed down and every card takes an answer at once', async () => {
    const hold = held()
    fake.held = hold.promise
    cards = [refund(1)]
    const drafts: Drafts = { rows: [{ id: 'd1', title: 'Restock 11 units', alone: false }], card: () => 'Restock 11 units', said: () => '' }
    await act(async () => root.render(createElement(Page, { drafts }))); await flush()
    expect(rows()).toEqual([])
    hold.resolve(); await flush()
    expect(rows()).toEqual(['Restock 11 units', 'Refund order 1'])
    expect(host.querySelector('[inert]')).toBeNull()
  })

  test('a card this person can only take back waits on the team, and is not counted', async () => {
    await start(refund(1), { ...refund(2), can: { ...NONE, withdraw: true }, approverKind: 'admins', waitingFor: 'an admin' })
    expect(host.querySelector('[data-section=team]')!.textContent).toContain('Refund order 2')
    expect(waiting()).toBe('1')
  })
})

describe('what is still asked', () => {
  const elsewhere = async (...now: ActionCard[]) => {
    fake.action.mockImplementation(async (id: string) => now.find(c => c.id === id)!)
    cards = now.filter(c => c.state === 'waiting')
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
  }

  test('a card settled elsewhere leaves the list, a teammate\u2019s too; the one being read says how it went until another is opened', async () => {
    const theirs = { ...refund(3), askedBy: 'm_Dana', can: NONE, approverKind: 'person' as const }
    await start(refund(1), refund(2), theirs, refund(4))
    await click(row('Refund order 1'))
    await elsewhere(settled(refund(1), 'denied'), settled(refund(2), 'sent'), settled(theirs, 'sent'), refund(4))
    expect(rows()).toEqual(['Refund order 1', 'Refund order 4'])
    expect(fake.count).toBe(1)
    await click(host.querySelectorAll<HTMLElement>('[data-request]')[1]!)
    expect(rows()).toEqual(['Refund order 4'])
  })

  test('a group counts only the cards that still wait', async () => {
    await start(tag(1), tag(2), tag(3))
    await elsewhere(tag(1), tag(2), settled(tag(3), 'sent'))
    expect(host.querySelector('[data-request]')!.textContent).toContain('Approve all 2')
    expect(answer('approve')!.textContent).toBe('Approve all 2')
  })

  test('cards of a group that come back needing a check are each on their own, with their own answers', async () => {
    await start(tag(1), tag(2), tag(3))
    fake.action.mockImplementation(async (id: string) => settled(cards.find(c => c.id === id)!, id === tag(3).id ? 'sent' : 'needs_check', { rev: 9, can: { ...NONE, resolve: true } }))
    await click(answer('approve'))
    await act(async () => { vi.advanceTimersByTime(2000) }); await flush()
    expect(rows()).toEqual(['Add a tag to order 1', 'Add a tag to order 2'])
    expect([...host.querySelectorAll('[data-request] [data-card-actions] button')].map(b => b.textContent)).toEqual(['It went out', "It didn't go out", 'It went out', "It didn't go out"])
  })

  test('a group\u2019s answer has the badge read again', async () => {
    await start(tag(1), tag(2))
    const before = fake.reads
    await click(answer('deny'))
    expect(fake.reads).toBeGreaterThan(before)
  })
})

describe('a request drawn anew while it is open', () => {
  const changed = (c: ActionCard) => new AgentError('conflict', 'x', { current: { ...c, rev: 9, lines: ['Tag: VIP', 'Something new'] } as unknown as Record<string, unknown> })

  test.each([['a group', [tag(1), tag(2), tag(3)]], ['a single card', [refund(1)]]] as const)('%s takes no second press until it can be read', async (_, list) => {
    await start(...list)
    await key('ArrowDown')
    fake.answerAction.mockImplementationOnce(async () => { throw changed(list[0]!) })
    await key('a')
    const sent = fake.answerAction.mock.calls.length
    expect(sent).toBe(list.length)
    expect(host.querySelector('[data-request][inert]')).not.toBeNull()
    await key('a')
    expect(fake.answerAction).toHaveBeenCalledTimes(sent)
    await settle()
    await key('a')
    expect(fake.answerAction).toHaveBeenCalledTimes(sent + 1)
  })

  /** Opens the change form, types in it, then redraws the card as `next`. */
  const redrawnWhileTyping = async (next: ActionCard) => {
    await start(refund(1))
    await key('ArrowDown'); await key('c'); await flush()
    const field = host.querySelector<HTMLTextAreaElement>('[data-request] textarea')!
    field.focus()
    cards = [next]
    fake.action.mockImplementation(async () => next)
    await act(async () => { fake.approvals.forEach(l => l()) }); await flush()
    return field
  }

  test('someone writing what to change goes on writing', async () => {
    const field = await redrawnWhileTyping({ ...refund(1), rev: 9, lines: ['Something new'] })
    expect(host.textContent).toContain('Something new')
    expect(host.querySelector('[data-request][inert]')).toBeNull()
    expect(document.activeElement).toBe(field)
  })

  test.each(['a card', 'a question'])('a late reply to %s leaves someone writing on another one where they are: the letters answer nothing', async kind => {
    if (kind === 'a question') fake.questions = [{ id: 'q1', question: 'Question q1?', options: ['Yes', 'No'], state: 'open', chatId: null, askedAt: at(1000), answer: null, answeredBy: null }]
    await start(refund(1), refund(2), refund(3))
    let reply!: () => void
    const wait = new Promise<void>(r => { reply = r })
    fake.answerAction.mockImplementationOnce(async () => { await wait; return settled(refund(1), 'approved') })
    fake.answerQuestion.mockImplementationOnce(async () => { await wait; return { id: 'q1', question: 'Question q1?', options: ['Yes', 'No'], state: 'answered', chatId: null, askedAt: at(1000), answer: 'Yes', answeredBy: 'm_Admin' } })
    await click(kind === 'a card' ? answer('approve', 'order 1') : host.querySelector<HTMLElement>('[data-question-option="1"]'))
    await click(answer('change', 'order 3')); await flush()
    const field = row('order 3')!.querySelector('textarea')!
    await act(async () => { field.focus() })
    const before = rows().length
    await act(async () => { reply() }); await flush(); await settle()
    expect(rows()).toHaveLength(before - 1)
    expect(document.activeElement).toBe(field)
    const sent = fake.answerAction.mock.calls.length
    await key('a'); await key('n')
    expect(fake.answerAction).toHaveBeenCalledTimes(sent)
  })

  test('a form that goes with the redraw leaves the next letter answering nothing', async () => {
    const field = await redrawnWhileTyping({ ...refund(1), rev: 9, can: { ...NONE, approve: true } })
    expect(field.isConnected).toBe(false)
    await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
  })
})

describe('the keys', () => {
  test('Up and Down move from card to card; N says no to the one the keyboard is on; its answers show their keys once one is used', async () => {
    await start(refund(1), refund(2))
    await key('a')
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(host.querySelectorAll('kbd')).toHaveLength(0)
    await key('ArrowDown')
    expect(on()).toBe('Refund order 1')
    await key('ArrowDown')
    expect(document.activeElement?.getAttribute('data-request')).toBe(refund(2).id)
    expect([...host.querySelectorAll('kbd')].map(k => k.textContent)).toEqual(['A', 'C', 'N'])
    expect(row('Refund order 1')!.querySelector('kbd')).toBeNull()
    await key('n')
    expect(fake.answerAction.mock.calls[0]!.slice(0, 3)).toEqual([refund(2).id, 2, 'deny'])
  })

  test('a pointer going down on another card brings no keys onto its answers, so the button stays under the press; done, it is the card the keys are for', async () => {
    await start(refund(1), refund(2))
    await key('ArrowDown')
    const labels = () => [...row('Refund order 2')!.querySelectorAll('kbd')].length
    const more = row('Refund order 2')!.querySelector<HTMLElement>('[data-card-answer="change"]')!
    // A browser marks a pointer's focus as not visible; jsdom marks every one as visible.
    const matches = vi.spyOn(more, 'matches').mockImplementation(sel => sel !== ':focus-visible')
    await act(async () => { more.focus() })
    expect(document.activeElement).toBe(more)
    expect(labels()).toBe(0)
    matches.mockRestore()
    // Let go elsewhere, it was no click: the keys still show on the first card, so none answers this one.
    await key('n')
    expect(fake.answerAction).not.toHaveBeenCalled()
    await act(async () => { row('Refund order 2')!.querySelector('h3')!.click() })
    expect(labels()).toBe(3)
    await key('n')
    expect(fake.answerAction.mock.calls[0]!.slice(0, 3)).toEqual([refund(2).id, 2, 'deny'])
  })

  test('nothing on a held key, with a modifier, while typing, in a dialog, or for an answer the card lacks', async () => {
    await start(refund(1), tag(2, { like: undefined, can: NONE, approverKind: 'admins' }))
    await key('ArrowDown'); await key('ArrowDown'); await key('ArrowUp')
    await key('a', { repeat: true })
    for (const m of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'] as const) await key('a', { [m]: true })
    const field = document.createElement('textarea'); host.firstElementChild!.append(field); field.focus()
    await key('a'); await key('n')
    field.remove()
    const dialog = document.createElement('div'); dialog.setAttribute('role', 'dialog'); document.body.append(dialog)
    await key('a')
    dialog.remove()
    await key('ArrowDown')
    expect(on()).toBe('Add a tag to order 2')
    await key('a'); await key('n'); await key('c')
    expect(fake.answerAction).not.toHaveBeenCalled()
  })

  test('A allows an ask card once, never always, even when the server puts Always allow first', async () => {
    await start(tag(1, { like: undefined, nudgeAlways: true }))
    await key('ArrowDown'); await key('a')
    expect(fake.answerAction.mock.calls[0]!.slice(0, 3)).toEqual([tag(1).id, 1, 'once'])
  })
})
