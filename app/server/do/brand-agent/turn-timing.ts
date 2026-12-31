// Where each turn's time went, kept in memory while the turn runs (no new storage): the start chain's steps (each on
// `turn.live` as `inhouse.t.<step>_ms`) and each model call's checks (from the egress's release). At the turn's end
// event they become its timing record (`TurnTiming`, on `turn.finished`). Every method is synchronous and only stores
// numbers, so timing never adds a wait to a turn. A record lost to an object restart only misses what it held.
import { START_STEPS, TIMING_CALLS_MAX, TIMING_PLACEMENTS_MAX, type ModelCallTiming, type PrestartNote, type StartStep, type TurnTiming, type WorkerEnd } from '../../../shared/contract/runs.ts'
import type { RunTiming } from '../../../shared/protocol/index.ts'
import type { SpanAttrs } from '../../trace/span.ts'

/** Turns kept at once: far more than run side by side; past it the oldest goes (a turn that never ended, say). */
const TURNS_MAX = 64

interface Entry {
  start: Partial<Record<StartStep, number>>
  /** The steps that ran side by side, and the wall time they took together. */
  joined?: { steps: readonly StartStep[]; ms: number }
  calls: ModelCallTiming[]
  /** The attempt's placements, and when the last one ended (the next one's wait in the placement queue runs from there). */
  placements: Placement[]
  placedUntil?: number
  /** What became of the chat's last `prepare`. */
  prestart?: PrestartNote
}

type Placement = NonNullable<TurnTiming['placements']>[number]

const whole = (ms: number) => Math.max(0, Math.round(ms))

/** What served the run (`TurnTiming.ready`): only a run on a process of its own wrote the brand's skills. */
function readyOf(run: RunTiming | undefined): Pick<TurnTiming, 'ready'> {
  if (run?.spare === true) return { ready: 'ahead' }
  if (run?.marks.skills_write !== undefined) return { ready: 'cold' }
  return run?.marks.spawn === undefined ? {} : { ready: 'kept' }
}

export class TurnTimings {
  readonly #turns = new Map<string, Entry>()

  #of(turnId: string): Entry {
    let e = this.#turns.get(turnId)
    if (e === undefined) {
      e = { start: {}, calls: [], placements: [] }
      this.#turns.set(turnId, e)
      if (this.#turns.size > TURNS_MAX) this.#turns.delete(this.#turns.keys().next().value!)
    }
    return e
  }

  /** A start attempt begins: its steps are timed afresh. */
  begin(turnId: string): void {
    const e = this.#of(turnId)
    e.start = {}
    delete e.joined
    e.placements = []
    delete e.placedUntil
  }

  /** A start step took `ms`. */
  step(turnId: string, step: StartStep, ms: number): void {
    this.#of(turnId).start[step] = whole(ms)
  }

  /**
   * A placement ran from `since` to `until` (the Worker's clock; the turn was claimed at `claimedAtMs`) and ended as
   * `p` says. A start can place more than once: a placement that queues the turn is followed by another when the queue
   * hands it back. So `place` is the sum of them and `place_queue` the waits between them, and neither is lost to the
   * last placement's own time.
   */
  placement(turnId: string, since: number, until: number, claimedAtMs: number | null, p: Omit<Placement, 'at_ms' | 'ms'>): void {
    const e = this.#of(turnId)
    e.start.place = (e.start.place ?? 0) + whole(until - since)
    if (e.placedUntil !== undefined) e.start.place_queue = (e.start.place_queue ?? 0) + whole(since - e.placedUntil)
    e.placedUntil = until
    // Past the cap the newest takes the last place: the placement that took the turn is the one a reader looks for.
    e.placements[Math.min(e.placements.length, TIMING_PLACEMENTS_MAX - 1)] = { at_ms: whole(since - (claimedAtMs ?? since)), ms: whole(until - since), ...p }
  }

  /**
   * `steps` ran side by side and took `ms` together (wall time). Each keeps its own number in the record; the record counts
   * the join's `ms` once in place of those steps' sum, so side-by-side reads don't count more than the time that passed.
   */
  joined(turnId: string, steps: readonly StartStep[], ms: number): void {
    this.#of(turnId).joined = { steps, ms: whole(ms) }
  }

  /** What became of the chat's last `prepare` (prestart.ts), noted by the turn's first start (a requeued one finds it read). */
  prestart(turnId: string, note: PrestartNote): void {
    const e = this.#of(turnId)
    e.prestart ??= note
  }

  /** A model call's checks before it was sent (the egress's release). */
  call(turnId: string, timing: ModelCallTiming): void {
    const e = this.#of(turnId)
    if (e.calls.length < TIMING_CALLS_MAX) e.calls.push(timing)
  }

  /** The start steps as `turn.live` attributes. */
  startAttrs(turnId: string): SpanAttrs {
    const start = this.#turns.get(turnId)?.start ?? {}
    return Object.fromEntries(START_STEPS.map(s => [`inhouse.t.${s}_ms`, start[s]]))
  }

  /**
   * The turn's record at its end event (`now`), and its entry dropped. `container`: the runner's half, when it sent one.
   * `claimedAtMs` and `liveAtMs` are the turn's row (`claimed_at_ms`, `started_at_ms`). `endedBy`: the server ended the
   * turn itself (`WorkerEnd`).
   */
  take(turnId: string, claimedAtMs: number | null, liveAtMs: number | null, now: number, container: RunTiming | undefined, endedBy?: WorkerEnd): TurnTiming {
    const e = this.#turns.get(turnId) ?? { start: {}, calls: [], placements: [] }
    this.#turns.delete(turnId)
    const turnMs = claimedAtMs === null ? 0 : whole(now - claimedAtMs)
    const start = Object.fromEntries(START_STEPS.map(s => [`${s}_ms`, e.start[s]]).filter(([, v]) => v !== undefined)) as TurnTiming['start']
    const outside = Object.entries(e.start).filter(([s]) => e.joined?.steps.includes(s as StartStep) !== true)
    const steps = outside.reduce((n, [, v]) => n + v, e.joined?.ms ?? 0)
    const run = container?.marks.end === undefined ? 0 : container.marks.end - (container.marks.user ?? 0)
    return {
      turn_ms: turnMs,
      ...(claimedAtMs === null || liveAtMs === null ? {} : { start_ms: whole(liveAtMs - claimedAtMs) }),
      start,
      ...(container === undefined ? {} : {
        // Every field of the runner's record as it is, a field added to `RunTiming` later too. Only the tool_use ids stay on
        // the Worker (the trace's tool spans): the record is numbers and fixed codes.
        container: { ...container, tools: container.tools.map(t => ({ at: t.at, ms: t.ms, ...(t.audit_ms === undefined ? {} : { audit_ms: t.audit_ms }) })) },
      }),
      ...(e.placements.length === 0 ? {} : { placements: e.placements }),
      model_calls: e.calls,
      ...readyOf(container),
      ...(e.prestart === undefined ? {} : { prestart: e.prestart }),
      unaccounted_ms: turnMs - steps - run,
      ...(endedBy === undefined ? {} : { ended_by: endedBy }),
    }
  }

  /** The turn ended without a record (no end event of the runner's): its entry goes. */
  drop(turnId: string): void {
    this.#turns.delete(turnId)
  }
}
