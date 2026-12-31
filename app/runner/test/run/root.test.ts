// The root runner against real session processes (fixtures speaking the local channel), through its HTTP API.
// Ways it could fail, written first:
// - a session that crashes, or sends garbage, takes the root down or leaves its run without an end (or with two ends);
// - two sessions' events cross into each other's streams, or a stream's seq has a gap or a repeat;
// - the run token reaches the session: its env, argv, the run message, or a file it writes; or a log line;
// - a request with an unaccepted protocol version is served; the previous version is refused;
// - an oversized SDK message is passed through whole;
// - a stop never ends a session that ignores it;
// - a run raced by a stop or a crash ends twice, or with a seq gap;
// - /health doesn't show how many session users the guards took out of the pool (a draining pool goes unseen).
// - after a timeout ends the stream, the session's files pass still uploads files the stream never names.
// - a session that touches process.stdin (as the SDK does on import) can't reach the root (the old channel on fds 0
//   and 1 died with `open EEXIST`); a write to stdout is read as the channel; a session that closes its channel (fd 3)
//   and keeps running holds its run open; a crash's log loses the stack trace past the first 200 chars.
// - a root write that fails once the session has gone (an ack or nack, an interrupt, a stop) takes the session's unread
//   last events and its finished with it (one socket both ways: Node destroys it, read side included, on a write error);
// - a root write that really fails on a still-open fd 4 (EPIPE) breaks fd 3 too, or is logged more than once;
// - a session that has sent everything and exited, behind a slow egress, is cut off after the grace (`session_crashed`
//   with its events unread);
// - a channel that breaks (an error, no clean end) leaves the session running until the run's timeout; a pipe error is
//   logged twice;
// - a session that never reads what the root sends makes the root buffer without bound;
// - the crash log carries what the session printed on stdout (chat text), or a stdout flood blocks the session;
// - a session that ends without its end event leaves no trace of how (its exit code or signal, when its channel closed,
//   what it said last), or that record carries anything but numbers, or reaches a Worker below SPEED_VERSION.
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { PassThrough, type Readable, type Writable } from 'node:stream'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect } from 'vitest'
import { ACCEPTED_VERSIONS, DROP_CALLS_HEADER, Health, PROMPT_MAX_CHARS, PROTOCOL_HEADER, PROTOCOL_VERSION, PUSH_BUFFER_MAX_BYTES, ProtocolInfo, NO_FILES_VERSION, RunTiming, SESSION_LINE_KINDS, SPEED_VERSION, TOOL_STAMP_VERSION, type RunEvent } from '../../../shared/protocol/index.ts'
import { SessionMessage, monotonicMs } from '../../src/protocol/local.ts'
import { expectOneEnd, heldRunTimeout, openRun, post, postRun, protocolHeaders, runStart, startTestRoot, waitFor, type TestRoot } from './support/root-client.ts'
import { cleanup, gate, spawnFixture, testSessionUsers } from './support/test-seams.ts'
import { createSessionHost } from '../../src/guards/host.ts'
import { createSessionPool } from '../../src/guards/users.ts'
import { LOCAL_LINE_MAX_BYTES, encodeLine } from '../../src/protocol/ndjson.ts'
import { LINGER_MS, realTimers, type Timers } from '../../src/server/pusher.ts'
import { RunStream } from '../../src/server/run-stream.ts'
import { hostSession, stopEndWithinMs, type SessionHandle } from '../../src/server/session-host.ts'
import { sessionEnv } from '../../src/session/env.ts'

let root: TestRoot
beforeEach(async () => {
  root = await startTestRoot(spawnFixture('fake-session.ts'))
})
afterEach(async () => {
  await root.close()
})

/** The root's end of a session's channel to the root (fd 3). */
const channelOf = (child: ChildProcess) => child.stdio[3] as Readable

/** Whether any process of the group led by `pid` is left. */
const groupAlive = (pid: number) => {
  try {
    process.kill(-pid, 0)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw e
  }
}

async function stillServes() {
  const res = await fetch(`${root.url}/health`)
  expect(res.status).toBe(200)
  expect(((await res.json()) as { ok: boolean }).ok).toBe(true)
}

describe('health', () => {
  it("shows the guards' count of quarantined session users, as it stands at each call", async () => {
    let quarantined = 0
    const counting = await startTestRoot(spawnFixture('fake-session.ts'), { users: { ...testSessionUsers(), quarantined: () => quarantined } })
    try {
      const health = async () => Health.parse(await (await fetch(`${counting.url}/health`)).json())
      expect((await health()).quarantinedUsers).toBe(0)
      quarantined = 3
      expect(await health()).toMatchObject({ ok: true, quarantinedUsers: 3 })
    } finally {
      await counting.close()
    }
  })
})

