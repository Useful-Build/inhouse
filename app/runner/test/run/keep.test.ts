// The root's kept session processes (`SESSION_KEEP`, src/server/kept.ts), with real session processes running the real
// session core (fixtures/keep-session.ts). Ways it could fail, written first:
// - the chat's next message on the same launch and checkpoint starts a new process anyway (nothing saved), or one on
//   another launch, another checkpoint (a requeue) or another chat takes the kept process;
// - a kept process can still act between turns: the proxy finds a token for its uid (the last turn's, or any), or a
//   call it makes doesn't end it;
// - a kept process's turn uses another turn's token, or its `released` goes out before its audit entries are stored;
// - kept processes pile up: past the cap, past their idle time, after a turn that failed, or after the runner's stop;
//   or they count as live runs on `/health`, or hold a session user a new run needs;
// - with the switch off (the runner's, or the Worker's per-start `keepSession`), a process is kept or taken at all;
// - a stop, an interrupt or a timeout on a kept turn leaves the process (or a second end), or a dying process is taken;
// - a taken process dying before its turn starts fails the run, or the run keeps its user or skips the user checks;
// - two starts for a kept chat both run, or a start while the last turn still flushes takes a process not yet parked;
// - a late audit answer from the last turn reaches the next one;
// - what a kept turn's uid left in the shared temp folders waits for the process's end, or a process whose wipe failed
//   is kept anyway.
import type { ChildProcess } from 'node:child_process'
import type { Duplex } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, type RunEvent, type RunStart } from '../../../shared/protocol/index.ts'
import { RunStream } from '../../src/server/run-stream.ts'
import { hostSession, type SessionRun } from '../../src/server/session-host.ts'
import { realTimers, type Timers } from '../../src/server/pusher.ts'
import { sessionEnv } from '../../src/session/env.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import { heldRunTimeout, openRun, post, postRun, runStart as anyStart, startTestRoot, testEgress, waitFor, type TestRoot } from './support/root-client.ts'
import { cleanup, gate, spawnFixture, testSessionUsers, type TestUsers } from './support/test-seams.ts'

const KEEP_FILE = 'runner/test/run/keep.test.ts'
const KEPT = 'for a kept turn (a chat\'s second message)'

/** A start from a Worker whose `SESSION_KEEP` is on: it says `keepSession`. */
const runStart = (over: Partial<RunStart> = {}): RunStart => anyStart({ keepSession: true, ...over })

const roots: TestRoot[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await r.close()
})

let spawned = 0
async function keepRoot(opts: Parameters<typeof startTestRoot>[1] = {}): Promise<TestRoot> {
  const root = await startTestRoot(spawnFixture('keep-session.ts', { onSpawn: () => void spawned++ }), { sessionKeep: true, ...opts })
  roots.push(root)
  return root
}

/** The pid and turn the session's answer names (fixtures/keep-session.ts). */
function answeredBy(events: RunEvent[]): { pid: number; turn: number } {
  const text = JSON.stringify(events.filter((e) => e.type === 'sdk'))
  const m = /pid (\d+) turn (\d+)/.exec(text)
  if (m === null) throw new Error(`no answer in ${text.slice(0, 500)}`)
  return { pid: Number(m[1]), turn: Number(m[2]) }
}

const released = (root: TestRoot, runId: string) => root.egress.events.get(runId)!.at(-1) as Extract<RunEvent, { type: 'released' }>

/** A chat's first message, then the start of its next one as the Worker makes it (resuming the checkpoint it was told). */
async function firstTurn(root: TestRoot, over: Partial<RunStart> = {}) {
  const first = runStart({ prompt: 'one', ...over })
  const events = await postRun(root, first)
  const cp = released(root, first.runId).checkpoint!
  const next = (o: Partial<RunStart> = {}): RunStart => ({ ...first, runId: runStart().runId, resume: true, expect: { ...cp }, prompt: 'two', ...o })
  return { first, events, by: answeredBy(events), next }
}

const health = async (root: TestRoot) => (await (await fetch(`${root.url}/health`)).json()) as { live: number }
const endedWhy = (root: TestRoot) => root.logs.filter((l) => l.type === 'kept_session_ended').map((l) => l.why)
const chatReleased = (users: TestUsers, chatId: string) => users.released.includes(chatId)

