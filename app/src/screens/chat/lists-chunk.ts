import { chunk, type Chunk } from '@/lib/lazy-route'
import { useUi } from '../../state/store'

/** What the steps line and the sources row open to (StepsLists.tsx), outside Today's first load. */
export const listsChunk = chunk(() => import('./StepsLists'))

/**
 * Loads the lists, then opens a header. A failed load (offline, or a deploy since the tab opened) says so in a toast, with no
 * raw error, and the next click loads again (`chunk` forgets a failure). A load that resolves with no module (Vite's
 * preload helper after `vite:preloadError`, App.tsx, while the reload starts) opens nothing, so a list never shows empty.
 */
export function openWhenLoaded(c: Chunk<unknown>, open: () => void): Promise<void> {
  return c.load().then(
    () => { if (c.get() !== undefined) open() },
    () => { useUi.getState().showToast("Couldn't load this list. Try again.", { icon: 'error', key: 'lists-load' }) })
}