describe('a full work disk', () => {
  it('refuses the start as unavailable before it is taken, and no session starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-test-full-'))
    const workRoot = join(dir, 'work')
    mkdirSync(workRoot)
    chmodSync(workRoot, 0o711)
    mkdirSync(join(dir, 'users'))
    const host = createSessionHost({
      workRoot,
      usersRoot: join(dir, 'users'),
      poolUids: new Set(),
      rootUid: process.getuid!(),
      chown: async () => {},
      lchown: async () => {},
      sharedWritable: [],
      procDir: join(dir, 'proc'),
      listProcs: async () => [],
      killAsUser: async () => {},
      runAsUser: async () => ({ code: 0, stdout: '' }),
      runAsRoot: async () => ({ code: 0, stdout: '' }),
      freeBytes: async () => 0,
    })
    const pool = createSessionPool([{ user: 's00', uid: 30000, gid: 30000 }], host, () => {})
    let spawned = 0
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: () => spawned++ }), { users: { ...testSessionUsers(), allocate: pool.allocate } })
    try {
      const res = await fetch(`${own.url}/runs`, { method: 'POST', headers: protocolHeaders, body: JSON.stringify(runStart()) })
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'could not set up the session user' })
      expect([spawned, own.liveCount(), pool.state().free]).toEqual([0, 0, [30000]])
      expect(own.logs).toContainEqual(expect.objectContaining({ type: 'session_user_failed', error: 'DiskFullError' }))
    } finally {
      await own.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a session that misbehaves', () => {
  it.each([
    ['crash', 'session_crashed'],
    ['garbage', 'protocol'],
    ['bad-event', 'protocol'],
    ['raw-garbage', 'protocol'],
    ['oversized', 'protocol'],
    ['deep', 'protocol'],
  ])('%s: one failed event (%s) and the root stays up', async (prompt, reason) => {
    const events = await postRun(root, runStart({ prompt }))
    expectOneEnd(events)
    expect(events.at(-1)).toMatchObject({ type: 'failed', reason })
    await stillServes()
    expect(root.liveCount()).toBe(0)
  })

  it('a session that closes the channel (fd 3) early and keeps running: one failed event (session_crashed), its group killed', async () => {
    const spawned: ChildProcess[] = []
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }))
    try {
      const events = await postRun(own, runStart({ prompt: 'close-channel' }))
      expectOneEnd(events)
      expect(events.find((e) => e.type === 'sdk')).toMatchObject({ message: { marker: 'before-close' } })
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed' })
      // The run ends only after the process has exited (killed: it never ends on its own) and its group is gone.
      const child = spawned[0]!
      expect([child.exitCode, child.signalCode]).toEqual([null, 'SIGKILL'])
      expect(groupAlive(child.pid!)).toBe(false)
      expect(own.liveCount()).toBe(0)
    } finally {
      await own.close()
    }
  })

  it('a channel that breaks with an error (no clean end) kills the session at once: one session_crashed, one pipe error logged', async () => {
    const spawned: ChildProcess[] = []
    // A run timeout far past the test's own: only the kill on the channel's close can end this run in time.
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { runTimeoutMs: 120_000 })
    try {
      const start = runStart({ prompt: 'hang' })
      const run = openRun(own, start)
      // From here the session can't end on its own. One that has no run yet does, as soon as its channel closes (nothing
      // holds it), and whether that or the root's kill comes first is the machine's order.
      await waitFor(() => spawned.length === 1 && existsSync(join(own.users.dirs.get(start.chatId)!, 'got-run')), 'the session has its run')
      // What ECONNRESET does on Linux (the peer closed with data unread): an error on the channel, never an end.
      channelOf(spawned[0]!).destroy(new Error('read ECONNRESET'))
      // The kill that follows can reset fd 4 too, on some runs only: planted, so every run has it.
      ;(spawned[0]!.stdio[4] as Writable).destroy(new Error('write EPIPE'))
      const events = await run.done
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed' })
      expect(spawned[0]!.signalCode).toBe('SIGKILL')
      const pipeErrors = own.logs.filter((l) => l.type === 'session_pipe_error' && l.runId === start.runId)
      expect(pipeErrors.filter((l) => l.fd === 3)).toHaveLength(1)
      expect(pipeErrors.filter((l) => l.fd !== 3 && l.fd !== 4)).toEqual([])
    } finally {
      await own.close()
    }
  }, 30_000)

  // What this proves: after a stop, a channel close with no terminal event kills the session well before the grace,
  // and the run ends `stopped`. It passes whether the kill comes on fd 3's `end` or its `close`; the channel-error test
  // above is the guard for `close` (an error, no end).
  it('a stop, then the session closes its channel with no terminal event: killed well before the grace, the run ends as stopped', async () => {
    const spawned: ChildProcess[] = []
    // A grace far past the test's own: only the kill on the channel's close can end this run in time.
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { stopGraceMs: 120_000 })
    try {
      const start = runStart({ prompt: 'close-on-stop' })
      const run = openRun(own, start)
      await waitFor(() => spawned.length === 1 && existsSync(join(own.users.dirs.get(start.chatId)!, 'got-run')), 'the session has its run')
      expect(await post(own, `/runs/${start.runId}/stop`)).toBe(202)
      const events = await run.done
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'stopped' })
      expect(spawned[0]!.signalCode).toBe('SIGKILL')
    } finally {
      await own.close()
    }
  }, 30_000)

  it('a session that never reads what the root sends: past the cap, the root ends it as protocol and kills it', async () => {
    const spawned: ChildProcess[] = []
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { runTimeoutMs: 120_000 })
    try {
      const start = runStart({ prompt: 'audit-flood' })
      const events = await postRun(own, start)
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'protocol' })
      expect(spawned[0]!.signalCode).toBe('SIGKILL')
      expect(own.logs).toContainEqual(expect.objectContaining({ type: 'session_protocol_error', runId: start.runId, error: expect.stringMatching(/not reading/) }))
      await waitFor(() => own.liveCount() === 0)
    } finally {
      await own.close()
    }
  }, 30_000)

  it('a stray write to stdout never reaches the channel: the run finishes; a concurrent session finishes', async () => {
    const [stray, other] = await Promise.all([postRun(root, runStart({ prompt: 'stray-stdout' })), postRun(root, runStart({ prompt: 'echo:m:3' }))])
    expectOneEnd(stray!)
    expect(stray!.at(-1)?.type).toBe('finished')
    expectOneEnd(other!)
    expect(other!.at(-1)?.type).toBe('finished')
    await stillServes()
  })

  it('a well-formed event written to stdout is never read as the channel: only the fd 3 events count', async () => {
    const events = await postRun(root, runStart({ prompt: 'stdout-forgery' }))
    expectOneEnd(events)
    expect(events.find((e) => e.type === 'sdk')).toMatchObject({ message: { marker: 'after-forgery' } })
    expect(events.at(-1)).toMatchObject({ type: 'finished', costUsd: 0 })
  })

  it("the start's closed questions reach the session with its run; a start with none says nothing", async () => {
    const said = async (headers: Record<string, string>, n: number) => {
      const events = await postRun(root, runStart({ prompt: 'drop-calls', runId: `run-drop-${n}`, chatId: `chat-drop-${n}` }), PROTOCOL_VERSION, headers)
      return events.find((e) => e.type === 'sdk')
    }
    expect(await said({ [DROP_CALLS_HEADER]: 'toolu_a,toolu%2Cb' }, 1)).toMatchObject({ message: { dropCalls: ['toolu_a', 'toolu,b'] } })
    expect(await said({}, 2)).toMatchObject({ message: { dropCalls: null } })
  })

  it('a session that touches process.stdin, stdout and stderr (as the SDK does on import) still talks to the root', async () => {
    const events = await postRun(root, runStart({ prompt: 'process-stdio' }))
    expectOneEnd(events)
    // stdin is /dev/null: it ends at once, with nothing in it.
    expect(events.find((e) => e.type === 'sdk')).toMatchObject({ message: { type: 'stdio', stdinBytes: 0 } })
    expect(events.at(-1)?.type).toBe('finished')
  })

  it("a crash logs stderr's size and nothing of its text but stack frames: no chat content reaches the log", async () => {
    for (const bytes of [1500, 6000]) {
      root.logs.length = 0
      const events = await postRun(root, runStart({ prompt: `crash-loud:${bytes}` }))
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed' })
      const exit = root.logs.find((l) => l.type === 'session_exit') as Record<string, unknown>
      // At least what it wrote: Node may add a runtime warning of its own.
      expect(exit.stderrBytes).toBeGreaterThanOrEqual(bytes)
      expect(exit.how).toBe('code 3')
      expect(exit.stack).toEqual([])
      expect(exit.stdoutBytes).toBe(0)
      expect(JSON.stringify(root.logs)).not.toContain('xxx')
    }
  })

  it('a crash whose stderr carries chat text logs at most 8 stack frames and never the text', async () => {
    root.logs.length = 0
    const events = await postRun(root, runStart({ prompt: 'crash-canary' }))
    expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed' })
    const exit = root.logs.find((l) => l.type === 'session_exit') as Record<string, unknown>
    expect(exit.stack).toEqual(Array.from({ length: 8 }, (_, i) => `    at f${i} (file:///s.js:${i}:1)`))
    expect(JSON.stringify(root.logs)).not.toContain('CHAT-CANARY')
  })

  it('a crash after printing only on stdout: the log counts the stdout bytes and carries none of its text', async () => {
    const events = await postRun(root, runStart({ prompt: 'crash-stdout:5000' }))
    expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'session_crashed' })
    const exit = root.logs.find((l) => l.type === 'session_exit') as { stdoutBytes: number }
    expect(exit.stdoutBytes).toBe(5000)
    expect(JSON.stringify(root.logs)).not.toContain('STDOUT-TEXT')
  })

  it("a crash's end says how the session ended (numbers only), and a Worker below SPEED_VERSION gets none of it", async () => {
    const events = await postRun(root, runStart({ prompt: 'crash-after:2' }), SPEED_VERSION)
    const end = events.at(-1)
    expect(end).toMatchObject({ type: 'failed', reason: 'session_crashed' })
    const timing = RunTiming.parse((end as { timing?: unknown }).timing)
    // `ready` and two events, the last line an event; the test root reads no memory.
    expect(timing.exit).toMatchObject({ lines: 3, last_kind: SESSION_LINE_KINDS.indexOf('event'), mem_available_bytes: null, mem_total_bytes: null })
    const exit = timing.exit!
    // Its own exit code, or the root's kill when its channel closed first: then the record says the root killed it.
    if (exit.code === 3) expect(exit.signal).toBeNull()
    else expect(exit).toMatchObject({ code: null, signal: 9, killed_ms: expect.any(Number) })
    for (const at of [exit.exit_ms, exit.channel_closed_ms, exit.last_line_ms]) expect(at).toBeTypeOf('number')
    expect(exit.last_line_ms!).toBeLessThanOrEqual(timing.marks.end!)
    expect(timing.marks).toMatchObject({ user: expect.any(Number), skills_write: expect.any(Number), spawn: expect.any(Number) })
    expect(root.logs.find((l) => l.type === 'session_exit')).toMatchObject({ code: exit.code, signal: exit.code === 3 ? null : 'SIGKILL', lines: 3, lastKind: 'event' })
    // Below SPEED_VERSION is no longer spoken: such a Worker's start is refused before a session runs.
    const older = await fetch(`${root.url}/runs`, { method: 'POST', headers: { ...protocolHeaders, [PROTOCOL_HEADER]: String(SPEED_VERSION - 1) }, body: JSON.stringify(runStart({ prompt: 'crash-after:2' })) })
    expect(older.status).toBe(426)
    await older.body?.cancel()
  })

  it('every line kind a session can send has its own code in the end record, so none reads as unreadable', () => {
    const types = SessionMessage.options.map((o) => o.shape.type.value)
    for (const t of types) expect(SESSION_LINE_KINDS, t).toContain(t)
    expect(SESSION_LINE_KINDS.filter((k) => k !== 'none' && k !== 'unreadable').toSorted()).toEqual([...types].toSorted())
  })

  it('a session killed from outside: its end names the signal by number', async () => {
    let child: ChildProcess | undefined
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => (child = c) }))
    try {
      const start = runStart({ prompt: 'hang' })
      const run = openRun(own, start, SPEED_VERSION)
      await waitFor(() => child !== undefined, 'the session spawned')
      child!.kill('SIGKILL')
      const end = (await run.done).at(-1) as { timing?: unknown }
      expect(end).toMatchObject({ type: 'failed', reason: 'session_crashed', message: 'the session process ended (SIGKILL)' })
      const exit = RunTiming.parse(end.timing).exit
      expect(exit).toMatchObject({ code: null, signal: 9 })
      // The root never killed it before its channel closed. Whether its channel's close or its exit reaches the root
      // first is the OS's order: a close first is killed at once (`SessionExit`), so `killed_ms` is null or that close.
      if (exit?.killed_ms !== null) expect(exit?.killed_ms).toBeGreaterThanOrEqual(exit?.channel_closed_ms ?? Infinity)
    } finally {
      await own.close()
    }
  })

  it('a session flooding stdout (past 64 KB) is never blocked by it: the run finishes', async () => {
    const events = await postRun(root, runStart({ prompt: `stdout-flood:${1024 * 1024}` }))
    expectOneEnd(events)
    expect(events.at(-1)?.type).toBe('finished')
  })

  it('console output in the session goes to stderr, never the channel', async () => {
    const events = await postRun(root, runStart({ prompt: 'console-log' }))
    expectOneEnd(events)
    expect(events.at(-1)?.type).toBe('finished')
  })

  it('a session that ignores stop is killed after the grace and ends as stopped', async () => {
    const short = await startTestRoot(spawnFixture('fake-session.ts'), { stopGraceMs: 50 })
    try {
      const start = runStart({ prompt: 'hang' })
      const pending = postRun(short, start)
      await waitFor(() => short.liveCount() === 1)
      const res = await fetch(`${short.url}/runs/${start.runId}/stop`, { method: 'POST', headers: protocolHeaders })
      expect(res.status).toBe(202)
      const events = await pending
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'stopped' })
    } finally {
      await short.close()
    }
  })

  it('a session that obeys stop ends with its own stopped event', async () => {
    const start = runStart({ prompt: 'obey-stop' })
    const pending = postRun(root, start)
    // The stop goes to a session that has its run. Sent sooner, it starts the grace before the process is up, and one
    // slow to start is killed without having seen the stop.
    await waitFor(() => {
      const dir = root.users.dirs.get(start.chatId)
      return dir !== undefined && existsSync(join(dir, 'got-run'))
    }, 'the session has its run')
    await fetch(`${root.url}/runs/${start.runId}/stop`, { method: 'POST', headers: protocolHeaders })
    const events = await pending
    expectOneEnd(events)
    expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'stopped' })
    // The stop carries the session's end-phase deadline, below the root's grace (2000 ms here).
    expect(JSON.parse(readFileSync(join(root.users.dirs.get(start.chatId)!, 'stop-message.json'), 'utf8'))).toEqual({ type: 'stop', endWithinMs: stopEndWithinMs(2000) })
  })

  it.prop([fc.integer({ min: 2, max: 600_000 })])("the session's end-phase deadline is below the grace, and at least a millisecond", (grace) => {
    const within = stopEndWithinMs(grace)
    expect(within).toBeGreaterThanOrEqual(1)
    expect(within).toBeLessThan(grace)
  })

  it('a run over its time limit ends with timeout', async () => {
    const timeout = heldRunTimeout()
    const short = await startTestRoot(spawnFixture('fake-session.ts'), { runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers, stopGraceMs: 50 })
    try {
      const run = openRun(short, runStart({ prompt: 'hang' }))
      await waitFor(() => timeout.armed() === 1, 'the run timeout armed')
      timeout.fire()
      const events = await run.done
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'timeout' })
    } finally {
      await short.close()
    }
  })
})

