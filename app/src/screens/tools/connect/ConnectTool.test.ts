// @vitest-environment jsdom
// The connect page, rendered (Stage 1 M4-U1). Ways it could break, written first:
//  - a refusal (each reason on the fixed list, a switch that's off, a route not built) shows nothing, or another sentence, or text from the server;
//  - the sign-in step names its host after the button, or the button doesn't name it, or the browser leaves for a page that isn't https,
//    or "Let the Admin sign in" starts a sign-in for the person at the screen;
//  - the key field can be revealed, shows what was typed again, or the key appears anywhere on the page after it's saved;
//  - the review sends a tool the person didn't see, or a different mark than the boxes, or doesn't show the model's text word for word;
//  - the built connector choice files nothing, or says it worked when it was refused;
//  - a Member or an Admin gets the field, or the page opens before it knows who is looking;
//  - a connection already prepared (a sign-in's return, a link) opens at the wrong step, or says nothing when it can't be opened.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import type { ConnectReasonCode } from '../../../../shared/connect-reasons'
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, DetectAnswer, ErrorReason } from '../../../agent/types'
import { AgentError } from '../../../agent/types'

const fake = vi.hoisted(() => ({
  detect: vi.fn(), prepare: vi.fn(), read: vi.fn(), startSignIn: vi.fn(), giveCredential: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(),
  leave: vi.fn(), clipboard: vi.fn(),
  me: { name: 'Sam', can: { editTechnical: true } } as { name: string; can: { editTechnical: boolean } } | null,
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me,
    connections: { detect: fake.detect, prepare: fake.prepare, read: fake.read, startSignIn: fake.startSignIn, giveCredential: fake.giveCredential, tools: fake.tools, confirmTools: fake.confirmTools },
  },
  demo: null,
}))
vi.mock('./leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../../state/store', async () => {
  const { create } = await import('zustand')
  const useUi = create<{ connectKey: string; page: string; go: (page: string, extra?: { connectKey?: string }) => void }>(set => ({
    connectKey: '', page: 'connect', go: (page, extra) => set({ page, ...extra }),
  }))
  return { useUi }
})

const { ConnectTool } = await import('./index')
const { useUi } = await import('../../../state/store')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const hash = (n: number): string => n.toString(16).padStart(64, '0')
const destinations = (o: Partial<DetectAnswer['destinations']> = {}): DetectAnswer['destinations'] => ({
  mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null, ...o,
})
const SIGNIN = destinations({ issuer: 'https://id.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token' })
const found = (o: Partial<DetectAnswer>): DetectAnswer => ({ outcome: 'signin', reason: null, era: null, destinations: SIGNIN, ...o })
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestreldesk', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: SIGNIN,
  era: null, settings: {}, trusted: false, adminMaySignIn: false, paused: false, state: 'waiting_signin', list: null, ...o,
})
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kestreldesk_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null, ...o,
})
const NOW = 1_800_000_000_000
const snapshot = (tools: ConnectionTool[]): ConnectionToolsAnswer => ({
  generation: 2, rev: 3, list: { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }, tools,
})
const TICKETS = [
  tool('list_tickets', { readOnlyHint: true, description: 'Lists helpdesk tickets, newest first.\nReturns id, subject and status.', inputSchema: { properties: { status: { enum: ['open', 'solved'] }, limit: { type: 'number' } }, required: [] } }),
  tool('get_ticket', { readOnlyHint: true }), tool('send_reply', { readOnlyHint: false }), tool('close_ticket', { readOnlyHint: false }),
]

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.detect, fake.prepare, fake.read, fake.startSignIn, fake.giveCredential, fake.tools, fake.confirmTools, fake.leave, fake.clipboard]) f.mockReset()
  fake.me = { name: 'Sam', can: { editTechnical: true } }
  useUi.setState({ connectKey: '', page: 'connect' })
  sessionStorage.clear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: fake.clipboard.mockResolvedValue(undefined) }, configurable: true })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const show = async () => { await act(async () => root.render(createElement(ConnectTool))); await flush() }
