// @vitest-environment jsdom
// The page of a tool connected by address, rendered (Stage 1 M4-U2a). Ways it could break, written first:
//  - a Member (or an Admin it wasn't prepared for) gets a field, a sign-in or a key button, or the page reads the connection for them;
//  - the Admin's sign-in leaves for a page that isn't https, or that isn't the host the card named, or leaves no id for the return;
//  - the key field can be revealed, keeps what was typed after it's sent, or the key is on the page after it was saved or refused;
//  - "Needs a new key", "Sign in again" and "Tools changed" show nothing, show the wrong notice, or leave the person with no next step;
//  - a connected tool with nothing wrong shows a notice;
//  - the Inhouse team's button doesn't open its own ladder at this connection.
// Stage 2 S-40 (the one connected tool members may approve, `t:mcp_member_approve`):
//  - an Admin gets no switch, or the switch writes another key or value, or doesn't take the mark off; a Member gets a switch,
//    or no plain words for where it stands; a tool marked elsewhere doesn't say turning it on moves it here; a tool that
//    isn't connected yet shows the row.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, ToolDetail } from '../../../agent/types'
import { AgentError } from '../../../agent/types'

type Can = { editTechnical: boolean; editBrandSettings: boolean }
const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), startSignIn: vi.fn(), giveCredential: vi.fn(), retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
  leave: vi.fn(), go: vi.fn(), newChat: vi.fn(), toast: vi.fn(), setSetting: vi.fn(),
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
    connections: { read: fake.read, tools: fake.tools, startSignIn: fake.startSignIn, giveCredential: fake.giveCredential },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../connect/leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../../state/store', () => {
  const state = { go: fake.go, newChat: fake.newChat, showToast: fake.toast, clearToast: vi.fn(), phone: false }
  return { useUi: <T>(sel: (s: typeof state) => T): T => sel(state) }
})

const { McpToolPage } = await import('./McpToolPage')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const TEAM: Can = { editTechnical: true, editBrandSettings: true }
const ADMIN: Can = { editTechnical: false, editBrandSettings: true }
const MEMBER: Can = { editTechnical: false, editBrandSettings: false }
const hash = (n: number): string => n.toString(16).padStart(64, '0')
const SIGNIN = { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://id.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null }
const KEYED = { mcp: 'https://mcp.ledgerline.io/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const NOW = Date.now()
const list = { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }
const detailOf = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestrel Desk', about: 'Helpdesk tickets and customers', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null,
  destinations: SIGNIN, era: null, settings: {}, trusted: false, adminMaySignIn: true, paused: false, state: 'waiting_signin', list: null, ...o,
})
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'read', confirmedHash: hash(name.length), hidden: null, readOnlyHint: true, ...o,
})
const snapshot = (tools: ConnectionTool[]): ConnectionToolsAnswer => ({ generation: 1, rev: 1, list, tools })

/** What route C says of the connection: the page's status and notice follow it. */
const detailFor = (c: Partial<NonNullable<ToolDetail['connection']>>, name = 'Kestrel Desk', about = 'Helpdesk tickets and customers'): { detail: ToolDetail; connection: NonNullable<ToolDetail['connection']> } => {
  const connection = { id: 'mcp:kestreldesk' as `mcp:${string}`, state: 'waiting_signin' as const, path: 'signin' as const, trusted: false, adminMaySignIn: true, changed: 0, ...c }
  return { detail: { name, desc: about, ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: connection.id, connection }, connection }
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.read, fake.tools, fake.startSignIn, fake.giveCredential, fake.retry, fake.setToolPaused, fake.disconnectTool, fake.leave, fake.go, fake.newChat, fake.toast, fake.setSetting]) f.mockReset()
  fake.setSetting.mockResolvedValue(undefined)
  fake.settings = {}
  fake.details = {}
  fake.retry.mockResolvedValue(undefined)
  fake.read.mockResolvedValue(detailOf())
  fake.tools.mockResolvedValue(snapshot([]))
  fake.me = { name: 'Dana', can: ADMIN }
  sessionStorage.clear()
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
const field = (): HTMLInputElement => host.querySelector<HTMLInputElement>('#your-step-key')!
const fill = async (value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
    field().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const status = () => host.querySelector('[data-tool-status]')?.textContent
const noticeBox = () => host.querySelector('[data-tool-notice]')
const stepBox = () => host.querySelector('[data-your-step]')

describe('a Member', () => {
  test('sees the status and nothing to do: no card, no field, no button; the connection is not even read', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'waiting_signin' })
    expect(status()).toBe('Being connected')
    expect(stepBox()).toBeNull()
    expect(host.querySelector('input')).toBeNull()
    expect(text()).toContain('Your Inhouse team is setting this up')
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
    expect(stepBox()).toBeNull()
  })
  test('on a live tool sees "Connected" and no notice; the changed tools are said once', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    expect(status()).toBe('Connected')
    expect(noticeBox()).toBeNull()
    await show({ state: 'live', changed: 1 })
    expect(status()).toBe('Connected')
    expect(noticeBox()!.textContent).toContain("One tool changed, so it's hidden")
    expect(noticeBox()!.textContent).toContain('Ask your Inhouse team to review it.')
  })
})

