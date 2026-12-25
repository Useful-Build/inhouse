// Whether this page can reach Inhouse, from the two things that know: a request that got no answer and the live socket
// having dropped. `offline` turns true only after a grace, so a normal reconnect or one lost request never says so. Each
// return from a gap that may have lost something (the socket dropped, or the page said it was offline) is told once, so
// the page reads again. Plain code: the timers come in through `after`, so its rules are tested alone.

/** How long the page stays unreachable before it says so. */
export const GRACE_MS = 5_000
/** While requests go unanswered it asks again after this long, doubling up to the most. */
export const PROBE_MIN_MS = 2_000
export const PROBE_MAX_MS = 10_000

type Timer = ReturnType<typeof setTimeout>

export interface ReachOptions {
  /** A small request whose outcome comes back through `answered` or `failed`. */
  probe: () => Promise<unknown>
  /** `offline` changed. */
  onChange: () => void
  /** The server is reachable again after a gap. */
  onReturn: () => void
}

export class Reach {
  offline = false
  private unanswered = false
  private dropped = false
  private missed = false
  private grace: Timer | null = null
  private probing: Timer | null = null
  private wait = PROBE_MIN_MS
  private readonly o: ReachOptions
  constructor(o: ReachOptions) { this.o = o }

  /** What the chat socket's life says, as its options. */
  readonly socket = { onReopen: () => this.socketOpened(), onDrop: () => this.socketDropped(), onShut: () => this.reset() }

  /** Hears the browser lose and find the network. Returns the stop. */
  watchBrowser(): () => void {
    const gone = () => this.failed()
    const back = () => this.retry()
    globalThis.window?.addEventListener('offline', gone)
    globalThis.window?.addEventListener('online', back)
    return () => {
      globalThis.window?.removeEventListener('offline', gone)
      globalThis.window?.removeEventListener('online', back)
    }
  }

  /** A request got no answer, or the browser says there is no network. */
  failed(): void {
    if (!this.unanswered) {
      this.unanswered = true
      this.askLater()
    }
    this.settle()
  }

  /** A request was answered, whatever it said. */
  answered(): void {
    this.stopProbe()
    this.unanswered = false
    this.settle()
  }

  socketDropped(): void {
    this.dropped = this.missed = true
    this.settle()
  }

  /** An open socket is an answer too. */
  socketOpened(): void {
    this.dropped = false
    this.answered()
  }

  /** The browser says the network is back: asked at once, since only an answer proves it. */
  retry(): void {
    if (!this.unanswered) return
    this.stopProbe()
    void this.ask()
  }

  /** The socket was closed on purpose (signed out, left): nothing is being watched, so nothing was missed. */
  reset(): void {
    this.stopProbe()
    this.stopGrace()
    this.unanswered = this.dropped = this.missed = false
    this.say(false)
  }

  private askLater() {
    this.probing = setTimeout(() => { this.probing = null; void this.ask() }, this.wait)
    this.wait = Math.min(this.wait * 2, PROBE_MAX_MS)
  }
  private async ask() {
    // The outcome arrives through `failed` or `answered`; the rejection itself says nothing more.
    await this.o.probe().catch(() => undefined)
    if (this.unanswered && this.probing === null) this.askLater()
  }
  private stopProbe() {
    if (this.probing !== null) clearTimeout(this.probing)
    this.probing = null
    this.wait = PROBE_MIN_MS
  }
  private stopGrace() {
    if (this.grace !== null) clearTimeout(this.grace)
    this.grace = null
  }
  private say(offline: boolean) {
    if (this.offline === offline) return
    this.offline = offline
    this.o.onChange()
  }
  private settle() {
    if (this.unanswered || this.dropped) {
      if (this.grace === null && !this.offline) this.grace = setTimeout(() => { this.grace = null; this.missed = true; this.say(true) }, GRACE_MS)
      return
    }
    this.stopGrace()
    this.say(false)
    if (this.missed) {
      this.missed = false
      this.o.onReturn()
    }
  }
}
