// The session process's run loop, without the SDK: the SDK's `query` comes in as a parameter, so tests drive this with a
// mocked query at the process boundary. src/session/main.ts loads the real SDK and calls this.
//
// One session process runs one run: it says `ready`, takes one `run` message and then:
//   1. brings the chat's files into the work folder (`inputs/`, `outputs/`; src/files/), up to the restore cap;
//   2. runs one `query()` with the session store adapter (src/store/), streaming every SDK message back as an `sdk`
//      event. A prompt goes in as a one-message stream, so `interrupt()` works (it needs streaming input); the `""`
//      resume after a deferred call's answer goes in as a stream with no message, held open until the result
//      (`resumePrompt`: a plain `""` makes the CLI add an empty turn of its own after the deferred call);
//   3. at the end: the deferred call, if the run deferred one (with the runner's own one-call check), then the new and
//      changed files under `outputs/`, then the store's checkpoint and repair (`checkpoint`, or `mirror_error`), then
//      exactly one terminal event (`finished` or `failed`). After a stop the checkpoint goes first and the files after
//      it, if time allows: the stop's `endWithinMs` is the end phase's deadline, so the run keeps its checkpoint, cost
//      and a deferred call's waiting state before the root's grace runs out.
// A kept process (the root's `keep`, src/session/keep.ts) runs its query as one long stream instead: after a clean
// turn it says `idle`, and the root's next `run` goes in as the next message of the same query, through steps 1 and 3
// again (the restore, the tool servers' check, the files, the checkpoint and one terminal event per run).
// A spare (src/session/spare.ts) gets its launch before its first run, starts the CLI on it and waits idle for that run.
// It also carries the guards' blocking audit hook: `audit(entry)` resolves once the root acks the entry (src/guards/audit.ts says when).
import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import { AuditEntry, DEFERRED_INPUT_MAX_BYTES, SDK_MESSAGE_MAX_BYTES, STRUCTURED_MAX_DEPTH, STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes, jsonDepth } from '../../../shared/protocol/index.ts'
import { createFiles, errnoOf, snapshotOutputs, type Snapshot } from '../files/files.ts'
import type { Preview } from '../files/convert.ts'
import { RootMessage, capSdkMessage, monotonicMs, type CliTools, type Launch, type RunConfig, type SessionEvent, type ToolListsNow } from '../protocol/local.ts'
import { LOCAL_MAX_DEPTH, deeperThan, type LineResult } from '../protocol/ndjson.ts'
import { createStoreAdapter, type Fetch } from '../store/adapter.ts'
import { safeError } from '../safe-error.ts'
import { fileHooks } from './make-image.ts'
import { mcpServers } from './mcp-servers.ts'
import { runHooks } from './structured-size.ts'
import { SessionTiming } from './timing.ts'
import { LiveWords } from './live.ts'
import { TITLE_GRACE_MS, TITLE_TIMEOUT_MS, askTitle } from './title.ts'
import { TurnToolUses } from './turn-tools.ts'
import { KEEP_BUDGET_TURNS } from './keep.ts'
import { keptInput, named, serversDown, type ServerDown } from './kept-input.ts'
import { checkTools, cliTools, connectSpare } from './tool-lists.ts'
import { spareRunRefusal, spareSetup, warmQuery, type StartupFn, type WarmQueryLike } from './spare.ts'
import type { QueryGuards } from './seam.ts'

export type QueryFn = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options: Options }) => Pick<Query, 'interrupt'> & McpControls & AsyncIterable<SDKMessage>

/** The SDK's MCP control calls the run's tools check makes (`serversDown`). */
type McpControls = Pick<Query, 'initializationResult' | 'mcpServerStatus' | 'reconnectMcpServer' | 'setMcpServers'>

/** The session's side of the local channel (src/session/channel.ts in production). */
export type SessionChannel = {
  /** A promise means the channel is full: the run loop reads no more SDK messages until it settles. */
  send(message: unknown): void | Promise<void>
  /** Each line from the root, parsed, or the framing error (oversized, not JSON) that ends the run. */
  onMessage(handler: (line: LineResult) => void): void
  /** The root's side has closed: nothing more will come. */
  onClose?(handler: () => void): void
}

/** Calls to the root's loopback proxy (the store and files routes). */
export type SessionIo = { fetch: Fetch; proxyUrl: string }

/**
 * How the SDK flushes the transcript to the store. `'eager'` (alpha): in test/store/eager.test.ts (the real CLI, a hard
 * kill while the next model call is held), the live turn reached the store shortly after the CLI wrote it, where
 * `'batched'` didn't. That's what was shown, not a guarantee: the checkpoint and repair stay as the backstop.
 */
export const STORE_FLUSH: NonNullable<Options['sessionStoreFlush']> = 'eager'

/** How long an audit entry may wait for the root's ack before the hook's call is refused. */
export const AUDIT_TIMEOUT_MS = 10_000
/** The part of the audit timeout kept for the ack's way back: the root takes an entry only before the rest has passed. */
export const AUDIT_ACK_MARGIN_MS = 2_000

/** Env names the session process must not hand to the CLI. There's no Node IPC channel any more; the filter stays. */
const NOT_FOR_THE_CLI = /^NODE_CHANNEL_/

export function cliEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !NOT_FOR_THE_CLI.test(k)) out[k] = v
  return out
}

/** Compaction (Wasim, item 22 E2): the 1M window, compacted at 600,000 tokens, below the gate's 650,000 refusal. */
export const AUTO_COMPACT_WINDOW = 600_000

