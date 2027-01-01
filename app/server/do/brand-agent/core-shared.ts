// The turn engine's numbers, row types and small helpers (core.ts is the entry).
import type { ChatEvent, TurnTiming } from '../../../shared/contract/runs.ts'
import type { Actor, BrandAgentPorts, DeferDecision, OnEnd, Refusal, TurnEndPayload } from './ports.ts'
import type { AuditEntry, OutputFormat } from '../../../shared/protocol/index.ts'
import { answersCustomerDetails } from '../../../shared/packs/installed.ts'
import type { BrandSkillFile } from '../../../shared/protocol/brand-skills.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import type { Scheduler } from './scheduler.ts'
import type { EgressRoute, RunTokens } from './tokens.ts'
import { cheaperMode } from './cheaper-mode.ts'
import type { TurnOutcome } from './map-events.ts'
import type { SocketAuthority } from './authority.ts'
import type { SpanSink } from '../../trace/export.ts'
import type { LiveNotices } from './sockets.ts'
import type { ModelAsk } from './model-check.ts'
import type { TurnFacts } from '../../prompt/turn-context.ts'
import type { SavedNotes } from '../../mcp/tools/memory/notes.ts'
import type { TurnWeb } from '../../prompt/web.ts'
import type { JobSubmit } from './jobs/engine.ts'
import type { JobTurnSettings } from './jobs/types.ts'
import { SPEED_SWITCHES } from '../../speed-switches.ts'

/** A turn's ids as its spans carry them. */
export const turnAttrs = (t: TurnRow) => ({ 'inhouse.turn_id': t.turn_id, 'inhouse.run_id': t.run_id, 'inhouse.chat_id': t.chat_id, 'inhouse.request_id': t.request_id ?? undefined })

// ---------- numbers (p3-design 1.3, 4.3, 4.4, 4.6, 4.11) ----------
export const STARTING_DEADLINE_MS = 3 * 60_000
export const WATCH_EVERY_MS = 60_000
/** No push for this long on a live turn: ask the runner. */
export const PUSH_SILENT_MS = 90_000
/** A runner that says `live` but sends nothing for this long after the first silence: stop, fail `protocol`. */
export const PUSH_PROBLEM_MS = 5 * 60_000
/** Two `unknown` answers this far apart confirm a lost turn. */
export const CONFIRM_GAP_MS = 30_000
/** No progress event (heartbeats don't count) for this long: fence with `timeout` (CHOICE, Fable: above Bash's 10 min). */
export const INACTIVITY_MS = 12 * 60_000
/** The token's life bounds every turn. */
export const TURN_MAX_MS = 45 * 60_000
/** A fenced turn's flush grace. */
export const GRACE_MS = 60_000
/** An `ending` turn without `released` for this long: ask the runner. */
export const RELEASE_WAIT_MS = 90_000
export const BUDGET_RETRY_MS = 15_000
export const BUDGET_WAIT_MAX_MS = 2 * 60_000
export const MAX_REQUEUES = 2
/** Backlog bounds (CHOICE, 4.3): queued turns per chat, per member and per brand. */
export const QUEUE_MAX_CHAT = 10
export const QUEUE_MAX_MEMBER = 20
export const QUEUE_MAX_BRAND = 200
export const EFFECT_RETRY_MS = 30_000
/** Where the server's own file effects of a turn start counting (`emitTurnFile`): below every runner event's seq, which start at 0. */
export const SERVER_EFFECT_SEQ_FROM = -1_000_000_000
/** A resume refused for a wait (paused, draining) is tried again this often, never counted. */
export const RESUME_RETRY_MS = 60_000

/** P6's question id for a turn's deferral (one per turn: a deferred run stops there): `q_` and the turn id's random part. */
export const questionIdOf = (turnId: string): string => `q_${turnId.slice(2)}`
/** The turn that parked a question: `questionIdOf`'s inverse (turn ids are `t_` and the same random part). */
export const parkedTurnIdOf = (questionId: string): string => `t_${questionId.slice(2)}`
/** The resume turn's client key, so a second `resumeDeferred` for the question finds the first one's turn. */
export const resumeKeyOf = (questionId: string): string => `resume_${questionId}`

/**
 * What a `tool_calls` row measures and hashes of an audited call: its input, or nothing for a read that answers customer
 * details. That input is an email or an order's name, and a plain hash of it would tell anyone holding the row which
 * customer was looked up, long after Shopify asked for them to be erased.
 */
