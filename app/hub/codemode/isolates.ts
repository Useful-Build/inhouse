// What the hub knows about the loader's warm isolates. The loader reuses a warm
// isolate for the same id (Dynamic Workers api-reference: `get(id, callback)` calls `callback` only when it has to load
// the code), and the id is a pure function of the acting person and the code, so one script's module state
// (`globalThis`) can outlive its run and reach the same person's next run of the same code. Two rules close what that
// state could carry:
// - One live run per id: a run of an id waits until the last run of that id has settled (its binding closed, run.ts),
//   so a second run never meets the first's still-open `tools` through shared state. The wait is bounded (a run that
//   can't get its turn within its own deadline gives up without entering the isolate), and a hold expires on its own
//   after HOLD_MS (a holder whose request was cancelled before it let go can't block the code forever). Each waiter
//   times its own wait, so no timer of an abandoned request is relied on. Taking over an expired hold forgets the id's
//   taint (the old run may have stashed data it never settled, so the next warm run is `unknown`) and closes the old
//   run's binding (`expire`); the old run, if it ever reaches its end, then answers `unknown` and never settles.
// - Taint per id: a run that read a connection's data taints its id with those connections; a cold load (the loader
//   asked for the code) starts the id clean; a warm run carries the id's taint into its own answer's sources (route.ts
//   frames it). An id the hub has no history for (evicted from the bounded map, or a hub isolate that started after the
//   loader's isolate did) carries `unknown`, and its answer is framed as outside data: fail closed.
// Plain logic, no Workers import, so the Node project tests it; one shared ledger per hub isolate (`sharedLedger`).
import { DEADLINE_MS } from './caps'

/** Ids whose history is kept; past it the oldest is forgotten (and a warm run of it is then `unknown`). */
export const MAX_TRACKED_IDS = 512
/**
 * How long one run may hold its id: 125 s, its 120 s deadline (DEADLINE_MS, caps.ts) plus a 5 s margin for its close.
 * The hold must outlive the deadline: a cancelled run can stop before it lets go, so its id stays held until its
 * deadline has surely passed.
 */
export const HOLD_MS = DEADLINE_MS + 5_000

type Hold = { expiresAtMs: number; done: Promise<void>; expire?: () => void }
/** A waiter's own timer: settles after `ms`, or is cancelled when the holder lets go first. */
export type Timer = { promise: Promise<void>; cancel(): void }
export type LedgerOptions = { max?: number; holdMs?: number; now?: () => number; timer?: (ms: number) => Timer }

const realTimer = (ms: number): Timer => {
  let t: ReturnType<typeof setTimeout> | undefined
  const promise = new Promise<void>(r => {
    t = setTimeout(r, ms)
  })
  return { promise, cancel: () => clearTimeout(t) }
}

/** What a warm isolate may still hold from earlier runs of its id. */
export type Carried = readonly string[] | 'unknown'

export class IsolateLedger {
  readonly #max: number
  readonly #holdMs: number
  readonly #now: () => number
  readonly #timer: (ms: number) => Timer
  /** Each id's taint (connections whose data an earlier run in its current isolate read). Insertion order is age. */
  readonly #taint = new Map<string, Set<string>>()
  /** Each id's live run, if any. Only held ids are here, so the map is as large as the runs going on. */
  readonly #held = new Map<string, Hold>()

  constructor(o: LedgerOptions = {}) {
    this.#max = o.max ?? MAX_TRACKED_IDS
    this.#holdMs = o.holdMs ?? HOLD_MS
    this.#now = o.now ?? (() => Date.now())
    this.#timer = o.timer ?? realTimer
  }

  /**
   * This run's turn on `id`, within `waitMs`: the returned function ends it (call it once); null when the wait ran out
   * (the run then doesn't enter the isolate). A hold older than HOLD_MS no longer counts: taking it over forgets the
   * id's taint and calls the old hold's `expire`. `expire` is this run's own, called if its hold is ever taken over.
   */
  async acquire(id: string, waitMs: number, expire?: () => void): Promise<(() => void) | null> {
    const giveUpAtMs = this.#now() + waitMs
    for (;;) {
      const held = this.#held.get(id)
      const nowMs = this.#now()
      if (nowMs >= giveUpAtMs) return null
      if (!held || held.expiresAtMs <= nowMs) {
        if (held) {
          // The old run never let go: whatever it read may sit in the isolate unsettled, and its binding is closed now.
          this.forget(id)
          held.expire?.()
        }
        let done!: () => void
        const hold: Hold = { expiresAtMs: nowMs + this.#holdMs, done: new Promise<void>(r => (done = r)), ...(expire ? { expire } : {}) }
        this.#held.set(id, hold)
        return () => {
          if (this.#held.get(id) === hold) this.#held.delete(id)
          done()
        }
      }
      // Woken by the holder letting go, or by this waiter's own timer (the hold's expiry, or the end of its wait).
      const timer = this.#timer(Math.min(giveUpAtMs - nowMs, held.expiresAtMs - nowMs))
      await Promise.race([held.done, timer.promise])
      timer.cancel()
    }
  }

  /** Drops the id's history: its next warm run carries `unknown` (an expired hold, isolates.ts header). */
  forget(id: string): void {
    this.#taint.delete(id)
  }

  /** How many ids are held now (tests). */
  get held(): number {
    return this.#held.size
  }

  /**
   * After a run of `id`: what its isolate carried in (none when the loader loaded it cold for this run, the id's taint
   * when warm, `unknown` when warm and the id's history is gone), and the id's taint from now on.
   */
  settle(id: string, cold: boolean, sources: readonly string[]): Carried {
    const held = this.#taint.get(id)
    const carried: Carried = cold ? [] : held ? [...held].sort() : 'unknown'
    // A warm id with no history stays unknown (never recorded as clean); a cold one starts from this run alone.
    if (!cold && !held) return carried
    const next = new Set(cold ? [] : held)
    for (const s of sources) next.add(s)
    this.#taint.delete(id)
    this.#taint.set(id, next)
    while (this.#taint.size > this.#max) this.#taint.delete(this.#taint.keys().next().value!)
    return carried
  }

  /** How many ids have a history (tests). */
  get tracked(): number {
    return this.#taint.size
  }
}

/** The hub isolate's one ledger: code mode is built per call (run.ts `codeModeFor`), the loader's isolates aren't. */
export const sharedLedger = new IsolateLedger()