describe('the kept session process', () => {
  it('takes the chat’s next message on the same launch and checkpoint: same process, no new user, its own token', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    // Kept: its user held, not a live run.
    expect(chatReleased(root.users, t.first.chatId)).toBe(false)
    expect((await health(root)).live).toBe(0)
    const before = spawned
    const second = t.next({ runToken: 'tok_second_turn_0123456789' })
    const from = root.egress.tokens.length
    const events = await postRun(root, second)
    expect(answeredBy(events)).toEqual({ pid: t.by.pid, turn: 1 })
    expect(spawned, countGuard(KEPT, 'processes spawned (the second message of a chat takes the kept one)', KEEP_FILE)).toBe(before)
    expect(root.users.allocated.filter((c) => c === t.first.chatId), countGuard(KEPT, 'session users allocated', KEEP_FILE)).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'finished', costUsd: expect.closeTo(0.1, 9) })
    // Its timing: no skills written, and its `spawn` is when its run message went.
    const marks = (events.at(-1) as { timing?: { marks: Record<string, number> } }).timing?.marks
    expect(marks?.skills_write).toBeUndefined()
    expect(marks?.spawn).toBeGreaterThanOrEqual(marks!.user!)
    // The second turn's events went out under its own token only.
    const tokens = new Set(root.egress.tokens.slice(from).map((x) => x.token))
    expect(tokens).toEqual(new Set(['tok_second_turn_0123456789']))
    // Its checkpoint is the store's, after both turns.
    expect(released(root, second.runId).checkpoint).toMatchObject({ mainEntries: 4, lastUuid: 'u4' })
  })

  it.each<[string, Partial<RunStart>, string]>([
    ['a changed setting', { model: 'claude-opus-5-5' }, 'model'],
    ['another per-turn ceiling', { maxBudgetUsd: 3 }, 'maxBudgetUsd'],
  ])('%s starts a fresh process; the kept one ends and its user is released first', async (_what, change, fields) => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const events = await postRun(root, t.next(change))
    expect(answeredBy(events).pid).not.toBe(t.by.pid)
    expect(answeredBy(events).turn).toBe(0)
    expect(endedWhy(root)).toEqual(['another launch'])
    // The reason and the field's name (never its value) in the turn's timing record: no spare was there, so no `spare_why`.
    const timing = (events.at(-1) as { timing?: Record<string, unknown> }).timing
    expect(timing).toMatchObject({ launch_differs: fields })
    expect(timing?.spare_why).toBeUndefined()
    expect(root.logs.filter((l) => l.type === 'kept_launch_differs').map((l) => l.fields)).toEqual([fields])
    // Released before the new run took the chat's user again.
    expect(root.users.released[0]).toBe(t.first.chatId)
    expect(events.at(-1)?.type).toBe('finished')
  })

  it('a requeued turn starts fresh: its start expects the checkpoint before the turn, not the kept one', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const cp1 = released(root, t.first.runId).checkpoint!
    const second = t.next()
    expect(answeredBy(await postRun(root, second)).pid).toBe(t.by.pid)
    // Turn 2's `released` never counted at the Worker (a fence): it starts turn 2 again as a new attempt, expecting the
    // transcript turn 1 left. The kept process holds turn 2's: never taken.
    const before = spawned
    await postRun(root, t.next({ prompt: 'two', expect: { ...cp1 } }))
    expect(endedWhy(root)).toEqual(['another checkpoint'])
    expect(spawned).toBe(before + 1)
  })

  it('another chat never takes it: its own user and process, and the kept one stays', async () => {
    const root = await keepRoot()
    const a = await firstTurn(root)
    const b = await firstTurn(root)
    expect(b.by.pid).not.toBe(a.by.pid)
    expect(root.users.uids.get(b.first.chatId)).not.toBe(root.users.uids.get(a.first.chatId))
    expect(endedWhy(root)).toEqual([])
    expect(answeredBy(await postRun(root, a.next())).pid).toBe(a.by.pid)
  })

  it('between turns its uid has no token: the last turn’s is gone, and a call it makes is refused and ends it', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const uid = root.users.uids.get(t.first.chatId)!
    expect(root.tokenForUid(uid, 'model', 'model')).toBeNull()
    await waitFor(() => chatReleased(root.users, t.first.chatId), 'the kept process to end')
    expect(endedWhy(root)).toEqual(['called while idle'])
    // The next message starts fresh.
    expect(answeredBy(await postRun(root, t.next())).pid).not.toBe(t.by.pid)
  })

  it('during a kept turn the proxy gets that turn’s token, never the last one’s', async () => {
    const egress = testEgress()
    const root = await keepRoot({ egress })
    const t = await firstTurn(root, { runToken: 'tok_first_turn_0123456789' })
    const uid = root.users.uids.get(t.first.chatId)!
    let during: string | null = 'unset'
    egress.onAudit = () => ((during = root.tokenForUid(uid, 'model', 'model')), null)
    await postRun(root, t.next({ prompt: 'audit:1', runToken: 'tok_second_turn_0123456789' }))
    expect(during).toBe('tok_second_turn_0123456789')
  })

  it('a session that speaks while idle is ended', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root, { prompt: 'speak' })
    await waitFor(() => chatReleased(root.users, t.first.chatId), 'the kept process to end')
    expect(endedWhy(root)).toEqual(['exited'])
  })

  it('not kept after a failed turn', async () => {
    const root = await keepRoot()
    const start = runStart({ prompt: 'fail' })
    await postRun(root, start)
    expect(chatReleased(root.users, start.chatId)).toBe(true)
    expect(endedWhy(root)).toEqual([])
  })

  it('each kept turn wipes its uid\'s files in the shared temp folders before its run ends, not only when the process does', async () => {
    let users!: TestUsers
    let root!: TestRoot
    const before: boolean[] = []
    users = testSessionUsers({ onWipeShared: () => void before.push(root.egress.events.get([...root.egress.events.keys()].at(-1)!)!.some((e) => e.type === 'released')) })
    root = await keepRoot({ users })
    const t = await firstTurn(root)
    expect(users.wipedShared).toEqual([t.first.chatId])
    expect(answeredBy(await postRun(root, t.next())).pid).toBe(t.by.pid)
    expect(users.wipedShared).toEqual([t.first.chatId, t.first.chatId])
    // Each time before the turn's `released`, while the process still held its user.
    expect(before).toEqual([false, false])
    expect(chatReleased(users, t.first.chatId)).toBe(false)
    cleanup(users)
  })

  it('a turn whose wipe fails is not kept: the process ends and its user is released (the release wipes it whole)', async () => {
    const users = testSessionUsers({ onWipeShared: () => { throw new Error('a file of the uid is still in /tmp') } })
    const root = await keepRoot({ users })
    const t = await firstTurn(root)
    expect(chatReleased(users, t.first.chatId)).toBe(true)
    expect(root.logs.filter((l) => l.type === 'kept_wipe_failed')).toEqual([{ type: 'kept_wipe_failed', runId: t.first.runId, error: 'Error' }])
    expect(answeredBy(await postRun(root, t.next())).pid).not.toBe(t.by.pid)
    cleanup(users)
  })

  it('a deferred call’s resume (no message) never takes it, and is never kept', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const resume = t.next({ prompt: '' })
    await postRun(root, resume)
    expect(endedWhy(root)).toEqual(['not keepable'])
    expect(root.users.released).toEqual([t.first.chatId, t.first.chatId])
  })

  it('with the switch off nothing is kept: each run ends its process and releases its user', async () => {
    const root = await keepRoot({ sessionKeep: false })
    const start = runStart({ prompt: 'one' })
    await postRun(root, start)
    expect(chatReleased(root.users, start.chatId)).toBe(true)
    expect(root.logs.some((l) => String(l.type).startsWith('kept_'))).toBe(false)
  })

  it('ends after its idle time', async () => {
    const root = await keepRoot({ keepIdleMs: 50 })
    const t = await firstTurn(root)
    await waitFor(() => chatReleased(root.users, t.first.chatId), 'the idle limit to end it')
    expect(endedWhy(root)).toEqual(['idle'])
  })

  it('the runner’s stop ends every kept process', async () => {
    const root = await keepRoot()
    const a = await firstTurn(root)
    const b = await firstTurn(root)
    await root.stopAll()
    expect(root.users.released).toEqual(expect.arrayContaining([a.first.chatId, b.first.chatId]))
    expect(endedWhy(root).sort()).toEqual(['stop', 'stop'])
  })

  it('holds at most its cap under parallel chats (3 kept of 8), oldest ended, none counted live', async () => {
    // The cap itself over any number of parks is a property in kept-table.test.ts; here, real processes in parallel.
    const root = await keepRoot({ keepMax: 3 })
    const starts = Array.from({ length: 8 }, () => runStart({ prompt: 'one' }))
    await Promise.all(starts.map((s) => postRun(root, s)))
    await waitFor(() => root.users.released.length === 8 - 3, 'the table to drop to its cap')
    expect(endedWhy(root)).toEqual(Array(5).fill('full'))
    expect((await health(root)).live).toBe(0)
    expect(starts.filter((s) => !root.users.released.includes(s.chatId))).toHaveLength(3)
  }, 60_000)

  it('a full session pool ends the oldest kept process rather than refuse a new run', async () => {
    const live = new Set<string>()
    const users = testSessionUsers({
      onAllocate: (key) => {
        if (!live.has(key) && live.size >= 2) throw Object.assign(new Error('pool exhausted'), { code: 'session_pool_exhausted' })
        live.add(key)
      },
      onRelease: (key) => void live.delete(key),
    })
    const root = await keepRoot({ users })
    const a = await firstTurn(root)
    await firstTurn(root)
    const c = runStart({ prompt: 'one' })
    const events = await postRun(root, c)
    expect(events.at(-1)?.type).toBe('finished')
    expect(endedWhy(root)).toEqual(['pool'])
    expect(root.users.released).toEqual([a.first.chatId])
  })

  it('a kept turn’s audit entries are all stored before its `released` goes out', async () => {
    const egress = testEgress()
    const root = await keepRoot({ egress, auditBackground: true })
    const t = await firstTurn(root, { auditLate: true })
    const order: string[] = []
    let hold!: () => void
    const held = new Promise<void>((r) => (hold = r))
    let n = 0
    egress.onAudit = async (post) => {
      // The last entry is slow to store: `released` must still wait for it.
      if (++n === 3) await held
      order.push(`audit ${post.n}`)
      return null
    }
    egress.onPush = (batch) => (batch.events.some((e) => e.type === 'released') && order.push('released'), null)
    const second = t.next({ prompt: 'audit:3', auditLate: true })
    const run = openRun(root, second)
    await waitFor(() => n === 3, 'the third entry to be posted')
    expect(order).not.toContain('released')
    hold()
    await run.done
    expect(answeredBy(await run.done).pid).toBe(t.by.pid)
    expect(order).toEqual(['audit 0', 'audit 1', 'audit 2', 'released'])
  })

  it('a start without the Worker\'s `keepSession` (its switch off) is never kept, and ends a kept process rather than take it', async () => {
    const root = await keepRoot()
    const off = anyStart({ prompt: 'one' })
    await postRun(root, off)
    expect(chatReleased(root.users, off.chatId)).toBe(true)
    // A process kept while the switch was on meets the next start after it was turned off: ended, the start runs fresh.
    const t = await firstTurn(root)
    const { keepSession: _, ...next } = t.next()
    const events = await postRun(root, next)
    expect(answeredBy(events).pid).not.toBe(t.by.pid)
    expect(endedWhy(root)).toEqual(['not keepable'])
    expect(chatReleased(root.users, t.first.chatId)).toBe(true)
  })

  it.each<[string, (root: TestRoot, runId: string) => Promise<unknown>]>([
    ['a stop', (root, runId) => post(root, `/runs/${runId}/stop`)],
    ['an interrupt', (root, runId) => post(root, `/runs/${runId}/interrupt`)],
  ])('%s on a kept turn: one end, the process ended and its user released, the next start fresh', async (_what, end) => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const second = t.next({ prompt: 'hold' })
    const run = openRun(root, second)
    await run.admitted
    await waitFor(() => run.events.some((e) => e.type === 'sdk') || root.logs.some((l) => l.type === 'kept_session_ended'), 'the kept turn under way')
    await end(root, second.runId)
    const events = await run.done
    expect(events.filter((e) => e.type === 'finished' || e.type === 'failed')).toHaveLength(1)
    expect(chatReleased(root.users, t.first.chatId)).toBe(true)
    const third = await postRun(root, t.next({ prompt: 'three', expect: released(root, second.runId).checkpoint ?? undefined }))
    expect(answeredBy(third).pid).not.toBe(t.by.pid)
  })

  it('a root timeout on a kept turn: one end (timeout), the process ended and its user released', async () => {
    // The timeout fires once the kept turn is in its query (its answer reached the egress). A real 4 s timer left the
    // turn on a slow host less than the test's 5 s.
    const timeout = heldRunTimeout()
    const root = await keepRoot({ runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers })
    const t = await firstTurn(root)
    const run = openRun(root, t.next({ prompt: 'hold' }))
    await waitFor(() => timeout.armed() === 1 && run.events.some((e) => e.type === 'sdk'), 'the kept turn in its query')
    timeout.fire()
    const events = await run.done
    expect(events.filter((e) => e.type === 'finished' || e.type === 'failed')).toEqual([expect.objectContaining({ type: 'failed', reason: 'timeout' })])
    expect(chatReleased(root.users, t.first.chatId)).toBe(true)
  })

  it('a kept process that dies while idle (killed outside the runner, or for speaking): the next start runs fresh, no crash', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    process.kill(t.by.pid, 'SIGKILL')
    await waitFor(() => chatReleased(root.users, t.first.chatId), 'its exit to be seen')
    const events = await postRun(root, t.next())
    expect(answeredBy(events).pid).not.toBe(t.by.pid)
    expect(events.at(-1)?.type).toBe('finished')
    expect(endedWhy(root)).toEqual(['exited'])

    // One whose query spoke while idle ends itself; once its exit is seen, the next start is fresh too.
    const s = await firstTurn(root, { prompt: 'speak' })
    await waitFor(() => chatReleased(root.users, s.first.chatId), 'its exit to be seen')
    const after = await postRun(root, s.next())
    expect(answeredBy(after).pid).not.toBe(s.by.pid)
    expect(after.some((e) => e.type === 'failed')).toBe(false)
  }, 30_000)

  it('a taken process that dies before its turn starts is ended, and the run goes on a fresh process and checked user', async () => {
    // The take sees the process alive, and nothing is awaited between it and the run's own check: the process dies at
    // the one synchronous seam in between, the first push arming its heartbeat timer, by losing its channel.
    const HEARTBEAT_MS = 4_321
    let die: (() => void) | null = null
    const timers: Timers = {
      ...realTimers,
      setTimeout: (fn, ms) => {
        if (ms === HEARTBEAT_MS && die !== null) [die, die = null][0]!()
        return realTimers.setTimeout(fn, ms)
      },
    }
    let asRoot = false
    const users = testSessionUsers({ gidFor: () => (asRoot ? 0 : process.getgid!()) })
    const children: ChildProcess[] = []
    try {
      const root = await startTestRoot(spawnFixture('keep-session.ts', { onSpawn: (c) => void children.push(c) }), { sessionKeep: true, timers, pushHeartbeatMs: HEARTBEAT_MS, users })
      roots.push(root)
      const t = await firstTurn(root)
      const kept = children.at(-1)!
      die = () => void (kept.stdio[4] as Duplex).destroy()
      const next = t.next()
      const events = await postRun(root, next)
      expect(die).toBeNull()
      expect(answeredBy(events)).toEqual({ pid: children.at(-1)!.pid, turn: 0 })
      expect(events.at(-1)?.type).toBe('finished')
      // Ended by the run's own check (its runId), not refused by the take (the kept run's); its user released, then
      // allocated again for the fresh process.
      expect(root.logs.filter((l) => l.type === 'kept_session_ended')).toEqual([{ type: 'kept_session_ended', runId: next.runId, why: 'dead' }])
      expect(kept.exitCode !== null || kept.signalCode !== null).toBe(true)
      expect(users.allocated.filter((k) => k === t.first.chatId)).toHaveLength(2)

      // The user it gets the second time can't run (root here): the run fails, its user released, no process spawned.
      const u = await firstTurn(root)
      const spawnedBefore = children.length
      die = () => void (children.at(-1)!.stdio[4] as Duplex).destroy()
      asRoot = true
      const refused = await postRun(root, u.next())
      expect(refused.filter((e) => e.type === 'failed')).toEqual([expect.objectContaining({ reason: 'session_crashed', message: 'the session user could not be set up' })])
      expect(root.logs).toContainEqual(expect.objectContaining({ type: 'session_user_refused', reason: 'root' }))
      expect(children).toHaveLength(spawnedBefore)
      // Each of its two users (the kept one's, the refused one) released once.
      expect([users.allocated, users.released].map((l) => l.filter((k) => k === u.first.chatId).length)).toEqual([2, 2])
    } finally {
      cleanup(users)
    }
  }, 30_000)

  it('two starts at once for a kept chat: one takes the process, the other is refused `chat_live`', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const a = openRun(root, t.next())
    const b = openRun(root, t.next())
    const all = Promise.allSettled([a.done, b.done, a.released, b.released])
    const outcomes = await Promise.allSettled([a.admitted, b.admitted])
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(String((outcomes.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason)).toContain('chat_live')
    const done = outcomes[0]!.status === 'fulfilled' ? a : b
    expect(answeredBy(await done.done).pid).toBe(t.by.pid)
    await all
  })

  it('a start while the last turn still flushes its audit entries is refused `chat_live`; once parked, the next takes it', async () => {
    const egress = testEgress()
    const root = await keepRoot({ egress, auditBackground: true })
    const t = await firstTurn(root, { auditLate: true })
    const { promise: held, open } = gate()
    let n = 0
    egress.onAudit = async () => {
      if (++n === 1) await held
      return null
    }
    const second = t.next({ prompt: 'audit:1', auditLate: true })
    const run = openRun(root, second)
    await waitFor(() => n === 1, 'the entry to be posted')
    const early = openRun(root, { ...t.next({ auditLate: true }), runId: anyStart().runId })
    const settled = Promise.allSettled([early.done, early.released])
    await expect(early.admitted).rejects.toThrow('chat_live')
    await settled
    open()
    await run.done
    const cp = released(root, second.runId).checkpoint!
    const third = await postRun(root, t.next({ prompt: 'three', expect: { ...cp }, auditLate: true }))
    expect(answeredBy(third).pid).toBe(t.by.pid)
  })
})

