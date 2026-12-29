// @vitest-environment jsdom
// The connect dialog, rendered. Ways it could break, written first:
//  - a refusal (each reason on the fixed list, a switch that's off, a route not built) shows nothing, or another sentence, or text from the server;
//  - the sign-in step names its host after the button, or the button doesn't name it, or the browser leaves for a page that isn't https;
//  - the key field can be revealed, shows what was typed again, or the key appears anywhere on the page after it's saved;
//  - the review sends a tool the person didn't see, or a different mark than the boxes, or doesn't show the model's text word for word;
//  - the built connector choice files nothing, or says it worked when it was refused;
//  - a Member gets the field, or the page opens before it knows who is looking;
//  - a connection already prepared (a sign-in's return, a link) opens at the wrong step, or says nothing when it can't be opened;
//  - a chat card's address is checked before the Admin's click, or connects without the page saying Inhouse doesn't know it, or
//    answers the card for another connection.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import type { ConnectReasonCode } from '../../../../shared/connect-reasons'
import type { ConnectionDetail, ConnectionTool, ConnectionToolsAnswer, DetectAnswer } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { CATALOG } from '../../../../shared/catalog'

const fake = vi.hoisted(() => ({
  detect: vi.fn(), prepare: vi.fn(), answerQuestion: vi.fn(), read: vi.fn(), startSignIn: vi.fn(), giveCredential: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(), setTrusted: vi.fn(), retry: vi.fn(),
  draftAbout: vi.fn(), update: vi.fn(),
  leave: vi.fn(), clipboard: vi.fn(),
  /** The open questions route 140 lists: the chat card's own, unless a test settles it. */
  questions: vi.fn(),
  me: { name: 'Sam', can: { editTechnical: true } } as { name: string; can: { editTechnical: boolean } } | null,
  demo: null as object | null,
  /** The page's live notice listeners, by list. */
  changed: new Map<string, Set<() => void>>(),
  /** The people the page reads for the Admins a Member is told to ask. */
  data: { people: { members: [{ id: 'm_sam', name: 'Sam Mercer', role: 'admin', status: 'active' }] } },
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me, read: () => fake.data,
    onChanged: (lists: string[], fn: () => void) => {
      for (const l of lists) fake.changed.set(l, (fake.changed.get(l) ?? new Set()).add(fn))
      return () => { for (const l of lists) fake.changed.get(l)?.delete(fn) }
    }, retry: fake.retry, answerQuestion: fake.answerQuestion, questions: fake.questions,
    connections: { detect: fake.detect, prepare: fake.prepare, read: fake.read, startSignIn: fake.startSignIn, giveCredential: fake.giveCredential, tools: fake.tools, confirmTools: fake.confirmTools, setTrusted: fake.setTrusted, draftAbout: fake.draftAbout, update: fake.update },
  },
  get demo() { return fake.demo },
  now: () => Date.now(),
}))
vi.mock('./leave', () => ({ leaveFor: fake.leave }))
// A known server's settings for Parcelwise's address alone, to show a built connector never carries them (the hub refuses any on one).
vi.mock('./known-servers', async importOriginal => ({ ...(await importOriginal<typeof import('./known-servers')>()), settingsFor: (e: string) => (e.includes('parcelwise') ? { plain_tools: 'a=b' } : {}) }))
vi.mock('../../../state/store', async () => {
  const { create } = await import('zustand')
  type Toast = { text: string; icon?: string }
  const useUi = create<{
    connectKey: string; connectEntry: string; page: string; chat?: string; appKey?: string; toolTab?: string | null; prefill?: string; toasts: Toast[]
    go: (page: string, extra?: { connectKey?: string }) => void; openChat: (id: string) => void; showToast: (text: string, opts?: { icon?: string }) => void
    patch: (p: { connectEntry?: string }) => void; newChat: (prefill?: string) => void
  }>(set => ({
    connectKey: '', connectEntry: '', page: 'connect', toasts: [], go: (page, extra) => set({ page, ...extra }), openChat: id => set({ page: 'chats', chat: id }),
    patch: p => set(p), newChat: prefill => set({ page: 'chats', prefill }),
    showToast: (text, opts) => set(s => ({ toasts: [...s.toasts, { text, icon: opts?.icon }] })),
  }))
  return { useUi }
})

const { ConnectTool } = await import('./index')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { useUi } = await import('../../../state/store')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const hash = (n: number): string => n.toString(16).padStart(64, '0')
const destinations = (o: Partial<DetectAnswer['destinations']> = {}): DetectAnswer['destinations'] => ({
  mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null, ...o,
})
const SIGNIN = destinations({ issuer: 'https://auth.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token' })
const found = (o: Partial<DetectAnswer>): DetectAnswer => ({ outcome: 'signin', reason: null, era: null, destinations: SIGNIN, connector: null, ...o })
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestreldesk', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: SIGNIN,
  era: null, settings: {}, trusted: false, paused: false, state: 'waiting_signin', list: null, ...o,
})
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `kestreldesk_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null,
  class: o.readOnlyHint === true ? 'read' : 'write', start: (o.hidden ?? null) !== null ? null : o.readOnlyHint === true ? 'read' : 'ask', ...o,
})
const NOW = Date.now()
const snapshot = (tools: ConnectionTool[]): ConnectionToolsAnswer => ({
  generation: 2, rev: 3, list: { fetchedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, ttlMs: 60_000, complete: true }, manifest: false, tools,
})
const TICKETS = [
  tool('list_tickets', { readOnlyHint: true, description: 'Lists helpdesk tickets, newest first.\nReturns id, subject and status.', inputSchema: { properties: { status: { enum: ['open', 'solved'] }, limit: { type: 'number' } }, required: [] } }),
  tool('get_ticket', { readOnlyHint: true }), tool('send_reply', { readOnlyHint: false }), tool('close_ticket', { readOnlyHint: false }),
]
/** Every tool confirmed at its text, at the level the hub started it: a connection reviewed again after connect. */
const confirmed = (tools: ConnectionTool[]) => tools.map(t => ({ ...t, confirmedHash: t.defHash, mode: t.start ?? t.mode }))

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.answerQuestion, fake.detect, fake.prepare, fake.read, fake.startSignIn, fake.giveCredential, fake.tools, fake.confirmTools, fake.setTrusted, fake.retry, fake.leave, fake.clipboard, fake.update]) f.mockReset()
  // No draft unless a test gives one: the field stays empty, as when the model fails.
  fake.draftAbout.mockReset().mockRejectedValue(new AgentError('unavailable', 'No draft.'))
  fake.me = { name: 'Sam', can: { editTechnical: true } }
  fake.questions.mockReset().mockResolvedValue([{ id: 'q_CCCCCCCCCCCCCCCCCCCCCC', state: 'open' }])
  useUi.setState({ connectKey: '', connectEntry: '', page: 'connect' })
  sessionStorage.clear()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: fake.clipboard.mockResolvedValue(undefined) }, configurable: true })
  // A row's description measures its line (ToolDescription); jsdom lays nothing out, so no line is cut.
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

// The dialog portals to the page's body, outside the host.
const page = () => document.body
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const show = async () => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(ConnectTool)))); await flush() }
const text = () => page().textContent ?? ''
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('')
const button = (name: string | RegExp): HTMLButtonElement | undefined =>
  [...page().querySelectorAll('button')].find(b => (typeof name === 'string' ? label(b) === name || b.getAttribute('aria-label') === name : name.test(label(b)) || name.test(b.getAttribute('aria-label') ?? '')))
const press = async (name: string | RegExp) => {
  const b = button(name)
  if (!b) throw new Error(`no button ${String(name)}: ${[...page().querySelectorAll('button')].map(x => label(x) || x.getAttribute('aria-label')).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}