/**
 * The engine's model settings for a run (Claude Code's env-vars page, read 2026-11-26). Every alias resolves to a model
 * the egress allows (the run's `model`, `sideModel` or `subagentModel`): `ANTHROPIC_DEFAULT_HAIKU_MODEL` is the `haiku`
 * alias and the background model; the `sonnet`, `opus` and `fable` aliases resolve to the turn's model.
 * Helpers: `CLAUDE_CODE_SUBAGENT_MODEL` is the turn's model, and ranks below a helper's definition
 * (src/guards/agents.ts: `researcher` on `subagentModel`, `analyst` on `inherit`). It isn't forced
 * (`CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is gone): forcing would put `researcher` on the turn's model too. The one source
 * that outranks a definition, a `model` the agent passes on its Agent call, is stripped by the helper hook.
 * `CLAUDE_CODE_AUTO_COMPACT_WINDOW` sets how full the context gets before compaction (no `CLAUDE_CODE_DISABLE_1M_CONTEXT`:
 * the 1M window stays). It binds helpers too: the subagents page says a subagent uses the lowest of its own
 * `autoCompactWindow`, the model's window and the window this variable sets, so the definitions set none. The helpers'
 * caps (one layer, four at once) are in the session env (src/session/env.ts); the Worker's gate separately holds a turn
 * to 4 model calls in flight.
 */
export function modelEnv(config: Pick<RunConfig, 'model' | 'sideModel'>): Record<string, string> {
  return {
    ANTHROPIC_DEFAULT_HAIKU_MODEL: config.sideModel,
    ANTHROPIC_DEFAULT_SONNET_MODEL: config.model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: config.model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: config.model,
    CLAUDE_CODE_SUBAGENT_MODEL: config.model,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(AUTO_COMPACT_WINDOW),
  }
}

export function baseOptions(config: Launch & Pick<RunConfig, 'resume'>, cwd: string, env: Record<string, string>, abortController: AbortController, sessionStore?: Options['sessionStore'], hooks?: Options['hooks']): Options {
  // The `inhouse` and `apps` servers (and `actions`, only when the run asks for it) go through the root's proxy
  // (sessionEnv() always sets INHOUSE_PROXY_URL; a bare test env without it gets no server).
  const proxy = env.INHOUSE_PROXY_URL
  return {
    cwd,
    env: { ...env, ...modelEnv(config) },
    abortController,
    systemPrompt: { type: 'custom', prompt: config.systemPrompt, snapshot: false }, // Recorded, a resume would send the first turn's prompt, not this turn's.
    // Structured output: the SDK adds its StructuredOutput tool (the guards let it through only with this set).
    ...(config.outputFormat ? { outputFormat: { type: config.outputFormat.type, schema: config.outputFormat.schema } } : {}),
    ...(proxy ? { mcpServers: mcpServers(proxy, config.actions === true) } : {}),
    model: config.model,
    effort: config.effort,
    maxTurns: config.maxTurns,
    maxBudgetUsd: config.maxBudgetUsd,
    settingSources: [],
    // Stream events: the defer hook's `loneToolCall` needs a model message's `message_stop` to know no more
    // tool calls are coming in it (TurnToolUses.lone), and a streaming run's live frames come from them (live.ts). The run
    // loop never sends one to the Worker as an event.
    includePartialMessages: true,
    // The SDK's own CLI spawn and MCP delivery: the CLI gets fresh stdio pipes, so it never holds the local channel
    // (src/session/channel.ts), and the SDK reads its stderr as usual.
    ...(config.resume ? { resume: config.sessionId } : { sessionId: config.sessionId }),
    ...(sessionStore ? { sessionStore, sessionStoreFlush: STORE_FLUSH } : {}),
    ...runHooks(hooks, config.outputFormat !== undefined), // The run's own hooks; the guards add theirs before these.
  }
}

/**
 * A deferred call's resume (prompt `""`): a stream with no message, held open until `done` settles. On CLI 2.1.328 a plain
 * `""` string runs the deferred call and then a second, empty turn of its own (a model call with nothing to answer);
 * an empty stream ended at once left the deferred tool unavailable. Held open, the CLI runs the deferred call,
 * answers once, and the run ends when the input does (test/store/deferred-resume.test.ts, the real CLI). A stop or an
 * interrupt that comes before the query exists ends the input first, so such a resume gets an input that ends at once
 * (the deferred call then doesn't run): the run ends stopped or interrupted, as it would anyway.
 */
export function resumePrompt(done: Promise<void>): AsyncIterable<SDKUserMessage> {
  return (async function* () {
    await done
  })()
}

/**
 * The prompt as a one-message stream, held open until `done` settles (the SDK ends the run when its input ends). The
 * message waits for `ready` (the tools check, `serversDown`): it goes in only when that says true, and never once
 * the input has ended first.
 */
export function streamingPrompt(text: string, done: Promise<void>, ready: Promise<boolean> = Promise.resolve(true)): AsyncIterable<SDKUserMessage> {
  return (async function* () {
    if (!(await Promise.race([ready, done.then(() => false)]))) return
    yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null }
    await done
  })()
}

/** The most characters of file names in the note on what was left out; past it the note says how many more. */
export const LEFT_OUT_NOTE_MAX_CHARS = 2000

/**
 * What the agent is told about the chat's files that weren't brought in (names up to a length cap). `leftOut` is every
 * name, uncapped (not the event's list, whose last name may be its "and N more").
 */
export function leftOutNote(leftOut: string[]): string {
  const shown: string[] = []
  let chars = 0
  for (const name of leftOut) {
    if (chars + name.length > LEFT_OUT_NOTE_MAX_CHARS) break
    shown.push(name)
    chars += name.length + 2
  }
  const more = leftOut.length - shown.length
  const names = more === 0 ? shown.join(', ') : `${shown.join(', ')}${shown.length > 0 ? ', ' : ''}and ${more} more`
  return `[Some of the chat's files were not brought into the work folder (over this run's automatic restore budget, or the leak check couldn't read them): ${names}]`
}