describe("a kept process's tool servers' lists", () => {
  const LISTS = 'per kept chat, its tool servers\' lists'
  /** The `toolLists` the session was given with the run that answered (fixtures/keep-session.ts). */
  const listsSent = (events: RunEvent[]) => /lists (none|\{.*?\}\}) *"/.exec(JSON.stringify(events.filter((e) => e.type === 'sdk')).replaceAll('\\"', '"'))?.[1]
  const tool = (name: string, description = `${name}, a test tool`) => ({ name, description, inputSchema: { type: 'object' } })
  /** The route's next `times` reads answer `res` (a read throws when `res` does, as a refused fetch). */
  const failing = (eg: TestRoot['egress'], route: string, res: () => Response, times = 2) => {
    let left = times
    eg.onList = (r) => (r === route && left-- > 0 ? res() : null)
  }
  const terminals = (events: RunEvent[]) => events.filter((e) => e.type === 'finished' || e.type === 'failed')

  it('a first turn reads each list once after its first sdk event, under its token; a kept turn once before its message, under its own', async () => {
    const root = await keepRoot()
    // The reads wait on the CLI (its first sdk event, after it connected its servers), never the other way round: the
    // session's tool call before its first sdk event (its audit entry, acked once the Worker holds it) meets none.
    const before: number[] = []
    root.egress.onAudit = () => {
      before.push(root.egress.listReads.length)
      return null
    }
    const t = await firstTurn(root, { prompt: 'audit:1' })
    expect(before).toEqual([0])
    expect(root.egress.listReads, countGuard(LISTS, 'list reads on a first turn (one per server, after its first sdk event)', KEEP_FILE)).toEqual([
      { route: '/mcp/', token: t.first.runToken },
      { route: '/hub/', token: t.first.runToken },
    ])
    expect(listsSent(t.events)).toBe('none')
    const second = t.next({ runToken: 'tok_second_turn_0123456789' })
    const events = await postRun(root, second)
    expect(answeredBy(events)).toEqual({ pid: t.by.pid, turn: 1 })
    expect(root.egress.listReads.slice(2), countGuard(LISTS, 'list reads on a kept turn (one per server, none after its message)', KEEP_FILE)).toEqual([
      { route: '/mcp/', token: second.runToken },
      { route: '/hub/', token: second.runToken },
    ])
    expect(JSON.parse(listsSent(events)!)).toEqual({ inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } })
    // And with `actions` on, its server's too.
    const a = await firstTurn(root, { actions: true })
    const from = root.egress.listReads.length
    await postRun(root, a.next())
    expect(root.egress.listReads.slice(from).map((r) => r.route)).toEqual(['/mcp/', '/hub/', '/actions/'])
  })

  it('a list that gained a tool keeps the process and tells the session; one with the same tools tells it nothing moved', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    root.egress.toolLists['/hub/'] = [tool('desk_search'), tool('desk_orders')]
    const events = await postRun(root, t.next())
    expect(answeredBy(events)).toEqual({ pid: t.by.pid, turn: 1 })
    expect(JSON.parse(listsSent(events)!).apps).toEqual({ names: ['desk_search', 'desk_orders'], gained: true })
    expect(endedWhy(root)).toEqual([])
  })

  it.each<[string, (eg: TestRoot['egress']) => void, string]>([
    ['lost a tool', (eg) => void (eg.toolLists['/hub/'] = []), 'apps: tool_removed'],
    ['changed a tool (its description)', (eg) => void (eg.toolLists['/hub/'] = [tool('desk_search', 'new words')]), 'apps: tool_changed'],
    ['swapped a tool for another', (eg) => void (eg.toolLists['/mcp/'] = [tool('memory_read')]), 'inhouse: tool_removed'],
    ["can't be read, twice", (eg) => failing(eg, '/hub/', () => new Response('no', { status: 503 })), 'apps: list_unread'],
    ['is paged, twice', (eg) => failing(eg, '/mcp/', () => Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [], nextCursor: 'x' } })), 'inhouse: list_unread'],
    ['throws (a refused fetch), twice', (eg) => failing(eg, '/hub/', () => { throw new Error('refused') }), 'apps: list_unread'],
  ])('a list that %s ends the kept process: the run goes on a fresh one, its user released once, one end, the record says so', async (_what, change, detail) => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    change(root.egress)
    const next = t.next()
    const events = await postRun(root, next)
    expect(answeredBy(events)).toMatchObject({ turn: 0 })
    expect(answeredBy(events).pid).not.toBe(t.by.pid)
    expect(listsSent(events)).toBe('none')
    expect(root.logs.filter((l) => l.type === 'kept_session_ended')).toEqual([{ type: 'kept_session_ended', runId: next.runId, why: 'tools_removed', detail }])
    expect(terminals(events)).toHaveLength(1)
    expect(events.at(-1)).toMatchObject({ type: 'finished', timing: { tools_removed: detail.split(': ')[1] } })
    expect(root.users.released.filter((c) => c === t.first.chatId), countGuard(LISTS, 'user releases when a list lost a tool (the kept one\'s)', KEEP_FILE)).toHaveLength(1)
    expect(root.users.allocated.filter((c) => c === t.first.chatId)).toHaveLength(2)
    // The fresh process read its own lists after its first sdk event: the chat's next message keeps it.
    const cp = released(root, next.runId).checkpoint!
    const third = await postRun(root, { ...next, runId: runStart().runId, expect: { ...cp }, prompt: 'three' })
    expect(answeredBy(third)).toEqual({ pid: answeredBy(events).pid, turn: 1 })
    expect((third.at(-1) as { timing?: { tools_removed?: string } }).timing?.tools_removed).toBeUndefined()
  })

  it('one list that fails once (a 503, a refused fetch) is read again at once: the process is kept', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    failing(root.egress, '/hub/', () => new Response('no', { status: 503 }), 1)
    const second = t.next()
    const events = await postRun(root, second)
    expect(answeredBy(events)).toEqual({ pid: t.by.pid, turn: 1 })
    expect(root.egress.listReads.slice(2).map((r) => r.route), countGuard(LISTS, 'list reads on a kept turn with one failed read (that one twice)', KEEP_FILE)).toEqual(['/mcp/', '/hub/', '/hub/'])
    failing(root.egress, '/mcp/', () => {
      throw new Error('refused')
    }, 1)
    const cp = released(root, second.runId).checkpoint!
    expect(answeredBy(await postRun(root, t.next({ expect: { ...cp }, prompt: 'three' })))).toEqual({ pid: t.by.pid, turn: 2 })
    expect(endedWhy(root)).toEqual([])
  })

  it('a baseline read that throws on both tries crashes nothing: the turn ends as it would, and the next goes fresh (no baseline)', async () => {
    const root = await keepRoot()
    failing(root.egress, '/hub/', () => {
      throw new Error('refused')
    })
    const t = await firstTurn(root)
    expect(terminals(t.events)).toEqual([expect.objectContaining({ type: 'finished' })])
    const next = t.next()
    const events = await postRun(root, next)
    expect(answeredBy(events)).toMatchObject({ turn: 0 })
    expect(root.logs.filter((l) => l.type === 'kept_session_ended')).toEqual([{ type: 'kept_session_ended', runId: next.runId, why: 'tools_removed', detail: 'apps: no_baseline' }])
    expect(root.users.released.filter((c) => c === t.first.chatId)).toHaveLength(1)
  })

  it("a tool the kept process's CLI holds that the lists no longer have (taken before the root's first read) ends it: fresh, nothing seen", async () => {
    const children: ChildProcess[] = []
    const base = spawnFixture('keep-session.ts', { onSpawn: (c) => void children.push(c) })
    // Its CLI listed `desk_old` at its start; the hub's list lost it before the root's first read.
    const cli = JSON.stringify({ inhouse: ['memory_search'], apps: ['desk_search', 'desk_old'] })
    const root = await startTestRoot((user, env) => base(user, { ...env, FIXTURE_CLI_TOOLS: cli }), { sessionKeep: true })
    roots.push(root)
    const t = await firstTurn(root)
    expect(terminals(t.events)).toEqual([expect.objectContaining({ type: 'finished' })])
    const next = t.next()
    const events = await postRun(root, next)
    expect(answeredBy(events)).toMatchObject({ turn: 0 })
    expect(answeredBy(events).pid).not.toBe(t.by.pid)
    expect(terminals(events)).toEqual([expect.objectContaining({ type: 'finished', timing: expect.objectContaining({ tools_removed: 'tool_removed' }) })])
    expect(root.logs.filter((l) => l.type === 'kept_session_ended')).toEqual([{ type: 'kept_session_ended', runId: next.runId, why: 'tools_removed', detail: 'apps: tool_removed' }])
    expect(root.users.released.filter((c) => c === t.first.chatId)).toHaveLength(1)
    // Without it, the same CLI is kept.
    root.egress.toolLists['/hub/'].push(tool('desk_old'))
    const cp = released(root, next.runId).checkpoint!
    const third = await postRun(root, { ...next, runId: runStart().runId, expect: { ...cp }, prompt: 'three' })
    expect(answeredBy(third)).toEqual({ pid: answeredBy(events).pid, turn: 1 })
  })

  it('a stop while the kept turn reads its lists: the reads are cut, one end (stopped), the process ended and its user released', async () => {
    const root = await keepRoot()
    const t = await firstTurn(root)
    const { promise: hung, open } = gate()
    const reading = gate()
    root.egress.onList = async () => {
      reading.open()
      await hung
      return null
    }
    const next = t.next()
    const run = openRun(root, next)
    await reading.promise
    expect(await post(root, `/runs/${next.runId}/stop`)).toBe(202)
    const events = await run.done
    open()
    expect(terminals(events)).toEqual([expect.objectContaining({ type: 'failed', reason: 'stopped' })])
    expect(events.some((e) => e.type === 'sdk')).toBe(false)
    await waitFor(() => chatReleased(root.users, t.first.chatId), 'the kept user released')
    expect(root.users.allocated.filter((c) => c === t.first.chatId)).toHaveLength(1)
  })
})

