// @vitest-environment jsdom
// An Admin's "Always allow this tool" on a connected tool's card (allow-tool.ts): a level on the tool, as its Permissions tab
// sets it, never a grant. Ways it could break, written first:
//  - it shows to someone the card doesn't name a tool for (a Member's own card, a batch, an asker who may only withdraw);
//  - it sets the level before the approval is taken, or sets it when the approval is refused;
//  - it sets a tool that changed since the card, left the list or is hidden, at a definition no one saw on the card;
//  - a read-only tool is set to run as a write, or a write tool as a read;
//  - a level the hub refuses is lost in silence, or claims the tool is always allowed.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), toasts: [] as string[] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, connections: { tools: fake.tools, confirmTools: fake.confirmTools },
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'admin' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => ({ useUi: (pick: (s: { showToast: (t: string) => void }) => unknown) => pick({ showToast: (t: string) => { fake.toasts.push(t) } }) }))

const { AskCard } = await import('./AskCard')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const AC = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const NOW = 1_800_000_000_000
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const NONE = { allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false }
const write = (o: Partial<ActionCard> = {}): ActionCard => ({
  id: AC, rev: 1, kind: 'exact', state: 'waiting', guardrail: 'unreviewed', title: 'Use kestreldesk_close_ticket in Kestrel Desk', lines: ['ticket_id: 4821'],
  tool: { accountId: 'mcp:kestreldesk', label: 'Kestrel Desk' }, records: 1, reachesCustomer: false, reversible: false,
  chatId: null, askedBy: 'm_A', askedAt: instant(NOW - 1000), serverNow: instant(NOW),
  can: { ...NONE, approve: true, deny: true }, nudgeAlways: false, approverKind: 'admins', ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
  for (const f of [fake.action, fake.answerAction, fake.tools, fake.confirmTools]) f.mockReset()
  fake.toasts = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const show = async (props: Parameters<typeof AskCard>[0]) => { await act(async () => root.render(createElement(AskCard, { ...props, key: props.actionId }))); await flush() }
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => label(x) === name)
  if (!b) throw new Error(`no button ${name}: ${buttons().join(', ')}`)
  await act(async () => { b.click() })
  await flush()
}

describe('"Always allow this tool"', () => {
  const HASH = 'c'.repeat(64)
  const LEVEL = { name: 'close_ticket', defHash: HASH }
  const toolOf = (o: Record<string, unknown> = {}) => ({
    name: 'close_ticket', hubName: 'kestreldesk_close_ticket', title: null, description: 'Closes a ticket.', inputSchema: {}, defHash: HASH,
    mode: 'ask', confirmedHash: HASH, hidden: null, readOnlyHint: false, class: 'write', start: null, ...o,
  })
  const snap = (tools: unknown[]) => ({ generation: 4, rev: 6, list: null, manifest: false, tools })
  const approved = () => write({ rev: 2, state: 'approved', sendAt: instant(NOW + 10_000), can: { ...NONE, undo: true } })
  test('shows beside Approve only on a card that names its tool (an Admin who may approve it), never on a Member\'s own or a batch', async () => {
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    expect(buttons()).toEqual(['Approve', 'Always allow this tool', 'No'])
    const b = [...host.querySelectorAll('button')].find(x => label(x) === 'Always allow this tool')!
    expect(b.getAttribute('aria-label')).toBe('Always allow this tool: Use kestreldesk_close_ticket in Kestrel Desk')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: write({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', approverKind: 'person' }) })
    expect(buttons()).toEqual(['Approve', 'No'])
    await show({ actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC', initial: write({ id: 'ac_CCCCCCCCCCCCCCCCCCCCCC', levelTool: LEVEL, can: { ...NONE, withdraw: true } }) })
    expect(buttons()).toEqual(['Withdraw'])
  })
  test('approves this use, then sets the tool to Always allow at the definition the card was made for (a write runs as a write)', async () => {
    fake.tools.mockResolvedValueOnce(snap([toolOf(), toolOf({ name: 'get_ticket', class: 'read' })]))
    fake.answerAction.mockResolvedValueOnce(approved())
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    await press('Always allow this tool')
    expect(fake.tools).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 4, ifRev: 6, tools: [{ name: 'close_ticket', defHash: HASH, mode: 'write' }] })
    expect(fake.answerAction.mock.invocationCallOrder[0]!).toBeLessThan(fake.confirmTools.mock.invocationCallOrder[0]!)
    expect(fake.toasts).toEqual(["Approved. close_ticket is always allowed now, so your Inhouse agent won't ask next time."])
    expect(buttons()).toEqual(['Undo'])
    expect(host.querySelector('[role="alert"]')).toBeNull()
  })
  test('a read-only tool on Needs approval goes back to reading on its own', async () => {
    fake.tools.mockResolvedValueOnce(snap([toolOf({ class: 'read', readOnlyHint: true })]))
    fake.answerAction.mockResolvedValueOnce(approved())
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    await press('Always allow this tool')
    expect(fake.confirmTools.mock.calls[0]![1].tools).toEqual([{ name: 'close_ticket', defHash: HASH, mode: 'read' }])
  })
  test('a tool that changed since the card, left the list or is hidden changes nothing: no approval, no level, and the card says why', async () => {
    for (const now of [[toolOf({ defHash: 'd'.repeat(64) })], [], [toolOf({ hidden: 'changed' })]]) {
      fake.tools.mockResolvedValueOnce(snap(now))
      fake.action.mockResolvedValueOnce(write({ levelTool: LEVEL }))
      await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
      await press('Always allow this tool')
      expect(fake.answerAction).not.toHaveBeenCalled()
      expect(fake.confirmTools).not.toHaveBeenCalled()
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("This tool changed since the card was made, so nothing was set. Approve this use, or set the tool on its page.")
      act(() => root.unmount()); root = createRoot(host)
    }
  })
  test('a refused approval sets no level; a level the hub refuses leaves this use approved and says the tool still needs approval', async () => {
    fake.tools.mockResolvedValue(snap([toolOf()]))
    fake.answerAction.mockRejectedValueOnce(new AgentError('forbidden', 'no'))
    fake.action.mockResolvedValueOnce(write({ levelTool: LEVEL }))
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    await press('Always allow this tool')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("You can't answer this one.")
    fake.answerAction.mockResolvedValueOnce(approved())
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'stale'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await press('Always allow this tool')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    expect(fake.toasts).toEqual(['Approved. It goes out in a few seconds.'])
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This use is approved, but close_ticket still needs approval. Set it on the tool's page.")
    expect(buttons()).toEqual(['Undo'])
  })
})
