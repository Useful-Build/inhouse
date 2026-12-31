// The root runner's HTTP server for the Worker (port 8080) and its table of live runs. It owns every run token, in
// memory only, keyed by run id and the session's uid; the token goes to the loopback proxy and nowhere else (never
// over the local channel, never into a session's env, argv or files). It never imports the Agent SDK.
import type { ChildProcess } from 'node:child_process'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Socket } from 'node:net'
import {
  ACCEPTED_VERSIONS,
  DROP_CALLS_HEADER,
  PROTOCOL_HEADER, PROTOCOL_VERSION, SPEED_VERSION,
  RunStart,
  type AuditEntry,
  type BootMarks,
  type ContainerMarks,
  type Health,
  type ProtocolInfo,
  type RunStatus,
  acceptsVersion,
} from '../../../shared/protocol/index.ts'
import { z } from 'zod'
import { monotonicMs, type RunConfig } from '../protocol/local.ts'
import { RUN_TOKEN_HEADER } from '../proxy/server.ts'
import { sessionEnv } from '../session/env.ts'
import type { SessionUser, SessionUsers } from '../session/seam.ts'
import { createLiveLane, createPusher, realTimers, type LiveLane, type PushFetch, type Pusher, type Timers } from './pusher.ts'
import { RunStream } from './run-stream.ts'
import { hostSession, type SessionHandle, type SessionRun, type SpawnSession } from './session-host.ts'
import { createKeptTable, personOf, wipeForKeep, type KeptProcess, type Person, type SpareProcess } from './kept.ts'
import { SPARE_READY_MS, createSpares } from './spare-start.ts'
import { coldCode, createRunNotes } from './run-note.ts'
import { json, readJson, refuse } from './answer.ts'
import { newerFieldsRefusal } from './start-version.ts'
import { KEEP_MIN_LEFT_MS, keepable, keptAfterTurn } from '../session/keep.ts'
import { prestartLists, RunLists, type KeptLists } from './kept-tools.ts'
import { postAudit } from './audit-post.ts'
import { safeError } from '../safe-error.ts'

type CheckpointState = { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }

type LiveRun = {
  runId: string
  chatId: string
  /** The session's uid, once allocated. */
  uid: number | null
  /** Dropped as soon as the session has exited; the run stays listed until `release()` has settled. */
  token: string | null
  handle: SessionHandle | null
  /** A stop or interrupt that came before the session was spawned: applied once it is. */
  stopRequested: boolean
  interruptRequested: boolean
  /** The Worker answered 410: the run has ended there, nothing more is pushed. */
  gone: boolean
  /** The push buffer is over its cap: the session isn't read until it drains. */
  full: boolean
  stream: RunStream | null
  pusher: Pusher | null
  /** The run's live lane, when it streams (`SPEED_VERSION` and the `STREAM_LIVE` switch); closed at the run's end. */
  liveLane: LiveLane | null
  /** The session said it was about to call `query()`. */
  queryRan: boolean
  /** The last store result the session reported (a checkpoint's state, or null for a mirror error). */
  checkpoint: CheckpointState | null
  /** The audit entries posted so far (the next one's `n`). */
  audits: number
  /** The run's ordered audit sender, when its entries go in the background (`auditBackground`); null: each is posted as it comes. */
  auditSender: AuditSender | null
  /**
   * The protocol version the Worker started the run with (its `POST /runs` header). An audit entry carries `agentId` and
   * `inputSha256` to the Worker only at `HELPERS_VERSION` or above, on both of its wire paths (`AuditPost` here and the
   * `audit` run event in session-host.ts): a v3 Worker's strict schema would refuse them.
   */
  protocol: number
  /** The start asked for the `actions` MCP server (`RunStart.actions`); the proxy's `/actions/` is closed otherwise. */
  actions: boolean
  /** The session's closed questions (`DROP_CALLS_HEADER`), for the run's process. */
  dropCalls?: string[]
  /** `monotonicMs()` when the root took the run's `POST /runs`, and the root's timing marks since (`RunTiming`). */
  t0: number
  marks: Pick<ContainerMarks, 'spare_wait' | 'user' | 'skills_write'>
  /** The chat's kept process or spare this run took (`SESSION_KEEP`, `SESSION_PRESTART`), or null for a run on a process of its own. */
  taken: KeptProcess | SpareProcess | null
  /** Its process said `idle` (a clean turn it may keep): between turns already, so nothing it calls gets the token. */
  idle: boolean
  /** The `costUsd` of the run's `finished` event (the turn's own part of the SDK's count), or null without one. */
  turnCostUsd: number | null
  /** The run's reads of its tool servers' lists, for a kept process (src/server/kept-tools.ts). */
  lists: RunLists
}

