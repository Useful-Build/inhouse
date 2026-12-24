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
// The Permissions tab (each tool at Always allow, Needs approval or Blocked; decision 0033's modes):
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
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'

type Can = { editTechnical: boolean; editBrandSettings: boolean }
const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), setTrusted: vi.fn(), startSignIn: vi.fn(), update: vi.fn(), check: vi.fn(), giveCredential: vi.fn(), leave: vi.fn(), retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
  go: vi.fn(), newChat: vi.fn(), toast: vi.fn(), setSetting: vi.fn(),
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
vi.mock('../../../state/store', () => {
  const state = {
    go: fake.go, newChat: fake.newChat, showToast: fake.toast, clearToast: vi.fn(), phone: false,
    toolTab: null as 'permissions' | null, patch: (p: { toolTab?: 'permissions' | null }) => { Object.assign(state, p) },
  }
  fake.ui = state
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { McpToolPage } = await import('./McpToolPage')
const { LEVELS } = await import('./levels')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ADMIN: Can = { editTechnical: true, editBrandSettings: true }
const MEMBER: Can = { editTechnical: false, editBrandSettings: false }
const hash = (n: number): string => n.toString(16).padStart(64, '0')
const SIGNIN = { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://auth.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null }
const NOW = Date.now()
const list = { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }
const detailOf = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestrel Desk', about: 'Helpdesk tickets and customers', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null,
  destinations: SIGNIN, era: null, settings: {}, trusted: false, paused: false, state: 'waiting_signin', list: null, ...o,
})
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'read', confirmedHash: hash(name.length), hidden: null, readOnlyHint: true, class: 'read', start: 'read', ...o,
})
const snapshot = (tools: ConnectionTool[]): ConnectionToolsAnswer => ({ generation: 1, rev: 1, list, manifest: false, tools })