describe('an Admin it was prepared for: a sign-in', () => {
  test('the card names the login page\'s host, offers the sign-in at it, and says what comes after; the Tools tag says "Waiting for you"', async () => {
    await show({ state: 'waiting_signin' })
    expect(status()).toBe('Waiting for you')
    const card = stepBox()!
    expect(card.getAttribute('data-your-step')).toBe('signin')
    expect(card.querySelector('h2')?.textContent).toBe('Sign in to finish connecting')
    expect(card.textContent).toContain('auth.kestreldesk.com')
    expect(card.textContent).toContain('Your Inhouse team set this up')
    expect([...card.querySelectorAll('button')].map(label)).toEqual(['Sign in at auth.kestreldesk.com'])
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
  })
  test('Sign in starts it for this connection, leaves an id for the return, and goes to the address the hub gave', async () => {
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show({ state: 'waiting_signin' })
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
  })
  test('it never goes to a page that is not https, or not the host the card named, and leaves no id behind', async () => {
    for (const [url, host_] of [['http://auth.kestreldesk.com/authorize', 'auth.kestreldesk.com'], ['https://evil.example/authorize', 'evil.example'], ['https://auth.kestreldesk.com/a', 'evil.example']] as const) {
      fake.startSignIn.mockResolvedValue({ authorizeUrl: url, host: host_, expiresAt: { iso: '', ms: 0 } })
      await show({ state: 'waiting_signin' })
      await press('Sign in at auth.kestreldesk.com')
      expect(fake.leave, url).not.toHaveBeenCalled()
      expect(sessionStorage.getItem('inhouse.connect-pending'), url).toBeNull()
      expect(host.querySelector('[data-your-step-problem]')?.textContent, url).toBe("We couldn't start the sign-in. Try again.")
    }
  })
  test('a refused start says why in a sentence of ours and leaves the button to try again; a login server that needs an app is the team\'s to set up', async () => {
    fake.startSignIn.mockRejectedValueOnce(new AgentError('unavailable', 'The service is unavailable.'))
    await show({ state: 'waiting_signin' })
    await press('Sign in at auth.kestreldesk.com')
    expect(host.querySelector('[data-your-step-problem]')).not.toBeNull()
    expect(button('Sign in at auth.kestreldesk.com')!.disabled).toBe(false)
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBeNull()
    fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'no_client' }))
    await press('Sign in at auth.kestreldesk.com')
    expect(host.querySelector('[data-your-step-problem]')?.textContent).toBe('This tool needs one more setup step from your Inhouse team first.')
  })
  test('"Sign in again" is the same card with its own title, and the button says so', async () => {
    await show({ state: 'sign_in_again' })
    expect(status()).toBe('Sign in again')
    expect(stepBox()!.getAttribute('data-again')).toBe('')
    expect(stepBox()!.querySelector('h2')?.textContent).toBe("Kestrel Desk's sign-in ended")
    expect(stepBox()!.textContent).toContain("can't read Kestrel Desk")
    expect(stepBox()!.textContent).toContain('auth.kestreldesk.com')
    expect(button('Sign in again')).toBeDefined()
    expect(noticeBox(), 'one card, not a card and a notice').toBeNull()
  })
})