export type RootDeps = Pick<Parameters<typeof createKeptTable>[0], 'diskLow'> & {
  users: SessionUsers
  spawnSession: SpawnSession
  proxyPort: number
  /** The Worker's egress base URL: the root posts each run's events (`/events/`) and audit entries (`/audit/`) there. */
  egressUrl: string
  /** The root's own calls to the egress (never through the session proxy). */
  fetch: PushFetch
  /**
   * The `AUDIT_BACKGROUND` switch (src/switches.ts): for a run whose start says `auditLate` (a Worker at `SPEED_VERSION`
   * with its own switch on), the entry of a call that can't propose a write is acked once the root holds it and sent in
   * order in the background (at most `AUDIT_BACKGROUND_MAX` waiting). Absent is off.
   */
  auditBackground?: boolean
  /**
   * The `STORE_DELTA_CHECK` switch (src/switches.ts): a run whose start says `storeDelta` checks its store with the delta
   * check. Off (or absent): the root takes `storeDelta` out of the run's config, so the session runs the full check.
   */
  storeDelta?: boolean
  timers?: Timers
  /** How long a run may go with nothing pushed before a heartbeat (30 s; tests set it apart from the flush). */
  pushHeartbeatMs?: number
  /** The intercept CA's path for the sessions (the entrypoint's NODE_EXTRA_CA_CERTS), when there is one. */
  extraCaCerts?: string
  /**
   * How long a spare's process has to say `ready` (`SPARE_READY_MS` when absent). Tests give it longer: their machines
   * differ several times over in speed, and one that ends a spare for being slow fails a test about something else.
   */
  spareReadyMs?: number
  /** After a stop (or a run's end) the session gets this long to exit before its process group is killed. */
  stopGraceMs: number
  /** A run still going after this long ends with `timeout`. */
  runTimeoutMs: number
  memory: () => Health['memory']
  /**
   * Whether a connection to this API may be served. Production refuses a peer that is a local process not owned by
   * root (a session user's Bash), from the kernel's socket tables (src/proxy/proc-net.ts).
   */
  apiPeerAllowed: (socket: Socket) => Promise<boolean>
  /** How the container's own start went (`GET /boot`); main.ts reads it from the entrypoint's stamps. */
  boot?: () => BootMarks
  /** The `STREAM_LIVE` switch (src/switches.ts): runs with a Worker at `SPEED_VERSION` stream their words. Absent is off. */
  streamLive?: boolean
  /**
   * The `SESSION_KEEP` switch (src/switches.ts): a chat's session process stays alive after a clean turn and takes the
   * chat's next one (src/server/kept.ts). Absent is off, and then nothing is kept.
   */
  sessionKeep?: boolean
  /** The `SESSION_PRESTART` switch (src/switches.ts): `POST /spares` starts a new chat's process ahead (src/server/spare-start.ts). Absent is off. */
  sessionPrestart?: boolean
  /** The kept table's cap and idle limit (`KEEP_MAX`, `KEEP_IDLE_MS`; tests shrink them). */
  keepMax?: number
  keepIdleMs?: number
  log: (entry: Record<string, unknown>) => void
}

export type Root = {
  server: http.Server
  /**
   * The live run's token for a session uid; null when there's none, or more than one (never guess). For the `files`
   * route, null too once the run's terminal event has gone out.
   */
  tokenForUid(uid: number, route?: string, asked?: string): string | null
  liveCount(): number
  /**
   * JSON bytes of a run's events not yet acked by the egress; null for no such run. Bounded by backpressure: past the
   * push buffer's cap the session's channel isn't read.
   */
  bufferedBytes(runId: string): number | null
  /** The SIGTERM path: refuses new runs (503), stops every run, starting ones included, and resolves once each has ended and its `released` went out (or the grace ran out). */
  stopAll(): Promise<void>
}

/** Milliseconds since the root took the run's `POST /runs`, for its timing marks. */
const sinceT0 = (live: { t0: number }) => Math.max(0, Math.round(monotonicMs() - live.t0))

/** The token of the one run on `uid`; null for none, or for more than one. */
export function pickToken(runs: Iterable<{ uid: number | null; token: string | null }>, uid: number): string | null {
  const found = [...runs].filter((r) => r.uid === uid)
  return found.length === 1 ? found[0]!.token : null
}

/** Open connections the API takes at once (the Worker's calls); past it new ones are dropped by Node. */
export const API_MAX_CONNECTIONS = 512
/** How many released runs `GET /runs/:id` still knows (oldest forgotten first); past that a run reads `unknown`. */
export const RELEASED_KEPT = 1000

/**
 * Background entries not stored yet that a run may hold (`AuditSender.take`). Past it, a call waits for its own entry's
 * 204, which, the posts going in order, means for every entry before it too: a killed container loses at most these, and
 * the flush at the run's end (and after a fence, within the Worker's grace) has at most these to send.
 */
export const AUDIT_BACKGROUND_MAX = 8
/** The waits before a failed post is tried again, with the same `n` (the Worker keeps a repeat once). */
export const AUDIT_RETRY_MS = [100, 400] as const

