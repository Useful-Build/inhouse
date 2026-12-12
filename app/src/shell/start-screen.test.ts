// The "was signed in" hint (start-screen.ts): set when the app shows, removed by a screen that says the person is out or
// by Sign out, kept through a load error and while loading, and a storage that refuses reads as no hint.
import { describe, expect, it, vi } from 'vitest'
import { SIGNED_IN_KEY, forgetSignedIn, noteStartScreen, wasSignedIn } from './start-screen'
import type { StartScreen } from './start-screen'

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init))
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, m }
}
const refusing = {
  getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceededError') }, removeItem: () => { throw new Error('SecurityError') },
}

describe('the signed-in hint', () => {
  it('is set once the app shows, and holds nothing but that', () => {
    const s = memory()
    expect(wasSignedIn(s)).toBe(false)
    noteStartScreen('app', s)
    expect(wasSignedIn(s)).toBe(true)
    expect([...s.m.entries()]).toEqual([[SIGNED_IN_KEY, '1']])
  })

  it.each<[StartScreen, boolean]>([['signed-out', false], ['not-on-team', false], ['load-error', true], ['not-connected', true], ['app', true]])(
    'after the %s screen it is %s', (screen, kept) => {
      const s = memory({ [SIGNED_IN_KEY]: '1' })
      noteStartScreen(screen, s)
      expect(wasSignedIn(s)).toBe(kept)
    })

  it('goes with Sign out', () => {
    const s = memory({ [SIGNED_IN_KEY]: '1' })
    forgetSignedIn(s)
    expect(wasSignedIn(s)).toBe(false)
  })

  it('reads only its own value: anything else is no hint', () => {
    expect(wasSignedIn(memory({ [SIGNED_IN_KEY]: 'true' }))).toBe(false)
    expect(wasSignedIn(memory({ [SIGNED_IN_KEY]: '' }))).toBe(false)
  })

  it('a storage that refuses reads as no hint and writes nothing, with a warning each time', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(wasSignedIn(refusing)).toBe(false)
    noteStartScreen('app', refusing)
    noteStartScreen('signed-out', refusing)
    forgetSignedIn(refusing)
    expect(warn).toHaveBeenCalledTimes(4)
    warn.mockRestore()
  })
})