export const auditedInput = (entry: Pick<AuditEntry, 'toolName' | 'input'>): unknown => (answersCustomerDetails(entry.toolName) ? null : entry.input ?? null)

export const PRIORITY_ORDER = "CASE priority WHEN 'now' THEN 0 WHEN 'next' THEN 1 ELSE 2 END"
export const ACTIVE = "('starting', 'live', 'ending')"
/**
 * The routes a turn closes at its terminal event or a fence (`first`) and at `released` (`last`). With `AUDIT_BACKGROUND`
 * the runner sends a turn's last audit records after its end (a stop, a fence, a timeout) and before `released`, so the
 * audit route closes last. A write is never admitted after the end either way: admission needs a live, unfenced turn.
 */
export const turnRoutes = (auditBackground: boolean): { first: EgressRoute[]; last: EgressRoute[] } =>
  auditBackground ? { first: ['model', 'mcp', 'files'], last: ['store', 'events', 'audit'] } : { first: ['model', 'mcp', 'files', 'audit'], last: ['store', 'events'] }
export const FIRST_ROUTES: EgressRoute[] = turnRoutes(SPEED_SWITCHES.AUDIT_BACKGROUND).first
export const LAST_ROUTES: EgressRoute[] = turnRoutes(SPEED_SWITCHES.AUDIT_BACKGROUND).last

export type CancelWhy = Extract<ChatEvent, { type: 'turn.cancelled' }>['why']
export type TurnState = 'queued' | 'starting' | 'live' | 'ending' | 'ended' | 'cancelled'

export interface TurnRow {
  [k: string]: SqlStorageValue
  turn_id: string; run_id: string; chat_id: string; owner_id: string; ord: number; client_key: string; payload_hash: string
  gen: number; state: TurnState; priority: 'now' | 'next' | 'later'; text: string; quote: string | null
  attachments_json: string; model: string; picker_id: string; side_model: string; effort: string; max_turns: number
  web_fetch_json: string | null; web_fetch_on: string | null; refused_more: number; script_reads_json: string | null; cap_cut: number; cheaper_on: number; web_search: string | null; answer_position: 'starting' | 'queued'; runner: string | null; runner_last_seq: number
  session_id: string | null; last_push_ms: number | null; last_progress_ms: number | null
  starting_deadline_ms: number | null; placed: number; pool_queued: number; query_ran: number; reserved: number
  interrupt_asked: number; budget_wait_since_ms: number | null; requeues: number; fenced: number
  grace_until_ms: number | null; ending_since_ms: number | null; watch_json: string | null; saw_checkpoint: number; held_prompt: number
  mirror_error: number; deferred_json: string | null; start_json: string | null; settled: number; ledger_hold_micro: number
  start_hold_micro: number; ledger_fails: number; ledger_retry_at_ms: number | null; runner_cost_micro: number | null; parts_n: number
  steps_n: number; outcome: string | null; failure: string | null; cancel_why: string | null
  pos_from: number | null; pos_to: number | null; d1_flushed: number
  output_format_json: string | null; on_end_json: string | null; structured_output_json: string | null
  resume_json: string | null; abandoned: string | null; held_json: string | null; prompt_version: number | null; prompt_apps: string | null
  // Stage 1 M1-B (jobs/, schema.ts).
  job_id: string | null; job_n: number | null; cut_cause: string | null; person_stop: number; recovered: number; stopped_past: number; source: string | null
  // The helpers' model, null for a turn with no helpers.
  subagent_model: string | null
  // The typed links not read yet (JSON list), null for none.
  web_fetch_typed_json: string | null
  // The connections switched off for the message (JSON list, sorted), null for none.
  connections_off_json: string | null
  // The `/api` request that sent the turn, or the turn's own id; null on a turn stored before it (schema.ts).
  request_id: string | null
  // 0: the start asked for a title, 1: a usable one came; null: none asked, or a turn stored before it (schema.ts).
  titled: number | null
  // A question's or an action's resume: the job its asking turn was in (the parked turn's, the action's); null for none.
  asked_job_id: string | null
  // The price quotes its reads answered with (JSON list, quotes.ts), null for none.
  quotes_json: string | null
  // The saved notes the session holds after this turn (a hash, schema.ts), null for none.
  notes_stamp: string | null
  created_at_ms: number; claimed_at_ms: number | null; started_at_ms: number | null; ended_at_ms: number | null
}

