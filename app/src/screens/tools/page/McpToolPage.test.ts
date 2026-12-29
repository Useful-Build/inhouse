// @vitest-environment jsdom
// The page of a tool connected by address, rendered. Ways it could break, written first:
//  - a Member gets a field, a sign-in or a key button, or the page reads the connection for them;
//  - "Needs a new key", "Sign in again" and "Tools changed" show nothing, show the wrong notice, or leave the person with no next step;
//  - a connected tool with nothing wrong shows a notice;
//  - an Admin's button doesn't open the connect dialog at this connection, or one tool's answers show under another.
// The connected tools members may use the changes of (`t:mcp_member_approve`, a set):
//  - an Admin gets no switch, or the switch writes another key or value, drops the set's other tools, or doesn't take
//    this one out; a Member gets a switch, or no plain words for where it stands; a tool that isn't connected yet shows
//    the row.
// The Permissions tab (each action at Always allow, Ask first or Block; decision 0033's modes):
//  - a Member gets a menu, or doesn't see the levels; an Admin's pick isn't saved through route 169 at the read generation,
//    revision and hash, or a group's pick skips the per-tool rules or sends a tool that can't be set; Always allow on a
//    write goes without saying what it means first; a failed or partial save doesn't name the tools that didn't change.
// The connection's own lines and its trust (route 164):
//  - a tool under review reads "Not signed in yet" beside "<name> is signed in"; a team tool says nothing of who uses it;
//  - trust isn't shown, a Member gets its switch, an Admin trusts a tool without being asked first, or a save goes at
//    another revision than the one read (after a level saved, too), or isn't read again after.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import type { Can } from './testing/mcp-tool-page'

const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), setTrusted: vi.fn(), startSignIn: vi.fn(), update: vi.fn(), check: vi.fn(), giveCredential: vi.fn(), leave: vi.fn(), retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
  go: vi.fn(), newChat: vi.fn(), ask: vi.fn(), toast: vi.fn(), setSetting: vi.fn(),
  me: null as { name: string; can: Can; role?: string } | null,
  settings: {} as Record<string, string>,
  ui: null as { toolTab: 'permissions' | null } | null,
  details: {} as Record<string, { name: string; connection?: unknown }>,
  memo: (() => { const seen = new WeakMap<object, unknown>(); return <T>(key: object, make: () => T): T => { if (!seen.has(key)) seen.set(key, make()); return seen.get(key) as T } })(),
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me, retry: fake.retry, setToolPaused: fake.setToolPaused, disconnectTool: fake.disconnectTool,
    // Stable snapshots for the same settings and tools (useSyncExternalStore asks again on each render).
    getSnapshot: () => fake.memo(fake.settings, () => ({ settings: fake.settings })),
    read: () => fake.memo(fake.details, () => ({ tools: { details: fake.details } })),
    setSetting: fake.setSetting,
    connections: { read: fake.read, tools: fake.tools, confirmTools: fake.confirmTools, setTrusted: fake.setTrusted, startSignIn: fake.startSignIn, update: fake.update, check: fake.check, giveCredential: fake.giveCredential },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../connect/leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../plugin-trail', () => ({ useOpenedFrom: () => null }))
vi.mock('../../../state/store', () => {
  const state = {
    go: fake.go, newChat: fake.newChat, showToast: fake.toast, clearToast: vi.fn(), phone: false,
    ask: fake.ask, openSkill: vi.fn(),
    toolTab: null as 'permissions' | null, patch: (p: { toolTab?: 'permissions' | null }) => { Object.assign(state, p) },
  }
  fake.ui = state
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { McpToolPage } = await import('./McpToolPage')
const { ADMIN, MEMBER, hash, detailOf, tool, snapshot, detailFor, mount, unmount, flush, show, text, label, button, press, openTab, permRow, group, switches, levelSwitch, setLevel, SIGNIN } = await import('./testing/mcp-tool-page')

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  sessionStorage.clear()
  for (const f of [fake.read, fake.tools, fake.confirmTools, fake.setTrusted, fake.startSignIn, fake.update, fake.check, fake.giveCredential, fake.leave, fake.retry, fake.setToolPaused, fake.disconnectTool, fake.go, fake.newChat, fake.toast, fake.setSetting]) f.mockReset()
  fake.confirmTools.mockResolvedValue({ rev: 2 })
  fake.setSetting.mockResolvedValue(undefined)
  fake.settings = {}
  fake.details = {}
  fake.retry.mockResolvedValue(undefined)
  fake.read.mockResolvedValue(detailOf())
  fake.tools.mockResolvedValue(snapshot([]))
  fake.me = { name: 'Dana', role: 'admin', can: ADMIN }
  // A row's description measures its line (ToolDescription); jsdom lays nothing out, so no line is cut.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;({ host, root } = mount())
})
afterEach(() => { unmount(); vi.unstubAllGlobals() })

/** Renders another tool's page into the same root, as a click on a link to it does (the route keeps the page, the props change). */
const showTool = async (id: `mcp:${string}`, name: string, c: Parameters<typeof detailFor>[0] = {}) => {
  const { detail, connection } = detailFor({ id, ...c }, name)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: id, detail, connection }))))
  await flush()
}
const status = () => host.querySelector('[data-tool-status]')?.textContent
const fact = (label: string) => host.querySelector(`[data-fact="${label}"] dd`)?.textContent
const noticeBox = () => host.querySelector('[data-tool-notice]')

