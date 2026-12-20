// @vitest-environment jsdom
// An approval a routine drafted, on Approvals. Ways it could break, written first:
//  - it doesn't say which routine and run drafted it, or names the run's time in the device's words, not the app's;
//  - its line opens Routines' list instead of the run, or opens the run for someone the server gave no run's chat to;
//  - a card no routine drafted grows a "From" line.
import { TooltipProvider } from '@/components/ui/tooltip'
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'

const NOW = Date.parse('2026-12-15T15:00:00Z')
const fake = vi.hoisted(() => ({ goRoutine: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: {
    action: vi.fn(), answerAction: vi.fn(), resolveAction: vi.fn(), withdrawAction: vi.fn(), actionItems: vi.fn(), actions: vi.fn(),
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'member' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => {} }))
vi.mock('../chat/card-fold', () => ({ noteAction: () => undefined, noteShownAction: () => undefined, notePress: () => undefined, actionRead: () => undefined, lastCard: () => undefined, useCardFolds: () => 0 }))
vi.mock('../../state/store', () => ({ useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: () => void }) => unknown) => pick({ showToast: () => {} }) }))
vi.mock('../routine-route', () => ({ goRoutine: fake.goRoutine }))
const { setNow, setBrandZone } = await import('../../state/display')
const { AskCard } = await import('../chat/AskCard')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const card = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'exact', state: 'waiting', title: 'Purchase order to Northfield Supply', lines: ['180 units'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true,
  chatId: null, askedBy: 'm_A', askedAt: instant(NOW - 1000), serverNow: instant(NOW),
  can: { allowOnce: false, alwaysAllow: false, approve: true, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person', ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  setNow(() => NOW); setBrandZone(() => 'UTC'); fake.goRoutine.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const show = async (c: ActionCard) => {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(AskCard, { actionId: c.id, initial: c, key: c.id }))))
}
const line = () => host.querySelector<HTMLButtonElement>('[data-card-routine]')

describe("a routine's card on Approvals", () => {
  test('reads "From {routine}, today 7:30 AM" and opens that run', async () => {
    await show(card({ routineRun: { routineId: 'rt_restock', routineName: 'Restock planner', runChatId: 'rc_run', runAt: instant(Date.parse('2026-12-15T07:30:00Z')) } }))
    expect(line()?.textContent).toContain('From Restock planner, today 7:30 AM')
    act(() => line()!.click())
    expect(fake.goRoutine).toHaveBeenCalledWith('rt_restock', 'rc_run')
  })

  test("opens the routine only, for a viewer the server didn't give the run's chat to; a chat's card has no line", async () => {
    await show(card({ routineRun: { routineId: 'rt_restock', routineName: 'Restock planner' } }))
    expect(line()?.textContent).toContain('From Restock planner')
    act(() => line()!.click())
    expect(fake.goRoutine).toHaveBeenCalledWith('rt_restock', null)
    act(() => root.unmount()); root = createRoot(host)
    await show(card({ chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE' }))
    expect(line()).toBeNull()
  })
})
