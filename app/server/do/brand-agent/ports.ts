// The BrandAgent's ports (p3-design section 12): what it calls out to (the runner pool, the usage ledger, the file
// ledger), each built in compose.ts by its owner, and the RPC surface other parts of the Worker call it through
// (`BrandAgentRpc`: the egress, the API handlers, the Runner objects, the health signals). W1's first PR defines them
// with a fake of each under testing/; W2, W3 and W4 fill the real pool, files and usage ports. Every amount is in
// micro-USD, every time in epoch ms.
import type { ScriptReads } from './script-reads.ts'
import type { AdmitRefusal, Admitted, StoredScriptRun } from './invocations.ts'
import type { HubAccountFacts } from '../../outbox/facts.ts'
import type { HubWriteTools } from './write-tools.ts'
import type { CheckBackAnswer, CheckBackAsk } from './check-back.ts'
import type { CleanCardFacts } from '../../outbox/detail.ts'
import type { KeptQuote, QuoteKey, SpendQuote } from '../../outbox/spend.ts'
import type { CardFactsAsk } from '../../outbox/detail.ts'
import type { AuditEntry, OutputFormat, OwnLimit, PushAck, RunEvent, RunStart } from '../../../shared/protocol/index.ts'
import type { LiveAck, LiveBatch } from '../../../shared/protocol/index.ts'
import type { SpareAnswer, SpareStart } from '../../../shared/protocol/spare.ts'
import type { AgentErrorCode, ErrorReason } from '../../../shared/contract/common.ts'
import type { ProposedRule, RoutineCard } from '../../../shared/contract/chat.ts'
import type { Trace } from '../../../shared/contract/trace.ts'
import type { ActiveRun, FilesMarked, ModelCallTiming, PauseState, PlaceQueuedWhy, PlaceTry, SendTurnInput, SendTurnResult, TurnFile } from '../../../shared/contract/runs.ts'
import type { ChosenFile } from '../../files-io/store.ts'
import type { CallImages, MadeImage } from '../../../shared/contract/images.ts'
import type { Effort } from '../../../shared/contract/common.ts'
import type { SignalResult } from '../../ops/signals/types.ts'
import type { EgressRoute, RunGrant, TokenRefusal } from './tokens.ts'
import type { DueTask, Scheduler, TaskContext } from './scheduler.ts'
import type { InputRate, PriceModifiers } from '../../model/pricing.ts'

/** A refusal the API answers with its code and reason (P2's error body). */
export type Refusal = { refused: { code: AgentErrorCode; reason?: ErrorReason } }

// ---------- the runner pool (W2, p3-design section 7) ----------

/** The answer of one runner's `GET /runs/:id`, or `unreachable` when the runner didn't answer. */
export type RunnerTurnStatus = 'live' | 'ended' | 'unknown' | 'unreachable'

/**
 * What the pool calls back on the BrandAgent (W2 fit point 3). The pool's queue rows never hold a run token.
 * - `retryPlacement(turnId)`: a queued turn may try again: the BrandAgent revokes that attempt's token, mints a new one
 *   and calls `place` again.
 * - `placementExpired(turnId)`: the turn waited 60 s in the placement queue: the BrandAgent fails it `pool_full`.
 */
export interface PlacementHooks {
  retryPlacement(turnId: string): void | Promise<void>
  placementExpired(turnId: string): void | Promise<void>
}

/** The BrandAgent's parts the pool runs on (W2 fit point 1): its SQLite (`pool_*`, live counts from `turns`), scheduler and clock. */
export interface BrandAgentParts {
  sql: SqlStorage
  scheduler: Scheduler
  now: () => number
  hooks: PlacementHooks
}

/** The pool's health signals (section 7): `pool_protocol`, `pool_restarts`, `pool_shortfall`. Counts only. */
export interface PoolHealth {
  protocol: SignalResult
  restarts: SignalResult
  shortfall: SignalResult
}

/** A spare's answer: the root's own (`SpareAnswer`), or why it wasn't made (no runner up, its container not running, below `SPEED_VERSION`, or a container from before the route). */
export type PrestartAnswer = SpareAnswer | { skipped: 'no_runner' | 'not_running' | 'protocol' | 'no_route' }

/** What one placement asked of the runners (`RunnerPoolPort.takePlacement`). */
export interface PlacementNote {
  tries: PlaceTry[]
  queuedWhy?: PlaceQueuedWhy
}