describe('a root write that fails once the session has gone', () => {
  // The session writes its last events and finished and closes its channel while the root isn't reading fd 3: fd 4 at
  // once, fd 3 once its tail is flushed. With fd 4 closed and the tail unread on fd 3, the root writes (an ack
  // for an audit entry at the head of that tail, or an interrupt). Either the root has already seen fd 4's end and
  // skips the write (`fd 4 ended`), or it hasn't (the test stops its reads on fd 4) and the write really fails on a
  // still-open fd 4, EPIPE (`fd 4 open`). Either way the tail must still be read, whole.
  // What it needs: unread data on fd 3 when the root writes, nothing more. The session never needs buffer room: what
  // the kernel won't take waits in the session's own buffer, and it exits only once all of it has been flushed, after
  // the root reads again. So no buffer size (the root's, the kernel's) can turn this into a timeout. The tail must be
  // past all the root can hold while paused: a paused socket keeps reading until it holds a high-water mark (64 KB), and
  // the read that crosses it adds up to 64 KB more, so just under 128 KB. A tail that fits would put the session's
  // `finished` in the same read as the audit entry: the run ends before the Worker's answer, which then goes out as a
  // nack for an ended run and the trace never gets the entry. 60 events of about 4 KB (240 KB) are past that, so the
  // `finished` is always read after the entry has been answered.
  // The session exits only after the root reads again: at its exit Node resumes every stdio stream of the child
  // (flushStdio), which would undo the test's pause.
  it.each([
    ['interrupt', 'fd 4 ended'],
    ['ack', 'fd 4 ended'],
    ['interrupt', 'fd 4 open'],
    ['ack', 'fd 4 open'],
  ] as const)('%s, %s: the run still ends finished, with every event', async (how, fd4) => {
    const spawned: ChildProcess[] = []
    // A grace past the test's own: the pipes the session left aren't destroyed under the test.
    const own = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { stopGraceMs: 60_000 })
    try {
      const n = 60
      const first = how === 'ack' ? 'audit' : 'none'
      const start = runStart({ prompt: `last-words:${n}:4000:${first}` })
      const run = openRun(own, start)
      const dir = () => own.users.dirs.get(start.chatId)!
      await waitFor(() => spawned.length === 1 && existsSync(join(dir(), 'got-run')), 'the session has its run')
      const child = spawned[0]!
      const channel = channelOf(child)
      const toSession = child.stdio[4] as Writable
      channel.pause()
      // Below the stream: libuv stops reading fd 4, so the root never sees its end and the socket stays open to write.
      if (fd4 === 'fd 4 open') (toSession as unknown as { _handle: { readStop(): number } })._handle.readStop()
      child.kill('SIGUSR2')
      await waitFor(() => existsSync(join(dir(), 'fd4-closed')), 'the session closed fd 4')
      await waitFor(() => channel.readableLength > 0, 'unread data on fd 3')
      if (fd4 === 'fd 4 ended') await waitFor(() => toSession.writableEnded || toSession.destroyed, "the root has seen fd 4's end")
      else expect(toSession.writableEnded || toSession.destroyed).toBe(false)
      if (how === 'interrupt') expect(await post(own, `/runs/${start.runId}/interrupt`)).toBe(202)
      // The premise (see above), checked in the state the race depends on, with no await between this and the resume: the
      // tail is more than the root could take into its own buffer, so `finished` is still unread.
      expect(channel.readableLength).toBeLessThan(n * 4000)
      channel.resume()
      await waitFor(() => existsSync(join(dir(), 'closed')), 'the session flushed and closed fd 3')
      const exited = new Promise<[number | null, NodeJS.Signals | null]>((r) => child.once('exit', (code, signal) => r([code, signal])))
      child.kill('SIGUSR2')
      expect(await exited).toEqual([0, null])
      const events = await run.done
      expectOneEnd(events)
      expect(events.filter((e) => e.type === 'sdk').map((e) => (e.type === 'sdk' ? e.message.i : null))).toEqual(Array.from({ length: n }, (_, i) => i))
      expect(events.at(-1)?.type).toBe('finished')
      if (how === 'ack') expect(events.filter((e) => e.type === 'audit')).toHaveLength(1)
      else expect(events.filter((e) => e.type === 'audit')).toEqual([])
      const pipeErrors = own.logs.filter((l) => l.type === 'session_pipe_error' && l.runId === start.runId)
      if (fd4 === 'fd 4 ended') expect(pipeErrors).toEqual([])
      // The failed write, logged once (one error listener per socket), on fd 4 only.
      else expect(pipeErrors).toEqual([expect.objectContaining({ fd: 4, error: expect.stringMatching(/EPIPE|ECONNRESET/) })])
    } finally {
      await own.close()
    }
  }, 30_000)
})

