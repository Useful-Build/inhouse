// @vitest-environment jsdom
// An Admin's "Always allow this tool" on a connected tool's card (allow-tool.ts): a level on the tool, as its Permissions tab
// sets it, never a grant. Ways it could break, written first:
//  - it shows to someone the card doesn't name a tool for (a Member's own card, a batch, an asker who may only withdraw);
//  - it sets the level before the approval is taken, or sets it when the approval is refused;
//  - it sets the level while the approved use is still going out (the level's confirm moves the revision the use is sent
//    at, so the hub would refuse the very use just approved), instead of once the use has settled;
//  - it overrides a level another Admin set meanwhile, or acts on a tool already Always allow or Blocked;
//  - a use taken back in a tab from before the release (no hold since 2026-12-11) loses the level, or says nothing of it;
//  - it sets a tool that left the list or is hidden; or refuses one the server only updated since the card;
//  - a read-only tool is set to run as a write, or a write tool as a read;
//  - a level the hub refuses is lost in silence, or claims the tool is always allowed.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ActionCard } from '../../agent/types'
import { AgentError } from '../../agent/types'

// `toasts` is every toast shown, in order; `stack` what is on screen, by key as the store keeps it.
const fake = vi.hoisted(() => ({ action: vi.fn(), answerAction: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), toasts: [] as string[], stack: [] as { text: string; key?: string }[] }))
vi.mock('../../agent', () => ({
  agent: {
    action: fake.action, answerAction: fake.answerAction, connections: { tools: fake.tools, confirmTools: fake.confirmTools },
    onActionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined, subscribe: () => () => undefined, me: () => ({ role: 'admin' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => {
  const showToast = (text: string, o: { key?: string } = {}) => {
    fake.toasts.push(text)
    fake.stack = [...fake.stack.filter(t => o.key === undefined || t.key !== o.key), { text, key: o.key }]
  }
  const dismissToast = (key: string) => { fake.stack = fake.stack.filter(t => t.key !== key) }
  return { useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }), useUi: (pick: (s: { showToast: typeof showToast; dismissToast: typeof dismissToast }) => unknown) => pick({ showToast, dismissToast }) }
})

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
  fake.stack = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
// Shown in its chat unless a test says otherwise.
const show = async (props: Parameters<typeof AskCard>[0]) => {
  await act(async () => root.render(createElement(AskCard, { ...props, key: props.actionId })))
  await flush()
}
const label = (b: HTMLButtonElement) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const buttons = () => [...host.querySelectorAll('button')].map(label)
const tick = async (ms: number) => { for (let i = 0; i < ms / 1000; i++) await act(async () => { vi.advanceTimersByTime(1000) }) }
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
  const approved = () => write({ rev: 2, state: 'approved', sendAt: instant(NOW), can: NONE })
  const alert = () => host.querySelector('[role="alert"]')?.textContent ?? null
  /** Approved through the button: the card goes out at once, and reads itself until it settles. */
  const approve = async (tool = toolOf()) => {
    fake.tools.mockResolvedValue(snap([tool]))
    fake.answerAction.mockResolvedValueOnce(approved())
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    await press('Always allow this tool')
  }
  /** The card reads itself as `state`. */
  const settle = async (state: ActionCard['state']) => {
    fake.action.mockResolvedValue(write({ rev: 3, state, result: state === 'sent' ? 'Sent.' : undefined, can: NONE }))
    await tick(14_000)
    await flush()
  }

  test('shows beside Approve only on a card that names its tool (an Admin who may approve it), never on a Member\'s own or a batch', async () => {
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    expect(buttons()).toEqual(['Approve', 'Always allow this tool', 'Change something', 'No'])
    const b = [...host.querySelectorAll('button')].find(x => label(x) === 'Always allow this tool')!
    expect(b.getAttribute('aria-label')).toBe('Always allow this tool in Kestrel Desk')
    await show({ actionId: 'ac_BBBBBBBBBBBBBBBBBBBBBB', initial: write({ id: 'ac_BBBBBBBBBBBBBBBBBBBBBB', approverKind: 'person' }) })
    expect(buttons()).toEqual(['Approve', 'Change something', 'No'])
    await show({ actionId: 'ac_CCCCCCCCCCCCCCCCCCCCCC', initial: write({ id: 'ac_CCCCCCCCCCCCCCCCCCCCCC', levelTool: LEVEL, can: { ...NONE, withdraw: true } }) })
    expect(buttons()).toEqual(['Withdraw'])
  })
  test('approves this use and sets the level only once the use has gone out: never while it goes out, where it would stop the send', async () => {
    await approve()
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve')
    expect(fake.toasts).toEqual(['Approved. Once it has gone out, close_ticket is set to Always allow. Keep this page open until then.'])
    // Still going out: no level yet, whatever the card does.
    fake.action.mockResolvedValue(write({ rev: 3, state: 'sending', can: NONE }))
    await tick(5000)
    await flush()
    expect(fake.confirmTools).not.toHaveBeenCalled()
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await settle('sent')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 4, ifRev: 6, tools: [{ name: 'close_ticket', defHash: HASH, mode: 'write' }] })
    expect(fake.action.mock.invocationCallOrder.at(-1)!).toBeLessThan(fake.confirmTools.mock.invocationCallOrder[0]!)
    expect(fake.toasts.at(-1)).toBe("close_ticket is always allowed now, so your Inhouse agent won't ask next time.")
    // The set toast took the waiting one's place: one toast for one press.
    expect(fake.stack.map(t => t.text)).toEqual(["close_ticket is always allowed now, so your Inhouse agent won't ask next time."])
    expect(alert()).toBeNull()
  })
  test('leaving the card before its use settled takes away "Keep this page open", which no longer holds', async () => {
    await approve()
    expect(fake.stack.map(t => t.text)).toEqual(['Approved. Once it has gone out, close_ticket is set to Always allow. Keep this page open until then.'])
    act(() => root.unmount()); root = createRoot(host)
    expect(fake.stack).toEqual([])
  })
  test('a read-only tool on Needs approval goes back to reading on its own', async () => {
    await approve(toolOf({ class: 'read', readOnlyHint: true }))
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await settle('sent')
    expect(fake.confirmTools.mock.calls[0]![1].tools).toEqual([{ name: 'close_ticket', defHash: HASH, mode: 'read' }])
  })
  test('a tool the server updated since the card is still approved and set Always allow, at the definition the hub holds now', async () => {
    const NEW = 'd'.repeat(64)
    await approve(toolOf({ defHash: NEW }))
    expect(fake.answerAction).toHaveBeenCalledWith(AC, 1, 'approve')
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await settle('sent')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 4, ifRev: 6, tools: [{ name: 'close_ticket', defHash: NEW, mode: 'write' }] })
    expect(alert()).toBeNull()
  })
  test('a tool not on Needs approval now (gone, hidden, Blocked or already Always allow) approves nothing and sets nothing', async () => {
    for (const now of [[], [toolOf({ hidden: 'changed' })], [toolOf({ mode: 'off' })], [toolOf({ mode: 'write' })]]) {
      fake.tools.mockResolvedValueOnce(snap(now))
      fake.action.mockResolvedValueOnce(write({ levelTool: LEVEL }))
      await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
      await press('Always allow this tool')
      expect(fake.answerAction).not.toHaveBeenCalled()
      expect(fake.confirmTools).not.toHaveBeenCalled()
      expect(alert()).toBe("This tool changed, or an admin set it, since the card was made, so nothing was done. Approve this use, or set the tool on its page.")
      act(() => root.unmount()); root = createRoot(host)
    }
  })
  test('a refused approval sets no level, now or later', async () => {
    fake.tools.mockResolvedValue(snap([toolOf()]))
    fake.answerAction.mockRejectedValueOnce(new AgentError('forbidden', 'no'))
    fake.action.mockResolvedValue(write({ levelTool: LEVEL }))
    await show({ actionId: AC, initial: write({ levelTool: LEVEL }) })
    await press('Always allow this tool')
    expect(alert()).toBe("You can't answer this one.")
    await tick(14_000)
    expect(fake.confirmTools).not.toHaveBeenCalled()
  })
  test('set meanwhile by another admin, the level is left as they set it; refused by the hub, the card says the tool still needs approval', async () => {
    await approve()
    fake.tools.mockResolvedValue(snap([toolOf({ mode: 'off' })]))
    await settle('sent')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(alert()).toBe("close_ticket wasn't set to Always allow: it changed, or an admin set it, since the card was made. Its page shows how it's set.")
    act(() => root.unmount()); root = createRoot(host)
    await approve()
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'stale'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await settle('sent')
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    expect(alert()).toBe("close_ticket still needs approval: it couldn't be set to Always allow. Set it on the tool's page.")
    expect(fake.toasts.at(-1)).toBe('Approved. Once it has gone out, close_ticket is set to Always allow. Keep this page open until then.')
    // The waiting toast stays until dismissed, so a level that can't be set takes it away: the card says why.
    expect(fake.stack).toEqual([])
  })
  test('a use taken back in a tab from before the release: the level still goes on, and the toast says both', async () => {
    await approve()
    fake.confirmTools.mockResolvedValueOnce({ rev: 7 })
    await settle('undone')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.toasts.at(-1)).toBe("Taken back. Nothing went out. close_ticket is always allowed now, so your Inhouse agent won't ask next time.")
  })
  test('a use taken back elsewhere with the level then not set says why the level was not set', async () => {
    await approve()
    fake.tools.mockResolvedValue(snap([toolOf({ mode: 'write' })]))
    await settle('undone')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(alert()).toBe("close_ticket wasn't set to Always allow: it changed, or an admin set it, since the card was made. Its page shows how it's set.")
  })
})
