// @vitest-environment jsdom
// The connect page's "Who uses it", rendered. Ways it could break, written first:
//  - "Only me" is picked by default, or the hub is asked for a personal connection when Everyone was picked;
//  - "Only me" is picked but the prepare doesn't say so (the connection would be everyone's);
//  - the Library note is missing with Only me (the person isn't told the team sees its files), or shows with Everyone;
//  - the choice shows once the connection exists (it can't change then), or the finished step doesn't say whose it is;
//  - a catalog tool is quietly made the brand's with Only me picked (a private choice failing open), or a sign-in that
//    sees as one warns that the whole brand can use it when only the Admin will.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, DetectAnswer } from '../../../agent/types'
import { CATALOG, SEES_AS_ONE_LINE } from '../../../../shared/catalog'
import { LIBRARY_NOTE } from '../page/view'

const fake = vi.hoisted(() => ({ detect: vi.fn(), prepare: vi.fn(), startSignIn: vi.fn(), retry: vi.fn(), leave: vi.fn() }))
// One object, as a store's snapshot is: a new one per read would never settle.
const ME = vi.hoisted(() => ({ name: 'Sam', can: { editTechnical: true } }))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, onChanged: () => () => undefined, me: () => ME, retry: fake.retry,
    connections: { detect: fake.detect, prepare: fake.prepare, read: vi.fn(), startSignIn: fake.startSignIn, giveCredential: vi.fn(), tools: vi.fn(), confirmTools: vi.fn() },
  },
  demo: null,
}))
vi.mock('./leave', () => ({ leaveFor: fake.leave }))
vi.mock('../../../state/store', async () => {
  const { create } = await import('zustand')
  const useUi = create<{ connectKey: string; go: (page: string, extra?: { connectKey?: string }) => void }>(set => ({ connectKey: '', go: (_page, extra) => set({ ...extra }) }))
  return { useUi }
})

const { ConnectTool } = await import('./index')
const { CatalogGrid } = await import('./CatalogGrid')
const { useUi } = await import('../../../state/store')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIGNIN: DetectAnswer['destinations'] = {
  mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: 'https://id.kestreldesk.com', authorize: 'https://auth.kestreldesk.com/authorize',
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
  useUi.setState({ connectKey: '' })
  fake.detect.mockResolvedValue({ outcome: 'signin', reason: null, era: null, destinations: SIGNIN, connector: null })
  // The sign-in fails at once, so the page stays here to be read (the browser never leaves).
  fake.startSignIn.mockRejectedValue(new Error('no network'))
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
const label = (b: Element) => [...b.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('') || (b.textContent ?? '')
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => label(x) === name)
  if (!b) throw new Error(`no button ${name}: ${[...host.querySelectorAll('button')].map(label).join(' | ')}`)
  await act(async () => { b.click() })
  await flush()
}
const show = async () => { await act(async () => root.render(createElement(ConnectTool))); await flush() }
const check = async (url = 'https://mcp.kestreldesk.com/mcp') => {
  const el = host.querySelector<HTMLInputElement>('#connect-address')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, url)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('Check address')
}
const picked = () => host.querySelector('[role="radio"][aria-checked="true"], [data-state="on"]')?.textContent
const addressStep = () => host.querySelector('[data-step="address"]')!

describe('who uses it', () => {
  test('Everyone by default: no Library note, and the hub is asked for the team\'s connection', async () => {
    fake.prepare.mockResolvedValue(conn())
    await show()
    expect(picked()).toBe('Everyone')
    expect(host.textContent).toContain('Every task and routine on the team can use it.')
    expect(host.textContent).not.toContain(LIBRARY_NOTE)
    await check()
    expect(addressStep().textContent).toContain('Everyone')
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.prepare.mock.calls[0]![0]).not.toHaveProperty('personal')
  })

  test('Only me says the team sees its files in Library, and the prepare asks for the Admin\'s own connection', async () => {
    fake.prepare.mockResolvedValue(conn({ personal: true }))
    await show()
    await press('Only me')
    expect(picked()).toBe('Only me')
    expect(host.textContent).toContain('Only your tasks and routines can use it.')
    expect(host.textContent).toContain(LIBRARY_NOTE)
    await check()
    expect(addressStep().textContent).toContain('Only you')
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: 'kestreldesk', personal: true })
    // Made: the choice is gone (it can't change now), and the step still says whose it is.
    expect(host.textContent).not.toContain('Who uses it')
    expect(addressStep().textContent).toContain('Only you')
  })

  test('a catalog tool with Only me picked is the Admin\'s own, and its brand-wide warning shows only with Everyone', async () => {
    fake.prepare.mockResolvedValue(conn({ id: 'mcp:notion', slug: 'notion', name: 'Notion', personal: true }))
    // The grid lists only proven entries, so Notion's card is drawn on its own, as the page draws it for each pick.
    const card = async (who: 'everyone' | 'me') => {
      await act(async () => root.render(createElement(CatalogGrid, { entries: CATALOG.filter(e => e.key === 'notion'), busy: false, onConnect: () => undefined, who })))
      return host.querySelector('[data-catalog="notion"]')!.textContent
    }
    expect(await card('everyone')).toContain(SEES_AS_ONE_LINE)
    expect(await card('me')).not.toContain(SEES_AS_ONE_LINE)
    await show()
    expect(picked()).toBe('Everyone')
    await press('Only me')
    expect(host.textContent).toContain(LIBRARY_NOTE)
    await check('https://mcp.notion.com/mcp')
    expect(addressStep().textContent).toContain('Only you')
    await press('Sign in at auth.kestreldesk.com')
    expect(fake.prepare).toHaveBeenCalledTimes(1)
    expect(fake.prepare.mock.calls[0]![0]).toMatchObject({ slug: 'notion', personal: true })
  })

  test('back to Everyone takes the note away', async () => {
    await show()
    await press('Only me')
    await press('Everyone')
    expect(host.textContent).not.toContain(LIBRARY_NOTE)
  })
})
