// The root's side of one session process: spawn it as the session's OS user, speak the local channel, and turn what
// it says (or how it dies) into run events. Whatever the session does, the run gets exactly one terminal event and the
// root keeps running: a line that is unreadable, oversized or fails the schema ends the session (`protocol`), and an
// end without a terminal event is `session_crashed` (or `stopped` after a stop).
//
// The local channel is two sockets, one per direction, NDJSON on each, parsed by the root itself
// (src/protocol/ndjson.ts), not Node's IPC channel: the session's fd 3 (`stdio[3]`) carries session -> root (the session
// only writes it, the root only reads it), and its fd 4 (`stdio[4]`) carries root -> session (the root only writes, the
// session only reads). Node destroys a socket on any write error, read side included; with one socket both ways, a
// root write that failed once the session had gone (an ack, an interrupt, a stop) dropped the session's unread last
// events. Now a failed write breaks fd 4 only, and fd 3 is read to its end once the session has exited, even behind a
// slow Worker: from the exit on, fd 3 is no longer paused.
// fds 0 to 2 are left to Node in the session (the SDK builds process.stdin on fd 0): stdin is /dev/null (the root has
// nothing to say there), stdout is drained and counted, never kept, and stderr is the session's log (the root keeps its
// tail). Neither is parsed. A session whose fd 3 closes (an end or an error) before its terminal event can't be heard
// any more: its group is killed and the run ends as `session_crashed` (or `stopped` after a stop).
//
// Leftover processes: the session leads its own process group (`detached`). On stop or timeout the whole group is
// killed after the grace period, and once the session has exited the group is killed at once, so nothing it started
// outlives it inside that group. A process that left the group (setsid) is `SessionUsers.release()`'s to end (seam.ts).
import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:os'
import type { Duplex, Readable } from 'node:stream'
import { PREVIEWS_VERSION, SDK_MESSAGE_MAX_BYTES, SESSION_LINE_KINDS, TITLES_VERSION, auditEntryForPeer, savedForPeer, terminalForPeer, type AuditEntry, type ContainerMarks, type KeptFreshWhy, type LiveWireFrame, type ResumeExpect, type RunBoot, type SessionExit, type SpareWhy } from '../../../shared/protocol/index.ts'
import { COUNTED_TYPES } from '../files/parts.ts'
import { LOCAL_LINE_MAX_BYTES, LineReader, encodeLine, type LineResult } from '../protocol/ndjson.ts'
import { capSdkMessage, monotonicMs, parseSessionMessage, type Launch, type RootMessage, type RunConfig, type SessionEvent, type ToolListsNow, type CliTools } from '../protocol/local.ts'
import type { SessionUser } from '../session/seam.ts'
import { proposesWrite } from '../../../shared/protocol/writes.ts'
import type { RunStream } from './run-stream.ts'
import { safeError } from '../safe-error.ts'

/**
 * Starts a session process. It must lead its own process group (spawn it `detached`): the root kills the whole group.
 * May throw (a failed uid switch is a synchronous EPERM); the root ends the run with `session_crashed` if it does.
 */
export type SpawnSession = (user: SessionUser, env: Record<string, string>) => ChildProcess

/** No SIGUSR1 inspector activation and no inspector flags: nothing in the session can open a debugger on it. */
export const SESSION_EXEC_ARGV: readonly string[] = ['--disable-sigusr1']

/** Production spawn: the session entry, as the session's user, in its work folder, with only `env`, in its own group. */
export function spawnSessionProcess(entry: string): SpawnSession {
  return (user, env) =>
    spawn(process.execPath, [...SESSION_EXEC_ARGV, entry], {
      uid: user.uid,
      gid: user.gid,
      cwd: user.workDir,
      env,
      detached: true,
      // fd 3: session -> root, fd 4: root -> session (TO_ROOT_FD and FROM_ROOT_FD in src/session/channel.ts). stdin:
      // nothing to send. stdout: a pipe the root drains (and counts), so a stray print never blocks the session.
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    })
}

