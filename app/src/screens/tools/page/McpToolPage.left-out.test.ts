// @vitest-environment jsdom
// The page of a connection whose tools the leak check leaves out of the agent's list (too much to check at once),
// rendered. Ways it could break, written first:
//  - the page says Connected and nothing else, so the team never learns the agent can't use the tool;
//  - an Admin's button opens the connect dialog (nothing to sign in) instead of Permissions, where tools are blocked;
//  - a Member gets a button, or no word on who can act;
//  - a lost login hides behind it, or the notice stays once the mark is gone.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ToolDetail } from '../../../agent/types'

const fake = vi.hoisted(() => ({
  read: vi.fn(), tools: vi.fn(), go: vi.fn(),
  me: { name: 'Dana', can: { editTechnical: true, editBrandSettings: true } },
  memo: (() => { const seen = new WeakMap<object, unknown>(); return <T>(key: object, make: () => T): T => { if (!seen.has(key)) seen.set(key, make()); return seen.get(key) as T } })(),
  settings: {} as Record<string, string>, details: {} as Record<string, unknown>,
}))
vi.mock('../../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => fake.me, retry: vi.fn(), setToolPaused: vi.fn(), disconnectTool: vi.fn(),
    getSnapshot: () => fake.memo(fake.settings, () => ({ settings: fake.settings })),
    read: () => fake.memo(fake.details, () => ({ tools: { details: fake.details } })),
    setSetting: vi.fn(),
    connections: { read: fake.read, tools: fake.tools, confirmTools: vi.fn(), setTrusted: vi.fn(), startSignIn: vi.fn() },
  },
  demo: null,
  now: () => Date.now(),
}))
vi.mock('../connect/leave', () => ({ leaveFor: vi.fn() }))
vi.mock('../../plugin-trail', () => ({ useOpenedFrom: () => null }))
vi.mock('../../../state/store', () => {
  const state = { go: fake.go, newChat: vi.fn(), showToast: vi.fn(), clearToast: vi.fn(), phone: false, toolTab: null as 'permissions' | null, patch: (p: { toolTab?: 'permissions' | null }) => { Object.assign(state, p) } }
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { McpToolPage } = await import('./McpToolPage')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const ID = 'mcp:kestreldesk' as const
const TITLE = "Inhouse isn't using Kestrel Desk yet"
const WHY = "It offers more actions than Inhouse can check at once. Block the ones you don't need and it can use the rest."

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of [fake.read, fake.tools, fake.go]) f.mockReset()
  fake.me = { name: 'Dana', can: { editTechnical: true, editBrandSettings: true } }
  fake.read.mockResolvedValue({ id: ID, slug: 'kestreldesk', name: 'Kestrel Desk', about: '', generation: 1, rev: 1, transport: 'https', path: 'none', connector: null, destinations: null, era: null, settings: {}, trusted: false, paused: false, state: 'live', list: null })
  fake.tools.mockResolvedValue({ generation: 1, rev: 1, list: null, manifest: false, tools: [] })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() })

const show = async (c: Partial<NonNullable<ToolDetail['connection']>>) => {
  const connection = { id: ID, state: 'live' as const, path: 'none' as const, trusted: false, changed: 0, ...c }
  const detail: ToolDetail = { name: 'Kestrel Desk', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: ID, connection }
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(McpToolPage, { toolKey: ID, detail, connection, admins: ['Sam'] }))))
  await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
}
const status = () => host.querySelector('[data-tool-status]')
const notice = () => host.querySelector('[data-tool-notice]')
const selectedTab = () => host.querySelector('[role="tab"][aria-selected="true"]')?.textContent

describe("a connection whose tools are left out of the agent's list", () => {
  test('an Admin reads why and what to do in amber, and Choose actions opens Permissions, never the connect dialog', async () => {
    await show({ leftOut: true })
    expect(status()?.textContent).toBe('Needs a look')
    expect(notice()!.className).toContain('warning')
    expect(notice()!.querySelector('h2')?.textContent).toBe(TITLE)
    expect(notice()!.textContent).toContain(WHY)
    expect(selectedTab()).toBe('Overview')
    const choose = [...notice()!.querySelectorAll('button')].find(b => b.textContent === 'Choose actions')!
    await act(async () => { choose.click() })
    expect(selectedTab()).toBe('Permissions')
    expect(host.querySelector('[data-permissions]')).not.toBeNull()
    // It opened what it asks for: the notice stays to say why, with nothing left to press.
    expect([notice()!.textContent!.includes(WHY), notice()!.querySelector('button')]).toEqual([true, null])
    expect(fake.go).not.toHaveBeenCalled()
  })

  test('a Member reads the same words and is told to ask an admin, with no button', async () => {
    fake.me = { name: 'Max', can: { editTechnical: false, editBrandSettings: false } }
    await show({ leftOut: true })
    expect(status()?.textContent).toBe('Needs a look')
    expect(notice()!.textContent).toContain(WHY)
    expect(notice()!.textContent).toContain('Ask Sam.')
    expect(notice()!.querySelector('button')).toBeNull()
  })

  test('a lost login speaks over it, and without the mark the page is quiet again', async () => {
    await show({ state: 'sign_in_again', leftOut: true })
    expect(status()?.textContent).toBe('Sign-in ended')
    expect(notice()!.textContent).toContain("Kestrel Desk's sign-in ended")
    await show({})
    expect(status()?.textContent).toBe('Connected')
    expect(notice()).toBeNull()
  })
})
