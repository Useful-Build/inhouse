// @vitest-environment jsdom
// The chat's action card drawn again (a chat opened again in this tab). Ways it could break, written first:
//  - it shows "Loading the action." again instead of the card as last read, or isn't read again behind it;
//  - a newer read doesn't replace the card as last read;
//  - a failed read again takes the card away (or offers Try again over a card that's there);
//  - the card reads itself when the thread has just read it, or has its read out (two reads of one action per mount).
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), last: vi.fn(), out: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action,
    onActionUpdated: () => () => undefined,
    onApprovalsChanged: () => () => undefined,
    subscribe: () => () => undefined,
    me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('./card-fold', () => ({ noteAction: () => undefined, lastAction: fake.last, actionRead: fake.out }))
vi.mock('../../state/store', () => ({ useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => undefined }) }))
const { AskPart } = await import('./AskCard')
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
  fake.action.mockReset(); fake.last.mockReset(); fake.out.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const part = () => createElement(TooltipProvider, null, createElement(AskPart, { actionId: AC }))

describe("the chat's action card drawn again", () => {
  test('a card read before in this tab draws from its first render, and is read again behind it', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    let land: (c: ActionCard) => void = () => {}
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(r => { land = r }))
    // The first render alone, before any effect or read.
    act(() => { root.render(part()) })
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'No'])
    expect(host.textContent).not.toContain('Loading the action.')
    await flush()
    expect(fake.action).toHaveBeenCalledTimes(1)
    await act(async () => { land(card({ rev: 2, state: 'denied', can: NONE })) })
    await flush()
    expect(buttons()).toEqual([])
  })

  test('a failed read again leaves the card up', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now() })
    fake.action.mockRejectedValueOnce(new AgentError('offline', 'offline'))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await act(async () => root.render(part()))
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'No'])
    expect(host.textContent).not.toContain('Try again')
  })

  test('a card never read in this tab loads', async () => {
    fake.last.mockReturnValue(undefined)
    fake.action.mockReturnValueOnce(new Promise<ActionCard>(() => undefined))
    act(() => { root.render(part()) })
    expect(host.textContent).toContain('Loading the action.')
  })

  test('a card the thread read since it mounted draws from that read and reads nothing itself', async () => {
    fake.last.mockReturnValue({ card: card(), at: Date.now(), current: true })
    act(() => { root.render(part()) })
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'No'])
    await flush()
    expect(fake.action).not.toHaveBeenCalled()
  })

  test("a card whose read the thread has out takes that read: one read of the action, not two", async () => {
    let land: (c: ActionCard) => void = () => {}
    fake.out.mockReturnValue(new Promise<ActionCard>(r => { land = r }))
    act(() => { root.render(part()) })
    expect(host.textContent).toContain('Loading the action.')
    await act(async () => { land(card()) })
    await flush()
    expect(buttons()).toEqual(['Allow once', 'Always allow', 'No'])
    expect(fake.action).not.toHaveBeenCalled()
  })
})
