// @vitest-environment jsdom
// The chat's action card drawn again (a chat opened again in this tab). Ways it could break, written first:
//  - it shows "Loading the action." again instead of the card as last read, or isn't read again behind it;
//  - its buttons send before that read lands (the card may have been decided anywhere since), or change its size;
//  - a newer read doesn't replace the card as last read;
//  - a failed read again leaves the card's buttons up with nothing said, or takes the card away;
//  - the card reads itself when the thread has its read out (two reads of one action per mount);
//  - a read that left before a change was heard lets its buttons send (it may be the card from before that change);
//  - a card with nothing to press says a failed read again with Try again, or the failure changes the card's height.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), last: vi.fn(), out: vi.fn(), open: vi.fn(), approvals: [] as (() => void)[] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action,
    onActionUpdated: () => () => undefined,
    onApprovalsChanged: (f: () => void) => { fake.approvals.push(f); return () => undefined },
    subscribe: () => () => undefined,
    me: () => ({ role: 'member' }),
  },
}))
vi.mock('../approvals/open-questions', () => ({ openActions: fake.open }))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, noteShownAction: () => undefined, notePress: () => undefined, actionRead: fake.out, lastCard: (id: string) => (fake.last(id) as { card: ActionCard } | undefined)?.card, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }) }))
const { AskPart, CARD_ACTIONS_ROW } = await import('./AskCard')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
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
beforeEach(() => {
  fake.action.mockReset(); fake.last.mockReset(); fake.out.mockReset(); fake.open.mockReset(); fake.approvals = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const disabled = () => [...host.querySelectorAll('button')].map(b => b.disabled)
const part = () => createElement(TooltipProvider, null, createElement(AskPart, { actionId: AC }))

describe("the chat's action card drawn again", () => {
  test('a card read before in this tab draws from its first render, and is read again behind it', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    let land: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
    // The first render alone, before any effect or read.
    act(() => { root.render(part()) })
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(host.textContent).not.toContain('Loading the action.')
    expect(disabled()).toEqual([true, true, true, true])
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    await act(async () => { land(card({ rev: 2, state: 'denied', can: NONE })) })
    await flush()
    // Decided elsewhere: the answers it drew fold away, out of reach, as a press's do.
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(disabled()).toEqual([true, true, true, true])
  })

  test("a card the thread's store knows settled shows its ending at once, while its own read is still out", async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    // The card's own read never lands within the beat.
    fake.action.mockReturnValue(new Promise<ActionCard>(() => {}))
    await act(async () => root.render(part()))
    await flush()
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('waiting')
    // The chat's page read says it was decided: the store's card moves on, and the card is drawn again.
    fake.last.mockReturnValue({ card: card({ rev: 2, state: 'denied', result: 'You said no. Nothing went out.', can: NONE }), at: Date.now() })
    await act(async () => root.render(part()))
    await flush()
    expect(host.querySelector('[data-action-card]')?.getAttribute('data-action-card')).toBe('denied')
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(disabled()).toEqual([true, true, true, true])
    // Its own read stayed out: nothing else asked for the card.
    expect(fake.action).toHaveBeenCalledTimes(1)
  })

  test('a read again that lands lets its buttons send; one that fails says so where they were, with Try again', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    fake.action.mockRejectedValueOnce(new AgentError('offline', 'offline')).mockResolvedValueOnce(card())
    await act(async () => root.render(part()))
    await flush()
    // The card stays, with its words; its buttons give way to the failure.
    expect(host.querySelector('h3')?.textContent).toBe('Add a tag to order 9001')
    expect(buttons()).toEqual(['Try again'])
    expect(host.querySelector('[data-card-actions="failed"]')?.getAttribute('role')).toBe('alert')
    await act(async () => { host.querySelector('button')!.click() })
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(2)
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(disabled()).toEqual([false, false, false, false])
  })

  test('a card whose read got no answer says it could not load, never that something was not saved', async () => {
    fake.action.mockRejectedValueOnce(new AgentError('unavailable', "We couldn't save that. Try again in a moment."))
    await act(async () => root.render(part()))
    await flush()
    expect(host.textContent).toContain("We couldn't load this. Try again in a moment.")
    expect(host.textContent).not.toContain('save')
  })

  test('a card never read in this tab loads', async () => {
    fake.last.mockReturnValue(undefined)
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(() => undefined))
    act(() => { root.render(part()) })
    expect(host.textContent).toContain('Loading the action.')
  })

  test("a card whose read the thread has out takes that read: one read of the action, not two", async () => {
    let land: (c: ActionCard) => void = () => {}
    fake.out.mockReturnValue(new Promise<ActionCard>(r => { land = r }))
    act(() => { root.render(part()) })
    expect(host.textContent).toContain('Loading the action.')
    await act(async () => { land(card()) })
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(fake.action).not.toHaveBeenCalled()
  })

  test('a read that left before a change was heard draws, but its buttons wait for a read sent after it', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    let land1: (c: ActionCard) => void = () => {}
    let land2: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land1 = r })).mockReturnValueOnce(new Promise<ActionCard>(r => { land2 = r }))
    // The open list still names rev 1, so the notice alone sends no read.
    fake.open.mockResolvedValue([{ id: AC, rev: 1 }])
    await act(async () => root.render(part()))
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    await act(async () => { for (const f of fake.approvals) f() })
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    // Read #1 lands after the notice: drawn, buttons still held, and read #2 goes out.
    await act(async () => { land1(card()) })
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'Change something', 'No'])
    expect(disabled()).toEqual([true, true, true, true])
    expect(fake.action).toHaveBeenCalledTimes(2)
    await act(async () => { land2(card()) })
    await flush()
    expect(disabled()).toEqual([false, false, false, false])
  })

  test('a card with nothing to press keeps its words through a failed read again: no alert, no Try again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.last.mockReturnValue({ card: card({ state: 'expired', can: NONE }), at: Date.now() })
    fake.action.mockRejectedValueOnce(new AgentError('offline', 'offline'))
    await act(async () => root.render(part()))
    await flush()
    expect(host.querySelector('h3')?.textContent).toBe('Add a tag to order 9001')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(buttons()).toEqual([])
    expect(warn).toHaveBeenCalledWith('Inhouse: could not read the action again.', expect.any(AgentError))
  })

  test('a failed read again stands where the buttons were, in the same row, and hides what Always allow covers', async () => {
    const covers = card({ alwaysCovers: 'every tag change on Shopify.' })
    fake.last.mockReturnValue({ card: covers, at: Date.now() })
    fake.action.mockRejectedValueOnce(new AgentError('offline', 'offline')).mockResolvedValueOnce(covers)
    await act(async () => root.render(part()))
    await flush()
    // The answers and their caption give way to the failure, which stands in their place.
    const failedRow = host.querySelector('[data-card-actions="failed"]')!
    expect([...failedRow.classList].sort()).toEqual(CARD_ACTIONS_ROW.split(' ').sort())
    expect(host.querySelector('[data-card-answer]')).toBeNull()
    expect(host.querySelector('[data-card-caption]')).toBeNull()
    const retry = failedRow.querySelector('button')!
    await act(async () => { retry.click() })
    await flush()
    expect(host.querySelector('[data-card-actions="failed"]')).toBeNull()
    expect(host.querySelectorAll('[data-card-answer]')).toHaveLength(4)
    expect(host.querySelector('[data-card-caption]')?.textContent).toBe('Always allow covers every tag change on Shopify.')
  })

  test('a card that needed a check, settled elsewhere, folds its answers away as a press here does', async () => {
    const check = card({ state: 'needs_check', result: 'It may not have gone out.', can: { ...NONE, resolve: true } })
    fake.last.mockReturnValue({ card: check, at: Date.now() })
    let land: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
    act(() => { root.render(part()) })
    expect(buttons()).toEqual(['It went out', "It didn't go out"])
    await flush()
    await act(async () => { land(card({ rev: 2, state: 'sent', result: 'Tagged order 9001.', can: NONE })) })
    await flush()
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect(disabled()).toEqual([true, true])
  })

  test("a batch that needed a check, settled elsewhere, folds Check each change away", async () => {
    const lines = ['Order 9001: add VIP', 'Order 9002: add VIP']
    const batch = { itemCount: 2, firstLines: lines, firstRows: lines.map((_, i) => ({ ref: `Order ${9001 + i}`, change: 'add VIP' })), totals: { records: 2, units: 2, unitsLabel: 'orders' } }
    fake.last.mockReturnValue({ card: card({ state: 'needs_check', batch, records: 2, can: { ...NONE, resolve: true } }), at: Date.now() })
    let land: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
    act(() => { root.render(part()) })
    expect([...host.querySelectorAll('[data-card-answer]')].map(b => b.textContent)).toEqual(['Check each change'])
    await flush()
    await act(async () => { land(card({ rev: 2, state: 'sent', batch, records: 2, can: NONE })) })
    await flush()
    expect(host.querySelector('[data-card-fold]')?.getAttribute('data-card-fold')).toBe('folded')
    expect([...host.querySelectorAll<HTMLButtonElement>('[data-card-answer]')].map(b => [b.textContent, b.disabled])).toEqual([['Check each change', true]])
  })
})
