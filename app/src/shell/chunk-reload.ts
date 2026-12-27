// Whether a page chunk that failed to load reloads the tab (App.tsx, `vite:preloadError`): a tab left open across a
// deploy (or a rollback) asks for a chunk the new build no longer has. The saved session (drafts and view choices) is in
// localStorage and flushed on pagehide (state/store.ts), so a reload keeps it, and the hash keeps the route. "No" leaves
// the failure to the screen's error boundary (RouteBoundary), whose Reload waits for the person.
import type { Page } from '../state/store'
import { hasHeldFiles } from '../state/pending-files'
import { onlyReadAhead } from './page-chunks'

const RELOAD_KEY = 'inhouse.preload-reload'
// Vite dispatches the same error it then throws. Only a route that actually receives that rejection can
// distinguish its own failed visit from a concurrent read-ahead.
const deferred = new WeakMap<Error, Page>()

export function reloadsForVisit(page: Page, error: unknown): boolean {
  return error instanceof Error && deferred.get(error) === page && stampReload()
}

/** Decides for the page the person is on, and stamps a yes: a second failure within 30 s is a no, so nothing loops. */
export function reloadsForChunk(page: Page, error?: Error): boolean {
  // A nav item read ahead under a resting pointer or focus isn't worth a reload (and the person's unsaved edits): left
  // alone, the failure is forgotten, and going to that page loads it again and reloads here.
  if (onlyReadAhead(page)) {
    if (error) deferred.set(error, page)
    return false
  }
  return stampReload()
}

function stampReload(): boolean {
  // The saved session holds no file, so a reload would drop what is attached and a message still uploading.
  if (hasHeldFiles()) return false
  // Offline, a reload would only show the browser's error page.
  if (!navigator.onLine) return false
  let last = 0
  try { last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0 }
  catch (err) { console.warn('Inhouse: could not read the reload stamp, not reloading.', err); return false }
  if (Date.now() - last < 30_000) return false
  try { sessionStorage.setItem(RELOAD_KEY, String(Date.now())) }
  catch (err) { console.warn('Inhouse: could not write the reload stamp, not reloading.', err); return false }
  return true
}