export type SessionHandle = {
  /** Before the session is ready it's recorded and sent after the run. */
  interrupt(): void
  /** The SIGTERM path: ask the session to interrupt, flush and end; kill its group if it hasn't exited after the grace. */
  stop(): void
  /** Backpressure from the push buffer: stop reading the session's events until `resume()`. A no-op once it has exited. */
  pause(): void
  resume(): void
  /**
   * The current run's end: `ended` once the process has exited, its pipes have closed, its group has been killed and the
   * run has ended; `idle` once a kept process (`keep`) ended the run cleanly and waits for its next one.
   */
  readonly done: Promise<'ended' | 'idle'>
  /** After `done` said `idle`: the next run on the same process; its `run` message goes at once. Its end is the new `done`. */
  next(run: SessionRun): void
  /** Ends the process: its whole group is killed (a kept one, or one the root won't keep after `idle`). A no-op once it has exited. */
  kill(): void
  /** False once the process is ending: killed, exited, its pipes closed, or its input gone. Only a live one takes a run. */
  readonly alive: boolean
  /** Resolves once the process has exited and its pipes have closed, whichever run it was on. */
  readonly exited: Promise<void>
}

/** One run on a session process: what the root hands `hostSession` (and `next`) for it. */
export type SessionRun = {
  stream: RunStream
  config: RunConfig
  /** The run's protocol version with the Worker: the `audit` run event drops `agentId` and `inputSha256` below v4. */
  protocol: number
  /**
   * Records a blocking audit entry durably (the egress's `/audit/`); true only once the Worker answered 204 before
   * `expiresAt` (`monotonicMs()`). The session's hook is acked only on true; anything else denies its call.
   */
  recordAudit: (entry: AuditEntry, expiresAt: number) => Promise<boolean>
  /**
   * The root sends audit entries in the background (app.ts `AuditSender`). The entry of a call that can't propose a write
   * is acked once `take` holds it (when `take` is full, it waits for `recordAudit` like the rest); a call that can propose
   * one always waits for `recordAudit`. The session's terminal event waits for `flush`, and a `finished` (or the interrupt
   * the root sent when an entry was lost) whose entries weren't all stored goes out as `failed` (`AUDIT_LOST_MESSAGE`).
   * Absent or null: every entry is acked only once the Worker stored it.
   */
  audit?: { take(entry: AuditEntry): 'taken' | 'full' | 'lost'; flush(): Promise<boolean> } | null
  /** The session is about to call `query()` (it may change the transcript from here). */
  onQueryStarted: () => void
  /**
   * The run's store result, whenever it comes, even after the run's terminal event (a root-emitted timeout, say):
   * a `checkpoint`'s state, or null for a `mirror_error`. The root carries it in `released`.
   */
  onStoreResult: (checkpoint: { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null } | null) => void
  /**
   * The run's timing so far: `t0` (`monotonicMs()` when the root took its `POST /runs`, sent to the session with the run)
   * and the root's marks before the spawn. The session's `ready` adds `spawn` (a kept process's later run: when its run
   * message went); the session's terminal event carries the rest, and goes to the Worker with these merged in, or without
   * its timing below `SPEED_VERSION`.
   */
  timing: { t0: number; marks: Pick<ContainerMarks, 'spare_wait' | 'user' | 'skills_write'>; toolsRemoved?: KeptFreshWhy; spareWhy?: SpareWhy; coldWhy?: string; coldAsked?: boolean; launchDiffers?: string; boot?: RunBoot }
  /**
   * A kept process's later run (src/server/kept-tools.ts): each tool server's names as the root read them, and whether it
   * gained a tool. Sent with the run; absent on a run on a process of its own.
   */
  toolLists?: ToolListsNow
  /** The session's closed questions (`DROP_CALLS_HEADER`): a fresh process's run leaves them out of what it loads. */
  dropCalls?: string[]
  /** Hears the CLI's tool names a kept process said with its `idle` (none: it said none). */
  onIdleTools?: (tools: CliTools | undefined) => void
  /** Hears the run's first `sdk` event: its CLI is up and has connected its tool servers (a spare's: connected again). */
  onFirstSdk?: () => void
  /**
   * The run streams (the root decided: `SPEED_VERSION` and the `STREAM_LIVE` switch): the session is told so, each live
   * frame it sends goes here with `after` (the last seq stamped when the root read it), and its late title is stamped
   * after the terminal event. Absent or null: the session never streams, and a live message from it breaks the protocol.
   */
  live?: ((frame: LiveWireFrame) => void) | null
}