export interface RunnerPoolPort {
  /**
   * Place a turn (`rs.runId` is the turn id) on a runner. `admitted`: the runner's name; `queued`: in the placement
   * queue (the turn stays `starting`, inside its 3-minute deadline, until a hook calls back); a definite refusal;
   * `ambiguous`: the request may have reached the runner named (never try another). `rejected`: the runner refused the
   * RunStart itself with a typed 4xx (400, 413): the BrandAgent fails the turn `protocol` (no other runner would take it).
   * `gen` is the turn's generation at the claim, so an answer for an older attempt can be told apart.
   */
  place(rs: RunStart, gen: number): Promise<
    | { admitted: string } | { queued: true } | { refused: 'pool_full' | 'files' | 'draining' } | { refused: 'rejected'; status: number }
    | { ambiguous: string }
  >
  /**
   * What the turn's last placement asked of the runners, once: each runner tried with its answer and time, and why it
   * queued the turn when it did. For the turn's timing record only; absent on a pool that keeps none.
   */
  takePlacement?(turnId: string): PlacementNote | undefined
  /**
   * A new chat's spare session (`SESSION_PRESTART`, prestart.ts) on a runner already up: never wakes one, never queues.
   * `person`: whose it is (their member id), so the runner shares its waiting places fairly. Absent where no pool runs one.
   */
  prestart?(spare: SpareStart, token: string, stamp: string | undefined, person: string): Promise<PrestartAnswer>
  interrupt(runner: string, turnId: string): Promise<void>
  stop(runner: string, turnId: string): Promise<void>
  /** `containerGone`: the runner's container generation is gone or not running (design 1.3's second condition). */
  status(runner: string, turnId: string): Promise<{ state: RunnerTurnStatus; containerGone: boolean }>
  /** The turn released its runner (the next placement may use the slot). */
  turnEnded(runner: string, turnId: string): void
  health(): PoolHealth
  /**
   * Route 46 (W2 fit point 4): writes `draining_since_ms` and `draining_until_ms` in `flags` synchronously. The flags
   * can outlive the drain's expiry, so a reader (the pool, the BrandAgent's admission) counts a drain only while
   * `draining_until_ms > now`, never from the flag being present.
   */
  drain(nowMs: number): DrainState
  /** Route 47. */
  drainState(): DrainState
  /** The test build's undrain (`DELETE /api/ops/drain`, gated): clears a drain at once, as a passed warm-up would. */
  undrain(): DrainState
  /** Route 48: start runners, check them, clear the drain. */
  warmup(): Promise<{ ok: true } | Refusal>
  /** A container exited: the turn ids the BrandAgent fences, or null when this generation was already reported. */
  containerExited(runner: string, gen: number, cameUp: boolean): string[] | null
  /** A keep-warm says this container is up (no admission did): the pool's row for it follows. */
  containerUp(runner: string, gen: number, protocol: number): void
  /** The `pool-retry` task's work (its handler only gets `ctx.ports.pool`): try the placement queue again. */
  retryQueue(running?: Pick<DueTask, 'gen'>): Promise<void>
  /** Takes a turn out of the placement queue (the BrandAgent cancelled it); nothing when it isn't queued. */
  dequeue(turnId: string): void
  /** Empties the placement queue and returns the turn ids it held, in queue order (pause fails them `paused`, 4.11). */
  clearQueue(): string[]
}

// ---------- the usage ledger (W4, p3-design section 9) ----------

export interface ReserveInput {
  turnId: string
  runId: string
  chatId: string
  memberId: string
  /** The turn model's API id (its per-turn ceiling). */
  model: string
  nowMs: number
  /** The brand's `g:tz` as the start already read it; absent, the ledger reads it. */
  timeZone?: string
  /** An already opened job to charge alongside this turn's calendar month. */
  jobId?: string
}

export interface OpenJobInput { jobId: string; rootTurnId: string; nowMs: number }

// W0-A failure-code seam: the ledger and admission ports speak N3's code even before the shared event schema does.
export type JobBudgetRefusal = 'job_budget'
export type UsageExtendRefusal = 'cap_reached' | 'no_limit' | 'turn_budget' | 'held' | JobBudgetRefusal

/** A turn's cost by the model each of its calls ran on, in micro-USD: only models that cost something, summing to the turn's. */
export type ModelMicro = Record<string, number>