/** The ordered audit sender of one run (`RootDeps.auditBackground` and the start's `auditLate`). */
export type AuditSender = {
  /**
   * A call that waits for its entry: one that can propose a write, or any call once `take` says `full`. Its entry is
   * posted after every entry kept before it, and the promise says whether the Worker stored it (its 204) before
   * `expiresAt`. A write is admitted against it at once.
   */
  send(entry: AuditEntry, expiresAt: number): Promise<boolean>
  /**
   * Any other call. `taken`: the entry is kept and posted in order in the background, and its call may go now. `full`:
   * `AUDIT_BACKGROUND_MAX` entries wait already, so the call goes through `send`. `lost`: an earlier background entry
   * wasn't stored (after its tries), nothing is kept and the call is refused, as a failed post refused it before.
   */
  take(entry: AuditEntry): 'taken' | 'full' | 'lost'
  /** Resolves once every entry kept so far was answered: true when each background entry was stored. */
  flush(): Promise<boolean>
}

/**
 * One run's sender over `post` (the audit route), one post at a time, so the Worker gets the entries in order; `n` is
 * the entry's place in the run. A failed post is tried again after each of `AUDIT_RETRY_MS` (on `wait`, the root's clock)
 * with the same `n`. `onLost` runs once, when a background entry wasn't stored after its tries.
 */
export function createAuditSender(
  post: (entry: AuditEntry, expiresAt: number | null, n: number) => Promise<boolean>,
  opts: { wait: (ms: number) => Promise<void>; onLost: () => void },
): AuditSender {
  let tail: Promise<boolean> = Promise.resolve(true)
  let n = 0
  let waiting = 0
  let lost = false
  const tries = async (entry: AuditEntry, expiresAt: number | null, at: number) => {
    // A post that throws stored nothing: it counts as not stored.
    const once = () => post(entry, expiresAt, at).catch(() => false)
    if (await once()) return true
    for (const ms of AUDIT_RETRY_MS) {
      // A waiting call's hook refuses it at its expiry: past that, another try only holds the entries behind it.
      if (expiresAt !== null && monotonicMs() + ms >= expiresAt) return false
      await opts.wait(ms)
      if (await once()) return true
    }
    return false
  }
  const next = (entry: AuditEntry, expiresAt: number | null) => {
    const at = n++
    const sent = tail.then(() => tries(entry, expiresAt, at))
    tail = sent
    return sent
  }
  return {
    send: (entry, expiresAt) => next(entry, expiresAt),
    take(entry) {
      if (lost) return 'lost'
      if (waiting >= AUDIT_BACKGROUND_MAX) return 'full'
      waiting++
      void next(entry, null).then((stored) => {
        waiting--
        if (stored || lost) return
        lost = true
        opts.onLost()
      })
      return 'taken'
    },
    async flush() {
      // An entry kept while an earlier one was being posted is waited for too.
      for (let seen = tail; ; seen = tail) {
        await seen
        if (seen === tail) return !lost
      }
    },
  }
}

