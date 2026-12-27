// @vitest-environment jsdom
// A connect card, drawn where questions are (a chat, Approvals). Ways it could mislead, written first:
//  - drawing it fetches anything (only the Admin's click may reach the tool's address);
//  - a Member is offered Connect, or a card shows the raw option buttons instead of what it connects;
//  - the card names a host other than the one its sign-in is at, or an address card hides that Inhouse doesn't know it;
//  - Connect answers the question before the tool is connected, or the return from the sign-in starts another sign-in;
//  - a settled card still offers Connect;
//  - its buttons leaving drops the keyboard to the page, or steals it from somewhere else.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, Question } from '../../agent/types'

const fake = vi.hoisted(() => ({
  answerQuestion: vi.fn(), retry: vi.fn(), leave: vi.fn(), go: vi.fn(), openTool: vi.fn(),
  read: vi.fn(), detect: vi.fn(), prepare: vi.fn(), startSignIn: vi.fn(), tools: vi.fn(), confirmTools: vi.fn(),
  me: { memberId: 'm_Admin', can: { editTechnical: true } } as { memberId: string; can: { editTechnical: boolean } } | null,
  demo: null as object | null,
  notify: () => undefined as void,
}))
vi.mock('../../agent', () => ({
  agent: {
    subscribe: (f: () => void) => { fake.notify = f; return () => undefined }, me: () => fake.me, retry: fake.retry, answerQuestion: fake.answerQuestion,
    onQuestionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined,
    connections: { read: fake.read, detect: fake.detect, prepare: fake.prepare, startSignIn: fake.startSignIn, tools: fake.tools, confirmTools: fake.confirmTools },
  },
  get demo() { return fake.demo },
}))
vi.mock('../tools/connect/leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => {
  const ui = { showToast: () => undefined, go: fake.go, openTool: fake.openTool }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui) }
})
const { QuestionCard } = await import('./QuestionCard')
const { ConnectBody } = await import('./ConnectBody')
const { readChatConnect, rememberChatConnect, rememberConnected } = await import('../tools/connect/pending')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const Q = 'q_CCCCCCCCCCCCCCCCCCCCCC'
const CHAT = 'c_EEEEEEEEEEEEEEEEEEEEEE'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const card = (o: Partial<Question> = {}): Question => ({
  id: Q, state: 'open', question: 'Connect Klaviyo?', options: ['Connect', 'Not now'], chatId: CHAT, turnId: 't_FFFFFFFFFFFFFFFFFFFFFF',
  askedBy: 'm_Admin', askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null,
  connect: { kind: 'catalog', catalogKey: 'klaviyo' }, ...o,
} as Question)
const addressCard = () => card({ question: 'Acme Ops runs their warehouse; its docs name this MCP address.', connect: { kind: 'address', address: 'https://mcp.acmeops.io/mcp', host: 'mcp.acmeops.io' } })
const DEST = { mcp: 'https://mcp.klaviyo.com/mcp', metadata: [], issuer: 'https://mcp.klaviyo.com', authorize: 'https://mcp.klaviyo.com/authorize', token: 'https://mcp.klaviyo.com/token', registration: null, revoke: null }
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:klaviyo', slug: 'klaviyo', name: 'Klaviyo', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: DEST,
  era: null, settings: {}, trusted: false, paused: false, state: 'waiting_signin', list: null, ...o,
})
const fetches = () => [fake.read, fake.detect, fake.prepare, fake.startSignIn, fake.tools, fake.confirmTools].reduce((n, f) => n + f.mock.calls.length, 0)

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.answerQuestion, fake.retry, fake.leave, fake.go, fake.openTool, fake.read, fake.detect, fake.prepare, fake.startSignIn, fake.tools, fake.confirmTools]) f.mockReset()
  fake.me = { memberId: 'm_Admin', can: { editTechnical: true } }
  fake.demo = null
  sessionStorage.clear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const show = async (q: Question) => { await act(async () => root.render(createElement(QuestionCard, { question: q }))); await flush() }
const buttons = () => [...host.querySelectorAll('button')].map(b => b.textContent)
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}: ${buttons().join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}

