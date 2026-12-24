// @vitest-environment jsdom
// The action card, rendered (Stage 1 M2-H). Ways it could break, written first:
//  - a button the card's `can` doesn't allow shows, or one it allows is missing (an admin seeing another's card gets none);
//  - an answer sends another id or rev than the card read, or the card doesn't show the answer's card after;
//  - an approved card shows a countdown or offers Undo (no hold since 2026-12-11), or says nothing while it goes out;
//  - a conflict leaves the old card up with no word, or a refusal says nothing;
//  - an `action.updated` for the card doesn't read it again, or one for another card (or an older rev) does;
//  - the chat's part (no `initial`) never reads the card, or a first read that failed can't be tried again;
//  - a settling card (approved, or going out) stops reading itself after a failed read or after a minute, and
//    freezes on "It's going out now." (no server event is relied on);
//  - a refusal with no card in it leaves the old buttons up without reading the card again; a card gone offers buttons;
//  - the keyboard is lost when the pressed button goes;
//  - someone else's card (an admin's view) speaks as if it were the viewer's.
// Stage 1 M3-U (N22, N25, N33):
//  - a batch hides lines past its first 10 without saying how many more, shows no totals, or its Approve doesn't name
//    the count and totals it covers;
//  - a batch's answer sends another count or totals than the card on screen when the press began (it grew meanwhile),
//    or sends none; a single card's sends any;
//  - a waiting batch never reads itself (items joining keep its rev), or a single card polls;
//  - a batch that needs a check offers to settle every item at once instead of one at a time in its list;
//  - an admins card offers its asker an answer, or no Withdraw; Withdraw sends another rev; an admin who may answer it
//    isn't told who asked; its outcome claims "you" said no.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { argumentLines } from '../../../server/outbox/operations/mcp-tool-call'

/** An order's row record ("#" and its number), built so no literal reads as a colour to the token check. */
const orderRef = (n: number) => `#${n}`

const fake = vi.hoisted(() => ({
  action: vi.fn(), answerAction: vi.fn(), resolveAction: vi.fn(), withdrawAction: vi.fn(), actionItems: vi.fn(), actions: vi.fn(),
  listeners: new Set<(u: { actionId: string; rev: number }) => void>(),
  approvals: new Set<() => void>(),
  toasts: [] as string[],
  role: 'member' as string,
  noted: vi.fn(),
}))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, resolveAction: fake.resolveAction,
    withdrawAction: fake.withdrawAction, actionItems: fake.actionItems, actions: fake.actions,
    onActionUpdated: (l: (u: { actionId: string; rev: number }) => void) => { fake.listeners.add(l); return () => fake.listeners.delete(l) },
    onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => fake.approvals.delete(l) },
    subscribe: () => () => undefined,
    me: () => ({ role: fake.role }),
  },
}))
const badge = vi.hoisted(() => ({ reads: 0 }))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => { badge.reads++ } }))
// The fold store and the kept cards key by the demo's scenario, which this test's store doesn't have (the fold's word: below).
vi.mock('./card-fold', () => ({ noteAction: fake.noted, noteShownAction: fake.noted, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: (t: string) => void }) => unknown) => pick({ showToast: (t: string) => { fake.toasts.push(t) } }) }))
const { AskCard, AskPart } = await import('./AskCard')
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
  // The browser's clock is far from the server's: the countdown must not care.
  vi.setSystemTime(NOW + 3 * 60 * 60_000)
  for (const f of [fake.action, fake.answerAction, fake.resolveAction, fake.withdrawAction, fake.actionItems, fake.actions, fake.noted]) f.mockReset()
  fake.listeners.clear(); fake.approvals.clear(); fake.toasts = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
// Keyed by the action, as Approvals' list is: another action is another card.
// Shown in its chat unless a test says otherwise.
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
  if (!b) throw new Error(`no button ${label}: ${buttons().join(', ')}`)
  await act(async () => { b.click() })
  await flush()
}
const text = () => host.textContent ?? ''