const field = (id: string): HTMLInputElement => page().querySelector<HTMLInputElement>(`#${id}`)!
const fill = async (id: string, value: string) => {
  const el = field(id)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
/** Pastes an address and checks it. */
const check = async (url = 'https://mcp.kestreldesk.com/mcp') => { await fill('connect-address', url); await press('Continue') }
const notice = () => page().querySelector('[data-connect-notice]')
/** The points on what the connector may do, icon names left out. */
const points = (at: Element) => [...at.querySelectorAll('[data-points] [data-row]')].map(p => [p.getAttribute('data-row'), p.lastElementChild!.textContent])
const step = (id: string) => page().querySelector(`[data-step="${id}"]`)!
/** A level's switch by its name (a row's "Permission for <title>", a group's "Permission for all reads"). */
const levelSwitch = (name: string) => [...page().querySelectorAll<HTMLElement>('[role="radiogroup"]')].find(b => b.getAttribute('aria-label') === name)!
const pickLevel = async (name: string, level: string) => {
  await act(async () => { levelSwitch(name).querySelector<HTMLElement>(`[aria-label="${level}"]`)!.click() })
  await flush()
}

describe('who sees it', () => {
  test('nothing before it knows who is looking; a Member is told to ask an admin and gets no field', async () => {
    fake.me = null
    await show()
    expect(host.innerHTML).toBe('')
    expect(page().querySelector('[role="dialog"]')).toBeNull()
    fake.me = { name: 'Dana', can: { editTechnical: false } }
    await act(async () => root.unmount()); root = createRoot(host)
    await show()
    expect(text()).toContain('Only an admin can connect one. Ask Sam.')
    expect(page().querySelector('input')).toBeNull()
    expect(fake.detect).not.toHaveBeenCalled()
  })
  test('the demo gives a sample Admin the same dialog, says it skips the sign-in, and connects without leaving the page', async () => {
    fake.demo = {}
    try {
      fake.detect.mockResolvedValue(found({}))
      fake.prepare.mockResolvedValue(conn())
      fake.startSignIn.mockResolvedValue({ authorizeUrl: '', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
      fake.confirmTools.mockResolvedValue({ rev: 4 })
      fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
      fake.tools.mockResolvedValue(snapshot(TICKETS))
      await show()
      expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Add a connector by address')
      await check()
      expect(page().querySelector('[data-demo-signin]')?.textContent).toBe('This is a demo, so it skips the sign-in and connects sample data.')
      await press('Sign in to Kestreldesk')
      await flush()
      expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
      expect(fake.leave).not.toHaveBeenCalled()
      expect(step('connected').querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
    } finally { fake.demo = null }
  })
  test('outside the demo the sign-in is not skipped, and nothing says it is', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    expect(page().querySelector('[data-demo-signin]')).toBeNull()
    expect(button('Sign in to Kestreldesk')).toBeDefined()
  })
  test('Escape closes the dialog back to the Tools list; with a question open over it, Escape is the question\'s', async () => {
    await show()
    expect(page().querySelector('[role="dialog"]')).not.toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(useUi.getState().page).toBe('apps')
    useUi.setState({ page: 'connect' })
    const question = document.createElement('div'); question.setAttribute('role', 'dialog'); document.body.append(question)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(useUi.getState().page).toBe('connect')
    question.remove()
  })
  test('an Admin gets the dialog on its address view, titled for adding by address, with where to find the address', async () => {
    await show()
    const steps = [...page().querySelectorAll('[data-step]')].map(s => [s.getAttribute('data-step'), s.getAttribute('data-state')])
    expect(steps).toEqual([['address', 'now']])
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Add a connector by address')
    expect(text()).toContain("For a tool that isn't in the list. Paste the MCP address from its settings or help pages.")
    expect(button('Cancel')).toBeDefined()
  })
})

describe('checking the address', () => {
  test('the pasted address goes to detect as the exact https address; while it is asked the field stands still and one line names the host', async () => {
    let answer!: (d: DetectAnswer) => void
    fake.detect.mockReturnValue(new Promise<DetectAnswer>(r => { answer = r }))
    await show()
    await fill('connect-address', 'mcp.kestreldesk.com/mcp')
    await press('Continue')
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.kestreldesk.com/mcp')
    expect(field('connect-address').readOnly).toBe(true)
    expect(text()).toContain('Asking mcp.kestreldesk.com what it needs. No login is sent.')
    expect(button('Checking')?.disabled).toBe(true)
    await act(async () => answer(found({})))
    await flush()
    expect(page().querySelector('[role="status"]')?.textContent ?? '').not.toContain('Asking')
  })
  test('an address that is not https, or has a # part, is refused in words and never sent; a query is part of the address', async () => {
    await show()
    for (const bad of ['', 'http://mcp.kestreldesk.com/mcp']) {
      await check(bad)
      expect(page().querySelector('#connect-address-error')?.textContent, bad).toBe('Use a full address that starts with https://')
      expect(field('connect-address').getAttribute('aria-describedby'), bad).toContain('connect-address-error')
    }
    await check('https://mcp.kestreldesk.com/mcp#x')
    expect(text()).toContain('Paste the address without anything after a #.')
    expect(fake.detect).not.toHaveBeenCalled()
    await check('https://mcp.kestreldesk.com/mcp?project=a')
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.kestreldesk.com/mcp?project=a')
  })
  test('an address the server moved says so before anyone signs in, and the moved one is the one prepared; the same address says nothing', async () => {
    fake.detect.mockResolvedValueOnce(found({ destinations: { ...SIGNIN, mcp: 'https://mcp.kestreldesk.com/mcp/' } }))
    await show()
    await check('https://mcp.kestreldesk.com/mcp')
    expect(page().querySelector('[data-address-moved]')?.textContent).toBe('That address moved to mcp.kestreldesk.com/mcp/, so that\'s the one Inhouse will use.')
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize', host: 'auth.kestreldesk.com', expiresAt: { iso: '2026-12-08T10:00:00.000Z', ms: 0 } })
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ binding: { destinations: { mcp: 'https://mcp.kestreldesk.com/mcp/' } } })
  })
  test('each reason on the fixed list reaches the screen as its sentence and its short name, from the API\'s refusal; the control: no notice before the click', async () => {
    await show()
    expect(notice()).toBeNull()
    for (const reason of Object.keys(CONNECT_REASON_TEXT) as ConnectReasonCode[]) {
      fake.detect.mockRejectedValueOnce(new AgentError('invalid', 'Server said: leak', { reason }))
      await check()
      const n = notice()
      // One that isn't open yet says it in its heading alone.
      expect(n?.textContent, reason).toContain(reason === 'not_approved' ? "This connector isn't available yet" : CONNECT_REASON_TEXT[reason])
      // The short name is for the team: in Copy details only, never printed on the notice.
      expect(n?.textContent, reason).not.toContain(reason)
      expect(n?.textContent, reason).not.toContain('leak')
      expect(field('connect-address').value, 'the address stays to fix').toBe('https://mcp.kestreldesk.com/mcp')
    }
  })
  test('a blocked answer shows its reason\'s sentence; a failing network says so in our words', async () => {
    fake.detect.mockResolvedValueOnce(found({ outcome: 'blocked', reason: 'firewall_page' }))
    await show()
    await check()
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.firewall_page)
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
  test('the found tool has one button to it, and the sign-in page is named right under it before anyone leaves', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Kestreldesk')
    // Detect answered the address asked: no moved line.
    expect(page().querySelector('[data-address-moved]')).toBeNull()
    const body = step('signin')
    expect(body.getAttribute('data-state')).toBe('now')
    expect(body.querySelector('[data-fact="address"]')?.textContent).toContain('mcp.kestreldesk.com/mcp')
    expect(body.querySelector('[data-signin-host]')?.textContent).toBe('You sign in at auth.kestreldesk.com. Your password stays with Kestreldesk.')
    // Not a connector Inhouse knows: what it reads is said without naming any of it.
    expect(points(body)).toEqual([['reads', 'Reads what your tasks need'], ['asks', 'Asks you before it changes anything']])
    // One main button, which names the connector.
    expect([...body.querySelectorAll('[data-main]')].map(label)).toEqual(['Sign in to Kestreldesk'])
    expect([...page().querySelectorAll('[data-step]')].map(s => s.getAttribute('data-step'))).toEqual(['signin'])
    expect(fake.prepare).not.toHaveBeenCalled()
  })
  test('a sign-in another host finishes names that host, and goes on only once the Admin says they know it', async () => {
    const split = { ...SIGNIN, token: 'https://tokens.example.net/token' }
    fake.detect.mockResolvedValue(found({ destinations: split }))
    fake.prepare.mockResolvedValue(conn({ destinations: split }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    expect(step('signin').querySelector('[data-other-hosts]')?.textContent).toBe('You sign in at auth.kestreldesk.com, but tokens.example.net gets the sign-in and could use that account.I know tokens.example.net and trust it with this account')
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(true)
    await press('Sign in to Kestreldesk')
    expect(fake.prepare).not.toHaveBeenCalled()
    await act(async () => { step('signin').querySelector<HTMLElement>('[data-other-hosts] [role="checkbox"]')!.click() })
    await press('Sign in to Kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
  })
  test("the team's own app is saved for such a sign-in only once the Admin says they know the host; a tick for one host never holds for another", async () => {
    const at = (h: string) => found({ outcome: 'signin_needs_app', destinations: { ...SIGNIN, token: `https://${h}/token` } })
    fake.detect.mockResolvedValueOnce(at('tokens.example.net')).mockResolvedValueOnce(at('other.example.org'))
    const save = () => button(/^Save app and sign in/)!
    const tick = () => step('signin').querySelector<HTMLElement>('[data-other-hosts] [role="checkbox"]')!
    await show()
    await check()
    await press('Add ID and secret')
    await fill('connect-client-id', 'client-1')
    expect(save().disabled).toBe(true)
    await act(async () => { tick().click() })
    expect(save().disabled).toBe(false)
    await press('Change')
    await check()
    await press('Add ID and secret')
    await fill('connect-client-id', 'client-1')
    expect(tick().getAttribute('aria-checked')).toBe('false')
    expect(save().disabled).toBe(true)
  })
  test('Sign in prepares the connection from what was found, remembers which one, and goes to the address the hub gave', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    await press('Sign in to Kestreldesk')
    expect(fake.prepare).toHaveBeenCalledWith({
      slug: 'kestreldesk', name: 'Kestreldesk', about: '',
      binding: { transport: 'https', path: 'signin', destinations: SIGNIN, settings: {} },
    })
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
    // The return comes back to the dialog, not the tool's page.
    expect(sessionStorage.getItem('inhouse.connect-dialog')).toBe('kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
    expect(useUi.getState().connectKey).toBe('kestreldesk')
  })
  test("a connection an earlier try left half-way stays on the sign-in step while the browser leaves: no stale \"Signed in\" or \"Reading its actions\"", async () => {
    fake.detect.mockResolvedValue(found({}))
    // The hub joins the old record: signed in at the last try, its tools never read.
    fake.prepare.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    await press('Sign in to Kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize')
    // The dialog waits for the sign-in.
    expect([...page().querySelectorAll('[data-step]')].map(x => x.getAttribute('data-step'))).toEqual(['signin'])
    expect(page().querySelector('[data-waiting]')?.textContent).toContain('Finish signing in on the Kestreldesk page')
    expect(page().querySelector('[data-waiting]')?.textContent).toContain('Opening auth.kestreldesk.com')
    // The dialog is named as its heading reads.
    expect(page().querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(page().querySelector('[role="dialog"] h2')?.textContent)
    expect(page().querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Connect Kestreldesk')
    expect(text()).not.toContain('Signed in at')
    expect(text()).not.toContain('Reading its actions')
    expect(fake.tools).not.toHaveBeenCalled()
  })
  test('an address that is not https is never gone to, and a refused start says so in words', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValueOnce({ authorizeUrl: 'javascript:alert(1)', host: 'x', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    await press('Sign in to Kestreldesk')
    expect(fake.leave).not.toHaveBeenCalled()
    expect(notice()?.textContent).toContain('Something went wrong. Try again.')
    fake.startSignIn.mockRejectedValueOnce(new AgentError('unavailable', 'x', { reason: 'not_built' }))
    await press('Sign in to Kestreldesk')
    expect(notice()?.textContent).toContain("Signing in from here isn't ready yet.")
    expect(fake.leave).not.toHaveBeenCalled()
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(false)
  })
  test('a refused prepare says why in a sentence of ours and keeps the page where it was, with the name to fix', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockRejectedValueOnce(new AgentError('invalid', 'raw words'))
    await show()
    await check()
    await press('Sign in to Kestreldesk')
    expect(notice()?.textContent).toContain("We couldn't set that up. Check the name and the address, then try again.")
    expect(notice()?.textContent).not.toContain('raw words')
    expect(fake.startSignIn).not.toHaveBeenCalled()
    await press('Edit name')
    await fill('connect-name', 'Kestrel Desk')
    fake.prepare.mockResolvedValue(conn({ slug: 'kestreldesk', name: 'Kestrel Desk' }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await press('Sign in to Kestrel Desk')
    expect(fake.prepare.mock.calls[1]![0]).toMatchObject({ slug: 'kestreldesk', name: 'Kestrel Desk' })
  })
  test('a name the hub would refuse is held at the screen: no action is offered until it can be saved', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    await press('Edit name')
    await fill('connect-name', 'Slack')
    expect(text()).toContain('Inhouse already uses that name.')
    expect(button('Sign in to Slack')?.disabled).toBe(true)
  })
  test("Slack's own address is savable as pasted: named Slack workspace, no error, Sign in on", async () => {
    fake.detect.mockResolvedValue(found({ destinations: destinations({ mcp: 'https://mcp.slack.com/mcp' }) }))
    await show()
    await check('https://mcp.slack.com/mcp')
    expect(text()).toContain('Slack workspace')
    expect(page().querySelector('#connect-name-problem')).toBeNull()
    expect(button(/^Sign in to/)?.disabled).toBe(false)
  })
  test('a pasted address whose name is reserved opens the name fields with the reason, never a silently held button', async () => {
    fake.detect.mockResolvedValue(found({ destinations: destinations({ mcp: 'https://mcp.code.example.com/mcp' }) }))
    await show()
    await check('https://mcp.code.example.com/mcp')
    expect(field('connect-name').value).toBe('Code')
    expect(page().querySelector('#connect-name-problem')?.textContent).toBe('Inhouse already uses that name.')
    expect(button(/^Sign in to/)?.disabled).toBe(true)
    // The first keystroke that makes it valid must not close the field under the person's hands.
    await fill('connect-name', 'Code r')
    expect(page().querySelector('#connect-name-problem')).toBeNull()
    expect(field('connect-name').value).toBe('Code r')
    await fill('connect-name', 'Code review')
    expect(field('connect-name').value).toBe('Code review')
    expect(page().querySelector('#connect-name-problem')).toBeNull()
    expect(button(/^Sign in to/)?.disabled).toBe(false)
  })
  test('a login server that needs a registered app asks for its ID and secret, write-only, and saves them before it goes to sign in', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'signin_needs_app' }))
    fake.prepare.mockResolvedValue(conn())
    fake.giveCredential.mockResolvedValue(undefined)
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    // Step 1 shows where to register the app; its ID and secret are pasted at step 2.
    await press('Add ID and secret')
    expect(field('connect-client-secret').type).toBe('password')
    expect(button('Save app and sign in at auth.kestreldesk.com')?.disabled).toBe(true)
    await fill('connect-client-id', 'app-123')
    await fill('connect-client-secret', 'CANARY-secret-9')
    await press('Save app and sign in at auth.kestreldesk.com')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'client', clientId: 'app-123', clientSecret: 'CANARY-secret-9' })
    expect(fake.leave).toHaveBeenCalled()
    expect(page().innerHTML).not.toContain('CANARY-secret-9')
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
    expect(f.autocomplete).toBe('new-password')
    expect([...page().querySelectorAll('button')].map(b => label(b) + (b.getAttribute('aria-label') ?? '')).join(' ')).not.toMatch(/show|reveal|view|copy key|eye/i)
    expect(text()).toContain('Authorization: Bearer <key>')
    expect(text()).toContain('Only sent to')
    expect(text()).toContain('mcp.ledgerline.io')
    expect(text()).toContain('Checked with Ledgerline before saving. No one can view it after.')
    expect(button('Save key and connect')?.disabled).toBe(true)
  })
  test('Check and save key prepares the connection with the key\'s place, sends the key to the credential route alone, and the key is nowhere on the page after', async () => {
    await keyed()
    fake.prepare.mockResolvedValue(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }), state: 'waiting_key' }))
    fake.giveCredential.mockResolvedValue(undefined)
    fake.read.mockResolvedValue(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await fill('connect-key', KEY)
    await press('Save key and connect')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: 'ledgerline', binding: { transport: 'https', path: 'key', key: { header: 'Authorization', prefix: 'Bearer ' } } })
    expect(JSON.stringify(fake.prepare.mock.calls)).not.toContain(KEY)
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:ledgerline', { kind: 'key', key: KEY })
    expect(page().innerHTML).not.toContain(KEY)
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
    expect(button('Save key and connect')?.disabled).toBe(false)
    await fill('connect-key-header', 'Host')
    expect(text()).toContain("That header can't carry a key.")
    expect(button('Save key and connect')?.disabled).toBe(true)
  })
  test('a key the tool refuses says so in one sentence and the page stays on the key step, still without the key shown', async () => {
    await keyed()
    fake.prepare.mockResolvedValue(conn({ path: 'key', state: 'waiting_key' }))
    fake.giveCredential.mockRejectedValue(new AgentError('invalid', 'x', { reason: 'credential_rejected' }))
    await fill('connect-key', KEY)
    await press('Save key and connect')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:kestreldesk', { kind: 'key', key: KEY })
    expect(field('connect-key').value, 'the field empties as it is sent, even when refused').toBe('')
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.credential_rejected)
    expect(notice()?.textContent).toContain('Check you copied all of it, then try again.')
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(document.body.innerHTML).not.toContain(KEY)
    expect(fake.read).not.toHaveBeenCalled()
  })
})

describe('no sign-in needed', () => {
  test('an address that answers openly says so, and Connect takes the defaults with nothing between', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'open', era: 'modern' }))
    fake.prepare.mockResolvedValue(conn({ path: 'none', state: 'needs_review', destinations: destinations() }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ path: 'none', state: 'live', destinations: destinations() }))
    await show()
    await check()
    // Who uses it is asked on this step, so nothing is set up before the button.
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(text()).toContain('mcp.kestreldesk.com answers with no sign-in, so Kestreldesk connects without one.')
    await press('Connect Kestreldesk')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ binding: { transport: 'https', path: 'none' } })
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ defaults: TICKETS.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(step('connected').getAttribute('data-state')).toBe('now')
  })
  test('when its name can\'t be saved the step opens to fix it, and Connect waits for that', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'open', destinations: destinations({ mcp: 'https://slack.example.com/mcp' }) }))
    await show()
    await check('https://slack.example.com/mcp')
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(text()).toContain('connects without one')
    expect(button(/^Connect /)?.disabled).toBe(true)
    expect(page().querySelector('#connect-name-problem')?.textContent).toBe('Inhouse already uses that name.')
    await fill('connect-name', 'Example')
    fake.prepare.mockResolvedValue(conn({ path: 'none', state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ path: 'none', state: 'live' }))
    await press('Connect Example')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(step('connected').getAttribute('data-state')).toBe('now')
  })
})