const STDERR_TAIL = 4096
/** The most stack-frame lines (`    at ...`) from stderr's tail the root logs when a session ends without a terminal event. */
const STACK_LOG_FRAMES = 8
/**
 * A V8 stack frame that ends in a code location: `at <fn> (<location>)` or `at <location>`, the location with no space or
 * parenthesis, then `:line:col`. An indented chat line that merely starts with `at` ("at the meeting at 10:30:45") isn't one.
 */
const STACK_FRAME = /^\s+at (?:[^()]+ \([^()\s]+:\d+:\d+\)|[^()\s]+:\d+:\d+)$/
/**
 * What the root lets wait unsent for a session on fd 4, beyond the run message: the rest is small (interrupt, stop, one
 * answer per audit entry the session sent). A session past it isn't reading: the root ends it as `protocol`.
 */
export const ROOT_TO_SESSION_BACKLOG_BYTES = 64 * 1024

/**
 * The session's deadline for its end phase after a stop, below the grace after which the root kills it: the grace less
 * a fifth (at least a millisecond, at most a second), so the checkpoint and the terminal event have time to reach the root.
 */
export const stopEndWithinMs = (stopGraceMs: number) => Math.max(1, stopGraceMs - Math.max(1, Math.min(1000, Math.floor(stopGraceMs / 5))))

/** A run whose calls ran but whose audit entries didn't all reach the Worker: it fails, whatever the session said. */
export const AUDIT_LOST_MESSAGE = 'the audit record of a tool call could not be stored'

/** The root's own notes on a run for its timing record (`RunTiming`): why no spare or no waiting process was taken, and how the container came up. */
const rootNotes = (t: SessionRun['timing'], spareTaken: boolean) => ({
  ...(t.spareWhy === undefined || spareTaken ? {} : { spare_why: t.spareWhy }),
  ...(t.coldWhy === undefined || t.coldAsked !== true ? {} : { cold_why: t.coldWhy }),
  ...(t.launchDiffers === undefined ? {} : { launch_differs: t.launchDiffers }),
  ...(t.boot === undefined ? {} : { boot: t.boot }),
})