/** What route C says of the connection: the page's status and notice follow it. */
const detailFor = (c: Partial<NonNullable<ToolDetail['connection']>>, name = 'Kestrel Desk', about = 'Helpdesk tickets and customers'): { detail: ToolDetail; connection: NonNullable<ToolDetail['connection']> } => {
  const connection = { id: 'mcp:kestreldesk' as `mcp:${string}`, state: 'waiting_signin' as const, path: 'signin' as const, trusted: false, changed: 0, ...c }
  return { detail: { name, desc: about, ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: connection.id, connection }, connection }
}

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
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const show = async (c: Parameters<typeof detailFor>[0], opts: { name?: string; key?: string } = {}) => {
  const { detail, connection } = detailFor(c, opts.name)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: opts.key ?? connection.id, detail, connection }))))
  await flush()
}
/** Renders another tool's page into the same root, as a click on a link to it does (the route keeps the page, the props change). */
const showTool = async (id: `mcp:${string}`, name: string, c: Parameters<typeof detailFor>[0] = {}) => {
  const { detail, connection } = detailFor({ id, ...c }, name)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: id, detail, connection }))))
  await flush()
}
const text = () => host.textContent ?? ''
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find(b => (typeof name === 'string' ? label(b) === name : name.test(label(b))))
const press = async (name: string | RegExp) => {
  const b = button(name)
  if (!b) throw new Error(`no button ${String(name)}: ${[...host.querySelectorAll('button')].map(label).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}
const status = () => host.querySelector('[data-tool-status]')?.textContent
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
  test('on a live tool sees "Connected" and no notice; the changed tools are said once', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    expect(status()).toBe('Connected')
    expect(noticeBox()).toBeNull()
    await show({ state: 'live', changed: 1 })
    expect(status()).toBe('Connected')
    expect(noticeBox()!.textContent).toContain('One tool is waiting for a check')
    expect(noticeBox()!.textContent).toContain('Ask an admin to review it.')
  })
})

describe('an Admin', () => {
  test('gets the connect dialog: sent to it at this connection to finish, to review, to sign in again, for a new key and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_key', path: 'key' }, 'Continue connecting'], [{ state: 'needs_review' }, 'Finish connecting'],
      [{ state: 'sign_in_again' }, 'Sign in again'], [{ state: 'needs_key', path: 'key' }, 'Add a new key'], [{ state: 'live', changed: 2 }, 'Review the change'],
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
  test('a connect left before its sign-in is one slim line, not the card: Sign in goes to the tool\'s sign-in, and its return opens the connect dialog', async () => {
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show({ state: 'waiting_signin' })
    const line = host.querySelector('[data-tool-setup="signin"]')!
    expect(line.textContent).toContain('Sign-in not finished. Kestrel Desk connects as soon as someone signs in.')
    expect(host.querySelectorAll('[data-tool-setup]')).toHaveLength(1)
    expect(button('Continue connecting')).toBeUndefined()
    await press('Sign in to Kestrel Desk')
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-dialog')).toBe('kestreldesk')
    // A connect that failed, or one waiting for a key, keeps its card with Continue connecting.
    await show({ state: 'waiting_key', path: 'key' })
    expect(host.querySelector('[data-tool-setup="signin"]')).toBeNull()
    expect(button('Continue connecting')).toBeDefined()
  })
  test('a sign-in that also goes to another host opens the connect dialog, which names it, from Sign in again and Sign in to alike', async () => {
    const destinations = { ...SIGNIN, token: 'https://tokens.example.net/token' }
    for (const [state, action] of [['waiting_signin', 'Sign in to Kestrel Desk'], ['sign_in_again', 'Sign in again']] as const) {
      fake.go.mockClear()
      fake.read.mockResolvedValue(detailOf({ state, destinations }))
      await show({ state })
      await press(action)
      expect(fake.go, action).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    }
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.toast).not.toHaveBeenCalled()
  })
  test('a sign-in its login server refuses for want of a registered app opens the connect dialog at its app card, not a toast; any other failure is a toast', async () => {
    const { takeNeedsApp } = await import('../connect/pending')
    fake.startSignIn.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'no_client' }))
    await show({ state: 'waiting_signin' })
    await press('Sign in to Kestrel Desk')
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    expect(fake.toast).not.toHaveBeenCalled()
    expect(fake.leave).not.toHaveBeenCalled()
    expect(takeNeedsApp('kestreldesk')).toBe(true)
    // The control: a refusal the dialog can't fix stays a toast on this page, and marks nothing for the dialog.
    fake.go.mockReset()
    fake.startSignIn.mockRejectedValue(new AgentError('unavailable', 'x'))
    await press('Sign in to Kestrel Desk')
    expect(fake.go).not.toHaveBeenCalled()
    expect(fake.toast).toHaveBeenCalledWith("We couldn't start the sign-in. Try again.", { icon: 'info', tier: 'error' })
    expect(takeNeedsApp('kestreldesk')).toBe(false)
  })
  test('reads the connection, and has Pause access and Disconnect on a connected tool', async () => {
    await show({ state: 'live' })
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    expect(text()).toContain('Signed in at auth.kestreldesk.com')
  })
})

/** Opens a tab: Radix switches on the primary button's mousedown. */
const openTab = async (name: string) => {
  const t = [...host.querySelectorAll('[role="tab"]')].find(x => x.textContent === name)
  if (!t) throw new Error(`no tab ${name}`)
  await act(async () => { t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })) })
  await flush()
}
const permRow = (name: string) => host.querySelector(`[data-permission="${name}"]`)
const group = (kind: string) => host.querySelector(`[data-permission-group="${kind}"]`)
const triggers = () => [...host.querySelectorAll<HTMLButtonElement>('[aria-haspopup="menu"]')]
const trigger = (label: string) => triggers().find(b => b.getAttribute('aria-label')?.startsWith(`${label}: `))
/** Opens a level's menu from the keyboard (Radix opens on Enter) and picks a level in it; the menu is outside the page. */
const setLevel = async (label: string, level: string) => {
  const b = trigger(label)
  if (!b) throw new Error(`no menu ${label}: ${triggers().map(x => x.getAttribute('aria-label')).join(' | ')}`)
  await act(async () => { b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  await flush()
  const items = [...document.body.querySelectorAll('[role="menuitemradio"]')]
  const name = (i: Element) => i.querySelector('span.block')?.textContent
  expect(items.map(name)).toEqual(['Always allow', 'Needs approval', 'Blocked'])
  // Radix's radio group marks the level that holds (none for Mixed), matching the trigger.
  const holds = b.getAttribute('data-level')
  expect(items.filter(i => i.getAttribute('aria-checked') === 'true').map(name)).toEqual(LEVELS.filter(l => l.level === holds).map(l => l.label))
  const item = items.find(i => name(i) === level)
  if (!item) throw new Error(`no level ${level}`)
  await act(async () => { (item as HTMLElement).click() })
  await flush()
}
/** A button in the question's own window, outside the page. */
const inWindow = async (name: string) => {
  const b = [...document.body.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}`)
  await act(async () => { b.click() })
  await flush()
}