const text = () => host.textContent ?? ''
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find(b => (typeof name === 'string' ? label(b) === name || b.getAttribute('aria-label') === name : name.test(label(b)) || name.test(b.getAttribute('aria-label') ?? '')))
const press = async (name: string | RegExp) => {
  const b = button(name)
  if (!b) throw new Error(`no button ${String(name)}: ${[...host.querySelectorAll('button')].map(x => label(x) || x.getAttribute('aria-label')).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}
const field = (id: string): HTMLInputElement => host.querySelector<HTMLInputElement>(`#${id}`)!
const fill = async (id: string, value: string) => {
  const el = field(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** Pastes an address and checks it. */
const check = async (url = 'https://mcp.kestreldesk.com/mcp') => { await fill('connect-address', url); await press('Check address') }
const notice = () => host.querySelector('[data-connect-notice]')
const step = (id: string) => host.querySelector(`[data-step="${id}"]`)!

describe('who sees it', () => {
  test('nothing before it knows who is looking; a Member or an Admin is told the team connects tools and gets no field', async () => {
    fake.me = null
    await show()
    expect(host.innerHTML).toBe('')
    for (const can of [{ editTechnical: false }]) {
      fake.me = { name: 'Dana', can }
      await act(async () => root.unmount()); root = createRoot(host)
      await show()
      expect(text()).toContain('Your Inhouse team connects tools.')
      expect(host.querySelector('input')).toBeNull()
      expect(fake.detect).not.toHaveBeenCalled()
    }
  })
  test('the team gets the ladder with its four steps, the address step current and the rest waiting', async () => {
    await show()
    const steps = [...host.querySelectorAll('[data-step]')].map(s => [s.getAttribute('data-step'), s.getAttribute('data-state')])
    expect(steps).toEqual([['address', 'now'], ['signin', 'todo'], ['review', 'todo'], ['connected', 'todo']])
    expect(host.querySelector('h1')?.textContent).toBe('Connect a tool')
    expect(text()).toContain('We only ask the server what it needs. No login is sent and no tool is run.')
  })
})

describe('checking the address', () => {
  test('the pasted address goes to detect as the exact https address; while it is asked the field stands still and one line names the host', async () => {
    let answer!: (d: DetectAnswer) => void
    fake.detect.mockReturnValue(new Promise<DetectAnswer>(r => { answer = r }))
    await show()
    await fill('connect-address', 'mcp.kestreldesk.com/mcp')
    await press('Check address')
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.kestreldesk.com/mcp')
    expect(field('connect-address').readOnly).toBe(true)
    expect(text()).toContain('Asking mcp.kestreldesk.com what it needs. No login is sent.')
    expect(button('Checking')?.disabled).toBe(true)
    await act(async () => answer(found({})))
    await flush()
    expect(host.querySelector('[role="status"]')?.textContent ?? '').not.toContain('Asking')
  })
  test('an address that is not https, or has a query, is refused in words and never sent', async () => {
    await show()
    await check('http://mcp.kestreldesk.com/mcp')
    expect(text()).toContain(CONNECT_REASON_TEXT.address_not_https)
    await check('https://mcp.kestreldesk.com/mcp?x=1')
    expect(text()).toContain('Paste the address without anything after a ? or a #.')
    expect(fake.detect).not.toHaveBeenCalled()
  })
  test('each reason on the fixed list reaches the screen as its sentence and its short name, from the API\'s refusal; the control: no notice before the click', async () => {
    await show()
    expect(notice()).toBeNull()
    for (const reason of Object.keys(CONNECT_REASON_TEXT) as ConnectReasonCode[]) {
      fake.detect.mockRejectedValueOnce(new AgentError('invalid', 'Server said: leak', { reason }))
      await check()
      const n = notice()
      expect(n?.textContent, reason).toContain(CONNECT_REASON_TEXT[reason])
      expect(n?.textContent, reason).toContain(reason)
      expect(n?.textContent, reason).not.toContain('leak')
      expect(field('connect-address').value, 'the address stays to fix').toBe('https://mcp.kestreldesk.com/mcp')
    }
  })
  test('a blocked answer shows its reason\'s sentence; a switch that is off and a failing network say so in our words', async () => {
    fake.detect.mockResolvedValueOnce(found({ outcome: 'blocked', reason: 'firewall_page' }))
    await show()
    await check()
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.firewall_page)
    fake.detect.mockRejectedValueOnce(new AgentError('forbidden', 'x', { reason: 'connections_off' as ErrorReason }))
    await check()
    expect(notice()?.textContent).toContain("Connecting a tool by address isn't switched on yet.")
    fake.detect.mockRejectedValueOnce(new AgentError('offline', "You're offline. Check your connection and try again."))
    await check()
    expect(notice()?.textContent).toContain("You're offline. Check your connection and try again.")
  })
  test('Copy details puts the title, the sentence, the short reason and the host on the clipboard, and says it did only once it has', async () => {
    fake.detect.mockResolvedValueOnce(found({ outcome: 'blocked', reason: 'redirected' }))
    await show()
    await check()
    await press('Copy details')
    expect(fake.clipboard).toHaveBeenCalledTimes(1)
    const copied = String(fake.clipboard.mock.calls[0]![0])
    expect(copied).toContain("We couldn't check that address")
    expect(copied).toContain(CONNECT_REASON_TEXT.redirected)
    expect(copied).toContain('Reason: redirected')
    expect(copied).toContain('Host: mcp.kestreldesk.com')
    expect(copied).not.toContain('/mcp')
    expect(button('Copied')).toBeDefined()
  })
})

describe('a sign-in', () => {
  test('the step names the sign-in page first, in words and on the button, and the ladder shows the whole road', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    expect(host.querySelector('h1')?.textContent).toBe('Connect Kestreldesk')
    const body = step('signin')
    expect(body.getAttribute('data-state')).toBe('now')
    expect(body.querySelector('p')?.textContent?.startsWith('auth.kestreldesk.com is where you sign in.')).toBe(true)
    expect(body.textContent).toContain('Someone with a Kestreldesk account signs in once, and the password stays with Kestreldesk.')
    const names = [...body.querySelectorAll('button')].map(label)
    expect(names).toContain('Sign in at auth.kestreldesk.com')
    expect(names).toContain('Let the Admin sign in')
    // The host comes before the button in the page.
    const order = [...body.querySelectorAll('p, button')].map(e => e.textContent ?? '')
    expect(order.findIndex(t => t.startsWith('auth.kestreldesk.com is'))).toBeLessThan(order.findIndex(t => t === 'Sign in at auth.kestreldesk.com'))
    expect([...host.querySelectorAll('[data-step]')].map(s => s.getAttribute('data-state'))).toEqual(['done', 'now', 'todo', 'todo'])
    expect(fake.prepare).not.toHaveBeenCalled()
  })
  test('Sign in prepares the connection from what was found, remembers which one, and goes to the address the hub gave', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare).toHaveBeenCalledWith({
      slug: 'kestreldesk', name: 'Kestreldesk', about: '', adminMaySignIn: false,
      binding: { transport: 'https', path: 'signin', destinations: SIGNIN, settings: {} },
    })
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
    expect(useUi.getState().connectKey).toBe('kestreldesk')
  })
  test('an address that is not https is never gone to, and a refused start says so in words', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValueOnce({ authorizeUrl: 'javascript:alert(1)', host: 'x', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.leave).not.toHaveBeenCalled()
    expect(notice()?.textContent).toContain('Something went wrong. Try again.')
    fake.startSignIn.mockRejectedValueOnce(new AgentError('unavailable', 'x', { reason: 'not_built' }))
    await press('Sign in at auth.kestreldesk.com')
    expect(notice()?.textContent).toContain("Signing in from here isn't ready yet.")
    expect(fake.leave).not.toHaveBeenCalled()
    expect(button('Sign in at auth.kestreldesk.com')?.disabled).toBe(false)
  })
  test('Let the Admin sign in prepares it for them and starts no sign-in here; the step then says it waits', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn({ adminMaySignIn: true }))
    await show()
    await check()
    await press('Let the Admin sign in')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ adminMaySignIn: true, binding: { path: 'signin' } })
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.leave).not.toHaveBeenCalled()
    expect(text()).toContain('Waiting for your Admin to sign in.')
    // Control: the same page offers the sign-in to the person at the screen too.
    expect(button('Sign in at auth.kestreldesk.com')).toBeDefined()
    expect(button('Let the Admin sign in')).toBeUndefined()
  })
  test('a refused prepare says why in a sentence of ours and keeps the page where it was, with the name to fix', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockRejectedValueOnce(new AgentError('invalid', 'raw words'))
    await show()
    await check()
    await press('Sign in at auth.kestreldesk.com')
    expect(notice()?.textContent).toContain('That name is already used by another tool, or you have reached the limit of 20. Choose a different name.')
    expect(notice()?.textContent).not.toContain('raw words')
    expect(fake.startSignIn).not.toHaveBeenCalled()
    await press('Edit name')
    await fill('connect-name', 'Kestrel Desk')
    fake.prepare.mockResolvedValue(conn({ slug: 'kestreldesk', name: 'Kestrel Desk' }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare.mock.calls[1]![0]).toMatchObject({ slug: 'kestreldesk', name: 'Kestrel Desk' })
  })
  test('a name the hub would refuse is held at the screen: no action is offered until it can be saved', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    await press('Edit name')
    await fill('connect-name', 'Slack')
    expect(text()).toContain('Inhouse already uses that name.')
    expect(button('Sign in at auth.kestreldesk.com')?.disabled).toBe(true)
    expect(button('Let the Admin sign in')?.disabled).toBe(true)
  })
  test('a login server that needs a registered app asks for its ID and secret, write-only, and saves them before it goes to sign in', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'signin_needs_app' }))
    fake.prepare.mockResolvedValue(conn())
    fake.giveCredential.mockResolvedValue(undefined)
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    expect(field('connect-client-secret').type).toBe('password')
    expect(button('Save app and sign in at auth.kestreldesk.com')?.disabled).toBe(true)
    await fill('connect-client-id', 'app-123')
    await fill('connect-client-secret', 'CANARY-secret-9')
    await press('Save app and sign in at auth.kestreldesk.com')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'client', clientId: 'app-123', clientSecret: 'CANARY-secret-9' })
    expect(fake.leave).toHaveBeenCalled()
    expect(host.innerHTML).not.toContain('CANARY-secret-9')
  })
})