describe('a catalog card', () => {
  test("shows the tool, the host its sign-in is at and what it starts with, and fetches nothing", async () => {
    await show(card())
    const text = host.textContent ?? ''
    expect(host.querySelector('h3')?.textContent).toBe('Connect Klaviyo?')
    expect(host.querySelector('[data-connect-host]')?.textContent).toBe('mcp.klaviyo.com')
    expect(text).toContain('Reads allowed, changes need approval')
    expect(text).not.toContain('Not a tool Inhouse knows')
    expect(buttons()).toEqual(['Connect', 'Not now'])
    expect(fetches()).toBe(0)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })

  test('Connect signs in at that host and keeps the way back to this chat; the question waits until it is connected', async () => {
    fake.read.mockRejectedValue(new (await import('../../agent/types')).AgentError('not_found', 'Not found.'))
    fake.detect.mockResolvedValue({ outcome: 'signin', reason: null, era: null, destinations: DEST, connector: null })
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://mcp.klaviyo.com/authorize?state=s', host: 'mcp.klaviyo.com', expiresAt: instant(0) })
    await show(card())
    await press('Connect')
    expect(fake.leave).toHaveBeenCalledWith('https://mcp.klaviyo.com/authorize?state=s')
    expect(readChatConnect()).toEqual({ chatId: CHAT, questionId: Q, slug: 'klaviyo', kind: 'catalog' })
    expect(sessionStorage.getItem('inhouse.connect-pending')).toBe('mcp:klaviyo')
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })

  test('browser Back from the sign-in (persisted pageshow) makes Connect and Not now pressable again', async () => {
    fake.read.mockRejectedValue(new (await import('../../agent/types')).AgentError('not_found', 'Not found.'))
    fake.detect.mockResolvedValue({ outcome: 'signin', reason: null, era: null, destinations: DEST, connector: null })
    fake.prepare.mockResolvedValue(conn())
    fake.startSignIn.mockResolvedValue({ authorizeUrl: 'https://mcp.klaviyo.com/authorize?state=s', host: 'mcp.klaviyo.com', expiresAt: instant(0) })
    await show(card())
    await press('Connect')
    expect(buttons()).toEqual(['Opening the sign-in', 'Not now'])
    expect([...host.querySelectorAll<HTMLButtonElement>('button')].every(b => b.disabled)).toBe(true)

    // Non-persisted pageshow leaves the wait alone; persisted (bfcache restore) resets it.
    const fire = (persisted: boolean) => {
      const e = new Event('pageshow') as PageTransitionEvent
      Object.defineProperty(e, 'persisted', { value: persisted })
      window.dispatchEvent(e)
    }
    await act(async () => { fire(false) })
    expect(buttons()).toEqual(['Opening the sign-in', 'Not now'])
    await act(async () => { fire(true) })
    expect(buttons()).toEqual(['Connect', 'Not now'])
    expect([...host.querySelectorAll<HTMLButtonElement>('button')].every(b => !b.disabled)).toBe(true)
  })

  test('back from the sign-in, the card finishes it once (no new sign-in), says how many tools, and answers Connect', async () => {
    rememberChatConnect({ chatId: CHAT, questionId: Q, slug: 'klaviyo', kind: 'catalog' })
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValueOnce(conn({ state: 'live' }))
    const listed = (mode: (i: number) => string) => ({ generation: 2, rev: 3, list: null, manifest: false, tools: Array.from({ length: 12 }, (_, i) => ({ name: `t${i}`, defHash: `h${i}`, start: i < 8 ? 'read' : 'off', hidden: null, mode: mode(i), confirmedHash: null })) })
    // The hub applied 7 of the 8 reads it was sent: the card says 7.
    fake.tools.mockResolvedValueOnce(listed(() => 'new')).mockResolvedValueOnce(listed(i => (i < 7 ? 'read' : 'off')))
    fake.answerQuestion.mockResolvedValue(card({ state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) }))
    await show(card())
    expect(fake.startSignIn).not.toHaveBeenCalled()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.answerQuestion).toHaveBeenCalledWith(Q, 'Connect')
    expect(host.querySelector('[data-connected]')?.textContent).toContain('Connected. 12 tools, 7 reads on.')
    expect(readChatConnect()).toBeNull()
    // Approvals then marks it settled: the connected line stands alone.
    await act(async () => root.render(createElement(QuestionCard, { question: card(), settled: true })))
    expect(host.querySelector('[data-connected]')).not.toBeNull()
    expect(host.textContent).not.toContain("isn't waiting for this answer any more")
    await press('Open Klaviyo')
    expect(fake.openTool).toHaveBeenCalledWith('mcp:klaviyo')
    expect(buttons()).not.toContain('Connect')
  })

  test('back from the sign-in before who may connect is known: it waits, then finishes once', async () => {
    rememberChatConnect({ chatId: CHAT, questionId: Q, slug: 'klaviyo', kind: 'catalog' })
    fake.me = null
    fake.read.mockResolvedValueOnce(conn({ state: 'needs_review' })).mockResolvedValueOnce(conn({ state: 'live' }))
    fake.tools.mockResolvedValue({ generation: 2, rev: 3, list: null, manifest: false, tools: [{ name: 't0', defHash: 'h0', start: 'read', hidden: null, mode: 'read', confirmedHash: null }] })
    fake.answerQuestion.mockResolvedValue(card({ state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) }))
    await show(card())
    expect(fetches()).toBe(0)
    expect(readChatConnect()).not.toBeNull()
    fake.me = { memberId: 'm_Admin', can: { editTechnical: true } }
    await act(async () => fake.notify())
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
    expect(readChatConnect()).toBeNull()
    await act(async () => fake.notify())
    await flush()
    expect(fake.confirmTools).toHaveBeenCalledTimes(1)
  })

  test('a way back to a card already answered or expired is dropped, never finished', async () => {
    for (const settled of [card({ state: 'answered', answer: 'Not now', answeredBy: 'm_Admin', answeredAt: instant(2000) }), card({ state: 'expired' })]) {
      rememberChatConnect({ chatId: CHAT, questionId: Q, slug: 'klaviyo', kind: 'catalog' })
      await act(async () => root.render(createElement(QuestionCard, { key: settled.state, question: settled })))
      await flush()
      expect(readChatConnect(), settled.state).toBeNull()
    }
    expect(fetches()).toBe(0)
  })

  test("another card's way back is not this card's", async () => {
    rememberChatConnect({ chatId: CHAT, questionId: 'q_DDDDDDDDDDDDDDDDDDDDDD', slug: 'klaviyo', kind: 'catalog' })
    await show(card())
    expect(fetches()).toBe(0)
    expect(readChatConnect()).not.toBeNull()
  })

  test('a sign-in that can not finish here says so, and is never "connected"', async () => {
    rememberChatConnect({ chatId: CHAT, questionId: Q, slug: 'klaviyo', kind: 'catalog' })
    fake.read.mockResolvedValue(conn())
    await show(card())
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("The sign-in didn't finish.")
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    expect(buttons()).toContain('Connect')
  })

  // The body on its own: in the full card QuestionCard's own heading focus would mask a body that drops it.
  test('settling with the keyboard on Connect puts it on the settled line, not the page', async () => {
    rememberConnected({ questionId: Q, id: 'mcp:acmeops', name: 'Acme Ops', counts: { read: 8, write: 0, ask: 1, off: 3 } })
    const settledQ = { ...addressCard(), state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) } as Question
    const body = (open: boolean, question: Question) => createElement(ConnectBody, { question, connect: question.connect!, open, busy: false, onAnswer: () => undefined })
    await act(async () => root.render(body(true, addressCard())))
    await flush()
    const connect = [...host.querySelectorAll('button')].find(b => b.textContent === 'Connect')!
    connect.focus()
    expect(document.activeElement).toBe(connect)
    await act(async () => root.render(body(false, settledQ)))
    await flush()
    const status = host.querySelector('[role="status"]')!
    expect(status.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(status)
  })

  test('settling while the keyboard is elsewhere leaves it there', async () => {
    rememberConnected({ questionId: Q, id: 'mcp:acmeops', name: 'Acme Ops', counts: { read: 8, write: 0, ask: 1, off: 3 } })
    const settledQ = { ...addressCard(), state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) } as Question
    const elsewhere = document.createElement('button')
    elsewhere.textContent = 'Elsewhere'
    document.body.append(elsewhere)
    try {
      const body = (open: boolean, question: Question) => createElement(ConnectBody, { question, connect: question.connect!, open, busy: false, onAnswer: () => undefined })
      await act(async () => root.render(body(true, addressCard())))
      await flush()
      elsewhere.focus()
      await act(async () => root.render(body(false, settledQ)))
      await flush()
      expect(document.activeElement).toBe(elsewhere)
    } finally { elsewhere.remove() }
  })

  test('Not now answers Not now and fetches nothing', async () => {
    fake.answerQuestion.mockResolvedValue(card({ state: 'answered', answer: 'Not now', answeredBy: 'm_Admin', answeredAt: instant(2000) }))
    await show(card())
    await press('Not now')
    expect(fake.answerQuestion).toHaveBeenCalledWith(Q, 'Not now')
    expect(fetches()).toBe(0)
    expect(buttons()).toEqual([])
  })
})

