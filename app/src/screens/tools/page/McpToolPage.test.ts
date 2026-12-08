// @vitest-environment jsdom
// The page of a tool connected by address, rendered. Ways it could break, written first:
//  - a Member gets a field, a sign-in or a key button, or the page reads the connection for them;
//  - "Needs a new key", "Sign in again" and "Tools changed" show nothing, show the wrong notice, or leave the person with no next step;
//  - a connected tool with nothing wrong shows a notice;
//  - an Admin's button doesn't open the ladder at this connection, or one tool's answers show under another.
// The connected tools members may use the changes of (`t:mcp_member_approve`, a set):
//  - an Admin gets no switch, or the switch writes another key or value, drops the set's other tools, or doesn't take
//    this one out; a Member gets a switch, or no plain words for where it stands; a tool that isn't connected yet shows
//    the row.
// Each write tool's switch (Off, Ask each time, On; decision 0033):
//  - a Member gets one; an Admin's pick isn't saved through route 169 at the read generation, revision and hash, or saves
//    more than that one tool; On goes without saying what it means first; a failed save says it saved.
// The connection's own lines and its trust (route 164):
//  - a tool under review reads "Not signed in yet" beside "<name> is signed in"; a team tool says nothing of who uses it;
//  - trust isn't shown, a Member gets its switch, an Admin trusts a tool without being asked first, or a save goes at
//    another revision than the one read, or isn't read again after.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'

type Can = { editTechnical: boolean; editBrandSettings: boolean }
const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), setTrusted: vi.fn(), retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
  go: vi.fn(), newChat: vi.fn(), toast: vi.fn(), setSetting: vi.fn(),
  me: null as { name: string; can: Can; role?: string } | null,
  settings: {} as Record<string, string>,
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
    connections: { read: fake.read, tools: fake.tools, confirmTools: fake.confirmTools, setTrusted: fake.setTrusted },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../../../state/store', () => {
  const state = { go: fake.go, newChat: fake.newChat, showToast: fake.toast, clearToast: vi.fn(), phone: false }
  return { useUi: <T>(sel: (s: typeof state) => T): T => sel(state) }
})

const { McpToolPage } = await import('./McpToolPage')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ADMIN: Can = { editTechnical: true, editBrandSettings: true }
const MEMBER: Can = { editTechnical: false, editBrandSettings: false }
const hash = (n: number): string => n.toString(16).padStart(64, '0')
const SIGNIN = { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://id.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null }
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
  for (const f of [fake.read, fake.tools, fake.confirmTools, fake.setTrusted, fake.retry, fake.setToolPaused, fake.disconnectTool, fake.go, fake.newChat, fake.toast, fake.setSetting]) f.mockReset()
  fake.confirmTools.mockResolvedValue({ rev: 2 })
  fake.setSetting.mockResolvedValue(undefined)
  fake.settings = {}
  fake.details = {}
  fake.retry.mockResolvedValue(undefined)
  fake.read.mockResolvedValue(detailOf())
  fake.tools.mockResolvedValue(snapshot([]))
  fake.me = { name: 'Dana', role: 'admin', can: ADMIN }
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const show = async (c: Parameters<typeof detailFor>[0], opts: { name?: string; key?: string } = {}) => {
  const { detail, connection } = detailFor(c, opts.name)
  await act(async () => root.render(createElement(McpToolPage, { toolKey: opts.key ?? connection.id, detail, connection })))
  await flush()
}
/** Renders another tool's page into the same root, as a click on a link to it does (the route keeps the page, the props change). */
const showTool = async (id: `mcp:${string}`, name: string, c: Parameters<typeof detailFor>[0] = {}) => {
  const { detail, connection } = detailFor({ id, ...c }, name)
  await act(async () => root.render(createElement(McpToolPage, { toolKey: id, detail, connection })))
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
    expect(noticeBox()!.textContent).toContain("One tool changed, so it's hidden")
    expect(noticeBox()!.textContent).toContain('Ask an admin to review it.')
  })
})

describe('an Admin', () => {
  test('gets the connect ladder: sent to it at this connection to finish, to review, to sign in again, for a new key and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_signin' }, 'Continue connecting'], [{ state: 'needs_review' }, 'Review the tools'],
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
  test('reads the connection, and has Pause access and Disconnect on a connected tool', async () => {
    await show({ state: 'live' })
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    expect(text()).toContain('Signed in at auth.kestreldesk.com')
  })
})

