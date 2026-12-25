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

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), withdrawAction: vi.fn(), resolveAction: vi.fn(), presses: [] as [string, string | null][],
  updated: [] as ((u: { actionId: string; rev: number }) => void)[] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, withdrawAction: fake.withdrawAction, resolveAction: fake.resolveAction,
    onActionUpdated: (l: (u: { actionId: string; rev: number }) => void) => { fake.updated.push(l); return () => undefined }, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, noteShownAction: () => undefined, notePress: (id: string, state: string | null) => { fake.presses.push([id, state]) }, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }) }))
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
  fake.action.mockReset(); fake.answerAction.mockReset(); fake.withdrawAction.mockReset(); fake.resolveAction.mockReset(); fake.presses = []; fake.updated = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
/** The buttons that still take a press: an answer pressed here stays drawn (disabled) while its card goes out. */
const enabled = () => [...host.querySelectorAll('button')].filter(b => !b.disabled).map(label)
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
  expect(enabled()).toEqual([])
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
  expect(host.querySelector('[data-action-card]')?.hasAttribute('data-struck')).toBe(true)
  expect(fake.presses).toEqual([[AC, 'denied']])
  await act(async () => { refuse(new AgentError('forbidden', 'x')) })
  await flush()
  expect(text()).not.toContain('You said no.')
  expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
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
  expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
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
    expect(enabled().filter(b => b !== 'See all 6')).toEqual([])
    await act(async () => { answerLands({ ...batch, rev: 2, state: 'sent', result: 'Tagged 6 orders.', can: NONE }) })
    await flush()
    expect(text()).toContain('Tagged 6 orders.')
  } finally {
    vi.useRealTimers()
  }
})