describe('who may connect', () => {
  test('a Member is told only an Admin can, and is offered Not now alone', async () => {
    fake.me = { memberId: 'm_Mem', can: { editTechnical: false } }
    await show(card())
    expect(host.textContent).toContain('Only an Admin can connect tools.')
    expect(buttons()).toEqual(['Not now'])
  })
  test('in the demo, an Admin is pointed to the Tools page, where connecting is shown, and offered Not now alone', async () => {
    fake.demo = {}
    await show(card())
    expect(host.textContent).toContain('In this demo, connect tools from the Tools page.')
    expect(host.textContent).not.toContain("isn't part of this demo")
    expect(buttons()).toEqual(['Not now'])
  })
  test('a card this Admin answered Connect on, drawn again after a reload, says how it ended', async () => {
    await show(card({ state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) }))
    expect(buttons()).toEqual([])
    expect(host.textContent).toContain('An Admin chose Connect.')
  })
  test('settled cards offer nothing', async () => {
    await show(card({ state: 'answered', answer: 'Connect', answeredBy: 'm_Other', answeredAt: instant(2000) }))
    expect(buttons()).toEqual([])
    expect(host.textContent).toContain('An Admin chose Connect.')
    await act(async () => root.render(createElement(QuestionCard, { key: 'x', question: card({ state: 'expired' }) })))
    expect(buttons()).toEqual([])
  })
})