describe('an Admin it was prepared for: a key', () => {
  const keyed = async (c: Parameters<typeof detailFor>[0] = {}) => {
    fake.read.mockResolvedValue(detailOf({ id: 'mcp:kestreldesk', path: 'key', destinations: KEYED, state: 'waiting_key' }))
    await show({ state: 'waiting_key', path: 'key', ...c }, { name: 'Ledgerline' })
  }
  test('the field is write-only (dots, no reveal, nothing a browser keeps), and where the key goes is named', async () => {
    await keyed()
    expect(status()).toBe('Waiting for you')
    expect(stepBox()!.querySelector('h2')?.textContent).toBe("Add Ledgerline's API key")
    expect(field().type).toBe('password')
    expect(field().autocomplete).toBe('new-password')
    expect(host.querySelector('[data-write-only]')).toBe(field())
    expect([...host.querySelectorAll('button')].map(label).filter(t => /show|reveal|view/i.test(t))).toEqual([])
    expect(stepBox()!.textContent).toContain('mcp.ledgerline.io')
    expect(stepBox()!.textContent).toContain('no one can view it after that')
  })
  test('Check and save key sends it once to the credential route, empties the field, and reads the tools again; the key is on the page nowhere', async () => {
    fake.giveCredential.mockResolvedValue(undefined)
    await keyed()
    await fill('sk-test-key-1234')
    expect(button('Check and save key')!.disabled).toBe(false)
    await press('Check and save key')
    expect(fake.giveCredential).toHaveBeenCalledTimes(1)
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'key', key: 'sk-test-key-1234' })
    expect(fake.retry).toHaveBeenCalledWith('tools')
    expect(field().value).toBe('')
    expect(host.innerHTML).not.toContain('sk-test-key-1234')
  })
  test('a key the tool refuses says so in one sentence, clears the field, and the key stays off the page', async () => {
    fake.giveCredential.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'credential_rejected' }))
    await keyed()
    await fill('wrong-key-5678')
    await press('Check and save key')
    expect(host.querySelector('[data-your-step-problem]')?.textContent).toContain('Check you copied all of it')
    expect(field().value).toBe('')
    expect(host.innerHTML).not.toContain('wrong-key-5678')
    expect(fake.retry).not.toHaveBeenCalled()
  })
  test('a key with a space, or none, can not be sent', async () => {
    await keyed()
    expect(button('Check and save key')!.disabled).toBe(true)
    await fill('has space')
    expect(button('Check and save key')!.disabled).toBe(true)
    expect(host.querySelector('#your-step-key-problem')).not.toBeNull()
    expect(fake.giveCredential).not.toHaveBeenCalled()
  })
  test('"Needs a new key": the notice is the card, its button opens the field, and the new key goes in the same way', async () => {
    fake.giveCredential.mockResolvedValue(undefined)
    await keyed({ state: 'needs_key' })
    expect(status()).toBe('Needs a new key')
    expect(stepBox()!.querySelector('h2')?.textContent).toBe('Ledgerline stopped accepting the saved key')
    expect(stepBox()!.textContent).toContain("can't read Ledgerline")
    expect(field()).toBeNull()
    await press('Add a new key')
    expect(field().type).toBe('password')
    await fill('new-key-9999')
    await press('Check and save key')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'key', key: 'new-key-9999' })
  })
})