// The approval card redesign: the answer pressed here stays drawn while the card goes out, and never presses again.
test('the pressed answer stays drawn, marked and disabled while the card goes out, then folds away; a card read as going out shows none', async () => {
  vi.useFakeTimers()
  try {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'sending', can: NONE }))
    fake.action.mockResolvedValue(card({ rev: 3, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await show(card())
    click('Approve')
    await flush()
    // The server answered (no press is out) and the card still goes out: the kept answers take no press, keyboard included.
    expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
    expect(enabled()).toEqual([])
    expect(host.querySelector('[data-pressed]')?.textContent).toBe('Approve')
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('open')
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-phase')).toBe('going')
    // Its settling read finds it sent: the answers fold away, out of reach, then leave the card.
    for (let i = 0; i < 50 && !text().includes('Tagged order 9001.'); i++) { await act(async () => { vi.advanceTimersByTime(100) }); await flush() }
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(host.querySelector('[data-card-fold]')?.hasAttribute('inert')).toBe(true)
    expect(enabled()).toEqual([])
    await act(async () => { vi.advanceTimersByTime(520) })
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    // The same card read cold (another tab, a reload) while it goes out draws no answers at all.
    await show(card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', rev: 2, state: 'sending', can: NONE }))
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    expect(text()).toContain("It's going out now.")
  } finally {
    vi.useRealTimers()
  }
})

/**
 * What had the keyboard at the moment the DOM took away the answers' reach: a browser blurs a button the moment it is
 * disabled, or inside an inert fold, and jsdom doesn't, so the moment is caught where React makes the change.
 */
const watchReach = () => {
  const at: (Element | null)[] = []
  const watch = (el: Element, attr: string) => {
    const set = el.setAttribute.bind(el)
    el.setAttribute = (name: string, value: string) => { if (name === attr) at.push(document.activeElement); set(name, value) }
  }
  for (const b of host.querySelectorAll('button')) watch(b, 'disabled')
  watch(host.querySelector('[data-card-fold]')!, 'inert')
  return at
}
const notice = (rev: number) => act(async () => { for (const l of fake.updated) l({ actionId: AC, rev }) })

test('a card decided elsewhere folds its answers like a local answer, and the keyboard is on its title before they go out of reach', async () => {
  vi.useFakeTimers()
  try {
    fake.action.mockResolvedValue(card({ rev: 2, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await show(card())
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve')!
    act(() => { approve.focus() })
    expect(document.activeElement).toBe(approve)
    const reach = watchReach()
    // A teammate or another tab sent it: the live notice reads the card again.
    await notice(2)
    await flush()
    expect(text()).toContain('Tagged order 9001.')
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(reach.length).toBeGreaterThan(0)
    expect(reach.every(e => e === host.querySelector('h3'))).toBe(true)
    await act(async () => { vi.advanceTimersByTime(520) })
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('h3'))
  } finally {
    vi.useRealTimers()
  }
})

test('a card approved elsewhere, then sent: the keyboard is on the title when the answers are disabled for approved, not only once it is sent', async () => {
  vi.useFakeTimers()
  try {
    fake.action.mockResolvedValueOnce(card({ rev: 2, state: 'approved', can: NONE }))
    await show(card())
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve')!
    act(() => { approve.focus() })
    const reach = watchReach()
    await notice(2)
    await flush()
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('approved')
    expect(reach.length).toBeGreaterThan(0)
    expect(reach.every(e => e === host.querySelector('h3'))).toBe(true)
    expect(document.activeElement).toBe(host.querySelector('h3'))
    fake.action.mockResolvedValue(card({ rev: 3, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await notice(3)
    await flush()
    expect(text()).toContain('Tagged order 9001.')
    expect(document.activeElement).toBe(host.querySelector('h3'))
  } finally {
    vi.useRealTimers()
  }
})

test('a card decided elsewhere leaves the keyboard where it was when it was not on the answers', async () => {
  vi.useFakeTimers()
  try {
    fake.action.mockResolvedValue(card({ rev: 2, state: 'denied', result: 'It was declined.', can: NONE }))
    await show(card())
    const outside = document.createElement('button')
    document.body.append(outside)
    act(() => { outside.focus() })
    await act(async () => { for (const l of fake.updated) l({ actionId: AC, rev: 2 }) })
    await flush()
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(document.activeElement).toBe(outside)
    outside.remove()
  } finally {
    vi.useRealTimers()
  }
})

test('after an answer pressed here the keyboard is on the title once the server\'s card lands and the answers have folded away', async () => {
  vi.useFakeTimers()
  try {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await show(card())
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve')!
    act(() => { approve.focus() })
    click('Approve')
    await flush()
    await act(async () => { vi.advanceTimersByTime(520) })
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('h3'))
  } finally {
    vi.useRealTimers()
  }
})

test('a refusal stays in view once the card is done: a conflict that brings back a card already sent', async () => {
  fake.answerAction.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: card({ rev: 2, state: 'sent', result: 'Tagged order 9001.', can: NONE }) as unknown as Record<string, unknown> }))
  await show(card())
  click('Approve')
  await flush()
  expect(text()).toContain('Tagged order 9001.')
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('This changed before your answer arrived. Here it is now.')
  expect(enabled()).toEqual([])
})

test('a card drawn from what this tab saw, not read yet, holds its answers at .5 with the caption on its default, until the read lands', async () => {
  let read: (c: ActionCard) => void = () => {}
  fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { read = r }))
  const seen = card({ kind: 'ask', can: { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }, alwaysCovers: 'every tag change on Shopify.' })
  await act(async () => root.render(createElement(AskCard, { actionId: AC, seen: { card: seen, at: Date.now() }, key: AC })))
  await flush()
  expect(host.querySelector('[data-answers]')?.hasAttribute('data-card-unread')).toBe(true)
  expect(enabled()).toEqual([])
  const always = [...host.querySelectorAll('button')].find(b => label(b) === 'Always allow')!
  act(() => { always.focus() })
  expect(host.querySelector('[data-card-caption]')?.textContent).toBe('Always allow covers every tag change on Shopify.')
  await act(async () => { read(seen) })
  await flush()
  expect(host.querySelector('[data-answers]')?.hasAttribute('data-card-unread')).toBe(false)
  expect(enabled()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
})

// The card's motion, as the attributes its looks follow: the kicker's three words roll by phase, and the outcome arrives
// word by word in one live line that still reads as a sentence, the going line leaving once the outcome is in.
test('the kicker rolls from waiting to going out to done, and the outcome arrives word by word in place of the going line', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  try {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'sending', can: NONE }))
    fake.action.mockResolvedValue(card({ rev: 3, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await show(card())
    const words = () => [...host.querySelectorAll('[data-kicker-word]')].map(w => [w.textContent, w.hasAttribute('data-on'), w.hasAttribute('data-past')])
    expect(words()).toEqual([['Needs your approval', true, false], ['Approved', false, false], ['', false, false]])
    click('Approve')
    await flush()
    expect(words()).toEqual([['Needs your approval', false, true], ['Going out now', true, false], ['', false, false]])
    const outcome = () => host.querySelector('[data-card-outcome]')!
    expect(outcome().textContent).toBe("It's going out now.")
    expect([...outcome().querySelectorAll('[data-word]')].map(w => w.textContent)).toEqual(["It's ", 'going ', 'out ', 'now.'])
    // A line that arrives is drawn off first and rises in a frame later (a transition needs somewhere to start).
    const goingOn = () => outcome().querySelector('[data-outcome-line]')?.hasAttribute('data-on')
    expect(goingOn()).toBe(false)
    await act(async () => { vi.advanceTimersByTime(50) })
    expect(goingOn()).toBe(true)
    await act(async () => { vi.advanceTimersByTime(5000) })
    await flush()
    expect(words()).toEqual([['Needs your approval', false, true], ['Approved', false, true], ['Done', true, false]])
    expect(host.querySelector('[data-card-kicker]')?.textContent).toBe('Done')
    // The going line lifts away (hidden from screen readers) as the outcome's words come in, then leaves the card.
    const lines = () => [...outcome().querySelectorAll('[data-outcome-line]')].map(l => [l.textContent, l.hasAttribute('data-on'), l.getAttribute('aria-hidden')])
    await act(async () => { vi.advanceTimersByTime(50) })
    expect(lines()).toEqual([["It's going out now.", false, 'true'], ['Tagged order 9001.', true, null]])
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(outcome().textContent).toBe('Tagged order 9001.')
  } finally {
    vi.useRealTimers()
  }
})

