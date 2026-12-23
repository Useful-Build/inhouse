// @vitest-environment jsdom
// The rules window over the demo's real agent. Ways it could break, written first: a rule or who made it is missing; what
// a rule left out isn't beside it; Remove takes the wrong one, can't be undone, or claims it when the server refused;
// a list that couldn't be read looks like no rules.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
const { agent, demo } = await import('../agent')
const { scenesReady } = await import('../agent/mock-data')
const { useUi } = await import('../state/store')
const { CheckRules } = await import('./CheckRules')
const { TooltipProvider } = await import('@/components/ui/tooltip')
declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve)) })
beforeEach(async () => { await scenesReady; demo!.reset(); act(() => demo!.setDemo({ scenario: 'Normal' })) })
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks() })
async function open() {
  useUi.setState({ pop: 'rules' })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(CheckRules))))
  await agent.checkRules.list().catch(() => {})
  await flush()
}
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-check-rule]')].map(r => [r.dataset.checkRule, r.querySelector('.font-medium')!.textContent, r.querySelector('[role=status]')!.textContent])
const press = async (name: string) => { await act(async () => [...document.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click()); await flush() }
const PRE = 'Ignore preorders in late orders'

test('lists each rule with who made it and what it left out; Remove strikes it out and Undo puts it back', async () => {
  await open()
  expect(rows().map(r => r[1])).toEqual([PRE, "Ignore CDP-SAND in low stock: products we won't reorder", 'Ignore wholesale orders in warehouse delays'])
  expect(rows()[0][2]).toMatch(/^Sam Mercer, .+ · Left out 2 late orders at the last check$/)
  expect(rows()[1][2]).toMatch(/^Dana Kim, .+ · Nothing left out at the last check$/)
  await press(`Remove: ${PRE}`)
  expect(rows()[0]).toEqual(['removed', PRE, expect.stringMatching(/^Removed\. The .+ stops using it\.$/)])
  expect((await agent.checkRules.list()).map(r => r.words)).not.toContain('preorders')
  await press(`Undo: ${PRE}`)
  expect(rows()[0].slice(0, 2)).toEqual(['open', PRE])
  expect((await agent.checkRules.list()).map(r => r.words)).toContain('preorders')
})

test('a refused Remove leaves the rule and says so; a list that failed says so and reads again', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const list = vi.spyOn(agent.checkRules, 'list').mockRejectedValue(new Error('down'))
  await open()
  expect(document.body.textContent).toContain("Couldn't load the rules.")
  list.mockRestore()
  await press('Try again')
  expect(rows()).toHaveLength(3)
  vi.spyOn(agent.checkRules, 'remove').mockRejectedValueOnce(new Error('down'))
  await press(`Remove: ${PRE}`)
  expect(rows()[0]).toEqual(['open', PRE, "It couldn't be removed. Try again."])
})

test('no rules says how one is made', async () => {
  vi.spyOn(agent.checkRules, 'list').mockResolvedValue([])
  await open()
  expect(document.body.textContent).toContain('No rules yet.')
})