export function hostSession(opts: SessionRun & {
  child: ChildProcess
  stopGraceMs: number
  log: (entry: Record<string, unknown>) => void
  /**
   * The root may keep this process after a clean run (src/session/keep.ts): its first `run` says so, and the session's
   * `idle` after a run's `finished` ends the run with `done` saying `idle` instead of the process ending.
   */
  keep?: boolean
  /**
   * A spare (src/server/kept.ts): on `ready` the session gets this launch (and `keep`, for its first run) instead of a
   * run, and the process goes idle as a kept one does, `done` saying `idle`. Its first `next` is the run that takes it,
   * whose timing says `spare`. The `SessionRun` given with it is a placeholder: its stream must have ended already.
   */
  spare?: Launch
  /** A resumed spare's checkpoint, sent with its launch (src/protocol/local.ts `spare`). */
  spareExpect?: ResumeExpect
  /** The container's memory, read when a session ends without a terminal event (`SessionExit`). Absent: not read. */
  memory?: () => { availableBytes: number | null; totalBytes: number | null }
}): SessionHandle {
  const { child, log } = opts
  let run: SessionRun = opts
  let { stream, config } = opts
  let background = opts.audit ?? null
  /** The session's terminal event, held until the audit entries are flushed; settled once it has gone out. */
  let holding: Promise<void> | null = null
  let held = false
  /** Lines the session sent after its terminal event while that was held: read once it has gone out, as late lines. */
  const afterEnd: LineResult[] = []
  let live = opts.live ?? null
  let runId = stream.runId
  /** The run ended with `finished` and the session said `idle`: until `next`, anything it sends ends it. */
  let idle = false
  let ended: 'ended' | 'idle' | null = null
  /** This run's terminal event that went out was the session's own `finished` (its audit entries all stored). */
  let finishedClean = false
  const fromSession = (child.stdio[3] ?? null) as Readable | null
  const toSession = (child.stdio[4] ?? null) as Duplex | null
  let sentRun = false
  /** The run on this process took it as a spare: its timing says so. */
  let spareTaken = false
  let spawnMark: number | undefined
  /** This run's first `sdk` event was seen (`onFirstSdk`). */
  let sawSdk = false
  let stopping = false
  let interruptPending = false
  let exited = false
  let closed = false
  let killed = false
  let killTimer: NodeJS.Timeout | undefined
  let closeTimer: NodeJS.Timeout | undefined
  let stderrTail = ''
  let stderrBytes = 0
  let stdoutBytes = 0
  /** What the session sent and when it went (`SessionExit`), for an end without a terminal event. */
  let lines = 0
  let lastKind = 0
  let lastLineAt: number | null = null
  let exitAt: number | null = null
  let channelClosedAt: number | null = null
  let killedAt: number | null = null
  const since = () => Math.max(0, Math.round(monotonicMs() - run.timing.t0))
  /** Counts a line as the reader gives it (a held line is read again later, and counts once). */
  const seen = (line: LineResult) => {
    lines++
    lastLineAt = since()
    const type = line.ok ? (line.value as { type?: unknown } | null)?.type : undefined
    const kind = SESSION_LINE_KINDS.indexOf(type as (typeof SESSION_LINE_KINDS)[number])
    lastKind = kind > 0 && kind < SESSION_LINE_KINDS.indexOf('unreadable') ? kind : SESSION_LINE_KINDS.indexOf('unreadable')
  }
  /** What may wait unsent on fd 4: the backlog cap, plus the run message once it is sent. */
  let backlogAllowed = ROOT_TO_SESSION_BACKLOG_BYTES
  let backlogFailed = false
  let resolveDone!: (how: 'ended' | 'idle') => void
  let done = new Promise<'ended' | 'idle'>((r) => (resolveDone = r))
  let resolveExited!: () => void
  const exitedAll = new Promise<void>((r) => (resolveExited = r))
  /** The current run's end, once. */
  const endRun = (how: 'ended' | 'idle') => {
    if (ended !== null) return
    ended = how
    resolveDone(how)
  }

  const killGroup = () => {
    killed = true
    if (child.pid === undefined) return
    if (!exited) killedAt ??= since()
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (e) {
      // ESRCH: the group is already empty.
      if ((e as NodeJS.ErrnoException).code !== 'ESRCH') log({ type: 'session_kill_failed', runId, error: safeError(e) })
    }
  }
  const killAfterGrace = () => {
    if (killTimer === undefined && !exited) killTimer = setTimeout(killGroup, opts.stopGraceMs)
  }
  const send = (m: RootMessage) => {
    if (closed || backlogFailed || !toSession || toSession.destroyed || toSession.writableEnded) return
    // A kept process between runs takes only its next run: a late answer to the last run's entry would end it.
    if (idle && (m.type === 'audit_ack' || m.type === 'audit_nack')) return
    const line = encodeLine(m)
    if (m.type === 'run') backlogAllowed += Buffer.byteLength(line)
    toSession.write(line)
    if (toSession.writableLength > backlogAllowed) {
      backlogFailed = true
      log({ type: 'session_protocol_error', runId, error: `the session is not reading the channel: ${toSession.writableLength} bytes wait unsent` })
      if (!stream.ended) stream.emit({ type: 'failed', reason: 'protocol', message: 'the session stopped reading the runner' })
      killGroup()
    }
  }
  const failProtocol = (error: string) => {
    log({ type: 'session_protocol_error', runId, error: error.slice(0, 500) })
    stream.emit({ type: 'failed', reason: 'protocol', message: 'the session sent a message the runner could not read' })
    killGroup()
  }

  const nack = (id: number, error: string) => send({ type: 'audit_nack', id, error })
  const storeResult = (event: SessionEvent) => {
    if (event.type === 'checkpoint') run.onStoreResult({ mainEntries: event.mainEntries, lastUuid: event.lastUuid, lastUuidIndex: event.lastUuidIndex })
    else if (event.type === 'mirror_error') run.onStoreResult(null)
  }
  const onLine = (line: LineResult) => {
    // A kept process between runs has nothing to say: whatever it sends ends it.
    if (idle) {
      log({ type: opts.spare !== undefined && !spareTaken ? 'spare_session_spoke' : 'kept_session_spoke', runId })
      return killGroup()
    }
    if (holding !== null && !held) return void afterEnd.push(line)
    // A spare's placeholder run has ended from the start: its `ready` is read below, as a run's.
    if (stream.ended && !(opts.spare !== undefined && !sentRun)) {
      // The run is over, but the session may still be running: an audit entry gets its nack at once, so the hook
      // refuses its call now rather than wait out its timeout (and the session can end in time). Its store result is
      // kept for `released`, and so is a query_started; nothing else is read.
      if (!line.ok) return
      const late = parseSessionMessage(line.value)
      if (!late.ok) return
      if (late.message.type === 'idle') {
        // Only from a process the root said it may keep, and only after a clean run; otherwise it ends.
        if (opts.keep !== true || !finishedClean) {
          log({ type: 'session_protocol_error', runId, error: 'idle from a run that cannot be kept' })
          return killGroup()
        }
        idle = true
        clearTimeout(killTimer)
        killTimer = undefined
        run.onIdleTools?.(late.message.tools)
        return endRun('idle')
      }
      if (late.message.type === 'audit') nack(late.message.id, 'the run has ended')
      else if (late.message.type === 'event') {
        storeResult(late.message.event)
        // A streaming run's title comes after its end (core.ts): stamped until the run is released.
        if (late.message.event.type === 'title' && live !== null && run.protocol >= TITLES_VERSION) stream.emitLate(late.message.event)
      }
      // A root timeout can race the first append: the transcript may change, so released must say the query ran.
      else if (late.message.type === 'query_started') run.onQueryStarted()
      return
    }
    if (!line.ok) return failProtocol(line.error)
    const parsed = parseSessionMessage(line.value)
    // The schema's report quotes what the session sent (an event, a tool input, a file name): the log gets fixed text.
    if (!parsed.ok) return failProtocol('a message that fails its schema')
    const m = parsed.message
    if (m.type === 'ready') {
      if (sentRun) return failProtocol('ready sent twice')
      sentRun = true
      spawnMark = Math.max(0, Math.round(monotonicMs() - run.timing.t0))
      // A stop that came first: the session gets the stop only, never the run, and ends without starting a query.
      if (stopping) return send({ type: 'stop', endWithinMs: stopEndWithinMs(opts.stopGraceMs) })
      if (opts.spare !== undefined) {
        send({ type: 'spare', launch: opts.spare, ...(opts.keep === true ? { keep: true } : {}), ...(opts.spareExpect === undefined ? {} : { expect: opts.spareExpect }) })
        idle = true
        return endRun('idle')
      }
      send({ type: 'run', config, previews: run.protocol >= PREVIEWS_VERSION, t0: run.timing.t0, ...(live !== null ? { live: true } : {}), ...(opts.keep === true ? { keep: true } : {}), ...(run.dropCalls === undefined ? {} : { dropCalls: run.dropCalls }) })
      if (interruptPending) send({ type: 'interrupt' })
      return
    }
    if (!sentRun) return failProtocol('an event before ready')
    if (m.type === 'idle') return failProtocol('idle before the run ended')
    if (m.type === 'query_started') return run.onQueryStarted()
    if (m.type === 'live') {
      if (live === null) return failProtocol('a live frame from a run that does not stream')
      return live({ ...m.frame, after: stream.lastSeq ?? 0 })
    }
    if (m.type === 'audit') {
      // It sat in the pipe past the time the hook waits (the root wasn't reading): the call was refused already.
      if (monotonicMs() >= m.expiresAt) return nack(m.id, 'the entry expired before the root read it')
      // Acked only once the Worker holds the entry (its 204); otherwise the session's hook must not let the call run.
      const { id, entry, expiresAt } = m
      // A call that can't propose a write goes once the root holds its entry: nothing is admitted against it, and the
      // flush before the run's end (and before its token is dropped) sends it. Past the cap (`full`) it waits below.
      const taken = background !== null && !proposesWrite(entry.toolName) ? background.take(entry) : null
      if (taken === 'lost') return nack(id, 'an earlier entry was not recorded')
      if (taken === 'taken') {
        stream.emit({ type: 'audit', entry: auditEntryForPeer(entry, run.protocol) })
        return send({ type: 'audit_ack', id })
      }
      const r = run
      // Both answers guarded, as every listener here is: a throw in either would otherwise reject this promise with no
      // one to catch it, and an unhandled rejection ends the root.
      void r.recordAudit(entry, expiresAt).then(
        (ok) => guarded('audit', () => {
          // A kept process that took its next run since: this entry's run is over, and its answer is for no one.
          if (r !== run) return
          if (!ok) return nack(id, 'the Worker did not record the entry')
          // The session's end is held for the flush (`holding`): the run is over for the session, as after `stream.ended`.
          if (stream.ended || holding !== null) return nack(id, 'the run has ended')
          if (monotonicMs() >= expiresAt) return nack(id, 'the entry expired before the Worker recorded it')
          // The trace copy; the durable one is the Worker's.
          stream.emit({ type: 'audit', entry: auditEntryForPeer(entry, run.protocol) })
          send({ type: 'audit_ack', id })
        }),
        () => guarded('audit', () => void (r === run && nack(id, 'the Worker did not record the entry'))),
      )
      return
    }
    let event = m.event
    // A Worker below an event's version doesn't know it (its strict schema would refuse the stream): never sent.
    if (event.type === 'file_preview' && run.protocol < PREVIEWS_VERSION) return
    if (event.type === 'title' && run.protocol < TITLES_VERSION) return
    if (event.type === 'file_saved') {
      const counted = event.parts !== undefined
      event = savedForPeer(event, run.protocol)
      // The session's own log never leaves the container, so the root says why a card will show no count.
      if (event.parts === undefined && COUNTED_TYPES.includes(event.contentType)) log({ type: 'file_uncounted', runId, protocol: run.protocol, why: counted ? 'protocol' : 'unread' })
    }
    storeResult(event)
    if (event.type === 'sdk') {
      if (!sawSdk) {
        sawSdk = true
        run.onFirstSdk?.()
      }
      const capped = capSdkMessage(event.message, SDK_MESSAGE_MAX_BYTES)
      if (capped === null) return failProtocol('an sdk message JSON cannot encode')
      // A stub the session already made fits the cap: it stays marked truncated, so the Worker never reads it as whole.
      event = { ...event, message: capped.message, truncated: event.truncated || capped.truncated }
    }
    if ((event.type === 'finished' || event.type === 'failed') && event.timing !== undefined) {
      // The root's own marks last: the session's word never stands in for them.
      const marks = { ...event.timing.marks, ...run.timing.marks, ...(spawnMark === undefined ? {} : { spawn: spawnMark }) }
      // Whether a spare served the run is the root's word too.
      const { spare: _said, ...said } = event.timing
      // So is why this run started fresh: the chat's kept process ended for a tool removed from a list, or anything else.
      const { tools_removed: _removed, cold_why: _cold, ...rest } = said
      event = terminalForPeer({ ...event, timing: { ...rest, marks, ...(spareTaken ? { spare: true as const } : {}), ...(run.timing.toolsRemoved === undefined ? {} : { tools_removed: run.timing.toolsRemoved }), ...rootNotes(run.timing, spareTaken) } }, run.protocol)
    }
    if ((event.type === 'finished' || event.type === 'failed') && background !== null) {
      const terminal = event
      // A flush that throws stored nothing for sure: the run fails as for a lost entry.
      holding = background
        .flush()
        .catch(() => false)
        .then((stored) => {
          guarded('end', () => {
            const { timing } = terminal
            // An interrupt here may be the root's own, sent when an entry was lost (app.ts `onLost`): the end says why.
            const kept = stored || (terminal.type === 'failed' && terminal.reason !== 'interrupted')
            if (kept && stream.emit(terminal) !== null) finishedClean = terminal.type === 'finished'
            else if (!kept) stream.emit({ type: 'failed', reason: 'protocol', message: AUDIT_LOST_MESSAGE, ...(timing === undefined ? {} : { timing }) })
            if (stream.ended) killAfterGrace()
          })
          held = true
          for (const late of afterEnd.splice(0)) guarded('read', () => onLine(late))
        })
      return
    }
    if (stream.emit(event) !== null && event.type === 'finished') finishedClean = true
    if (stream.ended) killAfterGrace()
  }

  // The safety net: nothing a session sends may throw out of these listeners (an uncaught throw there would end the
  // root and every run on it). Whatever slips past the checks above ends this session only, as `protocol`.
  const guarded = (what: string, fn: () => void) => {
    try {
      fn()
    } catch (e) {
      if (stream.ended) return void log({ type: 'session_listener_failed', runId, what, error: safeError(e) })
      failProtocol(`${what}: ${safeError(e)}`)
    }
  }

  const reader = new LineReader(LOCAL_LINE_MAX_BYTES)
  fromSession?.on('data', (chunk: Buffer) =>
    guarded('read', () => {
      for (const line of reader.push(chunk)) {
        seen(line)
        onLine(line)
      }
    }),
  )
  fromSession?.on('end', () =>
    guarded('read', () => {
      for (const line of reader.end()) {
        seen(line)
        onLine(line)
      }
    }),
  )
  // fd 3 closed (a clean end, every line read; or an error, ECONNRESET say) with no terminal event: the session can't
  // be heard any more. Its group is killed; the child's `close` then ends the run. Diagnostic only: a session that
  // closes fd 3 and then exits on its own races this kill, so the crash log's `how` may read SIGKILL for it.
  fromSession?.on('close', () => {
    channelClosedAt ??= since()
    if ((!stream.ended && holding === null) || idle) killGroup()
  })
  // Pipe errors are logged, one listener per socket; the run's end comes from `close`. A write that fails on fd 4
  // (EPIPE once the session is gone) breaks fd 4 only: fd 3 is still read to its end.
  fromSession?.on('error', (e) => log({ type: 'session_pipe_error', runId, fd: 3, error: safeError(e) }))
  toSession?.on('error', (e) => log({ type: 'session_pipe_error', runId, fd: 4, error: safeError(e) }))
  // Nothing comes to the root on fd 4; read it anyway, so its end is seen and it closes with the session.
  toSession?.resume()
  // Only stderr's tail is kept, for the crash log's stack frames: the session's stdout can hold anything it printed (chat content, a
  // tool's output), and Node's crash trace goes to stderr. stdout is drained, so it never blocks the session, and
  // counted.
  child.stdout?.on('data', (d: Buffer) => (stdoutBytes += d.length))
  child.stderr?.on('data', (d: Buffer) => {
    stderrBytes += d.length
    stderrTail = (stderrTail + d.toString('utf8')).slice(-STDERR_TAIL)
  })

  /** `how`: the exit code or signal, as the log and the end's message say it. */
  const finish = (code: number | null, signal: NodeJS.Signals | null, how: string = signal ?? `code ${code}`) => {
    if (closed) return
    // A terminal event held for the audit flush goes out first: the end is decided after it.
    if (holding !== null && !held) return void holding.then(() => finish(code, signal, how))
    closed = true
    clearTimeout(killTimer)
    clearTimeout(closeTimer)
    if (!stream.ended) {
      // No text from the session reaches the log: stderr can hold chat content (an error that quotes a message or a
      // tool's output). It gives its byte count and the first stack-frame lines of its tail (code locations, each cut
      // to 200 chars); stdout gives its byte count only. `how` is the exit code or signal.
      const stack = stderrTail
        .split('\n')
        .filter((l) => STACK_FRAME.test(l))
        .slice(0, STACK_LOG_FRAMES)
        .map((l) => l.slice(0, 200))
      const memory = opts.memory?.() ?? { availableBytes: null, totalBytes: null }
      const exit: SessionExit = {
        code,
        signal: signal === null ? null : (constants.signals[signal] ?? null),
        exit_ms: exitAt,
        channel_closed_ms: channelClosedAt,
        killed_ms: killedAt,
        last_line_ms: lastLineAt,
        lines,
        last_kind: lastKind,
        stderr_bytes: stderrBytes,
        stdout_bytes: stdoutBytes,
        mem_available_bytes: memory.availableBytes,
        mem_total_bytes: memory.totalBytes,
      }
      log({
        type: 'session_exit', runId, how, stderrBytes, stack, stdoutBytes, code, signal, exitMs: exitAt, channelClosedMs: channelClosedAt, killedMs: killedAt,
        lastLineMs: lastLineAt, lines, lastKind: SESSION_LINE_KINDS[lastKind], memAvailableBytes: memory.availableBytes, memTotalBytes: memory.totalBytes,
      })
      // The end the root makes carries the root's marks and how the session ended, for a Worker that takes timing.
      const marks = { ...run.timing.marks, ...(spawnMark === undefined ? {} : { spawn: spawnMark }), end: since() }
      const timing = { marks, sdk: {}, tools: [], exit, ...(spareTaken ? { spare: true as const } : {}), ...rootNotes(run.timing, spareTaken) }
      const end: Extract<SessionEvent, { type: 'failed' }> = stopping
        ? { type: 'failed', reason: 'stopped', message: 'stopped', timing }
        : { type: 'failed', reason: 'session_crashed', message: `the session process ended (${how})`, timing }
      stream.emit(terminalForPeer(end, run.protocol))
    }
    killGroup()
    endRun('ended')
    resolveExited()
  }

  child.on('error', (e) => {
    log({ type: 'session_error', runId, error: safeError(e) })
    if (child.pid === undefined) {
      // It never started: no exit follows, and the pipes may never close.
      for (const s of child.stdio) s?.destroy()
      finish(null, null, 'never started')
    } else killGroup()
  })

  child.on('exit', () => {
    exited = true
    exitAt = since()
    clearTimeout(killTimer)
    // Leftovers in the session's group die now; their copies of its pipes close with them.
    killGroup()
    // What the session sent is read now, whatever the Worker's pace (pause is a no-op from here on): it is bounded by
    // the kernel's buffer (fds 3 and 4 aren't inherited, so no one else adds to it), and the grace below must never cut
    // off unread events.
    fromSession?.resume()
    // A process outside the group can still hold a pipe open; don't wait on it past the grace.
    closeTimer = setTimeout(() => {
      for (const s of child.stdio) s?.destroy()
    }, opts.stopGraceMs)
  })

  // `close` comes after the exit and once every pipe has closed, so every line the session sent has been read: the
  // terminal event is decided here, not on `exit`.
  child.on('close', (code, signal) => {
    // Node says so from inside the last pipe's own `close`, ahead of that pipe's listener above: when fd 3 was the last
    // to close, its close is now, and the exit record would otherwise go out without it.
    if (fromSession) channelClosedAt ??= since()
    finish(code, signal)
  })

  const alive = () => !closed && !exited && !killed && toSession !== null && !toSession.destroyed
  return {
    get done() {
      return done
    },
    exited: exitedAll,
    get alive() {
      return alive()
    },
    next(next: SessionRun) {
      if (!idle || !alive()) throw new Error('next: the session is not waiting for a run')
      // The spare's first run takes it; any later run is a kept process's.
      spareTaken = opts.spare !== undefined && !spareTaken && run === opts
      run = next
      ;({ stream, config } = next)
      background = next.audit ?? null
      live = next.live ?? null
      runId = stream.runId
      holding = null
      held = false
      sawSdk = false
      afterEnd.length = 0
      // How the process ends is told against this run: its lines from here on (the times are this run's already).
      lines = 0
      lastKind = 0
      lastLineAt = null
      idle = false
      ended = null
      finishedClean = false
      stopping = false
      interruptPending = false
      backlogAllowed = ROOT_TO_SESSION_BACKLOG_BYTES
      done = new Promise<'ended' | 'idle'>((r) => (resolveDone = r))
      spawnMark = Math.max(0, Math.round(monotonicMs() - run.timing.t0))
      send({ type: 'run', config, previews: run.protocol >= PREVIEWS_VERSION, t0: run.timing.t0, ...(live !== null ? { live: true } : {}), ...(run.toolLists === undefined ? {} : { toolLists: run.toolLists }) })
      fromSession?.resume()
    },
    kill() {
      // Once it has exited its group id may be another's.
      if (!exited) killGroup()
    },
    interrupt() {
      if (closed || stream.ended) return
      if (sentRun) send({ type: 'interrupt' })
      else interruptPending = true
    },
    stop() {
      if (closed) return
      stopping = true
      if (sentRun) send({ type: 'stop', endWithinMs: stopEndWithinMs(opts.stopGraceMs) })
      killAfterGrace()
    },
    pause: () => {
      if (!exited) fromSession?.pause()
    },
    resume: () => fromSession?.resume(),
  }
}