/**
 * The deepest SDK message sent whole. The root refuses a line nested past `LOCAL_MAX_DEPTH`, and the event's envelope
 * (`{type:'event', event:{type:'sdk', message}}`) adds two levels; two more are spare. A deeper message goes as a stub.
 */
export const SDK_MESSAGE_MAX_DEPTH = LOCAL_MAX_DEPTH - 4

const message = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 2000)
/** Per-turn limit results: the SDK (0.3.328) yields one, then throws; the result is the end (max_turns, turn_budget). */
const LIMIT_ENDS: ReadonlySet<string> = new Set(['error_max_turns', 'error_max_budget_usd'])
type Result = Extract<SDKMessage, { type: 'result' }>

/** Resolves with `p`'s outcome, or with null once `signal` aborts (whichever comes first). Never rejects. */
function settleOrCut<T>(p: Promise<T>, signal: AbortSignal): Promise<{ value: T } | null> {
  if (signal.aborted) return Promise.resolve(null)
  return new Promise((resolve) => {
    const onAbort = () => resolve(null)
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(
      (value) => (signal.removeEventListener('abort', onAbort), resolve({ value })),
      () => (signal.removeEventListener('abort', onAbort), resolve(null)),
    )
  })
}

export async function runSession(deps: {
  channel: SessionChannel
  query: QueryFn
  /** The SDK's `startup()`, for a spare; absent, a spare's launch ends the process. */
  startup?: StartupFn
  guards: QueryGuards
  cwd: string
  env: NodeJS.ProcessEnv
  io: SessionIo
  /** Makes saved decks' PDF previews (src/files/convert.ts); null where LibreOffice isn't installed. */
  preview?: Preview | null
  log?: (entry: Record<string, unknown>) => void
  auditTimeoutMs?: number
}): Promise<void> {
  const { channel } = deps
  const log = deps.log ?? ((e) => process.stderr.write(`${JSON.stringify(e)}\n`))
  // ---- The run's own state. A kept process (src/session/keep.ts) starts each later run with it afresh (`nextRun`).
  let ended = false
  /** The run's timing, from the root's `t0` once the run message came. */
  let timing = null as SessionTiming | null
  /** The run streams (the root's `live`): its live frames, and a title that may follow the terminal event. */
  let live = null as LiveWords | null
  /** A kept run's tool servers' lists, as the root read them (src/session/tool-lists.ts). */
  let toolLists = null as ToolListsNow | null
  /** The channel was full when a live frame went: frames are dropped (the browser drops the block) until it drains. */
  let liveHeld = false
  const sendLive = (m: SDKMessage) => {
    if (live === null) return
    for (const frame of live.see(m)) {
      if (liveHeld) continue
      const full = channel.send({ type: 'live', frame })
      if (full) {
        liveHeld = true
        void full.then(() => (liveHeld = false), () => undefined)
      }
    }
  }
  const emit = (event: SessionEvent): void | Promise<void> => {
    // A streaming run's title may come after its terminal event: the Worker names the chat until the run is released.
    if (ended && !(event.type === 'title' && live !== null)) return
    if (event.type === 'finished' || event.type === 'failed') {
      ended = true
      failAudits('the run has ended')
    }
    return channel.send({ type: 'event', event })
  }

  // ---- The audit transport (the guards' blocking hook calls `audit`).
  const audits = new Map<number, { resolve: () => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  let nextAudit = 0
  let channelClosed = false
  function failAudits(why: string) {
    for (const [id, a] of audits) {
      clearTimeout(a.timer)
      a.reject(new Error(`audit refused: ${why}`))
      audits.delete(id)
    }
  }
  const settleAudit = (id: number, error: string | null) => {
    const a = audits.get(id)
    if (!a) return
    audits.delete(id)
    clearTimeout(a.timer)
    if (error === null) a.resolve()
    else a.reject(new Error(`audit refused: ${error}`))
  }
  /** Resolves once the root has written the entry to the Worker's stream; rejects on a nack, a closed channel or the timeout. */
  const audit = (entry: AuditEntry): Promise<void> => {
    const parsed = AuditEntry.safeParse(entry)
    if (!parsed.success) return Promise.reject(new Error(`audit refused: ${z.prettifyError(parsed.error)}`))
    if (ended || idle || channelClosed) return Promise.reject(new Error('audit refused: the run has ended'))
    const id = nextAudit++
    const timeout = deps.auditTimeoutMs ?? AUDIT_TIMEOUT_MS
    const sentAt = monotonicMs()
    const expiresAt = sentAt + timeout - Math.min(AUDIT_ACK_MARGIN_MS, Math.floor(timeout / 2))
    const waited = () => timing?.audited(parsed.data.toolUseId, monotonicMs() - sentAt)
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => settleAudit(id, 'no answer from the root in time'), timeout)
      audits.set(id, { resolve: () => (waited(), resolve()), reject: (e) => (waited(), reject(e)), timer })
      void channel.send({ type: 'audit', id, expiresAt, entry: parsed.data })
    })
  }
  channel.onClose?.(() => {
    channelClosed = true
    failAudits('the channel to the root closed')
    wakeIdle?.()
    endIdle('the channel to the root closed')
  })

  let q: ReturnType<QueryFn> | null = null
  let stopping = false
  /** Aborts when a stop arrives: a files save in the normal order gives way to the checkpoint. */
  let stopCut = new AbortController()
  /** Aborts `endWithinMs` after the stop arrived: the end phase's deadline. */
  let deadlineCut = new AbortController()
  let deadlineTimer: NodeJS.Timeout | undefined
  /** An interrupt that came before the query existed: applied as soon as it does. */
  let interruptPending = false
  /**
   * The root asked for an interrupt (before or after the query existed). The SDK honours `interrupt()` by ending the turn
   * with an `error_during_execution` result and then throwing ("Claude Code returned an error result"); that result is
   * the interrupt's own end, not an SDK fault, so it is kept as a stop's is.
   */
  let interrupted = false
  const abort = new AbortController()
  /** The latest `run` message: whether its Worker takes deck previews, and the session's closed questions. */
  let runMsg: Extract<RootMessage, { type: 'run' }> | undefined
  /** The first run said `keep`: the query is a kept one, and a clean run ends `idle` rather than ending the process. */
  let keep = false
  /** A kept process between runs: it sends nothing, and anything but the next `run` ends it. */
  let idle = false
  /** The SDK's cost count is the whole query's: a kept process's later turn reports its own part (the earlier turns' total). */
  let costBefore = 0
  /** A later turn: its message went in; what the query said before that (`strayed`) is no answer to it. */
  let pushed = true
  let strayed: string | null = null
  let wakeIdle: (() => void) | null = null
  let resolveRun!: (config: RunConfig) => void
  let runConfig = new Promise<RunConfig>((r) => (resolveRun = r))
  let gotRun = false
  /** The launch a spare got before its first run (its query is started on it, and waits for that run), and a resumed one's checkpoint. */
  let spared: { launch: Launch; expect: RunConfig['expect'] } | null = null
  let resolveSpare!: (launch: Launch) => void
  const spareLaunch = new Promise<Launch>((r) => (resolveSpare = r))
  /** Ends the query's input, so the SDK ends the query once its turn is over. */
  let endInput!: () => void
  const inputDone = new Promise<void>((r) => (endInput = r))

  const halt = async () => {
    endInput()
    if (q === null) {
      interruptPending = true
      return
    }
    try {
      await q.interrupt()
    } catch {
      // Every prompt is streaming input (the `""` resume too, `resumePrompt`), so interrupt() normally works; when it
      // refuses anyway (the query already ending), the abort signal ends the run.
      abort.abort()
    }
  }
  /** A kept process that gets anything but its next run ends: it never runs on a message it can't account for. */
  const endIdle = (why: string) => {
    if (!idle) return
    idle = false
    log({ type: 'kept_session_ended', why })
    endInput()
    abort.abort()
    wakeIdle?.()
  }

  channel.onMessage((line) => {
    if (idle && !(line.ok && (line.value as { type?: unknown } | null)?.type === 'run')) return endIdle('a message from the root while idle')
    if (!line.ok) {
      emit({ type: 'failed', reason: 'protocol', message: `unreadable line from the root: ${line.error}` })
      abort.abort()
      return
    }
    const parsed = RootMessage.safeParse(line.value)
    if (!parsed.success) {
      if (idle) return endIdle('a message from the root while idle')
      emit({ type: 'failed', reason: 'protocol', message: `bad message from the root: ${z.prettifyError(parsed.error)}`.slice(0, 2000) })
      abort.abort()
      return
    }
    const m = parsed.data
    if (m.type === 'run') {
      if (gotRun && !idle) {
        emit({ type: 'failed', reason: 'protocol', message: 'a second run message' })
        abort.abort()
        return
      }
      // A spare's keep came with its launch.
      if (!gotRun && spared === null) keep = m.keep === true
      else if (gotRun) {
        // A kept process's next run starts with the run's own state afresh, here, before any later line of the same
        // read (a stop right behind the run, say) can touch it.
        ended = false
        stopping = false
        interrupted = false
        interruptPending = false
        liveHeld = false
        stopCut = new AbortController()
        deadlineCut = new AbortController()
        deadlineTimer = undefined
      }
      gotRun = true
      idle = false
      runMsg = m
      timing = new SessionTiming(m.t0 ?? monotonicMs())
      live = m.live === true ? new LiveWords() : null
      toolLists = m.toolLists ?? null
      resolveRun(m.config)
    } else if (m.type === 'spare') {
      if (gotRun || spared !== null) {
        emit({ type: 'failed', reason: 'protocol', message: 'a spare launch after the first message' })
        abort.abort()
        return
      }
      spared = { launch: m.launch, expect: m.expect ?? null }
      keep = m.keep === true
      idle = true
      resolveSpare(m.launch)
    } else if (m.type === 'interrupt') {
      interrupted = true
      void halt()
    } else if (m.type === 'audit_ack') {
      settleAudit(m.id, null)
    } else if (m.type === 'audit_nack') {
      settleAudit(m.id, m.error)
    } else {
      stopping = true
      if (deadlineTimer === undefined) {
        deadlineTimer = setTimeout(() => deadlineCut.abort(), m.endWithinMs)
        deadlineTimer.unref()
      }
      stopCut.abort()
      // A stop before the run: nothing has started, so the run ends here and no query ever runs.
      if (!gotRun) {
        emit({ type: 'failed', reason: 'stopped', message: 'stopped before the run started' })
        abort.abort()
        return
      }
      void halt()
    }
  })
  channel.send({ type: 'ready' })

  /** A step before the query failed (the guards, the outputs snapshot): logged, and the run ends typed, never as a crash. */
  const setupFailed = (step: string, e: unknown) => {
    log({ type: 'session_setup_failed', step, error: message(e).slice(0, 300) })
    return emit({ type: 'failed', reason: 'sdk_error', message: 'the session could not be set up' })
  }

  const aborted = new Promise<null>((r) => abort.signal.addEventListener('abort', () => r(null), { once: true }))
  const opening = await Promise.race([runConfig.then((config) => ({ config })), spareLaunch.then((launch) => ({ launch })), aborted])
  if (opening === null || ended) return
  const setupFrom = 'config' in opening ? opening.config : spareSetup(opening.launch, spared!.expect)

  // 1. The guarded options, before anything touches the work folder: a guard that refuses this run ends it here, typed,
  // with the folder as the host left it.
  // A resume is checked against the Worker's `expect` on the SDK's first load of the main transcript, which comes
  // before any model call; a mismatch aborts the query and the run fails `store`. A kept process's later runs load
  // nothing: the root gives one only to a start whose `expect` is the checkpoint this process reported last.
  let resumeRefused: string | null = null
  const store = createStoreAdapter({
    fetch: deps.io.fetch,
    proxyUrl: deps.io.proxyUrl,
    expect: setupFrom.resume ? setupFrom.expect : null,
    delta: setupFrom.storeDelta === true,
    dropCalls: runMsg?.dropCalls,
    log,
    onCall: (op, status, ms) => timing?.storeCall(op, status, ms),
    onResumeRefused: (why) => {
      resumeRefused = why
      log({ type: 'resume_refused', why })
      abort.abort()
    },
    // `query_started` goes on the SDK's first store call: until then the transcript is as the last checkpoint left it, and
    // a run that ends first (a stop, an interrupt, an SDK error before the resume's load) leaves it so (`queryRan: false`).
    // A resumed spare's first call is its idle start-up's load: its run says it once its query starts (below).
    onFirstCall: () => void ((spared?.expect ?? null) === null ? channel.send({ type: 'query_started' }) : undefined),
  })
  // The main agent's tool calls in its current turn: the deferral check at the end, and the defer hook's `loneToolCall`.
  let turn = new TurnToolUses()
  const filesFor = (config: Pick<RunConfig, 'fileCaps'>) => createFiles({ fetch: deps.io.fetch, proxyUrl: deps.io.proxyUrl, cwd: deps.cwd, caps: config.fileCaps, log, preview: runMsg?.previews === true ? deps.preview ?? null : null })
  let files = filesFor(setupFrom)
  let before: Snapshot = new Map() // `outputs/` as the run found it, its chat's files back in it: what tells a new or changed file.
  // A `library_get` mid-run brings its copy's path in through the run's own restore step, and an image tool its images.
  const hooks = fileHooks({ ...deps.io, cwd: deps.cwd, log, files: () => files, before: () => before, stop: stopCut.signal })
  let options: Options
  try {
    const base = baseOptions(setupFrom, deps.cwd, cliEnv(deps.env), abort, store.store, hooks)
    // A kept query's budget covers its turns (src/session/keep.ts `KEEP_BUDGET_TURNS`): the SDK counts it per query.
    options = deps.guards.apply(keep ? { ...base, maxBudgetUsd: setupFrom.maxBudgetUsd * KEEP_BUDGET_TURNS } : base, setupFrom, { audit, loneToolCall: (id, withinMs) => turn.lone(id, withinMs) })
  } catch (e) {
    // A spare has no run to fail: it ends, and the chat's first run starts its own process.
    if ('launch' in opening) return log({ type: 'spare_setup_failed', error: safeError(e) })
    return setupFailed('guards', e)
  }
  let warm: Promise<WarmQueryLike> | null = null
  let first: RunConfig
  if ('launch' in opening) {
    if (deps.startup === undefined) return log({ type: 'spare_setup_failed', error: 'no startup()' })
    warm = deps.startup({ options })
    // Failed while idle: the process ends, and the chat's first start finds it dead.
    warm.catch((e: unknown) => (idle ? (log({ type: 'spare_startup_failed', when: 'idle', error: safeError(e) }), endIdle('its start-up failed')) : undefined))
    const run = await Promise.race([runConfig, aborted])
    if (run === null || ended) return
    const refused = spareRunRefusal(opening.launch, spared!.expect, run)
    if (refused !== null) return emit({ type: 'failed', reason: 'protocol', message: refused })
    first = run
  } else first = opening.config
  // A stop that came with the run (or while it was being read): end it without calling query().
  if (stopping) return emit({ type: 'failed', reason: 'stopped', message: 'stopped before the query started' })
  files = filesFor(first) // the deck previews' word comes with the run
  const kept = keep ? keptInput(inputDone) : null
  const servers = Object.keys(options.mcpServers ?? {})
  /** The query's messages: one reader across a kept process's runs. */
  let it: AsyncIterator<SDKMessage> | null = null
  /** A read started while the process was idle, taken by the next run. */
  let pending: Promise<IteratorResult<SDKMessage>> | null = null
  const read = () => {
    const p = pending ?? it!.next()
    pending = null
    return p
  }

  for (let config = first; ; ) {
    // 2. The chat's files.
    let leftOut: string[]
    try {
      // A stop cuts the restore at once: no query will run, and the run must end within the stop's deadline.
      const restored = await files.restore(stopCut.signal, config.noFiles === true)
      leftOut = restored.leftOut
      timing?.mark('restore')
      if (restored.event.restored > 0 || restored.event.leftOut.length > 0) await emit(restored.event)
    } catch (e) {
      if (stopping) return emit({ type: 'failed', reason: 'stopped', message: 'stopped before the query started' })
      // The code only: an fs error's message names a stored file's folder (chat content).
      log({ type: 'files_restore_failed', ...errnoOf(e) })
      return emit({ type: 'failed', reason: 'files', message: "the chat's files could not be brought into the work folder" })
    }
    if (ended) return
    if (stopping) return emit({ type: 'failed', reason: 'stopped', message: 'stopped before the query started' })
    try {
      before = await snapshotOutputs(deps.cwd, log)
    } catch (e) {
      return setupFailed('outputs_snapshot', e)
    }

    // 3. The query (a kept process's later runs: the next message of the same one).
    const text = config.prompt !== '' && leftOut.length > 0 ? `${config.prompt}\n\n${leftOutNote(leftOut)}` : config.prompt
    // The prompt goes in only once the run's MCP servers are connected (`serversDown`). A `""` resume has no message to
    // hold back, so it isn't checked; nor is a run with no servers (a bare test env).
    const checked = text === '' ? [] : servers
    let toolsChecked!: (ok: boolean) => void
    const promptReady = checked.length === 0 ? Promise.resolve(true) : new Promise<boolean>((r) => (toolsChecked = r))
    const prompt = kept !== null ? kept.stream : text === '' ? resumePrompt(inputDone) : streamingPrompt(text, inputDone, promptReady)
    // A new chat's title (`titleFrom`): asked beside the turn, once its message goes in, so a run that never asks the
    // model makes no call. It ends with the run at the latest; a failure is logged and the chat keeps its first message.
    const titleCut = new AbortController()
    let titling: Promise<void> | null = null
    const titleFrom = config.titleFrom
    if (titleFrom !== undefined && text !== '') {
      titling = promptReady.then(async (ok) => {
        if (!ok || stopping) return
        try {
          const title = await askTitle(deps.io, config.sideModel, titleFrom, AbortSignal.any([titleCut.signal, AbortSignal.timeout(TITLE_TIMEOUT_MS)]))
          await emit({ type: 'title', text: title })
        } catch (e) {
          log({ type: 'chat_title_failed', error: safeError(e) })
        }
      })
    }
    let toolsDown: ServerDown[] = []
    /** A stop or interrupt came while the check waited: no prompt went in. */
    let heldBack = false
    let result: Result | null = null
    let thrown: unknown = null
    let threw = false
    /** A kept run's clean result: the query's input stays open for the next run. */
    let keptResult = false
    try {
      const later = q !== null
      if (!later) {
        q = warm === null ? deps.query({ prompt, options }) : await warmQuery(warm, prompt, () => deps.query({ prompt, options }), log)
        // A spare's CLI is up already: its init is when the run took it (a resumed one's query starts on its loaded transcript).
        if (warm !== null) void (timing?.mark('sdk_init'), setupFrom.resume && channel.send({ type: 'query_started' }))
        it = q[Symbol.asyncIterator]()
      }
      const query = q!
      // A stop or interrupt that came while the query was being set up.
      if (stopping || interruptPending) void halt()
      if (checked.length === 0) timing?.mark('mcp_ready')
      else {
        // A stop or interrupt ends the input and the check. A spare's servers that connected at its start-up (its prestart
        // token) are checked as a kept turn's, against the lists the root sent; a spare's with none all connect again.
        const reconnected = (n: number) => timing?.reconnected(n)
        const check = later || (warm !== null && toolLists !== null) ? checkTools(query, checked, toolLists, log, reconnected, !later)
          : warm === null ? serversDown(query, checked, log, () => timing?.mark('sdk_init')) : connectSpare(query, options.mcpServers, log, reconnected)
        const down = await Promise.race([check, inputDone.then(() => null)])
        if (down === null) heldBack = true
        else if (down.length > 0) {
          toolsDown = down
          timing?.toolsDown(down)
          log({ type: 'mcp_servers_down', servers: named(down) })
          endInput()
        }
        if (down !== null && down.length === 0) timing?.mark('mcp_ready')
        toolsChecked(down !== null && down.length === 0)
      }
      if (kept !== null && (await promptReady) && !stopping && !heldBack) {
        // Anything the query said since the run came would be read as this turn's: the turn fails and isn't kept.
        if (strayed !== null) throw new Error(strayed)
        // A later run's message changes the transcript from here, as a first run's first store call does.
        if (later) channel.send({ type: 'query_started' })
        pushed = true
        kept.push(text)
      }
      for (;;) {
        const next = await read()
        if (next.done) break
        const m = next.value
        if (ended) {
          await it!.return?.()
          break
        }
        turn.see(m)
        timing?.see(m)
        sendLive(m)
        // A stream event is never an event on the wire (only its live frames go, on their own lane, above), so the Worker's
        // stored events, the chat and the transcript mirror see exactly what they saw with stream events off.
        if (m.type === 'stream_event') continue
        // Capped here as well as in the root, so an honest session never sends a line over the channel's cap.
        const raw = m as unknown as Record<string, unknown>
        const stub = (why: 'tooDeep' | 'unencodable') => ({ message: { type: String(raw.type).slice(0, 64), [why]: true }, truncated: true })
        const capped = deeperThan(raw, SDK_MESSAGE_MAX_DEPTH) ? stub('tooDeep') : (capSdkMessage(raw, SDK_MESSAGE_MAX_BYTES) ?? stub('unencodable'))
        if (m.type === 'result') {
          result = m
          // A kept run's clean answer leaves the input open (the SDK flushed the turn's transcript before this result);
          // any other turn is over: the input ends, so the SDK ends the run rather than wait for another message.
          keptResult = kept !== null && m.subtype === 'success' && !m.is_error && m.deferred_tool_use === undefined && !stopping && !interrupted && !abort.signal.aborted
          if (!keptResult) endInput()
        }
        // Backpressure: while the root isn't reading, the next SDK message waits rather than piling up in this heap.
        await emit({ type: 'sdk', ...capped })
        if (keptResult) break
      }
    } catch (e) {
      threw = true
      thrown = e
      // As a `for await` would: the query's own iterator is closed (its input first, so a read it still has waiting ends).
      endInput()
      await it?.return?.().catch((r: unknown) => log({ type: 'query_return_failed', error: safeError(r) }))
    }
    if (!keptResult) endInput()
    // A query that threw before the tools check answered: no prompt went in, so the title waits on nothing.
    if (checked.length > 0) toolsChecked(false)
    if (ended) return

    // 4. The end: the deferred call, files, the store, then the one terminal event.
    // The turn has its result: the title gets a short grace, beside the end's saves, and is cut after it.
    const titleGrace = titling === null ? undefined : setTimeout(() => titleCut.abort(), TITLE_GRACE_MS)
    let terminal: Extract<SessionEvent, { type: 'finished' | 'failed' }>
    const check = store.resumeCheck()
    // A resume that ended before the SDK touched the store (stopped, interrupted or an SDK error before its first load):
    // the transcript is untouched, so the run ends as it ended, with no checkpoint and no mirror error, and the chat keeps
    // its last good state.
    const untouchedResume = check.state === 'pending' && !store.touched()
    if (resumeRefused !== null || check.state === 'failed') {
      terminal = { type: 'failed', reason: 'store', message: `the store doesn't hold the transcript to resume: ${resumeRefused ?? (check.state === 'failed' ? check.error : '')}`.slice(0, 2000) }
    } else if (toolsDown.length > 0 && !stopping) {
      // The session couldn't start the turn: no prompt went in, so no model call and nothing the turn did (each server had
      // its reconnect in `serversDown`). On a first run the Worker holds an unasked `session_crashed` that came before any
      // query and places the turn once more, in a fresh session, before it fails it. A resume has loaded its transcript by
      // now (the SDK loads it at startup), so the root says the query ran and the turn fails as a try-again, its chat
      // resumable as it was. A stop that came meanwhile is the end it reports.
      terminal = { type: 'failed', reason: 'session_crashed', message: `the run's tools didn't connect: ${named(toolsDown)}` }
    } else if (check.state === 'pending' && !stopping && !abort.signal.aborted && (result !== null || !untouchedResume)) {
      // An unstopped query that ended (with a result, or after writing to the store) without the SDK ever loading the main
      // transcript: nothing proved the resume ran on the expected transcript. A stop keeps its own end (and so does an
      // interrupt whose interrupt() refused and fell back to the abort signal); an interrupt the SDK honoured, on a resume that ended before the
      // transcript loaded, still ends `failed store` here, as intended.
      terminal = { type: 'failed', reason: 'store', message: 'the resume never loaded its transcript from the store' }
    } else if (result !== null && result.subtype === 'error_max_structured_output_retries') {
      // The SDK ran out of attempts at output matching the schema (it throws after this result; that's this, not a crash).
      terminal = { type: 'failed', reason: 'structured_output', message: 'the agent could not produce output matching the schema' }
    } else if (result !== null && (!threw || LIMIT_ENDS.has(result.subtype) || stopping || interrupted || abort.signal.aborted)) {
      // A result was seen: the run finished, even when a stop or interrupt raced its end (cost and usage are kept). After
      // an interrupt the SDK throws once it has sent the turn's `error_during_execution` result: still this run's end. So
      // does a per-turn limit's result (`LIMIT_ENDS`): the throw after it is the SDK reporting that result, not a crash.
      terminal = finishedEvent(result, costBefore)
      const deferred = result.subtype === 'success' ? result.deferred_tool_use : undefined
      // Asked for structured output: any end that would be a clean `finished` (is_error false, whatever the subtype) carries
      // it, within the caps, or the run fails `structured_output`. A deferred call has no answer yet (it comes on the
      // resume), and an error result (is_error) keeps its own end. A result seen before a racing stop still wins here.
      if (config.outputFormat && !deferred && terminal.type === 'finished' && !terminal.isError) terminal = withStructuredOutput(terminal, result)
      if (deferred) {
        if (jsonBytes(deferred.input) > DEFERRED_INPUT_MAX_BYTES) terminal = { type: 'failed', reason: 'sdk_error', message: 'a deferred call whose input is over the cap' }
        else if (turn.only(deferred.id)) await emit({ type: 'deferred', toolUseId: deferred.id, toolName: deferred.name, input: deferred.input })
        else terminal = { type: 'failed', reason: 'sdk_error', message: `a deferred call in a turn with ${turn.count} tool calls; the runner defers only a lone call, and only that one` }
      }
    } else if (stopping) terminal = { type: 'failed', reason: 'stopped', message: 'stopped' }
    else if (heldBack) terminal = { type: 'failed', reason: 'interrupted', message: 'interrupted before the prompt went in' }
    // An interrupt whose interrupt() refused falls back to the abort signal, and the SDK throws an AbortError: that's an
    // interrupt, not an SDK fault.
    else if (abort.signal.aborted) terminal = { type: 'failed', reason: 'interrupted', message: 'interrupted' }
    else terminal = { type: 'failed', reason: 'sdk_error', message: threw ? message(thrown) : 'the query ended without a result' }

    // Without a stop: files, then the checkpoint. A stop (before or during the save) cuts the save; the checkpoint goes
    // first, then the rest of the files, both within the stop's deadline.
    let filesDone = stopping ? false : await files.save(before, emit, stopCut.signal)
    let checkpointed = false
    const cp = untouchedResume ? null : await settleOrCut(store.checkpoint(), deadlineCut.signal)
    timing?.checkpoint(untouchedResume ? 'skipped' : cp === null ? 'cut' : cp.value.ok ? 'ok' : 'failed')
    if (untouchedResume) log({ type: 'checkpoint_skipped', why: 'the resume ended before the SDK touched the store' })
    else if (cp === null) await emit({ type: 'mirror_error', message: "the store's checkpoint did not finish before the stop's deadline" })
    else {
      if (cp.value.repaired > 0) log({ type: 'store_repaired', batches: cp.value.repaired })
      // Protocol v2's checkpoint reports the store's whole main transcript (the adapter loads the SDK's main key when this
      // run wrote none). A first run that neither wrote nor loaded one leaves it empty (`mainEntries: 0`: no transcript
      // to resume); a resume that never loaded one can't say, so that's a mirror error rather than a guess.
      const main = cp.value.ok ? (cp.value.main ?? (config.resume ? null : { mainEntries: 0, lastUuid: null, lastUuidIndex: null })) : null
      checkpointed = cp.value.ok && main !== null
      if (cp.value.ok && main !== null) await emit({ type: 'checkpoint', ...main, runEntries: cp.value.entries })
      else await emit({ type: 'mirror_error', message: cp.value.ok ? 'a resume that never loaded its transcript' : cp.value.error })
    }
    if (!filesDone && !deadlineCut.signal.aborted) filesDone = await files.save(before, emit, deadlineCut.signal)
    if (!filesDone) log({ type: 'files_save_cut', why: "the stop's deadline" })
    timing?.mark('save')
    // The title's wait: its grace or a stop's deadline cuts it. A streaming run ends first and its title follows (the
    // Worker takes it until the run is released), so a slow title never holds the end; any other run's title goes before
    // its terminal event, since nothing else is sent after one.
    const titleWait = async () => {
      if (titling !== null && (await settleOrCut(titling, deadlineCut.signal)) === null) titleCut.abort()
      clearTimeout(titleGrace)
    }
    if (live === null) await titleWait()
    await emit(timing === null ? terminal : { ...terminal, timing: timing.record() })
    if (live !== null) await titleWait()
    clearTimeout(deadlineTimer)

    // 5. A kept run that ended cleanly waits for the chat's next message; any other end ends the process (the root kills
    // the CLI with it, so nothing more reaches the store).
    if (!keptResult || terminal.type !== 'finished' || terminal.isError || !checkpointed || !filesDone || stopping || interrupted || channelClosed) return
    costBefore = result!.total_cost_usd
    const next = await waitIdle()
    if (next === null) return
    config = next
    turn = new TurnToolUses()
    files = filesFor(config)
    store.beginTurn()
  }

  /**
   * Says `idle` and waits for the next run. Null when the process should end instead: the root's channel closed, the
   * root sent anything else, or the query said anything while idle (a kept CLI has nothing to say between turns).
   */
  async function waitIdle(): Promise<RunConfig | null> {
    runConfig = new Promise<RunConfig>((r) => (resolveRun = r))
    idle = true
    // Read on first: the SDK answers a control request (the status below) only while its stream is read.
    pending = it!.next()
    // The CLI's tool names now: the root checks the next turn's lists against them (src/server/kept-tools.ts).
    let tools: CliTools | undefined
    try {
      tools = servers.length === 0 ? undefined : cliTools(await q!.mcpServerStatus(), servers)
    } catch (e) {
      log({ type: 'kept_session_ended', why: 'its tools could not be read', error: safeError(e) })
      return null
    }
    channel.send({ type: 'idle', ...(tools === undefined ? {} : { tools }) })
    pushed = false
    strayed = null
    const woke = new Promise<null>((r) => (wakeIdle = () => r(null)))
    // While idle, anything the query says ends the process. Once the next run has come, the same read is that run's first
    // (`read`), but only after its message went in: what comes before (`strayed`) fails the run.
    const stray = (why: string) => (idle ? endIdle(`${why} while idle`) : pushed ? undefined : void (strayed = `${why} between turns`))
    const spoke = pending.then(
      (r) => (stray(r.done ? 'the query ended' : `the query sent ${String((r.value as { type?: unknown }).type).slice(0, 64)}`), null),
      () => (stray('the query failed'), null),
    )
    const next = await Promise.race([runConfig, woke, spoke])
    wakeIdle = null
    if (next !== null && !channelClosed && !abort.signal.aborted) return next
    endIdle('the channel to the root closed')
    return null
  }
}