describe('what the card offers', () => {
  test('an ask card offers Allow once, Always allow and No; nudged, Always allow comes first', async () => {
    await show({ actionId: AC, initial: card() })
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(text()).toContain('Your Inhouse agent asks first')
    expect(text()).toContain('Tag: vip')
  })
  // The server's words for what Always allow covers are the caption under the answers by default, the button described by
  // them. Without them the caption says what the main answer does; with no answers there's no caption.
  test('says what Always allow covers in one line under the answers, only while it is offered', async () => {
    const covers = 'tagging orders VIP, up to 50 a day. Other tags still ask.'
    await show({ actionId: AC, initial: card({ alwaysCovers: covers }) })
    const line = host.querySelector('[data-card-caption]')!
    expect(line.textContent).toBe(`Always allow covers ${covers}`)
    expect(line.querySelector('b')?.textContent).toBe('Always allow covers ')
    expect(host.querySelector('[data-card-actions]')!.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const always = [...host.querySelectorAll('button')].find(b => label(b) === 'Always allow')!
    expect(always.getAttribute('aria-describedby')).toBe(line.id)
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    // Someone who may not answer, or an approved card: no answers, no caption.
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', alwaysCovers: covers, can: NONE }) })
    expect(host.querySelector('[data-card-caption]')).toBeNull()
    await show({ actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC', initial: card({ id: 'ac_CCCCCCCCCCCCCCCCCCCCCC', alwaysCovers: covers, state: 'approved', sendAt: instant(NOW), can: NONE }) })
    expect(host.querySelector('[data-card-caption]')).toBeNull()
    await show({ actionId: 'ac_DDDDDDDDDDDDDDDDDDDDDD', initial: card({ id: 'ac_DDDDDDDDDDDDDDDDDDDDDD' }) })
    expect(host.querySelector('[data-card-caption]')?.textContent).toBe('Just this one. It asks again next time.')
    expect([...host.querySelectorAll('button')].find(b => label(b) === 'Always allow')!.hasAttribute('aria-describedby')).toBe(false)
  })
  // Stage 2 S-41: a routine's card offers "Always allow for this routine", and the line above names it the same way.
  test("a routine's card offers Always allow for this routine, and the line says what it covers", async () => {
    const covers = 'tagging orders “vip”, up to 50 a day, 1 order at a time, in this routine only. Other tags still ask. It ends if the routine’s instruction changes.'
    await show({ actionId: AC, initial: card({ alwaysCovers: covers, alwaysForRoutine: true }) })
    expect(buttons()).toEqual(['Allow once', 'Always allow for this routine', 'Change something', 'No'])
    const line = host.querySelector('[data-card-caption]')!
    expect(line.textContent).toBe(`Always allow for this routine covers ${covers}`)
    expect(line.querySelector('b')?.textContent).toBe('Always allow for this routine covers ')
    const always = [...host.querySelectorAll('button')].find(b => label(b) === 'Always allow for this routine')!
    expect(always.getAttribute('aria-describedby')).toBe(line.id)
  })
  test('nudged, Always allow is first', async () => {
    await show({ actionId: AC, initial: card({ nudgeAlways: true }) })
    expect(buttons()).toEqual(['Always allow', 'Allow once', 'Change something', 'No'])
  })
  test('an exact card offers Approve and No, and says why', async () => {
    await show({ actionId: AC, initial: card({ kind: 'exact', guardrail: 'customer', reachesCustomer: true, can: { ...NONE, approve: true, deny: true } }) })
    expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
    expect(text()).toContain('Needs your approval')
    expect(text()).toContain('Reaches customers')
  })
  test('someone who may not answer (an admin seeing the facts) gets no button', async () => {
    await show({ actionId: AC, initial: card({ chatId: null, can: NONE }) })
    expect(buttons()).toEqual([])
  })
  test('the Open link shows only for a chat this person may open', async () => {
    const opened: string[] = []
    await show({ actionId: AC, initial: card(), onOpenChat: id => opened.push(id) })
    await press('Open')
    expect(opened).toEqual(['c_EEEEEEEEEEEEEEEEEEEEEE'])
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', chatId: null }), onOpenChat: id => opened.push(id) })
    expect(buttons()).not.toContain('Open')
  })
})

describe('answering', () => {
  test('Allow once sends the id and the rev read, then says it is going out: no countdown and no Undo', async () => {
    fake.answerAction.mockResolvedValue(card({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: card() })
    await press('Allow once')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'once', undefined)
    expect(fake.toasts).toEqual(["Allowed once. It's going out now."])
    // The sidebar's badge reads again after an answer.
    expect(badge.reads).toBeGreaterThan(0)
    expect(text()).toContain("It's going out now.")
    expect(host.querySelector('[role="timer"]')).toBeNull()
    expect(enabled()).toEqual([])
    expect(host.querySelector('[data-pressed]')?.textContent).toBe('Allow once')
  })
  test('an approved card offers no Undo, even when its can says so (a server from before the release)', async () => {
    await show({ actionId: AC, initial: card({ rev: 2, state: 'approved', sendAt: instant(NOW + 10_000), can: { ...NONE, undo: true } }) })
    expect(buttons()).toEqual([])
    expect(host.querySelector('[role="timer"]')).toBeNull()
    expect(text()).toContain("It's going out now.")
  })
  test('a card taken back in a tab from before the release says nothing went out', async () => {
    await show({ actionId: AC, initial: card({ rev: 3, state: 'undone', can: NONE }) })
    expect(text()).toContain('You took it back. Nothing went out.')
    expect(buttons()).toEqual([])
  })
  test('Needs a check offers both answers to whoever may resolve, and sends the one picked', async () => {
    fake.resolveAction.mockResolvedValue(card({ rev: 5, state: 'failed', result: 'It didn’t go out.', can: NONE }))
    await show({ actionId: AC, initial: card({ rev: 4, state: 'needs_check', result: 'It isn’t clear whether this went out.', can: { ...NONE, resolve: true } }) })
    expect(buttons()).toEqual(['It went out', "It didn't go out"])
    await press("It didn't go out")
    expect(fake.resolveAction).toHaveBeenCalledWith(AC, 4, 'failed', undefined)
    expect(text()).toContain('It didn’t go out.')
  })
  test('a conflict shows the card as it is now and says so; a refusal says why and keeps the card', async () => {
    fake.answerAction.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: card({ rev: 2, state: 'denied', can: NONE }) as unknown as Record<string, unknown> }))
    await show({ actionId: AC, initial: card() })
    await press('Always allow')
    expect(text()).toContain('This changed before your answer arrived. Here it is now.')
    expect(text()).toContain('You said no. Nothing went out.')
    expect(buttons()).toEqual([])
    fake.answerAction.mockRejectedValueOnce(new AgentError('forbidden', 'x'))
    fake.action.mockResolvedValueOnce(card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB' }))
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB' }) })
    await press('No')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("You can't answer this one.")
    // Read again, so the buttons are the server's.
    expect(fake.action).toHaveBeenCalledWith('ac_BBBBBBBBBBBBBBBBBBBBBB')
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
  })
  test('a conflict with no card in it reads the card again and shows it as it is now', async () => {
    fake.answerAction.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.action.mockResolvedValueOnce(card({ rev: 2, state: 'denied', can: NONE }))
    await show({ actionId: AC, initial: card() })
    await press('Allow once')
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(text()).toContain('This changed before your answer arrived.')
    expect(text()).toContain('You said no. Nothing went out.')
    expect(buttons()).toEqual([])
  })
  test('a card gone from the server (not found on the read after a refusal) offers no button', async () => {
    fake.answerAction.mockRejectedValueOnce(new AgentError('not_found', 'x'))
    fake.action.mockRejectedValueOnce(new AgentError('not_found', 'x'))
    await show({ actionId: AC, initial: card() })
    await press('Allow once')
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This isn't there any more.")
    expect(buttons()).toEqual([])
  })
  // Stage 2 S-41 (review 1): a routine's Always allow says it holds for that routine; a stale card says it stood as once.
  test("Always allow for this routine says it holds for the routine until its instruction changes", async () => {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'approved', sendAt: instant(NOW), alwaysForRoutine: true, can: NONE }))
    await show({ actionId: AC, initial: card({ alwaysForRoutine: true }) })
    await press('Always allow for this routine')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'always', undefined)
    expect(fake.toasts).toEqual(["Allowed for this routine. It asks again if the routine's instruction changes."])
  })
  test('Always allow for this routine on a card whose routine changed says it was allowed once', async () => {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'approved', sendAt: instant(NOW), alwaysForRoutine: true, routineChanged: true, can: NONE }))
    await show({ actionId: AC, initial: card({ alwaysForRoutine: true }) })
    await press('Always allow for this routine')
    expect(fake.toasts).toEqual(['Allowed once. The routine changed, so it will ask again.'])
  })
  test('Always allow: the card goes out at once and offers nothing more to press', async () => {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: card() })
    await press('Always allow')
    expect(fake.toasts).toEqual(["Allowed. Your Inhouse agent won't ask next time."])
    expect(text()).toContain("It's going out now.")
    expect(enabled()).toEqual([])
  })
  test('Approve on an exact card says it is going out, with no seconds named', async () => {
    fake.answerAction.mockResolvedValueOnce(card({ kind: 'exact', rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: card({ kind: 'exact', can: { ...NONE, approve: true, deny: true } }) })
    await press('Approve')
    expect(fake.toasts).toEqual(["Approved. It's going out now."])
    expect(text()).not.toMatch(/second/)
  })
  test('a card gone while it settles stops saying it goes out, and offers nothing', async () => {
    fake.action.mockRejectedValueOnce(new AgentError('not_found', 'x'))
    await show({ actionId: AC, initial: card({ rev: 2, state: 'sending', can: NONE }) })
    await tick(2000)
    await flush()
    expect(text()).toContain("No longer there")
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('gone')
    const said = host.querySelector('[data-card-outcome]')
    expect([host.querySelector('[data-action-card]')?.getAttribute('data-phase'), said?.getAttribute('aria-live'), said?.textContent, text().split("This isn't there any more.").length]).toEqual(['gone', 'polite', "This isn't there any more.", 2])
    expect(text()).not.toContain('going out')
    expect(text()).not.toContain('Going out')
    expect(buttons()).toEqual([])
    await tick(60_000)
    expect(fake.action).toHaveBeenCalledTimes(1)
  })
  test('one badge read per answer', async () => {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'denied', can: NONE }))
    await show({ actionId: AC, initial: card() })
    const before = badge.reads
    await press('No')
    expect(badge.reads).toBe(before + 1)
  })
  test("the chat's part reads its card", async () => {
    fake.action.mockResolvedValueOnce(card())
    await act(async () => root.render(createElement(AskPart, { actionId: AC })))
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(fake.action).toHaveBeenCalledTimes(1)
    // It tells the thread what it read, so a settled card can fold into its turn's steps.
    expect(fake.noted.mock.calls.map(([c]) => (c as ActionCard).state)).toContain('waiting')
  })
  test('a double click sends once', async () => {
    let settle: (c: ActionCard) => void = () => {}
    fake.answerAction.mockReturnValueOnce(new Promise<ActionCard>(r => { settle = r }))
    await show({ actionId: AC, initial: card() })
    const b = [...host.querySelectorAll('button')].find(x => label(x) === 'Allow once')!
    await act(async () => { b.click(); b.click() })
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
    await act(async () => { settle(card({ rev: 2, state: 'denied', can: NONE })) })
    await flush()
  })
  test('a card read again that moved by itself, and a conflict, read the badge again', async () => {
    fake.action.mockResolvedValueOnce(card({ rev: 3, state: 'needs_check', result: 'Unclear.', can: { ...NONE, resolve: true } }))
    await show({ actionId: AC, initial: card({ rev: 2, state: 'sending', can: NONE }) })
    const before = badge.reads
    await tick(2000)
    await flush()
    expect(badge.reads).toBe(before + 1)
    fake.resolveAction.mockRejectedValueOnce(new AgentError('conflict', 'x', { current: card({ rev: 3, state: 'needs_check', result: 'Unclear.', can: { ...NONE, resolve: true } }) as unknown as Record<string, unknown> }))
    await press('It went out')
    expect(badge.reads).toBe(before + 2)
  })
  test('after an answer the keyboard stays on the card (its title), not lost with the pressed button', async () => {
    fake.answerAction.mockResolvedValueOnce(card({ rev: 2, state: 'denied', can: NONE }))
    await show({ actionId: AC, initial: card() })
    await press('No')
    expect(document.activeElement).toBe(host.querySelector('h3'))
  })
  test("someone else's card says whose it is", async () => {
    await show({ actionId: AC, initial: card({ can: NONE }), whose: 'Dana Kim' })
    expect(text()).toContain('Waiting for Dana Kim')
    expect(text()).not.toContain('Your Inhouse agent asks first')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', state: 'denied', can: NONE }), whose: 'Dana Kim' })
    expect(text()).toContain('Dana Kim said no. Nothing went out.')
  })
})