describe('a Worker that reads slowly', () => {
  // The root pauses fd 3 behind a slow Worker. A session that has sent everything and exited must still be read to its
  // end: the grace after its exit only bounds a process outside its group that holds a pipe, never unread events.
  it("the root paused through the session's exit, past the grace: the run still ends finished, with every event", async () => {
    const users = testSessionUsers()
    const spawned: ChildProcess[] = []
    try {
      const user = await users.allocate('slow-worker')
      const child = spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) })(user, sessionEnv(user, 9))
      const channel = channelOf(child)
      // All of it fits in what the root takes into its own buffer while paused (it reads until that is full), so the
      // session can flush it and exit with the root paused, whatever the kernel's buffers hold. Sent in two halves, so
      // the root holds it as at least two reads: one read handed on (and paused again) must leave the other unread.
      const n = 8
      const bytes = Math.floor(channel.readableHighWaterMark / 2 / n)
      const { runToken: _token, ...config } = runStart({ prompt: `split-words:${n}:${bytes}` })
      const events: RunEvent[] = []
      const logs: Record<string, unknown>[] = []
      // A Worker whose response never drains: every event written pauses the session again, as the root does.
      let slow = false
      let handle: SessionHandle | undefined
      const stream = new RunStream(config.runId, (e) => {
        events.push(e)
        if (slow) handle?.pause()
      })
      stream.emit({ type: 'started', sessionId: config.sessionId, resume: config.resume })
      handle = hostSession({ child, stream, config, protocol: PROTOCOL_VERSION, stopGraceMs: 200, log: (l) => logs.push(l), recordAudit: async () => true, onQueryStarted: () => {}, onStoreResult: () => {}, timing: { t0: 0, marks: {} } })
      await waitFor(() => existsSync(join(user.workDir, 'got-run')), 'the session has its run')
      slow = true
      handle.pause()
      child.kill('SIGUSR2')
      await waitFor(() => channel.readableLength > 0, "the first half in the root's buffer")
      child.kill('SIGUSR2')
      await handle.done
      expectOneEnd(events)
      expect(events.filter((e) => e.type === 'sdk').map((e) => (e.type === 'sdk' ? e.message.i : null))).toEqual(Array.from({ length: n }, (_, i) => i))
      expect(events.at(-1)?.type).toBe('finished')
      expect([spawned[0]!.exitCode, spawned[0]!.signalCode]).toEqual([0, null])
    } finally {
      cleanup(users)
    }
  }, 30_000)
})

