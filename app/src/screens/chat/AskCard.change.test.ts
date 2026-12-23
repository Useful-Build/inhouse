// @vitest-environment jsdom
// "Change something" on an approval: what should be different, sent with the No. Ways it could break, written first:
//  - it shows where No doesn't, or for someone who can only watch;
//  - the words are lost: to a Cancel, a refusal, or by opening the card's list; or an empty note is sent;
//  - a batch's note goes without what the card showed, so items that joined are declined unseen;
//  - the keyboard drops to the page as the form opens or closes, or Escape in the list closes the list over the words;
//  - the card reads as a plain No (struck through, "You said no") after a change was asked for;
//  - the note shows to someone the server didn't send it to.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { TooltipProvider } from '@/components/ui/tooltip'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), actionItems: vi.fn(), toasts: [] as string[] }))
vi.mock('../../agent', () => ({
  agent: { action: fake.action, answerAction: fake.answerAction, actionItems: fake.actionItems, onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }) },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }),
  useUi: (pick: (s: { phone: boolean; showToast: (t: string) => void }) => unknown) => pick({ phone: false, showToast: t => { fake.toasts.push(t) } }),
}))
const { AskCard } = await import('./AskCard')
await Promise.all([import('./ChangeForm'), import('./BatchSheet')])
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'exact', state: 'waiting', title: 'Stop overselling variant 7215', lines: ['Then stops at zero.'], tool: { accountId: 'shopify:store', label: 'Shopify' },
  records: 1, reachesCustomer: false, reversible: true, chatId: null, askedBy: 'm_A', askedAt: instant(1000), serverNow: instant(2000), can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})
const rows = Array.from({ length: 6 }, (_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' }))
const batch = card({ title: 'Tag 6 orders as “VIP”', lines: [], records: 6, guardrail: 'bulk', batch: { itemCount: 6, firstLines: rows.map(r => r.ref), firstRows: rows, totals: { records: 6, units: 6, unitsLabel: 'orders' } } })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.action.mockReset(); fake.answerAction.mockReset(); fake.toasts = []
  fake.actionItems.mockReset().mockResolvedValue({ items: rows.map((row, i) => ({ n: i + 1, line: row.ref, row, state: 'pending' })) })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })

const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve() })
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { key: c.id, actionId: c.id, initial: c })))); await flush() }
const within = (sel: string | null) => (sel === null ? host : document.querySelector<HTMLElement>(sel)!)
const button = (name: string, sel: string | null = null) => {
  const b = [...within(sel).querySelectorAll<HTMLButtonElement>('button')].find(x => [...x.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('') === name)
  if (!b) throw new Error(`no button ${name}`)
  return b
}
const click = async (name: string, sel: string | null = null) => { await act(async () => { button(name, sel).click() }); await flush() }
const field = () => document.querySelector<HTMLTextAreaElement>('[data-change-form] textarea')
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text)
  field()!.dispatchEvent(new Event('input', { bubbles: true }))
})
const key = async (k: string, o: KeyboardEventInit = {}) => { await act(async () => { field()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o })) }); await flush() }