describe('what the agent can do', () => {
  test('an Admin sees the tools by what they do: reads on, writes that ask first, a changed one hidden; the page says so once', async () => {
    fake.tools.mockResolvedValue(snapshot([
      tool('list_tickets', { title: 'Read tickets' }), tool('send_reply', { mode: 'ask', readOnlyHint: false }), tool('close_ticket', { mode: 'read', hidden: 'changed' }),
    ]))
    await show({ state: 'live', changed: 1 })
    expect(status()).toBe('Connected')
    expect(noticeBox()!.textContent).toContain("One tool changed, so it's hidden")
    expect(noticeBox()!.textContent).toContain('Everything else works as before')
    const rows = [...host.querySelectorAll('[data-ability]')].map(r => [r.getAttribute('data-ability'), r.textContent])
    expect(rows.map(r => r[0])).toEqual(['list_tickets', 'send_reply', 'close_ticket'])
    expect(rows[0]![1]).toContain('Read tickets')
    expect(rows[0]![1]).toContain('On')
    // The write's switch, at Ask each time; the read and the hidden tool have none.
    expect(host.querySelector('[data-ability="send_reply"]')!.getAttribute('data-switch')).toBe('ask')
    expect(rows[1]![1]).toContain('Ask each time')
    expect(host.querySelector('[data-ability="list_tickets"]')!.hasAttribute('data-switch')).toBe(false)
    expect(rows[2]![1]).toContain('Hidden')
    expect(rows[2]![1]).toContain('Hidden since it changed')
  })
  test('a tool a reviewed manifest classes destructive says it can delete things; no other row does', async () => {
    fake.tools.mockResolvedValue({ ...snapshot([tool('purge_tickets', { mode: 'off', class: 'destructive' }), tool('send_reply', { mode: 'ask', class: 'send' })]), manifest: true })
    await show({ state: 'live' })
    expect(host.querySelector('[data-ability="purge_tickets"] [data-destructive]')!.textContent).toBe('This tool can delete things.')
    expect(host.querySelectorAll('[data-destructive]')).toHaveLength(1)
  })
  test('while the login is lost the rows say what they wait for, not "off"', async () => {
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets')]))
    await show({ state: 'sign_in_again' })
    expect(host.querySelector('[data-ability]')!.textContent).toContain('Waiting for a sign-in')
  })
  test('more than six are folded behind "Show all"', async () => {
    fake.tools.mockResolvedValue(snapshot(Array.from({ length: 9 }, (_, i) => tool(`tool_${i}`))))
    await show({ state: 'live' })
    expect(host.querySelectorAll('[data-ability]')).toHaveLength(6)
    await press('Show all 9')
    expect(host.querySelectorAll('[data-ability]')).toHaveLength(9)
  })
})

describe('each write tool\'s switch (decision 0033)', () => {
  const tools = () => snapshot([tool('list_tickets'), tool('send_reply', { mode: 'ask', readOnlyHint: false, defHash: hash(77), confirmedHash: hash(77) })])
  const option = (name: string) => [...host.querySelectorAll('[data-ability="send_reply"] [role="radio"]')].find(b => b.textContent === name) as HTMLButtonElement | undefined
  const pick = async (name: string) => {
    const b = option(name)
    if (!b) throw new Error(`no option ${name}`)
    await act(async () => { b.click() })
    await flush()
  }

  test('an Admin sees Off, Ask each time and On; Off saves that one tool at the hash, generation and revision read, then reads again', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    expect([...host.querySelectorAll('[data-ability="send_reply"] [role="radio"]')].map(b => b.textContent)).toEqual(['Off', 'Ask each time', 'On'])
    fake.tools.mockResolvedValue(snapshot([tool('list_tickets'), tool('send_reply', { mode: 'off', readOnlyHint: false, defHash: hash(77), confirmedHash: hash(77) })]))
    await pick('Off')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'send_reply', defHash: hash(77), mode: 'off' }] })
    expect(fake.toast).toHaveBeenCalledWith("send_reply is off. Your Inhouse agent won't use it.")
    expect(host.querySelector('[data-ability="send_reply"]')!.getAttribute('data-switch')).toBe('off')
  })

  test('On asks first and says what it means; Cancel saves nothing, Turn on saves it On', async () => {
    fake.tools.mockResolvedValue(tools())
    await show({ state: 'live' })
    // The question opens in its own window, outside the page.
    const inWindow = async (name: string) => {
      const b = [...document.body.querySelectorAll('button')].find(x => x.textContent === name)
      if (!b) throw new Error(`no button ${name}`)
      await act(async () => { b.click() })
      await flush()
    }
    await pick('On')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Turn on send_reply?')
    expect(document.body.textContent).toContain('without asking first. Each use waits 10 seconds so it can be undone')
    await inWindow('Cancel')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    await pick('On')
    await inWindow('Turn on')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 1, ifRev: 1, tools: [{ name: 'send_reply', defHash: hash(77), mode: 'write' }] })
    expect(fake.toast).toHaveBeenCalledWith(expect.stringContaining('send_reply is on.'))
  })

  test('a failed save says so and shows the tool as it is now', async () => {
    fake.tools.mockResolvedValue(tools())
    fake.confirmTools.mockRejectedValue(new AgentError('conflict', 'stale'))
    await show({ state: 'live' })
    await pick('Off')
    expect(fake.toast).toHaveBeenCalledWith("That change to send_reply didn't save. The page shows how it's set now.", { icon: 'info', ms: 8000 })
    expect(host.querySelector('[data-ability="send_reply"]')!.getAttribute('data-switch')).toBe('ask')
  })

  test('a Member reads the tag, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    fake.tools.mockResolvedValue(snapshot([tool('send_reply', { mode: 'write', readOnlyHint: false })]))
    await show({ state: 'live' })
    expect(host.querySelector('[role="radio"]')).toBeNull()
  })
})