describe("a session's exit record", () => {
  it('says when the channel closed, also when the channel was the last of its pipes to close', async () => {
    // Node says a child has closed from inside its last pipe's own `close`, before any later listener on that pipe has
    // run. Which pipe is last is the OS's order with a real process, so a stand-in child gives that order here.
    const from = new PassThrough()
    const child = Object.assign(new EventEmitter(), { pid: undefined, stdout: null, stderr: null, stdio: [null, null, null, from, new PassThrough()] }) as unknown as ChildProcess
    from.on('close', () => child.emit('close', 3, null))
    const { runToken: _token, ...config } = runStart({ prompt: 'one' })
    const events: RunEvent[] = []
    const stream = new RunStream(config.runId, (e) => events.push(e))
    stream.emit({ type: 'started', sessionId: config.sessionId, resume: config.resume })
    const handle = hostSession({ child, stream, config, protocol: SPEED_VERSION, stopGraceMs: 200, log: () => {}, recordAudit: async () => true, onQueryStarted: () => {}, onStoreResult: () => {}, timing: { t0: monotonicMs(), marks: {} } })
    child.emit('exit', 3, null)
    from.end(encodeLine({ type: 'ready' }))
    await handle.done
    const end = events.at(-1) as { timing?: unknown }
    expect(end).toMatchObject({ type: 'failed', reason: 'session_crashed' })
    expect(RunTiming.parse(end.timing).exit).toMatchObject({ code: 3, lines: 1, exit_ms: expect.any(Number), channel_closed_ms: expect.any(Number), last_line_ms: expect.any(Number) })
  })
})

describe('an audit answer the root fails to handle', () => {
  it('ends that session as protocol, and the root stays up', async () => {
    const users = testSessionUsers()
    try {
      const user = await users.allocate('audit-answer-throws')
      const child = spawnFixture('fake-session.ts')(user, sessionEnv(user, 9))
      const { runToken: _token, ...config } = runStart({ prompt: 'audit:1' })
      const events: RunEvent[] = []
      const logs: Record<string, unknown>[] = []
      // The trace copy's emit throws, inside the answer to the Worker's record.
      const stream = new RunStream(config.runId, (e) => {
        if (e.type === 'audit') throw new Error('the sink broke')
        events.push(e)
      })
      stream.emit({ type: 'started', sessionId: config.sessionId, resume: config.resume })
      const handle = hostSession({ child, stream, config, protocol: PROTOCOL_VERSION, stopGraceMs: 200, log: (l) => logs.push(l), recordAudit: async () => true, onQueryStarted: () => {}, onStoreResult: () => {}, timing: { t0: 0, marks: {} } })
      await handle.done
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'protocol' })
      expect(logs).toContainEqual(expect.objectContaining({ type: 'session_protocol_error', error: 'audit: Error' }))
    } finally {
      cleanup(users)
    }
  }, 30_000)
})

