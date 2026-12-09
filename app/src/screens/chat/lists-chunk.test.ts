// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chunk } from '@/lib/lazy-route'
import { useUi } from '../../state/store'
import { openWhenLoaded } from './lists-chunk'

const toasts = () => useUi.getState().toasts.map(t => ({ text: t.text, icon: t.icon }))

describe("opening the steps or sources list once it's loaded", () => {
  afterEach(() => { useUi.setState({ toasts: [] }); vi.restoreAllMocks() })

  it('a failed load opens nothing and says so in a toast with no raw error; the next click loads again and opens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let calls = 0
    const c = chunk(() => ++calls === 1 ? Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/StepsLists-abc.js')) : Promise.resolve({ ok: true }))
    const open = vi.fn()
    await openWhenLoaded(c, 'sources', open)
    expect(open).not.toHaveBeenCalled()
    expect(toasts()).toEqual([{ text: "Couldn't load the sources. Try again.", icon: 'error' }])
    expect(warn).toHaveBeenCalledOnce()
    // A second failure would replace this toast in place (one key), never stack a second.
    await openWhenLoaded(c, 'sources', open)
    expect(calls).toBe(2)
    expect(open).toHaveBeenCalledOnce()
  })

  it('a load that resolves with no module (after vite:preloadError, while the reload starts) opens nothing and shows no toast', async () => {
    const c = chunk(() => Promise.resolve(undefined))
    const open = vi.fn()
    await openWhenLoaded(c, 'steps', open)
    expect(open).not.toHaveBeenCalled()
    expect(toasts()).toEqual([])
  })

  it('a load that brings the module opens the list', async () => {
    const c = chunk(() => Promise.resolve({ ok: true }))
    const open = vi.fn()
    await openWhenLoaded(c, 'steps', open)
    expect(open).toHaveBeenCalledOnce()
    expect(toasts()).toEqual([])
  })
})