describe('an Admin on the connect ladder', () => {
  test('is sent to the ladder at this connection: to finish, to review, to sign in again and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_signin' }, 'Continue connecting'], [{ state: 'needs_review' }, 'Review the tools'],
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

  test('an Admin marks it with one switch: the brand setting, this tool\'s id; on, a click takes the mark off', async () => {
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    expect(row()!.textContent).toContain('Members can use changes')
    expect(row()!.textContent).toContain('Off: an admin approves every change a member asks for in Kestrel Desk.')
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setSetting).toHaveBeenCalledWith('t:mcp_member_approve', 'mcp:kestreldesk')
    expect(fake.toast).toHaveBeenCalledWith('Members can use changes in Kestrel Desk.')
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    expect(row()!.textContent).toContain("A member's change in Kestrel Desk works as yours does: On runs it, Ask each time shows them its card.")
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', null)
  })

  test('with other tools in the set, turning it on adds this one and turning it off takes out only this one', async () => {
    fake.settings = { 't:mcp_member_approve': 'mcp:larkdesk' }
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', 'mcp:larkdesk\nmcp:kestreldesk')
    fake.settings = { 't:mcp_member_approve': 'mcp:larkdesk\nmcp:kestreldesk\nmcp:owldesk' }
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', 'mcp:larkdesk\nmcp:owldesk')
  })

  test('a Member reads where it stands in plain words, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    expect(sw()).toBeNull()
    expect(row()!.textContent).toBe("An admin approves changesEach change in Kestrel Desk waits for an admin's approval.")
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await show({ state: 'live' })
    expect(row()!.textContent).toBe('You can use changesYour changes in Kestrel Desk work as an admin set each tool: On runs them, Ask each time shows you the card first.')
    // A forged value reads as no mark.
    fake.settings = { 't:mcp_member_approve': 'kestreldesk' }
    await show({ state: 'live' })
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
  test('who uses it: everyone for a team tool, only you for a personal one', async () => {
    await show({ state: 'live' })
    expect(row('Who uses it')).toBe('Everyone')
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
    expect(box()!.textContent).toContain("Your Inhouse agent won't send what it reads in your other tools to Kestrel Desk.")
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setTrusted).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Trust Kestrel Desk?')
    await inWindow('Cancel')
    expect(fake.setTrusted).not.toHaveBeenCalled()
    await flip()
    const reads = fake.read.mock.calls.length
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 4, trusted: true }))
    await inWindow('Trust it')
    expect(fake.setTrusted).toHaveBeenCalledWith('mcp:kestreldesk', { trusted: true, ifRev: 3 })
    expect(fake.toast).toHaveBeenCalledWith("Kestrel Desk is trusted with your other tools' data.")
    expect(fake.read.mock.calls.length).toBeGreaterThan(reads)
    expect(box()!.getAttribute('data-tool-trust')).toBe('trusted')
    // Off goes without a question, at the new revision.
    fake.setTrusted.mockResolvedValue({ trusted: false, rev: 5 })
    await flip()
    expect(fake.setTrusted).toHaveBeenLastCalledWith('mcp:kestreldesk', { trusted: false, ifRev: 4 })
  })
  test('a stale save says someone changed it, and the row shows the hub\'s word', async () => {
    fake.read.mockResolvedValue(detailOf({ state: 'live', rev: 3, trusted: true }))
    fake.setTrusted.mockRejectedValue(new AgentError('conflict', 'stale'))
    await show({ state: 'live' })
    await flip()
    expect(fake.toast).toHaveBeenCalledWith('Someone changed this tool meanwhile. The page shows how it is now.', { icon: 'info', ms: 8000 })
    expect(box()!.getAttribute('data-tool-trust')).toBe('trusted')
  })
  test('a Member reads where it stands, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live', trusted: true })
    expect(sw()).toBeNull()
    expect(box()!.textContent).toContain("Your Inhouse agent may send what it reads in your other tools, such as a customer's email or an order number, to Kestrel Desk.")
  })
  test('a tool not connected yet has no row', async () => {
    await show({ state: 'waiting_signin' })
    expect(box()).toBeNull()
  })
})
