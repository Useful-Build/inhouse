// The browser's speed marks: `performance.mark` entries named `ih:<name>`, read by the speed bench (e2e/real/speed-bench.spec.ts)
// and by anyone with the devtools open. A mark is a timestamp in the browser's own memory: it sends nothing, holds no
// content (names only) and costs one clock read. Times are milliseconds from the page's navigation start.
//
// An action starts a family of marks (`begin`): it clears the family's old entries, marks its own start, and then each
// later mark is set once, by the first thing that qualifies (`reached`). So the buffer never holds more than one entry per
// name, and a mark always belongs to the newest action that started it. A mark nothing ever reaches simply isn't there.
//
//   send          the person's message leaves (the store's runAsk)
//   send-ack      the server took it (route 29 answered)
//   first-frame   the first frame of the answer's run reached the browser
//   badge-live    the status line under the question showed its state, painted (Starting, once the server took the send)
//   first-words   the first words of the answer are on screen, painted
//   last-word     the last text part is fully on screen, painted (set again by each later part; the last one stays)
//   chat-open     a chat was asked for: a sidebar row, a link, Back
//   chat-painted  that chat's history is on screen, painted
//   chat-settled  that chat's page stopped changing: its last DOM, size or scroll change before 150 ms of quiet (`settled`;
//                 only on a page that asks for it)
//   nav-start     another page was asked for
//   nav-painted   that page is on screen, painted
//   app-shell     the first screen of the app is on screen, painted
//   app-ready     every first read has settled and the shell shows, painted

/** The marks' names, without the `ih:` prefix. */
export type MarkName =
  | 'send' | 'send-ack' | 'first-frame' | 'badge-live' | 'first-words' | 'last-word'
  | 'chat-open' | 'chat-painted' | 'chat-settled' | 'nav-start' | 'nav-painted' | 'app-shell' | 'app-ready'

const PREFIX = 'ih:'
const mark = (name: MarkName) => performance.mark(PREFIX + name)

/** Marks still expected, each with the chat it must come from (undefined: any). The two load marks wait from the start. */
const waiting = new Map<MarkName, string | undefined>([['app-shell', undefined], ['app-ready', undefined]])
/** Which `begin` each waiting mark belongs to, so a mark taken after paint for an older action is dropped. */
const stamp = new Map<MarkName, number>()
let begins = 0

/**
 * An action starts: its start mark is set now (`where` is the chat it belongs to, when it has one), and the marks that
 * follow it are cleared and wait for their first sign.
 */
export function begin(start: MarkName, follows: readonly MarkName[], where?: string): void {
  begins++
  for (const name of [start, ...follows]) { performance.clearMarks(PREFIX + name); waiting.delete(name) }
  mark(start)
  for (const name of follows) { waiting.set(name, where); stamp.set(name, begins) }
}

/** The first sign of a mark an action waits for: sets it now. `where` is the chat the sign comes from, when it knows. */
export function reached(name: MarkName, where?: string): void {
  if (!waiting.has(name)) return
  const want = waiting.get(name)
  if (want !== undefined && where !== want) return
  waiting.delete(name)
  mark(name)
}

/**
 * Like `reached`, for a sign that is on screen: set after the next paint (a frame, then a task), so the
 * mark is when the person could see it. For any later sign it sets the mark again (the newest stays).
 */
export function painted(name: MarkName, where?: string, latest = false): void {
  if (!waiting.has(name)) return
  const was = stamp.get(name)
  requestAnimationFrame(() => setTimeout(() => {
    if (was !== stamp.get(name) || !waiting.has(name)) return
    const want = waiting.get(name)
    if (want !== undefined && where !== want) return
    if (latest) performance.clearMarks(PREFIX + name)
    else waiting.delete(name)
    mark(name)
  }, 0))
}

/**
 * Sets `name` once the page's main region stops changing after `after` (`chat-settled` after `chat-painted`), on a page
 * that asked for it: the speed bench and the motion checks set `__ihSettle` before the app starts. Nothing else reads the
 * mark, so a person's page never runs the watcher (it observes the whole page region for up to 10 s). The watcher,
 * settle-watch.ts, loads on first use so the entry chunk doesn't carry it, which can only put a first open's mark later.
 * Call right after the `begin` whose family holds `name`; a newer `begin` ends the watch.
 */
export function settled(name: MarkName, after: MarkName): void {
  if ((globalThis as { __ihSettle?: boolean }).__ihSettle !== true) return
  const was = stamp.get(name)
  void import('./settle-watch').then(w => w.watchSettled({
    live: () => was === stamp.get(name) && waiting.has(name),
    set: startTime => { waiting.delete(name); performance.mark(PREFIX + name, { startTime }) },
    after: PREFIX + after,
  }))
}