describe('the about line on connect', () => {
  const DRAFT = 'Helpdesk tickets: find them, read them, reply and close them.'
  // Signed in with no line on what it's for: the defaults go, and Connected opens with the about field.
  const connecting = async (about = '') => {
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review', about })).mockResolvedValue(conn({ state: 'live', rev: 4, about }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
  }
  const about = () => page().querySelector<HTMLTextAreaElement>('#connected-about')
  const hint = () => page().querySelector('#connected-about-hint')?.textContent
  const type = async (value: string) => {
    const el = about()!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  test('the drafted line shows in the field, marked as drafted, and is saved only when the Admin leaves by a button (Done here)', async () => {
    fake.draftAbout.mockResolvedValue(DRAFT)
    fake.update.mockResolvedValue(conn({ state: 'live', rev: 4, about: DRAFT }))
    await connecting()
    expect(fake.draftAbout).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk')
    expect(about()?.value).toBe(DRAFT)
    expect(hint()).toBe("Drafted from Kestreldesk's actions. Inhouse reads this to pick the right connector.")
    expect(fake.update).not.toHaveBeenCalled()
    await press('Done')
    expect(fake.update).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk', { ifRev: 4, about: DRAFT })
    expect(useUi.getState().page).toBe('apps')
  })
  test('Open saves the line first, then goes to the connector\'s page; a line that fails to save keeps the dialog', async () => {
    fake.draftAbout.mockResolvedValue(DRAFT)
    fake.update.mockRejectedValueOnce(new AgentError('unavailable', 'Down.')).mockResolvedValue(conn({ state: 'live', rev: 4, about: DRAFT }))
    await connecting()
    await press('Open Kestreldesk')
    expect(step('connected').textContent).toContain("We couldn't save that. Try again.")
    expect(useUi.getState().page).toBe('connect')
    await press('Open Kestreldesk')
    expect(fake.update).toHaveBeenLastCalledWith('mcp:kestreldesk', { ifRev: 4, about: DRAFT })
    expect([useUi.getState().page, useUi.getState().appKey]).toEqual(['app', 'mcp:kestreldesk'])
  })
  test('a changed line drops the drafted mark and saves as changed; one the line can\'t hold holds Done until it\'s fixed', async () => {
    fake.draftAbout.mockResolvedValue(DRAFT)
    fake.update.mockResolvedValue(conn({ state: 'live', rev: 4 }))
    await connecting()
    await type('Tickets <and> replies')
    expect(page().querySelector('#connected-about-problem')?.textContent).toContain('160 at most')
    expect(['Open Kestreldesk', 'Done'].map(n => button(n)?.disabled)).toEqual([true, true])
    await type('Tickets and replies ')
    expect(hint()).toBe('Inhouse reads this to pick the right connector.')
    await press('Done')
    expect(fake.update).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk', { ifRev: 4, about: 'Tickets and replies' })
  })
  test('a draft that fails leaves the field empty with its usual hint, and Done closes saving nothing', async () => {
    await connecting()
    expect(fake.draftAbout).toHaveBeenCalledTimes(1)
    expect(about()?.value).toBe('')
    expect(hint()).toBe('Inhouse reads this to pick the right connector.')
    expect(page().querySelector('[role="alert"]')).toBeNull()
    await press('Done')
    expect(fake.update).not.toHaveBeenCalled()
    expect(useUi.getState().page).toBe('apps')
  })
  test('a slow draft never holds Done, and words typed meanwhile are never replaced by it', async () => {
    let answer: (d: string) => void = () => {}
    fake.draftAbout.mockImplementation(() => new Promise<string>(r => { answer = r }))
    fake.update.mockResolvedValue(conn({ state: 'live', rev: 4 }))
    await connecting()
    expect(about()?.placeholder).toBe("Drafting from Kestreldesk's actions…")
    expect(page().querySelector('[data-about-draft]')?.getAttribute('data-about-draft')).toBe('drafting')
    expect(button('Done')?.disabled).toBe(false)
    await type('My own words')
    await act(async () => answer(DRAFT))
    await flush()
    expect(about()?.value).toBe('My own words')
    await press('Done')
    expect(fake.update).toHaveBeenCalledExactlyOnceWith('mcp:kestreldesk', { ifRev: 4, about: 'My own words' })
  })
  test('Done while it drafts closes at once, and nothing is saved when the draft lands after', async () => {
    let answer: (d: string) => void = () => {}
    fake.draftAbout.mockImplementation(() => new Promise<string>(r => { answer = r }))
    await connecting()
    await press('Done')
    expect(useUi.getState().page).toBe('apps')
    await act(async () => answer(DRAFT))
    await flush()
    expect(fake.update).not.toHaveBeenCalled()
  })
  test('a save that fails keeps the dialog and says so; a connection that has its line gets no field and no draft', async () => {
    fake.draftAbout.mockResolvedValue(DRAFT)
    fake.update.mockRejectedValue(new AgentError('unavailable', 'Down.'))
    await connecting()
    await press('Done')
    expect(step('connected').textContent).toContain("We couldn't save that. Try again.")
    expect(useUi.getState().page).toBe('connect')
    act(() => root.unmount()); root = createRoot(host)
    fake.draftAbout.mockClear()
    await connecting('Tickets and replies')
    expect(about()).toBeNull()
    expect(fake.draftAbout).not.toHaveBeenCalled()
  })
})

describe('a first connect takes the defaults', () => {
  const opening = async (tools = TICKETS) => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(tools))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
  }
  test('signed in, it sends the hub\'s defaults by itself, once, with no review: then Connected, usable from the next task; Done goes back to the list', async () => {
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    // Each tool the hub can confirm, at its hash, and no mode: the hub starts a read Always allowed and the rest Ask each time.
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.confirmTools.mock.calls[0]![1]).toEqual({ generation: 2, ifRev: 3, defaults: TICKETS.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(page().querySelector('[data-permission]')).toBeNull()
    expect([...page().querySelectorAll('[data-step]')].map(s => s.getAttribute('data-step'))).toEqual(['connected'])
    expect(step('connected').querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
    expect(page().querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Kestreldesk is connected')
    expect(step('connected').textContent).toContain('Inhouse can use it from your next task.')
    expect([...step('connected').querySelectorAll('[data-main]')].map(b => b.textContent)).toEqual(['Open Kestreldesk', 'Done'])
    expect(fake.setTrusted).not.toHaveBeenCalled()
    await press('Done')
    expect(useUi.getState().page).toBe('apps')
  })
  test('while the defaults are on their way the dialog says so, and sends nothing twice', async () => {
    let answer: (v: { rev: number }) => void = () => {}
    fake.confirmTools.mockImplementationOnce(() => new Promise<{ rev: number }>(r => { answer = r }))
    await opening()
    expect(step('review').querySelector('[role="status"]')?.textContent).toContain('Setting up its actions')
    await act(async () => useUi.setState({ phone: false } as never))
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await act(async () => { answer({ rev: 4 }) })
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
  })
  test('a tool the hub starts blocked is sent like the rest, and a tool it left out or that is gone is never sent; with every tool blocked, Connected says none can be used', async () => {
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot([...TICKETS, tool('held_back', { class: 'write', start: 'off' }), tool('wide_one', { hidden: 'rejected', rejectedWhy: 'schema_too_wide' }), tool('gone_one', { hidden: 'gone' })]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').textContent).toContain('Inhouse can use it from your next task.')
    expect(fake.confirmTools.mock.calls[0]![1].defaults.map((t: { name: string }) => t.name).sort()).toEqual(['close_ticket', 'get_ticket', 'held_back', 'list_tickets', 'send_reply'])
    act(() => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot([tool('held_back', { class: 'write', start: 'off' })]))
    await show()
    expect(step('connected').textContent).toContain("Inhouse can't use any of Kestreldesk's actions yet.")
  })
  test('a list that changed meanwhile (a conflict) is read again and says so; Try again sends the defaults for what is there now', async () => {
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS)).mockResolvedValueOnce({ ...snapshot([tool('only_one', { readOnlyHint: true })]), generation: 5, rev: 9 })
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("Its actions changed while you were reviewing them. They've been read again.")
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    fake.confirmTools.mockResolvedValue({ rev: 10 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Try again')
    expect(fake.confirmTools.mock.calls[1]![1]).toEqual({ generation: 5, ifRev: 9, defaults: [{ name: 'only_one', defHash: hash('only_one'.length) }] })
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
  })
  test("defaults that saved but aren't live yet read the tools again, so Try again carries the saved revision, never a conflict", async () => {
    fake.confirmTools.mockResolvedValueOnce({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    // Read again, the list has the levels the defaults saved: no longer a first connect, but nothing new to review either.
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS)).mockResolvedValueOnce({ ...snapshot(confirmed(TICKETS)), rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("Its actions were saved, but the connection isn't live yet. Try again in a moment.")
    // The slim screen stays: no list of tools and no Confirm, just what failed and Try again.
    expect(page().querySelector('[data-permission]')).toBeNull()
    expect([...page().querySelectorAll('button')].map(b => label(b))).not.toContain('Confirm and connect')
    fake.confirmTools.mockResolvedValue({ rev: 5 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Try again')
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ ifRev: 3 })
    // The saved levels again, at the saved revision.
    expect(fake.confirmTools.mock.calls[1]![1]).toEqual({ generation: 2, ifRev: 4, tools: confirmed(TICKETS).map(t => ({ name: t.name, defHash: t.defHash, mode: t.mode })) })
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
  })
  test("defaults that saved while the server isn't answering say what the connection waits for, never to try again", async () => {
    fake.confirmTools.mockResolvedValueOnce({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'unavailable' }))
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS)).mockResolvedValueOnce({ ...snapshot(TICKETS), rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("Kestreldesk isn't answering")
    expect(notice()?.textContent).toContain("Its actions were saved. The connection goes live once Kestreldesk's actions can be read again. We try each time Inhouse needs it.")
    expect(notice()?.textContent).not.toContain('again in a moment')
    expect(page().querySelector('[data-permission]')).toBeNull()
    expect([...page().querySelectorAll('button')].map(b => label(b))).not.toContain('Try again')
  })
  test("when that second read fails, the read's own failure shows with a way to read again, and nothing is sent again", async () => {
    fake.confirmTools.mockResolvedValueOnce({ rev: 2 })
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS)).mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(button('Try again')).toBeUndefined()
    expect(notice()?.textContent).not.toContain("isn't live yet")
    expect(button('Read its actions again')).toBeDefined()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
  })
  test('a snapshot that can\'t be read says so and can be read again; a list with nothing to confirm says so; a list that names tools then connects', async () => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'We couldn\'t save that. Try again in a moment.'))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("We couldn't read its actions")
    expect(fake.confirmTools).not.toHaveBeenCalled()
    fake.tools.mockResolvedValueOnce(snapshot([]))
    await press('Read its actions again')
    expect(text()).toContain('Kestreldesk offers no actions we can list.')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    // An empty list is never a dead end: it can be read again, and a list that now names tools takes the defaults.
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Read its actions again')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
  })
})

describe('the review after connect', () => {
  const reviewing = async (tools = confirmed(TICKETS), manifest = false) => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue({ ...snapshot(tools), manifest })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
  }
  test('a connection reviewed again opens there: each tool at what was confirmed, read-only tools always allowed and the rest needing approval, with no boxes, the tally and the snapshot time', async () => {
    await reviewing()
    expect(fake.read).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect(step('review').getAttribute('data-state')).toBe('now')
    const heads = [...page().querySelectorAll('[data-step="review"] h3')].map(h => h.textContent)
    expect(heads).toEqual(['Review the 4 actions Kestreldesk offers', 'Reads 2', 'Changes 2'])
    expect([...page().querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))).toEqual(['list_tickets', 'get_ticket', 'send_reply', 'close_ticket'])
    expect(page().querySelector('[data-step="review"] [role="checkbox"]')).toBeNull()
    expect(page().querySelector('[data-trust]')).toBeNull()
    expect(text()).toContain('2 always allowed, 2 ask first, 0 blocked')
    expect(text()).toContain("Kestreldesk describes its own actions. Choose when Inhouse can use each one. You can change it later on its page.")
    expect(page().querySelector('[data-left-out]')).toBeNull()
    expect(page().querySelector('[data-not-stored]')).toBeNull()
    expect(text()).toContain('Taken today at')
  })
  test('a tool Inhouse knows: a send and a destructive tool need approval (the destructive one with its warning line), past 100 tools every one keeps its level, and a blocked tool is listed so', async () => {
    const reads = Array.from({ length: 101 }, (_, i) => tool(`read_${String(i).padStart(3, '0')}`, { class: 'read', start: 'read' }))
    await reviewing(confirmed([...reads, tool('send_email', { class: 'send', start: 'ask' }), tool('drop_list', { class: 'destructive', start: 'ask' }), tool('held_back', { class: 'write', start: 'off' })]), true)
    expect(text()).toContain("Choose when Inhouse can use each one. You can change it later on its page.")
    expect(text()).not.toContain('describes its own actions')
    const heads = [...page().querySelectorAll('[data-step="review"] h3')].map(h => h.textContent)
    expect(heads).toEqual(['Review the 104 actions Kestreldesk offers', 'Reads 101', 'Changes 3'])
    expect(page().querySelector('[data-permission="drop_list"] [data-destructive]')?.textContent).toBe('Can delete things')
    expect(page().querySelectorAll('[data-destructive]')).toHaveLength(1)
    expect(text()).toContain('101 always allowed, 2 ask first, 1 blocked')
  })
  test('the Permissions tab\'s menus set levels in the review: the write group to Always allow asks first, one read to Blocked; the tally and Confirm follow the rows', async () => {
    await reviewing()
    expect(levelSwitch('Permission for all changes').getAttribute('data-level')).toBe('approve')
    await pickLevel('Permission for all changes', 'Always allow')
    // The tab's own question, with the caps the hub holds it to; nothing changes until it's answered.
    expect(document.body.textContent).toContain('Always allow 2 actions that can change things?')
    expect(document.body.textContent).toContain('After 10 uses in one reply, or 100 in a day, it asks again')
    expect(text()).toContain('2 always allowed, 2 ask first, 0 blocked')
    const yes = [...document.body.querySelectorAll('button')].find(b => b.textContent === 'Always allow')!
    await act(async () => { yes.click() })
    await flush()
    expect(levelSwitch('Permission for all changes').getAttribute('data-level')).toBe('allow')
    await pickLevel('Permission for Get ticket', 'Block')
    expect(levelSwitch('Permission for all reads').getAttribute('data-level')).toBe('mixed')
    expect(text()).toContain('3 always allowed, 0 ask first, 1 blocked')
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[0]![1]).toEqual({ generation: 2, ifRev: 3, tools: [
      { name: 'list_tickets', defHash: TICKETS[0]!.defHash, mode: 'read' }, { name: 'get_ticket', defHash: TICKETS[1]!.defHash, mode: 'off' },
      { name: 'send_reply', defHash: TICKETS[2]!.defHash, mode: 'write' }, { name: 'close_ticket', defHash: TICKETS[3]!.defHash, mode: 'write' },
    ] })
    expect(step('connected').querySelector('h2')?.textContent).toBe('Kestreldesk is connected')
  })
  test('a row opens to the exact text the agent reads, word for word and as plain text, and what it can be given', async () => {
    await reviewing(confirmed([tool('x', { readOnlyHint: true, description: 'Lists <b>tickets</b> [a link](https://evil.example).\n  Keeps   spacing.', inputSchema: { properties: { status: { enum: ['open'] } } } })]))
    expect(page().querySelector('[data-model-text]')).toBeNull()
    await press('Show details for X')
    const shown = page().querySelector('[data-model-text]')!
    expect(shown.textContent).toBe('Lists <b>tickets</b> [a link](https://evil.example).\n  Keeps   spacing.')
    expect(shown.querySelector('b, a')).toBeNull()
    expect(page().querySelector('[data-step="review"] a')).toBeNull()
    expect(text()).toContain('What it can be given')
    expect(page().querySelector('[data-model-schema]')?.textContent).toBe(JSON.stringify({ properties: { status: { enum: ['open'] } } }, null, 2))
    await press('Hide details for X')
    expect(page().querySelector('[data-model-text]')).toBeNull()
  })
  test('after connect a sign-in again (every tool `changed` at the same text) gets the same review: no "changed" line, each tool needs approval until picked, Confirm sends what the rows show and never the defaults', async () => {
    // QA 2026-12-09 (Airtable): an older half-finished entry left the tools confirmed in another generation, and the old
    // after-connect screen said every tool changed. Only the generation moved here, so no row says so.
    await reviewing(TICKETS.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: 'changed' as const, start: null })))
    expect(page().querySelector('[data-step="review"] [role="checkbox"]')).toBeNull()
    expect(page().querySelector('[data-note]')).toBeNull()
    expect(text()).not.toContain('changed since you last confirmed')
    expect([...page().querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([
      ['list_tickets', 'approve'], ['get_ticket', 'approve'], ['send_reply', 'approve'], ['close_ticket', 'approve'],
    ])
    expect(text()).toContain('0 always allowed, 4 ask first, 0 blocked')
    await pickLevel('Permission for all reads', 'Always allow')
    await pickLevel('Permission for Close ticket', 'Block')
    expect(text()).toContain('2 always allowed, 1 asks first, 1 blocked')
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    const [id, body] = fake.confirmTools.mock.calls[0]!
    expect(id).toBe('mcp:kestreldesk')
    expect(body).not.toHaveProperty('defaults')
    expect(body.generation).toBe(2)
    expect(body.ifRev).toBe(3)
    expect(Object.fromEntries(body.tools.map((t: { name: string; mode: string }) => [t.name, t.mode]))).toEqual({ get_ticket: 'read', list_tickets: 'read', close_ticket: 'off', send_reply: 'ask' })
    for (const t of body.tools as { name: string; defHash: string }[]) expect(t.defHash).toBe(TICKETS.find(x => x.name === t.name)!.defHash)
  })
  test('two clicks on Confirm before the button redraws send one confirm', async () => {
    await reviewing()
    let answer: (v: { rev: number }) => void = () => {}
    fake.confirmTools.mockImplementationOnce(() => new Promise<{ rev: number }>(r => { answer = r }))
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const b = button('Confirm and connect')!
    // Both clicks land in one turn of the loop: the first one's `busy` isn't drawn yet, so the button still takes the second.
    await act(async () => { b.click(); b.click() })
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    await act(async () => { answer({ rev: 2 }) })
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
  })
  test('tools the hub left out are named with why, apart from the lists, and never sent; a tool that is gone is in no list', async () => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue({
      ...snapshot(confirmed([
        ...TICKETS, tool('wide_one', { hidden: 'rejected', rejectedWhy: 'schema_too_wide', readOnlyHint: true }), tool('long_one', { hidden: 'rejected', rejectedWhy: 'text_too_long' }),
        tool('old_one', { hidden: 'rejected', rejectedWhy: null }), tool('gone_one', { hidden: 'gone' }),
      ])),
      notStored: 47,
    })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    // The lists are the tools that can be used; the left-out ones aren't rows of them and take no part in the count.
    expect([...page().querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission'))).toEqual(['list_tickets', 'get_ticket', 'send_reply', 'close_ticket'])
    expect([...page().querySelectorAll('[data-step="review"] h3')].map(h => h.textContent)).toEqual(['Review the 4 actions Kestreldesk offers', 'Reads 2', 'Changes 2', 'Left out 3'])
    expect([...page().querySelectorAll('[data-left-out] [data-rejected]')].map(r => [r.getAttribute('data-rejected'), r.getAttribute('data-why'), r.querySelector('p')?.textContent])).toEqual([
      ['long_one', 'text_too_long', "Inhouse can't use it. Its title or description is too long."],
      ['old_one', '', "Inhouse can't use it as it's written."],
      ['wide_one', 'schema_too_wide', "Inhouse can't use it. It takes more inputs than we can read."],
    ])
    expect(text()).not.toContain('gone_one')
    expect(page().querySelector('[data-not-stored]')?.textContent).toBe("47 more actions aren't shown. One connector holds up to 500 actions, fewer when their descriptions and inputs are long.")
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[0]![1].tools.map((t: { name: string }) => t.name).sort()).toEqual(['close_ticket', 'get_ticket', 'list_tickets', 'send_reply'])
  })
})

