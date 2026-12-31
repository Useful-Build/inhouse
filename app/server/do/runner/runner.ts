// The Runner object's logic, written against a container port so the Workers test pool
// can drive it without a container: index.ts hands it the real `ctx.container`. Every container start registers the
// intercepts (in order: `egress.internal`, HTTPS `*`, then every other HTTP host), starts the container with no
// Internet, sets the inactivity timeout, watches it with `monitor()` (an exit is reported once per generation) and
// negotiates the protocol. A restarted object that finds its container running only re-arms the timeout and the
// monitor (the intercepts belong to the container, and live until it stops).
//
// Docs (read 2026-11-20): Container API, https://developers.cloudflare.com/durable-objects/api/container/ (`start()`
// returns before the container is ready; `setInactivityTimeout()` is unset after a restart, "set it again after start()
// or in the constructor if the container is running"; "The monitor() promise does not survive a Durable Object restart.
// If running is true on startup, call monitor() again"; "Intercepts last until the container stops. Register them again
// for each new container"; hostname intercepts before the catch-all). DO lifecycle,
// https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/ (an operation keeps the object
// in memory for at most 15 minutes, so nothing here waits on a long read: the runner pushes, and every push touches).
import { z } from 'zod'
import {
  ACCEPTED_VERSIONS, BootMarks, DROP_CALLS_HEADER, ErrorBody, Health, PROTOCOL_HEADER, ProtocolInfo, RunRefusal, RunStatus, SPEED_VERSION,
  negotiateVersion, startForPeer, type RunRefusalCode, type RunStart,
} from '../../../shared/protocol/index.ts'
import type { AdmitAnswer } from '../../../shared/contract/runs.ts'
import type { PrestartAnswer, RunnerTurnStatus } from '../brand-agent/ports.ts'
import { COLD_WHY_HEADER, PERSON_HEADER, PRESTART_STAMP_HEADER, PRESTART_TOKEN_HEADER, SpareAnswer, type SpareStart } from '../../../shared/protocol/spare.ts'
import { safeError } from '../../safe-error.ts'
import { runnerSwitchEnv, type RunnerKeepWarm } from '../../speed-switches.ts'
import { markOutcome, setAttrs, withSpan } from '../../trace/span.ts'

export const RUNNER_PORT = 8080
export const PROXY_PORT = 8081
export const EGRESS_HOST = 'egress.internal'
/** How long the container outlives an inactive object; every push's `touch()` re-arms it. */
export const INACTIVITY_MS = 10 * 60_000
/**
 * The kept-warm runner's alarm: half the inactivity limit, so one missed or late run still lands before the container's
 * limit ends it.
 */
export const KEEP_WARM_MS = 5 * 60_000
/**
 * How soon the alarm comes after the kept-warm container was stopped from outside. A release's image rollout stops the
 * containers its warm-up just started (the deploy returns when the rollout starts, not when it ends), and a crash does the
 * same: left to the 5-minute alarm, the next person's send pays a whole container start.
 */
export const REWARM_MS = 10_000
/** Early alarms allowed per `REWARM_WINDOW_MS`: a container that keeps being stopped goes back to the 5-minute pace. */
export const REWARM_MAX = 3
export const REWARM_WINDOW_MS = 10 * 60_000
/** The runner kept warm: the pool fills the lowest index first, so this one takes every session before another starts. */
export const KEEP_WARM_RUNNER = 'runner-0'
/** `admit`'s own bound: the fetch is aborted, so no admission can land after it (a timeout is `ambiguous`). */
export const ADMIT_TIMEOUT_MS = 15_000
/** `status`, `interrupt`, `stop` and the warm-up's calls. */
export const CALL_TIMEOUT_MS = 10_000
/**
 * How long a new container has to answer `/protocol` (one deadline over the whole start) before it's a placement error.
 * Above a measured cold start (56 s to over 60 s on the sandbox, 2026-11-21, when 60 s here ended the first sends) and
 * under the BrandAgent's `STARTING_DEADLINE_MS` (3 min, brand-agent/core.ts), the starting turn's own deadline.
 */
export const BOOT_TIMEOUT_MS = 150_000
export const BOOT_POLL_MS = 250

/** The only props an intercept gets: never a token, a chat or a member. */
export interface EgressProps {
  runner: string
  containerGen: number
}

/** What the Runner uses of `ctx.container` (the real one satisfies it; the tests pass a fake). */
export interface ContainerPort<B> {
  readonly running: boolean
  start(options: { enableInternet: boolean; env: Record<string, string> }): void
  setInactivityTimeout(durationMs: number): Promise<void>
  monitor(): Promise<void>
  interceptOutboundHttp(addr: string, binding: B): Promise<void>
  interceptOutboundHttps(addr: string, binding: B): Promise<void>
  interceptAllOutboundHttp(binding: B): Promise<void>
  getTcpPort(port: number): { fetch(input: string, init?: RequestInit): Promise<Response> }
  destroy(): Promise<void>
}