describe('a kept process on the host', () => {
  it("a late answer to the last turn's audit entry goes to no one, and doesn't end the idle process", async () => {
    const users = testSessionUsers()
    try {
      const user = await users.allocate('late-audit')
      const child = spawnFixture('keep-session.ts')(user, sessionEnv(user, 9))
      const logs: Record<string, unknown>[] = []
      // The Worker stores the first entry only after the session's hook gave up on it (the call refused, the turn on).
      const { promise: stored, open } = gate()
      const recordAudit = () => stored.then(() => true)
      const runOf = (over: Partial<RunStart>): SessionRun & { events: RunEvent[] } => {
        const { runToken: _, ...config } = runStart({ chatId: 'late-audit', sessionId: '7b0f8f0e-2a8c-4f4e-9d36-0c1c7f6b2a11', ...over })
        const events: RunEvent[] = []
        const stream = new RunStream(config.runId, (e) => events.push(e))
        return { events, stream, config, protocol: PROTOCOL_VERSION, recordAudit, onQueryStarted: () => {}, onStoreResult: () => {}, timing: { t0: 0, marks: {} } }
      }
      const first = runOf({ prompt: 'refused' })
      const handle = hostSession({ ...first, child, stopGraceMs: 2000, log: (l) => logs.push(l), keep: true })
      expect(await handle.done).toBe('idle')
      // The Worker answers the first turn's entry while the process is idle: no answer goes to it (the session would end
      // on any message but its next run). Then its next run.
      open()
      await stored
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
      const second = runOf({ prompt: 'two', resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 } })
      handle.next(second)
      expect(await handle.done).toBe('idle')
      expect(second.events.filter((e) => e.type === 'audit')).toEqual([])
      expect(second.events.at(-1)?.type).toBe('finished')
      expect(handle.alive).toBe(true)
      expect(logs.filter((l) => l.type === 'kept_session_spoke')).toEqual([])
      handle.kill()
      await handle.exited
    } finally {
      cleanup(users)
    }
  }, 30_000)
})