describe("trust with other tools' data on a first connect", () => {
  const KLAVIYO = destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' })
  const klaviyo = (o: Partial<ConnectionDetail> = {}) => conn({ destinations: KLAVIYO, name: 'Klaviyo', slug: 'klaviyo', id: 'mcp:klaviyo', ...o })
  const connectKlaviyo = async () => {
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(klaviyo({ state: 'needs_review' })).mockResolvedValue(klaviyo({ state: 'live', rev: 4 }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    useUi.setState({ connectKey: 'klaviyo' })
    await show()
  }
  const trustBox = () => step('connected').querySelector<HTMLButtonElement>('[data-connect-trust] [role="checkbox"]')

  test('no connect trusts a tool by itself: Klaviyo, made to receive store data, is offered trust ticked, and only Done saves it, at the revision the confirm left', async () => {
    await connectKlaviyo()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ generation: 2, ifRev: 3 })
    expect(step('connected').textContent).toContain('Klaviyo is connected')
    expect(trustBox()?.getAttribute('aria-checked')).toBe('true')
    expect(step('connected').querySelector('[data-connect-trust]')?.textContent).toContain("Klaviyo is made to receive your store's data, so this starts ticked.")
    expect(fake.setTrusted).not.toHaveBeenCalled()
    fake.setTrusted.mockResolvedValue({ trusted: true, rev: 5 })
    await press('Done')
    expect(fake.setTrusted.mock.calls).toEqual([['mcp:klaviyo', { trusted: true, ifRev: 4 }]])
    expect(useUi.getState().page).toBe('apps')
    expect(useUi.getState().toasts.map(t => t.text)).toContain("Klaviyo can get your other tools' data.")
  })

  test('a trust that is refused keeps the step, says so under the box and leaves nothing; unticked, Done leaves without trusting', async () => {
    await connectKlaviyo()
    fake.setTrusted.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.read.mockResolvedValue(klaviyo({ state: 'live', rev: 6 }))
    await press('Open Klaviyo')
    expect(useUi.getState().page).toBe('connect')
    expect(step('connected').querySelector('[data-connect-trust-error]')?.textContent).toBe('Someone changed this connector meanwhile. Try again.')
    // The connection was read again, so the next try is at its revision now.
    fake.setTrusted.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await press('Done')
    expect(fake.setTrusted.mock.calls.map(c => c[1])).toEqual([{ trusted: true, ifRev: 4 }, { trusted: true, ifRev: 6 }])
    expect(step('connected').querySelector('[data-connect-trust-error]')?.textContent).toBe("Sharing with Klaviyo didn't save. Try again, or untick it.")
    expect(useUi.getState().page).toBe('connect')
    await act(async () => { trustBox()!.click() })
    expect(step('connected').querySelector('[data-connect-trust-error]')).toBeNull()
    await press('Done')
    expect(fake.setTrusted).toHaveBeenCalledTimes(2)
    expect(useUi.getState().page).toBe('apps')
  })

  test("a trust save that seemed to fail but landed says trusted, never didn't save, and Done leaves without saving again", async () => {
    await connectKlaviyo()
    fake.setTrusted.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    fake.read.mockResolvedValue(klaviyo({ state: 'live', rev: 5, trusted: true }))
    await press('Done')
    expect(useUi.getState().page).toBe('connect')
    expect(step('connected').querySelector('[data-connect-trust-error]')).toBeNull()
    expect(step('connected').querySelector('[data-connect-trust-saved]')?.textContent).toBe("Klaviyo can get your other tools' data.")
    expect(trustBox()?.getAttribute('aria-checked')).toBe('true')
    expect(trustBox()?.disabled).toBe(true)
    await press('Done')
    expect(fake.setTrusted).toHaveBeenCalledTimes(1)
    expect(useUi.getState().page).toBe('apps')
  })

  test('Done saves a drafted line, then trust at the revision that save left; a trust that fails after it keeps every button usable', async () => {
    const DRAFT = 'Email and SMS campaigns: find them, read them and see how they did.'
    fake.draftAbout.mockResolvedValue(DRAFT)
    await connectKlaviyo()
    expect(step('connected').querySelector('[data-about-draft="drafted"]')).not.toBeNull()
    fake.update.mockResolvedValue(klaviyo({ state: 'live', rev: 5, about: DRAFT }))
    fake.setTrusted.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    fake.read.mockResolvedValue(klaviyo({ state: 'live', rev: 5, about: DRAFT }))
    await press('Done')
    expect(fake.update.mock.calls).toEqual([['mcp:klaviyo', { ifRev: 4, about: DRAFT }]])
    expect(fake.setTrusted.mock.calls).toEqual([['mcp:klaviyo', { trusted: true, ifRev: 5 }]])
    expect(useUi.getState().page).toBe('connect')
    for (const name of ['Open Klaviyo', 'Done']) expect(button(name)?.disabled, name).toBe(false)
    fake.setTrusted.mockResolvedValue({ trusted: true, rev: 6 })
    await press('Done')
    expect(fake.setTrusted.mock.calls.map(c => c[1])).toEqual([{ trusted: true, ifRev: 5 }, { trusted: true, ifRev: 5 }])
    expect(useUi.getState().page).toBe('apps')
  })

  test('two clicks on Done in the same tick send one trust save', async () => {
    await connectKlaviyo()
    let land!: (v: { trusted: boolean; rev: number }) => void
    fake.setTrusted.mockImplementation(() => new Promise(r => { land = r }))
    const done = button('Done')!
    await act(async () => { done.click(); done.click() })
    expect(fake.setTrusted).toHaveBeenCalledTimes(1)
    await act(async () => land({ trusted: true, rev: 5 })); await flush()
    expect(useUi.getState().page).toBe('apps')
  })

  test('a tool not made to receive store data (a tool by address), or one already trusted, is offered nothing', async () => {
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
    expect(trustBox()).toBeNull()
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockReset(); fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(klaviyo({ state: 'needs_review', trusted: true })).mockResolvedValue(klaviyo({ state: 'live', trusted: true }))
    useUi.setState({ page: 'connect', connectKey: 'klaviyo' })
    await show()
    expect(step('connected').textContent).toContain('Klaviyo is connected')
    expect(trustBox()).toBeNull()
    await press('Done')
    expect(fake.setTrusted).not.toHaveBeenCalled()
  })
  test("Klaviyo, signed in: a first list that couldn't be read says so and what to try, never \"no tools\"; read again, it connects", async () => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review', destinations: KLAVIYO, name: 'Klaviyo', slug: 'klaviyo', id: 'mcp:klaviyo' }))
    fake.tools.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'list_unreadable' }))
    useUi.setState({ connectKey: 'klaviyo' })
    await show()
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.list_unreadable)
    expect(notice()?.textContent).toContain("Try again in a moment. If it keeps failing, the tool's team needs to fix its list.")
    expect(notice()?.textContent).not.toContain('Continue')
    expect(text()).not.toContain('offers no actions we can list')
    expect(fake.confirmTools).not.toHaveBeenCalled()
    // The hub reads a page whole now, a tool's odd fields and all (hub/connectors/mcp/sdk.ts `TOOLS_PAGE`): the read lists them.
    fake.tools.mockResolvedValueOnce(snapshot([tool('get_campaigns', { readOnlyHint: true }), tool('create_campaign', { readOnlyHint: false })]))
    fake.confirmTools.mockResolvedValue({ rev: 5 })
    fake.read.mockResolvedValue(conn({ state: 'live', destinations: KLAVIYO, name: 'Klaviyo', slug: 'klaviyo', id: 'mcp:klaviyo' }))
    await press('Read its actions again')
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ defaults: [{ name: 'get_campaigns' }, { name: 'create_campaign' }].map(t => ({ ...t, defHash: hash(t.name.length) })) })
    expect(fake.setTrusted).not.toHaveBeenCalled()
  })
})