describe('reading the card again', () => {
  test('the chat part reads its card; an action.updated for it reads it again, one for another card or an older rev does not', async () => {
    fake.action.mockResolvedValueOnce(card({ rev: 2 }))
    await show({ actionId: AC })
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    fake.action.mockResolvedValueOnce(card({ rev: 3, state: 'sent', result: 'Sent.', can: NONE }))
    await act(async () => { for (const l of fake.listeners) { l({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', rev: 9 }); l({ actionId: AC, rev: 2 }) } })
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    await act(async () => { for (const l of fake.listeners) l({ actionId: AC, rev: 3 }) })
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Sent.')
  })
  test('an approved card reads itself again until it settles', async () => {
    fake.action.mockResolvedValueOnce(card({ rev: 3, state: 'sent', result: 'Sent.', can: NONE }))
    await show({ actionId: AC, initial: card({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }) })
    expect(text()).toContain("It's going out now.")
    expect(fake.action).not.toHaveBeenCalled()
    await tick(settleDelayMs(0))
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(text()).toContain('Sent.')
    await tick(10_000)
    expect(fake.action).toHaveBeenCalledTimes(1)
  })
  test('a card that cannot be read says so, and Try again reads it again', async () => {
    fake.action.mockRejectedValueOnce(new AgentError('not_found', 'x'))
    await show({ actionId: AC })
    expect(text()).toBe("This isn't there any more.Try again")
    fake.action.mockResolvedValueOnce(card())
    await press('Try again')
    expect(fake.action).toHaveBeenCalledTimes(2)
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
  })
  test('a settling card reads itself on through a failed read', async () => {
    fake.action.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    fake.action.mockResolvedValueOnce(card({ rev: 3, state: 'sent', result: 'Sent.', can: NONE }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await show({ actionId: AC, initial: card({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }) })
    await tick(settleDelayMs(0))
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(text()).toContain("It's going out now.")
    expect(warn).toHaveBeenCalledTimes(1)
    await tick(2000)
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(2)
    expect(text()).toContain('Sent.')
    expect(buttons()).toEqual([])
    warn.mockRestore()
  })
  test('a send still going out after a minute is read on, more slowly, until it settles; then no more reads', async () => {
    const SLOW = 40
    fake.action.mockImplementation(async () => (fake.action.mock.calls.length >= SLOW
      ? card({ rev: 4, state: 'sent', result: 'Sent.', can: NONE })
      : card({ rev: 3, state: 'sending', can: NONE })))
    await show({ actionId: AC, initial: card({ rev: 3, state: 'sending', can: NONE }) })
    expect(text()).toContain("It's going out now.")
    let waited = 0
    for (let i = 0; i < SLOW; i++) {
      waited += settleDelayMs(i)
      await tick(settleDelayMs(i))
      await flush()
      expect(fake.action).toHaveBeenCalledTimes(i + 1)
    }
    // Past the old 30 reads (a minute), and slower once past the first 30 s.
    expect(waited).toBeGreaterThan(5 * 60_000)
    expect(settleDelayMs(SLOW)).toBe(30_000)
    expect(text()).toContain('Sent.')
    await tick(120_000)
    expect(fake.action).toHaveBeenCalledTimes(SLOW)
  })
})

describe('a live notice that Approvals changed (S2b)', () => {
  const ids = ['ac_LIVEAAAAAAAAAAAAAAAAAA', 'ac_LIVEBBBBBBBBBBBBBBBBBB', 'ac_LIVECCCCCCCCCCCCCCCCCC', 'ac_LIVEDDDDDDDDDDDDDDDDDD']
  test('the open cards share one read of the list; only a card whose revision moved, or that left the list, reads itself', async () => {
    await act(async () => root.render(createElement('div', null, ...ids.map(id => createElement(AskCard, { key: id, actionId: id, initial: card({ id }) })))))
    await flush()
    // The second moved on (rev 2); the third left the open list (answered elsewhere); the others are as shown.
    fake.actions.mockResolvedValueOnce([card({ id: ids[0] }), card({ id: ids[1], rev: 2 }), card({ id: ids[3] })])
    fake.action.mockImplementation(async (id: string) => card({ id, rev: 2, state: 'denied', can: NONE }))
    await act(async () => { fake.approvals.forEach(l => l()) })
    await flush(); await flush()
    expect(fake.actions).toHaveBeenCalledTimes(1)
    expect(fake.action.mock.calls.map(c => c[0]).sort()).toEqual([ids[1], ids[2]].sort())
  })

  test('a settled card reads nothing on a notice', async () => {
    await show({ actionId: AC, initial: card({ state: 'denied', can: NONE }) })
    await act(async () => { fake.approvals.forEach(l => l()) })
    await flush()
    expect(fake.actions).not.toHaveBeenCalled()
    expect(fake.action).not.toHaveBeenCalled()
  })
})

describe('batches (Stage 1 M3-U)', () => {
  const LINES = Array.from({ length: 10 }, (_, i) => `Order ${3901 + i} (store-a): add VIP`)
  const ROWS = Array.from({ length: 10 }, (_, i) => ({ ref: `#${3901 + i}`, change: 'add VIP' }))
  const batch = (n: number, o: Partial<ActionCard> = {}): ActionCard => card({
    kind: 'exact', guardrail: 'bulk', title: `Tag ${n} orders as VIP`, lines: LINES, records: n, can: { ...NONE, approve: true, deny: true },
    batch: { itemCount: n, firstLines: LINES, firstRows: ROWS, totals: { records: n, units: n, unitsLabel: 'orders' } }, ...o,
  })
  const rowTexts = () => [...host.querySelectorAll('[data-card-rows] [data-row]')].map(r => r.textContent)
  test('a quiet summary: the title, one line under it, 2 rows, "and N more" with See all, and Approve all', async () => {
    await show({ actionId: AC, initial: batch(450) })
    expect(host.querySelector('h3')?.textContent).toBe('Tag 450 orders as VIP')
    expect(meta()).toEqual(['Shopify', 'One approval covers all 450'])
    expect(rowTexts()).toEqual([3901, 3902].map(n => `${orderRef(n)}add VIP`))
    expect(host.querySelector('[data-card-more]')?.textContent).toBe('and 448 moreSee all 450')
    expect(buttons()).toEqual(['See all 450', 'Approve all 450', 'Change something', 'No'])
    // No badges, no kicker, no "In all".
    expect(text()).not.toContain('Changes many records')
    expect(text()).not.toContain('Needs your approval')
    expect(text()).not.toContain('In all')
  })
  test('a batch whose calls hold several orders each names what every count counts, so 150 calls are never read as 150 of the 450 orders', async () => {
    await show({ actionId: AC, initial: batch(450, { batch: { itemCount: 150, firstLines: LINES, firstRows: ROWS, totals: { records: 450, units: 450, unitsLabel: 'orders' } } }) })
    expect(host.querySelector('h3')?.textContent).toBe('Tag 450 orders as VIP')
    expect(meta()).toEqual(['Shopify', 'One approval covers 450 orders in 150 changes'])
    expect(host.querySelector('[data-card-more]')?.textContent).toBe('and 148 more changesSee all 150 changes')
    expect(buttons()).toEqual(['See all 150 changes', 'Approve all 150 changes', 'Change something', 'No'])
  })
  test('a stock batch (the server sends column heads) is a table, its total once in the header, 2 rows under the heads', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ ref: `Item ${8001 + i}`, change: 'Location 601 · restock', amount: `+${10 * (i + 1)}` }))
    await show({ actionId: AC, initial: batch(12, { title: 'Restock 12 items', batch: { itemCount: 12, firstLines: LINES, firstRows: rows, heads: { ref: 'Item', change: 'Where and why', amount: 'Stock' }, totals: { records: 12, units: 900, unitsLabel: 'stock units' } } }) })
    // The total once, in the meta line beside the tool.
    expect(meta()).toEqual(['Shopify', '12 changes, 900 stock units'])
    expect([...host.querySelectorAll('th')].map(t => t.textContent)).toEqual(['Item', 'Where and why', 'Stock'])
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(host.querySelector('tbody tr')?.textContent).toBe('Item 8001Location 601 · restock+10')
    expect(text().match(/900 stock units/g)).toHaveLength(1)
    expect(buttons()).toEqual(['See all 12', 'Approve all 12', 'Change something', 'No'])
  })
  test('a tag batch whose rows carry amounts (richer rows) stays a list: the table is chosen by the operation', async () => {
    const rows = ROWS.map(r => ({ ...r, amount: '$642.10' }))
    await show({ actionId: AC, initial: batch(450, { batch: { itemCount: 450, firstLines: LINES, firstRows: rows, totals: { records: 450, units: 450, unitsLabel: 'orders' } } }) })
    expect(host.querySelector('table')).toBeNull()
    expect(rowTexts()[0]).toBe(`${orderRef(3901)}add VIP$642.10`)
  })
  test('one item: a plain Approve, and the subtitle names what it covers', async () => {
    await show({ actionId: AC, initial: batch(1, { lines: LINES.slice(0, 1), batch: { itemCount: 1, firstLines: LINES.slice(0, 1), firstRows: ROWS.slice(0, 1), totals: { records: 1, units: 1, unitsLabel: 'orders' } } }) })
    expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
    expect(meta()).toEqual(['Shopify', 'One approval covers 1 order'])
  })
  test('Approve sends the count and totals on the card; No does too', async () => {
    fake.answerAction.mockResolvedValueOnce(batch(450, { rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: batch(450) })
    await press('Approve all 450')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
    expect(fake.toasts).toEqual(["Approved 450. They're going out now."])
    fake.answerAction.mockResolvedValueOnce(batch(12, { id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', rev: 2, state: 'denied', can: NONE }))
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: batch(12, { id: 'ac_BBBBBBBBBBBBBBBBBBBBBB' }) })
    await press('No')
    expect(fake.answerAction).toHaveBeenLastCalledWith('ac_BBBBBBBBBBBBBBBBBBBBBB', 1, 'deny', { upTo: 12, totals: { records: 12, units: 12 } })
  })
  test('a waiting batch reads itself every few seconds; its count grows on screen; a single card never polls', async () => {
    fake.action.mockResolvedValue(batch(452))
    await show({ actionId: AC, initial: batch(450) })
    await tick(5000)
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(buttons()).toContain('Approve all 452')
    await tick(5000)
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(2)
    fake.action.mockReset()
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB' }) })
    await tick(15_000)
    expect(fake.action).not.toHaveBeenCalled()
  })
  test('a press that began before the card grew answers for the card it began on', async () => {
    fake.action.mockResolvedValue(batch(460))
    fake.answerAction.mockResolvedValueOnce(batch(450, { rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: batch(450) })
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve all 450')!
    await act(async () => { approve.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    // The card reads itself and grows to 460 before the click lands.
    await tick(5000)
    await flush()
    expect(buttons()).toContain('Approve all 460')
    await act(async () => { approve.click() })
    await flush()
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
    // The 10 that joined meanwhile are named, and where they wait.
    expect(host.querySelector('[data-left-over]')?.textContent).toBe("10 more arrived while you looked. They wait for their own approval. They're in Approvals.")
  })
  test('Space on Approve: the press begins at keydown, so items joining before the keyup click are not covered', async () => {
    fake.action.mockResolvedValue(batch(453))
    fake.answerAction.mockResolvedValueOnce(batch(450, { rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: batch(450) })
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve all 450')!
    await act(async () => { approve.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })) })
    await tick(5000)
    await flush()
    expect(buttons()).toContain('Approve all 453')
    await act(async () => { approve.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true })); approve.click() })
    await flush()
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
  })
  test('a press dragged off its button leaves nothing behind: a later press answers for the card as it is then', async () => {
    fake.action.mockResolvedValue(batch(453))
    fake.answerAction.mockResolvedValueOnce(batch(453, { rev: 2, state: 'denied', can: NONE }))
    await show({ actionId: AC, initial: batch(450) })
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve all 450')!
    await act(async () => { approve.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); approve.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })) })
    await tick(5000)
    await flush()
    // A press on another button (No, by keyboard) never takes the abandoned press's card.
    const no = [...host.querySelectorAll('button')].find(b => label(b) === 'No')!
    await act(async () => { no.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); no.click() })
    await flush()
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'deny', { upTo: 453, totals: { records: 453, units: 453 } })
  })
  test('on a touch screen the click can come long after the release: the press still answers for the card it began on', async () => {
    fake.action.mockResolvedValue(batch(456))
    fake.answerAction.mockResolvedValueOnce(batch(450, { rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: batch(450) })
    const approve = [...host.querySelectorAll('button')].find(b => label(b) === 'Approve all 450')!
    await act(async () => { approve.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); approve.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })) })
    // The card grows while the tap's click is still on its way.
    await tick(5000)
    await flush()
    expect(buttons()).toContain('Approve all 456')
    await act(async () => { approve.click() })
    await flush()
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', { upTo: 450, totals: { records: 450, units: 450 } })
  })
  test('a batch that needs a check is settled item by item in its list, never all at once from the card', async () => {
    await show({ actionId: AC, initial: batch(40, { state: 'needs_check', result: '38 went out. 2 are unclear.', can: { ...NONE, resolve: true } }) })
    expect(buttons()).toEqual(['See all 40', 'Check each change'])
  })
})

