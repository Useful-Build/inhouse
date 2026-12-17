// @vitest-environment jsdom
// The stack's countdowns over the app's real store: a brief toast leaves at 3 s, one with Undo at 6 s, one that stays
// never leaves on its own, and on a computer the newest is drawn first (on top). Ways it could break: a toast that
// stays counting down after all, a tier's time drifting from TOAST_MS, or the newest drawn at the bottom of the corner.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { useUi } = await import('../state/store')
const { Toasts } = await import('./Toasts')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
/** Each toast's words, top to bottom (its text span, named by the toast's id). */
const shown = () => [...document.querySelectorAll('[data-toast-stack] [data-toast]')].map(t => document.getElementById(`toast-${t.getAttribute('data-toast')}-text`)?.textContent)
const show = (text: string, opts?: Parameters<ReturnType<typeof useUi.getState>['showToast']>[1]) => act(() => { useUi.getState().showToast(text, opts) })
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  useUi.setState({ toasts: [], phone: false })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(createElement(Toasts)))
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers() })

describe('the toast stack on a computer', () => {
  test('a brief toast leaves at 3 s, one with Undo at 6 s', () => {
    show('Link copied')
    show('Deleted 2 tasks', { icon: 'delete', undo: () => undefined })
    tick(2900)
    expect(shown()).toEqual(['Deleted 2 tasks', 'Link copied'])
    tick(200)
    expect(shown()).toEqual(['Deleted 2 tasks'])
    tick(2800)
    expect(shown()).toEqual(['Deleted 2 tasks'])
    tick(200)
    expect(shown()).toEqual([])
  })

  test('a toast that stays outlasts every countdown, and the newest is drawn on top of it', () => {
    show("Couldn't save your drafts and tasks. Your browser storage is full.", { icon: 'error', tier: 'stays' })
    show("Couldn't copy the link.", { icon: 'error' })
    expect(shown()).toEqual(["Couldn't copy the link.", "Couldn't save your drafts and tasks. Your browser storage is full."])
    tick(8100)
    expect(shown()).toEqual(["Couldn't save your drafts and tasks. Your browser storage is full."])
    tick(10 * 60_000)
    expect(shown()).toEqual(["Couldn't save your drafts and tasks. Your browser storage is full."])
  })
})
