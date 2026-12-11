// A stale tab (a deploy since it loaded) reading a nav item's chunk ahead. Ways it could break, written first:
//  - a pointer resting on a nav item, or focus passing it, reloads the tab when the chunk is gone (unsaved edits lost);
//  - going to that page afterwards no longer reloads: the read-ahead's failure is kept, or still counts as a read-ahead;
//  - going to the page while its read-ahead is still on its way leaves the failure to the screen instead of reloading.
// Vite's preload helper is played as it runs (its `preload`, which a build puts in front of each `import()`):
// `vite:preloadError` is dispatched while the import fails, before its promise rejects, and only an unprevented one rejects.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { chunk } from '../lib/lazy-route'
import type { Page } from '../state/store'
import { onlyReadAhead, preloadPage, setPageChunks } from './page-chunks'

let current: Page = 'settings'
/** What App.tsx's handler decided for each `vite:preloadError`: true is no reload. */
let decided: boolean[] = []
const events = new EventTarget()
events.addEventListener('vite:preloadError', () => { decided.push(onlyReadAhead(current)) })

/** A chunk whose file the deploy removed: each import fails when `fail` lets it, as Vite's helper reports it. */
function staleChunk(fail: () => Promise<void>) {
  let imports = 0
  const c = chunk(() => {
    imports++
    return fail().then(() => { throw new TypeError('Failed to fetch dynamically imported module') }).catch((err: unknown) => {
      const e = new Event('vite:preloadError', { cancelable: true })
      events.dispatchEvent(e)
      if (!e.defaultPrevented) throw err
    })
  })
  return { c, imports: () => imports }
}
const now = () => Promise.resolve()
/** Lets every pending load settle. */
const settle = () => new Promise(r => setTimeout(r, 0))

beforeEach(() => { current = 'settings'; decided = [] })
afterEach(async () => { await settle() })

test('a read-ahead whose chunk is gone keeps the tab, and going to the page then reloads it', async () => {
  const approvals = staleChunk(now)
  setPageChunks({ approvals: approvals.c.load })
  preloadPage('approvals')
  await settle()
  expect(decided, 'the read-ahead\'s failure: no reload').toEqual([true])
  expect(onlyReadAhead(current), 'nothing on its way once it settled').toBe(false)

  // The click: the store goes to the page, and its route loads the chunk again (the failure was forgotten).
  current = 'approvals'
  await expect(approvals.c.load()).rejects.toThrow()
  expect(approvals.imports(), 'the visit asked for the chunk again').toBe(2)
  expect(decided, 'the visit\'s failure reloads').toEqual([true, false])
})

test('going to the page while its read-ahead is on its way reloads when that load fails', async () => {
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  const routines = staleChunk(() => held)
  setPageChunks({ routines: routines.c.load })
  preloadPage('routines')
  // The click lands first: the route waits on the same load.
  current = 'routines'
  const route = routines.c.load()
  release()
  await expect(route).rejects.toThrow()
  expect(routines.imports(), 'one load, shared').toBe(1)
  expect(decided).toEqual([false])
})

test('a failure with no read-ahead on its way reloads, and a page with no chunk of its own reads nothing', async () => {
  setPageChunks({})
  preloadPage('today')
  expect(onlyReadAhead('settings')).toBe(false)
  const usage = staleChunk(now)
  await expect(usage.c.load()).rejects.toThrow()
  expect(decided).toEqual([false])
})