describe('the tabs', () => {
  test('a tool that has worked opens on Overview (the connection, Pause and Disconnect); Permissions holds the tools and Approvals', async () => {
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[role="tab"]')].map(t => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['Overview', 'true'], ['Permissions', 'false']])
    expect(button('Pause access')).toBeDefined()
    expect(host.querySelector('[data-permissions]')).toBeNull()
    await openTab('Permissions')
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
    expect(host.querySelector('[data-members-approve]')).not.toBeNull()
    expect(button('Pause access')).toBeUndefined()
  })
  test('sent from Connected\'s Review each tool, it opens on Permissions once; the next visit opens on Overview', async () => {
    fake.ui!.toolTab = 'permissions'
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[role="tab"]')].map(t => [t.textContent, t.getAttribute('aria-selected')])).toEqual([['Overview', 'false'], ['Permissions', 'true']])
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
    expect(fake.ui!.toolTab).toBeNull()
    await act(async () => root.render(null))
    await show({ state: 'live' })
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Overview')
  })
  test('a tool still being set up has no tabs: its Overview is the page', async () => {
    await show({ state: 'needs_review' })
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    expect(button('Disconnect')).toBeDefined()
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
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load its tools. Try again in a moment.")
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
    expect(host.querySelector('[data-not-stored]')?.textContent).toBe("47 more tools aren't shown. One connection holds up to 500 tools, fewer when their descriptions and inputs are long.")
  })
  test('groups the tools by class, each row with its level; the changed one shows Hidden; a tool we can\'t use is apart and closed, with its reason', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live', changed: 1 })
    await openTab('Permissions')
    // A list that fits says nothing about tools left unshown.
    expect(host.querySelector('[data-not-stored]')).toBeNull()
    expect([...group('read')!.querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['get_customer', 'allow'], ['list_tickets', 'allow']])
    expect([...group('write')!.querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['close_ticket', 'blocked'], ['merge_ticket', null], ['send_reply', 'approve']])
    expect(group('read')!.querySelector('h2')!.textContent).toBe('Read-only tools ·\u00a02')
    expect(group('write')!.querySelector('h2')!.textContent).toBe('Write/delete tools ·\u00a03')
    expect(permRow('merge_ticket')!.textContent).toContain('Hidden until Inhouse reads the tools again')
    expect(trigger('Permission for Merge ticket')).toBeUndefined()
    // The group headers: one level, or Mixed.
    expect(trigger('Permission for every read-only tool')!.getAttribute('data-level')).toBe('allow')
    expect(trigger('Permission for every write/delete tool')!.getAttribute('data-level')).toBe('mixed')
    expect(trigger('Permission for every write/delete tool')!.textContent).toContain('Mixed')
    expect(permRow('export_all')).toBeNull()
    expect(group('not-used')!.textContent).toContain('Not used ·\u00a01')
    await act(async () => { group('not-used')!.querySelector('button')!.click() })
    expect(permRow('export_all')!.textContent).toContain("We can't use this tool as it's written.")
    expect(permRow('export_all')!.querySelector('[aria-haspopup="menu"]')).toBeNull()
  })

  test('the chevron opens what the agent reads: the description in full and what the tool can be given', async () => {
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { description: 'Lists tickets by status.', inputSchema: { type: 'object', properties: { status: { type: 'string' } } } })]))
    await show({ state: 'live' })
    await openTab('Permissions')
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Show what the agent reads for List tickets"]')!.click() })
    const detail = permRow('list_tickets')!.querySelector('[data-permission-detail]')!
    expect(detail.textContent).toContain('Lists tickets by status.')
    expect(detail.textContent).toContain('"status"')
  })

  test('an Admin sets one tool from its row: one confirm at the hash, generation and revision read, then the tools are read again', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'list_tickets' ? { ...t, mode: 'ask' as const } : t))))
    await setLevel('Permission for Read tickets', 'Needs approval')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'list_tickets', defHash: hash(12), mode: 'ask' }] })
    // One save, one read of the tools (as stored, the save just wrote them), and the connection read again for its revision.
    expect([fake.tools.mock.calls.length, fake.tools.mock.calls[1], fake.read.mock.calls.length]).toEqual([2, ['mcp:kestreldesk', { stored: true, brief: true }], 2])
    expect(fake.toast).toHaveBeenCalledWith('Read tickets needs approval. Your Inhouse agent asks before each use.')
    expect(permRow('list_tickets')!.getAttribute('data-level')).toBe('approve')
    expect(trigger('Permission for every read-only tool')!.getAttribute('data-level')).toBe('mixed')
  })

  test('Always allow on a write asks first and says what it means; Cancel saves nothing, the answer saves it as a write', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for Reply to a ticket', 'Always allow')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Always allow Reply to a ticket?')
    expect(document.body.textContent).toContain('without asking first. Each use goes out at once')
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
    await setLevel('Permission for every write/delete tool', 'Needs approval')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'close_ticket', defHash: hash(78), mode: 'ask' }] })
    expect(fake.toast).toHaveBeenCalledWith('Close a ticket needs approval. Your Inhouse agent asks before each use.')
    expect(trigger('Permission for every write/delete tool')!.getAttribute('data-level')).toBe('approve')
  })

  test('a group past 6 rows shows its first 5 until Show all; its menu and its Mixed count the rows it hides, and Show fewer folds them again', async () => {
    // Eight writes: the last by title is blocked, the rest need approval, so only a hidden row makes the group Mixed.
    const writes = Array.from({ length: 8 }, (_, i) => tool(`w_${i}`, { mode: i === 7 ? 'off' : 'ask', readOnlyHint: false, class: 'write', title: `Write ${i}`, defHash: hash(90 + i), confirmedHash: hash(90 + i) }))
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { title: 'Read tickets' }), ...writes]))
    await show({ state: 'live' })
    await openTab('Permissions')
    const shown = () => [...group('write')!.querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))
    expect(shown()).toEqual(['w_0', 'w_1', 'w_2', 'w_3', 'w_4'])
    expect(trigger('Permission for every write/delete tool')!.getAttribute('data-level')).toBe('mixed')
    // A group that fits (one row here) has no control.
    expect(group('read')!.querySelector('[aria-controls]:not([aria-haspopup])')).toBeNull()
    const more = [...group('write')!.querySelectorAll('button')].find(b => b.textContent === 'Show all 8')!
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await act(async () => { more.click() })
    expect(shown()).toEqual(['w_0', 'w_1', 'w_2', 'w_3', 'w_4', 'w_5', 'w_6', 'w_7'])
    expect(more.textContent).toBe('Show fewer')
    expect(more.getAttribute('aria-expanded')).toBe('true')
    await act(async () => { more.click() })
    expect(shown()).toHaveLength(5)
    // The menu sets the hidden row too: the one blocked write is sent though it isn't shown.
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets', { title: 'Read tickets' }), ...writes.map(w => ({ ...w, mode: 'ask' as const }))]))
    await setLevel('Permission for every write/delete tool', 'Needs approval')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'w_7', defHash: hash(97), mode: 'ask' }] })
    expect(trigger('Permission for every write/delete tool')!.getAttribute('data-level')).toBe('approve')
  })

  test('a group set to Always allow asks once for its writes, then sends them all', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for every write/delete tool', 'Always allow')
    expect(document.body.textContent).toContain('Always allow 2 tools?')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'send_reply' || t.name === 'close_ticket' ? { ...t, mode: 'write' as const } : t))))
    await inWindow('Always allow')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [
      { name: 'close_ticket', defHash: hash(78), mode: 'write' }, { name: 'send_reply', defHash: hash(77), mode: 'write' },
    ] })
    expect(fake.toast).toHaveBeenCalledWith('2 tools are always allowed. Your Inhouse agent uses them without asking.')
  })

  test('a change that didn\'t save names each tool that didn\'t change, and the rows show how they\'re set now', async () => {
    fake.tools.mockResolvedValue(tools())
    fake.confirmTools.mockRejectedValue(new AgentError('invalid', 'confirmed_cap'))
    await show({ state: 'live' })
    await openTab('Permissions')
    await setLevel('Permission for every read-only tool', 'Blocked')
    expect(fake.toast).toHaveBeenCalledWith("These didn't change: Get a customer and Read tickets. The page shows how they're set now.", { icon: 'info', tier: 'error' })
    expect(trigger('Permission for every read-only tool')!.getAttribute('data-level')).toBe('allow')
  })

  test('a partial change (the hub took some) names only the tools that didn\'t change', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockResolvedValue(snapshot(tools().tools.map(t => (t.name === 'list_tickets' ? { ...t, mode: 'off' as const } : t))))
    await setLevel('Permission for every read-only tool', 'Blocked')
    expect(fake.toast).toHaveBeenCalledWith("Get a customer didn't change. The page shows how it's set now.", { icon: 'info', tier: 'error' })
  })

  test('saved, then the read-back fails: the toast says it saved, never that it didn\'t change, and Retry shows above the rows', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    await openTab('Permissions')
    fake.tools.mockRejectedValue(new AgentError('unavailable', 'x'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await setLevel('Permission for every read-only tool', 'Blocked')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.toast).toHaveBeenCalledWith(
      "2 tools are blocked. Your Inhouse agent won't use them. The page couldn't read the levels again.", { icon: 'info', tier: 'error' })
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
    await setLevel('Permission for every read-only tool', 'Blocked')
    expect(fake.toast).toHaveBeenCalledWith(
      "The change may not have been saved, and the page couldn't read the levels again.", { icon: 'info', tier: 'error' })
    expect([trigger('Permission for every read-only tool')!.getAttribute('data-level'), button('Retry') !== undefined]).toEqual(['allow', true])
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })

  test('while the login is lost the rows say what they wait for and nothing can be set', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'sign_in_again' })
    await openTab('Permissions')
    expect(permRow('list_tickets')!.textContent).toContain('Waiting for a sign-in')
    expect(triggers()).toEqual([])
  })

  test('a tool a reviewed manifest classes destructive says it can delete things; no other row does', async () => {
    fake.tools.mockResolvedValue({ ...snapshot([tool('purge_tickets', { mode: 'off', class: 'destructive' }), tool('send_reply', { mode: 'ask', class: 'send' })]), manifest: true })
    await show({ state: 'live' })
    await openTab('Permissions')
    expect(permRow('purge_tickets')!.querySelector('[data-destructive]')!.textContent).toBe('This tool can delete things.')
    expect(host.querySelectorAll('[data-destructive]')).toHaveLength(1)
  })

  test('a Member reads the tools and their levels (route 168) but not the connection, and gets no menu', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    expect(fake.tools).toHaveBeenCalledWith('mcp:kestreldesk', { stored: true, brief: true })
    expect(fake.read).not.toHaveBeenCalled()
    await openTab('Permissions')
    expect(host.textContent).toContain('An admin chooses when your Inhouse agent can use each tool in Kestrel Desk.')
    expect(triggers()).toEqual([])
    expect(permRow('send_reply')!.getAttribute('data-level')).toBe('approve')
    expect(permRow('send_reply')!.textContent).toContain('Needs approval')
    expect(group('write')!.textContent).toContain('Mixed')
    expect(fake.confirmTools).not.toHaveBeenCalled()
  })
})

