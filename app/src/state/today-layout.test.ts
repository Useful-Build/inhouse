// @vitest-environment jsdom
// Today's last settled layout. Ways it could break: a junk value draws an unknown layout; broken storage throws.
import { afterEach, expect, test, vi } from 'vitest'
import { lastTodayLayout, saveTodayLayout } from './today-layout'

afterEach(() => { vi.restoreAllMocks(); localStorage.clear() })

test('keeps the layout Today settled in; anything else reads as never settled', () => {
  expect(lastTodayLayout()).toBeNull()
  saveTodayLayout('docked')
  expect(lastTodayLayout()).toBe('docked')
  localStorage.setItem('inhouse.ui.todayLayout.v1', 'sideways')
  expect(lastTodayLayout()).toBeNull()
})

test("storage that can't be read or written says why and starts centred", () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  saveTodayLayout('docked')
  expect(lastTodayLayout()).toBeNull()
  expect(warn).toHaveBeenCalledTimes(2)
})
