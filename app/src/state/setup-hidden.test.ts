// @vitest-environment jsdom
// "Hide setup", kept per person in this browser. Ways it could break, written first:
//  - one tab's write drops another tab's choice for someone else (it writes its own stale copy);
//  - another tab's change doesn't show here until reload;
//  - a person with no id yet (nobody signed in) hides setup for everyone with no id;
//  - broken storage throws, or hides setup silently.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const KEY = 'inhouse.ui.setupHidden.v1'
const fresh = async () => { vi.resetModules(); return import('./setup-hidden') }

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('Hide setup', () => {
  test("keeps each person's choice, and another tab's choice for someone else survives this tab's write", async () => {
    const m = await fresh()
    m.setSetupHidden('m_Sam', true)
    expect(m.isSetupHidden('m_Sam')).toBe(true)
    // Another tab hides it for Dana after this tab read storage.
    localStorage.setItem(KEY, JSON.stringify({ m_Sam: true, m_Dana: true }))
    m.setSetupHidden('m_Sam', false)
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ m_Dana: true })
  })

  test("another tab's change shows here (the storage event), and a clear of all storage too", async () => {
    const m = await fresh()
    const seen: boolean[] = []
    expect(m.isSetupHidden('m_Sam')).toBe(false)
    localStorage.setItem(KEY, JSON.stringify({ m_Sam: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    seen.push(m.isSetupHidden('m_Sam'))
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    seen.push(m.isSetupHidden('m_Sam'))
    expect(seen).toEqual([true, false])
  })

  test('no id yet: never hidden, and nothing is written', async () => {
    const m = await fresh()
    m.setSetupHidden('', true)
    expect(m.isSetupHidden('')).toBe(false)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  test('storage that holds junk reads as nothing hidden, and says why', async () => {
    localStorage.setItem(KEY, '{not json')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const m = await fresh()
    expect(m.isSetupHidden('m_Sam')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
  })
})