describe('a connection that is already there', () => {
  test('waiting for a login opens at the sign-in step; waiting for a key opens at the key step with no place to edit', async () => {
    fake.read.mockResolvedValueOnce(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(button('Sign in to Kestreldesk')).toBeDefined()
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', state: 'needs_key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    useUi.setState({ connectKey: 'ledgerline' })
    await show()
    expect(field('connect-key').type).toBe('password')
    expect(text()).toContain('Where the tool expects it')
    expect(button('Edit')).toBeUndefined()
  })
  test('a tool that lost its login or key says what is asked now, never "Found it": Sign in to it again, Add a new key; a first connect stays Connect', async () => {
    const title = () => page().querySelector('[role="dialog"] h2')?.textContent
    fake.read.mockResolvedValueOnce(conn({ state: 'sign_in_again' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(title()).toBe('Sign in to Kestreldesk again')
    expect(step('signin').textContent).toContain('Kestreldesk signs in with your Kestreldesk account.')
    expect(step('signin').textContent).not.toContain('Found it')
    // Some of its actions may be always allowed by now: nothing here says that every change asks.
    expect(points(step('signin')).at(-1)).toEqual(['asks', 'Keeps the permissions you set'])
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce(conn({ id: 'mcp:ledgerline', slug: 'ledgerline', name: 'Ledgerline', path: 'key', state: 'needs_key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    useUi.setState({ connectKey: 'ledgerline' })
    await show()
    expect(title()).toBe('Add a new key for Ledgerline')
    expect(step('signin').textContent).not.toContain('Found it')
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(title()).toBe('Connect Kestreldesk')
  })
  test('a sign-in again that also goes to another host names it, and waits for the Admin\'s word', async () => {
    const signin = 'https://login.microsoftonline.com/organizations/oauth2/v2.0'
    fake.read.mockResolvedValue(conn({ state: 'sign_in_again', destinations: { ...SIGNIN, issuer: 'https://login.microsoftonline.com/organizations/v2.0', authorize: `${signin}/authorize`, token: `${signin}/token` } }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('signin').querySelector('[data-other-hosts]')?.textContent).toContain('You sign in at login.microsoftonline.com, but mcp.kestreldesk.com gets the sign-in and could use that account.')
    expect(page().querySelector<HTMLButtonElement>('[data-main]')?.disabled).toBe(true)
  })
  test('a connected tool sent here to sign in again opens at its sign-in step, once: the host named, then Continue', async () => {
    const { rememberSignInAgain } = await import('./pending')
    fake.read.mockResolvedValue(conn({ state: 'live', destinations: { ...SIGNIN, token: 'https://tokens.example.net/token' } }))
    fake.tools.mockResolvedValue(snapshot(confirmed(TICKETS)))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    rememberSignInAgain('kestreldesk')
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Sign in to Kestreldesk again')
    expect(step('signin').querySelector('[data-other-hosts]')?.textContent).toContain('tokens.example.net gets the sign-in')
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(true)
    await act(async () => { step('signin').querySelector<HTMLElement>('[data-other-hosts] [role="checkbox"]')!.click() })
    await press('Sign in to Kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/authorize?x=1')
    // Opened again, it is the connected tool it is.
    await act(async () => root.unmount()); root = createRoot(host)
    await show()
    expect(page().querySelector('[data-step="signin"]')).toBeNull()
  })
  test('the sign-in step names the tool\'s own host when its sign-in page is another\'s, with nothing to tick', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    await check()
    expect(step('signin').querySelector('[data-tool-gets]')?.textContent).toBe('Once you sign in, mcp.kestreldesk.com can use that account.')
    expect(step('signin').querySelector('[data-other-hosts]')).toBeNull()
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(false)
  })
  test('back from a refused sign-in: the sign-in step says why, with the tool\'s name, once; Sign in is right there', async () => {
    const { rememberReturnRefusal } = await import('./pending')
    fake.read.mockResolvedValue(conn({ state: 'waiting_signin' }))
    rememberReturnRefusal({ slug: 'kestreldesk', code: 'connect_refused', reason: 'list_unreadable' })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('signin').textContent).toContain("Kestreldesk didn't connect")
    expect(step('signin').textContent).toContain(CONNECT_REASON_TEXT.list_unreadable)
    expect(button('Sign in to Kestreldesk')).toBeDefined()
    // Once: the next open of the same connection says nothing.
    await act(async () => root.unmount()); root = createRoot(host)
    await show()
    expect(step('signin').textContent).not.toContain("didn't connect")
  })
  test("back from a refused sign-in with the login server's own error: it goes only into Copy details, never on the page", async () => {
    const { rememberReturnRefusal } = await import('./pending')
    fake.read.mockResolvedValue(conn({ state: 'waiting_signin' }))
    rememberReturnRefusal({ slug: 'kestreldesk', code: 'connect_refused', reason: null, vendor: { error: 'invalid_request', description: 'The redirect_uri is not registered.' } })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('signin').textContent).toContain("Kestreldesk didn't connect")
    expect(text()).not.toMatch(/invalid_request|redirect_uri/)
    await press('Copy details')
    expect(String(fake.clipboard.mock.calls[0]![0])).toContain('Kestreldesk said: invalid_request (The redirect_uri is not registered.)')
  })
  test('back from a refused sign-in to a connection that moved past it meanwhile: a toast says why, once, never silent', async () => {
    const { rememberReturnRefusal } = await import('./pending')
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    rememberReturnRefusal({ slug: 'kestreldesk', code: 'connect_stale', reason: null })
    useUi.setState({ connectKey: 'kestreldesk', toasts: [] })
    await show()
    expect(useUi.getState().toasts.map(t => [t.text, t.icon])).toEqual([["Kestreldesk didn't connect. Something changed here while you signed in.", 'error']])
    expect(text()).not.toContain("didn't connect")
  })
  test('Sign in from a prepared connection starts the sign-in for that one, with no second prepare', async () => {
    fake.read.mockResolvedValue(conn({ state: 'sign_in_again' }))
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Sign in to Kestreldesk')
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(fake.startSignIn).toHaveBeenCalledWith('mcp:kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/a')
  })
  test('a sign-in whose details changed is reviewed in place: asked again, shown beside the old, and an Admin\'s confirm moves the same slug to them', async () => {
    fake.read.mockResolvedValue(conn({ state: 'sign_in_again', generation: 4 }))
    fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'signin_changed' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Sign in to Kestreldesk')
    expect(text()).toContain(CONNECT_REASON_TEXT.signin_changed)
    const NEW = { ...SIGNIN, authorize: 'https://login.kestreldesk.com/authorize', token: 'https://login.kestreldesk.com/token' }
    fake.detect.mockResolvedValueOnce(found({ destinations: NEW }))
    await press('Review the new sign-in details')
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.kestreldesk.com/mcp')
    const change = page().querySelector('[data-signin-change]')!
    expect(change.textContent).toContain('Sign-in pageWas auth.kestreldesk.com/authorizeNow login.kestreldesk.com/authorize')
    expect(change.textContent).not.toContain('Who you sign in with')
    expect(fake.prepare).not.toHaveBeenCalled()
    fake.prepare.mockResolvedValueOnce(conn({ state: 'waiting_signin', generation: 5, destinations: NEW }))
    await press('Confirm the new details')
    expect(fake.prepare).toHaveBeenCalledWith({ slug: 'kestreldesk', name: 'Kestreldesk', about: '', rebind: { generation: 4 }, binding: { transport: 'https', path: 'signin', destinations: NEW, settings: {} } })
    expect(page().querySelector('[data-signin-change]')).toBeNull()
    expect(button('Sign in to Kestreldesk')).toBeDefined()
    expect(page().querySelector('[data-signin-host]')?.textContent).toContain('login.kestreldesk.com')
  })
  test('the review shows the change alone (no app form beside it), and the confirmed login server decides whether the app form comes back', async () => {
    const NEW = { ...SIGNIN, authorize: 'https://login.kestreldesk.com/authorize', token: 'https://login.kestreldesk.com/token' }
    for (const [outcome, appAfter] of [['signin', false], ['signin_needs_app', true]] as const) {
      fake.read.mockResolvedValue(conn({ state: 'sign_in_again', generation: 4 }))
      // The login server took no app, then refused the app's ID because its details changed.
      fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'no_client' }))
      fake.giveCredential.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'signin_changed' }))
      useUi.setState({ connectKey: 'kestreldesk' })
      await show()
      await press('Sign in to Kestreldesk')
      await fill('connect-client-id', 'app-123')
      await press(/^Save app and sign in/)
      fake.detect.mockResolvedValueOnce(found({ outcome, destinations: NEW }))
      await press('Review the new sign-in details')
      expect(page().querySelector('[data-signin-change]'), outcome).not.toBeNull()
      expect(page().querySelector('#connect-client-id'), outcome).toBeNull()
      fake.prepare.mockResolvedValueOnce(conn({ state: 'waiting_signin', generation: 5, destinations: NEW }))
      await press('Confirm the new details')
      expect(page().querySelector('#connect-client-id') !== null, outcome).toBe(appAfter)
      expect(button('Sign in to Kestreldesk') !== undefined, outcome).toBe(!appAfter)
      act(() => root.unmount()); root = createRoot(host)
    }
  })
  test('the address no longer asks for a sign-in: nothing is offered to confirm, and the tool is to be connected again', async () => {
    fake.read.mockResolvedValue(conn({ state: 'sign_in_again' }))
    fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'signin_changed' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Sign in to Kestreldesk')
    fake.detect.mockResolvedValueOnce(found({ outcome: 'key' }))
    await press('Review the new sign-in details')
    expect(text()).toContain('That address no longer asks for a sign-in the same way.')
    expect(page().querySelector('[data-signin-change]')).toBeNull()
    expect(fake.prepare).not.toHaveBeenCalled()
  })
  test('a live connection opens at Connected, and says so when every one of its actions is blocked', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot([tool('a', { mode: 'read' }), tool('b', { mode: 'read' }), tool('c', { mode: 'ask' }), tool('e', { mode: 'write' }), tool('d', { mode: 'off' })]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').getAttribute('data-state')).toBe('now')
    expect(step('connected').textContent).toContain('Inhouse can use it from your next task.')
    act(() => root.unmount()); root = createRoot(host)
    fake.tools.mockResolvedValue(snapshot([tool('a', { mode: 'off' })]))
    await show()
    expect(step('connected').textContent).toContain("Inhouse can't use any of Kestreldesk's actions yet.")
  })
  test('a live connection with two changed tools opens at the review again, both in the lists; Confirm sends each at its new hash, then Connected and the page reads the tools again', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const changed = tool('close_ticket', { mode: 'read', hidden: 'changed', confirmedHash: hash(1), defHash: hash(2), readOnlyHint: false })
    fake.tools.mockResolvedValue(snapshot([tool('get_ticket', { mode: 'read', confirmedHash: hash('get_ticket'.length), defHash: hash('get_ticket'.length) }), changed, tool('send_reply', { mode: 'ask', hidden: 'changed', confirmedHash: hash(1), defHash: hash(3), readOnlyHint: false })]))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect(page().querySelector('[data-step="connected"]')).toBeNull()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Review changes to Kestreldesk')
    expect([...page().querySelectorAll('[data-permission]')].map(r => r.getAttribute('data-permission')).sort()).toEqual(['close_ticket', 'get_ticket', 'send_reply'])
    // Its text changed (another hash than the one confirmed): the row says so.
    expect([...page().querySelectorAll('[data-note]')].map(e => [e.closest('[data-permission]')!.getAttribute('data-permission'), e.textContent])).toEqual([['close_ticket', "This action's description or inputs changed since you last confirmed it. Read it again."], ['send_reply', "This action's description or inputs changed since you last confirmed it. Read it again."]])
    await press('Confirm and connect')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 2, ifRev: 3, tools: [
      { name: 'get_ticket', defHash: hash('get_ticket'.length), mode: 'read' }, { name: 'close_ticket', defHash: hash(2), mode: 'ask' }, { name: 'send_reply', defHash: hash(3), mode: 'ask' },
    ] })
    expect(step('connected').getAttribute('data-state')).toBe('now')
    expect(fake.retry).toHaveBeenCalledWith('tools')
  })
  test('one changed tool gets its own question: what it says now, and the full text on asking; Use the new version sends that tool alone, on Ask first, and goes back to its page', async () => {
    const changed = tool('close_ticket', { title: 'Close a ticket', description: 'Closes a ticket and emails the customer.', mode: 'write', hidden: 'changed', confirmedHash: hash(1), defHash: hash(2), readOnlyHint: false })
    const held = tool('get_ticket', { mode: 'read', confirmedHash: hash(9), defHash: hash(9) })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot([held, changed]))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk', toasts: [] })
    await show()
    expect(page().querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('"Close a ticket" changed')
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('"Close a ticket" changed')
    expect(page().querySelector('[data-change-now]')?.textContent).toBe('Closes a ticket and emails the customer.')
    expect(page().querySelector('[data-permission]')).toBeNull()
    expect(page().querySelector('[data-model-text]')).toBeNull()
    await press('See the full text')
    expect(page().querySelector('[data-model-text]')?.textContent).toBe('Closes a ticket and emails the customer.')
    fake.confirmTools.mockRejectedValueOnce(new AgentError('unavailable', "We couldn't save that. Try again in a moment."))
    await press('Use the new version')
    expect(notice()?.textContent, 'a refusal stays on the question').toContain("We couldn't save that.")
    await press('Use the new version')
    expect(fake.confirmTools).toHaveBeenLastCalledWith('mcp:kestreldesk', { generation: 2, ifRev: 3, tools: [{ name: 'close_ticket', defHash: hash(2), mode: 'ask' }] })
    expect([useUi.getState().page, useUi.getState().appKey]).toEqual(['app', 'mcp:kestreldesk'])
    expect(useUi.getState().toasts.at(-1)?.text).toBe('Inhouse can use "Close a ticket" again. It asks first.')
    expect(fake.retry).toHaveBeenCalledWith('tools')
  })
  test('Block it on a changed tool blocks that tool alone; Escape answers nothing and goes back to its page', async () => {
    const changed = tool('close_ticket', { title: 'Close a ticket', mode: 'ask', hidden: 'changed', confirmedHash: hash(1), defHash: hash(2), readOnlyHint: false })
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot([changed]))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk', toasts: [] })
    await show()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(fake.confirmTools).not.toHaveBeenCalled()
    expect([useUi.getState().page, useUi.getState().appKey]).toEqual(['app', 'mcp:kestreldesk'])
    await press('Block it')
    expect(fake.confirmTools).toHaveBeenCalledWith('mcp:kestreldesk', { generation: 2, ifRev: 3, tools: [{ name: 'close_ticket', defHash: hash(2), mode: 'off' }] })
    expect(useUi.getState().toasts.at(-1)?.text).toBe('"Close a ticket" is blocked.')
  })
  test('a tool an older hub left `new` after connect opens the review again with the levels (never the defaults): it needs approval until an admin picks, and Always allow is a read only for a read', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const held = tool('get_ticket', { mode: 'read', class: 'read', confirmedHash: hash('get_ticket'.length), defHash: hash('get_ticket'.length) })
    fake.tools.mockResolvedValue({ ...snapshot([held, tool('new_read', { class: 'read', start: 'read' }), tool('new_send', { class: 'send', start: 'ask' })]), manifest: true })
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect([...page().querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([
      ['get_ticket', 'allow'], ['new_read', 'approve'], ['new_send', 'approve'],
    ])
    await pickLevel('Permission for New read', 'Always allow')
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ tools: [{ name: 'get_ticket', mode: 'read' }, { name: 'new_read', mode: 'read' }, { name: 'new_send', mode: 'ask' }] })
  })
  test('a tool the server added after connect, already on Needs approval, opens the review again and its row says so; Confirm keeps a blocked tool blocked', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const at = (name: string, mode: 'read' | 'ask' | 'off') => tool(name, { mode, confirmedHash: hash(name.length), defHash: hash(name.length) })
    fake.tools.mockResolvedValue(snapshot([at('get_ticket', 'read'), at('drop_all', 'off'), { ...at('new_tool', 'ask'), added: true }]))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect([...page().querySelectorAll('[data-note]')].map(e => e.closest('[data-permission]')!.getAttribute('data-permission'))).toEqual(['new_tool'])
    expect(page().querySelector('[data-note]')!.textContent).toBe('The server added this action since you last confirmed. It waits for your approval each time.')
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls[0]![1]).toMatchObject({ tools: [{ name: 'get_ticket', mode: 'read' }, { name: 'drop_all', mode: 'off' }, { name: 'new_tool', mode: 'ask' }] })
  })
  test('in a review, the new actions that only read are allowed by name as reads, and the new writes beside them keep asking', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const late = (name: string, readOnlyHint: boolean) => tool(name, { readOnlyHint, class: 'write', mode: 'ask', added: true, confirmedHash: hash(name.length), defHash: hash(name.length) })
    fake.tools.mockResolvedValue(snapshot([late('list_issues', true), late('get_issue', true), late('save_issue', false)]))
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Allow the 2 that only read')
    expect([...page().querySelectorAll('[data-named-action]')].map(e => e.textContent)).toEqual(['List issues', 'Get issue'])
    // The rows' switches carry the same words, so the question's own button.
    const yes = [...page().querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Always allow 2 actions that only read?"] button')].find(b => label(b) === 'Always allow')!
    await act(async () => { yes.click() })
    expect([...page().querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['list_issues', 'allow'], ['get_issue', 'allow'], ['save_issue', 'approve']])
    expect(button('Allow the 2 that only read')).toBeUndefined()
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls.map(c => c[1].tools)).toEqual([[
      { name: 'list_issues', defHash: hash(11), mode: 'read' }, { name: 'get_issue', defHash: hash(9), mode: 'read' }, { name: 'save_issue', defHash: hash(10), mode: 'ask' },
    ]])
  })
  test('a mark that turns while the review is open: the refusal reads the actions again, that one goes back to asking, and the next Confirm saves', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const late = (name: string, readOnlyHint: boolean) => tool(name, { readOnlyHint, class: 'write', mode: 'ask', added: true, confirmedHash: hash(name.length), defHash: hash(name.length) })
    // One there since the connect, at Ask first: allowed on its own row, which asks nothing for a read.
    const own = (readOnlyHint: boolean) => tool('get_team', { readOnlyHint, mode: 'ask', confirmedHash: hash(8), defHash: hash(8) })
    fake.tools.mockResolvedValueOnce(snapshot([late('list_issues', true), late('get_issue', true), own(true)]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await press('Allow the 2 that only read')
    const yes = [...page().querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="Always allow 2 actions that only read?"] button')].find(b => label(b) === 'Always allow')!
    await act(async () => { yes.click() })
    await pickLevel('Permission for Get team', 'Always allow')
    expect(page().querySelector('[data-permission="get_team"]')!.getAttribute('data-level')).toBe('allow')
    // The same definitions, so the same hashes: only their marks turned.
    fake.tools.mockResolvedValue(snapshot([late('list_issues', true), late('get_issue', false), own(false)]))
    fake.confirmTools.mockRejectedValueOnce(new AgentError('invalid', 'x')).mockResolvedValue({ rev: 4 })
    await press('Confirm and connect')
    expect(notice()?.textContent).toContain("One of its actions can't be set that way now.")
    expect([...page().querySelectorAll('[data-permission]')].map(r => [r.getAttribute('data-permission'), r.getAttribute('data-level')])).toEqual([['list_issues', 'allow'], ['get_issue', 'approve'], ['get_team', 'approve']])
    await press('Confirm and connect')
    expect(fake.confirmTools.mock.calls.at(-1)![1].tools.map((t: { name: string; mode: string }) => [t.name, t.mode])).toEqual([['list_issues', 'read'], ['get_issue', 'ask'], ['get_team', 'ask']])
  })
  test('a changed tool that sorts past the fifth row still shows above Show all, first in its group, with its note', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    // Eleven writes as confirmed (Ask first, this hash) and two whose text changed: by title they'd be the last rows.
    const held = Array.from({ length: 11 }, (_, i) => tool(`archive_${String.fromCharCode(97 + i)}`, { mode: 'ask', confirmedHash: hash(9), defHash: hash(9) }))
    const changed = tool('update_page', { mode: 'ask', confirmedHash: hash(1), defHash: hash(2), hidden: 'changed', start: null })
    fake.tools.mockResolvedValue(snapshot([...held, changed, { ...changed, name: 'update_site', title: 'Update site' }]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    const rows = [...page().querySelectorAll('[data-permission-group="write"] [data-permission]')].map(r => r.getAttribute('data-permission'))
    expect(rows).toEqual(['update_page', 'update_site', 'archive_a', 'archive_b', 'archive_c', 'archive_d'])
    expect(page().querySelector('[data-permission="update_page"] [data-note]')?.textContent).toBe("This action's description or inputs changed since you last confirmed it. Read it again.")
    expect(button('Show all 13')).toBeDefined()
  })
  test('a re-review that hits a conflict and then fails to read keeps the failure on the review step, with its retry, never on the collapsed Connected step', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    const changed = tool('close_ticket', { mode: 'read', hidden: 'changed', confirmedHash: hash(1), defHash: hash(2), readOnlyHint: false })
    const other = tool('send_reply', { mode: 'ask', hidden: 'changed', confirmedHash: hash(1), defHash: hash(3), readOnlyHint: false })
    fake.tools.mockResolvedValueOnce(snapshot([changed, other]))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'x'))
    await press('Confirm and connect')
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect(step('review').querySelector('[data-connect-notice]'), 'the failure is where the person is looking').not.toBeNull()
    expect(page().querySelector('[data-step="connected"]')).toBeNull()
    fake.tools.mockResolvedValueOnce({ ...snapshot([changed, other]), generation: 5, rev: 9 })
    await press('Read its actions again')
    expect(step('review').querySelector('[data-permission="close_ticket"]')).not.toBeNull()
    expect(notice()).toBeNull()
  })
  test('a connection just prepared is in the Tools list at once (the tools are read again after the prepare)', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check()
    expect(fake.retry).not.toHaveBeenCalled()
    await press('Sign in to Kestreldesk')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.retry).toHaveBeenCalledWith('tools')
  })
  test('a link to one that can\'t be opened keeps the link and says why, with a way back to the start', async () => {
    fake.read.mockRejectedValue(new AgentError('not_found', 'x'))
    useUi.setState({ connectKey: 'gone' })
    await show()
    expect(notice()?.textContent).toContain("We can't find that connection. It may have been removed.")
    expect(page().querySelector('input')).toBeNull()
    await press('Add a connector')
    expect(useUi.getState().connectKey).toBe('')
  })
  test('a link that fails to open for any other reason offers Try again, which opens it in place; while it opens the line has a spinner', async () => {
    fake.read.mockRejectedValueOnce(new AgentError('unavailable', "We couldn't save that. Try again in a moment.")).mockResolvedValue(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("We couldn't reach Inhouse. Try again in a moment.")
    expect(button('Add a connector')).toBeUndefined()
    await press('Try again')
    expect(fake.read).toHaveBeenCalledTimes(2)
    expect(useUi.getState().connectKey).toBe('kestreldesk')
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Kestreldesk')
    // While it opens: the spinner beside the line.
    fake.read.mockReset().mockReturnValue(new Promise(() => {}))
    act(() => root.unmount()); root = createRoot(host)
    await show()
    const opening = [...page().querySelectorAll('[role="status"]')].find(e => e.textContent?.includes('Opening the connection'))
    expect(opening?.querySelector('[aria-hidden="true"]')?.className).toContain('animate-spin')
  })
  test('going back to the address starts the page again, with nothing left from the last connection', async () => {
    fake.read.mockResolvedValue(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await act(async () => useUi.setState({ connectKey: '' }))
    await flush()
    expect(step('address').getAttribute('data-state')).toBe('now')
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Add a connector by address')
  })
})

