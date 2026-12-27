// @vitest-environment jsdom
// A skill's Turn off, over the app's real store and the demo's real agent. The way it can fail, written first: the change
// is refused, and the page still says the skill is off.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollIntoView = () => {}

const { agent } = await import('../agent')
const { AgentError } = await import('../agent/types')
const { skillSlug, useUi } = await import('../state/store')
const { SkillPage } = await import('./Skills')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const root = createRoot(document.body.appendChild(document.createElement('div')))
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks() })

/** Presses Turn off on a skill that can be switched, and gives the toasts that followed. */
async function turnOff(): Promise<string[]> {
  useUi.setState({ page: 'skill', skillKey: skillSlug(agent.read().skills.at(-1)!.n), phone: false, toasts: [] })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(SkillPage))))
  const more = document.querySelector<HTMLButtonElement>('[data-skill-more]')!
  await act(async () => { more.focus(); more.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(i => i.textContent?.includes('Turn off'))!
  await act(async () => item.click())
  return useUi.getState().toasts.map(t => t.text)
}

test('a refused Turn off never says the skill is off', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const write = vi.spyOn(agent, 'setToggle').mockRejectedValue(new AgentError('conflict', 'Someone changed this first.'))
  expect((await turnOff()).filter(t => t.includes('is off'))).toEqual([])
  expect(write).toHaveBeenCalledOnce()
})