describe('admins cards (Stage 1 M3-U, N25)', () => {
  const refund = (o: Partial<ActionCard> = {}): ActionCard => card({
    kind: 'exact', guardrail: 'money', reachesCustomer: true, reversible: false, title: 'Refund $5.00 (USD) on order 9001', lines: ['1 item, shipping $0.00.'],
    approverKind: 'admins', ...o,
  })
  test('its asker sees whom it waits for and may withdraw it, at the rev read, but not answer it', async () => {
    fake.withdrawAction.mockResolvedValueOnce(refund({ rev: 2, state: 'withdrawn', can: NONE }))
    await show({ actionId: AC, initial: refund({ waitingFor: 'an admin', can: { ...NONE, withdraw: true } }) })
    expect(text()).toContain('Waiting for an admin')
    expect(buttons()).toEqual(['Withdraw'])
    await press('Withdraw')
    expect(fake.withdrawAction).toHaveBeenCalledWith(AC, 1)
    expect(fake.toasts).toEqual(['Withdrawn. Nothing goes out.'])
    expect(text()).toContain('It was withdrawn. Nothing went out.')
    expect(enabled()).toEqual([])
  })
  test('an admin who may answer it is told who asked; a No reads as not approved, never "you said no"', async () => {
    fake.answerAction.mockResolvedValueOnce(refund({ rev: 2, state: 'denied', chatId: null, can: NONE }))
    await show({ actionId: AC, initial: refund({ chatId: null, can: { ...NONE, approve: true, deny: true } }), whose: 'Dana Kim' })
    expect(text()).toContain('Dana Kim asks an admin')
    expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
    await press('No')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'deny', undefined)
    expect(text()).toContain("It wasn't approved. Nothing went out.")
  })
})