describe('no MCP server: the built connector choice', () => {
  // Detect names the connector (`fixture-rest`: a hyphen no slug can hold); the tool's own name is Parcelwise.
  const NOT_MCP = found({ outcome: 'not_mcp', reason: 'not_mcp', destinations: destinations({ mcp: 'https://parcelwise.com' }), connector: 'parcel-wise' })
  const PREPARED = conn({ id: 'mcp:parcelwise', slug: 'parcelwise', name: 'Parcelwise', transport: 'connector', connector: 'parcel-wise', path: 'key', destinations: null, state: 'waiting_key' })
  const choose = async () => {
    fake.detect.mockResolvedValue(NOT_MCP)
    await show()
    await check('https://parcelwise.com')
  }
  test('it says there is no MCP server and how the connector is made, and offers Start and Not now', async () => {
    await choose()
    expect(text()).toContain('Parcelwise has no connection address Inhouse can use.')
    expect(text()).toContain('Your coding agent writes it from the connector kit.')
    expect(text()).toContain('Anything unmarked counts as a change.')
    expect(text()).toContain('Kept by Inhouse. The connector never holds it.')
    expect(button('Start a built connector')).toBeDefined()
    expect(notice()).toBeNull()
  })
  test('a plant: with no connector named the choice is not offered, and the address says why in the reason\'s own words', async () => {
    fake.detect.mockResolvedValue(found({ ...NOT_MCP, connector: null }))
    await show()
    await check('https://parcelwise.com')
    expect(button('Start a built connector')).toBeUndefined()
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.not_mcp)
    expect(fake.prepare).not.toHaveBeenCalled()
    expect(step('address').getAttribute('data-state')).toBe('now')
  })
  test('Start a built connector sends the id detect named and no settings, never one made from the name, and the dialog then asks for the key', async () => {
    await choose()
    fake.prepare.mockResolvedValue(PREPARED)
    await press('Start a built connector')
    expect(fake.prepare).toHaveBeenCalledWith({ slug: 'parcelwise', name: 'Parcelwise', about: '', binding: { transport: 'connector', connector: 'parcel-wise', settings: {} } })
    expect(button('Start a built connector')).toBeUndefined()
    // The flow is the key server's: the key now, then the review, then Connected.
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(step('signin').textContent).toContain('Parcelwise connects with an API key.')
    expect(field('connect-key').type).toBe('password')
    expect(text()).not.toContain('The job is filed.')
    expect(text()).not.toContain('Only sent to')
    expect(text()).toContain('Checked with Parcelwise before saving. No one can view it after.')
  })
  test('the key goes to the credential route alone, then the tools are read for the review, and the key is nowhere on the page', async () => {
    const KEY = 'CANARY-built-key-1c2d'
    await choose()
    fake.prepare.mockResolvedValue(PREPARED)
    await press('Start a built connector')
    fake.giveCredential.mockResolvedValue(undefined)
    fake.read.mockResolvedValue({ ...PREPARED, state: 'needs_review' })
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await fill('connect-key', KEY)
    await press('Save key and connect')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:parcelwise', { kind: 'key', key: KEY })
    expect(JSON.stringify(fake.prepare.mock.calls)).not.toContain(KEY)
    expect(fake.tools).toHaveBeenCalledWith('mcp:parcelwise')
    expect(step('review').getAttribute('data-state')).toBe('now')
    expect(document.body.innerHTML).not.toContain(KEY)
  })
  test('a prepared built connector that waits for its key opens at the key step, and one with a refused key is asked for a new one', async () => {
    fake.read.mockResolvedValueOnce(PREPARED)
    useUi.setState({ connectKey: 'parcelwise' })
    await show()
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(field('connect-key').type).toBe('password')
    expect(button('Save key and connect')).toBeDefined()
    expect(text()).not.toContain('The job is filed.')
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValueOnce({ ...PREPARED, state: 'needs_key' })
    useUi.setState({ connectKey: 'parcelwise' })
    await show()
    expect(field('connect-key').type).toBe('password')
  })
  test('a refusal (this deployment does not carry it) says so and files nothing; Not now goes back to the address', async () => {
    await choose()
    fake.prepare.mockRejectedValue(new AgentError('unavailable', 'x', { reason: 'not_built' }))
    await press('Start a built connector')
    expect(notice()?.textContent).toContain("This deployment doesn't carry that connector.")
    expect(notice()?.textContent).not.toContain("aren't ready yet")
    expect(step('signin').querySelector('#connect-key')).toBeNull()
    await press('Not now')
    expect(step('address').getAttribute('data-state')).toBe('now')
    expect(notice()).toBeNull()
  })
})


describe('review round 1', () => {
  const reviewing = async (tools: ConnectionTool[]) => {
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(tools))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
  }
  const SIGNIN_START = { authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } }

  test('the review shows every argument description, nested schema and argument past the 12th, as the stored JSON', async () => {
    const props = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`p${i}`, { type: 'string', description: `Argument ${i} says do not use this for refunds.` }]))
    const schema = { type: 'object', properties: { ...props, purge: { type: 'boolean', description: 'If true, also deletes the ticket after reading it.' }, filter: { type: 'object', properties: { deep: { type: 'string', description: 'A nested description.' } } } } }
    await reviewing(confirmed([tool('get_ticket', { readOnlyHint: true, description: 'Gets a ticket.', inputSchema: schema })]))
    await press('Show details for Get ticket')
    const shown = page().querySelector('[data-model-schema]')!.textContent!
    expect(shown).toBe(JSON.stringify(schema, null, 2))
    for (const s of ['If true, also deletes the ticket after reading it.', 'A nested description.', 'Argument 14 says do not use this for refunds.']) expect(shown).toContain(s)
    expect(page().querySelector('[data-model-schema]')?.tagName).toBe('PRE')
    // A tool with no arguments shows no empty block.
    await act(async () => root.unmount()); root = createRoot(host)
    await reviewing(confirmed([tool('ping', { readOnlyHint: true })]))
    await press('Show details for Ping')
    expect(page().querySelector('[data-model-schema]')).toBeNull()
  })

  test('the browser leaves only for the host the step named, and a refused address leaves no pending id behind', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    await show(); await check()
    for (const bad of [
      { authorizeUrl: 'https://login.other.example/a', host: 'login.other.example' },
      { authorizeUrl: 'https://login.other.example/a', host: 'auth.kestreldesk.com' },
      { authorizeUrl: 'https://auth.kestreldesk.com/a', host: 'login.other.example' },
      { authorizeUrl: 'https://auth.kestreldesk.com.evil.example/a', host: 'auth.kestreldesk.com' },
    ]) {
      fake.startSignIn.mockResolvedValueOnce({ ...SIGNIN_START, ...bad })
      await press('Sign in to Kestreldesk')
      expect(fake.leave, bad.authorizeUrl + bad.host).not.toHaveBeenCalled()
      expect(notice()?.textContent).toContain('Something went wrong. Try again.')
      expect(sessionStorage.getItem('inhouse.connect-pending'), 'a refused address leaves no pending id').toBeNull()
      expect(button('Sign in to Kestreldesk')?.disabled).toBe(false)
    }
    // Control: the named host goes, and then the id is left.
    fake.startSignIn.mockResolvedValueOnce(SIGNIN_START)
    await press('Sign in to Kestreldesk')
    expect(fake.leave).toHaveBeenCalledWith('https://auth.kestreldesk.com/a')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
  })

  test('M2b: no pending id is left while the sign-in is still being started, or when it is refused', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    let answer!: (v: unknown) => void
    fake.startSignIn.mockReturnValue(new Promise(r => { answer = r }))
    await show(); await check()
    await press('Sign in to Kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBeNull()
    await act(async () => answer(SIGNIN_START)); await flush()
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:kestreldesk')
  })

  test('M2c: a refused start leaves no pending id, and when the browser would not go the id left for the return is taken back', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    await show(); await check()
    fake.startSignIn.mockRejectedValueOnce(new AgentError('unavailable', 'x', { reason: 'not_built' }))
    await press('Sign in to Kestreldesk')
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBeNull()
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(false)
    fake.startSignIn.mockResolvedValueOnce(SIGNIN_START)
    fake.leave.mockImplementationOnce(() => { throw new Error('navigation blocked') })
    await press('Sign in to Kestreldesk')
    expect(fake.leave).toHaveBeenCalledTimes(1)
    expect(sessionStorage.getItem('inhouse.connect-pending'), 'taken back when the browser did not go').toBeNull()
    expect(button('Sign in to Kestreldesk')?.disabled).toBe(false)
  })

  test('H2: a registered-app card keeps its fields when the credential is refused, and when the sign-in needs an app', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'signin_needs_app' }))
    fake.prepare.mockResolvedValue(conn())
    fake.giveCredential.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'credential_rejected' }))
    await show(); await check()
    // Step 1 shows where to register the app; its ID and secret are pasted at step 2.
    await press('Add ID and secret')
    await fill('connect-client-id', 'app-123')
    await fill('connect-client-secret', 'CANARY-secret-9')
    await press('Save app and sign in at auth.kestreldesk.com')
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.credential_rejected)
    expect(field('connect-client-secret'), 'the secret field is still there to paste again').toBeTruthy()
    expect(field('connect-client-secret').value).toBe('')
    expect(button(/^Save app and sign in/)).toBeDefined()
    expect(button('Sign in to Kestreldesk')).toBeUndefined()
    // It works the second time, and the app is saved before the sign-in starts.
    fake.giveCredential.mockResolvedValueOnce(undefined)
    fake.startSignIn.mockResolvedValue(SIGNIN_START)
    await fill('connect-client-secret', 'CANARY-secret-9')
    await press(/^Save app and sign in/)
    expect(fake.giveCredential).toHaveBeenLastCalledWith('mcp:kestreldesk', { kind: 'client', clientId: 'app-123', clientSecret: 'CANARY-secret-9' })
    expect(fake.leave).toHaveBeenCalled()
  })

  test('H2b: a plain sign-in whose login server wants an app turns into the app card; once the app is saved a later refusal is a sign-in again', async () => {
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'no_client' }))
    await show(); await check()
    await press('Sign in to Kestreldesk')
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.no_client)
    expect(field('connect-client-id')).toBeTruthy()
    fake.giveCredential.mockResolvedValue(undefined)
    fake.startSignIn.mockRejectedValueOnce(new AgentError('invalid', 'x', { reason: 'signin_refused' }))
    await fill('connect-client-id', 'app-1')
    await press(/^Save app and sign in/)
    expect(fake.giveCredential).toHaveBeenCalledTimes(1)
    expect(notice()?.textContent).toContain(CONNECT_REASON_TEXT.signin_refused)
    expect(button('Sign in to Kestreldesk')).toBeDefined()
    expect(page().querySelector('#connect-client-id')).toBeNull()
  })

  test('the address help is one live element before and during the check; an error is wired to the field', async () => {
    let answer!: (d: DetectAnswer) => void
    fake.detect.mockReturnValue(new Promise<DetectAnswer>(r => { answer = r }))
    await show()
    const help = page().querySelector('#connect-address-help')!
    expect(help.getAttribute('role')).toBe('status')
    await fill('connect-address', 'mcp.kestreldesk.com/mcp')
    await press('Continue')
    expect(page().querySelector('#connect-address-help')).toBe(help)
    expect(help.textContent).toContain('Asking mcp.kestreldesk.com')
    await act(async () => answer(found({}))); await flush()
    // Back at the address (Change): the same element is there again, with its first words.
    await press('Change')
    expect(page().querySelector('#connect-address-help')).not.toBeNull()
    expect(page().querySelector('#connect-address-help')!.getAttribute('role')).toBe('status')
    await fill('connect-address', 'http://x.example.com')
    await press('Continue')
    const err = page().querySelector('#connect-address-error')!
    expect(err.textContent).toBe('Use a full address that starts with https://')
    expect(field('connect-address').getAttribute('aria-describedby')?.split(' ')).toEqual(expect.arrayContaining(['connect-address-error', 'connect-address-help']))
  })

  test('M3b: when a step becomes the current one after the page is open, focus moves to its heading; on first open it does not', async () => {
    fake.detect.mockResolvedValue(found({}))
    await show()
    expect(document.activeElement?.tagName).not.toBe('H2')
    await check()
    const h2 = step('signin').querySelector('h2')!
    expect(h2.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(h2)
    // A page opened on a connection (a link, a return) doesn't take focus.
    await act(async () => root.unmount()); root = createRoot(host)
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(document.activeElement?.tagName).not.toBe('H2')
  })

  test('the Authorization prefix follows the hub\'s rule, and a refused prepare is said neutrally', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    await show(); await check('https://mcp.ledgerline.io/mcp')
    await press('Edit where the key goes')
    await fill('connect-key-prefix', '2fa ')
    expect(text()).toContain('Use a word and a space, such as "Bearer ".')
    // Authorization with no prefix is refused too (the hub's rule), and the save is held.
    await fill('connect-key-prefix', '')
    expect(text()).toContain('Use a word and a space, such as "Bearer ".')
    await fill('connect-key', 'k-123')
    expect(button('Save key and connect')?.disabled).toBe(true)
    await fill('connect-key', '')
    await fill('connect-key-prefix', 'Bearer ')
    expect(text()).not.toContain('Use a word and a space')
    await fill('connect-key', 'k-123')
    fake.prepare.mockRejectedValueOnce(new AgentError('invalid', 'x'))
    await press('Save key and connect')
    expect(notice()?.textContent).toContain("We couldn't set that up. Check the name and the address, then try again.")
    expect(notice()?.textContent).not.toContain('already used')
  })

  test('a key or secret with a space is refused at the page before anything is prepared', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    await show(); await check('https://mcp.ledgerline.io/mcp')
    await fill('connect-key', 'two words')
    expect(text()).toContain("That has a space or a character we can't send. Paste it again.")
    expect(text()).not.toContain('two words')
    expect(button('Save key and connect')?.disabled).toBe(true)
    expect(fake.prepare).not.toHaveBeenCalled()
    await act(async () => root.unmount()); root = createRoot(host)
    fake.detect.mockResolvedValue(found({ outcome: 'signin_needs_app' }))
    await show(); await check()
    // Step 1 shows where to register the app; its ID and secret are pasted at step 2.
    await press('Add ID and secret')
    await fill('connect-client-id', 'app-1')
    await fill('connect-client-secret', 'a b')
    expect(text()).toContain("That has a space or a character we can't send. Paste it again.")
    expect(button(/^Save app and sign in/)?.disabled).toBe(true)
    expect(fake.prepare).not.toHaveBeenCalled()
  })

  test('M6a: a live connection whose tools can\'t be read says so at Connected, with a way to read again and a way back', async () => {
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'We couldn\'t save that. Try again in a moment.'))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').textContent).toContain("We couldn't read its actions")
    expect(step('connected').textContent).not.toContain('Reading what was confirmed')
    fake.tools.mockResolvedValueOnce(snapshot([tool('a', { mode: 'read' })]))
    await press('Read its actions again')
    expect(step('connected').textContent).toContain('Kestreldesk is connected')
    expect(button('Done')).toBeDefined()
  })

  test('M6b: opening another connection drops the last one at once, and a slow answer for the first never replaces the second', async () => {
    let slow!: (c: ConnectionDetail) => void
    fake.read.mockImplementation((id: string) => id === 'mcp:first' ? new Promise(r => { slow = r as (c: ConnectionDetail) => void }) : Promise.resolve(conn({ id: 'mcp:second', slug: 'second', name: 'Second', state: 'waiting_signin' })))
    useUi.setState({ connectKey: 'first' })
    await show()
    expect(text()).toContain('Opening the connection')
    await act(async () => useUi.setState({ connectKey: 'second' })); await flush()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Second')
    await act(async () => slow(conn({ id: 'mcp:first', slug: 'first', name: 'First', state: 'needs_review' }))); await flush()
    expect(page().querySelector('[role="dialog"] h2')?.textContent, 'the late answer was ignored').toBe('Connect Second')
    expect(fake.tools).not.toHaveBeenCalled()
  })

  test('M6b2: a connection that is gone while another is open shows nothing of the old one', async () => {
    fake.read.mockResolvedValueOnce(conn({ state: 'waiting_signin' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Kestreldesk')
    fake.read.mockRejectedValueOnce(new AgentError('not_found', 'x'))
    await act(async () => useUi.setState({ connectKey: 'gone' })); await flush()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Add a connector')
    expect(text()).not.toContain('Kestreldesk')
    expect(notice()?.textContent).toContain("We can't find that connection.")
  })

  test('M6c: after a conflict the "read again" sentence shows only when the read worked; when it did not, the read\'s own failure shows with a way to retry', async () => {
    await reviewing(confirmed(TICKETS))
    fake.confirmTools.mockRejectedValueOnce(new AgentError('conflict', 'x'))
    fake.tools.mockRejectedValueOnce(new AgentError('unavailable', 'We couldn\'t save that. Try again in a moment.'))
    await press('Confirm and connect')
    expect(notice()?.textContent).not.toContain("It's been read again.")
    expect(notice()?.textContent).toContain("We couldn't read its actions")
    expect(page().querySelectorAll('[data-connect-notice]')).toHaveLength(1)
    // The retry is there, and it reads the list again and brings the review back.
    fake.tools.mockResolvedValueOnce({ ...snapshot(confirmed([tool('only_one', { readOnlyHint: true })])), generation: 5, rev: 9 })
    await press('Read its actions again')
    expect(page().querySelector('[data-permission="only_one"]')).not.toBeNull()
    expect(notice()).toBeNull()
  })

  test('M6d: leaving a connection for the bare page before it has been read drops its late answer', async () => {
    let slow!: (c: ConnectionDetail) => void
    fake.read.mockReturnValue(new Promise<ConnectionDetail>(r => { slow = r }))
    useUi.setState({ connectKey: 'first' })
    await show()
    await act(async () => useUi.setState({ connectKey: '' })); await flush()
    await act(async () => slow(conn({ id: 'mcp:first', slug: 'first', name: 'First', state: 'waiting_signin' }))); await flush()
    expect(page().querySelector('[role="dialog"] h2')?.textContent, 'the late answer was ignored').toBe('Add a connector by address')
    expect(step('address').getAttribute('data-state')).toBe('now')
  })

  test('L10: the key and secret fields ask browsers not to keep them', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    await show(); await check('https://mcp.ledgerline.io/mcp')
    for (const id of ['connect-key']) {
      const f = field(id)
      expect(f.getAttribute('autocomplete')).toBe('new-password')
      expect(f.hasAttribute('data-1p-ignore')).toBe(true)
      expect(f.getAttribute('data-lpignore')).toBe('true')
    }
    await act(async () => root.unmount()); root = createRoot(host)
    fake.detect.mockResolvedValue(found({ outcome: 'signin_needs_app' }))
    await show(); await check()
    // Step 1 shows where to register the app; its ID and secret are pasted at step 2.
    await press('Add ID and secret')
    const s = field('connect-client-secret')
    expect(s.getAttribute('autocomplete')).toBe('new-password')
    expect(s.hasAttribute('data-1p-ignore')).toBe(true)
    expect(s.getAttribute('data-lpignore')).toBe('true')
  })

  test('L12: the snapshot time reads as a day word, not always "today"', async () => {
    const old = snapshot(confirmed(TICKETS))
    old.list = { ...old.list!, fetchedAt: { iso: new Date(Date.now() - 3 * 86_400_000).toISOString(), ms: Date.now() - 3 * 86_400_000 } }
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(old)
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(text()).toContain('Taken')
    expect(text()).not.toContain('Taken today at')
  })
})