describe('an API key', () => {
  const KEY = 'CANARY-key-7f3a'
  const keyed = async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    await show()
    await check('https://mcp.ledgerline.io/mcp')
  }
  test('the field is write-only (dots, no reveal, nothing the browser fills), and where the key goes is shown', async () => {
    await keyed()
    const f = field('connect-key')
    expect(f.type).toBe('password')
    expect(f.autocomplete).toBe('off')
    expect([...host.querySelectorAll('button')].map(b => label(b) + (b.getAttribute('aria-label') ?? '')).join(' ')).not.toMatch(/show|reveal|view|copy key|eye/i)
    expect(text()).toContain('Authorization: Bearer <key>')
    expect(text()).toContain('Only sent to')
    expect(text()).toContain('mcp.ledgerline.io')
    expect(text()).toContain('Paste it once. We check it with Ledgerline before saving, and no one can view it after that.')
    expect(button('Check and save key')?.disabled).toBe(true)
  })
  test('Check and save key prepares the connection with the key\'s place, sends the key to the credential route alone, and the key is nowhere on the page after', async () => {
    await keyed()
    fake.prepare.mockResolvedValue(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }), state: 'waiting_key' }))
    fake.giveCredential.mockResolvedValue(undefined)
    fake.read.mockResolvedValue(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await fill('connect-key', KEY)
    await press('Check and save key')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: 'ledgerline', binding: { transport: 'https', path: 'key', key: { header: 'Authorization', prefix: 'Bearer ' } } })
    expect(JSON.stringify(fake.prepare.mock.calls)).not.toContain(KEY)
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:ledgerline', { kind: 'key', key: KEY })
    expect(host.innerHTML).not.toContain(KEY)
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(sessionStorage.length + localStorage.length).toBeLessThanOrEqual(0)
    // On to the review.
    expect(step('review').getAttribute('data-state')).toBe('now')
  })
  test('the place can be edited before the first save, and a header the hub would refuse holds the save', async () => {
    await keyed()
    await press('Edit where the key goes')
    await fill('connect-key-header', 'X-Api-Key')
    await fill('connect-key-prefix', '')
    expect(text()).toContain('X-Api-Key: <key>')
    await fill('connect-key', KEY)
    expect(button('Check and save key')?.disabled).toBe(false)
    await fill('connect-key-header', 'Host')
    expect(text()).toContain("That header can't carry a key.")
    expect(button('Check and save key')?.disabled).toBe(true)
  })
  test('a key the tool refuses says so in one sentence and the page stays on the key step, still without the key shown', async () => {
    await keyed()
    fake.prepare.mockResolvedValue(conn({ path: 'key', state: 'waiting_key' }))
    fake.giveCredential.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'credential_rejected' }))
    await fill('connect-key', KEY)
    await press('Check and save key')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'key', key: KEY })
    expect(field('connect-key').value, 'the field empties as it is sent, even when refused').toBe('')
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.credential_rejected)
    expect(notice()?.textContent).toContain('Check you copied all of it, then try again.')
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(fake.read).not.toHaveBeenCalled()
  })
  test('Let the Admin add it prepares it for them with no key given', async () => {
    await keyed()
    fake.prepare.mockResolvedValue(conn({ path: 'key', state: 'waiting_key', adminMaySignIn: true }))
    await press('Let the Admin add it')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ adminMaySignIn: true, binding: { path: 'key' } })
    expect(fake.giveCredential).not.toHaveBeenCalled()
    expect(text()).toContain('Waiting for your Admin to add the key.')
  })
})

