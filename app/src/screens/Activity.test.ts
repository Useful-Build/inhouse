// @vitest-environment jsdom
// Activity's days, over the app's real store and the demo's real agent. The way it can fail, written first: the agent's
// actions answer before the day's lines, are drawn alone, and jump when the lines land among them.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { ActionCard } from '../agent/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent } = await import('../agent')
const { Activity } = await import('./Activity')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const host = () => createRoot(document.body.appendChild(document.createElement('div')))
let root = host()
afterEach(() => { act(() => root.unmount()); document.body.replaceChildren(); root = host(); vi.restoreAllMocks() })

const draw = () => act(async () => root.render(createElement(TooltipProvider, null, createElement(Activity))))
const count = (selector: string) => document.querySelectorAll(selector).length

test('no line or action is drawn until both have answered', async () => {
  const all = agent.read()
  const held = { ...all, activity: { today: [], earlier: [] }, resources: { ...all.resources, activity: { status: 'loading' as const } } }
  const read = vi.spyOn(agent, 'read').mockReturnValue(held)
  const actions = vi.spyOn(agent, 'actions')
  await draw()
  await act(async () => { await actions.mock.results[0]!.value })
  expect(count('[data-list-loading]')).toBe(1)
  expect(count('[data-activity-row], [data-activity-action]')).toBe(0)

  read.mockReturnValue(all)
  await draw()
  expect(count('[data-list-loading]')).toBe(0)
  expect(count('[data-activity-row]')).toBeGreaterThan(0)
  expect(count('[data-activity-action]')).toBeGreaterThan(0)
})

test("actions that can't be read say so with Retry, and Retry brings them", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const actions = vi.spyOn(agent, 'actions').mockRejectedValueOnce(new Error('500'))
  await draw()
  expect(document.querySelector('[role=alert]')?.textContent).toContain("Couldn't load the agent's actions.")
  expect(count('[data-activity-action]')).toBe(0)

  await act(async () => { [...document.querySelectorAll('button')].find(b => b.textContent === 'Retry')!.click() })
  await act(async () => { await actions.mock.results[1]!.value })
  expect(document.querySelector('[role=alert]')).toBeNull()
  expect(count('[data-activity-action]')).toBeGreaterThan(0)
})

const retryButton = () => [...document.querySelectorAll('button')].find(b => b.textContent === 'Retry')!

test('two quick Retries read once, and the older answer never replaces the newer one', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const [old, fresh] = await agent.actions()
  const answers: ((cards: ActionCard[]) => void)[] = []
  const actions = vi.spyOn(agent, 'actions').mockRejectedValueOnce(new Error('500')).mockImplementation(() => new Promise(answer => { answers.push(answer) }))
  await draw()
  await act(async () => { retryButton().click() })
  await act(async () => { retryButton().click() })
  expect(actions).toHaveBeenCalledTimes(2)
  // The second press is one more read after the first, never beside it.
  await act(async () => { answers[0]!([old!]) })
  expect(actions).toHaveBeenCalledTimes(3)
  await act(async () => { answers[1]!([old!, fresh!]) })
  expect(count('[data-activity-action]')).toBe(2)
})

test("auto-approvals that can't be read are named as such, above the actions that were", async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(agent, 'permissions').mockRejectedValue(new Error('500'))
  await draw()
  expect(document.querySelector('[role=alert]')?.textContent).toContain("Couldn't load the auto-approvals.")
  expect(count('[data-activity-action]')).toBeGreaterThan(0)
})
