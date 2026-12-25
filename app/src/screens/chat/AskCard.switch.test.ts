// @vitest-environment jsdom
// An approval in a chat left and opened again in the same thread (chat A, then B, then A: no new thread mount), decided
// elsewhere meanwhile with no notice reaching this tab. Ways it could break, written first:
//  - coming back, the card trusts the card it kept and reads nothing, so it shows waiting with live buttons for good;
//  - a press before the read again lands answers the old card;
//  - the read again lands and the card still shows waiting;
//  - a card drawn because the thread's read just landed reads it a second time, or holds its buttons.
// The thread's card-fold is the real one here: the kept card and its read are what's under test.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard, MessagePart } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), me: { role: 'member' } as { role: string; memberId?: string } }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action,
    answerAction: fake.answerAction,
    onActionUpdated: () => () => undefined,
    onApprovalsChanged: () => () => undefined,
    onQuestionUpdated: () => () => undefined,
    subscribe: () => () => undefined,
    me: () => fake.me,
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] }, people: { members: [{ id: 'm_A', name: 'Dana Kim' }] } }),
  useUi: Object.assign((pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }), { getState: () => ({ scenario: 'Normal' }) }),
}))
const { AskPart } = await import('./AskCard')
const { cardFoldOf, recheckOpenCards, FRESH_MS } = await import('./card-fold')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_SSSSSSSSSSSSSSSSSSSSSS'
const AC2 = 'ac_TTTTTTTTTTTTTTTTTTTTTT'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'ask', state: 'waiting', title: 'Add a tag to order 9001', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedBy: 'm_A', askedAt: instant(Date.now() - 1000), serverNow: instant(Date.now()),
  can: { ...NONE, allowOnce: true, alwaysAllow: true, deny: true }, nudgeAlways: false, approverKind: 'person', ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); fake.me = { role: 'member' } })
const flush = () => act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const PART: MessagePart = { type: 'ask', actionId: AC }
// What the thread does to draw chat A: its fold first (bubbles.ts), then the card.
const showA = () => act(() => { cardFoldOf(PART); root.render(createElement(TooltipProvider, null, createElement(AskPart, { actionId: AC }))) })

describe('an approval in a chat opened again in the same thread', () => {
  test('decided elsewhere while another chat showed: it reads again, a press before that read sends nothing, and it shows the decision', async () => {
    recheckOpenCards()
    fake.action.mockResolvedValueOnce(card())
    showA()
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    // Chat B: A's card goes. Then denied in another tab, a while later; no notice reaches this one.
    act(() => root.render(null))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + FRESH_MS)
    let land: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
    // Back to chat A: drawn as kept, read again behind it.
    showA()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    await act(async () => { host.querySelectorAll('button')[0].click() })
    expect(fake.answerAction).not.toHaveBeenCalled()
    expect(fake.action).toHaveBeenCalledTimes(2)
    await act(async () => { land(card({ rev: 2, state: 'denied', can: NONE })) })
    await flush()
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('denied')
    // Its answers fold away, out of reach, as a press's do.
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect([...host.querySelectorAll('button')].every(b => b.disabled)).toBe(true)
    expect(fake.answerAction).not.toHaveBeenCalled()
  })

  test("drawn because the thread's read just landed (an ended turn shows its card once known): that read is the card's, with live buttons", async () => {
    recheckOpenCards()
    fake.action.mockClear().mockResolvedValueOnce(card({ id: AC2 }))
    const part: MessagePart = { type: 'ask', actionId: AC2 }
    act(() => { cardFoldOf(part) })
    await flush()
    act(() => { cardFoldOf(part); root.render(createElement(TooltipProvider, null, createElement(AskPart, { actionId: AC2 }))) })
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect([...host.querySelectorAll('button')].map(b => b.disabled)).toEqual([false, false, false, false])
  })

  test("a teammate's card in a run report says whose it is, never this person's own", async () => {
    recheckOpenCards()
    fake.me = { role: 'member', memberId: 'm_ME' }
    fake.action.mockClear().mockResolvedValueOnce(card({ id: AC2, can: NONE }))
    const part: MessagePart = { type: 'ask', actionId: AC2 }
    act(() => { cardFoldOf(part); root.render(createElement(TooltipProvider, null, createElement(AskPart, { actionId: AC2 }))) })
    await flush()
    expect(host.querySelector('[data-card-kicker]')?.textContent).toBe('Waiting for Dana Kim')
  })
})