export function createRoot(deps: RootDeps): Root {
  const timers = deps.timers ?? realTimers
  const runs = new Map<string, LiveRun>()
  const chats = new Map<string, Person>()
  const ending = new Set<Promise<void>>()
  /** Released runs, for `GET /runs/:id`, with their pushers (which may still be delivering `released`). */
  const released = new Map<string, Pusher>()
  const pushing = new Set<Pusher>()
  let stopping = false
  const keptRelease = async (chatId: string, user: SessionUser, runId: string) => {
    try {
      await deps.users.release(chatId, user)
    } catch (e) {
      deps.log({ type: 'session_user_release_failed', runId, error: safeError(e) })
    }
  }
  const kept = createKeptTable({ timers, log: deps.log, max: deps.keepMax, idleMs: deps.keepIdleMs, release: keptRelease, chatBusy: (chatId) => chats.has(chatId), freeBytes: () => deps.memory().availableBytes, diskLow: deps.diskLow })

  const spares = createSpares({
    on: deps.sessionPrestart === true,
    storeDelta: deps.storeDelta === true,
    sessionKeep: deps.sessionKeep === true,
    users: deps.users,
    kept,
    chatBusy: (chatId) => chats.has(chatId),
    uidBusy: (uid) => [...runs.values()].some((r) => r.uid === uid),
    stopping: () => stopping,
    readyMs: deps.spareReadyMs ?? SPARE_READY_MS,
    spawn: (user) => deps.spawnSession(user, sessionEnv(user, deps.proxyPort, deps.extraCaCerts)),
    release: (chatId, user, id) => keptRelease(chatId, user, id),
    stopGraceMs: deps.stopGraceMs,
    timers,
    log: deps.log,
    readLists: (token, actions) => prestartLists({ fetch: deps.fetch, egressUrl: deps.egressUrl, tokenHeader: RUN_TOKEN_HEADER }, token, actions),
  })
  const notes = createRunNotes({ boot: deps.boot, sessionPrestart: deps.sessionPrestart, setupFailed: (chatId) => spares.failed(chatId) })

  // A spare's uid has no run's token: its tool servers' calls (and a resumed spare's store reads) get its prestart token if
  // any (the egress lets that list and read, nothing else), anything else is refused, and no call ends it.
  const tokenForUid = (uid: number, route?: string, asked?: string): string | null => {
    const token = pickToken(runs.values(), uid)
    // A kept process between turns is in no run: what it calls is refused, and the call ends it. So for one that said
    // `idle` while its run is still flushing its audit entries: it is never kept.
    if (token === null && kept.hasUid(uid)) kept.dropUid(uid, 'called while idle')
    const spare = token === null ? kept.prestartOf(uid) : undefined
    if (token === null) return spare !== undefined && ((route === 'mcp' && (asked !== 'actions' || spare.actions)) || (route === 'store' && spare.store)) ? spare.token : null
    const idler = [...runs.values()].find((r) => r.uid === uid && r.idle)
    if (idler !== undefined) {
      deps.log({ type: 'kept_session_ended', runId: idler.runId, why: 'called while idle' })
      idler.handle?.kill()
      return null
    }
    // The `actions` server only for a run whose start asked for it (N6): the session has no such server otherwise, and
    // nothing else on the uid may reach the write tools' route.
    if (asked === 'actions' && ![...runs.values()].find((r) => r.uid === uid)!.actions) return null
    // Once the run's terminal event has gone out (its timeout, say), no file is saved for it: one uploaded now would
    // have no `file_saved`. The store stays open, so the session's checkpoint still lands.
    if (route === 'files' && [...runs.values()].find((r) => r.uid === uid)!.stream?.ended) return null
    return token
  }

  const release = (live: LiveRun, user: SessionUser) => keptRelease(live.chatId, user, live.runId)

  const unlist = (live: LiveRun) => {
    runs.delete(live.runId)
    chats.delete(live.chatId)
  }

  async function startRun(req: IncomingMessage, res: ServerResponse, protocol: number) {
    const t0 = monotonicMs()
    if (stopping) return json(res, 503, { error: 'the runner is stopping' })
    const body = await readJson(req)
    if (stopping) return json(res, 503, { error: 'the runner is stopping' })
    if (!body.ok) return json(res, 400, { error: body.error })
    const parsed = RunStart.safeParse(body.value)
    // Issue messages and paths only: zod doesn't echo input values unless asked, so the token can't come back here.
    if (!parsed.success) return json(res, 400, { error: z.prettifyError(parsed.error).slice(0, 2000) })
    const { runToken, ...config } = parsed.data satisfies { runToken: string } & RunConfig
    const newer = newerFieldsRefusal(config, protocol)
    if (newer !== null) return json(res, 400, { error: newer })
    if (deps.storeDelta !== true) delete config.storeDelta
    if (runs.has(config.runId) || released.has(config.runId)) return refuse(res, 'run_live')
    if (chats.has(config.chatId)) return refuse(res, 'chat_live')

    // Listed from here (so stop, interrupt, status and stopAll reach it) until its user is released.
    const live: LiveRun = {
      runId: config.runId,
      chatId: config.chatId,
      uid: null,
      token: runToken,
      handle: null,
      stopRequested: false,
      interruptRequested: false,
      gone: false,
      full: false,
      stream: null,
      pusher: null,
      liveLane: null,
      queryRan: false,
      checkpoint: null,
      audits: 0,
      auditSender: null,
      protocol,
      actions: config.actions === true,
      dropCalls: typeof req.headers[DROP_CALLS_HEADER] === 'string' ? req.headers[DROP_CALLS_HEADER].split(',').map(decodeURIComponent) : undefined,
      t0,
      marks: {},
      taken: null,
      idle: false,
      turnCostUsd: null,
      lists: new RunLists({ fetch: deps.fetch, egressUrl: deps.egressUrl, tokenHeader: RUN_TOKEN_HEADER }, config.actions === true),
    }
    runs.set(config.runId, live)
    chats.set(config.chatId, personOf(req))
    notes.asked(live, req)
    // stopAll waits for this run from here: its admission, then its lifecycle.
    let settle!: () => void
    const settled = new Promise<void>((r) => (settle = r))
    ending.add(settled)
    void settled.then(() => ending.delete(settled))
    try {
      await admit(live, config, runToken, res)
    } catch (e) {
      // A throw outside admit's own handling: the run never reached its lifecycle, so it is listed no more (the server
      // answers 500). A process it had taken is its alone: ended and released first, so the chat frees only after.
      const taken = live.taken
      if (taken !== null) await abandon(live).then(() => release(live, taken.user))
      unlist(live)
      throw e
    } finally {
      settle()
    }
  }

  /** The chat's session user; a full pool ends a waiting process (they never hold a new run's slot) and asks again. */
  async function allocate(chatId: string): Promise<SessionUser> {
    for (;;) {
      try {
        return await deps.users.allocate(chatId)
      } catch (e) {
        if ((e as { code?: unknown } | null)?.code !== 'session_pool_exhausted' || !(await kept.dropOldest())) throw e
      }
    }
  }

  async function admit(live: LiveRun, config: RunConfig, runToken: string, res: ServerResponse) {
    let user: SessionUser
    // A spare still being set up for the chat goes into the table first (or is gone, its user released).
    const setup = spares.setup(config.chatId)
    if (setup !== undefined) {
      await setup
      live.marks.spare_wait = sinceT0(live)
    }
    // The chat's kept process or spare, when it can serve this start; one that can't is ended (and its user released) first.
    const keepNow = deps.sessionKeep === true && keepable(config)
    notes.take(kept, live, config, live.protocol, keepNow, { kept: deps.sessionKeep === true, spare: deps.sessionPrestart === true })
    try {
      await kept.settled(config.chatId)
      user = live.taken?.user ?? (await allocate(config.chatId))
    } catch (e) {
      unlist(live)
      deps.log({ type: 'session_user_failed', runId: live.runId, error: safeError(e) })
      // A refusal the Worker can route on (the pool is full, or this chat's folder is parked for good). Anything else is
      // the runner's fault: 500. Either way the run was never admitted.
      const code = (e as { code?: unknown } | null)?.code
      if (code === 'session_pool_exhausted' || code === 'session_folder_parked') return refuse(res, code)
      return json(res, 500, { error: 'could not set up the session user' })
    }
    const refused = await checkUser(live, user)
    if (refused !== null) {
      // A taken process's user is its own: ended and released.
      if (live.taken !== null) await abandon(live).then(() => release(live, user))
      unlist(live)
      return json(res, 500, { error: refused === 'root' ? 'a session never runs as root' : 'the session user still has a live run' })
    }
    live.uid = user.uid
    live.marks.user = sinceT0(live)
    // Only toward a Worker that keeps the audit route open until `released` and says so for this run (`auditLate`, from `SPEED_VERSION` only:
    // its own switch, which a deploy can turn off while this container still has the runner's on): the last entries go after the session's end.
    if (deps.auditBackground === true && config.auditLate === true) {
      live.auditSender = createAuditSender((entry, expiresAt, n) => recordAudit(live, entry, expiresAt, n), {
        wait: (ms) => new Promise((resolve) => timers.setTimeout(resolve, ms)),
        // The turn ends now rather than run calls that would be refused: its end says the record was lost.
        onLost: () => {
          deps.log({ type: 'audit_lost', runId: live.runId })
          if (live.handle) live.handle.interrupt()
          else live.interruptRequested = true
        },
      })
    }

    // Admitted: the answer goes now, and the run's events go to the egress from here on.
    const pusher = createPusher({
      runId: config.runId,
      token: runToken,
      egressUrl: deps.egressUrl,
      fetch: deps.fetch,
      timers,
      heartbeatMs: deps.pushHeartbeatMs,
      log: deps.log,
      heartbeat: () => void stream.emit({ type: 'heartbeat' }),
      onStop: () => {
        deps.log({ type: 'worker_fenced', runId: live.runId })
        stopRun(live)
      },
      onGone: () => {
        live.gone = true
        stopRun(live)
      },
      onFull: (full) => {
        live.full = full
        if (full && !discarding(live)) live.handle?.pause()
        else if (!full) live.handle?.resume()
      },
    })
    // The live lane, only toward a Worker that takes it (`SPEED_VERSION`), while the runner's switch is on and the start
    // says the Worker's is (`live`, read per start). It ends with the run's terminal event: nothing live is made after it.
    const liveLane = deps.streamLive === true && config.live === true && live.protocol >= SPEED_VERSION
      ? createLiveLane({ runId: config.runId, token: runToken, egressUrl: deps.egressUrl, fetch: deps.fetch, timers, log: deps.log, onQueued: () => pusher.hurry() })
      : null
    const stream = new RunStream(config.runId, (e) => {
      if (e.type === 'finished') live.turnCostUsd = e.costUsd
      pusher.push(e)
      if (stream.ended) liveLane?.close()
    })
    live.stream = stream
    live.pusher = pusher
    live.liveLane = liveLane
    pushing.add(pusher)
    void pusher.done.then(() => pushing.delete(pusher))
    json(res, 202, { accepted: true })

    await runLifecycle(live, config, user)
      .catch((e: unknown) => deps.log({ type: 'run_lifecycle_failed', runId: live.runId, error: safeError(e) }))
      .finally(() => {
        // The session has exited, its store flush is over (its terminal event came after it) and its user is
        // released: the chat is free now, and only then does `released` go out.
        unlist(live)
        released.set(live.runId, pusher)
        while (released.size > RELEASED_KEPT) released.delete(released.keys().next().value!)
        if (!stream.ended) stream.emit({ type: 'failed', reason: 'session_crashed', message: 'the run ended without a terminal event' })
        stream.release({ checkpoint: live.checkpoint === null ? null : { ...live.checkpoint }, queryRan: live.queryRan })
      })
  }

  /** Past a stop, the end of the run, or the Worker's 410: the session is read on, whatever the push buffer holds. */
  const discarding = (live: LiveRun) => live.gone || live.stopRequested || (live.stream?.ended ?? false)

  /** Posts one entry as the run's `n`th (src/server/audit-post.ts). */
  const recordAudit = (live: LiveRun, entry: AuditEntry, expiresAt: number | null, n: number) => postAudit({ fetch: deps.fetch, egressUrl: deps.egressUrl, timers, log: deps.log }, live, entry, expiresAt, n)

  async function runLifecycle(live: LiveRun, config: RunConfig, user: SessionUser) {
    const stream = live.stream!
    stream.emit({ type: 'started', sessionId: config.sessionId, resume: config.resume })
    const end = async () => {
      // Every audit entry taken goes out while the token still opens the route, on every way the run ends.
      await live.auditSender?.flush()
      live.token = null
      kept.notKept(config.chatId)
      await abandon(live)
      await release(live, user)
    }

    if (live.stopRequested) {
      stream.emit({ type: 'failed', reason: 'stopped', message: 'stopped before the session started' })
      return end()
    }

    let toolLists: SessionRun['toolLists']
    /** The taken process ended (`why`, the kept table's word), its user released and the chat's allocated again: the run starts fresh. */
    const startFresh = async (why: string, detail?: string): Promise<boolean> => {
      deps.log({ type: 'kept_session_ended', runId: live.runId, why, ...(detail === undefined ? {} : { detail }) })
      notes.of(live).coldWhy = coldCode(why)
      live.lists.forget()
      toolLists = undefined
      await abandon(live)
      await release(live, user)
      // Released: the uid may be another chat's by now, and this run must not hold it while it waits for a new one.
      live.uid = null
      let refused: string | null = null
      try {
        user = await allocate(config.chatId)
        refused = await checkUser(live, user)
      } catch (e) {
        deps.log({ type: 'session_user_failed', runId: live.runId, error: safeError(e) })
        refused = 'failed'
      }
      if (refused !== null) {
        stream.emit({ type: 'failed', reason: 'session_crashed', message: 'the session user could not be set up' })
        await live.auditSender?.flush()
        live.token = null
        return false
      }
      live.uid = user.uid
      return true
    }
    // A kept process's tool servers' lists, read now with the run's token: one that lost or changed a tool since its last
    // turn (or can't be read) ends it, and the run starts fresh, so the model never sees a tool as it no longer is
    // (src/server/kept-tools.ts). A spare's that connected under its prestart token, against the lists read then: one that
    // differs is only connected again (`spareTurnLists`). On an equal tool stamp either takes the lists it holds, unread. A stop meanwhile cuts the reads and is the run's end.
    const taken = live.taken
    if (taken !== null && live.token !== null && ('state' in taken || taken.prestart !== undefined)) {
      const now = 'state' in taken ? await live.lists.kept(live.token, taken.state.lists, { was: taken.state.stamp, now: config.toolStamp }) : await live.lists.spare(live.token, await taken.prestart!.lists, { was: taken.prestart!.stamp, now: config.toolStamp })
      if (live.stopRequested) {
        stream.emit({ type: 'failed', reason: 'stopped', message: 'stopped before the session started' })
        return end()
      }
      if ('lists' in now) toolLists = now.lists
      else {
        notes.of(live).toolsRemoved = now.why
        if (!(await startFresh('tools_removed', now.fresh))) return
      }
    }
    // A taken process that is dying since the take (it spoke, was killed or exited): ended, its user released, and the
    // run starts fresh. Checked with nothing awaited before `next()` below, which so never meets a dead process.
    if (live.taken !== null && !live.taken.handle.alive && !(await startFresh('dead'))) return
    // A kept process has the brand's skills already: they are part of its launch, which matched.
    if (live.taken === null) {
      // The brand's skills, as a root-owned plugin the session can read and never change (none: an empty one).
      try {
        await deps.users.writeBrandSkills(config.chatId, user, config.brandSkills ?? [])
      } catch (e) {
        deps.log({ type: 'brand_skills_failed', runId: live.runId, error: safeError(e) })
        stream.emit({ type: 'failed', reason: 'files', message: "the brand's skills could not be written" })
        return end()
      }
      live.marks.skills_write = sinceT0(live)
    }

    const run: SessionRun = {
      stream,
      config,
      protocol: live.protocol,
      ...(live.dropCalls === undefined ? {} : { dropCalls: live.dropCalls }),
      recordAudit: (entry, expiresAt) => (live.auditSender === null ? recordAudit(live, entry, expiresAt, live.audits++) : live.auditSender.send(entry, expiresAt)),
      audit: live.auditSender,
      onQueryStarted: () => void (live.queryRan = true),
      onStoreResult: (cp) => void (live.checkpoint = cp),
      timing: { t0: live.t0, marks: live.marks, ...notes.of(live) },
      ...(toolLists === undefined ? {} : { toolLists }),
      live: live.liveLane === null ? null : (frame) => live.liveLane?.push(frame),
      onIdleTools: (tools) => live.lists.held(tools),
      // A run that may be kept: its lists, once its CLI is up, are its process's baseline (none read on a kept turn's).
      onFirstSdk: () => {
        if (live.token !== null && deps.sessionKeep === true && keepable(config)) live.lists.baseline(live.token)
      },
    }
    let child: ChildProcess | undefined
    let handle: SessionHandle
    /** When a fresh process was spawned for this run (a taken one has its own `bornAt`). */
    let spawnedAt = timers.now()
    try {
      if (live.taken !== null) {
        handle = live.taken.handle
        if ('spare' in live.taken) spawnedAt = live.taken.spare.bornAt
        handle.next(run)
      } else {
        spawnedAt = timers.now()
        child = deps.spawnSession(user, sessionEnv(user, deps.proxyPort, deps.extraCaCerts))
        handle = hostSession({ ...run, child, stopGraceMs: deps.stopGraceMs, log: deps.log, keep: deps.sessionKeep === true && keepable(config), memory: deps.memory })
      }
    } catch (e) {
      // A synchronous spawn failure (EPERM from the uid switch, E2BIG, ...): one terminal event, and nothing left over.
      deps.log({ type: 'session_spawn_failed', runId: live.runId, error: safeError(e) })
      if (child?.pid !== undefined) {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
      stream.emit({ type: 'failed', reason: 'session_crashed', message: 'the session process could not start' })
      return end()
    }
    live.handle = handle
    if (live.full && !discarding(live)) handle.pause()
    if (live.stopRequested) handle.stop()
    else if (live.interruptRequested) handle.interrupt()

    const timer = timers.setTimeout(() => {
      stream.emit({ type: 'failed', reason: 'timeout', message: 'the run took too long' })
      handle.resume()
      handle.stop()
    }, deps.runTimeoutMs)
    const how = await handle.done
    timers.clearTimeout(timer)
    if (how === 'idle') {
      live.idle = true
      // A clean turn on a process that may be kept: its audit entries are stored (its `finished` waited for them) and
      // what its uid left in the shared temp folders is wiped (`wipeForKeep`), both while a call still ends it; then its
      // token goes, before `released`, as for any run. Kept, it holds its user; otherwise it is ended first. A turn that
      // can't be kept skips the wipe (its release wipes the uid whole), and only a wiped process is ever parked.
      const wipe = keptState(live, config, handle, spawnedAt, {}) !== null
      const [, wiped] = await Promise.all([live.auditSender?.flush(), wipe && wipeForKeep(deps.users, config.chatId, user, live.runId, deps.log)])
      live.token = null
      if (wiped && park(live, config, user, handle, spawnedAt, await live.lists.settled())) return
      handle.kill()
      await handle.exited
    }
    // The session and its group are gone: the token goes now; the chat frees once release() has settled.
    await end()
  }

  /** What a clean turn's process would be kept with; null when it can't be kept (stopping, no checkpoint, its cap). */
  function keptState(live: LiveRun, config: RunConfig, handle: SessionHandle, spawnedAt: number, lists: KeptLists, minLeftMs?: number) {
    if (stopping || live.stopRequested || live.gone || live.checkpoint === null || live.turnCostUsd === null || !handle.alive) return null
    return keptAfterTurn(live.taken !== null && 'state' in live.taken ? live.taken.state : undefined, config, live.protocol, { checkpoint: live.checkpoint, costUsd: live.turnCostUsd, spawnedAt, now: timers.now(), lists, minLeftMs })
  }

  /** Keeps the run's idle process for the chat's next start; false when it can't be kept any more. */
  function park(live: LiveRun, config: RunConfig, user: SessionUser, handle: SessionHandle, spawnedAt: number, lists: KeptLists): boolean {
    const state = keptState(live, config, handle, spawnedAt, lists)
    if (state === null) return false
    const replaceable = deps.sessionPrestart === true && keptState(live, config, handle, spawnedAt, lists, KEEP_MIN_LEFT_MS) === null
    kept.park({ chatId: config.chatId, person: chats.get(config.chatId), runId: live.runId, user, handle, state, replaceable })
    // The process is the kept table's now: nothing of this run reaches it any more.
    live.handle = null
    return true
  }

  /**
   * The session user's guards: never root (released at once), and one run per uid, as the proxy maps a uid to exactly
   * one token (not released: the uid belongs to the other run). Null when the user may run; otherwise why, logged.
   */
  async function checkUser(live: LiveRun, user: SessionUser): Promise<'root' | 'uid busy' | null> {
    const root = user.uid === 0 || user.gid === 0
    const why = root ? 'root' : [...runs.values()].some((r) => r !== live && r.uid === user.uid) ? 'uid busy' : null
    if (why !== null) deps.log({ type: 'session_user_refused', runId: live.runId, reason: why, uid: user.uid })
    if (root) await abandon(live).then(() => release(live, user))
    return why
  }

  /** A kept process this run took but never handed the run to (a stop came first, or the run was refused): ended. */
  async function abandon(live: LiveRun) {
    const t = live.taken
    if (t === null || live.handle !== null) return
    live.taken = null
    t.handle.kill()
    await t.handle.exited
  }

  /** A stop: the session is read on (never paused again) until it ends, so it can flush its last events. */
  function stopRun(live: LiveRun) {
    if (live.stream?.released) return
    live.stopRequested = true
    live.lists.cut()
    live.handle?.resume()
    live.handle?.stop()
  }

  const peers = new WeakMap<Socket, Promise<boolean>>()
  const server = http.createServer((req, res) => {
    serve(req, res).catch((e) => {
      deps.log({ type: 'root_request_failed', error: safeError(e) })
      if (!res.headersSent) json(res, 500, { error: 'internal error' })
      else res.destroy()
    })
  })
  server.maxConnections = API_MAX_CONNECTIONS
  server.on('connection', (socket: Socket) => {
    const allowed = Promise.resolve().then(() => deps.apiPeerAllowed(socket)).catch((e) => {
      deps.log({ type: 'api_peer_check_failed', error: safeError(e) })
      return false
    })
    peers.set(socket, allowed)
    void allowed.then((ok) => {
      if (ok) return
      deps.log({ type: 'api_peer_refused', remoteAddress: socket.remoteAddress, remotePort: socket.remotePort })
      socket.destroy()
    })
  })

  async function serve(req: IncomingMessage, res: ServerResponse) {
    // Nothing is served before the peer check has passed, and nothing for a connection it refused.
    const allowed = await (peers.get(req.socket) ?? Promise.resolve(false))
    if (!allowed || req.socket.destroyed) return void req.socket.destroy()
    return route(req, res)
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://runner')
    const method = req.method ?? 'GET'

    // The two discovery routes answer without the protocol header: the Worker asks /protocol before it knows what to send.
    if (method === 'GET' && url.pathname === '/protocol') {
      return json(res, 200, { version: PROTOCOL_VERSION, accepted: [...ACCEPTED_VERSIONS] } satisfies ProtocolInfo)
    }
    if (method === 'GET' && url.pathname === '/health') {
      return json(res, 200, { ok: true, protocol: PROTOCOL_VERSION, live: runs.size, quarantinedUsers: deps.users.quarantined(), memory: deps.memory() } satisfies Health)
    }

    const header = req.headers[PROTOCOL_HEADER]
    if (!acceptsVersion(typeof header === 'string' ? header : null)) {
      return json(res, 426, { error: 'unsupported protocol version', version: PROTOCOL_VERSION })
    }

    // The header is an accepted version's canonical decimal (checked above).
    if (method === 'POST' && url.pathname === '/runs') return startRun(req, res, Number(header))
    if (method === 'POST' && url.pathname === '/spares' && Number(header) >= SPEED_VERSION) return spares.serve(req, res, Number(header))
    // The container's start, for a Worker at `SPEED_VERSION` only (a v9 Worker never asks; it gets the 404 it always did).
    if (method === 'GET' && url.pathname === '/boot' && Number(header) >= SPEED_VERSION && deps.boot) return json(res, 200, deps.boot())
    const status = /^\/runs\/([A-Za-z0-9_-]{1,64})$/.exec(url.pathname)
    if (method === 'GET' && status) return json(res, 200, runStatus(status[1]!))
    const action = /^\/runs\/([A-Za-z0-9_-]{1,64})\/(interrupt|stop)$/.exec(url.pathname)
    if (method === 'POST' && action) {
      const live = runs.get(action[1]!)
      if (!live) return json(res, 404, { error: 'no such live run' })
      // A run still starting records it; it's applied once the session is spawned.
      if (action[2] === 'interrupt') {
        if (live.handle) live.handle.interrupt()
        else live.interruptRequested = true
      } else stopRun(live)
      return json(res, 202, { ok: true })
    }
    return json(res, 404, { error: 'not found' })
  }

  function runStatus(runId: string): RunStatus {
    const live = runs.get(runId)
    if (live) {
      const p = live.pusher
      const seqs = { lastSeq: p?.lastSeq() ?? null, ackedSeq: p?.ackedSeq() ?? null }
      // The terminal event first: a run stopped before its session was spawned has ended without a handle.
      if (live.stream?.ended) return { state: 'ending', ...seqs }
      if (live.stream === null || live.handle === null) return { state: 'admitted', ...seqs }
      return { state: 'running', ...seqs }
    }
    const p = released.get(runId)
    if (p) return { state: 'released', lastSeq: p.lastSeq(), ackedSeq: p.ackedSeq() }
    return { state: 'unknown', lastSeq: null, ackedSeq: null }
  }

  return {
    server,
    tokenForUid,
    liveCount: () => runs.size,
    bufferedBytes: (runId) => (runs.get(runId)?.pusher ?? released.get(runId))?.bufferedBytes() ?? null,
    async stopAll() {
      stopping = true
      for (const r of runs.values()) stopRun(r)
      // Kept processes and spares end too; a run that ends from here on is never kept, and no spare is added (`stopping`).
      await Promise.all([...ending, spares.settled(), kept.dropAll()])
      // Each run's `released` gets the grace to reach the Worker; then the pushers stop.
      await Promise.race([Promise.all([...pushing].map((p) => p.done)), new Promise<void>((r) => timers.setTimeout(r, deps.stopGraceMs))])
      for (const p of pushing) p.close()
    },
  }
}
