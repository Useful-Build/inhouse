// The watcher behind the `chat-settled` speed mark (marks.ts `settled`), in a chunk of its own: only the speed bench and
// the motion checks read the mark, so the entry chunk doesn't carry it.

/** How long a watched part of the page must stay unchanged, after it painted, to count as settled. */
export const SETTLE_QUIET_MS = 150
/** How long a settle watch lasts: a part still changing by then (an answer being written) never sets its mark. */
export const SETTLE_GIVE_UP_MS = 10_000

/** The mark a watch sets: whether its action is still the newest, how to set it, and the mark that must come first. */
export interface SettleMark { live(): boolean; set(startTime: number): void; after: string }

/**
 * Watches the page's main region (`#main`, the pages' column: not the sidebar, a hover there isn't the thread moving) for
 * the moment it stops changing: a first paint (`after`) can come long before the rows stop moving (a re-read, a card or a
 * font that lands later), and that later moment is what a person feels. Every DOM change in it, every change of its log's
 * size (`[role="log"]`, found again when the log is replaced) and every scroll in it is a change. Once `after` is set and
 * nothing changed for SETTLE_QUIET_MS, the mark is set at the time of the last change, or at `after` when nothing changed
 * after it, so it is never before the paint. A newer action of the mark's family (`live` false) or SETTLE_GIVE_UP_MS stops
 * it. Returns the stop.
 */
export function watchSettled(m: SettleMark): () => void {
  const found = document.getElementById('main')
  if (!found) throw new Error('settle-watch: the page has no #main to watch')
  const root: HTMLElement = found
  let last = performance.now()
  let log: Element | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const sized = new ResizeObserver(() => changed())
  const seen = new MutationObserver(() => changed())
  const stop = () => {
    clearTimeout(timer)
    clearTimeout(giveUp)
    seen.disconnect()
    sized.disconnect()
    root.removeEventListener('scroll', changed, true)
  }
  const check = () => {
    if (!m.live()) { stop(); return }
    const painted = performance.getEntriesByName(m.after).at(-1)?.startTime
    // Not painted yet: wait for it, the quiet must come after it.
    if (painted === undefined) { timer = setTimeout(check, SETTLE_QUIET_MS); return }
    stop()
    m.set(Math.max(last, painted))
  }
  function changed() {
    last = performance.now()
    const now = root.querySelector('[role="log"]')
    if (now !== log) {
      if (log) sized.unobserve(log)
      log = now
      if (log) sized.observe(log)
    }
    clearTimeout(timer)
    timer = setTimeout(check, SETTLE_QUIET_MS)
  }
  const giveUp = setTimeout(stop, SETTLE_GIVE_UP_MS)
  seen.observe(root, { subtree: true, childList: true, attributes: true, characterData: true })
  // Scroll doesn't bubble: caught on the way down.
  root.addEventListener('scroll', changed, true)
  changed()
  return stop
}