describe('an Admin and the connect dialog', () => {
  test('is sent to the dialog at this connection: to finish, to review, to sign in again and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_key', path: 'key' }, 'Continue connecting'], [{ state: 'needs_review' }, 'Finish connecting'],
      [{ state: 'sign_in_again' }, 'Sign in again'], [{ state: 'needs_key', path: 'key' }, 'Add a new key'], [{ state: 'live', changed: 2 }, 'Review the change'],
    ]
    for (const [c, action] of cases) {
      fake.go.mockReset()
      await show(c)
      await press(action)
      expect(fake.go, action).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    }
  })
  test('has Pause access and Disconnect on a connected tool, and a live tool offers Ask about', async () => {
    await show({ state: 'live' })
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    await press(/^Ask about/)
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
    expect(fake.toast).toHaveBeenCalledWith(expect.stringMatching(/^Access paused/), expect.anything())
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
    expect(text()).toContain('auth.kestreldesk.com')
    fake.read.mockRejectedValue(new AgentError('unavailable', 'x'))
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    expect(host.querySelector('h1')?.textContent).toBe('Tool B')
    expect(text()).not.toContain('auth.kestreldesk.com')
  })
  test('a late answer for the first tool is not shown under the second', async () => {
    let late!: (c: ConnectionDetail) => void
    fake.read.mockReturnValueOnce(new Promise<ConnectionDetail>(r => { late = r }))
    await show({ state: 'live' })
    fake.read.mockResolvedValue(detailOf({ id: 'mcp:toolb', slug: 'toolb', name: 'Tool B', destinations: { ...SIGNIN, authorize: 'https://auth.toolb.example/authorize' } }))
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    await act(async () => late(detailOf())); await flush()
    expect(text()).toContain('auth.toolb.example')
    expect(text()).not.toContain('auth.kestreldesk.com')
  })
  test('a connection read whose id is not this tool\'s is not used', async () => {
    fake.read.mockResolvedValue(detailOf()) // answers the first tool's connection for any id
    await showTool('mcp:toolb', 'Tool B', { state: 'live' })
    expect(text()).not.toContain('auth.kestreldesk.com')
  })
})