describe('a Member', () => {
  test('sees the status and nothing to do: no card, no field, no button; the connection is not even read', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'waiting_signin' })
    expect(status()).toBe('Being connected')
    expect(host.querySelector('input')).toBeNull()
    expect(text()).toContain('An admin is setting this up')
    expect([...host.querySelectorAll('button')].map(label).filter(t => /sign in|key|continue|review/i.test(t))).toEqual([])
    expect(fake.read).not.toHaveBeenCalled()
    expect(fake.tools).not.toHaveBeenCalled()
  })
  test('on a key that stopped working, is told to ask an admin, with no button', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'needs_key', path: 'key' })
    expect(status()).toBe('Needs a new key')
    expect(noticeBox()!.textContent).toContain('Kestrel Desk stopped accepting the saved key')
    expect(noticeBox()!.textContent).toContain('Ask an admin.')
    expect(noticeBox()!.querySelector('button')).toBeNull()
  })
  test('on a live tool sees "Connected" and no notice; the changed tools are said once, with "Needs a look"', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    expect(status()).toBe('Connected')
    expect(noticeBox()).toBeNull()
    await show({ state: 'live', changed: 1 })
    expect(status()).toBe('Needs a look')
    expect(noticeBox()!.textContent).toContain("One of Kestrel Desk's actions changed")
    expect(noticeBox()!.textContent).toContain('Ask an admin.')
  })
})

describe('an Admin', () => {
  test('gets the connect dialog: sent to it at this connection to finish, to review, to sign in again, for a new key and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_key', path: 'key' }, 'Continue'], [{ state: 'needs_review' }, 'Finish connecting'],
      [{ state: 'sign_in_again' }, 'Sign in again'], [{ state: 'needs_key', path: 'key' }, 'Add a new key'], [{ state: 'live', changed: 2 }, 'See what changed'],
    ]
    for (const [c, action] of cases) {
      fake.go.mockReset()
      await show(c)
      await press(action)
      expect(fake.go, action).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    }
    await show({ state: 'needs_review' })
    expect(status(), 'the review is theirs too').toBe('Needs review')
  })
  test('a connect left before its sign-in has one notice: Continue goes to the tool\'s sign-in, and its return opens the connect dialog', async () => {
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show({ state: 'waiting_signin' })
    const line = host.querySelector('[data-tool-setup="signin"]')!
    expect(line.textContent).toContain("The sign-in isn't finishedSign in to Kestrel Desk and Inhouse can start reading it.")
    expect(host.querySelectorAll('[data-tool-setup]')).toHaveLength(1)
    await press('Continue')
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-dialog')).toBe('kestreldesk')
    // One waiting for a key goes on in the connect dialog.
    await show({ state: 'waiting_key', path: 'key' })
    expect(host.querySelector('[data-tool-setup="signin"]')).toBeNull()
    expect(button('Continue')).toBeDefined()
  })
  test('a sign-in its login server refuses for want of a registered app opens the connect dialog at its app card, not a toast; any other failure is a toast', async () => {
    const { takeNeedsApp } = await import('../connect/pending')
    fake.startSignIn.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'no_client' }))
    await show({ state: 'waiting_signin' })
    await press('Continue')
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    expect(fake.toast).not.toHaveBeenCalled()
    expect(fake.leave).not.toHaveBeenCalled()
    expect(takeNeedsApp('kestreldesk')).toBe(true)
    // The control: a refusal the dialog can't fix stays a toast on this page, and marks nothing for the dialog.
    fake.go.mockReset()
    fake.startSignIn.mockRejectedValue(new AgentError('unavailable', 'x'))
    await press('Continue')
    expect(fake.go).not.toHaveBeenCalled()
    expect(fake.toast).toHaveBeenCalledWith("We couldn't start the sign-in. Try again.", { icon: 'info', tier: 'error' })
    expect(takeNeedsApp('kestreldesk')).toBe(false)
  })
  test('reads the connection, and has Pause access and Disconnect on a connected tool', async () => {
    await show({ state: 'live' })
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    expect(fact('Address')).toContain('mcp.kestreldesk.com')
  })
  test('what the page offers follows how the tool stands: nothing to ask or pause while it is paused or lost, and Remove always there', async () => {
    const cases: [Parameters<typeof detailFor>[0], string[]][] = [
      [{ state: 'live' }, ['Disconnect', 'Pause access', 'Ask']], [{ state: 'live', path: 'none' }, ['Pause access', 'Ask']],
      [{ state: 'sign_in_again' }, ['Disconnect']], [{ state: 'needs_key', path: 'key' }, ['Disconnect']], [{ state: 'unavailable' }, ['Disconnect']],
      [{ state: 'needs_review' }, []], [{ state: 'waiting_signin' }, []],
    ]
    for (const [c, want] of cases) {
      await show(c)
      expect(['Disconnect', 'Pause access', 'Resume access', 'Ask'].filter(b => button(b) !== undefined), JSON.stringify(c)).toEqual(want)
      expect(button('Remove Kestrel Desk'), JSON.stringify(c)).toBeDefined()
    }
  })
  test('while paused, Resume access is in the one notice and nowhere else; a Member is told who can', async () => {
    await show({ state: 'live', changed: 1 }, { paused: true })
    expect(status()).toBe('Paused')
    expect(noticeBox()!.textContent).toContain('Access is paused')
    expect(['Disconnect', 'Pause access', 'Resume access', 'Ask'].filter(b => button(b) !== undefined)).toEqual(['Disconnect', 'Resume access'])
    fake.setToolPaused.mockResolvedValueOnce(undefined)
    await press('Resume access')
    expect(fake.setToolPaused).toHaveBeenCalledWith('mcp:kestreldesk', false)
    expect(fake.toast).toHaveBeenCalledWith('Inhouse can read Kestrel Desk again.')
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' }, { paused: true })
    expect(noticeBox()!.querySelector('button')).toBeNull()
    expect(noticeBox()!.textContent).toContain('Ask an admin.')
  })
  test('paused and not answering, Resume access is there; once resumed, the page says it isn\'t answering', async () => {
    fake.setToolPaused.mockResolvedValueOnce(undefined)
    await show({ state: 'unavailable' }, { paused: true })
    expect(status()).toBe('Paused')
    expect(noticeBox()!.textContent).toContain('Access is paused')
    await press('Resume access')
    expect(fake.setToolPaused).toHaveBeenCalledWith('mcp:kestreldesk', false)
    await show({ state: 'unavailable' })
    expect(status()).toBe('Unavailable')
    expect(noticeBox()!.textContent).toContain("Kestrel Desk isn't answering")
  })
  test('the notice names the one action that changed, once the page has read which', async () => {
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets'), tool('update_ticket', { title: 'Update ticket', hidden: 'changed', class: 'write' })]))
    await show({ state: 'live', changed: 1 })
    expect(noticeBox()!.querySelector('h2')!.textContent).toBe('"Update ticket" changed')
  })
})