describe('streams', () => {
  it("once a run's stream has ended (its timeout), the proxy takes no more files for it; the store stays open", async () => {
    // A session that ignores the timeout's stop, so it's still live (and could still upload) when we look.
    const timeout = heldRunTimeout()
    const short = await startTestRoot(spawnFixture('fake-session.ts'), { runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers, stopGraceMs: 3000 })
    try {
      const start = runStart({ prompt: 'hang', runToken: 'tok_timed_out_files_0001' })
      const run = openRun(short, start)
      // The proxy took files for the run before its timeout, so the refusal after it is the timeout's doing.
      await waitFor(() => timeout.armed() === 1 && short.users.uids.has(start.chatId) && short.tokenForUid(short.users.uids.get(start.chatId)!, 'files') !== null, 'the run taking files')
      timeout.fire()
      await waitFor(() => run.events.some((e) => e.type === 'failed'), 'the timeout')
      const uid = short.users.uids.get(start.chatId)!
      expect(short.tokenForUid(uid, 'store')).toBe('tok_timed_out_files_0001')
      expect(short.tokenForUid(uid, 'files')).toBeNull()
      await run.done
    } finally {
      await short.close()
    }
  })

  it('an oversized SDK message arrives as a truncated stub', async () => {
    const events = await postRun(root, runStart({ prompt: 'big' }))
    const sdk = events.find((e) => e.type === 'sdk')
    expect(sdk).toMatchObject({ truncated: true, message: { type: 'assistant', subtype: 'x' } })
    expect(JSON.stringify(sdk).length).toBeLessThan(1000)
  })

  it('a stub the session already made stays marked truncated through the root', async () => {
    const events = await postRun(root, runStart({ prompt: 'stubbed' }))
    expect(events.find((e) => e.type === 'sdk')).toMatchObject({ truncated: true, message: { type: 'user', toolResults: [{ id: 'tu_1', isError: true }] } })
  })

  it.prop([fc.array(fc.integer({ min: 0, max: 12 }), { minLength: 2, maxLength: 5 })], { numRuns: 2 })(
    'concurrent sessions: each stream holds only its own events, seq from 0 with no gaps',
    async (counts) => {
      const starts = counts.map((n, i) => runStart({ prompt: `echo:marker${i}:${n}` }))
      const streams = await Promise.all(starts.map((s) => postRun(root, s)))
      streams.forEach((events, i) => {
        expectOneEnd(events)
        expect(events.every((e) => e.runId === starts[i]!.runId)).toBe(true)
        const sdk = events.filter((e) => e.type === 'sdk')
        expect(sdk).toHaveLength(counts[i]!)
        expect(sdk.every((e) => e.type === 'sdk' && e.message.marker === `marker${i}`)).toBe(true)
        expect(events.at(-1)?.type).toBe('finished')
      })
    },
  )

  // Runs whose end is decided by a race: a stop sent after some events against the session's own finish, a crash
  // part-way, a timeout that lands mid-run and races the session's finish, a plain finish; all at once. Whatever wins,
  // each run has one end and no seq gaps, and only its own events.
  const racer = fc.record({
    n: fc.integer({ min: 0, max: 8 }),
    end: fc.constantFrom('finish', 'stop', 'crash', 'timeout'),
    stopAfter: fc.integer({ min: 0, max: 8 }),
  })
  it.prop([fc.array(racer, { minLength: 2, maxLength: 5 })], { numRuns: 10 })(
    'concurrent sessions ending by races (stop, crash, timeout, finish): one end each, no seq gaps',
    async (runs) => {
      // Only the timeout racers run on a root with a short time limit; the rest stay on the default root's long one, so
      // a finish or stop racer on a loaded machine can't be cut off by the timeout meant for the held runs.
      // Their timeouts fire once every one is armed and has sent its `n` events (held mid-run), so none fires early.
      const timeout = heldRunTimeout()
      const timed = await startTestRoot(spawnFixture('fake-session.ts'), { runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers, stopGraceMs: 50 })
      try {
        const rootFor = (r: { end: string }) => (r.end === 'timeout' ? timed : root)
        const prompt = (r: { n: number; end: string }) =>
          r.end === 'crash' ? `crash-after:${r.n}` : r.end === 'timeout' ? `finish-on-stop:${r.n}` : `race:${r.n}`
        const opened = runs.map((r) => {
          const start = runStart({ prompt: prompt(r) })
          return { r, start, run: openRun(rootFor(r), start) }
        })
        const timedOut = opened.filter((o) => o.r.end === 'timeout')
        const fired = waitFor(
          () => timeout.armed() === timedOut.length && timedOut.every(({ r, run }) => run.events.filter((e) => e.type === 'sdk').length === r.n),
          'every timeout racer armed and held mid-run',
        ).then(() => timeout.fireAll())
        await Promise.all(
          opened.map(async ({ r, start, run }) => {
            if (r.end !== 'stop') return
            await waitFor(() => run.events.length >= Math.min(r.stopAfter, r.n) + 1 || run.events.some((e) => e.type === 'finished' || e.type === 'failed'))
            expect([202, 404]).toContain(await post(rootFor(r), `/runs/${start.runId}/stop`))
          }),
        )
        await fired
        const streams = await Promise.all(opened.map((o) => o.run.done))
        streams.forEach((events, i) => {
          const { r, start } = opened[i]!
          expectOneEnd(events)
          expect(events.every((e) => e.runId === start.runId)).toBe(true)
          const last = events.at(-1)!
          if (r.end === 'finish') expect(last.type).toBe('finished')
          if (r.end === 'crash') expect(last).toMatchObject({ type: 'failed', reason: 'session_crashed' })
          if (r.end === 'stop') expect(last.type === 'finished' || (last.type === 'failed' && last.reason === 'stopped')).toBe(true)
          // Held mid-run until the timeout's stop, which makes it send finished: the root's timeout came first and stands.
          if (r.end === 'timeout') {
            expect(last).toMatchObject({ type: 'failed', reason: 'timeout' })
            expect(events.filter((e) => e.type === 'sdk')).toHaveLength(r.n)
          }
        })
        await waitFor(() => root.liveCount() === 0)
        await waitFor(() => timed.liveCount() === 0)
      } finally {
        await timed.close()
      }
    },
    60_000,
  )

  /** A slow egress: every push of `runId` waits until `open()`. */
  function holdPushes(root: TestRoot, runId: string) {
    const held = gate()
    root.egress.onPush = async (b) => {
      if (b.turnId === runId) await held.promise
      return null
    }
    return held
  }
  /** Waits until the run is stalled: its channel paused, the root holding the same bytes poll after poll. */
  function stalled(root: TestRoot, runId: string, channel: ReturnType<typeof channelOf>, check?: (buffered: number) => void) {
    let quiet = 0
    let last = -1
    return waitFor(() => {
      const buffered = root.bufferedBytes(runId)!
      check?.(buffered)
      quiet = channel.isPaused() && buffered === last ? quiet + 1 : 0
      last = buffered
      return quiet >= 100
    }, 'the run stalled behind the slow egress')
  }
  // Each time the buffer fills, the pusher lingers for events the paused channel can't bring: over 32 MB those waits are
  // most of the test's time, and neither test here is about the linger.
  const noLinger: Timers = { ...realTimers, setTimeout: (fn, ms) => realTimers.setTimeout(fn, ms === LINGER_MS ? 0 : ms) }
  /** Bytes the root may hold past the push buffer's cap: what one read of the channel brings in (lines up to the cap). */
  const PUSH_SLACK = 2 * LOCAL_LINE_MAX_BYTES + 64 * 1024

  it("a slow egress pauses reading the session's channel (fd 3): memory stays bounded, nothing is lost or reordered", async () => {
    const spawned: ChildProcess[] = []
    const slow = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { timers: noLinger })
    try {
      // About 32 MB of events: far more than the push buffer (2 MB), the pipes and the kernel's buffers can hold.
      const n = 160
      const start = runStart({ prompt: `flood:${n}:${200 * 1024}` })
      const held = holdPushes(slow, start.runId)
      const run = openRun(slow, start)
      await run.admitted
      await waitFor(() => spawned.length === 1 && channelOf(spawned[0]!).isPaused(), 'the root paused the session')
      // The full buffer stops reading before 20 events: the first batch goes by the linger.
      await waitFor(() => slow.egress.pushes.some((p) => p.runId === start.runId), 'the first batch sent')
      const out = channelOf(spawned[0]!)
      // Then it stays stalled: paused, and holding no more than the buffer's cap and one read's worth.
      await stalled(slow, start.runId, out, (buffered) => {
        expect(buffered).not.toBeNull()
        expect(buffered).toBeLessThanOrEqual(PUSH_BUFFER_MAX_BYTES + PUSH_SLACK)
        expect(out.readableLength).toBeLessThanOrEqual(out.readableHighWaterMark + LOCAL_LINE_MAX_BYTES)
      })
      // The session is held up writing, not done; one batch went, and no other while it waits for its ack.
      expect(spawned[0]!.exitCode).toBeNull()
      expect(slow.egress.pushes.filter((p) => p.runId === start.runId)).toHaveLength(1)

      // Now the egress answers: every event arrives, once, in order, one batch at a time.
      held.open()
      const events = await run.done
      expectOneEnd(events)
      expect(events.at(-1)?.type).toBe('finished')
      const sdk = events.filter((e) => e.type === 'sdk')
      expect(sdk.map((e) => (e.type === 'sdk' ? e.message.i : null))).toEqual([...Array(n).keys()])
      expect(sdk.every((e) => e.type === 'sdk' && !e.truncated)).toBe(true)
      expect(slow.egress.pushes.some((p) => p.overlapped)).toBe(false)
      expect(slow.egress.violations).toEqual([])
    } finally {
      await slow.close()
    }
  })

  it("the session's channel says when it is full, and the session waits for it to drain", async () => {
    // When a write says "full" depends on the kernel's buffers (a socketpair holds far more on Linux than on macOS), so
    // the test makes the channel full by condition: the egress doesn't answer, the root pauses the session, and then
    // the session's channel can't take what it still has to send (about 32 MB, as in the slow-egress test above).
    const spawned: ChildProcess[] = []
    let stderr = ''
    const onSpawn = (c: ChildProcess) => {
      spawned.push(c)
      c.stderr!.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
    }
    const slow = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn }), { timers: noLinger })
    try {
      const n = 160
      const start = runStart({ prompt: `drain:${n}:${200 * 1024}` })
      const held = holdPushes(slow, start.runId)
      const run = openRun(slow, start)
      await run.admitted
      await waitFor(() => spawned.length === 1 && channelOf(spawned[0]!).isPaused(), 'the root paused the session')
      // Stalled: the root holds the same bytes, poll after poll. A session that didn't wait would have run its loop to
      // the end by now (its sends only queue in its own memory); one that waits is held at a full channel.
      await stalled(slow, start.runId, channelOf(spawned[0]!))
      expect(stderr).not.toContain('drain: sent all')
      held.open()
      const events = await run.done
      expectOneEnd(events)
      expect(events.at(-1)?.type).toBe('finished')
      const sdk = events.filter((e) => e.type === 'sdk')
      expect(sdk.slice(0, n).map((e) => (e.type === 'sdk' ? e.message.i : null))).toEqual([...Array(n).keys()])
      // The channel said "full" at least once, and the session waited out each of those before its next send.
      expect(sdk).toHaveLength(n + 1)
      const drained = sdk.at(-1)
      expect(drained).toMatchObject({ message: { type: 'drained' } })
      const waits = drained?.type === 'sdk' ? (drained.message as { waits: number }).waits : 0
      expect(waits).toBeGreaterThanOrEqual(1)
      expect(waits).toBeLessThanOrEqual(n)
    } finally {
      await slow.close()
    }
  })

  // Paused behind a slow egress, then the egress answers 410 or the run times out: the root must read on what the
  // session still sends, letting it flush and exit by itself rather than be killed.
  it.each(['a 410', 'timeout'])("paused for backpressure, then %s: the session is read to its end and exits cleanly", async (how) => {
    const spawned: ChildProcess[] = []
    // The timeout fires only once the run has stalled, so the stall always comes before it.
    const timeout = heldRunTimeout()
    // A grace far past the test's own: only being read to its end can end this session in time. One the read could
    // outlast would kill a session the root is reading, on a machine slow enough.
    const slow = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { stopGraceMs: 120_000, runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers })
    const held = gate()
    try {
      const start = runStart({ prompt: `flood:160:${200 * 1024}` })
      slow.egress.onPush = async (b) => {
        if (b.turnId !== start.runId) return null
        await held.promise
        return how === 'a 410' ? new Response('ended', { status: 410 }) : null
      }
      const run = openRun(slow, start)
      await run.admitted
      // Paused before the timeout fires: once the run has ended, the root never pauses again, so this would fail.
      await waitFor(() => spawned.length === 1 && channelOf(spawned[0]!).isPaused(), 'the root paused the session')
      const child = spawned[0]!
      await stalled(slow, start.runId, channelOf(child))
      const exited = new Promise<[number | null, NodeJS.Signals | null]>((r) => child.once('exit', (code, signal) => r([code, signal])))
      if (how === 'a 410') held.open()
      else {
        timeout.fire()
        await waitFor(() => !channelOf(child).isPaused(), 'the timeout resumed the session')
      }
      // The flood ignores stop: it ends by itself once every line is read, and not before.
      expect(await exited).toEqual([0, null])
      await waitFor(() => slow.liveCount() === 0)
      if (how === 'timeout') {
        held.open()
        const events = await run.done
        expectOneEnd(events)
        expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'timeout' })
      }
    } finally {
      // Opened first: after a failure above the egress is still held, and the close would wait the grace out for it,
      // past the test's limit, which would then be all the test reports.
      held.open()
      await slow.close()
    }
  }, 30_000)

  // Paused behind a slow egress, then stopped: the session's answer to the stop (its finished, with cost and usage)
  // must get out within the grace, so the root reads it on rather than leaving it stuck behind the pause until killed.
  it.each(['stop', 'stopAll'])('paused for backpressure, then %s: the session flushes its finished and exits cleanly', async (how) => {
    const spawned: ChildProcess[] = []
    // A grace far past the test's own, as above: stuck behind the pause, the session could only be killed after it.
    const slow = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => spawned.push(c) }), { stopGraceMs: 120_000 })
    let held: ReturnType<typeof gate> | undefined
    try {
      const n = 40
      const start = runStart({ prompt: `flood-on-stop:${n}:${200 * 1024}` })
      held = holdPushes(slow, start.runId)
      const run = openRun(slow, start)
      await run.admitted
      await waitFor(() => spawned.length === 1 && channelOf(spawned[0]!).isPaused(), 'the root paused the session')
      const child = spawned[0]!
      const exited = new Promise<[number | null, NodeJS.Signals | null]>((r) => child.once('exit', (code, signal) => r([code, signal])))
      const stopped = how === 'stop' ? post(slow, `/runs/${start.runId}/stop`) : slow.stopAll()
      // It ends by itself once its finished is read; the egress still isn't answering.
      expect(await exited).toEqual([0, null])
      held.open()
      const events = await run.done
      await stopped
      expectOneEnd(events)
      expect(events.filter((e) => e.type === 'sdk')).toHaveLength(n)
      expect(events.at(-1)).toMatchObject({ type: 'finished', costUsd: 0.25, usage: { output_tokens: 7 } })
    } finally {
      // Opened first, as above.
      held?.open()
      await slow.close()
    }
  }, 30_000)

  it("a valid RunStart at its largest (a prompt of control characters, 1.2 MB as JSON) reaches the session whole", async () => {
    const prompt = `len:${'\u0001'.repeat(PROMPT_MAX_CHARS - 4)}`
    const events = await postRun(root, runStart({ prompt }))
    expectOneEnd(events)
    expect(events.find((e) => e.type === 'sdk')).toMatchObject({ message: { type: 'len', length: PROMPT_MAX_CHARS } })
    expect(events.at(-1)?.type).toBe('finished')
  })

  it("writes the run's brand skills before the session starts; a write that fails ends the run as files, with no session", async () => {
    const users = testSessionUsers()
    const own = await startTestRoot(spawnFixture('fake-session.ts'), { users })
    try {
      const skill = { name: 'weekly-report', description: 'Writes the weekly report.', body: 'Steps.' }
      const start = runStart({ brandSkills: [skill] })
      expect((await postRun(own, start)).at(-1)?.type).toBe('finished')
      expect(users.brandSkills.get(start.chatId)).toEqual([[skill]])
      // None given: an empty plugin, so nothing of an earlier run stays.
      const plain = runStart()
      await postRun(own, plain)
      expect(users.brandSkills.get(plain.chatId)).toEqual([[]])
    } finally {
      await own.close()
    }
    const failing = await startTestRoot(spawnFixture('fake-session.ts'), { users: { ...testSessionUsers(), writeBrandSkills: async () => { throw new Error('disk full') } } })
    try {
      const events = await postRun(failing, runStart())
      expectOneEnd(events)
      expect(events.at(-1)).toMatchObject({ type: 'failed', reason: 'files' })
      expect(events.some((e) => e.type === 'sdk')).toBe(false)
    } finally {
      await failing.close()
    }
  })

  it('one live run per chat', async () => {
    const first = runStart({ prompt: 'obey-stop' })
    const pending = postRun(root, first)
    await waitFor(() => root.liveCount() === 1)
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: protocolHeaders, body: JSON.stringify(runStart({ chatId: first.chatId })) })
    expect(res.status).toBe(409)
    await fetch(`${root.url}/runs/${first.runId}/stop`, { method: 'POST', headers: protocolHeaders })
    await pending
  })
})

