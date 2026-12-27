// A heavy route or overlay that loads on first use (U-10). React's `lazy()` suspends on its first render even when the
// module is already loaded (the idle prefetch, or a sibling export of the same file), and a route's Suspense boundary is
// new per page, so its fallback flashed on every first visit. A `chunk` remembers its module once loaded; a route made
// from it renders the component directly from then on, decided once per mount, so a mounted page never swaps under itself.
// Only a cold first visit still shows the fallback, once.
import { lazy, useEffect, useState } from 'react'
import type { ComponentType } from 'react'

export interface Chunk<M> { load: () => Promise<M>; get: () => M | undefined }

/** One module's loader, shared by every route and prefetch that names it. A failed load is forgotten, so the next use tries again. */
export function chunk<M>(load: () => Promise<M>): Chunk<M> {
  let pending: Promise<M> | undefined
  let loaded: M | undefined
  return {
    load: () => (pending ??= load().then(m => { loaded = m; return m }, (err: unknown) => { pending = undefined; throw err })),
    get: () => loaded,
  }
}

/**
 * After `vite:preloadError` is handled (App.tsx) Vite's preload helper resolves the import with undefined, not the module.
 * Picking a component from that would throw into the screen's error boundary for the moment before the reload lands, so a
 * missing module returns a promise that never settles: the Suspense fallback stays up until the reload.
 */
export function lazyRoute<M>(c: Chunk<M>, pick: (m: M) => ComponentType, visit?: (c: Chunk<M>) => Promise<M>): ComponentType {
  const Lazy = lazy(async () => {
    const m = await (visit ? visit(c) : c.load())
    return m === undefined ? new Promise<never>(() => {}) : { default: pick(m) }
  })
  return function Route() {
    const [Ready] = useState(() => { const m = c.get(); return m === undefined ? null : pick(m) })
    return Ready ? <Ready /> : <Lazy />
  }
}

/**
 * A chunk's module for a part of a screen that draws its own stand-in until the module is in: undefined until then,
 * at once when it is already loaded. Loads it once `want` is true. A failed load rejects loudly (App.tsx reloads a stale
 * tab on `vite:preloadError`); Vite's undefined after that keeps the stand-in up until the reload.
 */
export function useChunk<M extends object>(c: Chunk<M>, want = true): M | undefined {
  const [m, setM] = useState(c.get)
  // A failed load leaves the caller as it is, and the next one to mount loads again (`chunk` forgets a failure).
  useEffect(() => {
    if (!want || m !== undefined) return
    // A module that comes in after the caller left the page is only remembered (`chunk`): there is nothing to draw again.
    let here = true
    void c.load().then(loaded => { if (here) setM(loaded) }, (e: unknown) => { console.warn('Inhouse: could not load part of this page.', e) })
    return () => { here = false }
  }, [c, want, m])
  return m
}