describe('Overview', () => {
  test('says what Inhouse can do here from the levels, and Change opens Permissions', async () => {
    fake.tools.mockResolvedValue(snapshot([
      tool('list_tickets', { title: 'Read tickets' }), tool('reply', { title: 'Reply', mode: 'ask', class: 'write' }), tool('purge', { title: 'Purge', mode: 'off', class: 'destructive' }),
      tool('fresh', { title: 'Fresh', mode: 'new', confirmedHash: null }),
    ]))
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[data-can-line]')].map(l => [l.querySelector('h3')!.textContent, l.querySelector('h3 + div')!.textContent])).toEqual([['On its own', 'Read tickets'], ['Asks first', 'Reply'], ['Never', 'Purge']])
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Change what Inhouse can do here"]')!.click() }); await flush()
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toBe('Permissions4')
    // The button went with Overview: focus is on the tab it opened.
    expect(document.activeElement?.textContent).toBe('Permissions4')
  })
  test('while Inhouse can\'t use the tool, it makes no claim beside the notice: no card, no count and no Ask, and the levels stay on Permissions', async () => {
    const offered = () => [host.querySelector('[data-can]') !== null, button('Ask') !== undefined, host.querySelector('[role="tab"]:last-child')!.textContent]
    const states: [Parameters<typeof show>[0], Parameters<typeof show>[1]?][] = [
      [{ state: 'sign_in_again' }], [{ state: 'needs_key', path: 'key' }], [{ state: 'unavailable' }], [{ state: 'live', leftOut: true }], [{ state: 'live' }, { paused: true }],
    ]
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets'), tool('reply', { mode: 'ask', class: 'write' })]))
    await show({ state: 'live' })
    expect(offered()).toEqual([true, true, 'Permissions2'])
    for (const [c, opts] of states) {
      await show(c, opts)
      expect(noticeBox(), JSON.stringify(c)).not.toBeNull()
      expect(offered(), JSON.stringify(c)).toEqual([false, false, 'Permissions'])
    }
    await openTab('Permissions')
    expect(host.querySelectorAll('[data-permission]')).toHaveLength(2)
  })
  test('actions that couldn\'t be read while the tool isn\'t answering are said on Permissions', async () => {
    fake.tools.mockRejectedValue(new Error('unreadable'))
    await show({ state: 'unavailable' })
    expect(host.textContent).not.toContain('its actions')
    await openTab('Permissions')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load its actions.")
  })
  test('the two Access switches are said there too, each a press away from Permissions; a Member gets the words only', async () => {
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    fake.read.mockResolvedValue(detailOf({ state: 'live', trusted: true }))
    await show({ state: 'live' })
    expect(fact("Members' changes")).toBe('AllowedChange')
    expect(fact("Other tools' data")).toBe('SharedChange')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Change other tools\' data"]')!.click() }); await flush()
    expect(host.querySelector('[data-tool-trust]')).not.toBeNull()
    fake.me = { name: 'Max', can: MEMBER }
    fake.settings = {}
    await act(async () => root.render(null))
    await show({ state: 'live', trusted: false })
    expect(fact("Members' changes")).toBe('An admin approves')
    expect(fact("Other tools' data")).toBe('Not shared')
    expect(button('Change')).toBeUndefined()
  })
})

