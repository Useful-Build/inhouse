// @vitest-environment jsdom
// Activity while the server holds more lines. The way it can fail, written first: an action older than the last line read is
// shown, so the next page's lines sort above it and focus lands past the first of them.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ActivityLine, AgentData } from '../agent/types'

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
const { useUi } = await import('../state/store')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
beforeEach(() => { root = createRoot(document.body.appendChild(document.createElement('div'))) })
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks() })

test('actions older than the last line read wait, so Load more only adds below and focuses its first line', async () => {
  const base = agent.read()
  const newest = Date.UTC(2026, 10, 20, 12)
  const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
  const line = (i: number): ActivityLine => ({ kind: 'change', at: at(newest - i * 60_000), who: 'Dana', text: `Line ${i}`, why: '', result: '', by: { text: '', times: {} } })
  const lines = Array.from({ length: 15 }, (_, i) => line(i))
  const card = (await agent.actions())[0]!
  vi.spyOn(agent, 'actions').mockResolvedValue([1, 2, 3].map(i => ({ ...card, id: `old_${i}`, askedAt: at(newest - (100 + i) * 60_000) })))
  const data = (n: number, more: boolean): AgentData => ({ ...base, problems: [], activity: { today: [], earlier: lines.slice(0, n) }, more: { ...base.more, activity: more } })
  let held = data(12, true)
  const listeners = new Set<() => void>()
  vi.spyOn(agent, 'subscribe').mockImplementation(l => { listeners.add(l); return () => { listeners.delete(l) } })
  vi.spyOn(agent, 'read').mockImplementation(() => held)
  vi.spyOn(agent, 'loadMore').mockImplementation(async () => { held = data(15, false); listeners.forEach(l => l()) })

  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Activity))))
  const rows = () => [...document.querySelectorAll<HTMLElement>('[data-reveal]')]
  const button = () => document.querySelector<HTMLButtonElement>('[data-show-more]')!
  expect(button().textContent).toBe('Show 2 more')
  await act(async () => { button().focus(); button().click() })
  expect(rows()).toHaveLength(12)
  expect(button().textContent).toBe('Load more')
  await act(async () => { button().focus(); button().click() })
  expect(rows()).toHaveLength(18)
  expect(document.activeElement).toBe(rows()[12])
  expect(rows()[12]!.textContent).toContain('Line 12')
  expect(document.querySelectorAll('[data-activity-action]')).toHaveLength(3)
})

test('while the server has more, an empty filter or search says it covers only the lines read', async () => {
  const base = agent.read()
  const ms = Date.UTC(2026, 10, 20, 12)
  const read: ActivityLine = { kind: 'read', at: { iso: new Date(ms).toISOString(), ms }, who: 'Dana', text: 'Line', why: '', result: '', by: { text: '', times: {} } }
  vi.spyOn(agent, 'actions').mockResolvedValue([])
  vi.spyOn(agent, 'read').mockReturnValue({ ...base, problems: [], activity: { today: [], earlier: [read] }, more: { ...base.more, activity: true } })
  useUi.setState({ actFilter: 'change' })
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Activity))))
  expect(document.body.textContent).toContain('No changes in the lines read so far.')
  const box = document.querySelector<HTMLInputElement>('input[aria-label="Search activity"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'refund')
    box.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(document.body.textContent).toContain('No lines match "refund" in the lines read so far.')
})