// Withdraw and the check answers wait for the server (no guess): the pressed one holds at .6, the others at .3.
test('Withdraw holds its answer while it is out, then the card is withdrawn and its answer folds away', async () => {
  let land: (c: ActionCard) => void = () => {}
  fake.withdrawAction.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
  await show(card({ approverKind: 'admins', can: { ...NONE, withdraw: true } }))
  click('Withdraw')
  expect(host.querySelector('[data-answers]')?.hasAttribute('data-busy')).toBe(true)
  expect(host.querySelector('[data-pressed]')?.textContent).toBe('Withdraw')
  expect(enabled()).toEqual([])
  expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('open')
  await act(async () => { land(card({ rev: 2, state: 'withdrawn', approverKind: 'admins', can: NONE })) })
  await flush()
  expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('withdrawn')
  expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
  expect(host.querySelector('[data-action-card]')?.hasAttribute('data-out')).toBe(true)
})

test('a check answer holds while it is out; refused, the answers come back pressable with the refusal in view', async () => {
  let refuse: (e: unknown) => void = () => {}
  fake.resolveAction.mockReturnValueOnce(new Promise<ActionCard>((_, r) => { refuse = r }))
  fake.action.mockResolvedValue(card({ state: 'needs_check', result: 'It may not have gone out.', can: { ...NONE, resolve: true } }))
  await show(card({ state: 'needs_check', result: 'It may not have gone out.', can: { ...NONE, resolve: true } }))
  click('It went out')
  expect(host.querySelector('[data-answers]')?.hasAttribute('data-busy')).toBe(true)
  expect(host.querySelector('[data-pressed]')?.textContent).toBe('It went out')
  expect(enabled()).toEqual([])
  await act(async () => { refuse(new AgentError('forbidden', 'x')) })
  await flush()
  expect(enabled()).toEqual(['It went out', "It didn't go out"])
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("You can't answer this one.")
})

test('a press whose card came to need a check leaves nothing behind once the card settles elsewhere', async () => {
  vi.useFakeTimers()
  try {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'needs_check', result: 'It may not have gone out.', can: NONE }))
    fake.action.mockResolvedValue(card({ rev: 3, state: 'sent', result: 'Tagged order 9001.', can: NONE }))
    await show(card())
    click('Approve')
    await flush()
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('needs_check')
    // Settled elsewhere (its items checked in the full list): the live notice reads the card again.
    await act(async () => { for (const l of fake.updated) l({ actionId: AC, rev: 3 }) })
    await flush()
    expect(text()).toContain('Tagged order 9001.')
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    expect(host.querySelector('[data-card-fold]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test('the card\'s time moves on each minute with no new read', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  try {
    await show(card())
    expect(host.querySelector('[data-card-time]')?.textContent).toBe('now')
    act(() => { vi.advanceTimersByTime(120_000) })
    expect(host.querySelector('[data-card-time]')?.textContent).toBe('2 min ago')
    expect(fake.action).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