export interface UsageLedgerPort {
  /** Snapshot the job budget and charge its root turn once. */
  openJob(input: OpenJobInput): Promise<void>
  /** Fence new holds. Existing holds still settle or release. */
  closeJob(jobId: string): Promise<void>
  /**
   * The turn's start hold, idempotent by turn id: the turn's hold now, and the room it leaves (what `headroom` would
   * answer next, read in the same transaction), so the turn's first model call needs no read of its own.
   */
  reserve(t: ReserveInput): Promise<{ reservedMicro: number; roomMicro: number } | { refused: 'cap_reached' | 'no_limit' | 'budget_busy' | JobBudgetRefusal }>
  /** Raise the turn's hold before admitting a call, idempotent by `(turnId, callId)`; every answer carries the hold after it. */
  extend(turnId: string, callId: string, needMicro: number): Promise<({ ok: true } | { refused: UsageExtendRefusal }) & { ledgerHold: number }>
  /**
   * The largest need `extend` would grant this turn now, read only: what's left under the cap after every turn's
   * hold, the model's ceiling and the job's budget, rounded down to the extend unit. 0 for a final turn; may be negative.
   */
  headroom(turnId: string): Promise<number>
  /** Record a call's actual cost and set the turn's hold to `holdMicro`; a no-op once the turn is final. */
  close(turnId: string, callId: string, actualMicro: number, holdMicro: number): Promise<{ ledgerHold: number }>
  /**
   * Final, from the tally only (design 9); the runner's own cost estimate is logged beside it, never added.
   * `byModel` splits `micro` by model; null leaves all of it under the turn's own model.
   */
  settle(turnId: string, micro: number, nowMs: number, runnerCostMicro?: number | null, byModel?: ModelMicro | null): Promise<void>
  release(turnId: string, nowMs: number): Promise<void>
}

// ---------- the file ledger (W3, p3-design 8.5) ----------

/** A chat file row (D1 `chat_files`, W3's `0120`). */
export interface ChatFile {
  id: string
  chatId: string
  kind: 'input' | 'output'
  path: string
  name: string
  contentType: string
  bytes: number
  sha256: string
  turnId: string | null
  /** A deck's preview pages, 0 when the runner made none; absent until it says (`file_preview`). */
  previewPages?: number
  /** A workbook's sheets or a PDF's pages; absent when the runner couldn't tell. */
  parts?: number
  /** A picture an image model made: its call, place, model and size. */
  image?: MadeImage
  /** Any other picture's size, once the agent chose it as a result. */
  pixels?: TurnFile['pixels']
  /** What the agent chose of it: a result's place, or 0 for a draft. Absent: nothing. */
  pick?: number
}

export interface FileLedgerPort {
  /** Flip the turn's pending output at `path` with this hash to saved (superseding the older saved row), idempotent. */
  confirm(chatId: string, turnId: string, path: string, sha256: string, nowMs: number, parts?: number): Promise<ChatFile | null>
  /** The runner's word on its saved deck's preview (pages, or null for none), idempotent: the deck, or null. */
  previewed(chatId: string, turnId: string, path: string, sha256: string, pages: number | null): Promise<ChatFile | null>
  /**
   * The stored `input` rows of this chat for these ids, in the order asked, or the ids that aren't one. Route 29 builds
   * a turn's attachments (paths and names) from these rows, never from the names the client sent.
   */
  inputsOf(chatId: string, fileIds: readonly string[]): Promise<{ ok: true; files: ChatFile[] } | { missing: string[] }>
  /** Whether the chat holds a saved file or an output still waiting for its confirm: false, and the run's file list is empty. */
  holdsAny(chatId: string): Promise<boolean>
  /** Saves the turn's files named here that are still pending and makes them all its results, in this order, its other made pictures drafts: one write, all or nothing. Answers `chosenOf`. */
  choose(chatId: string, turnId: string, results: readonly ChosenFile[], nowMs: number): Promise<{ results: ChatFile[]; drafts: string[] }>
  /** Which of the turn's pictures are its results, in order, and the ids of its drafts. Both empty: the agent chose nothing. */
  chosenOf(chatId: string, turnId: string): Promise<{ results: ChatFile[]; drafts: string[] }>
}

/** The ports compose.ts builds for one BrandAgent. */
export interface BrandAgentPorts {
  pool: RunnerPoolPort
  files: FileLedgerPort
  usage: UsageLedgerPort
}

// ---------- the BrandAgent's RPC surface ----------

/** An answer's results as the agent chose them, in order, and how many of its pictures are drafts. */
export type ImagesChosen = { results: Pick<ChatFile, 'id' | 'name'>[]; drafts: number }

/** A model call's worst case as the egress priced it before admission (8.2). */
export interface ModelCallWorst {
  /** The body's model (the turn's model or its side model). */
  model: string
  inputTokens: number
  maxTokens: number
  /** Price-affecting request values (cache TTL, search uses), as the egress read them. */
  modifiers: Readonly<Record<string, string | number | boolean>>
  micro: number
  /** A tool's own paid call (pictures): one that doesn't fit is refused to the tool, and the turn goes on. */
  tool?: true
}

/** A call's usage so far (cumulative per field, 8.3) and its price at the catalogue's rates. */
export interface ModelCallUsage {
  inputTokens: number
  outputTokens: number
  cacheWrite5mTokens: number
  cacheWrite1hTokens: number
  cacheReadTokens: number
  webSearches: number
  micro: number
  /**
   * Set only on the close of a call refused before any generation (the model service's own error, or a status that only
   * comes before one, whoever sent it: egress/http.ts `mapUpstreamError`): nothing is billed, so the usage is zero. The trace shows it as refused, not as a zero-token step.
   */
  refused?: true
}