/** The Runner's own durable numbers (its SQLite): the container generation, its negotiated version, the last exit reported. */
export interface RunnerState {
  gen(): number
  setGen(gen: number): void
  /** The version negotiated with generation `gen`: a number, `null` for no shared version, `undefined` when not asked yet. */
  protocol(gen: number): number | null | undefined
  /** The newest version of the Worker that stored `protocol(gen)`; `undefined` when a Worker from before this was kept stored it. */
  protocolMax(gen: number): number | undefined
  setProtocol(gen: number, version: number | null | undefined, workerMax?: number): void
  exitReported(): number
  setExitReported(gen: number): void
  /** When the keep-warm alarm was last pulled forward (`REWARM_MAX` at most), kept so the cap holds across an object restart. */
  rewarms(): number[]
  setRewarms(at: readonly number[]): void
}

/** The object's one alarm (`ctx.storage`'s `getAlarm` and `setAlarm`). */
export interface AlarmPort {
  get(): Promise<number | null>
  set(atMs: number): Promise<void>
}

export interface RunnerDeps<B> {
  name: string
  container: ContainerPort<B>
  state: RunnerState
  alarm: AlarmPort
  /** A drain is on (the BrandAgent's pool says so): a deploy is rolling the containers, so nothing here starts one. */
  draining(): Promise<boolean>
  bindings: { egress(props: EgressProps): B; web(props: EgressProps): B; deny(props: EgressProps): B }
  /**
   * Tells the BrandAgent the container of generation `gen` exited (`containerExited`); `cameUp`: it had answered
   * `/protocol` (a start that never did is a failed start, not a restart).
   */
  exited(runner: string, gen: number, cameUp: boolean): Promise<void>
  /**
   * Tells the pool the kept-warm runner's container of generation `gen` is up at `protocol` (`containerUp`): a start no
   * admission asked for, which the pool can't know of otherwise.
   */
  up(runner: string, gen: number, protocol: number): Promise<void>
  /** The versions this Worker speaks (the protocol's own list; a test injects another). */
  accepted?: readonly number[]
  timeout?(ms: number): AbortSignal
  wait?(ms: number): Promise<void>
  now?(): number
  log?(entry: Record<string, unknown>): void
}

/**
 * `admit`'s answer. Only a typed answer from the runner is definite; anything it didn't type may follow an admission.
 * - `refused`: the runner's typed refusals (`503 session_pool_exhausted|session_folder_parked`, `409 chat_live|run_live`;
 *   a 409 with no readable body is `chat_live`);
 * - `protocol`: no shared version, or a 426;
 * - `placementError`: the container never answered `/protocol` (it didn't start, stopped, or the boot deadline passed);
 *   `booting`: it's still running (the deadline passed on a slow start), so a later admission joins that start;
 * - `rejected`: a typed 4xx (`ErrorBody`): the runner refused this turn's start (a bad body, too large);
 * - `unavailable`: a typed 5xx (`ErrorBody`: stopping, a session user it couldn't set up): the runner states it didn't
 *   admit (its 202 goes out at admission, so a 5xx from it comes before one);
 * - `ambiguous`: no answer (a network error, the 15 s abort), an untyped 5xx (a proxy's 502 or 504, a bare 500), or any other
 *   answer the runner didn't type (a 2xx other than 202, a 3xx, a 4xx without `ErrorBody`).
 */
export type AdmitResult =
  | { accepted: true; gen: number; protocol: number }
  | { refused: RunRefusalCode; gen: number }
  | { protocol: 'none'; gen: number }
  | { placementError: string; booting: boolean }
  | { rejected: number; gen: number }
  | { unavailable: string; gen: number }
  | { ambiguous: true; gen: number }

/** Which kind of answer an admission got, as its span and the turn's timing record name it. */
export function admitOutcome(r: AdmitResult): Exclude<AdmitAnswer, 'no_answer'> {
  if ('accepted' in r) return 'accepted'
  if ('refused' in r) return r.refused
  if ('placementError' in r) return 'placement_error'
  if ('rejected' in r) return 'rejected'
  if ('unavailable' in r) return 'unavailable'
  if ('ambiguous' in r) return 'ambiguous'
  return 'protocol_none'
}

export interface StatusResult {
  state: RunnerTurnStatus
  /** The container isn't running: the generation the turn ran on is gone. */
  containerGone: boolean
}

export type WarmResult = { ok: true; gen: number; protocol: number } | { ok: false; why: 'protocol' | 'health' | 'start' | 'busy'; detail: string }