/** A clean end asked for structured output: a success's value on the terminal event, or `failed structured_output`. */
function withStructuredOutput(terminal: Extract<SessionEvent, { type: 'finished' }>, result: Result): Extract<SessionEvent, { type: 'finished' | 'failed' }> {
  const value = result.subtype === 'success' ? (result as { structured_output?: unknown }).structured_output : undefined
  if (value === undefined) return { type: 'failed', reason: 'structured_output', message: `the run ended (${result.subtype}) without the structured output it was asked for` }
  if (jsonDepth(value) > STRUCTURED_MAX_DEPTH) return { type: 'failed', reason: 'structured_output', message: `the structured output nests deeper than ${STRUCTURED_MAX_DEPTH} levels` }
  const bytes = jsonBytes(value)
  if (bytes > STRUCTURED_OUTPUT_MAX_BYTES) return { type: 'failed', reason: 'structured_output', message: `the structured output is ${bytes} bytes, over the ${STRUCTURED_OUTPUT_MAX_BYTES}-byte cap` }
  return { ...terminal, structuredOutput: value }
}

function finishedEvent(result: Result, costBefore: number): Extract<SessionEvent, { type: 'finished' }> {
  return {
    type: 'finished',
    subtype: result.subtype,
    isError: result.is_error,
    numTurns: result.num_turns,
    costUsd: Math.max(0, result.total_cost_usd - costBefore),
    usage: result.usage as unknown as Record<string, unknown>,
  }
}