describe('asking for a change', () => {
  test('stands beside No, and only where No does', async () => {
    await show(card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', can: { ...NONE, withdraw: true } }))
    expect(host.textContent).not.toContain('Change something')
    await show(card())
    expect(host.querySelector('[data-card-answer="change"]')).not.toBeNull()
  })
  test('the form takes the keyboard; the words go with the No; the card says it was sent back, not refused', async () => {
    fake.answerAction.mockImplementation(async (_id, rev, _choice, _covers, changeNote) => card({ rev: rev + 1, state: 'denied', can: NONE, changeNote }))
    await show(card())
    await click('Change something')
    expect(document.activeElement).toBe(field())
    expect(button('Send change').disabled).toBe(true)
    type('   ')
    expect(button('Send change').disabled).toBe(true)
    type('  Tag the 5 orders too ')
    await click('Send change')
    expect(fake.answerAction.mock.calls).toEqual([['ac_AAAAAAAAAAAAAAAAAAAAAA', 1, 'deny', undefined, 'Tag the 5 orders too']])
    expect(host.querySelector('[data-card-kicker]')?.textContent).toBe('Sent back')
    expect(host.textContent).toContain('You sent it back for a change. Nothing went out.')
    expect(host.querySelector('[data-card-change]')?.textContent).toContain('Tag the 5 orders too')
    expect(host.querySelector('[data-action-card]')?.hasAttribute('data-struck')).toBe(false)
    expect(document.activeElement).toBe(host.querySelector('h3'))
    expect(fake.toasts).toEqual(['Sent back. Your Inhouse agent will draft it again.'])
  })
  test('for a Slack channel’s task the form says who can read what comes of it', async () => {
    await show(card({ inChannel: true }))
    await click('Change something')
    expect(host.querySelector('[data-change-form]')?.textContent).toContain('Everyone there can read what comes of your answer.')
    await show(card({ id: 'ac_CCCCCCCCCCCCCCCCCCCCCC' }))
    await click('Change something')
    expect(host.querySelector('[data-change-form]')?.textContent).not.toContain('Slack')
  })
  test('Cancel and Escape send nothing, keep the words, and put the keyboard back on the button', async () => {
    await show(card())
    await click('Change something')
    type('Only the M')
    await click('Cancel')
    expect(document.activeElement).toBe(button('Change something'))
    await click('Change something')
    expect(field()?.value).toBe('Only the M')
    await key('Escape')
    expect([field(), document.activeElement]).toEqual([null, button('Change something')])
    expect(fake.answerAction).not.toHaveBeenCalled()
  })
  test('Cmd or Ctrl and Enter send; Enter alone is a new line', async () => {
    fake.answerAction.mockResolvedValue(card({ rev: 2, state: 'denied', can: NONE, changeNote: 'x' }))
    await show(card())
    await click('Change something')
    type('x')
    await key('Enter')
    expect(fake.answerAction).not.toHaveBeenCalled()
    await key('Enter', { metaKey: true })
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
  })
  test('a refusal says why and brings the words back', async () => {
    fake.answerAction.mockRejectedValue(new AgentError('unavailable', 'x'))
    fake.action.mockResolvedValue(card())
    await show(card())
    await click('Change something')
    type('Only the M')
    await click('Send change')
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(field()?.value).toBe('Only the M')
  })
  test('a refusal that comes late brings the words back and leaves the keyboard where someone writes by then', async () => {
    let refuse = (_: Error) => {}
    fake.answerAction.mockReturnValue(new Promise((_, no) => { refuse = no }))
    fake.action.mockResolvedValue(card())
    await show(card())
    await click('Change something')
    type('Only the M')
    await click('Send change')
    const other = document.body.appendChild(document.createElement('textarea'))
    other.focus()
    await act(async () => { refuse(new AgentError('unavailable', 'x')) }); await flush()
    expect(field()?.value).toBe('Only the M')
    expect(document.activeElement).toBe(other)
  })
  test('the note stops at 1,000 characters and says how many are left near the end', async () => {
    await show(card())
    await click('Change something')
    expect(field()!.maxLength).toBe(1000)
    type('a'.repeat(899))
    expect(host.querySelector('[data-change-form] [role="status"]')).toBeNull()
    type('a'.repeat(990))
    expect(host.querySelector('[data-change-form] [role="status"]')?.textContent).toBe('10 left')
  })
  test('someone the server sent no note to reads a plain refusal', async () => {
    await show(card({ state: 'denied', can: NONE }))
    expect(host.querySelector('[data-card-change]')).toBeNull()
    expect(host.textContent).not.toContain('Sent back')
  })
})

describe("a batch's change", () => {
  const SHEET = '[data-batch-sheet]'
  test('goes with the items and totals the card showed', async () => {
    fake.answerAction.mockResolvedValue({ ...batch, rev: 2, state: 'denied', can: NONE, changeNote: 'Not 9003' })
    await show(batch)
    await click('Change something')
    type('Not 9003')
    await click('Send change')
    expect(fake.answerAction.mock.calls[0]?.slice(2)).toEqual(['deny', { upTo: 6, totals: { records: 6, units: 6 } }, 'Not 9003'])
  })
  test("words begun on the card are there in its list; Escape closes the form, not the list; the list's send closes it", async () => {
    fake.answerAction.mockResolvedValue({ ...batch, rev: 2, state: 'denied', can: NONE, changeNote: 'Not 9003' })
    await show(batch)
    await click('Change something')
    type('Not 9003')
    await click('See all 6')
    expect(document.querySelector(`${SHEET} textarea`)).toHaveProperty('value', 'Not 9003')
    field()!.focus()
    await key('Escape')
    expect([document.querySelector(SHEET) !== null, field()]).toEqual([true, null])
    expect(document.activeElement).toBe(button('Change something', SHEET))
    await click('Change something', SHEET)
    await click('Send change', SHEET)
    expect(fake.answerAction.mock.calls[0]?.slice(2)).toEqual(['deny', { upTo: 6, totals: { records: 6, units: 6 } }, 'Not 9003'])
    expect(document.querySelector(SHEET)).toBeNull()
  })
})