describe('no sign-in needed', () => {
  test('an address that answers openly goes straight to the review, with no card between', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'open', era: 'modern' }))
    fake.prepare.mockResolvedValue(conn({ path: 'none', state: 'needs_review', destinations: destinations() }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await show()
    await check()
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ binding: { transport: 'https', path: 'none' } })
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect(step('signin').textContent).toContain('No sign-in needed.')
    expect(host.querySelector('[data-tool="list_tickets"]')).not.toBeNull()
  })
  test('when its name can\'t be saved the step opens to fix it, and Continue goes to the review', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'open', destinations: destinations({ mcp: 'https://slack.example.com/mcp' }) }))
    await show()
    await check('https://slack.example.com/mcp')
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(text()).toContain('goes straight to the review')
    expect(button('Continue to the tools')?.disabled).toBe(true)
    await press('Edit name')
    await fill('connect-name', 'Example')
    fake.prepare.mockResolvedValue(conn({ path: 'none', state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await press('Continue to the tools')
    expect(step('review').getAttribute('data-state')).toBe('now')
  })
})

describe('review the tools', () => {
  const reviewing = async (tools = TICKETS) => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(tools))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
  }
  test('a connection that needs its review opens there: reads and writes in two lists by the server\'s own hint, the tally and the snapshot time', async () => {
    await reviewing()
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(step('review').getAttribute('data-state')).toBe('now')
    const heads = [...host.querySelectorAll('[data-step="review"] h3')].map(h => h.textContent)
    expect(heads).toEqual(['Review the 4 tools Kestreldesk offers', 'Reads 2', 'Writes 2'])
    const boxes = Object.fromEntries([...host.querySelectorAll('[data-tool]')].map(r => [r.getAttribute('data-tool'), r.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')]))
    expect(boxes).toEqual({ get_ticket: 'true', list_tickets: 'true', close_ticket: 'false', send_reply: 'false' })
    expect(text()).toContain('2 reads, 2 writes')
    expect(text()).toContain('Check the ones that only read. The rest are writes, and a write always asks an admin first.')
    expect(text()).toContain('Taken today at')
  })
  test('a row opens to the exact text the agent reads, word for word and as plain text, and what it can be given', async () => {
    await reviewing([tool('x', { readOnlyHint: true, description: 'Lists <b>tickets</b> [a link](https://evil.example).\n  Keeps   spacing.', inputSchema: { properties: { status: { enum: ['open'] } } } })])
    expect(host.querySelector('[data-model-text]')).toBeNull()
    await press('Show what the agent reads for x')
    const shown = host.querySelector('[data-model-text]')!
    expect(shown.textContent).toBe('Lists <b>tickets</b> [a link](https://evil.example).\n  Keeps   spacing.')
    expect(shown.querySelector('b, a')).toBeNull()
    expect(host.querySelector('[data-step="review"] a')).toBeNull()
    expect(text()).toContain('What it can be given')
    expect(text()).toContain('status?  "open"')
    await press('Hide what the agent reads for x')
    expect(host.querySelector('[data-model-text]')).toBeNull()
  })
  test('the boxes decide: unchecking a read and checking a write change the tally and what Confirm sends, and no row moves', async () => {
    await reviewing()
    const before = [...host.querySelectorAll('[data-tool]')].map(r => r.getAttribute('data-tool'))
    await press('list_tickets: only reads')
    await press('send_reply: only reads')
    expect([...host.querySelectorAll('[data-tool]')].map(r => r.getAttribute('data-tool'))).toEqual(before)
    expect(text()).toContain('2 reads, 2 writes')
    await press('close_ticket: only reads')
    expect(text()).toContain('3 reads, 1 write')
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    const [id, body] = fake.confirmTools.mock.calls[0]!
    expect(id).toBe('mcp:kestreldesk')
    expect(body.generation).toBe(2)
    expect(body.ifRev).toBe(3)
    expect(Object.fromEntries(body.tools.map((t: { name: string; mode: string }) => [t.name, t.mode]))).toEqual({ get_ticket: 'read', list_tickets: 'write', close_ticket: 'read', send_reply: 'read' })
    for (const t of body.tools as { name: string; defHash: string }[]) expect(t.defHash).toBe(TICKETS.find(x => x.name === t.name)!.defHash)
  })
  test('Confirm leads to Connected with what was confirmed; Back to Tools goes to the list', async () => {
    await reviewing()
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect([...host.querySelectorAll('[data-step]')].map(s => s.getAttribute('data-state'))).toEqual(['done', 'done', 'done', 'now'])
    expect(step('connected').textContent).toContain('Your Inhouse agent can read Kestreldesk now. Its 2 writes will ask an admin each time.')
    expect(step('connected').textContent).toContain('2 tools')
    expect(step('connected').textContent).toContain('by Sam')
    expect(step('review').textContent).toContain('2 reads, 2 writes confirmed.')
    await press('Back to Tools')
    expect(useUi.getState().page).toBe('apps')
  })
  test('a list that changed meanwhile (a conflict) is read again, the sentence says so, and the next Confirm is on what is there now', async () => {
    await reviewing()
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.tools.mockResolvedValueOnce({ ...snapshot([tool('only_one', { readOnlyHint: true })]), generation: 5, rev: 9 })
    await press('Confirm and connect')
    expect(notice()?.textContent).toContain("The tool's list changed while you were reviewing it. It's been read again.")
    expect(host.querySelector('[data-tool="only_one"]')).not.toBeNull()
    expect(host.querySelector('[data-tool="list_tickets"]')).toBeNull()
    fake.confirmTools.mockResolvedValue({ rev: 10 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[1]![1]).toMatchObject({ generation: 5, ifRev: 9, tools: [{ name: 'only_one', mode: 'read' }] })
  })
  test('tools the hub left out are counted and never listed or sent', async () => {
    await reviewing([...TICKETS, tool('hidden_one', { hidden: 'rejected', readOnlyHint: true }), tool('gone_one', { hidden: 'gone' })])
    expect(host.querySelector('[data-tool="hidden_one"]')).toBeNull()
    expect(text()).toContain("2 more tools are left out because they didn't pass our checks.")
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[0]![1].tools.map((t: { name: string }) => t.name).sort()).toEqual(['close_ticket', 'get_ticket', 'list_tickets', 'send_reply'])
  })
  test('a snapshot that can\'t be read says so and can be read again; a list with nothing to confirm says so', async () => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'We couldn\'t save that. Try again in a moment.'))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("We couldn't read the tools")
    fake.tools.mockResolvedValueOnce(snapshot([]))
    await press('Read the tools again')
    expect(text()).toContain('Kestreldesk offers no tools we can list.')
    expect(button('Confirm and connect')).toBeUndefined()
  })
})