/** `granted`: send the upstream call after one confirming renew; `refused`: answer 400; `busy`: answer 503 for this call. */
export type AdmitAnswer = { granted: true } | { refused: 'cap_reached' | 'no_limit' | 'turn_budget' | 'budget_busy' | JobBudgetRefusal } | { busy: true }
/** `gone`: the row was already closed (lease or unconfirmed grant): abort the upstream call. */
export type LeaseAnswer = { ok: true } | { gone: true }

/**
 * Whose runs a read covers: always one principal's own (a person's, the smoke member's, or the routine principal's for a
 * routine run). There is no every-chat scope: no reader sees another person's run, an Admin included (one door).
 */
export type RunScope = { owner: string }

/** Who asks, as an API handler passes it on (a person or the smoke member). */
export interface Actor {
  kind: 'person' | 'service'
  memberId: string
}

/** A turn as route 29 resolved it (p3-design 4.9) before handing it to the BrandAgent. */
export interface SubmitTurn {
  chatId: string
  input: SendTurnInput
  by: Actor
  /** The turn model's API id, its effort and the engine's background model. */
  model: string
  pickerId: string
  effort: Effort
  sideModel: string
  maxTurns: number
  /**
   * The hosts WebFetch may reach. Route 29 always sends a list (empty: none, P8a S); null comes only from a turn or a
   * routine slot stored before P8a and is sent to the runner as `[]`, no host (run-start.ts).
   */
  webFetchDomains: string[] | null
  /**
   * Whether an Admin has reading web pages on (v9): false only tells the prompt's web line why the list is empty; it
   * never widens the list. Absent (a routine slot or job stored before v9) reads as on.
   */
  webFetchOn?: boolean
  /**
   * S-29, route 29's turn only (`resolveTurnSettings`): true in list mode with reading on, so the turn may read the exact
   * links its person typed in this message once each. The BrandAgent picks them from `input.text` itself (typed-links.ts)
   * and only on a person's own send (no `extra`); absent or false is none.
   */
  webFetchTyped?: boolean
  /** Web search (P8a S): on only when true; absent (a turn stored before P8a) is off. */
  webSearch?: boolean
  /**
   * The helpers' model (Stage 1, N6; route 29's `pickSubagentModel`). Present: the turn gets both helpers and its run
   * grant lets this model through. Absent (a routine's stored slot, a turn stored before M1-P): no helpers.
   */
  subagentModel?: string
  /**
   * The `/api` request that sent the turn (route 29's `X-Request-Id`), kept on the turn (`turns.request_id`) so its
   * egress calls, hub calls and outbox writes carry it. A resume carries its parked turn's. Absent (a routine, a job's
   * next step): the turn's own id is stored instead, so every turn has one.
   */
  requestId?: string
}

/** The due task a turn's end schedules (PR 5, ask B): `{ id, kind }`, a registered kind. */
export interface OnEnd { kind: string; id: string }

/**
 * A turn submitted from inside the object (`TaskContext.runs.submit`, PR 5 ask A): route 29's resolved turn plus the
 * run's structured-output format (into `RunStart.outputFormat`) and the task its end schedules. Never from route 29's
 * body: `BrandAgentRpc.submitTurn` drops both.
 */
export type InternalSubmit = SubmitTurn & { outputFormat?: OutputFormat; onEnd?: OnEnd }

/**
 * The payload of a turn's `onEnd` task, fixed in the step that stores the turn final. `outcome` names how it ended:
 * `done`, `failed`, `stopped`, `interrupted` or `cancelled`; `failure` is the failure code (or, for a cancelled turn,
 * why it was cancelled), else null; `structuredOutput` the terminal event's value, else null. `apiStatus`: the API error
 * status a failed turn's query ended on, as the runner recorded it (`sdk_end`); absent when it recorded none. `ownLimit`:
 * that status was our own gate's, at this limit; absent when the model service gave it.
 */
export interface TurnEndPayload {
  turnId: string
  runId: string
  chatId: string
  outcome: 'done' | 'failed' | 'stopped' | 'interrupted' | 'cancelled'
  failure: string | null
  structuredOutput: unknown
  apiStatus?: number
  ownLimit?: OwnLimit
  /**
   * On a `done` end only: how many of the connected apps' read tools it called had failed at their last answer, so what
   * they hold went unread. Absent when none had.
   */
  failedReads?: number
  /**
   * On a `done` end only: the actions the chat's turns asked for, or were answered with. One of them may be a card an
   * earlier run of the same routine left waiting, which holds no row in this chat. Absent when there were none.
   */
  askedActions?: string[]
}