export interface ChatStateRow {
  [k: string]: SqlStorageValue
  chat_id: string; owner_id: string; live_run_id: string | null; session_id: string | null; provider: string | null
  session: 'none' | 'resumable' | 'waiting' | 'damaged'; checkpoint_main_entries: number | null
  checkpoint_last_uuid: string | null; checkpoint_last_uuid_index: number | null; waiting_json: string | null
  notes_stamp: string | null
  // The session whose calls carry the tool list in `system` (schema.ts), null for none.
  tool_list_session: string | null
}

/** `chat_state.waiting_json`: the question the chat waits on and the turn that parked it. */
export interface Waiting { questionId: string; turnId: string; toolUseId: string; toolName: string; input: unknown }

/** When the person last ended the task of a turn whose question waits: kept beside the call it deferred (jobs/engine.ts `endTask`). */
const stoppedAtOf = (t: Pick<TurnRow, 'deferred_json'>): number | undefined =>
  t.deferred_json === null ? undefined : (JSON.parse(t.deferred_json) as { stoppedAtMs?: number }).stoppedAtMs
/**
 * The person ended the asking turn's task while their answer was on its way to it: since `before`, the turn as it was when
 * the answer got here, or since they gave it (`answeredAtMs`). An answer given after a Stop stands.
 */
export function stoppedSince(asking: TurnRow, before: TurnRow, answeredAtMs: number | undefined): boolean {
  const at = stoppedAtOf(asking)
  return at !== stoppedAtOf(before) || (at !== undefined && answeredAtMs !== undefined && answeredAtMs < at)
}

/** The resume turn's decision (`turns.resume_json`), for protocol v3's `RunStart.deferred` (R3, P6 ask 6). */
export interface Resume { questionId: string; decision: DeferDecision; toolUseId: string }

/** The watchdog's memory between two checks of one attempt (cleared by every push). */
export interface Watch { ambiguous?: true; stopped?: true; unknownAt?: number; unreachable?: number; silentSince?: number }