describe('a connection that is already there', () => {
  test('waiting for a login opens at the sign-in step; waiting for a key opens at the key step with no place to edit', async () => {
    fake.read.mockResolvedValueOnce(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(button('Sign in at auth.kestreldesk.com')).toBeDefined()
    expect(button('Let the Admin sign in')).toBeUndefined()
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', state: 'needs_key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    useUi.setState({ connectKey: 'ledgerline' })
    await show()
    expect(field('connect-key').type).toBe('password')
    expect(text()).toContain('Where the tool expects it')
    expect(button('Edit')).toBeUndefined()
  })
  test('Sign in from a prepared connection starts the sign-in for that one, with no second prepare', async () => {
    fake.read.mockResolvedValue(conn({ state: 'sign_in_again' }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/a')
  })
  test('a live connection opens at Connected with the counts it has confirmed', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot([tool('a', { mode: 'read' }), tool('b', { mode: 'read' }), tool('c', { mode: 'write' }), tool('d', { mode: 'off' })]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').getAttribute('data-state')).toBe('now')
    expect(step('connected').textContent).toContain('Its 1 write will ask an admin each time.')
    expect(step('connected').textContent).not.toContain('Connected Today')
  })
  test('a link to one that can\'t be opened keeps the link and says why, with a way back to the start', async () => {
    fake.read.mockRejectedValue(new AgentError('not_found', 'x'))
    useUi.setState({ connectKey: 'gone' })
    await show()
    expect(notice()?.textContent).toContain("We can't find that connection. It may have been removed.")
    expect(host.querySelector('input')).toBeNull()
    await press('Connect a tool')
    expect(useUi.getState().connectKey).toBe('')
  })
  test('going back to the address starts the page again, with nothing left from the last connection', async () => {
    fake.read.mockResolvedValue(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await act(async () => useUi.setState({ connectKey: '' }))
    await flush()
    expect(step('address').getAttribute('data-state')).toBe('now')
    expect(host.querySelector('h1')?.textContent).toBe('Connect a tool')
  })
})

describe('no MCP server: the built connector choice', () => {
  const NOT_MCP = found({ outcome: 'not_mcp', reason: 'not_mcp', destinations: destinations({ mcp: 'https://parcelwise.com' }) })
  const choose = async () => {
    fake.detect.mockResolvedValue(NOT_MCP)
    await show()
    await check('https://parcelwise.com')
  }
  test('it says there is no MCP server and how the connector is made, and offers Start and Not now', async () => {
    await choose()
    expect(text()).toContain('Parcelwise has no MCP server.')
    expect(text()).toContain('Your coding agent writes it from the connector kit.')
    expect(text()).toContain('Anything unmarked counts as a write.')
    expect(text()).toContain('Kept by Inhouse. The connector never holds it.')
    expect(button('Start a built connector')).toBeDefined()
    expect(notice()).toBeNull()
  })
  test('Start a built connector asks for a connector binding named for the tool, and says it is filed', async () => {
    await choose()
    fake.prepare.mockResolvedValue(conn({ id: 'mcp:parcelwise', slug: 'parcelwise', name: 'Parcelwise', transport: 'connector', connector: 'parcelwise', path: 'key', destinations: null, state: 'waiting_key' }))
    await press('Start a built connector')
    expect(fake.prepare).toHaveBeenCalledWith({ slug: 'parcelwise', name: 'Parcelwise', about: '', adminMaySignIn: false, binding: { transport: 'connector', connector: 'parcelwise', settings: {} } })
    expect(text()).toContain('The job is filed.')
    expect(text()).toContain('it shows under Being connected on the Tools page until it\'s ready.')
    expect(button('Start a built connector')).toBeUndefined()
  })
  test('a refusal (not built yet) says so and files nothing; Not now goes back to the address', async () => {
    await choose()
    fake.prepare.mockRejectedValue(new AgentError('unavailable', 'x', { reason: 'not_built' }))
    await press('Start a built connector')
    expect(notice()?.textContent).toContain("Built connectors aren't ready yet.")
    expect(text()).not.toContain('The job is filed.')
    await press('Not now')
    expect(step('address').getAttribute('data-state')).toBe('now')
    expect(notice()).toBeNull()
  })
})
