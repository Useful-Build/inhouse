// @vitest-environment jsdom
// Answering a card feels instant: the card shows what the answer does on the click's frame, before the server's word,
// and the thread's line is told at once. Ways it could break, written first: nothing changes until the server answers;
// the guess stays after a refusal, or after the server's card lands; the line is never told, or never let go.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), presses: [] as [string, string | null][] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction,
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, notePress: (id: string, state: string | null) => { fake.presses.push([id, state]) }, actionRead: () => undefined, lastCard: () => undefined }))
vi.mock('../../state/store', () => ({ useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }) }))
const { AskCard } = await import('./AskCard')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'exact', state: 'waiting', title: 'Add a tag to order 9001', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedBy: 'm_A', askedAt: instant(1000), serverNow: instant(2000),
  can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.action.mockReset(); fake.answerAction.mockReset(); fake.presses = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const text = () => host.textContent ?? ''
const show = async (c: ActionCard) => { await act(async () => root.render(createElement(AskCard, { actionId: c.id, initial: c, key: c.id }))); await flush() }
/** Clicks a button and returns at once: the answer is still on its way. */
const click = (name: string) => act(() => { [...host.querySelectorAll('button')].find(b => label(b) === name)!.click() })

test('Approve shows it going out on the click\'s frame and tells the line; the server\'s card then takes its place', async () => {
  let land: (c: ActionCard) => void = () => {}
  fake.answerAction.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
  await show(card())
  click('Approve')
  expect(text()).toContain("It's going out now.")
  expect(buttons()).toEqual([])
  expect(fake.presses).toEqual([[AC, 'approved']])
  await act(async () => { land(card({ rev: 2, state: 'sent', result: 'Tagged order 9001.', can: NONE })) })
  await flush()
  expect(text()).toContain('Tagged order 9001.')
  expect(fake.presses).toEqual([[AC, 'approved'], [AC, null]])
})

test('No shows "You said no" on the click\'s frame; a refusal puts the card pressed back, says why and lets the line go', async () => {
  let refuse: (e: unknown) => void = () => {}
  fake.answerAction.mockReturnValueOnce(new Promise<ActionCard>((_, r) => { refuse = r }))
  fake.action.mockResolvedValue(card())
  await show(card())
  click('No')
  expect(text()).toContain('You said no. Nothing went out.')
  expect(fake.presses).toEqual([[AC, 'denied']])
  await act(async () => { refuse(new AgentError('forbidden', 'x')) })
  await flush()
  expect(text()).not.toContain('You said no.')
  expect(buttons()).toEqual(['Approve', 'No'])
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("You can't answer this one.")
  expect(fake.presses).toEqual([[AC, 'denied'], [AC, null]])
})

test('the keyboard is on the card from the click\'s frame, and stays there when a refusal brings the buttons back', async () => {
  let refuse: (e: unknown) => void = () => {}
  fake.answerAction.mockReturnValueOnce(new Promise<ActionCard>((_, r) => { refuse = r }))
  fake.action.mockResolvedValue(card())
  await show(card())
  const no = [...host.querySelectorAll('button')].find(b => label(b) === 'No')!
  no.focus()
  click('No')
  // The pressed button is gone on this frame; focus is on the card's heading, not dropped to the page.
  expect(document.activeElement).toBe(host.querySelector('h3'))
  await act(async () => { refuse(new AgentError('forbidden', 'x')) })
  await flush()
  expect(buttons()).toEqual(['Approve', 'No'])
  expect(document.activeElement).toBe(host.querySelector('h3'))
})

test('a read already out when Approve is pressed, answering at the same rev, never puts the buttons back over the guess', async () => {
  vi.useFakeTimers()
  try {
    const lines = Array.from({ length: 6 }, (_, i) => `Order ${9001 + i} (store-a): add VIP`)
    const batch = card({
      guardrail: 'bulk', title: 'Tag 6 orders as VIP', lines, records: 6,
      batch: { itemCount: 6, firstLines: lines, firstRows: lines.map((_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' })), totals: { records: 6, units: 6, unitsLabel: 'orders' } },
    })
    let readLands: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { readLands = r }))
    let answerLands: (c: ActionCard) => void = () => {}
    fake.answerAction.mockReturnValueOnce(new Promise<ActionCard>(r => { answerLands = r }))
    await show(batch)
    // A waiting batch reads itself every few seconds: this read leaves before the press and answers after it.
    await act(async () => { vi.advanceTimersByTime(5000) })
    expect(fake.action).toHaveBeenCalledTimes(1)
    click('Approve all 6')
    expect(text()).toContain("They're going out now.")
    await act(async () => { readLands(batch) })
    await flush()
    expect(text()).toContain("They're going out now.")
    expect(buttons().filter(b => b !== 'See all 6')).toEqual([])
    await act(async () => { answerLands({ ...batch, rev: 2, state: 'sent', result: 'Tagged 6 orders.', can: NONE }) })
    await flush()
    expect(text()).toContain('Tagged 6 orders.')
  } finally {
    vi.useRealTimers()
  }
})