// ---------- PR 6: the P6 seams (p6-design section 14, asks 3-5) and P8 C1's person data ----------

/** Who paused or resumed, and when; what a pause hook gets. */
export interface PauseEvent { by: Actor; atMs: number }

/**
 * A pause hook (P6 ask 3): `onPause` after the flag is set, `onResume` after it's cleared, each awaited in registration
 * order. A throw makes `pause()`/`resume()` throw with the flag change kept; a retried call runs every hook again.
 */
export interface PauseHook {
  onPause(e: PauseEvent): Promise<void>
  onResume(e: PauseEvent): Promise<void>
}

export type DeferDecision = 'allow' | 'deny'

/** The question a deferred tool call left (P6 ask 4): what `onDeferred` gets, the `deferred-hook` task's payload. */
export interface DeferredQuestion {
  /** P3's id for it (`q_` and the deferred turn id's random part): `resumeDeferred` names it. */
  questionId: string
  chatId: string
  /** The turn that deferred (its run ended there; the resume is a new turn). */
  turnId: string
  runId: string
  /** The chat's owner: a member id, or `m_system` for a routine's chat. */
  ownerId: string
  toolUseId: string
  toolName: string
  /** The deferred call's input as the runner sent it (at most 64 KiB, the protocol's cap). */
  input: unknown
}

/**
 * P6's `onDeferred` (ask 4), run by the `deferred-hook:<questionId>` task, never inline: `{ ok: true }` ends it; a
 * `retry` (or a throw) runs it again with the default backoff, and 10 failures quarantine it.
 */
/**
 * Why the hook asks for a retry, stored as `due_tasks.last_error`: a code, never text (P8a P-auth: no message or
 * content in a stored error). P6 adds codes here.
 */
export type DeferredRetryCode = 'unavailable' | 'not_ready'
export type OnDeferredHook = (q: DeferredQuestion, ctx: TaskContext) => Promise<{ ok: true } | { retry: DeferredRetryCode }>

/** `TaskContext.chats.status` (P4, B2): whether the chat waits on a question, and its live run. */
export interface ChatStatus { waiting: boolean; liveRunId: string | null }

/**
 * The BrandAgent's SQLite tables that hold a person's rows (P8 C1; the count keys, named exactly as the tables). Not
 * here: `flags` (`paused_by` keeps the pseudonymous id), `authority` (a removed member's id must outlive them: it
 * refuses their sends until the sweep confirms a re-invite), `pool_runners` and `pool_marks` (no person data).
 */
export const PERSON_DATA_TABLES = [
  'runs', 'turns', 'events', 'chat_state', 'run_tokens', 'model_calls', 'ledger_queue', 'pool_queue', 'due_tasks',
  'turn_effects', 'turn_trace', 'turn_rows', 'chat_deletion',
  // A person's jobs.
  'jobs',
  // An admitted script's stored set, by its turn (it may hold what the script read).
  'script_runs',
  // The copy of whether the hub lists a write tool for a member, and which of those only read (prompt-copy.ts).
  'prompt_copy',
] as const
export type PersonDataTable = (typeof PERSON_DATA_TABLES)[number]
/** `refused: invalid` for the system member (`m_system`): its rows are every routine's, never one person's. */
export type PersonDataAnswer = { counts: Record<PersonDataTable, number> } | { busy: true } | Refusal

/** Route 47's answer: what's still running, and until when a drain holds. */
export interface DrainState {
  live: number
  starting: number
  ending: number
  queued: number
  drainingUntilMs: number | null
}

/** The run signals (W1, `ops/signals/runs.ts`): failures, stuck turns, damaged sessions, quarantined tasks. */
export interface RunsHealth {
  failures: SignalResult
  stuck: SignalResult
  damaged: SignalResult
  quarantined: SignalResult
}

/**
 * How a model call closed. `cut`: the stream ended early (priced at its admitted worst case). `capCut`: the call
 * was sent with `max_tokens` clamped to the room left under the cap and the model stopped at it, so the cap cut the
 * answer; the turn keeps that for its end's words. `clamped`: the call went out with its `max_tokens` clamped to
 * the room left under the cap, whether or not the model stopped at it; the turn tells the person once.
 */
export interface ModelCallEnd {
  usage: ModelCallUsage
  cut: boolean
  capCut?: true
  clamped?: true
  /** The call's checks before it was sent (numbers only), for the turn's timing record. */
  timing?: ModelCallTiming
  /**
   * A cut on the loose byte bound (`ADMIT_ONE_CALL`) after the stream told its real input: the worst case on that input.
   * The call is booked at the larger of it and its usage instead of its loose worst case.
   */
  cutWorst?: number
}