describe('the live lane and the start', () => {
  const runMessage = async (r: TestRoot, over: Partial<Parameters<typeof runStart>[0]>) => {
    const dump = (await postRun(r, runStart({ prompt: 'dump', ...over }))).find((e) => e.type === 'sdk')
    if (dump?.type !== 'sdk') throw new Error('no dump')
    return dump.message.run as Record<string, unknown>
  }

  it("the session streams only when the start says the Worker's switch is on (`live`) and the root's own switch is on", async () => {
    const streaming = await startTestRoot(spawnFixture('fake-session.ts'), { streamLive: true })
    try {
      expect(await runMessage(streaming, { live: true })).toHaveProperty('live', true)
      expect(await runMessage(streaming, {})).not.toHaveProperty('live')
      expect(await runMessage(root, { live: true })).not.toHaveProperty('live')
    } finally {
      await streaming.close()
    }
  })
})

describe('the run token stays in the root', () => {
  // Printable, no spaces, as RunStart allows; long enough that a chance match in the env or a path is impossible.
  const token = fc.stringMatching(/^[\x21-\x7e]{24,80}$/).filter((t) => !t.includes('\\') && !t.includes('"'))

  it.prop([token], { numRuns: 6 })('absent from the session env, argv, run message, written files and the logs', async (runToken) => {
    const events = await postRun(root, runStart({ prompt: 'dump', runToken }))
    expectOneEnd(events)
    const dump = events.find((e) => e.type === 'sdk')
    expect(dump).toBeDefined()
    const seen = JSON.stringify(dump)
    expect(seen).toContain('written-by-session.txt')
    expect(seen).not.toContain(runToken)
    expect(JSON.stringify(root.logs)).not.toContain(runToken)
    if (dump?.type !== 'sdk') throw new Error('no dump')
    expect((dump.message.run as { config: Record<string, unknown> }).config).not.toHaveProperty('runToken')
  })

  it('the token is held, by uid, only while its run is live', async () => {
    const start = runStart({ prompt: 'obey-stop', runToken: 'tok_held_while_live_0001' })
    const pending = postRun(root, start)
    await waitFor(() => root.users.uids.has(start.chatId) && root.tokenForUid(root.users.uids.get(start.chatId)!) !== null)
    const uid = root.users.uids.get(start.chatId)!
    expect(root.tokenForUid(uid)).toBe('tok_held_while_live_0001')
    await fetch(`${root.url}/runs/${start.runId}/stop`, { method: 'POST', headers: protocolHeaders })
    await pending
    expect(root.tokenForUid(uid)).toBeNull()
  })

  // the proxy's /actions/ (which rides the mcp token) is open only to a run whose start asked for the actions server.
  it.each([
    [undefined, false],
    [false, false],
    [true, true],
  ])('actions %s: the token for /actions/ is given %s; /mcp/ and /hub/ as always', async (actions, open) => {
    const start = runStart({ prompt: 'obey-stop', runToken: 'tok_actions_route_00001', ...(actions === undefined ? {} : { actions }) })
    const pending = postRun(root, start)
    await waitFor(() => root.users.uids.has(start.chatId) && root.tokenForUid(root.users.uids.get(start.chatId)!) !== null)
    const uid = root.users.uids.get(start.chatId)!
    expect(root.tokenForUid(uid, 'mcp', 'actions')).toBe(open ? 'tok_actions_route_00001' : null)
    expect(root.tokenForUid(uid, 'mcp', 'mcp')).toBe('tok_actions_route_00001')
    expect(root.tokenForUid(uid, 'mcp', 'hub')).toBe('tok_actions_route_00001')
    await fetch(`${root.url}/runs/${start.runId}/stop`, { method: 'POST', headers: protocolHeaders })
    await pending
    expect(root.tokenForUid(uid, 'mcp', 'actions')).toBeNull()
  })

  it('a bad RunStart is refused without echoing the token', async () => {
    const runToken = 'tok_must_not_echo_00000000'
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: protocolHeaders, body: JSON.stringify({ ...runStart({ runToken }), maxTurns: -1 }) })
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain(runToken)
  })
})