/** A button in the question's own window, outside the page. */
const inWindow = async (name: string) => {
  const b = [...document.body.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}`)
  await act(async () => { b.click() })
  await flush()
}

describe('the tabs', () => {
  test('a tool that has worked opens on Overview (the connection); Permissions holds its actions and who may use them', async () => {
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[role="tab"]')].map(t => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['Overview', 'true'], ['Permissions0', 'false']])
    expect(fact('Status')).toBe('Connected')
    expect(host.querySelector('[data-permissions]')).toBeNull()
    await openTab('Permissions')
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
    expect(host.querySelector('[data-members-approve]')).not.toBeNull()
    expect(host.querySelector('[data-tool-trust]')).not.toBeNull()
    expect(fact('Status')).toBeUndefined()
  })
  test('sent from Connected\'s Review each tool, it opens on Permissions once; the next visit opens on Overview', async () => {
    fake.ui!.toolTab = 'permissions'
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[role="tab"]')].map(t => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['Overview', 'false'], ['Permissions0', 'true']])
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
    expect(fake.ui!.toolTab).toBeNull()
    await act(async () => root.render(null))
    await show({ state: 'live' })
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Overview')
  })
  test('a tool still being set up has no tabs: its Overview is the page', async () => {
    await show({ state: 'needs_review' })
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    expect(fact('Status')).toBe('Needs review')
  })
})

describe('the Permissions tab', () => {
  const tools = () => snapshot([
    tool('list_tickets', { title: 'Read tickets' }), tool('get_customer', { title: 'Get a customer', defHash: hash(41), confirmedHash: hash(41) }),
    tool('send_reply', { mode: 'ask', readOnlyHint: false, class: 'write', title: 'Reply to a ticket', defHash: hash(77), confirmedHash: hash(77) }),
    tool('close_ticket', { mode: 'off', readOnlyHint: false, class: 'write', title: 'Close a ticket', defHash: hash(78), confirmedHash: hash(78) }),
    tool('merge_ticket', { mode: 'write', hidden: 'changed', readOnlyHint: false, class: 'write' }),
    tool('export_all', { hidden: 'rejected', mode: 'new', confirmedHash: null }),
  ])

  test("tools that couldn't be read say so with Retry, never Reload; Retry reads them again in place", async () => {
    fake.ui!.toolTab = 'permissions'
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'x')).mockResolvedValue(tools())
    await show({ state: 'live' })
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load its actions. Try again in a moment.")
    expect(text()).not.toContain('Reload')
    expect(host.querySelector('[data-permissions]')).toBeNull()
    await press('Retry')
    expect(fake.tools).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
  })
  test('tools the server listed past what a connection holds are counted under the groups', async () => {
    fake.tools.mockResolvedValue({ ...tools(), notStored: 47 })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(host.querySelector('[data-not-stored]')?.textContent).toBe("47 more actions aren't shown. One connector holds up to 500 actions, fewer when their descriptions and inputs are long.")
  })
  test('groups the tools by class, each row with its level; the changed one says Changed and offers its review; a tool we can\'t use is apart and closed, with its reason', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live', changed: 1 })
    await openTab('Permissions')
    // A list that fits says nothing about tools left unshown.
    expect(host.querySelector('[data-not-stored]')).toBeNull()
    expect([...group('read')!.querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['list_tickets', 'allow'], ['get_customer', 'allow']])
    expect([...group('write')!.querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['send_reply', 'approve'], ['close_ticket', 'blocked'], ['merge_ticket', null]])
    expect(group('read')!.querySelector('h2')!.textContent).toBe('Reads 2')
    expect(group('write')!.querySelector('h2')!.textContent).toBe('Changes 3')
    expect(permRow('merge_ticket')!.textContent).toContain('Does merge_ticket.')
    expect(permRow('merge_ticket')!.querySelector('[data-action-tag]')!.textContent).toBe('Changed')
    await act(async () => { permRow('merge_ticket')!.querySelector<HTMLButtonElement>('[data-review-tool]')!.click() })
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    expect(levelSwitch('Permission for Merge ticket')).toBeUndefined()
    // The group headers: one level, or Mixed.
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('allow')
    expect(levelSwitch('Permission for all changes')!.getAttribute('data-level')).toBe('mixed')
    expect(group('write')!.textContent).toContain('Mixed')
    expect(permRow('export_all')).toBeNull()
    expect(group('not-used')!.textContent).toContain('Left out 1')
    await act(async () => { group('not-used')!.querySelector('button')!.click() })
    expect(permRow('export_all')!.textContent).toContain("Inhouse can't use it as it's written.")
    expect(permRow('export_all')!.querySelector('[role="radiogroup"]')).toBeNull()
  })

  test('the chevron opens what the agent reads: the description in full and what the tool can be given', async () => {
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { description: 'Lists tickets by status.', inputSchema: { type: 'object', properties: { status: { type: 'string', description: 'Open or closed.' } } } })]))
    await show({ state: 'live' })
    await openTab('Permissions')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Show details for List tickets"]')!.click() })
    await press('See the full text')
    const detail = permRow('list_tickets')!
    expect(detail.querySelector('[data-model-text]')!.textContent).toBe('Lists tickets by status.')
    expect(detail.querySelector('[data-model-schema]')!.textContent).toContain('"Open or closed."')
  })

  test('an Admin sets one tool from its row: one confirm at the hash, generation and revision read, then the tools are read again', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'list_tickets' ? { ...t, mode: 'ask' as const } : t))))
    await setLevel('Permission for Read tickets', 'Ask first')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'list_tickets', defHash: hash(12), mode: 'ask' }] })
    // One save, one read of the tools (as stored, the save just wrote them), and the connection read again for its revision.
    expect([fake.tools.mock.calls.length, fake.tools.mock.calls[1], fake.read.mock.calls.length]).toEqual([2, ['mcp:kestreldesk', { stored: true, brief: true }], 2])
    expect(fake.toast).toHaveBeenCalledWith('Read tickets asks first.', { undo: expect.any(Function) })
    expect(permRow('list_tickets')!.getAttribute('data-level')).toBe('approve')
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('mixed')
  })

  test('Always allow on a write asks first and says what it means; Cancel saves nothing, the answer saves it as a write', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for Reply to a ticket', 'Always allow')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Always allow "Reply to a ticket"?')
    expect(document.body.textContent).toContain('Inhouse uses it in Kestrel Desk without asking first. After 10 uses in one reply, or 100 in a day, it asks again.')
    await inWindow('Cancel')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    await setLevel('Permission for Reply to a ticket', 'Always allow')
    await inWindow('Always allow')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'send_reply', defHash: hash(77), mode: 'write' }] })
  })

  test('a group\'s menu sets every tool in it that can be set and isn\'t there yet, in one confirm; the hidden one is left alone', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'send_reply' || t.name === 'close_ticket' ? { ...t, mode: 'ask' as const } : t))))
    await setLevel('Permission for all changes', 'Ask first')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'close_ticket', defHash: hash(78), mode: 'ask' }] })
    expect(fake.toast).toHaveBeenCalledWith('Close a ticket asks first.', { undo: expect.any(Function) })
    expect(levelSwitch('Permission for all changes')!.getAttribute('data-level')).toBe('approve')
  })

  test('a group past 7 rows shows its first 6 until Show all; its menu and its Mixed count the rows it hides, and Show fewer folds them again', async () => {
    // Eight writes: the last by title is blocked, the rest need approval, so only a hidden row makes the group Mixed.
    const writes = Array.from({ length: 8 }, (_, i) => tool(`w_${i}`, { mode: i === 7 ? 'off' : 'ask', readOnlyHint: false, class: 'write', title: `Write ${i}`, defHash: hash(90 + i), confirmedHash: hash(90 + i) }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { title: 'Read tickets' }), ...writes]))
    await show({ state: 'live' })
    await openTab('Permissions')
    const shown = () => [...group('write')!.querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))
    expect(shown()).toEqual(['w_0', 'w_1', 'w_2', 'w_3', 'w_4', 'w_5'])
    expect(levelSwitch('Permission for all changes')!.getAttribute('data-level')).toBe('mixed')
    // A group that fits (one row here) has no control.
    expect(group('read')!.querySelector('[aria-controls]')).toBeNull()
    const more = [...group('write')!.querySelectorAll('button')].find(b => b.textContent === 'Show all 8')!
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { more.click() })
    expect(shown()).toEqual(['w_0', 'w_1', 'w_2', 'w_3', 'w_4', 'w_5', 'w_6', 'w_7'])
    expect(more.textContent).toBe('Show fewer')
    expect(more.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { more.click() }); expect(shown()).toHaveLength(6)
    // The menu sets the hidden row too: the one blocked write is sent though it isn't shown.
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { title: 'Read tickets' }), ...writes.map(w => ({ ...w, mode: 'ask' as const }))]))
    await setLevel('Permission for all changes', 'Ask first')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'w_7', defHash: hash(97), mode: 'ask' }] })
    expect(levelSwitch('Permission for all changes')!.getAttribute('data-level')).toBe('approve')
  })

  test('a group set to Always allow asks once for its writes, then sends them all', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for all changes', 'Always allow')
    expect(document.body.textContent).toContain('Always allow 2 actions that can change things?')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'send_reply' || t.name === 'close_ticket' ? { ...t, mode: 'write' as const } : t))))
    await inWindow('Always allow')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [
      { name: 'send_reply', defHash: hash(77), mode: 'write' }, { name: 'close_ticket', defHash: hash(78), mode: 'write' },
    ] })
    expect(fake.toast).toHaveBeenCalledWith('2 actions are always allowed.', { undo: expect.any(Function) })
  })

  test('a change that didn\'t save names each tool that didn\'t change, and the rows show how they\'re set now', async () => {
    fake.tools.mockResolvedValue(tools())
    fake.confirmTools.mockRejectedValue(new AgentError('invalid', 'confirmed_cap'))
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for all reads', 'Block')
    expect(fake.toast).toHaveBeenCalledWith("These didn't change: Read tickets and Get a customer. The page shows how they're set now.", { icon: 'info', tier: 'error' })
    expect(levelSwitch('Permission for all reads')!.getAttribute('data-level')).toBe('allow')
  })

  test('a partial change (the hub took some) names only the tools that didn\'t change', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'list_tickets' ? { ...t, mode: 'off' as const } : t))))
    await setLevel('Permission for all reads', 'Block')
    expect(fake.toast).toHaveBeenCalledWith("Get a customer didn't change. The page shows how it's set now.", { icon: 'info', tier: 'error' })
  })

  test('saved, then the read-back fails: the toast says it saved, never that it didn\'t change, and Retry shows above the rows', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for all reads', 'Block')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.toast).toHaveBeenCalledWith(
      "2 actions are blocked. The page couldn't read the levels again.", { icon: 'info', tier: 'error' })
    expect(warn).toHaveBeenCalledWith("Inhouse: the tools' levels could not be read again.", expect.any(AgentError))
    expect(host.querySelector('[data-levels-unread]')?.textContent).toContain("The levels couldn't be read again")
    warn.mockRestore()
  })

  test('the save and the read-back both fail: the toast says the change may not have saved, and both errors are logged', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.confirmTools.mockRejectedValue(new AgentError('offline', 'x'))
    fake.tools.mockRejectedValue(new AgentError('offline', 'y'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for all reads', 'Block')
    expect(fake.toast).toHaveBeenCalledWith(
      "The change may not have been saved, and the page couldn't read the levels again.", { icon: 'info', tier: 'error' })
    expect([levelSwitch('Permission for all reads')!.getAttribute('data-level'), button('Retry') !== undefined]).toEqual(['allow', true])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  test('while the login is lost the rows say what they wait for and nothing can be set', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'sign_in_again' })
    await openTab('Permissions')
    expect(permRow('list_tickets')!.textContent).toContain('Waiting for a sign-in')
    expect(switches()).toEqual([])
  })

  test('a tool a reviewed manifest classes destructive says it can delete things; no other row does', async () => {
    fake.tools.mockResolvedValue({ ...snapshot([tool('purge_tickets', { mode: 'off', class: 'destructive' }), tool('send_reply', { mode: 'ask', class: 'send' })]), manifest: true })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(permRow('purge_tickets')!.querySelector('[data-destructive]')!.textContent).toBe('Can delete things')
    expect(host.querySelectorAll('[data-destructive]')).toHaveLength(1)
  })

  test('a Member reads the tools and their levels (route 168) but not the connection, and gets no menu', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    expect(fake.tools).toHaveBeenCalledWith('mcp:kestreldesk', { stored: true, brief: true })
    expect(fake.read).not.toHaveBeenCalled()
    await openTab('Permissions')
    expect(host.textContent).toContain('An admin chooses these. Ask an admin to change one.')
    expect(switches()).toEqual([])
    expect(permRow('send_reply')!.getAttribute('data-level')).toBe('approve')
    expect(permRow('send_reply')!.textContent).toContain('Ask first')
    expect(group('write')!.textContent).toContain('Mixed')
    expect(fake.confirmTools).not.toHaveBeenCalled()
  })
})

describe('an Admin and the connect dialog', () => {
  test('has Pause access and Disconnect on a connected tool, and a live tool offers Ask about', async () => {
    await show({ state: 'live' })
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    expect(button('Ask')!.getAttribute('aria-label')).toBe('Ask about Kestrel Desk')
    await press('Ask')
    expect(fake.newChat).toHaveBeenCalledWith('In Kestrel Desk, ')
  })
  test('Pause access says "paused" only once the switch is saved (U-17): a refused save shows no success toast', async () => {
    await show({ state: 'live' })
    fake.setToolPaused.mockRejectedValueOnce(new AgentError('offline', 'x'))
    await press('Pause access')
    await act(async () => { await Promise.resolve() })
    expect(fake.toast).not.toHaveBeenCalled()
    fake.setToolPaused.mockResolvedValueOnce(undefined)
    await press('Pause access')
    await act(async () => { await Promise.resolve() })
    expect(fake.toast).toHaveBeenCalledWith(expect.stringMatching(/^Paused\./), expect.anything())
  })
  test('Pause access and Disconnect say what is on their way until it settles, and neither can be pressed again meanwhile', async () => {
    await show({ state: 'live' })
    let settle!: () => void
    fake.setToolPaused.mockReturnValueOnce(new Promise<void>(r => { settle = r }))
    await press('Pause access')
    expect(button('Pausing')?.disabled).toBe(true)
    expect(button('Disconnect')?.disabled).toBe(true)
    await act(async () => { settle() }); await flush()
    expect(button('Pause access')?.disabled).toBe(false)
    expect(fake.setToolPaused).toHaveBeenCalledTimes(1)
    fake.toast.mockReset()

    let fail!: (e: unknown) => void
    fake.disconnectTool.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await press('Disconnect')
    const confirm = [...document.body.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find(b => b.textContent === 'Disconnect') as HTMLButtonElement
    await act(async () => { confirm.click() }); await flush()
    expect(button('Disconnecting')?.disabled).toBe(true)
    expect(button('Pause access')?.disabled).toBe(true)
    // A refusal is told by the agent's own notice (client.test.ts holds one for every code): the page only comes back.
    await act(async () => { fail(new AgentError('unavailable', 'x')) }); await flush()
    expect(button('Disconnect')?.disabled).toBe(false)
    expect(fake.disconnectTool).toHaveBeenCalledTimes(1)
    expect(fake.toast).not.toHaveBeenCalled()
  })
  test('a tool that needs nothing says nothing: connected, no notice', async () => {
    await show({ state: 'live' })
    expect(noticeBox()).toBeNull()
    expect(host.querySelector('[data-tool-setup]')).toBeNull()
  })
})

describe('switching to another tool (review round 1)', () => {
  test('nothing of the first tool shows under the second when the second one\'s read fails', async () => {
    await show({ state: 'live' })
    expect(text()).toContain('mcp.kestreldesk.com')
    fake.read.mockRejectedValue(new AgentError('unavailable', 'x'))
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    expect(host.querySelector('h1')?.textContent).toBe('Tool B')
    expect(text()).not.toContain('mcp.kestreldesk.com')
  })
  test('a late answer for the first tool is not shown under the second', async () => {
    let late!: (c: ConnectionDetail) => void
    fake.read.mockReturnValueOnce(new Promise<ConnectionDetail>(r => { late = r }))
    await show({ state: 'live' })
    fake.read.mockResolvedValue(detailOf({ id: 'mcp:toolb', slug: 'toolb', name: 'Tool B', destinations: { ...SIGNIN, mcp: 'https://mcp.toolb.example/mcp' } }))
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    await act(async () => late(detailOf())); await flush()
    expect(text()).toContain('mcp.toolb.example')
    expect(text()).not.toContain('mcp.kestreldesk.com')
  })
  test('a connection read whose id is not this tool\'s is not used', async () => {
    fake.read.mockResolvedValue(detailOf()) // answers the first tool's connection for any id
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    expect(text()).not.toContain('mcp.kestreldesk.com')
  })
})

describe('who approves its changes (Stage 2 S-40)', () => {
  const row = () => host.querySelector('[data-members-approve]')
  const sw = () => row()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const flip = async () => { await act(async () => { sw()!.click() }); await flush() }
  // Access is on the Permissions tab.
  const showLive = async () => { await show({ state: 'live' }); await openTab('Permissions') }

  test('an Admin marks it with one switch: the brand setting, this tool\'s id; on, a click takes the mark off', async () => {
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    expect(row()!.textContent).toContain('Members can use changes')
    expect(row()!.textContent).toContain("Off. An admin approves every change a member asks for. Turn it on when members work in Kestrel Desk too.")
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setSetting).toHaveBeenCalledWith('t:mcp_member_approve', 'mcp:kestreldesk')
    expect(fake.toast).toHaveBeenCalledWith('Members can use changes in Kestrel Desk.')
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    expect(row()!.textContent).toContain("On. A member's change works as an admin's does: Always allow runs it, and Ask first shows them the approval.")
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', null)
  })

  test('with other tools in the set, turning it on adds this one and turning it off takes out only this one', async () => {
    fake.settings = { 't:mcp_member_approve': 'mcp:larkdesk' }
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', 'mcp:larkdesk\nmcp:kestreldesk')
    fake.settings = { 't:mcp_member_approve': 'mcp:larkdesk\nmcp:kestreldesk\nmcp:owldesk' }
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', 'mcp:larkdesk\nmcp:owldesk')
  })

  test('a Member reads where it stands in plain words, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await showLive()
    expect(sw()).toBeNull()
    expect(row()!.textContent).toBe('Members can use changesOff. An admin approves every change you ask for.Off')
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await showLive()
    expect(row()!.textContent).toBe("Members can use changesOn. Your changes work as an admin's do.On")
    // A forged value reads as no mark.
    fake.settings = { 't:mcp_member_approve': 'kestreldesk' }
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
  })

  test('a tool not connected yet has no row', async () => {
    await show({ state: 'waiting_signin' })
    expect(row()).toBeNull()
  })
})

describe('the connection\'s lines', () => {
  const row = (label: string) => [...host.querySelectorAll('dt')].find(d => d.textContent === label)?.nextElementSibling?.textContent
  test('signed in from the review on, as the setup card says; not before', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'needs_review', signedInAt: { iso: new Date().toISOString(), ms: Date.now() } }))
    await show({ state: 'needs_review' })
    expect(text()).toContain('Kestrel Desk is signed in')
    expect(row('Since')).toBeDefined()
    fake.read.mockResolvedValue(detailOf({ state: 'waiting_signin' }))
    await show({ state: 'waiting_signin' })
    expect(row('Since')).toBeUndefined()
    fake.read.mockResolvedValue(detailOf({ state: 'needs_review', path: 'key' }))
    await show({ state: 'needs_review', path: 'key' })
    expect(row('API key')).toBe("Saved. It can't be viewed.")
  })
  test('a first connect in review says its reads will be allowed', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { mode: 'new', confirmedHash: null })]))
    await show({ state: 'needs_review' })
    expect(text()).toContain('Its reads are then allowed')
  })
  test('a review after a tool was confirmed does not say its reads will be allowed', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await show({ state: 'needs_review' })
    expect(text()).toContain('Kestrel Desk is signed in')
    expect(text()).not.toContain('Its reads are then allowed')
  })
  test('who uses it: everyone for a team tool, only you for a personal one', async () => {
    await show({ state: 'live' })
    expect(row('Used by')).toBe('Whole team')
    await show({ state: 'live', personal: true })
    expect(row('Used by')).toBe('Only you')
    expect(host.querySelector('[data-connection-note]')!.textContent).toContain('your team can see them')
  })
})

describe('trust with other tools\' data (route 164)', () => {
  const box = () => host.querySelector('[data-tool-trust]')
  const sw = () => box()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const flip = async () => { await act(async () => { sw()!.click() }); await flush() }

  /** Access is on the Permissions tab. */
  const showTrust = async (c: Parameters<typeof detailFor>[0]) => { await show(c); await openTab('Permissions') }

  test('an Admin trusts it only after saying what it means, at the revision read, then reads it again', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: false }))
    fake.setTrusted.mockResolvedValue({ trusted: true, rev: 4 })
    await showTrust({ state: 'live' })
    expect(box()!.getAttribute('data-tool-trust')).toBe('untrusted')
    expect(box()!.textContent).toContain("Off. Inhouse uses what Kestrel Desk gives it, but never sends it what it reads in your other tools. Its scripts can't read from it.")
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setTrusted).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Trust Kestrel Desk?')
    // Trusting opens it to the agent's scripts too: the question says so.
    expect(document.body.textContent).toContain('Its scripts can read from Kestrel Desk too.')
    await inWindow('Cancel')
    expect(fake.setTrusted).not.toHaveBeenCalled()
    await flip()
    const reads = fake.read.mock.calls.length
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 4, trusted: true }))
    await inWindow('Trust it')
    expect(fake.setTrusted).toHaveBeenCalledWith('mcp:kestreldesk', { trusted: true, ifRev: 3 })
    expect(fake.toast).toHaveBeenCalledWith("Kestrel Desk can get your other tools' data.")
    // The Tools list holds each tool's trust too: it is read again.
    expect(fake.retry).toHaveBeenCalledWith('tools')
    expect(fake.read.mock.calls.length).toBeGreaterThan(reads)
    expect(box()!.getAttribute('data-tool-trust')).toBe('trusted')
    // Off goes without a question, at the new revision.
    fake.setTrusted.mockResolvedValue({ trusted: false, rev: 5 })
    await flip()
    expect(fake.setTrusted).toHaveBeenLastCalledWith('mcp:kestreldesk', { trusted: false, ifRev: 4 })
  })
  test('a level saved first moves the revision: the trust then saves once, at the new one, with no false conflict', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 1, trusted: false }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { title: 'Read tickets' })]))
    fake.setTrusted.mockResolvedValue({ trusted: true, rev: 3 })
    await showTrust({ state: 'live' })
    // Route 169 moves the connection to revision 2; the page reads the connection again.
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 2, trusted: false }))
    await setLevel('Permission for Read tickets', 'Ask first')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', expect.objectContaining({ ifRev: 1 }))
    await flip()
    await inWindow('Trust it')
    expect(fake.setTrusted.mock.calls).toEqual([['mcp:kestreldesk', { trusted: true, ifRev: 2 }]])
    expect(fake.toast).not.toHaveBeenCalledWith('Someone changed this connector meanwhile. The page shows how it is now.', expect.anything())
  })
  test('a question left open on one tool never opens on the next one the page shows', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: false }))
    await showTrust({ state: 'live' })
    await flip()
    expect(document.body.textContent).toContain('Trust Kestrel Desk?')
    fake.read.mockResolvedValue(detailOf({ id: 'mcp:toolb', slug: 'toolb', name: 'Tool B', state: 'live', rev: 7, trusted: false }))
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    expect(host.querySelector('h1')?.textContent).toBe('Tool B')
    expect(document.body.textContent).not.toMatch(/Trust (Kestrel Desk|Tool B)\?/)
    expect(fake.setTrusted).not.toHaveBeenCalled()
  })
  test('a stale save says someone changed it, and the row shows the hub\'s word', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: true }))
    fake.setTrusted.mockRejectedValue(new AgentError('conflict', 'stale'))
    await showTrust({ state: 'live' })
    await flip()
    expect(fake.toast).toHaveBeenCalledWith('Someone changed this connector meanwhile. The page shows how it is now.', { icon: 'info', tier: 'error' })
    expect(box()!.getAttribute('data-tool-trust')).toBe('trusted')
  })
  test('a Member reads where it stands, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await showTrust({ state: 'live', trusted: true })
    expect(sw()).toBeNull()
    expect(box()!.textContent).toContain("Inhouse may send what it reads elsewhere, such as a customer's email or an order number, to Kestrel Desk. Its scripts can read from it too.")
  })
  test('a tool not connected yet has no row', async () => {
    await show({ state: 'waiting_signin' })
    expect(box()).toBeNull()
  })
})

describe('its mark', () => {
  test('a known vendor address shows its logo, an unknown one the initials', async () => {
    await show({ state: 'live', path: 'none', logo: 'slack' }, { name: 'Slack workspace' })
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/logos/slack.svg')
    expect(text()).not.toContain('SW')
    await show({ state: 'live', path: 'none' }, { name: 'Larkdesk' })
    expect(host.querySelector('img')).toBeNull()
    expect(text()).toContain('LA')
  })
})