describe('long names and hosts at a phone\'s width (review round 1)', () => {
  const LONG = 'A name of forty characters, near the end'.slice(0, 40)
  const wraps = (b: HTMLButtonElement | undefined) => {
    expect(b, 'the button is there').toBeDefined()
    const c = b!.className.split(/\s+/)
    for (const want of ['whitespace-normal', 'h-auto', 'max-w-full', 'text-left', 'wrap-anywhere']) expect(c, want).toContain(want)
    expect(c).not.toContain('whitespace-nowrap')
  }
  test('the Ask about button wraps instead of running past the screen', async () => {
    // Ask about is a brand person's.
    await show({ state: 'live' }, { name: LONG })
    wraps(button(/^Ask about/))
  })
})

describe('who approves its changes (Stage 2 S-40)', () => {
  const row = () => host.querySelector('[data-members-approve]')
  const sw = () => row()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const flip = async () => { await act(async () => { sw()!.click() }); await flush() }
  // Approvals is on the Permissions tab.
  const showLive = async () => { await show({ state: 'live' }); await openTab('Permissions') }

  test('an Admin marks it with one switch: the brand setting, this tool\'s id; on, a click takes the mark off', async () => {
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    expect(row()!.textContent).toContain('Members can use changes')
    expect(row()!.textContent).toContain("Off: an admin approves every change a member asks for in Kestrel Desk. Turn it on when members who aren't admins work in Kestrel Desk too.")
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setSetting).toHaveBeenCalledWith('t:mcp_member_approve', 'mcp:kestreldesk')
    expect(fake.toast).toHaveBeenCalledWith('Members can use changes in Kestrel Desk.')
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await showLive()
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    expect(row()!.textContent).toContain("A member's change in Kestrel Desk works as yours does: Always allow runs it, Needs approval shows them its card.")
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
    expect(row()!.textContent).toBe("An admin approves changesEach change in Kestrel Desk waits for an admin's approval.")
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await showLive()
    expect(row()!.textContent).toBe('You can use changesYour changes in Kestrel Desk work as an admin set each tool: Always allow runs them, Needs approval shows you the card first.')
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
    fake.read.mockResolvedValue(detailOf({ state: 'needs_review' }))
    await show({ state: 'needs_review' })
    expect(text()).toContain('Kestrel Desk is signed in')
    expect(row('Sign-in')).toBe('Signed in at auth.kestreldesk.com')
    fake.read.mockResolvedValue(detailOf({ state: 'waiting_signin' }))
    await show({ state: 'waiting_signin' })
    expect(row('Sign-in')).toBe('Not signed in yet')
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
    expect(row('Who uses it')).toBe('Whole team')
    await show({ state: 'live', personal: true })
    expect(row('Who uses it')).toMatch(/^Only you\. /)
  })
})