describe('card details (Stage 1 M3 card details, PR 555, issue 578)', () => {
  const LINES = Array.from({ length: 10 }, (_, i) => `Order ${9001 + i} (store-a): add VIP`)
  const ROWS = Array.from({ length: 10 }, (_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' }))
  const DETAILS = Array.from({ length: 10 }, (_, i) => ({ rows: [{ ref: `Order ${9001 + i}`, order: orderRef(3901 + i), customer: `Customer ${i}`, amount: '$642.10', currency: 'USD' }] }))
  const rowTexts = () => [...host.querySelectorAll('[data-card-rows] [data-row]')].map(r => r.textContent)
  test('a batch row reads the order\'s name, its customer, the change and the total', async () => {
    await show({ actionId: AC, initial: card({
      kind: 'exact', guardrail: 'bulk', title: 'Tag 450 orders as VIP', lines: LINES, records: 450, can: { ...NONE, approve: true, deny: true },
      batch: { itemCount: 450, firstLines: LINES, firstRows: ROWS, firstDetails: DETAILS, totals: { records: 450, units: 450, unitsLabel: 'orders' } },
    }) })
    expect(rowTexts()).toEqual([0, 1].map(i => `${orderRef(3901 + i)}Customer ${i}add VIP$642.10`))
    const first = host.querySelector('[data-card-rows] [data-row]')!
    expect(first.querySelector('[data-row-ref]')?.textContent).toBe(orderRef(3901))
    expect(first.querySelector('[data-row-main]')?.textContent).toBe('Customer 0')
    expect(first.querySelector('[data-row-amount]')?.textContent).toBe('$642.10')
  })
  test('without details the row shows the server\'s record, never the id as "#"', async () => {
    await show({ actionId: AC, initial: card({
      kind: 'exact', guardrail: 'bulk', title: 'Tag 450 orders as VIP', lines: LINES, records: 450, can: { ...NONE, approve: true, deny: true },
      batch: { itemCount: 450, firstLines: LINES, firstRows: ROWS, totals: { records: 450, units: 450, unitsLabel: 'orders' } },
    }) })
    expect(rowTexts()[0]).toBe('Order 9001add VIP')
  })
  test('a single card shows its order\'s row under its lines, and a note when the store couldn\'t be read', async () => {
    await show({ actionId: AC, initial: card({ title: 'Add a tag to order 9001', lines: ['Tag: VIP'], detail: DETAILS[0] }) })
    expect(host.querySelector('h3')?.textContent).toBe(`Add a tag to order ${orderRef(3901)}`)
    expect([...host.querySelectorAll('[data-card-detail] [data-row]')].map(r => r.textContent)).toEqual([`${orderRef(3901)}Customer 0$642.10`])
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: card({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', title: 'Create a draft order of 2 items', lines: ['2 × variant 7001'], detail: { rows: [], note: 'Product names couldn’t be read.' } }) })
    expect(host.querySelector('[data-card-detail]')).toBeNull()
    expect(host.querySelector('[data-card-detail-note]')?.textContent).toBe('Product names couldn’t be read.')
  })
})

describe('a write on a tool nobody has reviewed (Stage 1 M4-U2b, N46)', () => {
  const NOTE = "Hi Maya, your refund of $42.00 went out this morning and should reach your card in 3 to 5 working days. Thanks for your patience, and sorry for the wait."
  const ARGS = ['ticket_id: 4821', 'status: "solved"', `customer_note: ${JSON.stringify(NOTE)}`, 'notify_customer: true']
  const write = (o: Partial<ActionCard> = {}): ActionCard => card({
    kind: 'exact', guardrail: 'unreviewed', reversible: false, title: 'Use kestreldesk_close_ticket in Kestrel Desk', lines: ARGS,
    tool: { accountId: 'mcp:kestreldesk', label: 'Kestrel Desk' }, approverKind: 'admins', can: { ...NONE, approve: true, deny: true }, ...o,
  })
  const args = () => [...host.querySelectorAll('[data-arg]')].map(r => [r.querySelector('[data-arg-label]')?.textContent, r.querySelector('[data-arg-value]')?.textContent])
  test('it names the tool, says it is unreviewed and lists every argument by name and value, in full', async () => {
    await show({ actionId: AC, initial: write() })
    expect(host.querySelector('h3')?.textContent).toBe('Use kestreldesk_close_ticket in Kestrel Desk')
    expect(meta()).toEqual(['Kestrel Desk', "Needs an admin's approval"])
    expect(host.querySelector('[data-card-unreviewed]')?.textContent).toBe("Inhouse hasn't reviewed this custom tool yet, so an admin approves each use.")
    // Two rows on the card, the other two behind "Show 2 more" (the side panel).
    expect(args()).toEqual([['Ticket id', '4821'], ['Status', 'solved']])
    expect(host.querySelector('[data-card-more]')?.textContent).toBe('and 2 moreShow 2 more')
    // The generic risk line gives way to the sentence, and the buttons are an admin's.
    expect(host.querySelector('[data-card-risk]')).toBeNull()
    expect(buttons()).toEqual(['Show 2 more', 'Approve', 'Change something', 'No'])
  })
  test('the asker, a member, reads the same arguments and who it waits for, and may only withdraw', async () => {
    await show({ actionId: AC, initial: write({ waitingFor: 'an admin', can: { ...NONE, withdraw: true } }) })
    expect(text()).toContain('Waiting for an admin')
    expect(args()).toHaveLength(2)
    expect(buttons()).toEqual(['Show 2 more', 'Withdraw'])
  })
  // Stage 2 S-40: a member's write to the tool an admin marked "members can approve" (and an admin's own write) is a card its
  // asker answers: still exact, every argument, and its sentence says each use needs its own OK, never that an admin approves.
  test('a card its asker answers says each use needs its own OK, with Approve and No', async () => {
    await show({ actionId: AC, initial: write({ approverKind: 'person' }) })
    expect(meta()).toEqual(['Kestrel Desk', 'Needs your approval'])
    expect(host.querySelector('[data-card-unreviewed]')?.textContent).toBe("Inhouse hasn't reviewed this custom tool yet, so each use needs its own approval.")
    expect(args()).toHaveLength(2)
    expect(buttons()).toEqual(['Show 2 more', 'Approve', 'Change something', 'No'])
  })
  test('Approve sends the rev read, and nothing else from the card', async () => {
    fake.answerAction.mockResolvedValueOnce(write({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: write() })
    await press('Approve')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', undefined)
  })
  test('a line the reader can\'t take whole puts every line back as the server wrote it, never fewer', async () => {
    await show({ actionId: AC, initial: write({ lines: ['ticket_id: 4821', 'Something else'] }) })
    expect(host.querySelector('[data-card-args]')).toBeNull()
    expect([...host.querySelectorAll('[data-card-rows] li')].map(l => l.textContent)).toEqual(['ticket_id: 4821', 'Something else'])
    expect(host.querySelector('[data-card-unreviewed]')).not.toBeNull()
  })
  test('a call with no arguments says so; a card of another guardrail is not this variant', async () => {
    await show({ actionId: AC, initial: write({ lines: argumentLines({}) }) })
    expect(text()).toContain('This tool takes no inputs.')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: write({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', guardrail: 'customer', reachesCustomer: true }) })
    expect(host.querySelector('[data-card-unreviewed]')).toBeNull()
    expect(host.querySelector('[data-card-args]')).toBeNull()
    expect(host.querySelector('[data-card-risk]')?.textContent).toBe("Can't be taken back, reaches customers.")
  })
  // S-39. Ways it could break: a long value is cut (its text on the card isn't the whole value), a short one gets a pointless
  // "Show all", "Show all" doesn't open the value in place, or a value with a joiner shows no note (or one without a joiner does).
  const LONG = `${'Draft line of the doc. '.repeat(40)}The end.`
  const ZWJ = String.fromCodePoint(0x200d)
  const ZWNJ = String.fromCodePoint(0x200c)
  // The panel (CardSheet) is lazy and portalled; its rows are the card's own (`SingleRows`), so a test reads them from the body.
  const panelArgs = () => [...document.querySelectorAll('[data-card-sheet] [data-arg]')].map(r => [r.querySelector('[data-arg-label]')?.textContent, r.querySelector('[data-arg-value]')?.textContent])
  const openPanel = async (name: string) => {
    // The panel loads on its first opening; loading it here keeps the wait below to the render.
    await import('./CardSheet')
    await press(name)
    await act(async () => { await vi.waitFor(() => { if (!document.querySelector('[data-card-sheet]')) throw new Error('the panel has not opened') }, { timeout: 5000, interval: 10 }) })
  }
  // A card with the call in plain words leads with them; every input waits behind Show more, and the panel says it too.
  test('a card that says its call in plain words leads with them and keeps every input behind Show more', async () => {
    const says = 'Close ticket 4821 in Kestrel Desk. It notifies the customer.'
    await show({ actionId: AC, initial: write({ title: 'Close ticket in Kestrel Desk', says }) })
    expect([host.querySelector('[data-card-says]')?.textContent, args(), host.querySelector('[data-card-more]')?.textContent]).toEqual([says, [], '4 inputsShow more'])
    expect(buttons()).toEqual(['Show more', 'Approve', 'Change something', 'No'])
    await openPanel('Show more')
    expect(document.querySelector('[data-card-sheet]')?.textContent).toContain(says)
    expect(document.querySelectorAll('[data-card-sheet] [data-arg]')).toHaveLength(4)
  })
  const caption = () => host.querySelector('[data-card-caption]')?.textContent
  test('a card that says its call in plain words still shows how much, first, and says the rest is behind Show more', async () => {
    const says = 'Refund order 1001 in Acme.'
    await show({ actionId: AC, initial: write({ title: 'Refund order in Acme', says, lines: ['order_id: 1001', 'reason: "late"', 'amount: 500'] }) })
    expect([host.querySelector('[data-card-says]')?.textContent, args()]).toEqual([says, [['Amount', '500']]])
    expect(host.querySelector('[data-card-more]')?.textContent).toBe('and 2 moreShow 2 more')
    expect(caption()).toBe('It goes out now. The rest of what it sends is behind Show more.')
  })
  test('without a sentence, how much is never one of the inputs behind Show more', async () => {
    await show({ actionId: AC, initial: write({ lines: ['order_id: 1001', 'reason: "late"', 'note: "x"', 'refund.amount: "25.00"'] }) })
    expect(args()).toEqual([['Amount', '"25.00"'], ['Order id', '1001']])
  })
  test('Approve says "exactly as shown" only where every input is: on a card with none hidden, and in the panel', async () => {
    await show({ actionId: AC, initial: write({ says: 'Close ticket 4821 in Kestrel Desk.' }) })
    expect(caption()).toBe('It goes out now. The rest of what it sends is behind Show more.')
    await openPanel('Show more')
    expect(document.querySelector('[data-card-sheet] [data-card-caption]')?.textContent).toBe('It goes out now, exactly as shown.')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: write({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', lines: ARGS.slice(0, 2) }) })
    expect(caption()).toBe('It goes out now, exactly as shown.')
  })
  test('Show N more opens the side panel with every argument, and Approve and No are there too', async () => {
    await show({ actionId: AC, initial: write({ lines: [...ARGS, `body: ${JSON.stringify(LONG)}`] }) })
    expect(args().map(r => r[0])).toEqual(['Ticket id', 'Status'])
    await openPanel('Show 3 more')
    expect(panelArgs()).toEqual([['Ticket id', '4821'], ['Status', 'solved'], ['Customer note', NOTE], ['Notify customer', 'Yes'], ['Body', LONG]])
    const footer = [...document.querySelectorAll('[data-card-sheet] [data-sheet-actions] button')].map(b => b.textContent)
    expect(footer).toEqual(['Approve', 'Change something', 'No'])
  })
  test('Approve in the panel answers once from the card as it was read, closes the panel and puts focus on the card\'s heading', async () => {
    fake.answerAction.mockResolvedValueOnce(write({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE }))
    await show({ actionId: AC, initial: write({ lines: [...ARGS, `body: ${JSON.stringify(LONG)}`] }) })
    await openPanel('Show 3 more')
    const approve = [...document.querySelectorAll('[data-card-sheet] [data-sheet-actions] button')].find(b => b.textContent === 'Approve') as HTMLButtonElement
    await act(async () => { approve.click(); approve.click() })
    await flush()
    await act(async () => { await vi.waitFor(() => { if (document.querySelector('[data-card-sheet]')) throw new Error('the panel has not closed') }, { timeout: 5000, interval: 10 }) })
    expect(fake.answerAction).toHaveBeenCalledTimes(1)
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve', undefined)
    expect(document.querySelector('[data-card-sheet]')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('h3'))
  })
  test('a long value in the panel is folded behind Show all, its whole text there; the same button folds it back', async () => {
    await show({ actionId: AC, initial: write({ lines: [...ARGS, `body: ${JSON.stringify(LONG)}`] }) })
    await openPanel('Show 3 more')
    const folded = [...document.querySelectorAll('[data-card-sheet] [data-arg-folded]')]
    expect(folded.map(v => v.textContent)).toEqual([LONG])
    expect(folded[0]!.className).toContain('line-clamp-6')
    const button = document.querySelector('[data-card-sheet] [data-arg-show-all]') as HTMLButtonElement
    expect([button.textContent, button.getAttribute('aria-expanded')]).toEqual(['Show all', 'false'])
    await act(async () => { button.click() })
    expect(document.querySelector('[data-card-sheet] [data-arg-folded]')).toBeNull()
    expect([button.textContent, button.getAttribute('aria-expanded')]).toEqual(['Show less', 'true'])
  })
  test('the card names its fields plainly: a nested path reads as its last name and the item it sits in', async () => {
    const lines = [0, 1, 2].map(k => `body.data.attributes.variants[${k}].sku: "SKU-${k}"`)
    await show({ actionId: AC, initial: write({ lines }) })
    expect(args()).toEqual([['Sku 1', 'SKU-0'], ['Sku 2', 'SKU-1']])
    expect(text()).not.toContain('body.data')
  })
  // Up to 5,000 values. Ways it could break: a row past the first is dropped (never reachable), the count is wrong,
  // or the button moves focus away.
  test('4,000 values: the card shows 2 rows and Show 3,998 more; the panel lists the first 40, then Show all 4,000 details shows every row in order', async () => {
    const lines = Array.from({ length: 4000 }, (_, k) => `rows[${k}]: ${k}`)
    await show({ actionId: AC, initial: write({ lines }) })
    expect(args()).toHaveLength(2)
    await openPanel('Show 3,998 more')
    expect(panelArgs()).toHaveLength(40)
    expect(panelArgs()[39]).toEqual(['rows[39]', '39'])
    const button = document.querySelector('[data-card-sheet] [data-args-show-all]') as HTMLButtonElement
    expect([button.textContent, button.getAttribute('aria-expanded')]).toEqual(['Show all 4,000 details', 'false'])
    button.focus()
    await act(async () => { button.click() })
    expect(panelArgs().map(r => r[1])).toEqual(lines.map((_, k) => String(k)))
    expect([button.textContent, button.getAttribute('aria-expanded'), document.activeElement === button]).toEqual(['Show fewer details', 'true', true])
    await act(async () => { button.click() })
    expect(panelArgs()).toHaveLength(40)
  })
  test('two rows or fewer show whole, with no Show more under them', async () => {
    await show({ actionId: AC, initial: write({ lines: ['rows[0]: 0', 'rows[1]: 1'] }) })
    expect(args()).toHaveLength(2)
    expect(host.querySelector('[data-card-more]')).toBeNull()
  })
  test('a value with a joiner shows it as sent (never escaped or stripped) and the card says so; one without has no note', async () => {
    const persian = `می${ZWNJ}خواهم`
    const family = `👩${ZWJ}👩${ZWJ}👧`
    await show({ actionId: AC, initial: write({ lines: [`note: ${JSON.stringify(persian)}`, `emoji: ${JSON.stringify(family)}`] }) })
    expect(args()).toEqual([['Note', persian], ['Emoji', family]])
    expect(host.querySelector('[data-card-joiners]')?.textContent).toBe('Some of this text has joiner characters, as Persian, Arabic, Hindi and emoji use. They go out exactly as shown.')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: write({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB' }) })
    expect(host.querySelector('[data-card-joiners]')).toBeNull()
    // A joiner in a row the card doesn't show is noted in the panel, not on the card.
    await show({ actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC', initial: write({ id: 'ac_CCCCCCCCCCCCCCCCCCCCCC', lines: ['a: 1', 'b: 2', `note: ${JSON.stringify(persian)}`] }) })
    expect(host.querySelector('[data-card-joiners]')).toBeNull()
  })
})

describe("the chat's part names one card at a time (Stage 1 M4-U2b review)", () => {
  test('when the part names another card (View as: Admin to Member), it shows that card, never the first one as it was', async () => {
    const B = 'ac_BBBBBBBBBBBBBBBBBBBBBB'
    fake.role = 'admin'
    fake.action.mockImplementation(async (id: string) => (id === AC
      ? card({ id: AC, rev: 5, state: 'sent', result: 'Sent.', can: NONE, title: 'Admin card' })
      : card({ id: B, state: 'waiting', title: 'Member card', can: { ...NONE, withdraw: true }, approverKind: 'admins' })))
    await act(async () => root.render(createElement(AskPart, { actionId: AC })))
    await flush()
    expect(text()).toContain('Admin card')
    await act(async () => root.render(createElement(AskPart, { actionId: B })))
    await flush()
    expect(text()).toContain('Member card')
    expect(text()).not.toContain('Admin card')
    expect(buttons()).toEqual(['Withdraw'])
  })
})
