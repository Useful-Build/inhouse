// @vitest-environment jsdom
// "Saved" beside a setting's control. Ways it could break, written first: it shows although the server refused, while a newer
// change is unanswered, beside another setting, or on the page the person left for.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { dropSaved, sayWhenSaved, useAnySaved, useSaved } from './saved'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

/** Two rows, and the page's one status line. */
function Page() { return createElement('p', null, [useSaved('name') && 'name', useSaved('cap') && 'cap', useAnySaved() && 'page'].filter(Boolean).join()) }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div'); root = createRoot(host)
  act(() => root.render(createElement(Page)))
})
afterEach(() => { dropSaved(); act(() => root.unmount()); vi.useRealTimers() })

/** A write on its way, and its answer. */
const write = (key: string) => {
  let answer!: { ok: (took?: unknown) => Promise<void>; no: () => Promise<void> }
  const sent = new Promise<unknown>((resolve, reject) => {
    const land = (how: () => void) => act(async () => { how(); await vi.advanceTimersByTimeAsync(0) })
    answer = { ok: took => land(() => { resolve(took) }), no: () => land(() => { reject(new Error('refused')) }) }
  })
  act(() => { sayWhenSaved(key, sent) })
  return answer
}
const says = () => host.textContent

test('a refused save never says "Saved"', async () => {
  await write('name').no()
  expect(says()).toBe('')
  // A save that answers `false` was refused too, and has said why itself (notify-store.ts).
  await write('name').ok(false)
  expect(says()).toBe('')
})

test('a save the server took says "Saved" beside its own row, once it is in, and only for a moment', async () => {
  const w = write('name')
  expect(says()).toBe('')
  await w.ok()
  expect(says()).toBe('name,page')
  await act(async () => { await vi.runAllTimersAsync() })
  expect(says()).toBe('')
})

test('an accepted change followed by a refused one says nothing', async () => {
  const [first, second] = [write('name'), write('name')]
  await first.ok()
  expect(says()).toBe('')
  await second.no()
  expect(says()).toBe('')
})

test('no "Saved" while a newer change is unanswered, and the one before it stops saying so', async () => {
  await write('name').ok()
  expect(says()).toBe('name,page')
  const newer = write('name')
  expect(says()).toBe('')
  // The older one's moment is over by now: it takes nothing from the newer one's.
  await newer.ok()
  expect(says()).toBe('name,page')
  // Another row's is its own.
  await write('cap').ok()
  expect(says()).toBe('name,cap,page')
})

test('leaving the page before the answer brings no "Saved" after, and takes the ones that show', async () => {
  await write('cap').ok()
  const w = write('name')
  act(() => { dropSaved() })
  expect(says()).toBe('')
  await w.ok()
  expect(says()).toBe('')
  // Back on the page, a new change says it again.
  await write('name').ok()
  expect(says()).toBe('name,page')
})
