// The lazy pages' chunks, as the sidebar reads them ahead on intent (lib/intent.ts): a first click on a page finds its
// chunk loaded and renders at once, without the page's loading fallback, even before the idle prefetch (App.tsx) or for
// a page it leaves out (the Library and Settings, the big ones). The chunks live with their routes in App.tsx, which
// names them here once at start: the sidebar can't import App.
import type { Page } from '../state/store'

let loaders: Partial<Record<Page, () => Promise<unknown>>> = {}

/** App.tsx names each lazy page's chunk loader. Today and Chats are in the entry chunk, so they have none. */
export const setPageChunks = (map: Partial<Record<Page, () => Promise<unknown>>>): void => { loaders = map }

/**
 * Loads `page`'s chunk ahead of a visit. A failed load is forgotten (lib/lazy-route.tsx `chunk`), so the visit loads it
 * again and shows the page's own error; a stale tab's failure reloads it (App.tsx, `vite:preloadError`).
 */
export const preloadPage = (page: Page): void => {
  loaders[page]?.().catch(() => {})
}