describe('who the card says it is for', () => {
  const who = () => host.querySelector('[data-connect-who]')?.textContent
  test('a plain card is for the whole team, whatever the reason line says', async () => {
    await show({ ...addressCard(), question: 'Acme Ops, set up just for you.' })
    expect(who()).toBe('Whole team')
  })
  test('a settled card no longer says who: the dialog may have changed it', async () => {
    await show(card({ state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) }))
    expect(who()).toBeUndefined()
  })
  test("a catalog card for the Admin alone says so, and Connect opens the dialog on Just me instead of making the team's connection", async () => {
    await show(card({ connect: { kind: 'catalog', catalogKey: 'klaviyo', whoUses: 'me' } }))
    expect(who()).toBe('Only you')
    expect(host.textContent).not.toContain('Everyone in the brand can use what this sign-in can see.')
    await press('Connect')
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: '' })
    expect(readChatConnect()).toEqual({ chatId: CHAT, questionId: Q, slug: '', kind: 'address', address: 'https://mcp.klaviyo.com/mcp', who: 'me', listed: true })
    expect(fetches()).toBe(0)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })
  test('an address card for the Admin alone carries the choice to the dialog, still not a tool Inhouse knows', async () => {
    await show({ ...addressCard(), connect: { kind: 'address', address: 'https://mcp.acmeops.io/mcp', host: 'mcp.acmeops.io', whoUses: 'me' } } as Question)
    expect(who()).toBe('Only you')
    await press('Connect')
    expect(readChatConnect()).toEqual({ chatId: CHAT, questionId: Q, slug: '', kind: 'address', address: 'https://mcp.acmeops.io/mcp', who: 'me' })
  })
})

describe('an address card', () => {
  test("names the host, says Inhouse doesn't know it, and shows the agent's reason as its own text", async () => {
    await show(addressCard())
    expect(host.querySelector('h3')?.textContent).toBe('Connect the tool at mcp.acmeops.io?')
    expect(host.querySelector('[data-connect-host]')?.textContent).toBe('mcp.acmeops.io')
    expect(host.textContent).toContain('Not a tool Inhouse knows')
    expect(host.textContent).toContain('Acme Ops runs their warehouse')
    expect(fetches()).toBe(0)
  })
  test('Connect opens the connect page with the address, checked there; nothing is fetched or answered here', async () => {
    await show(addressCard())
    await press('Connect')
    expect(fake.go).toHaveBeenCalledWith('connect', { connectKey: '' })
    expect(readChatConnect()).toEqual({ chatId: CHAT, questionId: Q, slug: '', kind: 'address', address: 'https://mcp.acmeops.io/mcp' })
    expect(fetches()).toBe(0)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })
  test("a settled address card, drawn after the connect page went back to the chat, says what was connected: its name and counts", async () => {
    rememberConnected({ questionId: Q, id: 'mcp:acmeops', name: 'Acme Ops', counts: { read: 8, write: 0, ask: 1, off: 3 } })
    await show({ ...addressCard(), state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) } as Question)
    expect(buttons()).toEqual(['Open Acme Ops'])
    expect(host.querySelector('[data-connected]')?.textContent).toContain('Connected Acme Ops. 12 tools, 8 reads on.')
    await press('Open Acme Ops')
    expect(fake.openTool).toHaveBeenCalledWith('mcp:acmeops')
  })
  test('a settled address card the connect page never wrote a note for says nothing more than it did', async () => {
    await show({ ...addressCard(), state: 'answered', answer: 'Connect', answeredBy: 'm_Admin', answeredAt: instant(2000) } as Question)
    expect(host.querySelector('[data-connected]')).toBeNull()
  })
})