export interface CoreDeps {
  sql: SqlStorage
  /**
   * Langfuse export (trace/export.ts): each turn's spans once its money is settled, when its start hold landed
   * (trace-export.ts). Absent: the Worker holds no key, so nothing is read or built.
   */
  traceSink?: SpanSink
  /** A turn's money was just settled (index.ts: the spending alert). Never throws; the ledger queue doesn't wait on it. */
  onSettled?(): void
  scheduler: Scheduler
  tokens: RunTokens
  ports: BrandAgentPorts
  now: () => number
  /**
   * The system prompt every run carries (the orchestrator's `app/server/prompt/`): fixed, or built when each turn starts
   * (P5: the connected apps and listed channels), with the version it sent and the apps it named (prompt/connected.ts
   * TurnPrompt), which the turn's row keeps as `prompt_version` and `prompt_apps` (JSON). The builder never throws; it logs a failed read and sends the static v2.
   */
  // `actions`, when the builder gives it, is whether its prompt says the agent can act (an operation is
  // enabled); the start's `actions` flag then comes from it, not from `actionsOn`, so the words and the tools agree.
  // Prompt v9: `web` is the turn's own web reach (its stored WebFetch list and web search switch), for the web line.
  // `toolStamp`: what the turn's tool servers list, hashed from the same copy (`RunStart.toolStamp`); the run's
  // `connectionsOff` is part of it.
  systemPrompt: string | ((turnId: string, web?: TurnWeb, run?: { ownerId: string; chatId: string; connectionsOff?: readonly string[] }) => Promise<{ text: string; version: number; apps?: readonly string[] | null; actions?: boolean; toolStamp?: string }>)
  /**
   * Prompt v9: the brand's time zone and the turn owner's role, for the time line at the end of the turn's prompt
   * (server/prompt/turn-context.ts). Absent (tests), or a read that throws (logged): the UTC-only time line instead, so a
   * turn's prompt still ends with a line from Inhouse.
   */
  turnFacts?: (ownerId: string, chatId: string) => Promise<TurnFacts>
  /**
   * The saved facts the turn's owner may read in this chat, for the notes its message carries
   * (server/mcp/tools/memory/notes.ts). Absent (tests), or a read that throws (logged): no notes, and the agent searches.
   */
  savedNotes?: (ownerId: string, chatId: string) => Promise<SavedNotes>
  /** D1, for the redacted `tool_calls` rows (8.7). */
  db: D1Database
  /** A new session id (a UUID); tests pass literal ones. */
  newSessionId?: () => string
  /**
   * Whether the turn's mode (its picker id) is still on, with a model we can price, in the brand's settings, read when the
   * turn starts (it may have waited in the queue since route 29 resolved it). Throws when the settings can't be read.
   */
  modelUsable: (asks: readonly ModelAsk[]) => Promise<boolean[]>
  /**
   * What a new turn in this chat runs on by default (the brand's Default model; a routine's run chat, what its routine runs
   * on), for a turn stored on a mode that is gone. Refused: no model is usable. Throws when the settings can't be read.
   */
  defaultSettings: (chatId: string) => Promise<JobTurnSettings | { refused: unknown }>
  /**
   * The brand's web search switch read again when the turn starts (`ADMIT_ONE_CALL`: the egress then keeps the turn's
   * own switches, so a switch turned off while the turn waited applies here). Absent (tests): the turn keeps what it
   * was sent with. Throws when the settings can't be read.
   */
  webSearchOn?: () => Promise<boolean>
  /**
   * The brand's own skills (P6a brand skills) the turn's owner uses, read fresh for each placement so an attempt carries
   * what the brand has then: the team's and the owner's own private ones, the team's only for a run with no
   * person (`m_system`). Never stored on the turn: at their cap they're too big for a row. Throws when D1 can't answer.
   */
  brandSkills: (ownerId: string, chatId: string) => Promise<BrandSkillFile[]>
  /** The seed tasks the registry declares (`registrySeeds(taskHandlers)`), ensured by `ensureSeeds()` (PR 5, ask D). */
  taskSeeds: readonly { id: string; kind: string }[]
  /** Every stored chat event, for the sockets. */
  onEvent?: (e: { runId: string; seq: number; atMs: number; chatId: string; event: ChatEvent }) => void
  /** The sockets' side of authority (4.10, sockets.ts); absent where no socket can exist. */
  sockets?: SocketAuthority
  /** The sockets' live notices (sockets.ts `SocketHub`): lists changed, a run started. Absent where no socket can exist. */
  live?: LiveNotices
  /**
   * Whether the chat is in the trash in D1 (`deleted_at_ms` set) or not there at all: an internal submit into a
   * person's chat and every resume read it, since only route 29 reads D1. Throws when D1 can't answer.
   */
  chatGone: (chatId: string) => Promise<boolean>
  /**
   * Whether this is the eval build, which keeps each tool call's capped input for the owner's trace (server/eval-trace/,
   * p3-eval-observability rev 2 rec 5). Default: the compile-time `__INHOUSE_EVAL_BUILD__` (false in every other build,
   * where `@eval-trace` keeps nothing anyway); tests pass it.
   */
  evalTrace?: boolean
  /** The Worker's own secret values (trace/export.ts `knownSecrets`): scrubbed out of a failed tool's text when it is stored and when it is read. */
  knownSecrets?: readonly string[]
  /**
   * Whether any write operation is enabled for the brand, read when each turn starts; the start
   * then carries `actions: true` (the runner's `actions` MCP server). Absent or throwing: off.
   */
  actionsOn?: () => Promise<boolean>
  /** Whether a call by this name is a connected tool that only reads and asks first (prompt-copy.ts). Absent, or not known: its step keeps the words it has. */
  asksToRead?: (tool: string) => boolean
  /**
   * Told when a turn starts (each placement attempt), so the object can sync the connections' copy
   * beside it. Synchronous: it must start its work in the background and never hold the start up or throw.
   */
  onTurnStart?: () => void
}

export const refuse = (code: Refusal['refused']['code'], reason?: Refusal['refused']['reason']): Refusal =>
  ({ refused: reason === undefined ? { code } : { code, reason } })

/**
 * Who may submit: a person, the smoke member, or the system member (`m_system`, P4's routine runs, only from inside the
 * object: route 29's `actorOf` never names it). `m_system` only as a service actor, never as a person.
 */
export function submitterRefusal(by: Actor): Refusal | null {
  if (by.memberId === SYSTEM_MEMBER_ID && by.kind !== 'service') return refuse('forbidden')
  return null
}

/**
 * The `onEnd` task's payload (ask B), read from the turn row as stored final. `failure` follows the outcome: a failed
 * turn's code, a cancelled turn's reason, else null. A fence that lands after the terminal event keeps the outcome but
 * still writes its own reason on the row (e.g. `done` then a pause), which must not read as a failure (#168 r1).
 * `apiError`: what its `turn.finished` recorded of the API error its query ended on. `failedReads`: the app tools whose
 * reads failed for good, and `askedActions`: the actions its chat asked for (`TurnEndPayload`), both said only of a turn
 * that ended well.
 */