/** How an exit is reported when no `monitor()` was pending for it: the object was evicted or reset meanwhile. */
const AWAY = 'exited while the object was away'

/**
 * A boot or call failure this core raises itself: its message is fixed text of ours, with any error under it by name
 * only, so `reasonOf` passes it through.
 */
class RunnerStepError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RunnerStepError'
  }
}

const PLATFORM_EXIT = /(unexpected exit code|runtime signalled the container to exit): (\d+)$/i

/**
 * A reason for a log or a returned detail: our own (a literal string, which is all any caller here passes, or a
 * RunnerStepError) as it is; a platform exit as its code (`exit code 3`, `signalled 15`); anything else by name and code
 * only.
 */
export function reasonOf(r: unknown): string {
  if (typeof r === 'string') return r
  if (r instanceof RunnerStepError) return r.message
  if (r instanceof Error) {
    // The platform's monitor() rejection is a plain Error with the code at the end of its message, in one of two shapes
    // (cloudflare/containers' getExitCodeFromError reads the same two). Only the digits are kept.
    const exit = PLATFORM_EXIT.exec(r.message)
    if (exit) return `${exit[1]!.toLowerCase().startsWith('unexpected') ? 'exit code' : 'signalled'} ${exit[2]}`
  }
  return safeError(r)
}

export class RunnerCore<B> {
  readonly #d: RunnerDeps<B>
  readonly #accepted: readonly number[]
  readonly #newest: number
  readonly #timeout: (ms: number) => AbortSignal
  readonly #wait: (ms: number) => Promise<void>
  readonly #now: () => number
  readonly #log: (entry: Record<string, unknown>) => void
  /** This object instance has a pending `monitor()` (it doesn't survive a restart). */
  #monitoring = false
  /** The container's `/protocol` answer's accepted versions, while this object has asked it. */
  #peerAccepted: readonly number[] | undefined
  #booting: Promise<{ gen: number; protocol: number | null }> | undefined
  /**
   * The generation this object is ending itself. Set before `destroy()`: the platform settles `monitor()` first, with the
   * same rejection an outside stop gives, so the exit's own words can't tell the two apart.
   */
  #ending: number | undefined

  constructor(deps: RunnerDeps<B>) {
    this.#d = deps
    this.#accepted = deps.accepted ?? ACCEPTED_VERSIONS
    this.#newest = Math.max(...this.#accepted)
    this.#timeout = deps.timeout ?? (ms => AbortSignal.timeout(ms))
    this.#wait = deps.wait ?? (ms => scheduler.wait(ms))
    this.#now = deps.now ?? Date.now
    this.#log = deps.log ?? (entry => console.log(JSON.stringify({ runner: deps.name, ...entry })))
  }

