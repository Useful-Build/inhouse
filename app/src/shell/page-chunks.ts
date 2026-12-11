// The lazy pages' chunks, as the sidebar reads them ahead on intent (lib/intent.ts): a first click on a page finds its
// chunk loaded and renders at once, without the page's loading fallback, even before the idle prefetch (App.tsx) or for
// a page it leaves out (the Library and Settings, the big ones). The chunks live with their routes in App.tsx, which
// names them here once at start: the sidebar can't import App.
import type { Page } from '../state/store'

let loaders: Partial<Record<Page, () => Promise<unknown>>> = {}
/** The pages whose read-ahead is on its way. */
const ahead = new Set<Page>()

/** App.tsx names each lazy page's chunk loader. Today and Chats are in the entry chunk, so they have none. */
export const setPageChunks = (map: Partial<Record<Page, () => Promise<unknown>>>): void => { loaders = map }

/**
 * Loads `page`'s chunk ahead of a visit. A failed load is forgotten (lib/lazy-route.tsx `chunk`), so the visit loads it
 * again and shows the page's own error; a stale tab's failure reloads it (App.tsx, `vite:preloadError`), but not one
 * only read ahead (`onlyReadAhead`).
 */
export const preloadPage = (page: Page): void => {
  const load = loaders[page]
  if (load === undefined) return
  ahead.add(page)
  // Settles right after Vite's `vite:preloadError` for it (dispatched before the import rejects), so the visit that
  // follows a failure is no read-ahead any more.
  load().catch(() => {}).finally(() => ahead.delete(page))
}

/**
 * Whether a chunk that failed to load may be only a read-ahead's: some are on their way, and none for the page the
 * person is on (`current`). A stale tab then stays as it is (a pointer resting on a nav item, or focus passing it, mustn't
 * reload a half-filled form away); going to the page loads it again, and that failure reloads. Vite's event doesn't say
 * which import failed, so another chunk failing meanwhile is left to its screen's error boundary, which offers Reload.
 */
export const onlyReadAhead = (current: Page): boolean => ahead.size > 0 && !ahead.has(current)