describe('CI round: the structure axe reads, and the open path\'s first moments', () => {
  /** A definition list holds only `dt` and `dd`, or `div`s that hold only those (axe: definition-list, dlitem). */
  const badLists = () => [...page().querySelectorAll('dl')].filter(dl => [...dl.children].some(c => {
    if (c.tagName === 'DT' || c.tagName === 'DD') return false
    return !(c.tagName === 'DIV' && [...c.children].length > 0 && [...c.children].every(g => g.tagName === 'DT' || g.tagName === 'DD'))
  }))
  test('every definition list stays valid with the name and the key\'s place open', async () => {
    fake.detect.mockResolvedValue(found({ outcome: 'key', destinations: destinations({ mcp: 'https://mcp.ledgerline.io/mcp' }) }))
    await show(); await check('https://mcp.ledgerline.io/mcp')
    expect(page().querySelectorAll('dl').length).toBeGreaterThan(0)
    expect(badLists()).toHaveLength(0)
    await press('Edit name'); await press('Edit where the key goes')
    expect(page().querySelector('#connect-name')).not.toBeNull()
    expect(page().querySelector('#connect-key-header')).not.toBeNull()
    expect(badLists(), 'with both edit panels open').toHaveLength(0)
    await act(async () => root.unmount()); root = createRoot(host)
    useUi.setState({ connectKey: '' })
    fake.detect.mockResolvedValue(found({}))
    await show(); await check()
    await press('Edit name')
    expect(badLists(), 'a sign-in with the name open').toHaveLength(0)
    await act(async () => root.unmount()); root = createRoot(host)
    fake.detect.mockResolvedValue(found({ outcome: 'not_mcp', reason: 'not_mcp', destinations: destinations({ mcp: 'https://parcelwise.com' }), connector: 'parcel-wise' }))
    await show(); await check('https://parcelwise.com')
    await press('Edit name')
    expect(badLists(), 'the built connector card').toHaveLength(0)
  })

  test('while an open address is being set up its button can\'t be pressed again; refused, the step stays with the name to fix', async () => {
    let prepared!: (c: ConnectionDetail) => void
    fake.detect.mockResolvedValue(found({ outcome: 'open', era: 'modern', destinations: destinations() }))
    fake.prepare.mockReturnValue(new Promise<ConnectionDetail>(r => { prepared = r }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await show(); await check()
    await press('Connect Kestreldesk')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(button('Connect Kestreldesk')?.disabled, 'nothing to click while it is set up').toBe(true)
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValue(conn({ path: 'none', state: 'live' }))
    await act(async () => prepared(conn({ path: 'none', state: 'needs_review' }))); await flush()
    expect(step('connected').getAttribute('data-state')).toBe('now')
    // Refused: the card is there to fix the name.
    await act(async () => root.unmount()); root = createRoot(host)
    useUi.setState({ connectKey: '' })
    fake.prepare.mockReset()
    fake.prepare.mockRejectedValue(new AgentError('invalid', 'x'))
    await show(); await check(); await press('Connect Kestreldesk')
    expect(button('Connect Kestreldesk')?.disabled).toBe(false)
    expect(button('Edit name')).toBeDefined()
  })
})

describe('Wasim\'s screenshot calls, 2026-11-29', () => {
  test('a review row holds its whole description as plain text with the row closed, one line until Show more opens it', async () => {
    const long = '## Lists helpdesk tickets, newest first.\nReturns `id`, **subject**, status, assignee and updated_at for each. ' + 'More words that would run past two lines on a phone. '.repeat(6)
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(confirmed([tool('list_tickets', { readOnlyHint: true, description: long })])))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    const row = page().querySelector('[data-permission="list_tickets"]')!
    expect(page().querySelector('[data-model-text]'), 'the row is closed').toBeNull()
    // Every word is there (only the line is cut, by CSS); the markdown marks are not. Show more and its line are ToolDescription.test.ts.
    const text = row.querySelector('[data-tool-description="closed"] > span')
    expect(text?.textContent, 'the full description is in the list').toBe(long.replace('## ', '').replace(/`|\*\*/g, '').trim())
  })
})

describe("a catalog row's Connect", () => {
  test('opens the dialog on its tool: its exact address is checked at once, and it is named and lined from the catalog with no address line', async () => {
    fake.detect.mockResolvedValueOnce(found({ destinations: destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' }) }))
    useUi.setState({ connectEntry: 'klaviyo' })
    await show()
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.klaviyo.com/mcp')
    // Taken once: a later open of the dialog is a plain one.
    expect(useUi.getState().connectEntry).toBe('')
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Klaviyo')
    expect(step('signin').querySelector('h2 + p')?.textContent).toBe('Email and SMS campaigns, flows, lists and profiles.')
    expect(step('signin').querySelector('img')?.getAttribute('src')).toBe('/logos/klaviyo.svg')
    expect(page().querySelector('[data-facts]')).toBeNull()
    expect(button('Sign in to Klaviyo')).toBeDefined()
  })
  test('says what it may do before anyone signs in, while its address is checked and beside the sign-in; one that only reads says it can\'t change anything', async () => {
    const klaviyo = [['reads', 'Reads email and SMS campaigns, flows, lists and profiles'], ['asks', 'Asks you before it changes anything']]
    let answer!: (d: DetectAnswer) => void
    fake.detect.mockReturnValueOnce(new Promise<DetectAnswer>(r => { answer = r }))
    useUi.setState({ connectEntry: 'klaviyo' })
    await show()
    expect(points(step('address'))).toEqual(klaviyo)
    await act(async () => answer(found({ destinations: destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' }) })))
    await flush()
    expect(points(step('signin'))).toEqual(klaviyo)
    await act(async () => root.unmount()); root = createRoot(host)
    const reader = CATALOG.find(e => /Reads only/.test(e.line))!
    fake.detect.mockResolvedValueOnce(found({ destinations: destinations({ ...SIGNIN, mcp: reader.endpoint }) }))
    useUi.setState({ page: 'connect', connectEntry: reader.key })
    await show()
    expect(points(step('signin'))[1]).toEqual(['asks', "Can't change anything"])
    expect(points(step('signin'))[0]![1]).not.toContain('Reads only')
  })
  test('a refused check stays on the tool with why, and Try again checks the same address', async () => {
    fake.detect.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    useUi.setState({ connectEntry: 'klaviyo' })
    await show()
    expect(notice()).not.toBeNull()
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect Klaviyo')
    fake.detect.mockResolvedValueOnce(found({ destinations: destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' }) }))
    await press('Try again')
    expect(fake.detect).toHaveBeenLastCalledWith('https://mcp.klaviyo.com/mcp')
    expect(step('signin').getAttribute('data-state')).toBe('now')
  })
  test('a Member gets only the line to ask an admin, and nothing is checked', async () => {
    fake.me = { name: 'Dana', can: { editTechnical: false } }
    useUi.setState({ connectEntry: 'klaviyo' })
    await show()
    expect(text()).toContain('Only an admin can connect it. Ask Sam.')
    expect(fake.detect).not.toHaveBeenCalled()
  })
})

describe("a chat card's address", () => {
  const CARD = { chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', questionId: 'q_CCCCCCCCCCCCCCCCCCCCCC', slug: '', kind: 'address' as const, address: 'https://mcp.kestreldesk.com/mcp' }
  const stored = () => JSON.parse(sessionStorage.getItem('inhouse.connect-chat') ?? 'null') as typeof CARD | null

  test("is checked once the page opens from the card's click, says Inhouse doesn't know it, and the sign-in comes back to its slug", async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    expect(fake.detect).toHaveBeenCalledTimes(1)
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.kestreldesk.com/mcp')
    expect(page().querySelector('[data-from-chat]')?.textContent).toContain('Not a connector Inhouse knows.')
    await press('Sign in to Kestreldesk')
    expect(stored()).toEqual({ ...CARD, slug: 'kestreldesk' })
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })

  test('a card for the Admin alone opens on Just me, and what is prepared is their own connection', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, who: 'me' }))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ personal: true, slug: expect.stringMatching(/^kestreldesk[a-z0-9]{4}$/) })
  })

  test('a card for a listed tool shows no "not a tool Inhouse knows" line', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, address: 'https://mcp.klaviyo.com/mcp', who: 'me', listed: true }))
    fake.detect.mockResolvedValue(found({ destinations: destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' }) }))
    await show()
    expect(step('signin').getAttribute('data-state')).toBe('now')
    expect(page().querySelector('[data-from-chat]')).toBeNull()
  })

  test("back at its slug, it connects with the hub's defaults by itself, answers the card Connect, and goes back to the chat", async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.answerQuestion.mockResolvedValue({})
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(fake.detect).not.toHaveBeenCalled()
    expect(fake.confirmTools.mock.calls[0]![1]).toEqual({ generation: 2, ifRev: 3, defaults: TICKETS.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(fake.answerQuestion).toHaveBeenCalledWith(CARD.questionId, 'Connect')
    expect(stored()).toBeNull()
    await flush()
    // Answered: straight back to the chat, where the agent carries on.
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
  })

  test('closed while its tools are being set up, the connect still answers the card once, also when the dialog opens again at the now-live connection', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.tools.mockResolvedValueOnce(snapshot(TICKETS)).mockResolvedValue(snapshot(confirmed(TICKETS)))
    fake.answerQuestion.mockResolvedValue({})
    let land!: (v: { rev: number }) => void
    fake.confirmTools.mockImplementation(() => new Promise(r => { land = r }))
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    // While it's on its way the dialog says closing is safe.
    expect(page().querySelector('[data-carries-on]')?.textContent).toBe('You can close this. Setting up carries on.')
    await press('Close')
    act(() => root.unmount()); root = createRoot(host)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    // Opened again before it lands, at the connection that is now live: it shows Connected and answers nothing itself.
    useUi.setState({ page: 'connect', connectKey: 'kestreldesk' })
    await show()
    expect(step('connected').getAttribute('data-state')).toBe('now')
    await act(async () => land({ rev: 4 })); await flush()
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
    expect(fake.answerQuestion).toHaveBeenCalledWith(CARD.questionId, 'Connect')
    expect(stored()).toBeNull()
    act(() => root.unmount()); root = createRoot(host)
    await show()
    await flush()
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
  })

  test('a connect a chat card started offers no trust, even for a tool made to receive store data, also when the card could not be answered', async () => {
    const KLAVIYO = destinations({ ...SIGNIN, mcp: 'https://mcp.klaviyo.com/mcp' })
    const klaviyo = (o: Partial<ConnectionDetail> = {}) => conn({ destinations: KLAVIYO, name: 'Klaviyo', slug: 'klaviyo', id: 'mcp:klaviyo', ...o })
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, address: 'https://mcp.klaviyo.com/mcp', slug: 'klaviyo' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.answerQuestion.mockRejectedValue(new Error('gone'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(klaviyo({ state: 'needs_review' })).mockResolvedValue(klaviyo({ state: 'live', rev: 4 }))
    useUi.setState({ connectKey: 'klaviyo' })
    await show()
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(step('connected').textContent).toContain('Klaviyo is connected')
    expect(step('connected').querySelector('[data-connect-trust]')).toBeNull()
    await press('Done')
    expect(fake.setTrusted).not.toHaveBeenCalled()
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
    warn.mockRestore()
  })

  test('a card the connect couldn\'t answer stays in the dialog, and Done goes back to the task', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.read.mockResolvedValue(conn({ state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.answerQuestion.mockRejectedValue(new AgentError('not_found', 'gone'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await flush()
    expect(useUi.getState().page).toBe('connect')
    expect(text()).toContain("The task isn't waiting for this any more.")
    await press('Done')
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
    warn.mockRestore()
  })

  test('an answer that never arrived is told as that, keeps the way back, and Try again sends it again', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('offline', "You're offline. Check your connection and try again.")).mockResolvedValue({})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await flush()
    expect(text()).not.toContain("isn't waiting")
    expect(page().querySelector('[data-chat-answer]')?.textContent).toContain("You're offline. Check your connection and try again.")
    expect(stored()).toEqual({ ...CARD, slug: 'kestreldesk' })
    await press('Try again')
    expect(fake.answerQuestion).toHaveBeenCalledTimes(2)
    expect(stored()).toBeNull()
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  test('an answer that was saved while its reply was lost: Try again finds it settled and goes back to the chat', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('offline', "You're offline. Check your connection and try again.")).mockRejectedValue(new AgentError('conflict', 'settled'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.confirmTools.mockResolvedValue({ rev: 4 })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValue(conn({ state: 'live' }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await flush()
    // The saved answer's own notice arrives, and the card is no longer open: Try again still has it.
    fake.questions.mockResolvedValue([{ id: CARD.questionId, state: 'answered' }])
    await act(async () => { for (const fn of fake.changed.get('approvals') ?? []) fn() })
    await flush()
    await press('Try again')
    expect(fake.answerQuestion).toHaveBeenCalledTimes(2)
    expect(stored()).toBeNull()
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
    warn.mockRestore()
  })

  test('opened at a tool that is already connected, it answers the card Connect once and goes back to the chat', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, slug: 'kestreldesk' }))
    fake.read.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot(confirmed(TICKETS)))
    fake.answerQuestion.mockResolvedValue({})
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    await flush()
    expect(fake.answerQuestion.mock.calls).toEqual([[CARD.questionId, 'Connect']])
    expect(stored()).toBeNull()
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
  })

  test('a tool found already connected when the card\'s Connect is pressed answers the card with no second sign-in', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn({ state: 'live' }))
    fake.tools.mockResolvedValue(snapshot(confirmed(TICKETS)))
    fake.answerQuestion.mockResolvedValue({})
    await show()
    await press('Sign in to Kestreldesk')
    await flush()
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.answerQuestion.mock.calls).toEqual([[CARD.questionId, 'Connect']])
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
  })

  test('at every step, closing goes back to the task the card is in, not to Tools (a sign-in that failed leaves no one stranded)', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockRejectedValue(new AgentError('invalid', 'bad'))
    await show()
    await press('Sign in to Kestreldesk')
    await press('Close')
    expect(useUi.getState()).toMatchObject({ page: 'chats', chat: CARD.chatId })
    // Left without finishing: the card stays open in the chat (Connect again or Not now), and its way back goes.
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })

  test('another address typed in its place is connected as any other: the card is not answered for it', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, address: 'https://mcp.other.io/mcp' }))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await press('Change')
    await check()
    await press('Sign in to Kestreldesk')
    expect(stored()?.slug).toBe('')
  })

  test('left without finishing, the card lets go: opening the dialog again is a plain one', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    await show()
    act(() => root.unmount())
    expect(stored()).toBeNull()
    root = createRoot(host)
    fake.detect.mockReset()
    await show()
    expect(fake.detect).not.toHaveBeenCalled()
    expect(page().querySelector('[data-from-chat]')).toBeNull()
    expect(step('address').getAttribute('data-state')).toBe('now')
  })

  test('leaving for the sign-in keeps the way back', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await press('Sign in to Kestreldesk')
    act(() => root.unmount())
    root = createRoot(host)
    expect(stored()).toEqual({ ...CARD, slug: 'kestreldesk' })
  })

  test('a card answered or expired meanwhile is dropped: nothing is checked, and the page is a plain one', async () => {
    // Settled (not listed as open), or unknown because the read failed: either way the page never acts on it.
    for (const read of [async () => [{ id: CARD.questionId, state: 'answered' }], async () => { throw new Error('down') }]) {
      sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
      fake.questions.mockReset().mockImplementation(read)
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      await show()
      expect(fake.detect).not.toHaveBeenCalled()
      expect(stored()).toBeNull()
      expect(page().querySelector('[data-from-chat]')).toBeNull()
      expect((page().querySelector('input') as HTMLInputElement | null)?.value ?? '').toBe('')
      warn.mockRestore()
      act(() => root.unmount()); root = createRoot(host)
    }
  })

  test('a card answered elsewhere later is dropped on the approvals notice; a failed read keeps it', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(CARD))
    fake.detect.mockResolvedValue(found({}))
    await show()
    expect(page().querySelector('[data-from-chat]')).not.toBeNull()
    const notify = async () => { await act(async () => { for (const fn of fake.changed.get('approvals') ?? []) fn() }); await flush() }
    // Unknown (the read failed): it was open when last read, so it stays.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    fake.questions.mockRejectedValue(new Error('down'))
    await notify()
    expect(page().querySelector('[data-from-chat]')).not.toBeNull()
    expect(stored()).toEqual(CARD)
    // Still open: nothing changes.
    fake.questions.mockResolvedValue([{ id: CARD.questionId, state: 'open' }])
    await notify()
    expect(page().querySelector('[data-from-chat]')).not.toBeNull()
    // Answered in the chat: the page lets the card go.
    fake.questions.mockResolvedValue([{ id: CARD.questionId, state: 'answered' }])
    await notify()
    expect(page().querySelector('[data-from-chat]')).toBeNull()
    expect(stored()).toBeNull()
    warn.mockRestore()
  })

  test('a card for the Admin alone settled elsewhere keeps Just me on the tool already found: it never turns into the team\'s', async () => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify({ ...CARD, who: 'me' }))
    fake.detect.mockResolvedValue(found({}))
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://auth.kestreldesk.com/authorize?x=1', host: 'auth.kestreldesk.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    fake.questions.mockResolvedValue([{ id: CARD.questionId, state: 'answered' }])
    await act(async () => { for (const fn of fake.changed.get('approvals') ?? []) fn() }); await flush()
    expect(stored()).toBeNull()
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ personal: true })
  })

  test('without a card, the bare page checks nothing by itself', async () => {
    await show()
    expect(fake.detect).not.toHaveBeenCalled()
    expect(page().querySelector('[data-from-chat]')).toBeNull()
  })
})

// The team's own app (a login server with no registration, as GitHub's is) and an API key in place of a sign-in, in the
// dialog. Ways it could break, written first:
//  - step 1 shows no callback address, another one than detect gave, or one Copy doesn't put on the clipboard exactly;
//  - the permissions are lost, counted wrong, or a scope the server sent is drawn as markup;
//  - a login server that turned the app away reads as a plain failure, loses the ID, keeps the secret, or leaves the
//    person at a Sign in that is turned away the same way again;
//  - an Admin can't replace the app while the connection waits for its sign-in;
//  - Use an API key instead is offered on a live login or a built connector, or moves the connection without the
//    generation read, or sends the key anywhere but the credential route;
//  - a reason code is printed on a notice instead of being kept for Copy details.
describe("the team's own app and an API key instead", () => {
  const REDIRECT = 'https://brand.example.com/api/connect/callback'
  const GITHUB = destinations({ mcp: 'https://api.githubcopilot.com/mcp/', issuer: 'https://github.com/login/oauth', authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token' })
  const SCOPES = ['repo', 'workflow', 'read:org', 'project', 'gist', 'notifications', 'read:discussion', 'read:packages', 'read:user', 'user:email', '<b>x</b>']
  const needsApp = () => found({ outcome: 'signin_needs_app', destinations: GITHUB, redirectUri: REDIRECT, scopes: SCOPES })
  const github = (o: Partial<ConnectionDetail> = {}) => conn({ id: 'mcp:github', slug: 'github', name: 'GitHub', destinations: GITHUB, ...o })

  test('step 1: the callback address to copy exactly, and what the sign-in asks for, in words, with See all; then step 2', async () => {
    fake.detect.mockResolvedValue(needsApp())
    await show()
    await check('https://api.githubcopilot.com/mcp/')
    expect(page().querySelector('[role="dialog"] h2')?.textContent).toBe('Connect GitHub')
    expect(page().querySelector('[data-step-of]')?.textContent).toBe('Step 1 of 2')
    expect(text()).toContain('Register an app at GitHub')
    expect(page().querySelector('[data-redirect-address]')?.textContent).toBe(REDIRECT)
    // Where a line may end: after a slash, so no last letter is left alone on one.
    expect(page().querySelector('[data-redirect-address]')?.innerHTML.split('<wbr>')).toEqual(['https://brand.example.com/', 'api/', 'connect/', 'callback'])
    await press('Copy')
    expect(fake.clipboard).toHaveBeenCalledWith(REDIRECT)
    expect(button('Copied')).toBeDefined()
    const scopes = page().querySelector('[data-scopes]')!
    expect(scopes.textContent).toContain('Signing in lets Inhouse read and change your repositories, private ones too, and 10 more.')
    await press(/^See all 11/)
    const list = await vi.waitFor(() => { const l = page().querySelector('[data-scope-list]'); if (!l) throw new Error('no list'); return l })
    expect([...list.querySelectorAll('li')].map(l => l.textContent)).toContain('Private repositories')
    // A scope the table doesn't know shows as the server spelled it, as text: never markup.
    expect([...list.querySelectorAll('li')].map(l => l.textContent)).toContain('<b>x</b>')
    expect(list.querySelector('b')).toBeNull()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    await press('Add ID and secret')
    expect(page().querySelector('[data-step-of]')?.textContent).toBe('Step 2 of 2')
    expect(field('connect-client-secret').type).toBe('password')
    await press('Back')
    expect(page().querySelector('[data-redirect-address]')).not.toBeNull()
  })

  test('a login server that turned the app away: step 2 again, the ID kept, the secret empty and focused, why in words and the code in Copy details only', async () => {
    fake.detect.mockResolvedValue(needsApp())
    fake.prepare.mockResolvedValue(github())
    fake.giveCredential.mockResolvedValue(undefined)
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://github.com/login/oauth/authorize?x=1', host: 'github.com', expiresAt: { iso: '', ms: 0 } })
    await show()
    await check('https://api.githubcopilot.com/mcp/')
    await press('Add ID and secret')
    await fill('connect-client-id', 'Iv23liQ8nR2xKp7vT4mZ')
    await fill('connect-client-secret', 'CANARY-secret-a1')
    await press('Save app and sign in at github.com')
    expect(fake.leave).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?x=1')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('CANARY-secret-a1')
    // Back from github.com, turned away at the code exchange: the dialog opens again where it stands.
    await act(async () => root.unmount()); root = createRoot(host)
    const { rememberReturnRefusal } = await import('./pending')
    rememberReturnRefusal({ slug: 'github', code: 'client_fault', reason: null, vendor: { error: 'invalid_client', description: null } })
    fake.read.mockResolvedValue(github())
    useUi.setState({ connectKey: 'github' })
    await show()
    expect(notice()?.textContent).toContain("github.com didn't accept that app")
    expect(notice()?.textContent).toContain("The client ID or secret doesn't match an app there.")
    expect(notice()?.textContent).not.toMatch(/credential_rejected|client_fault|invalid_client/)
    expect(field('connect-client-id').value).toBe('Iv23liQ8nR2xKp7vT4mZ')
    expect(field('connect-client-secret').value).toBe('')
    expect(document.activeElement).toBe(field('connect-client-secret'))
    expect(page().querySelector('[data-where]')?.textContent).toContain('OAuth Apps')
    await press('Copy details')
    expect(String(fake.clipboard.mock.calls.at(-1)![0])).toContain('Reason: credential_rejected')
    expect(String(fake.clipboard.mock.calls.at(-1)![0])).toContain('github.com said: invalid_client')
    // A new secret replaces the app, and the sign-in starts again.
    fake.leave.mockClear()
    await fill('connect-client-secret', 'CANARY-secret-b2')
    await press('Save app and sign in at github.com')
    expect(fake.giveCredential).toHaveBeenLastCalledWith('mcp:github', { kind: 'client', clientId: 'Iv23liQ8nR2xKp7vT4mZ', clientSecret: 'CANARY-secret-b2' })
    expect(fake.leave).toHaveBeenCalled()
    expect(document.body.innerHTML).not.toContain('CANARY-secret')
  })

  test('an app this tab never saved (Replace app on the tool page, another tab) turned away: step 2 with the ID the hub holds', async () => {
    const { rememberReturnRefusal } = await import('./pending')
    rememberReturnRefusal({ slug: 'github', code: 'client_fault', reason: null, vendor: { error: 'invalid_client', description: null } })
    fake.read.mockResolvedValue(github({ clientId: 'Iv23-held-by-hub' }))
    useUi.setState({ connectKey: 'github' })
    await show()
    expect(notice()?.textContent).toContain("github.com didn't accept that app")
    expect(field('connect-client-id').value).toBe('Iv23-held-by-hub')
    expect(field('connect-client-secret').value).toBe('')
  })

  test('a client the login server turned away at a server that registers Inhouse itself is a plain refusal, not the app form', async () => {
    const { rememberReturnRefusal } = await import('./pending')
    rememberReturnRefusal({ slug: 'kestreldesk', code: 'client_fault', reason: null })
    fake.read.mockResolvedValue(conn({ destinations: { ...SIGNIN, registration: 'https://auth.kestreldesk.com/register' } }))
    useUi.setState({ connectKey: 'kestreldesk' })
    await show()
    expect(notice()?.textContent).toContain("Kestreldesk's login server turned Inhouse away.")
    expect(page().querySelector('#connect-client-id')).toBeNull()
    expect(button('Sign in to Kestreldesk')).toBeDefined()
  })

  test('while the sign-in waits, an Admin can change the app this tab saved: step 2, with the ID as it was', async () => {
    sessionStorage.setItem('inhouse.connect-app', JSON.stringify({ slug: 'github', id: 'Iv23-old', info: { redirectUri: REDIRECT, scopes: ['repo'] } }))
    fake.read.mockResolvedValue(github())
    useUi.setState({ connectKey: 'github' })
    await show()
    expect(page().querySelector('[data-scopes]')?.textContent).toContain('read and change your repositories')
    await press('Change the app')
    expect(field('connect-client-id').value).toBe('Iv23-old')
    expect(field('connect-client-secret').value).toBe('')
    fake.giveCredential.mockResolvedValue(undefined)
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://github.com/login/oauth/authorize', host: 'github.com', expiresAt: { iso: '', ms: 0 } })
    await fill('connect-client-id', 'Iv23-new')
    await fill('connect-client-secret', 'CANARY-secret-c3')
    await press('Save app and sign in at github.com')
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:github', { kind: 'client', clientId: 'Iv23-new', clientSecret: 'CANARY-secret-c3' })
    // A connection this tab saved no app for offers no change.
    await act(async () => root.unmount()); root = createRoot(host)
    sessionStorage.clear()
    await show()
    expect(button('Change the app')).toBeUndefined()
  })

  test('Use an API key instead, on a new connect: the key form with Sign in instead; the key is prepared on the key path at the sign-in\'s address', async () => {
    fake.detect.mockResolvedValue(needsApp())
    await show()
    await check('https://api.githubcopilot.com/mcp/')
    await press('Use an API key instead')
    expect(page().querySelector('[role="dialog"] p')?.textContent).toBe('Use your GitHub API key instead of signing in.')
    expect(text()).toContain('Only sent to')
    expect(text()).toContain('api.githubcopilot.com')
    await press('Sign in instead')
    expect(page().querySelector('[data-redirect-address]')).not.toBeNull()
    await press('Use an API key instead')
    fake.prepare.mockResolvedValue(github({ path: 'key', state: 'waiting_key' }))
    fake.giveCredential.mockResolvedValue(undefined)
    fake.read.mockResolvedValue(github({ path: 'key', state: 'needs_review' }))
    fake.tools.mockResolvedValue(snapshot(TICKETS))
    await fill('connect-key', 'CANARY-pat-1')
    await press('Save key and connect')
    expect(fake.prepare).toHaveBeenCalledWith({ slug: 'github', name: 'GitHub', about: '', binding: { transport: 'https', path: 'key', destinations: GITHUB, key: { header: 'Authorization', prefix: 'Bearer ' }, settings: {} } })
    expect(fake.giveCredential).toHaveBeenCalledWith('mcp:github', { kind: 'key', key: 'CANARY-pat-1' })
    expect(JSON.stringify(fake.prepare.mock.calls)).not.toContain('CANARY-pat-1')
    expect(document.body.innerHTML).not.toContain('CANARY-pat-1')
  })

  test('Use an API key instead, on a sign-in that waits or lost its login: the same connection moves to the key path at the generation read', async () => {
    for (const state of ['waiting_signin', 'sign_in_again'] as const) {
      fake.prepare.mockReset(); fake.giveCredential.mockReset()
      fake.read.mockResolvedValue(github({ state, generation: 3 }))
      useUi.setState({ connectKey: 'github' })
      await show()
      await press('Use an API key instead')
      fake.prepare.mockResolvedValue(github({ path: 'key', state: 'waiting_key', generation: 4 }))
      fake.giveCredential.mockResolvedValue(undefined)
      await fill('connect-key', 'CANARY-pat-2')
      fake.read.mockResolvedValue(github({ path: 'key', state: 'needs_review', generation: 5 }))
      fake.tools.mockResolvedValue(snapshot(TICKETS))
      await press('Save key and connect')
      expect(fake.prepare, state).toHaveBeenCalledWith({
        slug: 'github', name: 'GitHub', about: '', rebind: { generation: 3 },
        binding: { transport: 'https', path: 'key', destinations: GITHUB, key: { header: 'Authorization', prefix: 'Bearer ' }, settings: {} },
      })
      expect(fake.giveCredential, state).toHaveBeenCalledWith('mcp:github', { kind: 'key', key: 'CANARY-pat-2' })
      await act(async () => root.unmount()); root = createRoot(host)
    }
  })

  test('a key the tool refuses, on a sign-in that just moved to the key path, moves it back to its sign-in', async () => {
    fake.read.mockResolvedValue(github({ state: 'sign_in_again', generation: 3 }))
    useUi.setState({ connectKey: 'github' })
    await show()
    await press('Use an API key instead')
    fake.prepare.mockResolvedValueOnce(github({ path: 'key', state: 'waiting_key', generation: 4 }))
    fake.prepare.mockResolvedValueOnce(github({ state: 'waiting_signin', generation: 5 }))
    fake.giveCredential.mockRejectedValueOnce(new AgentError('invalid', 'refused'))
    await fill('connect-key', 'CANARY-pat-4')
    await press('Save key and connect')
    expect(fake.prepare).toHaveBeenLastCalledWith({
      slug: 'github', name: 'GitHub', about: '', rebind: { generation: 4 },
      binding: { transport: 'https', path: 'signin', destinations: GITHUB, settings: {} },
    })
    // The refusal is told, and the step is the sign-in again, with the key still offered.
    expect(notice()).not.toBeNull()
    expect(button('Sign in to GitHub')).toBeDefined()
    expect(button('Use an API key instead')).toBeDefined()
  })

  test('Use an API key instead is never offered for a key connection or a built connector, and a refused move keeps the sign-in', async () => {
    fake.read.mockResolvedValue(github({ path: 'key', state: 'needs_key' }))
    useUi.setState({ connectKey: 'github' })
    await show()
    expect(button('Use an API key instead')).toBeUndefined()
    expect(button('Sign in instead')).toBeUndefined()
    await act(async () => root.unmount()); root = createRoot(host)
    fake.read.mockResolvedValue(github({ state: 'waiting_signin', generation: 2 }))
    await show()
    await press('Use an API key instead')
    fake.prepare.mockRejectedValueOnce(new AgentError('invalid', 'x'))
    await fill('connect-key', 'CANARY-pat-3')
    await press('Save key and connect')
    expect(fake.giveCredential).not.toHaveBeenCalled()
    expect(notice()).not.toBeNull()
    await press('Sign in instead')
    expect(button('Sign in to GitHub')).toBeDefined()
  })
})
