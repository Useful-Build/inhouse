// @vitest-environment jsdom
// The connect dialog's "Who uses it", rendered. Ways it could break, written first:
//  - "Just me" is picked by default, or the hub is asked for a personal connection when Whole team was picked;
//  - "Just me" is picked but the prepare doesn't say so (the connection would be everyone's);
//  - the Library note is missing with Just me (the person isn't told the team sees its files), or shows with Whole team;
//  - the choice shows once the connection exists (it can't change then);
//  - a catalog tool is quietly made the brand's with Just me picked (a private choice failing open), or a sign-in that
//    sees as one warns that the whole brand can use it when only the Admin will.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError, type ConnectionDetail, type DetectAnswer } from '../../../agent/types'
import { SEES_AS_ONE_LINE } from '../../../../shared/catalog'
import { PERSONAL_NOTE } from '../page/view'

const fake = vi.hoisted(() => ({ detect: vi.fn(), prepare: vi.fn(), startSignIn: vi.fn(), retry: vi.fn(), leave: vi.fn() }))
// One object, as a store's snapshot is: a new one per read would never settle.
const ME = vi.hoisted(() => ({ name: 'Sam', can: { editTechnical: true } }))
const TEAM = vi.hoisted(() => ({ people: { members: [{ id: 'm_sam', name: 'Sam Mercer', role: 'admin', status: 'active' }] } }))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, onChanged: () => () => undefined, me: () => ME, retry: fake.retry, read: () => TEAM,
    connections: { detect: fake.detect, prepare: fake.prepare, read: vi.fn(), startSignIn: fake.startSignIn, giveCredential: vi.fn(), tools: vi.fn(), confirmTools: vi.fn() },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('./leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../../state/store', async () => {
  const { create } = await import('zustand')
  type S = { connectKey: string; connectEntry: string; go: (page: string, extra?: { connectKey?: string }) => void; patch: (p: Partial<S>) => void; newChat: () => void; openChat: () => void }
  const useUi = create<S>(set => ({ connectKey: '', connectEntry: '', go: (_page, extra) => set({ ...extra }), patch: p => set(p), newChat: () => undefined, openChat: () => undefined }))
  return { useUi }
})

const { ConnectTool } = await import('./index')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { useUi } = await import('../../../state/store')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIGNIN: DetectAnswer['destinations'] = {
  mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://auth.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize',
  token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null,
}
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:kestreldesk', slug: 'kestreldesk', name: 'Kestreldesk', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: SIGNIN,
  era: null, settings: {}, trusted: false, paused: false, state: 'waiting_signin', list: null, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of Object.values(fake)) f.mockReset()
  useUi.setState({ connectKey: '', connectEntry: '' })
  fake.detect.mockResolvedValue({ outcome: 'signin', reason: null, era: null, destinations: SIGNIN, connector: null })
  // The sign-in fails at once, so the page stays here to be read (the browser never leaves).
  fake.startSignIn.mockRejectedValue(new Error('no network'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('') || (b.textContent ?? '')
// The dialog portals to the page's body, outside the host.
const page = () => document.body
const press = async (name: string) => {
  const b = [...page().querySelectorAll('button')].find(x => label(x) === name)
  if (!b) throw new Error(`no button ${name}: ${[...page().querySelectorAll('button')].map(label).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}
const show = async () => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(ConnectTool)))); await flush() }
const check = async (url = 'https://mcp.kestreldesk.com/mcp') => {
  const el = page().querySelector<HTMLInputElement>('#connect-address')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, url)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('Continue')
}
const picked = () => page().querySelector('[role="radio"][aria-checked="true"], [data-state="on"]')?.textContent
const text = () => page().textContent ?? ''

describe('who uses it', () => {
  test('Whole team by default: no Library note, and the hub is asked for the team\'s connection', async () => {
    fake.prepare.mockResolvedValue(conn())
    await show()
    await check()
    // Open to change on the found connector, until the connection is made.
    expect(picked()).toBe('Whole team')
    expect(text()).not.toContain('Only your tasks and routines can use it.')
    expect(text()).not.toContain(PERSONAL_NOTE)
    await press('Sign in to Kestreldesk')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.prepare.mock.calls[0]![0]).not.toHaveProperty('personal')
  })

  test('Just me says the team sees its files in Library, and the prepare asks for the Admin\'s own connection', async () => {
    fake.prepare.mockResolvedValue(conn({ personal: true }))
    await show()
    await check()
    await press('Just me')
    expect(picked()).toBe('Just me')
    expect(text()).toContain('Only your tasks and routines can use it.')
    expect(text()).toContain(PERSONAL_NOTE)
    expect(text()).toContain('Admins can see the changes Inhouse asks to make in it.')
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: expect.stringMatching(/^kestreldesk[a-z0-9]{4}$/), personal: true })
    // Made: the choice is gone (it can't change now).
    expect(text()).not.toContain('Who uses it')
  })

  test('a catalog tool with Just me picked is the Admin\'s own, and its brand-wide warning shows only with Whole team', async () => {
    fake.prepare.mockResolvedValue(conn({ id: 'mcp:notion', slug: 'notion', name: 'Notion', personal: true }))
    fake.detect.mockResolvedValue({ outcome: 'signin', reason: null, era: null, destinations: { ...SIGNIN, mcp: 'https://mcp.notion.com/mcp' }, connector: null })
    // Notion's row on the Tools list opened the dialog on it.
    useUi.setState({ connectEntry: 'notion' })
    await show()
    expect(fake.detect).toHaveBeenCalledWith('https://mcp.notion.com/mcp')
    expect(useUi.getState().connectEntry).toBe('')
    expect(picked()).toBe('Whole team')
    expect(text()).toContain(SEES_AS_ONE_LINE)
    await press('Just me')
    expect(text()).not.toContain(SEES_AS_ONE_LINE)
    expect(text()).toContain(PERSONAL_NOTE)
    await press('Sign in to Notion')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: expect.stringMatching(/^notion[a-z0-9]{4}$/), personal: true })
  })

  test('back to Whole team takes the note away', async () => {
    await show()
    await check()
    await press('Just me')
    await press('Whole team')
    expect(text()).not.toContain(PERSONAL_NOTE)
  })

  test('a retried Just me prepare sends the same slug, and a taken-slug refusal draws a new one', async () => {
    fake.prepare
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new AgentError('invalid', 'exists', { reason: 'slug_taken' }))
      .mockResolvedValue(conn({ personal: true }))
    await show()
    await check()
    await press('Just me')
    await press('Sign in to Kestreldesk')
    const first = fake.prepare.mock.calls[0]![0].slug
    expect(first).toMatch(/^kestreldesk[a-z0-9]{4}$/)
    // The answer was lost: trying again sends the same slug, so the hub joins the connection it already holds.
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[1]![0].slug).toBe(first)
    // The hub says that slug is already taken: the next try draws a new one.
    await press('Sign in to Kestreldesk')
    expect(fake.prepare.mock.calls[2]![0].slug).toMatch(/^kestreldesk[a-z0-9]{4}$/)
    expect(fake.prepare.mock.calls[2]![0].slug).not.toBe(first)
  })
})
