// @vitest-environment jsdom
// The Usage page's month picker over months the server only lists. Ways it could break: the picker offers only the months
// already read; a limit nobody set reads as $0 of $0 and full; an earlier month shows this month's numbers while its own are on the way, or for good when they can't be read.
import { act, createElement } from 'react'
import type { ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import type { AgentData } from '../agent/types'

vi.mock('@/components/ui/tooltip', async () => {
  const { createElement: h, Fragment: F } = await import('react')
  const pass = ({ children }: { children?: ReactNode }) => h(F, null, children)
  return { TooltipProvider: pass, Tooltip: pass, TooltipTrigger: pass, TooltipContent: () => null }
})
const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))

const { agent, AgentError } = await import('../agent')
const { useUi } = await import('../state/store')
const { Usage } = await import('./Usage')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.restoreAllMocks(); useUi.getState().patch({ usageMonth: 0 }) })

test('an earlier month is read when it is picked: loading meanwhile, a failure with Retry, then its own numbers', async () => {
  const base = agent.read()
  const usd = (minor: number) => ({ minor, currency: 'USD' })
  const now = { ...base.usage, month: 'November', monthKey: '2026-11', months: ['2026-11', '2026-10', '2025-12'], total: usd(11_100) }
  const october = { ...now, month: 'October', monthKey: '2026-10', total: usd(22_200) }
  let data: AgentData = { ...base, usage: now, usageMonths: [now] }
  const tell = new Set<() => void>()
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  vi.spyOn(agent, 'subscribe').mockImplementation(l => { tell.add(l); return () => { tell.delete(l) } })
  let answer: { land(): void; fail(e: unknown): void } | undefined
  const asked = vi.spyOn(agent, 'loadUsageMonth').mockImplementation(() => new Promise<void>((resolve, reject) => { answer = { land: resolve, fail: reject } }))
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Usage)))
  expect(host.textContent).toContain('$111.00')
  expect(host.textContent).toContain('November 2026')
  expect(asked).not.toHaveBeenCalled()

  await act(async () => useUi.getState().patch({ usageMonth: 1 }))
  expect(asked.mock.calls).toEqual([['2026-10']])
  expect(host.textContent).toContain('October 2026')
  expect(host.textContent).toContain('Loading usage.')
  expect(host.textContent).not.toContain('$111.00')

  await act(async () => answer!.fail(new AgentError('unavailable', 'no')))
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("Couldn't load usage for October 2026.")
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Retry')!.click())
  expect(host.querySelector('[role="alert"]')).toBeNull()
  expect(asked).toHaveBeenCalledTimes(2)

  await act(async () => { data = { ...data, usageMonths: [now, october] }; tell.forEach(l => l()); answer!.land() })
  expect(host.textContent).toContain('$222.00')
  expect(host.textContent).toContain('Spent in October')
  // Back to this month: nothing more is asked.
  await act(async () => useUi.getState().patch({ usageMonth: 0 }))
  expect(host.textContent).toContain('$111.00')
  expect(asked).toHaveBeenCalledTimes(2)
})

test('with no monthly limit set, the limit line says so and its bar is empty', async () => {
  const base = agent.read()
  const none = { minor: 0, currency: 'USD' }
  const usage = { ...base.usage, month: 'November', monthKey: '2026-11', total: none, cap: none, capReached: true }
  const data: AgentData = { ...base, usage, usageMonths: [usage] }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Usage)))
  expect(host.textContent).toContain('No limit set')
  expect(host.textContent).not.toContain('of $0')
  const bar = host.querySelector('[role="progressbar"]')!
  expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuetext'), bar.querySelector('i')!.style.width]).toEqual(['0', 'No limit set', '0%'])
})

test('each day label on the chart sits under its own bar', async () => {
  const base = agent.read()
  const usd = (minor: number) => ({ minor, currency: 'USD' })
  const usage = { ...base.usage, month: 'December', monthKey: '2026-12', months: ['2026-12'], daily: Array.from({ length: 31 }, () => usd(100)) }
  vi.spyOn(agent, 'read').mockReturnValue({ ...base, usage, usageMonths: [usage] })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Usage)))
  const slots = [...host.querySelector('[data-usage-axis]')!.children].map(c => c.textContent)
  expect(slots).toHaveLength(31)
  expect([slots[0], slots[7], slots[30]]).toEqual(['Dec 1', 'Dec 8', 'Dec 31'])
})

const usd = (minor: number) => ({ minor, currency: 'USD' })
async function show(patch: Partial<AgentData['usage']>) {
  const base = agent.read()
  const usage = { ...base.usage, month: 'December', monthKey: '2026-12', months: ['2026-12'], ...patch }
  vi.spyOn(agent, 'read').mockReturnValue({ ...base, usage, usageMonths: [usage] })
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(Usage)))
  return host
}

test("a month with one day draws one bar of a day's width, on the month's axis", async () => {
  const host = await show({ daily: [usd(500)] })
  expect(host.querySelectorAll('[data-usage-bar]')).toHaveLength(1)
  const row = host.querySelector('[role="grid"] [role="row"]')!
  expect(row.children).toHaveLength(31)
  expect([...row.children].every(c => c.classList.contains('flex-1'))).toBe(true)
  const axis = [...host.querySelector('[data-usage-axis]')!.children].map(c => c.textContent)
  expect(axis).toHaveLength(31)
  expect(axis.filter(Boolean)).toEqual(['Dec 1', 'Dec 8', 'Dec 31'])
})

test('the limit bar turns to the warning color at the alert level', async () => {
  const { cap, alertAt } = agent.read().usage
  const fill = async (minor: number) => {
    const host = await show({ total: usd(minor), daily: [usd(minor)], capReached: undefined })
    return host.querySelector('[role="progressbar"] i')!.className
  }
  const level = Math.ceil(cap.minor * alertAt / 100)
  expect(await fill(level - 1)).toContain('bg-chart-2')
  act(() => root.unmount())
  expect(await fill(level)).toContain('bg-warning')
})
