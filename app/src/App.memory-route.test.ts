// @vitest-environment jsdom
// Memory's addresses over the real app, store and demo agent. Ways it could break: an old Settings address (the agent's
// answers and saved tasks name it) says the page doesn't exist, opens the other memory, or stays as an entry that Back
// lands on and is sent forward from again. The same for the other addresses Settings sends on, a Member's own included.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
Element.prototype.scrollTo = () => {}
history.replaceState(null, '', '#/today')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { agent } = await import('./agent')
const { useUi } = await import('./state/store')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { default: App } = await import('./App')
// The page is its own chunk: loaded here, so the test waits for the app and never for a slow import.
await Promise.all([import('./screens/Memory'), import('./screens/Settings'), import('./screens/Tools')])

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterAll(() => { act(() => root.unmount()); host.remove() })

const shown = () => host.querySelector('[role=radiogroup][aria-label="Whose memory"] [aria-checked=true]')?.textContent
/** A link followed, or Back: the browser moves the address, then tells the app. */
const move = (go: () => void) => act(async () => {
  const told = new Promise(r => window.addEventListener('hashchange', r, { once: true }))
  go()
  await told
})

test('an old address opens the memory it named at its new one, says nothing is missing, and Back leaves it', async () => {
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(App))))
  for (const [old, now, whose] of [['#/settings/team-memory', '#/memory', 'Team'], ['#/settings/memory', '#/memory', 'Team'], ['#/settings/you-memory', '#/memory/you', 'Only you']] as const) {
    await move(() => { location.hash = old })
    await vi.waitFor(() => expect(shown()).toContain(whose))
    expect(location.hash).toBe(now)
    await move(() => history.back())
    expect(location.hash).toBe('#/today')
    expect(useUi.getState().page).toBe('today')
  }
  expect(useUi.getState().toasts).toEqual([])
})

test("the admins' bell and the switch write the page's own address", async () => {
  await act(async () => useUi.getState().openSettings('team-memory'))
  expect(location.hash).toBe('#/memory')
  await act(async () => [...host.querySelectorAll<HTMLElement>('[role=radio]')].find(r => r.textContent!.includes('Only you'))!.click())
  expect(location.hash).toBe('#/memory/you')
  await act(async () => useUi.getState().go('memory'))
  expect(location.hash).toBe('#/memory')
})

test("a Settings address opens the page this person has: an old one's new place, and a Member's own for a workspace page", async () => {
  const goes = async (from: string, to: string) => {
    await act(async () => useUi.getState().go('today'))
    await move(() => { location.hash = from })
    await vi.waitFor(() => expect(location.hash).toBe(to))
    await move(() => history.back())
    expect(location.hash).toBe('#/today')
  }
  await goes('#/settings/team-agent', '#/settings/team-general')
  await goes('#/settings/team-ceiling', '#/tools/shopify')
  await goes('#/settings/team-spend', '#/settings/team-spend')
  await goes('#/settings/team-about', '#/settings/team-general')
  const member = { ...agent.me()!, role: 'member' as const }
  vi.spyOn(agent, 'me').mockImplementation(() => member)
  await goes('#/settings/team-spend', '#/settings/team-about')
  await goes('#/settings/team-about', '#/settings/team-about')
  await goes('#/settings/you-permissions', '#/settings/you-permissions')
  expect(useUi.getState().toasts).toEqual([])
})
