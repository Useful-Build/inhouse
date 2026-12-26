// @vitest-environment jsdom
// Stopping the rest of a bulk change, rendered. Ways it could break, written first: the answer that sent it still stands
// beside Stop the rest, or comes back after it; Stop stays once nothing is left; it goes out at another revision, or for a
// whole fix on the card instead of its step; the keyboard is dropped as it leaves; a refused press leaves the card saying it
// was stopped.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), stopAction: vi.fn(), toasts: [] as string[] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, stopAction: fake.stopAction,
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: (t: string) => void }) => unknown) => pick({ showToast: (t: string) => { fake.toasts.push(t) } }) }))
const { AskCard } = await import('./AskCard')
const { settleDelayMs } = await import('./ask-card')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NOW = 1_800_000_000_000
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'ask', state: 'waiting', title: 'Add a tag to order 9001', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedBy: 'm_A', askedAt: instant(NOW - 1000), serverNow: instant(NOW),
  can: { allowOnce: true, alwaysAllow: true, approve: false, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person', ...o,
})
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
  for (const f of [fake.action, fake.answerAction, fake.stopAction]) f.mockReset()
  fake.toasts = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const show = async (props: Parameters<typeof AskCard>[0]) => {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { ...props, key: props.actionId }))))
  await flush()
}
/** Each button's visible words (an icon's ligature text left out). */
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const enabled = () => [...host.querySelectorAll('button')].filter(b => !b.disabled).map(label)
const meta = () => [host.querySelector('[data-card-tool]')?.textContent, host.querySelector('[data-card-kicker]')?.textContent]
const tick = async (ms: number) => { for (let i = 0; i < ms / 1000; i++) await act(async () => { vi.advanceTimersByTime(1000) }) }
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => label(x) === name)
  if (!b) throw new Error(`no button ${name}: ${buttons().join(', ')}`)
  await act(async () => { b.click() })
  await flush()
}
const text = () => host.textContent ?? ''

const STOP = { ...NONE, stopRest: true }
const batch = (n: number, o: Partial<ActionCard> = {}): ActionCard => card({
  kind: 'exact', guardrail: 'bulk', title: `Tag ${n} orders as VIP`, lines: ['Tag: VIP'], records: n, can: { ...NONE, approve: true, deny: true },
  batch: { itemCount: n, firstLines: ['Order 1: add VIP'], firstRows: [{ ref: 'Order 1', change: 'add VIP' }], totals: { records: n, units: n, unitsLabel: 'orders' } }, ...o,
})
const going = (o: Partial<ActionCard> = {}) => batch(40, { rev: 3, state: 'sending', can: STOP, ...o })
const stopped = () => batch(40, { rev: 5, state: 'sent', can: NONE, result: 'Sent. 20 of 40 went out; someone stopped the rest', batch: { ...batch(40).batch!, notRunCount: 20 } })
test('approved here, it takes the place of the answers while some of it is still to go, sends its revision and says what came of it', async () => {
  fake.answerAction.mockResolvedValueOnce(batch(40, { rev: 2, state: 'approved', can: NONE }))
  fake.action.mockResolvedValue(going())
  fake.stopAction.mockResolvedValueOnce(stopped())
  await show({ actionId: AC, initial: batch(40) })
  await press('Approve all 40')
  expect(enabled()).not.toContain('Stop the rest')
  await tick(settleDelayMs(0))
  expect(buttons()).toEqual(['See all 40', 'Stop the rest'])
  expect(host.querySelector('[data-card-caption]')!.textContent).toBe('What’s out or on its way stays. The rest doesn’t go out.')
  await press('Stop the rest')
  expect(fake.stopAction.mock.calls).toEqual([[AC, 3]])
  expect(fake.toasts.at(-1)).toBe('Stopped. What’s out or on its way stays.')
  expect(meta()[1]).toBe('Partly done')
  expect(text()).toContain('Sent. 20 of 40 went out; someone stopped the rest. 20 didn’t run.')
  expect(document.activeElement).toBe(host.querySelector('h3'))
  await tick(1000)
  expect(buttons()).toEqual(['See all 40'])
})
test('once the last of it is on its way, Stop leaves, and the keyboard stays on the card', async () => {
  fake.action.mockResolvedValue(going({ can: NONE }))
  await show({ actionId: AC, initial: going() })
  ;[...host.querySelectorAll('button')].find(b => label(b) === 'Stop the rest')!.focus()
  await tick(settleDelayMs(0))
  expect(buttons()).toEqual(['See all 40'])
  expect(document.activeElement).toBe(host.querySelector('h3'))
})
test('refused as the last of it went: it says so and shows the card as it is now', async () => {
  fake.stopAction.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: batch(40, { rev: 4, state: 'sent', can: NONE, result: 'Sent. 40 of 40 went out' }) as unknown as Record<string, unknown> }))
  await show({ actionId: AC, initial: going() })
  await press('Stop the rest')
  expect(text()).toContain('This changed before your answer arrived. Here it is now.')
  expect(text()).toContain('Sent. 40 of 40 went out')
  expect(buttons()).toEqual(['See all 40'])
})
test('on a whole fix it stops the step going out, by that step’s own id and revision', async () => {
  const step = (n: number, o: object) => ({ n, id: `ac_step${n}`.padEnd(25, 'A'), rev: 7 + n, state: 'queued', title: `Step ${n}`, lines: [], summary: `Step ${n}`, tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, canResolve: false, ...o })
  const fix = card({ rev: 20, kind: 'exact', state: 'sending', can: STOP, title: '2 changes in Shopify', steps: { items: [step(1, { state: 'sending', canStop: true, batch: batch(40).batch! }), step(2, {})], counts: { done: 0, failed: 0, unclear: 0, notRun: 0 } } as unknown as NonNullable<ActionCard['steps']> })
  fake.stopAction.mockResolvedValueOnce({ ...fix, rev: 23, state: 'failed', can: NONE })
  await show({ actionId: AC, initial: fix })
  await press('Stop the rest')
  expect(fake.stopAction.mock.calls).toEqual([['ac_step1'.padEnd(25, 'A'), 8]])
})
test('stopped with one still on its way: it says so until that one ends, never that they are going out', async () => {
  const lapsed = 'The rest is stopped. What’s already on its way still finishes.'
  const finishing = going({ rev: 4, can: NONE, lapsed })
  fake.stopAction.mockResolvedValueOnce(finishing)
  fake.action.mockResolvedValue(finishing)
  await show({ actionId: AC, initial: going() })
  await press('Stop the rest')
  expect([meta()[1], buttons()]).toEqual(['Stopped', ['See all 40']])
  expect(document.activeElement).toBe(host.querySelector('h3'))
  expect(host.querySelector('[data-card-outcome]')!.textContent).toBe(lapsed)
  fake.action.mockResolvedValue(stopped())
  await tick(settleDelayMs(0))
  // The line that lifts away is the one that stood there.
  expect(host.querySelector('[data-card-outcome]')!.textContent).not.toContain('going out now')
  expect(text()).toContain('Sent. 20 of 40 went out; someone stopped the rest. 20 didn’t run.')
})
