// What the client knows of a newer build than its own (the API says which build answered), and what says a reload would
// lose work right now. shell/release-reload.ts acts on both.
declare const __RELEASE_SHA__: string

let newer: string | null = null
let holds = 0

/** The build an API answer came from. A build with no commit (`dev`), on either side, says nothing. */
export function noteRelease(server: string | null): void {
  if (server === null || server === 'dev' || __RELEASE_SHA__ === 'dev') return
  // The tab's own build answering again (a rollback) takes the newer one back.
  newer = server === __RELEASE_SHA__ ? null : server
}
export const newerRelease = (): string | null => newer

/** Keeps the tab from reloading itself until the returned function is called. */
export function holdReload(): () => void {
  holds++
  return () => { holds-- }
}
export const reloadHeld = (): boolean => holds > 0
