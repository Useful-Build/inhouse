// What the hub knows about the loader's warm isolates (Stage 1 M4-K1, N44, N47; #808 round 1). The loader reuses a warm
// isolate for the same id (Dynamic Workers api-reference: `get(id, callback)` calls `callback` only when it has to load
// the code), and the id is a pure function of the code (N47), so one script's module state (`globalThis`) can outlive
// its run and reach the next run of the same code. Two rules close what that state could carry:
// - One live run per id: a run of an id waits until the last run of that id has settled (its binding closed, run.ts),
//   so a second run never meets the first's still-open `tools` through shared state.
// - Taint per id: a run that read a connection's data taints its id with those connections; a cold load (the loader
//   asked for the code) starts the id clean; a warm run carries the id's taint into its own answer's sources (route.ts
//   frames it). An id the hub has no history for (evicted from the bounded map, or a hub isolate that started after the
//   loader's isolate did) carries `unknown`, and its answer is framed as outside data: fail closed.
// Plain logic, no Workers import, so the Node project tests it; one shared ledger per hub isolate (`sharedLedger`).

/** Ids whose history is kept; past it the oldest is forgotten (and a warm run of it is then `unknown`). */
export const MAX_TRACKED_IDS = 512

/** What a warm isolate may still hold from earlier runs of its id. */
export type Carried = readonly string[] | 'unknown'

export class IsolateLedger {
  readonly #max: number
  /** Each id's taint (connections whose data an earlier run in its current isolate read). Insertion order is age. */
  readonly #taint = new Map<string, Set<string>>()
  /** Each id's last run, settled or not: the next run of that id waits on it. */
  readonly #tails = new Map<string, Promise<void>>()

  constructor(max = MAX_TRACKED_IDS) {
    this.#max = max
  }

  /** Waits for every earlier run of `id` to settle; the returned function ends this run (call it exactly once). */
  async acquire(id: string): Promise<() => void> {
    const prior = this.#tails.get(id) ?? Promise.resolve()
    let release!: () => void
    const mine = new Promise<void>(r => {
      release = r
    })
    const tail = prior.then(() => mine)
    this.#tails.set(id, tail)
    await prior
    return () => {
      release()
      if (this.#tails.get(id) === tail) this.#tails.delete(id)
    }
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