describe('trust with other tools\' data (route 164)', () => {
  const box = () => host.querySelector('[data-tool-trust]')
  const sw = () => box()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const flip = async () => { await act(async () => { sw()!.click() }); await flush() }
  const inWindow = async (name: string) => {
    const b = [...document.body.querySelectorAll('button')].find(x => x.textContent === name)
    if (!b) throw new Error(`no button ${name}`)
    await act(async () => { b.click() })
    await flush()
  }

  test('an Admin trusts it only after saying what it means, at the revision read, then reads it again', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: false }))
    fake.setTrusted.mockResolvedValue({ trusted: true, rev: 4 })
    await show({ state: 'live' })
    expect(box()!.getAttribute('data-tool-trust')).toBe('untrusted')
    expect(box()!.textContent).toContain("Your Inhouse agent won't send what it reads in your other tools to Kestrel Desk, and its scripts can't read from Kestrel Desk.")
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setTrusted).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Trust Kestrel Desk?')
    // Trusting opens it to the agent's scripts too: the question says so.
    expect(document.body.textContent).toContain('and its scripts can read from Kestrel Desk.')
    await inWindow('Cancel')
    expect(fake.setTrusted).not.toHaveBeenCalled()
    await flip()
    const reads = fake.read.mock.calls.length
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 4, trusted: true }))
    await inWindow('Trust it')
    expect(fake.setTrusted).toHaveBeenCalledWith('mcp:kestreldesk', { trusted: true, ifRev: 3 })
    expect(fake.toast).toHaveBeenCalledWith("Kestrel Desk is trusted with your other tools' data.")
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
    await show({ state: 'live' })
    await openTab('Permissions')
    // Route 169 moves the connection to revision 2; the page reads the connection again.
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 2, trusted: false }))
    await setLevel('Permission for Read tickets', 'Needs approval')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', expect.objectContaining({ ifRev: 1 }))
    await openTab('Overview')
    await flip()
    await inWindow('Trust it')
    expect(fake.setTrusted.mock.calls).toEqual([['mcp:kestreldesk', { trusted: true, ifRev: 2 }]])
    expect(fake.toast).not.toHaveBeenCalledWith('Someone changed this tool meanwhile. The page shows how it is now.', expect.anything())
  })
  test('a question left open on one tool never opens on the next one the page shows', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: false }))
    await show({ state: 'live' })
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
    await show({ state: 'live' })
    await flip()
    expect(fake.toast).toHaveBeenCalledWith('Someone changed this tool meanwhile. The page shows how it is now.', { icon: 'info', tier: 'error' })
    expect(box()!.getAttribute('data-tool-trust')).toBe('trusted')
  })
  test('a Member reads where it stands, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live', trusted: true })
    expect(sw()).toBeNull()
    expect(box()!.textContent).toContain("Your Inhouse agent may send what it reads in your other tools, such as a customer's email or an order number, to Kestrel Desk. Its scripts can read from Kestrel Desk too.")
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
