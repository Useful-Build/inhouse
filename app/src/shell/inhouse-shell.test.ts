// @vitest-environment jsdom
// The whole app as the Inhouse team sees it on the product (U-12, U-06): signed in with the `inhouse` role, the lists it
// doesn't read marked not read, and the product's menus (no demo, so no Help and guides). The demo's sample data stands in
// for the brand's. It would fail if any page or the shell threw for this role (on CI's test build every Inhouse-host page
// broke at load: the account menu's middle group was left empty and its key read `items[0]`), or if the account menu
// offered the team its own "Your Inhouse team" entry.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'

vi.mock('../agent', async orig => {
  const m = await orig<typeof import('../agent')>()
  const real = m.agent
  const NOT_READ = { status: 'ready', notRead: true }
  // The same data in, the same object out: React reads it through useSyncExternalStore.
  const seen = new WeakMap<object, ReturnType<typeof real.read>>()
  const read = () => {
    const d = real.read()
    if (!seen.has(d)) {
      seen.set(d, { ...d, chats: [], problems: [], resources: { ...d.resources, problems: NOT_READ, chat: NOT_READ, activity: NOT_READ, library: NOT_READ, routines: NOT_READ, memory: NOT_READ } } as ReturnType<typeof real.read>)
    }
    return seen.get(d)!
  }
  const me = { name: 'Sam Rivera', email: 'sam@inhouse.example', role: 'inhouse', can: {} }
  const agent = new Proxy(real, {
    get(t, k, r) {
      if (k === 'me') return () => me
      if (k === 'read') return read
      const v = Reflect.get(t, k, r) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
    },
  })
  return { ...m, agent, demo: null }
})

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

test('every page renders for the Inhouse team on the product, and its account menu has no team entry of its own', async () => {
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Element.prototype.scrollTo ??= function () {}
  const errors: unknown[] = []
  const { default: App } = await import('../App')
  const { TooltipProvider } = await import('@/components/ui/tooltip')
  const { useUi } = await import('../state/store')
  const { NOT_READ_TEXT } = await import('../ui/list-state')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host, { onCaughtError: e => { errors.push(e) }, onUncaughtError: e => { errors.push(e) } })
  /** The page's own heading, once its chunk is in and it rendered (each page has its own). */
  const heading = () => host.querySelector('h1')?.textContent ?? ''
  const show = async (hash: string, before: string) => {
    await act(async () => { location.hash = hash })
    // Each poll lets React finish what is queued (a lazy page's chunk coming in renders inside act).
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(errors, hash).toEqual([])
      // A chat is a thread, with no page heading; every other page has its own.
      if (hash === '#/chats') expect(host.querySelector('[role=log]'), hash).not.toBeNull()
      else { expect(heading(), hash).not.toBe(before); expect(heading(), hash).not.toBe('') }
    }, { timeout: 10_000 })
  }
  await act(async () => { root.render(createElement(TooltipProvider, null, createElement(App))) })
  let before = 'none yet'
  for (const page of ['#/today', '#/chats', '#/approvals', '#/activity', '#/routines', '#/skills', '#/tools', '#/library', '#/usage', '#/settings']) {
    await show(page, before)
    before = heading()
    // A list the team didn't read says so.
    if (['#/activity', '#/routines', '#/library'].includes(page)) expect(host.textContent, page).toContain(NOT_READ_TEXT)
  }
  // The account menu, from Today (Settings has its own sidebar).
  await show('#/today', before)
  await act(async () => { useUi.getState().patch({ pop: 'me' }) })
  await vi.waitFor(async () => { await act(async () => {}); expect(document.querySelectorAll('[role=menuitem]').length).toBeGreaterThan(0) })
  expect(errors).toEqual([])
  // Each item's text after its icon's ligature name.
  const items = [...document.querySelectorAll('[role=menuitem]')].map(e => e.textContent ?? '')
  expect(items.some(t => t.endsWith('Sign out')), items.join(', ')).toBe(true)
  expect(items.some(t => t.includes('Your Inhouse team')), items.join(', ')).toBe(false)
  await act(async () => root.unmount())
})
