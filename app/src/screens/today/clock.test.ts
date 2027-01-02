// @vitest-environment jsdom
// A page left open: its greeting and date turn with the clock, and a check that never starts is still read (the server
// only calls it missed after its on-time wait, and by then the page's `next` has moved to the following check).
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ON_TIME_MS } from '../../../server/routines/limits'
import { fmtLongDay, partOfDay, type Display } from '../../lib/format'
import { nowOf, setNow } from '../../state/display'
import { useHourTurns, useReadWhenDue } from './clock'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const DUE = Date.UTC(2026, 10, 16, 6)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(DUE - 60_000) })
afterEach(() => { vi.useRealTimers() })

function mount(read: () => void) {
  const root = createRoot(document.createElement('div'))
  const Probe = ({ due, lately = null }: { due: number | null; lately?: number | null }) => { useReadWhenDue(due, lately, read); return null }
  const show = (due: number | null, lately?: number) => act(() => root.render(createElement(Probe, { due, lately })))
  return { show, unmount: () => act(() => root.unmount()) }
}

test('reads once the check counts as missed, though the next time has moved on; leaving the page stops it', async () => {
  const at: number[] = []
  const page = mount(() => at.push(Date.now()))
  page.show(DUE)
  await act(() => vi.advanceTimersByTimeAsync(75_000))
  expect(at).toEqual([DUE + 15_000])
  // That read brings the following check's time.
  page.show(DUE + 86_400_000)
  await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
  expect(at).toHaveLength(2)
  expect(at[1]).toBeGreaterThan(DUE + ON_TIME_MS)
  page.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

test('the greeting turns at noon and the date at the brand’s midnight, one timer at a time', async () => {
  // Kolkata is 5:30 ahead of UTC, so its hours don't start on UTC's.
  const d: Display = { timeZone: 'Asia/Kolkata', locale: 'en-US' }
  vi.setSystemTime(Date.UTC(2026, 10, 16, 6, 29)) // 11:59 AM
  setNow(() => Date.now())
  const host = document.createElement('div')
  const root = createRoot(host)
  const Probe = () => { useHourTurns(d); return createElement('p', null, `${partOfDay(nowOf(), d)}, ${fmtLongDay(nowOf(), d)}`) }
  await act(async () => root.render(createElement(Probe)))
  expect(host.textContent).toBe('morning, Monday, November 16')
  await act(() => vi.advanceTimersByTimeAsync(60_000))
  expect(host.textContent).toBe('afternoon, Monday, November 16')
  await act(() => vi.advanceTimersByTimeAsync(12 * 60 * 60_000))
  expect(host.textContent).toBe('morning, Tuesday, November 17')
  expect(vi.getTimerCount()).toBe(1)
  await act(async () => root.unmount())
  expect(vi.getTimerCount()).toBe(0)
})

test('a page opened just after a time that passed still reads once it counts as missed', async () => {
  vi.setSystemTime(DUE + 3 * 60_000)
  const at: number[] = []
  const page = mount(() => at.push(Date.now()))
  page.show(null, DUE)
  await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
  expect(at).toHaveLength(1)
  expect(at[0]).toBeGreaterThan(DUE + ON_TIME_MS)
  page.unmount()
})

test("a computer clock three minutes fast still reads after the server calls the check missed", async () => {
  const at: number[] = []
  const page = mount(() => at.push(Date.now()))
  page.show(null, DUE)
  await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
  expect(at[0]! - 3 * 60_000).toBeGreaterThanOrEqual(DUE + ON_TIME_MS)
  page.unmount()
})

test('a time further off than a timer can wait reads nothing until it comes', async () => {
  const month = 31 * 86_400_000
  const read = vi.fn()
  const page = mount(read)
  page.show(DUE + month)
  await act(() => vi.advanceTimersByTimeAsync(month))
  expect(read).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(2 * 60_000))
  expect(read).toHaveBeenCalled()
  page.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