describe('protocol version', () => {
  it('GET /protocol answers the version and the accepted list without a header', async () => {
    const res = await fetch(`${root.url}/protocol`)
    expect(ProtocolInfo.parse(await res.json())).toEqual({ version: PROTOCOL_VERSION, accepted: [...ACCEPTED_VERSIONS] })
  })

  it.prop([fc.integer({ min: -5, max: 50 })])('a version outside ACCEPTED_VERSIONS gets 426 with the runner version', async (v) => {
    const res = await fetch(`${root.url}/runs/none/interrupt`, { method: 'POST', headers: { [PROTOCOL_HEADER]: String(v) } })
    if (ACCEPTED_VERSIONS.includes(v)) expect(res.status).toBe(404)
    else {
      expect(res.status).toBe(426)
      expect(await res.json()).toMatchObject({ version: PROTOCOL_VERSION })
    }
  })

  it('no header gets 426', async () => {
    const res = await fetch(`${root.url}/runs`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(426)
  })

  it.each([
    ['toolStamp', 'a'.repeat(64), TOOL_STAMP_VERSION],
    ['noFiles', true, NO_FILES_VERSION],
  ])('a start below the version %s came in, carrying it, is refused (400): no Worker at that version sends it', async (field, value, from) => {
    const start = { ...runStart({ prompt: 'echo:m:1' }), [field]: value }
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: { ...protocolHeaders, [PROTOCOL_HEADER]: String(from - 1) }, body: JSON.stringify(start) })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: `a v${from - 1} start carries ${field}, which comes only from v${from}` })
  })

  it('a non-canonical spelling of the current version gets 426', async () => {
    for (const v of [`0${PROTOCOL_VERSION}`, `+${PROTOCOL_VERSION}`, `${PROTOCOL_VERSION}.0`, `${PROTOCOL_VERSION}e0`]) {
      const res = await fetch(`${root.url}/runs/none/stop`, { method: 'POST', headers: { [PROTOCOL_HEADER]: v } })
      expect(res.status, v).toBe(426)
    }
  })
})