export interface BrandAgentRpc {
  /** The egress's events route (8.6): store a pushed batch; `gone` once the turn ended (410). */
  ingest(turnId: string, events: RunEvent[]): Promise<PushAck | { gone: true }>
  /** The egress's token check (8.1): the hash, never the token. */
  checkRunToken(tokenHash: string, route: EgressRoute): Promise<RunGrant | { refused: TokenRefusal }>
  /**
   * Counts one of the CLI's own `count_tokens` calls (they pass unpriced, 8.2): true while the turn had made fewer than
   * 50 before it, false from then on. A conditional, atomic counter on the turn's row (count-tokens.ts).
   */
  noteCountTokens(turnId: string): Promise<boolean>
  admitModelCall(turnId: string, callId: string, worst: ModelCallWorst): Promise<AdmitAnswer>
  /**
   * The caller stopped waiting for its admission: the call leaves the queue, so the turn's later calls aren't held behind
   * it. True when it was waiting for money, not for a slot or an answer.
   */
  giveUpModelCall(turnId: string, callId: string): Promise<boolean>
  /**
   * The most a lone call of the turn may hold now, asked before admission by a call whose worst case is
   * `worstMicro`: null when it fits as it is or isn't alone (it waits for its siblings at admission instead). The egress
   * clamps the call's `max_tokens` to fit; admission still decides on the clamped worst case.
   */
  modelRoom(turnId: string, worstMicro: number): Promise<number | null>
  /**
   * Confirms a grant (the first renew) and extends its 60 s lease with the running usage. Answered once the ledger holds
   * the call's money: a call granted `unheld` (it rides beside its extend) hears `gone` when that extend was refused.
   */
  renewModelCall(turnId: string, callId: string, usage: ModelCallUsage): Promise<LeaseAnswer>
  /** Closes the call's slot; `cut`: the stream ended early (priced at its admitted worst case). */
  releaseModelCall(turnId: string, callId: string, end: ModelCallEnd): Promise<LeaseAnswer>
  submitTurn(turn: SubmitTurn): Promise<SendTurnResult | Refusal>
  /** A fix's first turn (route 179): its text is the server's instruction, so it's never shown or kept as the person's words. */
  submitFix(turn: SubmitTurn): Promise<SendTurnResult | Refusal>
  /** Which of these chats the agent is at work in: a live run (a turn, or a job between two), or a check-back that is due. */
  busyChats(chatIds: string[]): Promise<string[]>
  /** The tools a turn called without one answer: a call of it failed, and none is known to have worked. By the SDK's names. */
  failedTools(turnId: string): Promise<string[]>
  interrupt(turnId: string, by: Actor): Promise<{ ok: true } | Refusal>
  stop(turnId: string, by: Actor): Promise<{ ok: true } | Refusal>
  pause(by: Actor): Promise<PauseState>
  resume(by: Actor): Promise<PauseState>
  getPause(): Promise<PauseState>
  resetSession(chatId: string, by: Actor): Promise<{ ok: true } | Refusal>
  /** The runs a caller may attach to, in its scope. */
  activeRuns(scope: RunScope): Promise<ActiveRun[]>
  /** A run's or a turn's trace; null when it isn't there or isn't in the scope. */
  /** Not `trace`: workerd keeps that name for the tail-worker handler, so an RPC call to it is refused. */
  getTrace(id: string, scope: RunScope): Promise<Trace | null>
  onMemberRemoved(memberId: string): Promise<void>
  /** A Runner's container exited: the pool names that runner's turns once per generation, and the BrandAgent fences them. */
  containerExited(runner: string, gen: number, cameUp: boolean): Promise<void>
  /** A Runner's keep-warm has its container up (`RunnerPoolPort.containerUp`). */
  containerUp(runner: string, gen: number, protocol: number): Promise<void>
  poolHealth(): Promise<PoolHealth>
  runsHealth(): Promise<RunsHealth>
  /** `drain`, `drainState` and `warmup` delegate to the pool (`RunnerPoolPort`). */
  drain(): Promise<DrainState>
  drainState(): Promise<DrainState>
  /** The test build's undrain (delegates to the pool). */
  undrain(): Promise<DrainState>
  warmup(): Promise<{ ok: true } | Refusal>
  /** The egress's audit route (8.7): the redacted `tool_calls` row, keyed `(turnId, n)`. */
  writeToolCall(turnId: string, n: number, entry: AuditEntry): Promise<void>
  /**
   * Schedules `{ id, kind, dueAtMs: dueAtMs ?? now }` (a past `dueAtMs` means now; `schedule()`, so any payload the task
   * had is dropped). Throws for an unregistered kind, or an id another kind's task holds.
   */
  poke(p: { kind: string; id: string; dueAtMs?: number }): Promise<void>
  /**
   * Clears one quarantined task (attempts 0, due now, its payload kept byte for byte); an ops action, logged. Throws for
   * an unregistered kind; a task of another kind is `not_found`.
   */
  revive(p: { kind: string; id: string }): Promise<'revived' | 'not_quarantined' | 'not_found'>
  /**
   * Answers the question a chat waits on (P6 ask 5): submits the resume turn, idempotent by `questionId`. `not_found`
   * when the chat doesn't wait on it, or is in the trash (its parked end task then fires `cancelled`/`deleted`). A
   * wait (paused, draining) is answered as refused and tried again by P3 itself.
   */
  resumeDeferred(chatId: string, decision: DeferDecision, questionId: string): Promise<SendTurnResult | Refusal>
  /** P8 C1: a person's rows in this object's SQLite, counted or deleted (`busy` while any of their turns is live or waiting). */
  personData(p: { personId: string; mode: 'count' | 'delete' }): Promise<PersonDataAnswer>

