import { chunk, type Chunk } from '@/lib/lazy-route'
import { useUi } from '../../state/store'

/** What the steps line and the sources row open to (StepsLists.tsx), outside Today's first load. */
export const listsChunk = chunk(() => import('./StepsLists'))

/**
 * Loads the lists (and `first`: what else the list is drawn from, such as a trace not read yet), then opens a header. A
 * failed load (offline, or a deploy since the tab opened) says so, with no raw error: in `failed` when the header shows
 * it itself, else in a toast. The next click loads again (`chunk` forgets a failure). A load that resolves with no module
 * (Vite's preload helper after `vite:preloadError`, App.tsx, while the reload starts) opens nothing, so a list never
 * shows empty.
 */
export function openWhenLoaded(c: Chunk<unknown>, open: () => void, first?: Promise<void>, failed?: () => void): Promise<void> {
  return Promise.all([c.load(), first]).then(
    () => { if (c.get() !== undefined) open() },
    () => { if (failed) failed(); else useUi.getState().showToast("Couldn't load this list. Try again.", { icon: 'error', key: 'lists-load' }) })
}
