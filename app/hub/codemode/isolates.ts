// What the hub knows about the loader's warm isolates (Stage 1 M4-K1, N44, N47; #808 round 1). The loader reuses a warm
// isolate for the same id (Dynamic Workers api-reference: `get(id, callback)` calls `callback` only when it has to load
// the code), and the id is a pure function of the code (N47), so one script's module state (`globalThis`) can outlive
// its run and reach the next run of the same code. Two rules close what that state could carry:
// - One live run per id: a run of an id waits until the last run of that id has settled (its binding closed, run.ts),
//   so a second run never meets the first's still-open `tools` through shared state. The wait is bounded (a run that
//   can't get its turn within its own deadline gives up without entering the isolate), and a hold expires on its own
//   after HOLD_MS (a holder whose request was cancelled before it let go can't block the code forever). Each waiter
//   times its own wait, so no timer of an abandoned request is relied on.
// - Taint per id: a run that read a connection's data taints its id with those connections; a cold load (the loader
//   asked for the code) starts the id clean; a warm run carries the id's taint into its own answer's sources (route.ts
//   frames it). An id the hub has no history for (evicted from the bounded map, or a hub isolate that started after the
//   loader's isolate did) carries `unknown`, and its answer is framed as outside data: fail closed.
// Plain logic, no Workers import, so the Node project tests it; one shared ledger per hub isolate (`sharedLedger`).

/** Ids whose history is kept; past it the oldest is forgotten (and a warm run of it is then `unknown`). */
export const MAX_TRACKED_IDS = 512
/** How long one run may hold its id: its deadline (20 s, caps.ts) and a margin for its close. */
export const HOLD_MS = 25_000

type Hold = { expiresAtMs: number; done: Promise<void> }
export type LedgerOptions = { max?: number; holdMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> }

/** What a warm isolate may still hold from earlier runs of its id. */
export type Carried = readonly string[] | 'unknown'

export class IsolateLedger {
  readonly #max: number
  readonly #holdMs: number
  readonly #now: () => number
  readonly #sleep: (ms: number) => Promise<void>
  /** Each id's taint (connections whose data an earlier run in its current isolate read). Insertion order is age. */
  readonly #taint = new Map<string, Set<string>>()
  /** Each id's live run, if any. Only held ids are here, so the map is as large as the runs going on. */
  readonly #held = new Map<string, Hold>()

  constructor(opts: LedgerOptions | number = {}) {
    const o = typeof opts === 'number' ? { max: opts } : opts
    this.#max = o.max ?? MAX_TRACKED_IDS
    this.#holdMs = o.holdMs ?? HOLD_MS
    this.#now = o.now ?? (() => Date.now())
    this.#sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  }

  /**
   * This run's turn on `id`, within `waitMs`: the returned function ends it (call it once); null when the wait ran out
   * (the run then doesn't enter the isolate). A hold older than HOLD_MS no longer counts.
   */
  async acquire(id: string, waitMs: number): Promise<(() => void) | null> {
    const giveUpAtMs = this.#now() + waitMs
    for (;;) {
      const held = this.#held.get(id)
      const nowMs = this.#now()
      if (!held || held.expiresAtMs <= nowMs) {
        let done!: () => void
        const hold: Hold = { expiresAtMs: nowMs + this.#holdMs, done: new Promise<void>(r => (done = r)) }
        this.#held.set(id, hold)
        return () => {
          if (this.#held.get(id) === hold) this.#held.delete(id)
          done()
        }
      }
      const left = giveUpAtMs - nowMs
      if (left <= 0) return null
      // Woken by the holder letting go, or by this waiter's own timer (the hold's expiry, or the end of its wait).
      await Promise.race([held.done, this.#sleep(Math.min(left, held.expiresAtMs - nowMs))])
    }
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