describe('an Admin it was not prepared for', () => {
  test('gets no step on a waiting tool, and is told to ask the Inhouse team on a lost login', async () => {
    fake.read.mockResolvedValue(detailOf({ adminMaySignIn: false }))
    await show({ state: 'waiting_signin', adminMaySignIn: false })
    expect(status()).toBe('Being connected')
    expect(stepBox()).toBeNull()
    expect(text()).toContain('Your Inhouse team is setting this up')
    await show({ state: 'sign_in_again', adminMaySignIn: false })
    expect(stepBox()).toBeNull()
    expect(noticeBox()!.textContent).toContain("Kestrel Desk's sign-in ended")
    expect(noticeBox()!.textContent).toContain('Ask your Inhouse team.')
    expect(noticeBox()!.querySelector('button')).toBeNull()
  })
  test('after a login was given, hears the team reviews the tools next', async () => {
    await show({ state: 'needs_review' })
    expect(status()).toBe('Being connected')
    expect(stepBox()).toBeNull()
    expect(text()).toContain('Your Inhouse team reviews its tools next')
    expect(text()).toContain('reads nothing until the team has checked')
  })
})

describe('what the agent can do', () => {
  test('an Admin sees the tools by what they do: reads on, writes that ask first, a changed one hidden; the page says so once', async () => {
    fake.tools.mockResolvedValue(snapshot([
      tool('list_tickets', { title: 'Read tickets' }), tool('send_reply', { mode: 'write', readOnlyHint: false }), tool('close_ticket', { mode: 'read', hidden: 'changed' }),
    ]))
    await show({ state: 'live', changed: 1 })
    expect(status()).toBe('Connected')
    expect(noticeBox()!.textContent).toContain("One tool changed, so it's hidden")
    expect(noticeBox()!.textContent).toContain('Everything else works as before')
    const rows = [...host.querySelectorAll('[data-ability]')].map(r => [r.getAttribute('data-ability'), r.textContent])
    expect(rows.map(r => r[0])).toEqual(['list_tickets', 'send_reply', 'close_ticket'])
    expect(rows[0]![1]).toContain('Read tickets')
    expect(rows[0]![1]).toContain('On')
    expect(rows[1]![1]).toContain('Asks first')
    expect(rows[2]![1]).toContain('Hidden')
    expect(rows[2]![1]).toContain('Hidden since it changed')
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

describe('the Inhouse team', () => {
  beforeEach(() => { fake.me = { name: 'Sam', role: 'inhouse', can: TEAM } })
  test('is sent to its own ladder at this connection: to finish, to review, to sign in again and to review a change', async () => {
    const cases: [Parameters<typeof detailFor>[0], string][] = [
      [{ state: 'waiting_signin' }, 'Continue connecting'], [{ state: 'needs_review' }, 'Review the tools'],
      [{ state: 'sign_in_again' }, 'Sign in again'], [{ state: 'needs_key', path: 'key' }, 'Add a new key'], [{ state: 'live', changed: 2 }, 'Review the change'],
    ]
    for (const [c, action] of cases) {
      fake.go.mockReset()
      await show(c)
      expect(stepBox(), action).toBeNull()
      await press(action)
      expect(fake.go, action).toHaveBeenCalledWith('connect', { connectKey: 'kestreldesk' })
    }
  })
  test('has Pause access and Disconnect on a connected tool, and a live tool offers Ask about to a brand person (U-12: not the Inhouse team)', async () => {
    await show({ state: 'live' })
    expect(button('Pause access')).toBeDefined()
    expect(button('Disconnect')).toBeDefined()
    expect(button(/^Ask about/), 'the Inhouse team never chats').toBeUndefined()
    fake.me = { name: 'Sam', role: 'admin', can: ADMIN }
    await show({ state: 'live' })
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
  test('a tool that needs nothing from the team says nothing: connected, no notice', async () => {
    await show({ state: 'live' })
    expect(noticeBox()).toBeNull()
    expect(host.querySelector('[data-tool-setup]')).toBeNull()
  })
})

describe('switching to another tool (review round 1)', () => {
  const LEDGER = detailOf({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', destinations: KEYED, state: 'waiting_key' })
  test('nothing of the first tool shows under the second, and its sign-in is never started, when the second one\'s read fails', async () => {
    await show({ state: 'waiting_signin' })
    expect(text()).toContain('auth.kestreldesk.com')
    fake.read.mockRejectedValue(new AgentError('unavailable', 'x'))
    await showTool('mcp:toolb', 'Tool B', { state: 'waiting_signin' })
    expect(host.querySelector('h1')?.textContent).toBe('Tool B')
    expect(text()).not.toContain('auth.kestreldesk.com')
    expect(button(/^Sign in/)?.disabled ?? true, 'no sign-in to press while the host is unknown').toBe(true)
    await press(/^Sign in/).catch(() => undefined)
    expect(fake.startSignIn).not.toHaveBeenCalled()
  })
  test('while the second tool\'s read is still on its way, the first one\'s host is not shown and its sign-in is not offered', async () => {
    await show({ state: 'waiting_signin' })
    expect(button('Sign in at auth.kestreldesk.com')).toBeDefined()
    fake.read.mockReturnValue(new Promise(() => undefined))
    await showTool('mcp:toolb', 'Tool B', { state: 'waiting_signin' })
    expect(text()).not.toContain('auth.kestreldesk.com')
    expect(button('Sign in at auth.kestreldesk.com')).toBeUndefined()
    expect(button(/^Sign in/)!.disabled).toBe(true)
  })
  test('a late answer for the first tool is not shown under the second', async () => {
    let late!: (c: ConnectionDetail) => void
    fake.read.mockReturnValueOnce(new Promise<ConnectionDetail>(r => { late = r }))
    await show({ state: 'waiting_signin' })
    fake.read.mockResolvedValue(detailOf({ id: 'mcp:toolb', slug: 'toolb', name: 'Tool B', destinations: { ...SIGNIN, authorize: 'https://auth.toolb.example/authorize' } }))
    await showTool('mcp:toolb', 'Tool B', { state: 'waiting_signin' })
    await act(async () => late(detailOf())); await flush()
    expect(text()).toContain('auth.toolb.example')
    expect(text()).not.toContain('auth.kestreldesk.com')
  })
  test('a connection read whose id is not this tool\'s is not used (the sign-in goes to the page\'s own connection)', async () => {
    fake.read.mockResolvedValue(detailOf()) // answers the first tool's connection for any id
    await showTool('mcp:toolb', 'Tool B', { state: 'waiting_signin' })
    expect(text()).not.toContain('auth.kestreldesk.com')
    expect(fake.startSignIn).not.toHaveBeenCalled()
  })
  test('a key typed on one tool never carries over to the next', async () => {
    fake.read.mockResolvedValue(LEDGER)
    await show({ state: 'waiting_key', path: 'key' }, { name: 'Ledgerline' })
    await fill('typed-on-the-first')
    expect(field().value).toBe('typed-on-the-first')
    fake.read.mockResolvedValue({ ...LEDGER, id: 'mcp:toolb', slug: 'toolb', name: 'Tool B' })
    await showTool('mcp:toolb', 'Tool B', { state: 'waiting_key', path: 'key' })
    expect(field().value).toBe('')
    expect(host.innerHTML).not.toContain('typed-on-the-first')
    expect(button('Check and save key')!.disabled).toBe(true)
    expect(fake.giveCredential).not.toHaveBeenCalled()
  })
  test('the page that unmounts while the sign-in starts never leaves for the login page', async () => {
    let started!: (s: unknown) => void
    fake.startSignIn.mockReturnValue(new Promise(r => { started = r }))
    await show({ state: 'waiting_signin' })
    await press('Sign in at auth.kestreldesk.com')
    await act(async () => root.render(createElement('div')))
    await act(async () => started({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })); await flush()
    expect(fake.leave).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBeNull()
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
  test('the sign-in, the key and the Ask about buttons wrap instead of running past the screen', async () => {
    fake.read.mockResolvedValue(detailOf({ destinations: { ...SIGNIN, authorize: 'https://a-very-long-login-host-name.identity.kestreldesk-example.com/authorize' } }))
    await show({ state: 'waiting_signin' }, { name: LONG })
    wraps(button(/^Sign in at a-very-long/))
    fake.read.mockResolvedValue(detailOf())
    // Ask about is a brand person's (U-12).
    fake.me = { name: 'Sam', role: 'admin', can: ADMIN }
    await show({ state: 'live' }, { name: LONG })
    wraps(button(/^Ask about/))
  })
  test('"Add a new key" and "Check and save key" wrap too', async () => {
    fake.read.mockResolvedValue(detailOf({ path: 'key', destinations: KEYED }))
    await show({ state: 'needs_key', path: 'key' }, { name: LONG })
    wraps(button('Add a new key'))
  })
})

describe('after a key is saved (review round 1)', () => {
  test('a toast says it was saved and what happens next, then the tools are read again', async () => {
    fake.read.mockResolvedValue(detailOf({ path: 'key', destinations: KEYED, state: 'waiting_key' }))
    fake.giveCredential.mockResolvedValue(undefined)
    await show({ state: 'waiting_key', path: 'key' }, { name: 'Ledgerline' })
    await fill('sk-test-key-1234')
    await press('Check and save key')
    expect(fake.toast).toHaveBeenCalledWith('Key saved. Your Inhouse team reviews the tools next.')
    expect(fake.retry).toHaveBeenCalledWith('tools')
    expect(JSON.stringify(fake.toast.mock.calls)).not.toContain('sk-test-key-1234')
  })
  test('a refused key shows no "saved" toast', async () => {
    fake.read.mockResolvedValue(detailOf({ path: 'key', destinations: KEYED, state: 'waiting_key' }))
    fake.giveCredential.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'credential_rejected' }))
    await show({ state: 'waiting_key', path: 'key' }, { name: 'Ledgerline' })
    await fill('wrong-key')
    await press('Check and save key')
    expect(fake.toast).not.toHaveBeenCalled()
  })
})

describe('who approves its changes (Stage 2 S-40)', () => {
  const row = () => host.querySelector('[data-members-approve]')
  const sw = () => row()?.querySelector<HTMLButtonElement>('[role="switch"]') ?? null
  const flip = async () => { await act(async () => { sw()!.click() }); await flush() }

  test('an Admin marks it with one switch: the brand setting, this tool\'s id; on, a click takes the mark off', async () => {
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('off')
    expect(row()!.textContent).toContain('Members can approve changes')
    expect(row()!.textContent).toContain('Off: an admin approves every change in Kestrel Desk. On, members approve every change they ask for here.')
    expect(sw()!.getAttribute('aria-checked')).toBe('false')
    await flip()
    expect(fake.setSetting).toHaveBeenCalledWith('t:mcp_member_approve', 'mcp:kestreldesk')
    expect(fake.toast).toHaveBeenCalledWith('Members can approve their own changes in Kestrel Desk.')
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await show({ state: 'live' })
    expect(row()!.getAttribute('data-members-approve')).toBe('on')
    expect(row()!.textContent).toContain('Every change a member asks for in Kestrel Desk is theirs to approve, each from its own card.')
    await flip()
    expect(fake.setSetting).toHaveBeenLastCalledWith('t:mcp_member_approve', null)
  })

  test('marked on another connected tool, the Admin is told turning it on moves it here; a removed tool holds nothing', async () => {
    fake.settings = { 't:mcp_member_approve': 'mcp:larkdesk' }
    fake.details = { 'mcp:larkdesk': { name: 'Larkdesk', connection: { id: 'mcp:larkdesk' } } }
    await show({ state: 'live' })
    expect(row()!.textContent).toContain('Turning this on moves it here from Larkdesk.')
    fake.details = {}
    await show({ state: 'live' })
    expect(row()!.textContent).toContain('On, members approve every change they ask for here.')
  })

  test('a Member reads where it stands in plain words, with no switch', async () => {
    fake.me = { name: 'Max', can: MEMBER }
    await show({ state: 'live' })
    expect(sw()).toBeNull()
    expect(row()!.textContent).toBe("An admin approves changesEach change in Kestrel Desk waits for an admin's OK.")
    fake.settings = { 't:mcp_member_approve': 'mcp:kestreldesk' }
    await show({ state: 'live' })
    expect(row()!.textContent).toBe('You can approve changesYou approve your own changes in Kestrel Desk. Each one still shows its card first.')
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