export function endPayload(t: TurnRow, apiError: Pick<TurnEndPayload, 'apiStatus' | 'ownLimit'>, failedReads: number, askedActions: string[]): TurnEndPayload {
  // A deferred turn whose wait was given up (PR 6 r1): its question was closed, so its result is never delivered.
  if (t.abandoned !== null) return { turnId: t.turn_id, runId: t.run_id, chatId: t.chat_id, outcome: 'cancelled', failure: t.abandoned, structuredOutput: null }
  const outcome = (t.outcome ?? 'cancelled') as TurnEndPayload['outcome']
  const failure = outcome === 'failed' ? t.failure : outcome === 'cancelled' ? t.cancel_why : null
  return {
    turnId: t.turn_id, runId: t.run_id, chatId: t.chat_id, outcome, failure,
    structuredOutput: t.structured_output_json === null ? null : JSON.parse(t.structured_output_json),
    ...(outcome === 'failed' ? apiError : {}),
    ...(outcome === 'done' && failedReads > 0 ? { failedReads } : {}),
    ...(outcome === 'done' && askedActions.length > 0 ? { askedActions } : {}),
  }
}

/** What an in-object submit adds to route 29's turn: PR 5's format and end task, PR 6's resume of a parked question, M1-B's job. */
export interface Extra {
  outputFormat?: OutputFormat
  onEnd?: OnEnd
  resume?: Resume & { parkedTurnId: string }
  job?: JobSubmit
  /** An action's result told to the agent (asks.ts, key `act_<id>`), a check-back the agent set (check-back.ts, key `cb_<turn>.<n>`), or a fix's first turn (key: the fix's id). */
  source?: 'action' | 'check_back' | 'fix'
  /** An action's result: the job the turn that asked the action was in (the action's own `job_id`), or null. */
  askedJobId?: string | null
  /**
   * Asked in the admission's one synchronous step, after a retried key has answered: false refuses `conflict`. For a
   * caller whose reason to open the turn can go away during the submit's own awaits (a cancelled check-back).
   */
  admitIf?: () => boolean
}

/** No answer is coming for the call the session ends in: the chat goes on in it, its later runs leaving that call out. */
export function leaveCallOut(sql: SqlStorage, chatId: string, toolUseId: string): void {
  // A runner that left nothing out can ask the same call again, so the wait is settled even for an id already listed.
  sql.exec(`UPDATE chat_state SET session = 'resumable', waiting_json = NULL, dropped_calls = CASE
      WHEN EXISTS (SELECT 1 FROM json_each(COALESCE(dropped_calls, '[]')) WHERE value = ?1) THEN dropped_calls
      ELSE json_insert(COALESCE(dropped_calls, '[]'), '$[#]', ?1) END
    WHERE chat_id = ?2`, toolUseId, chatId)
}

/** Refusals a resume waits out: it's tried again by the `deferred-resume` task, never counted toward quarantine. */
export const waitRefusal = (r: Refusal) =>
  (r.refused.code === 'forbidden' && r.refused.reason === 'paused') || (r.refused.code === 'unavailable' && r.refused.reason === 'draining')

/**
 * A turn's `turn.finished`; a `cap_reached` one names the cheaper mode when there is one (cheaper-mode.ts), and
 * one ended by the runner's own end event carries the turn's timing record (turn-timing.ts). `waits`: it asked a question
 * the chat now waits on.
 */
export function finishedEvent(t: TurnRow, o: TurnOutcome, timing?: TurnTiming, waits = false): ChatEvent {
  const cheaper = o.outcome === 'failed' && o.reason === 'cap_reached' ? cheaperMode(t) : null
  return { type: 'turn.finished', turnId: t.turn_id, ...o, ...(cheaper === null ? {} : { cheaper }), ...(timing === undefined ? {} : { timing }), ...(waits ? { waits: true as const } : {}) }
}

/**
 * The most characters of drawn text one send holds for events it draws late (`typedToGrant`), each at most `DRAWN_MAX`:
 * they are written back only once the cursor over the events is done. Past it the rest wait for the next send, as they do
 * past the send's parse budget.
 */
export const LATE_DRAWN_MAX = 8_000_000