  // ---------- Stage 1 M2-D: the ask flow (N14; asks.ts, invocations.ts) ----------
  /** N14's admission: binds a write proposal to an unused call by the main agent in this live turn, and marks it used. */
  admitAction(turnId: string, tool: string, inputSha256: string): Promise<AdmitActionAnswer>
  /** An admitted code_run call's stored set, or null (invocations.ts). */
  scriptRun(turnId: string, toolUseId: string): Promise<StoredScriptRun | null>
  /**
   * Keeps an admitted code_run call's set once (the first write wins) and answers the set that
   * stands; null when the call isn't an admitted code_run invocation of the turn.
   */
  keepScriptRun(turnId: string, toolUseId: string, run: StoredScriptRun): Promise<StoredScriptRun | null>
  /**
   * Marks a code_run call the egress ran as a plain read (the brand can't propose) so it's never admitted and its turn
   * counts it as a read (invocations.ts `markScriptPlain`). True when an unused invocation matched.
   */
  markScriptPlain(turnId: string, inputSha256: string): Promise<boolean>
  /** A request made or found an action for this turn: its `ask` part (once) and the chat's `action.updated`. */
  askNoted(turnId: string, actionId: string): Promise<void>
  /** A routine the agent made or changed in this turn: its `routine` part, while the turn is open. */
  routineNoted(turnId: string, card: RoutineCard): Promise<void>
  /** A team rule the agent proposed in this turn: its `memory` part (once per proposal), while the turn is open. */
  ruleNoted(turnId: string, rule: ProposedRule): Promise<void>
  /** Whether the answer to this question of the turn's chat may still act: false once the person stopped its task, or the turn that takes it in. */
  answerStands(turnId: string, questionId: string): Promise<boolean>
  /**
   * A file the server saved for this turn (a connected tool's picture or video): confirmed and shown as the runner's
   * own saves are (its `file` event, the Library's change). False when the turn is no longer open.
   */
  emitTurnFile(turnId: string, path: string, sha256: string): Promise<boolean>
  /** How one call's pictures stand (server/images/make.ts), for the places the chat holds for them. Nothing once the turn is no longer open. */
  imagesNoted(turnId: string, images: CallImages): Promise<void>
  /** The agent's choice of this turn's results (server/images/choose.ts): stored whole and told to the open tabs whole, or refused with nothing changed once the turn was stopped. */
  chooseImages(turnId: string, results: readonly ChosenFile[]): Promise<ImagesChosen | { refused: 'stopped' }>
  /**
   * `check_back`: this turn asks for its chat to be opened again in `minutes`, to read a job's status (check-back.ts).
   * One waits per chat, three in a row at most, never from a routine's run or a long job's step. Throws on a time or
   * note outside the tool's own bounds.
   */
  checkBack(turnId: string, ask: CheckBackAsk): Promise<CheckBackAnswer>
  /**
   * Lists a route or a tool changed (after its 2xx or its success): the sockets' `changed` notice, the person lists to
   * `ownerId`'s sockets only (sockets.ts). Names outside `LIVE_LISTS` are dropped. `files`: the Library files it deleted or restored.
   */
  listsChanged(lists: readonly string[], ownerId: string | null, files?: FilesMarked): Promise<void>
  /** A waiter starts (at most 3 per turn, one per action, only while the turn is live). */
  beginAskWait(turnId: string, actionId: string): Promise<AskWaitAnswer>
  /** A waiter returned; `delivered` when it returned the action's final result inline. */
  endAskWait(actionId: string, delivered: boolean): Promise<void>
  /** Whether the turn is live and its person hasn't stopped it (asked before a change with no card is stored; the waiter's claim of `report = 'tool'` is made only then). */
  askTurnLive(turnId: string): Promise<boolean>
  /** An action changed outside the object (a route): its `action.updated` and its report, now. */
  actionChanged(actionId: string): Promise<void>
  /**
   * The hub's word on the write accounts (pause, label), read now through the object's ConnectGateway, with the hub's
   * connection date and Shopify store copied into D1 (hub-accounts.ts). Empty when the hub can't say (every write refused).
   */
  hubAccounts(): Promise<HubAccountFacts[]>
  /**
   * The confirmed write tools of the live, unpaused connections, by connection, read now through the
   * object's ConnectGateway (write-tools.ts). Empty when the hub can't say (every MCP write refused); `partial` when the
   * list is short of a connection the hub couldn't read now. A personal connection's only for `actingMemberId`, its owner
   * (routines/acting.ts); null lists none. `only`: that one connection's, so a call never waits on another.
   */
  writeTools(actingMemberId: string | null, only?: string): Promise<HubWriteTools>
  /**
   * Stage 1 M3 (card details, #488): what an approval card shows beside a write's ids, read now from the write store
   * through the object's ConnectGateway, its tokens captured for the leak check, cleaned (card-facts.ts). Null when the
   * store didn't answer. Display only.
   */
  cardFacts(req: CardFactsAsk): Promise<CleanCardFacts | null>
  /** Keeps how a script's reads went on its turn, which the turn's end task reads. `inputSha256`: the `code_run` call's. */
  noteFailedReads(turnId: string, inputSha256: string, reads: ScriptReads): Promise<void>
  /** Keeps a price quote a connected tool's read answered with, on the turn (quotes.ts). */
  keepQuote(turnId: string, quote: SpendQuote): Promise<void>
  /** The quote a call stands for, from this turn's own task and person only, marked used; null when there is none (quotes.ts). */
  takeQuote(turnId: string, key: QuoteKey): Promise<KeptQuote | null>
  /**
   * The live lane: a run's live frames, its token checked on the `events` route and the frames sent
   * to the sockets that follow the run live, in one call. Never stored. `scope`: a batch of another turn than the token's.
   */
  liveFrames(tokenHash: string, batch: LiveBatch): Promise<LiveAck | { refused: TokenRefusal | 'scope' }>
}