  /** An egress push arrived: keep the container (and re-arm the monitor after an object restart). Never starts one. */
  async touch(): Promise<void> {
    const c = this.#d.container
    if (!c.running) return
    await c.setInactivityTimeout(INACTIVITY_MS)
    if (!this.#monitoring) this.#watch(this.#d.state.gen())
  }

  /**
   * App open (and, on `always`, the alarm below): the kept-warm runner up and its inactivity limit re-armed, without
   * waiting for the container. `off`, and every runner but the first, do nothing. On `always` it also makes sure the
   * 5-minute alarm is pending. Never `warm()` (it asks `/protocol` again and doesn't re-arm the limit) and never the
   * pool's `warmup()` (it clears a drain). Admission is the pool's, unchanged.
   */
  async keepWarm(mode: RunnerKeepWarm): Promise<void> {
    if (mode === 'off' || this.#d.name !== KEEP_WARM_RUNNER) return
    if (mode === 'always') await this.#armAlarm()
    await this.#keepUp()
  }

  /**
   * The object's alarm. On `always` it arms the next one first (a failure below never ends the loop), then keeps the
   * container up; on any other setting the loop ends here. A failure is logged, never thrown: the platform retries a
   * throwing alarm, and a retry of a failed start would only start again.
   */
  async alarm(mode: RunnerKeepWarm): Promise<void> {
    if (mode !== 'always' || this.#d.name !== KEEP_WARM_RUNNER) return
    await this.#armAlarm()
    try {
      await this.#keepUp()
    } catch (e) {
      this.#log({ event: 'keep_warm_failed', error: safeError(e) })
    }
  }

  async #armAlarm(): Promise<void> {
    if ((await this.#d.alarm.get()) === null) await this.#d.alarm.set(this.#now() + KEEP_WARM_MS)
  }

  /**
   * A drain on: nothing. Not running: start it. Running: its version is asked if that was never learned (a start past its
   * deadline, an object restarted during one), then its limit is re-armed as a push's `touch()` does. The pool then hears
   * it is up: every time, not only after a start, so one missed report is made good by the next.
   *
   * A running container no turn can use is ended here, and the next alarm, app open or send starts a new one. Its limit
   * can't be left to end it: the platform counts it from when the object goes inactive (Container API, above), and the
   * alarm wakes the object every 5 minutes.
   * - It answers nothing: only once an ask that found it running has also gone its whole deadline. A start's own deadline
   *   passing is not enough: a slow start may still come up.
   * - It shares no version with this Worker: only with no turn left on it (turns from before a release still push).
   */
  #keepUp(): Promise<void> {
    return withSpan('runner.keep_warm', { 'inhouse.runner': this.#d.name }, async span => {
      if (await this.#d.draining()) return markOutcome(span, 'draining', false)
      const c = this.#d.container
      const s = this.#d.state
      // Whoever began a start or an ask already under way hears its failure; below, this call asks for itself.
      await this.#booting?.catch(() => undefined)
      const found = c.running
      const foundGen = s.gen()
      markOutcome(span, found ? 'running' : 'starting', false)
      if (!found || this.#known(foundGen) === undefined) {
        try {
          await this.#up()
        } catch (e) {
          if (found && e instanceof RunnerStepError) await this.#end(foundGen, 'never answered /protocol')
          throw e
        }
      }
      const gen = s.gen()
      const protocol = this.#known(gen)
      if (!c.running || protocol === undefined) return
      if (protocol === null) {
        if (found && (await this.#live()) === 0) await this.#end(gen, 'no shared protocol version')
        return
      }
      if (found) await this.touch()
      await this.#d.up(this.#d.name, gen, protocol)
    })
  }

  /** Ends the container of generation `gen`, unless it has already stopped or been replaced. */
  async #end(gen: number, why: string): Promise<void> {
    if (!this.#d.container.running || this.#d.state.gen() !== gen) return
    this.#log({ event: 'container_ended', gen, why })
    this.#ending = gen
    await this.#d.container.destroy()
    await this.#reportExit(gen, why)
  }

  /**
   * The run's admission in a span: the runner, the turn, and which answer it got (never the start's content). `person`:
   * whose turn it is, for the root alone (`PERSON_HEADER`). `dropCalls`: the session's closed questions (`DROP_CALLS_HEADER`).
   */
  admit(rs: RunStart, person?: string, dropCalls?: string[]): Promise<AdmitResult> {
    return withSpan('runner.admit', { 'inhouse.runner': this.#d.name, 'inhouse.turn_id': rs.runId }, async span => {
      const r = await this.#admit(rs, person, dropCalls)
      // A typed refusal is the runner saying it's full or busy (the turn waits for room); every other answer but an
      // admission is a failure, `ambiguous` (the 15 s abort) above all.
      markOutcome(span, admitOutcome(r), !('accepted' in r) && !('refused' in r))
      return r
    })
  }

  async #admit(rs: RunStart, person?: string, dropCalls?: string[]): Promise<AdmitResult> {
    let up: { gen: number; protocol: number | null }
    try {
      up = await this.#up()
    } catch (e) {
      return { placementError: reasonOf(e), booting: this.#d.container.running }
    }
    if (up.protocol === null) return { protocol: 'none', gen: up.gen }
    const { gen } = up
    // An older runner's schema is strict: a start carries only the keys its version knows. Below v4 the helper keys
    // (`agents`, `subagentModel`, `actions`) go together; below v3, `brandSkills`. The run starts without them.
    const { start, dropped } = startForPeer(rs, up.protocol)
    if (dropped.length > 0) this.#log({ event: 'start_keys_dropped', turnId: rs.runId, protocol: up.protocol, keys: dropped })
    let res: Response
    try {
      res = await this.#port().fetch(`http://runner/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(up.protocol), [COLD_WHY_HEADER]: '1', ...(person === undefined ? {} : { [PERSON_HEADER]: person }), ...(dropCalls === undefined ? {} : { [DROP_CALLS_HEADER]: dropCalls.map(encodeURIComponent).join(',') }) },
        body: JSON.stringify(start),
        signal: this.#timeout(ADMIT_TIMEOUT_MS),
      })
    } catch (e) {
      this.#log({ event: 'admit_ambiguous', turnId: rs.runId, error: safeError(e) })
      return { ambiguous: true, gen }
    }
    // The status decides: an answer came, so it's definite. The body is only read to tell the refusals apart.
    if (res.status === 202) {
      await res.body?.cancel()
      return { accepted: true, gen, protocol: up.protocol }
    }
    if (res.status === 426) {
      await res.body?.cancel()
      this.#d.state.setProtocol(gen, null, this.#newest)
      return { protocol: 'none', gen }
    }
    let body: unknown = null
    try {
      body = await res.json()
    } catch {
      // An unreadable body: untyped.
    }
    const refusal = RunRefusal.safeParse(body)
    if (refusal.success) return { refused: refusal.data.error, gen }
    // The runner's 409s are only "this chat / this run is live here"; a bare one is the chat's (never admitted).
    if (res.status === 409) return { refused: 'chat_live', gen }
    const typed = ErrorBody.safeParse(body)
    if (typed.success && res.status >= 400 && res.status < 500) {
      // The runner's 400 text is our own refusal or zod issue paths, never input values; cap it in the log.
      this.#log({
        event: 'admit_rejected',
        turnId: rs.runId,
        status: res.status,
        error: typed.data.error.slice(0, 300),
        protocol: up.protocol,
        ...(this.#peerAccepted === undefined ? {} : { accepted: this.#peerAccepted }),
      })
      return { rejected: res.status, gen }
    }
    if (typed.success && res.status >= 500 && res.status < 600) return { unavailable: typed.data.error.slice(0, 200), gen }
    this.#log({ event: 'admit_ambiguous', turnId: rs.runId, status: res.status })
    return { ambiguous: true, gen }
  }

  /** The runner's `GET /runs/:id`; `unreachable` only when the call failed. Never starts a container. */
  async status(turnId: string): Promise<StatusResult> {
    if (!this.#d.container.running) return { state: 'unreachable', containerGone: true }
    try {
      const up = await this.#up()
      if (up.protocol === null) return { state: 'unreachable', containerGone: false }
      const res = await this.#port().fetch(`http://runner/runs/${encodeURIComponent(turnId)}`, {
        headers: { [PROTOCOL_HEADER]: String(up.protocol) },
        signal: this.#timeout(CALL_TIMEOUT_MS),
      })
      if (res.status !== 200) {
        await res.body?.cancel()
        return { state: 'unreachable', containerGone: !this.#d.container.running }
      }
      const parsed = RunStatus.parse(await res.json())
      const state: RunnerTurnStatus =
        parsed.state === 'released' ? 'ended' : parsed.state === 'unknown' ? 'unknown' : 'live'
      return { state, containerGone: false }
    } catch (e) {
      this.#log({ event: 'status_failed', turnId, error: safeError(e) })
      return { state: 'unreachable', containerGone: !this.#d.container.running }
    }
  }

  interrupt(turnId: string): Promise<void> {
    return this.#action(turnId, 'interrupt')
  }

  stop(turnId: string): Promise<void> {
    return this.#action(turnId, 'stop')
  }

  /**
   * Warm-up (route 48): the container up, a fresh `/protocol` with a shared version, then `/health` ok on it.
   * `newerThan`: the generation the container had when the drain began. A Worker-only deploy rolls no container, so an
   * equal or older one is replaced here when it runs nothing (`/health` live 0); while it runs turns: `busy`.
   */
  async warm(newerThan: number | null = null): Promise<WarmResult> {
    let up: { gen: number; protocol: number | null }
    try {
      up = await this.#up()
      if (newerThan !== null && up.gen <= newerThan) {
        if (up.protocol === null) throw new RunnerStepError('no shared protocol version with the runner')
        const live = await this.#live()
        if (live > 0) return { ok: false, why: 'busy', detail: `${live} run(s) on the container from before the drain` }
        this.#ending = up.gen
        await this.#d.container.destroy()
        if (this.#d.container.running) return { ok: false, why: 'start', detail: 'the container from before the drain is still running' }
        await this.#reportExit(up.gen, 'replaced at warm-up')
        up = await this.#up()
      }
      // Asked again on this generation even when it was negotiated earlier: warm-up proves the container as it is now.
      this.#d.state.setProtocol(up.gen, undefined)
      up = { gen: up.gen, protocol: await this.#negotiate(up.gen, true) }
    } catch (e) {
      return { ok: false, why: 'start', detail: reasonOf(e) }
    }
    if (up.protocol === null) return { ok: false, why: 'protocol', detail: 'no shared protocol version' }
    try {
      const res = await this.#port().fetch('http://runner/health', { signal: this.#timeout(CALL_TIMEOUT_MS) })
      if (res.status !== 200) {
        await res.body?.cancel()
        return { ok: false, why: 'health', detail: `health answered ${res.status}` }
      }
      const health = Health.parse(await res.json())
      if (!health.ok) return { ok: false, why: 'health', detail: 'health not ok' }
      return { ok: true, gen: up.gen, protocol: up.protocol }
    } catch (e) {
      return { ok: false, why: 'health', detail: reasonOf(e) }
    }
  }

  /** The runner's live runs, from `/health`: that field alone, so a runner of another version can be asked too. */
  async #live(): Promise<number> {
    const res = await this.#port().fetch('http://runner/health', { signal: this.#timeout(CALL_TIMEOUT_MS) })
    if (res.status !== 200) {
      await res.body?.cancel()
      throw new RunnerStepError(`health answered ${res.status}`)
    }
    return z.object({ live: Health.shape.live }).parse(await res.json()).live
  }

  async #action(turnId: string, action: 'interrupt' | 'stop'): Promise<void> {
    // No container: nothing runs there to interrupt or stop.
    if (!this.#d.container.running) return
    const up = await this.#up()
    if (up.protocol === null) throw new RunnerStepError(`${action}: no shared protocol version with the runner`)
    const res = await this.#port().fetch(`http://runner/runs/${encodeURIComponent(turnId)}/${action}`, {
      method: 'POST',
      headers: { [PROTOCOL_HEADER]: String(up.protocol) },
      signal: this.#timeout(CALL_TIMEOUT_MS),
    })
    await res.body?.cancel()
    // 404: the runner doesn't know the run (it ended): nothing left to do.
    if (res.status !== 202 && res.status !== 404) throw new RunnerStepError(`${action}: the runner answered ${res.status}`)
  }

  /**
   * A new chat's spare session (`SESSION_PRESTART`), with its prestart token and what its tool servers list under it
   * (`stamp`, prompt-copy.ts `toolStamp`; none when the copy can't say) and whose it is (`person`, for the root alone):
   * only on a container already running whose version is known and at `SPEED_VERSION` or later. Never starts a container
   * and never negotiates: a cold or unknown one is skipped. A root answer that doesn't read throws (the caller logs it).
   */
  async prestart(spare: SpareStart, token: string, stamp?: string, person?: string): Promise<PrestartAnswer> {
    if (!this.#d.container.running) return { skipped: 'not_running' }
    const protocol = this.#known(this.#d.state.gen())
    if (protocol === undefined || protocol === null || protocol < SPEED_VERSION) return { skipped: 'protocol' }
    const res = await this.#port().fetch('http://runner/spares', {
      method: 'POST',
      headers: { 'content-type': 'application/json', [PROTOCOL_HEADER]: String(protocol), [PRESTART_TOKEN_HEADER]: token, ...(stamp === undefined ? {} : { [PRESTART_STAMP_HEADER]: stamp }), ...(person === undefined ? {} : { [PERSON_HEADER]: person }) },
      body: JSON.stringify(startForPeer(spare, protocol).start),
      signal: this.#timeout(CALL_TIMEOUT_MS),
    })
    // A container from before `POST /spares` (at `SPEED_VERSION` all the same) has no such route: skipped, like an old one.
    if (res.status === 404) {
      await res.body?.cancel()
      return { skipped: 'no_route' }
    }
    const answer = SpareAnswer.safeParse(await res.json())
    if (!answer.success || (res.status === 202) !== 'started' in answer.data) throw new RunnerStepError(`prestart: the runner answered ${res.status}`)
    return answer.data
  }

  /**
   * The version negotiated with generation `gen`, or `undefined` when this Worker must ask. Below this Worker's newest,
   * an answer counts only if a Worker with the same newest version asked: a deploy leaves an active object on the old code
   * for up to 5 minutes, so the old code can start a container on the new image and keep the old version for it.
   * https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/ (read 2026-12-27)
   */
  #known(gen: number): number | null | undefined {
    const version = this.#d.state.protocol(gen)
    if (version === undefined || version === this.#newest) return version
    return this.#d.state.protocolMax(gen) === this.#newest && (version === null || this.#accepted.includes(version)) ? version : undefined
  }

  #port() {
    return this.#d.container.getTcpPort(RUNNER_PORT)
  }

  /** The container running with a negotiated version; one start at a time. */
  #up(): Promise<{ gen: number; protocol: number | null }> {
    return (this.#booting ??= withSpan('runner.boot', { 'inhouse.runner': this.#d.name }, span => this.#boot(span)).finally(() => (this.#booting = undefined)))
  }

  async #boot(span: Span): Promise<{ gen: number; protocol: number | null }> {
    const began = Date.now()
    const c = this.#d.container
    const s = this.#d.state
    if (c.running) {
      const gen = s.gen()
      if (!this.#monitoring) {
        // A restarted object: the container (and its intercepts) carried on; the timeout and the monitor didn't.
        await c.setInactivityTimeout(INACTIVITY_MS)
        this.#watch(gen)
      }
      const known = this.#known(gen)
      return { gen, protocol: known === undefined ? await this.#negotiate(gen) : known }
    }
    // The last container exited while this object wasn't watching it (evicted, or restarted): report that first.
    if (s.gen() > 0) await this.#reportExit(s.gen(), AWAY)
    const gen = s.gen() + 1
    s.setGen(gen)
    this.#peerAccepted = undefined
    const props: EgressProps = { runner: this.#d.name, containerGen: gen }
    await c.interceptOutboundHttp(EGRESS_HOST, this.#d.bindings.egress(props))
    await c.interceptOutboundHttps('*', this.#d.bindings.web(props))
    await c.interceptAllOutboundHttp(this.#d.bindings.deny(props))
    c.start({
      enableInternet: false,
      env: { EGRESS_URL: `http://${EGRESS_HOST}`, PORT: String(RUNNER_PORT), PROXY_PORT: String(PROXY_PORT), ...runnerSwitchEnv() },
    })
    await c.setInactivityTimeout(INACTIVITY_MS)
    const started = Date.now()
    this.#watch(gen)
    this.#log({ event: 'container_started', gen })
    const protocol = await this.#negotiate(gen)
    // A cold start's split: until the container was started, then until its server answered `/protocol`.
    setAttrs(span, { 'inhouse.t.start_ms': started - began, 'inhouse.t.protocol_ms': Date.now() - started })
    if (protocol !== null && protocol >= SPEED_VERSION) this.#bootMarks(protocol)
    return { gen, protocol }
  }

  /**
   * The entrypoint's own marks (`GET /boot`, v10 on) in a span of their own: the start never waits for them, and a
   * runner that can't answer costs the turn nothing (the miss is logged and marked on that span).
   */
  #bootMarks(protocol: number): void {
    void withSpan('runner.boot_marks', { 'inhouse.runner': this.#d.name }, async span => {
      const res = await this.#port().fetch('http://runner/boot', {
        headers: { [PROTOCOL_HEADER]: String(protocol) },
        signal: this.#timeout(CALL_TIMEOUT_MS),
      })
      if (res.status !== 200) {
        await res.body?.cancel()
        throw new RunnerStepError(`boot marks: the runner answered ${res.status}`)
      }
      const m = BootMarks.parse(await res.json())
      setAttrs(span, {
        'inhouse.t.ca_wait_ms': m.ca_wait_ms ?? undefined,
        'inhouse.t.node_start_ms': m.node_start_ms ?? undefined,
        'inhouse.t.listen_ms': m.listen_ms ?? undefined,
      })
    }).catch((e: unknown) => this.#log({ event: 'boot_marks_failed', error: safeError(e) }))
  }

  /**
   * `GET /protocol` until it answers (a new container takes a moment), within one deadline over the whole start;
   * `once`: a single try (warm-up). Stores and returns the shared version.
   */
  async #negotiate(gen: number, once = false): Promise<number | null> {
    const deadline = this.#timeout(BOOT_TIMEOUT_MS)
    let last: unknown = 'no answer'
    for (;;) {
      if (deadline.aborted) throw new RunnerStepError(`no /protocol answer within ${BOOT_TIMEOUT_MS} ms: ${reasonOf(last)}`)
      if (!this.#d.container.running) throw new RunnerStepError('the container stopped before it answered /protocol')
      try {
        const res = await this.#port().fetch('http://runner/protocol', { signal: AbortSignal.any([deadline, this.#timeout(CALL_TIMEOUT_MS)]) })
        if (res.status === 200) {
          const info = ProtocolInfo.parse(await res.json())
          const version = negotiateVersion(info, this.#accepted)
          this.#peerAccepted = info.accepted
          this.#d.state.setProtocol(gen, version, this.#newest)
          if (version === null) this.#log({ event: 'protocol_mismatch', gen })
          return version
        }
        await res.body?.cancel()
        last = `protocol answered ${res.status}`
      } catch (e) {
        last = e
      }
      if (once) throw new RunnerStepError(`no /protocol answer: ${reasonOf(last)}`)
      if (!deadline.aborted) await this.#wait(BOOT_POLL_MS)
    }
  }

  /** Watches the container of generation `gen`; its exit (either way the promise settles) is reported once per generation. */
  #watch(gen: number) {
    this.#monitoring = true
    const exited = (how: unknown) => {
      if (this.#d.state.gen() === gen) this.#monitoring = false
      void this.#reportExit(gen, how)
    }
    this.#d.container.monitor().then(() => exited('exit 0'), exited)
  }

  /**
   * Pulls the pending keep-warm alarm forward to `REWARM_MS` from now. Only an alarm already pending is moved: none means
   * the setting isn't `always`, and the alarm itself decides everything else (a drain, the setting, the start).
   */
  async #rewarmSoon(gen: number): Promise<void> {
    try {
      const now = this.#now()
      // A time ahead of now is a clock that stepped back: it counts as old, never as a wait until the clock catches up.
      const recent = this.#d.state.rewarms().filter(at => at <= now && now - at < REWARM_WINDOW_MS)
      const pending = await this.#d.alarm.get()
      // Every way out says why: an early alarm that didn't come must be told from code that never ran (an object still on
      // the Worker version from before a release logs neither line).
      const skip = pending === null ? 'no_alarm' : pending <= now + REWARM_MS ? 'alarm_due' : recent.length >= REWARM_MAX ? 'cap' : null
      if (skip !== null) return this.#log({ event: 'rewarm_skipped', gen, why: skip })
      this.#d.state.setRewarms([...recent, now])
      await this.#d.alarm.set(now + REWARM_MS)
      this.#log({ event: 'rewarm_soon', gen })
    } catch (e) {
      // The 5-minute alarm still stands.
      this.#log({ event: 'rewarm_soon_failed', gen, error: safeError(e) })
    }
  }

  async #reportExit(gen: number, how: unknown) {
    const s = this.#d.state
    if (s.exitReported() >= gen) return
    s.setExitReported(gen)
    // Read before it's cleared: a generation that answered /protocol came up (a version, or null for no shared one).
    const cameUp = s.protocol(gen) !== undefined
    if (s.gen() === gen) s.setProtocol(gen, undefined)
    const why = reasonOf(how)
    this.#log({ event: 'container_exited', gen, cameUp, how: why })
    // An end of our own (`#ending`, or one reported in words) and a clean exit bring nothing back early: only a stop by the
    // platform or a crash of the process does. An exit nobody watched is found by the start that replaces it.
    if (this.#d.name === KEEP_WARM_RUNNER) {
      const skip = how === AWAY ? 'away' : this.#ending === gen || (typeof how === 'string' && how !== 'exit 0') ? 'own_end' : how === 'exit 0' ? 'clean_exit' : !cameUp ? 'never_up' : null
      if (skip === null) await this.#rewarmSoon(gen)
      else this.#log({ event: 'rewarm_skipped', gen, why: skip })
    }
    // The exit and its report in a span: the runner, the generation and the exit reason (anything but a clean exit fails).
    await withSpan('runner.exit', { 'inhouse.runner': this.#d.name, 'inhouse.gen': gen, 'inhouse.came_up': cameUp }, async span => {
      markOutcome(span, why, why !== 'exit 0')
      try {
        await this.#d.exited(this.#d.name, gen, cameUp)
      } catch (e) {
        // The BrandAgent's turn-watch still finds the turns (status: unreachable with the container gone).
        this.#log({ event: 'container_exit_report_failed', gen, error: safeError(e) })
      }
    })
  }
}

/** RunnerState over the object's SQLite (one small key-value table). */
export function sqlRunnerState(sql: SqlStorage): RunnerState {
  sql.exec('CREATE TABLE IF NOT EXISTS runner_state (key TEXT PRIMARY KEY, value INTEGER)')
  const get = (key: string): number | null | undefined => {
    const row = sql.exec<{ value: number | null }>('SELECT value FROM runner_state WHERE key = ?', key).toArray()[0]
    return row === undefined ? undefined : row.value
  }
  const set = (key: string, value: number | null) =>
    sql.exec('INSERT INTO runner_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value)
  const del = (key: string) => sql.exec('DELETE FROM runner_state WHERE key = ?', key)
  return {
    gen: () => get('gen') ?? 0,
    setGen: gen => set('gen', gen),
    protocol: gen => get(`protocol:${gen}`),
    protocolMax: gen => get(`protocol_max:${gen}`) ?? undefined,
    setProtocol: (gen, version, workerMax) => {
      // Only the current generation's answer is kept.
      sql.exec("DELETE FROM runner_state WHERE (key LIKE 'protocol:%' OR key LIKE 'protocol_max:%') AND key NOT IN (?, ?)", `protocol:${gen}`, `protocol_max:${gen}`)
      if (version === undefined) {
        del(`protocol:${gen}`)
        del(`protocol_max:${gen}`)
      } else {
        set(`protocol:${gen}`, version)
        if (workerMax === undefined) del(`protocol_max:${gen}`)
        else set(`protocol_max:${gen}`, workerMax)
      }
    },
    exitReported: () => get('exit_reported') ?? 0,
    setExitReported: gen => set('exit_reported', gen),
    rewarms: () => sql.exec<{ value: number }>("SELECT value FROM runner_state WHERE key LIKE 'rewarm:%' AND value IS NOT NULL ORDER BY value").toArray().map(r => r.value),
    setRewarms: at => {
      sql.exec("DELETE FROM runner_state WHERE key LIKE 'rewarm:%'")
      at.forEach((ms, i) => set(`rewarm:${i}`, ms))
    },
  }
}