/** `admitAction`'s answer (invocations.ts). */
export type AdmitActionAnswer = Admitted | { refused: AdmitRefusal }
/** `beginAskWait`'s answer (asks.ts). */
/** `already_waiting`: another waiter holds this action's wait; it owns the report, so this one changes nothing. */
export type AskWaitAnswer = { wait: true; untilMs: number } | { wait: false; why: 'turn_not_live' | 'busy' | 'already_waiting' }

// ---------- the one check before a model call (`ADMIT_ONE_CALL`, admit-model.ts) ----------

/**
 * What the call asks: `check` (the token and the turn's switches only: the egress counts the call next), `bytes` (its
 * worst case on the loose byte bound: granted, or answered `count`, never a wait, a refusal or a fence on it) or
 * `counted` (its counted worst case: clamped to the room when `clamp` is set, then admitted as every call always was).
 */
export type ModelAdmitCall =
  | { kind: 'check' }
  | { kind: 'bytes'; worst: ModelCallWorst }
  | { kind: 'counted'; worst: ModelCallWorst; clamp: { rate: InputRate; modifiers: PriceModifiers } | null }

export interface ModelAdmitAsk {
  /** The run token's SHA-256, never the token. */
  tokenHash: string
  callId: string
  /** The API id the request names. */
  model: string
  /** Whether the request can search the web. */
  searches: boolean
  call: ModelAdmitCall
}

/**
 * `token`: the run token refused (401). `wrongModel`: not one of the turn's models (403). `searchOff`: the turn can't search
 * the web (400). `count`: count the call and ask again with its counted worst case. `granted`: admitted and confirmed (its
 * 60 s lease runs), with the worst case it holds (`maxTokens` clamped to the room, or as asked); `unheld` when its extend
 * is still out (it rides, gate.ts): the egress sends a renew beside its request and stops it when that answers `gone`.
 * `gone`: closed before it started. A refusal or `busy` as `AdmitAnswer`.
 */
export type ModelAdmitAnswer =
  | { token: TokenRefusal }
  | { wrongModel: true }
  | { searchOff: true }
  | { count: true; grant: RunGrant }
  | { granted: true; grant: RunGrant; worst: ModelCallWorst; unheld?: true }
  | { gone: true }
  | Exclude<AdmitAnswer, { granted: true }>

export interface ModelAdmitRpc {
  /** The one check before a model call: the token, the turn's switches as it started, the room and the admission, confirmed. */
  admitModel(ask: ModelAdmitAsk): Promise<ModelAdmitAnswer>
}
