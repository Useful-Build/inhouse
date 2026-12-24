// The audit entries in the background (`AUDIT_BACKGROUND`), against real session processes (fixtures) and the sender
// alone. Ways it could fail, written first:
// - a call that can propose a write is acked before the Worker stored its entry, so the write proposal made right after
//   it finds no invocation (it is refused), on some interleaving of posts and acks;
// - entries reach the Worker out of order, two at once, or with a gap or a repeat in `n`;
// - a run ends (done, interrupted, stopped, fenced, timed out) and an entry taken before its end is never posted, or is
//   posted after `released` or after the root dropped the token (the route refuses it then);
// - an entry the Worker didn't store still lets the run end `finished`;
// - once an entry was lost, later calls still go;
// - a Worker below `SPEED_VERSION` (which closes the audit route at the terminal event) gets entries in the background,
//   or one whose start doesn't say `auditLate` (its switch off while the runner's is on);
// - slow posts let the agent run far ahead of its records (no cap on the entries not stored yet);
// - one failed post fails the turn though a second try would have stored it, or a lost entry leaves the turn running;
// - a call that can propose a write is acked after the session's end, while that end is held for the flush;
// - a session that crashes with entries queued loses them;
// - the root's terminal event (a timeout) or a fence lands while the session's end is held, and the run gets two ends.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect } from 'vitest'
import type { AuditEntry, AuditPost, RunEvent, RunStart } from '../../../shared/protocol/index.ts'
import { waitsForRecord } from '../../../shared/protocol/writes.ts'
import { AUDIT_BACKGROUND_MAX, AUDIT_RETRY_MS, createAuditSender } from '../../src/server/app.ts'
import { AUDIT_LOST_MESSAGE } from '../../src/server/session-host.ts'
import { heldRunTimeout, openRun, post, postRun, runStart, startTestRoot, waitFor, type TestRoot } from './support/root-client.ts'
import { gate, spawnFixture } from './support/test-seams.ts'

/** A start from a Worker whose audit route stays open until `released` (its `AUDIT_BACKGROUND` switch on). */
const bg = (over: Partial<RunStart> = {}) => runStart({ auditLate: true, ...over })
const turns = async (k: number) => {
  for (let i = 0; i < k; i++) await new Promise((r) => setImmediate(r))
}
const ends = (events: RunEvent[]) => events.filter((e) => e.type === 'finished' || e.type === 'failed')
const sdk = (events: RunEvent[], type: string) => events.flatMap((e) => (e.type === 'sdk' && e.message.type === type ? [e.message as Record<string, unknown>] : []))

/** Calls of every kind: the four that can propose a write, those that write to memory, and reads (built-in and connected). */
const TOOLS = ['Bash', 'Read', 'WebFetch', 'mcp__apps__orders_search', 'mcp__actions__shopify_order_tag_add', 'mcp__inhouse__approval_request', 'mcp__inhouse__notification_send', 'mcp__apps__code_run', 'mcp__inhouse__memory_save', 'mcp__inhouse__memory_update', 'mcp__inhouse__memory_forget', 'mcp__inhouse__memory_search']

/**
 * Watches a root's egress as the Worker would: a write proposal (here: the session's `acked` event for a call that can
 * propose one, which the session sends as soon as the call may go) is admitted only against an entry already stored.
 * Also: one post at a time, `n` in order, and nothing posted after the run's `released`.
 */
function watch(root: TestRoot) {
  const violations: string[] = []
  let inFlight = 0
  const stored = (runId: string, toolUseId: unknown) => root.egress.audits.some((a) => a.turnId === runId && a.entry.toolUseId === toolUseId)
  const delayOf = { fn: (_post: AuditPost): Promise<void> | void => undefined }
  root.egress.onAudit = async (p) => {
    if (++inFlight > 1) violations.push(`two posts at once (n ${p.n})`)
    const held = root.egress.audits.filter((a) => a.turnId === p.turnId).length
    if (p.n !== held) violations.push(`n ${p.n} after ${held} stored`)
    if (root.egress.events.get(p.turnId)?.some((e) => e.type === 'released')) violations.push(`n ${p.n} posted after released`)
    try {
      await delayOf.fn(p)
    } finally {
      inFlight--
    }
    return null
  }
  root.egress.onPush = (batch) => {
    for (const e of batch.events) {
      if (e.type !== 'sdk' || e.message.type !== 'acked') continue
      const { toolUseId, toolName, reply } = e.message as { toolUseId: string; toolName: string; reply: { type: string } }
      if (reply.type === 'audit_ack' && waitsForRecord(toolName) && !stored(batch.turnId, toolUseId)) violations.push(`${toolName} (${toolUseId}) acked before it was stored`)
    }
    return null
  }
  return { violations, delayOf }
}

let root: TestRoot
beforeEach(async () => {
  root = await startTestRoot(spawnFixture('fake-session.ts'), { auditBackground: true })
})
afterEach(async () => {
  await root.close()
})

describe('audit entries in the background', () => {
  it.prop([fc.array(fc.constantFrom(...TOOLS), { minLength: 1, maxLength: 10 }), fc.array(fc.nat(12), { minLength: 10, maxLength: 10 }), fc.boolean()], { numRuns: 12 })(
    'a write proposal made right after its call is admitted every time; every entry is stored once, one at a time, in order',
    async (names, delays, burst) => {
      const w = watch(root)
      w.delayOf.fn = (p) => turns(delays[p.n % delays.length]!)
      const start = bg({ prompt: `tools:${names.join(',')}:finish${burst ? ':burst' : ''}` })
      const events = await postRun(root, start)
      expect(w.violations).toEqual([])
      expect(sdk(events, 'audits')[0]!.replies).toEqual(names.map(() => ({ type: 'audit_ack', id: expect.any(Number) })))
      const posts = root.egress.audits.filter((a) => a.turnId === start.runId)
      expect(posts.map((a) => a.n)).toEqual(names.map((_, i) => i))
      const ids = names.map((_, i) => `toolu_${i}`)
      // Sequential calls in the order they were made; a burst's in the order the root read them, each once.
      if (burst) expect(posts.map((a) => a.entry.toolUseId).sort()).toEqual([...ids].sort())
      else expect(posts.map((a) => a.entry.toolUseId)).toEqual(ids)
      expect(events.filter((e) => e.type === 'audit')).toHaveLength(names.length)
      expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
      expect(root.egress.violations).toEqual([])
    },
    60_000,
  )

  it("a call that can't propose a write is acked before the Worker's 204; the run's end waits for every entry", async () => {
    const w = watch(root)
    const held = gate()
    w.delayOf.fn = () => held.promise
    const start = bg({ prompt: 'tools:Bash,Read,WebFetch:finish' })
    const run = openRun(root, start)
    await waitFor(() => sdk(run.events, 'audits').length === 1, 'every call acked')
    expect(root.egress.audits).toEqual([])
    // The session has sent its `finished`; the root holds it until the entries are stored.
    await turns(50)
    expect(ends(run.events)).toEqual([])
    held.open()
    const events = await run.done
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(root.egress.audits.map((a) => [a.n, a.entry.toolUseId])).toEqual([[0, 'toolu_0'], [1, 'toolu_1'], [2, 'toolu_2']])
    expect(w.violations).toEqual([])
  })

  it.each(['mcp__actions__shopify_order_tag_add', 'mcp__inhouse__approval_request', 'mcp__inhouse__notification_send', 'mcp__apps__code_run', 'mcp__inhouse__memory_save', 'mcp__inhouse__memory_update', 'mcp__inhouse__memory_forget'])(
    'a call to %s waits for its own 204, after the entries taken before it',
    async (tool) => {
      const w = watch(root)
      const held = gate()
      w.delayOf.fn = () => held.promise
      const run = openRun(root, bg({ prompt: `tools:Bash,${tool}:finish` }))
      await waitFor(() => sdk(run.events, 'acked').length === 1, 'the read acked')
      await turns(50)
      expect(sdk(run.events, 'acked').map((m) => m.toolUseId)).toEqual(['toolu_0'])
      held.open()
      const events = await run.done
      expect(sdk(events, 'acked').map((m) => (m.reply as { type: string }).type)).toEqual(['audit_ack', 'audit_ack'])
      expect(w.violations).toEqual([])
    },
  )

  it('an entry the Worker did not store after its tries fails a run that finished', async () => {
    let tries = 0
    root.egress.onAudit = (p) => (p.n === 0 ? (tries++, new Response('down', { status: 500 })) : null)
    const events = await postRun(root, bg({ prompt: 'tools:Bash:finish' }))
    expect(ends(events)).toEqual([{ runId: expect.any(String), seq: expect.any(Number), type: 'failed', reason: 'protocol', message: AUDIT_LOST_MESSAGE }])
    expect(tries).toBe(1 + AUDIT_RETRY_MS.length)
  })

  it('a post that fails once is tried again with the same n: the run finishes and every entry is stored once', async () => {
    const w = watch(root)
    const tried: number[] = []
    const watched = root.egress.onAudit
    root.egress.onAudit = (p) => {
      tried.push(p.n)
      return p.n === 0 && tried.length === 1 ? new Response('busy', { status: 503 }) : watched(p)
    }
    const start = bg({ prompt: 'tools:Bash,Read,WebFetch:finish' })
    const events = await postRun(root, start)
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(tried).toEqual([0, 0, 1, 2])
    expect(root.egress.audits.map((a) => [a.n, a.entry.toolUseId])).toEqual([[0, 'toolu_0'], [1, 'toolu_1'], [2, 'toolu_2']])
    expect(w.violations).toEqual([])
  })

  it('an entry lost after its tries ends a waiting turn at once, failed, and the root says why', async () => {
    let tries = 0
    root.egress.onAudit = () => (tries++, new Response('down', { status: 500 }))
    // The session would wait for ever; only the root's interrupt (its `onLost`) ends it before the 60 s run limit.
    const events = await postRun(root, bg({ prompt: 'tools:Bash:wait' }))
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', reason: 'protocol', message: AUDIT_LOST_MESSAGE })])
    expect(tries).toBe(1 + AUDIT_RETRY_MS.length)
    expect(root.logs).toContainEqual({ type: 'audit_lost', runId: expect.any(String) })
  })

  it(`at most ${AUDIT_BACKGROUND_MAX} entries wait unstored: the next call is acked only after its own 204`, async () => {
    const held = gate()
    let posted = false
    const ackedAt = new Map<string, boolean>()
    root.egress.onAudit = async () => {
      posted = true
      await held.promise
      return null
    }
    root.egress.onPush = (batch) => {
      for (const e of batch.events) {
        if (e.type !== 'sdk' || e.message.type !== 'acked') continue
        const id = (e.message as { toolUseId: string }).toolUseId
        ackedAt.set(id, root.egress.audits.some((a) => a.turnId === batch.turnId && a.entry.toolUseId === id))
      }
      return null
    }
    const names = Array.from({ length: 20 }, () => 'Bash')
    const run = openRun(root, bg({ prompt: `tools:${names.join(',')}:finish:burst` }))
    await waitFor(() => posted && sdk(run.events, 'acked').length === AUDIT_BACKGROUND_MAX, `${AUDIT_BACKGROUND_MAX} calls acked`)
    await turns(50)
    expect(sdk(run.events, 'acked').map((m) => m.toolUseId)).toEqual(names.slice(0, AUDIT_BACKGROUND_MAX).map((_, i) => `toolu_${i}`))
    expect(root.egress.audits).toEqual([])
    held.open()
    const events = await run.done
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(root.egress.audits.map((a) => a.n)).toEqual(names.map((_, i) => i))
    // Each call past the cap was acked once its own entry (and so every one before it) was stored.
    for (const [i] of names.entries()) expect(ackedAt.get(`toolu_${i}`)).toBe(i >= AUDIT_BACKGROUND_MAX)
  })

  it.each(['interrupted', 'stopped'] as const)('a call that can propose a write whose 204 lands after the session ended %s is nacked', async (how) => {
    // What the root has read of the session's channel: its listener on the channel reads each chunk in the same `data`
    // event as this one, so once a chunk is here the root has read it.
    let read = ''
    const r = await startTestRoot(spawnFixture('fake-session.ts', { onSpawn: (c) => c.stdio[3]?.on('data', (chunk: Buffer) => (read += chunk.toString())) }), { auditBackground: true })
    try {
      const held = gate()
      let posted = false
      r.egress.onAudit = async () => {
        posted = true
        await held.promise
        return null
      }
      const start = bg({ prompt: 'tools:Bash,mcp__inhouse__approval_request:wait' })
      const run = openRun(r, start)
      // The fixture sends the write call's entry in the same tick as the read's `acked` event, so once that event is out
      // the root has both; an end sent before it would find no second call open.
      await waitFor(() => posted && sdk(run.events, 'acked').length === 1, 'the read posted and acked')
      expect(await post(r, `/runs/${start.runId}/${how === 'interrupted' ? 'interrupt' : 'stop'}`)).toBe(202)
      // The 204s wait for the root to have read the session's end: the root holds that end, with the write call's entry
      // still to post. Before it, the write call is still open and its 204 acks it (the test below).
      await waitFor(() => read.includes(`"reason":"${how}"`), 'the root read the session\'s end')
      expect(ends(run.events)).toEqual([])
      held.open()
      const events = await run.done
      expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', reason: how })])
      await waitFor(() => r.liveCount() === 0, 'the run to end')
      const replies = JSON.parse(readFileSync(join(r.users.dirs.get(start.chatId)!, 'tool-replies.json'), 'utf8')) as Record<string, unknown>
      expect(replies).toEqual({ toolu_0: { type: 'audit_ack', id: 0 }, toolu_1: { type: 'audit_nack', id: 1, error: 'the run has ended' } })
      expect(r.egress.audits.map((a) => a.entry.toolUseId)).toEqual(['toolu_0', 'toolu_1'])
    } finally {
      await r.close()
    }
  })

  it.each(['interrupted', 'stopped'] as const)('a call that can propose a write whose 204 lands before the session ended %s is acked', async (how) => {
    const held = gate()
    let posted = false
    root.egress.onAudit = async () => {
      posted = true
      await held.promise
      return null
    }
    const start = bg({ prompt: 'tools:Bash,mcp__inhouse__approval_request:wait' })
    const run = openRun(root, start)
    await waitFor(() => posted && sdk(run.events, 'acked').length === 1, 'the read posted and acked')
    held.open()
    await waitFor(() => sdk(run.events, 'acked').length === 2, 'the write call acked')
    expect(await post(root, `/runs/${start.runId}/${how === 'interrupted' ? 'interrupt' : 'stop'}`)).toBe(202)
    const events = await run.done
    expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', reason: how })])
    await waitFor(() => root.liveCount() === 0, 'the run to end')
    const replies = JSON.parse(readFileSync(join(root.users.dirs.get(start.chatId)!, 'tool-replies.json'), 'utf8')) as Record<string, unknown>
    expect(replies).toEqual({ toolu_0: { type: 'audit_ack', id: 0 }, toolu_1: { type: 'audit_ack', id: 1 } })
  })

  it('lines the session sends after its end, while that end is held, are still read: a late query_started, a late entry nacked', async () => {
    const late = bg({ prompt: 'late-query-started' })
    expect(ends(await postRun(root, late))).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(await root.egress.released(late.runId).then((es) => es.at(-1))).toMatchObject({ type: 'released', queryRan: true })
    const after = bg({ prompt: 'audit-after-end' })
    await postRun(root, after)
    await waitFor(() => root.liveCount() === 0, 'the run to end')
    expect(JSON.parse(readFileSync(join(root.users.dirs.get(after.chatId)!, 'audit-reply.json'), 'utf8'))).toEqual({ type: 'audit_nack', id: 0, error: 'the run has ended' })
  })

  it("a streaming run's title that comes while its end is held for the flush goes out after the end, before released", async () => {
    const streaming = await startTestRoot(spawnFixture('fake-session.ts'), { auditBackground: true, streamLive: true })
    try {
      const w = watch(streaming)
      const held = gate()
      let posted = false
      w.delayOf.fn = () => {
        posted = true
        return held.promise
      }
      const start = bg({ prompt: 'late-title', live: true })
      const run = openRun(streaming, start)
      await waitFor(() => posted, 'the entry posted')
      await turns(50)
      expect(ends(run.events)).toEqual([])
      held.open()
      await run.done
      const events = await streaming.egress.released(start.runId)
      expect(events.map((e) => e.type).slice(-3)).toEqual(['finished', 'title', 'released'])
      expect(events.find((e) => e.type === 'title')).toMatchObject({ text: 'Best sellers by channel' })
      expect(streaming.egress.audits).toHaveLength(1)
      expect(w.violations).toEqual([])
    } finally {
      await streaming.close()
    }
  })

  // A post the Worker refuses tells the two apart at once: a background entry's call was acked already (and the run
  // fails at its end), a waiting call is nacked and the run finishes.
  it.each([
    { what: 'a v10 start without auditLate (the Worker switch off) waits for each 204', version: 10, background: false },
    { what: 'a v10 start with auditLate sends its entries in the background', version: 10, background: true },
  ])('$what', async ({ version, background }) => {
    root.egress.onAudit = () => new Response('down', { status: 500 })
    const start = background ? bg({ prompt: 'tools:Bash:finish' }) : runStart({ prompt: 'tools:Bash:finish' })
    const events = await openRun(root, start, version).done
    expect(sdk(events, 'acked').map((m) => m.reply)).toEqual([background ? { type: 'audit_ack', id: 0 } : { type: 'audit_nack', id: 0, error: 'the Worker did not record the entry' }])
    expect(ends(events)).toEqual([background ? expect.objectContaining({ type: 'failed', message: AUDIT_LOST_MESSAGE }) : expect.objectContaining({ type: 'finished' })])
  })

  // v9 is no longer spoken, so the start is refused before its fields are read; below SPEED_VERSION the fields' own
  // refusal (`newerFieldsRefusal`) is held by test/run/start-version.test.ts.
  it('a v9 start that carries auditLate is refused', async () => {
    const refused = openRun(root, bg({ prompt: 'tools:Bash:finish' }), 9)
    await Promise.all([expect(refused.admitted).rejects.toThrow('POST /runs 426'), expect(refused.done).rejects.toThrow(), expect(refused.released).rejects.toThrow()])
  })
})

describe('every way a run ends keeps a record of every call that started', () => {
  const how = {
    interrupted: async (r: TestRoot, runId: string) => expect(await post(r, `/runs/${runId}/interrupt`)).toBe(202),
    stopped: async (r: TestRoot, runId: string) => expect(await post(r, `/runs/${runId}/stop`)).toBe(202),
    // The Worker fenced the turn: its next push answer says stop.
    fenced: async (r: TestRoot, runId: string) => {
      r.egress.stopRuns.add(runId)
    },
    'timed out': async (_r: TestRoot, _runId: string, fire: () => void) => fire(),
  }
  const outcome = { interrupted: { reason: 'interrupted' }, stopped: { reason: 'stopped' }, fenced: { reason: 'stopped' }, 'timed out': { reason: 'timeout' } }

  it.each(Object.keys(how) as (keyof typeof how)[])('%s: every entry is posted with the run token, in order, before released', async (end) => {
    // A timeout's root fires its limit once every call is acked; a fence's has a short heartbeat, so its stop answer
    // comes without waiting 30 s.
    const timeout = heldRunTimeout()
    let closed: Promise<void> | null = null
    const spawn = spawnFixture('fake-session.ts', { onSpawn: (c) => void (closed = new Promise((res) => c.once('close', () => res()))) })
    const r = await startTestRoot(spawn, { auditBackground: true, ...(end === 'timed out' ? { runTimeoutMs: timeout.runTimeoutMs, timers: timeout.timers, stopGraceMs: 50 } : end === 'fenced' ? { pushHeartbeatMs: 20 } : {}) })
    try {
      const w = watch(r)
      const held = gate()
      w.delayOf.fn = () => held.promise
      const start = bg({ prompt: 'tools:Bash,Read,mcp__apps__orders_search:wait' })
      const run = openRun(r, start)
      await waitFor(() => sdk(run.events, 'audits').length === 1, 'every call acked')
      await how[end](r, start.runId, () => timeout.fire())
      // The session has ended and gone; while an entry still waits, the session's own end is held (a timeout's is the
      // root's, out already), nothing is released and the token still opens the route.
      await waitFor(() => closed !== null, 'the spawn')
      await closed
      await turns(50)
      expect(ends(run.events)).toEqual(end === 'timed out' ? [expect.objectContaining({ reason: 'timeout' })] : [])
      expect(run.events.some((e) => e.type === 'released')).toBe(false)
      expect(r.tokenForUid(r.users.uids.get(start.chatId)!)).toBe(start.runToken)
      held.open()
      const events = await run.done
      expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', ...outcome[end] })])
      const posts = r.egress.audits.filter((a) => a.turnId === start.runId)
      expect(posts.map((a) => [a.n, a.entry.toolUseId])).toEqual([[0, 'toolu_0'], [1, 'toolu_1'], [2, 'toolu_2']])
      expect(r.egress.tokens.filter((t) => t.route === 'audit').map((t) => t.token)).toEqual([start.runToken, start.runToken, start.runToken])
      expect(w.violations).toEqual([])
      expect(r.egress.violations).toEqual([])
    } finally {
      await r.close()
    }
  }, 20_000)

  it('a session that crashes with entries queued: each is still posted, in order, before released', async () => {
    let closed: Promise<void> | null = null
    const spawn = spawnFixture('fake-session.ts', { onSpawn: (c) => void (closed = new Promise((res) => c.once('close', () => res()))) })
    const r = await startTestRoot(spawn, { auditBackground: true })
    try {
      const w = watch(r)
      const held = gate()
      w.delayOf.fn = () => held.promise
      const start = bg({ prompt: 'tools:Bash,Read,mcp__apps__orders_search:crash' })
      const run = openRun(r, start)
      await waitFor(() => closed !== null, 'the spawn')
      await closed
      await turns(50)
      expect(run.events.some((e) => e.type === 'released')).toBe(false)
      expect(r.tokenForUid(r.users.uids.get(start.chatId)!)).toBe(start.runToken)
      held.open()
      const events = await run.done
      expect(ends(events)).toEqual([expect.objectContaining({ type: 'failed', reason: 'session_crashed' })])
      expect(r.egress.audits.map((a) => [a.n, a.entry.toolUseId])).toEqual([[0, 'toolu_0'], [1, 'toolu_1'], [2, 'toolu_2']])
      expect(w.violations).toEqual([])
    } finally {
      await r.close()
    }
  }, 20_000)
})

describe('the sender alone', () => {
  const entry = (i: number): AuditEntry => ({ hook: 'PreToolUse', toolName: 'Bash', toolUseId: `toolu_${i}`, decision: 'allow', input: { i } })
  const TRIES = 1 + AUDIT_RETRY_MS.length

  // Each step: a call that waits for its entry (`send`) or not (`take`, which past the cap goes through `send` as the
  // host does), how many of its posts fail before one stores it (TRIES or more: none does), whether a failure throws,
  // how long each post takes, and how long until the next call.
  const step = fc.record({ blocking: fc.boolean(), fails: fc.nat(TRIES + 1), throws: fc.boolean(), delay: fc.nat(6), gap: fc.nat(2) })
  it.prop([fc.array(step, { minLength: 1, maxLength: 30 })], { numRuns: 200 })(
    'posts one at a time in order, each with its own n on every try; at most the cap waits unstored; a lost take stops later takes and fires onLost once',
    async (steps) => {
      const posts: [number, number][] = []
      const tries = new Map<number, number>()
      let inFlight = 0
      let maxInFlight = 0
      let taken = 0
      let answeredTaken = 0
      let lostCalls = 0
      const kind = new Map<number, 'send' | 'take'>()
      const sender = createAuditSender(
        async (e, _expiresAt, n) => {
          const i = Number(e.toolUseId!.slice(6))
          const s = steps[i]!
          const t = (tries.get(i) ?? 0) + 1
          tries.set(i, t)
          posts.push([i, n])
          maxInFlight = Math.max(maxInFlight, ++inFlight)
          await turns(s.delay)
          inFlight--
          const stored = t > s.fails
          if (kind.get(i) === 'take' && (stored || t === TRIES)) answeredTaken++
          if (!stored && s.throws) throw new Error('boom')
          return stored
        },
        { wait: () => turns(1), onLost: () => void lostCalls++ },
      )
      const sends: Promise<boolean>[] = []
      const order: number[] = []
      let lostSeen = false
      for (const [i, s] of steps.entries()) {
        const t = s.blocking ? 'full' : sender.take(entry(i))
        if (t === 'taken') {
          kind.set(i, 'take')
          taken++
          expect(taken - answeredTaken).toBeLessThanOrEqual(AUDIT_BACKGROUND_MAX)
          order.push(i)
        } else if (t === 'full') {
          // A take refused for the cap only when the cap is reached.
          if (!s.blocking) expect(taken - answeredTaken).toBe(AUDIT_BACKGROUND_MAX)
          kind.set(i, 'send')
          sends.push(sender.send(entry(i), Number.POSITIVE_INFINITY).then((ok) => (expect(ok).toBe(s.fails < TRIES), ok)))
          order.push(i)
        } else lostSeen = true
        await turns(s.gap)
      }
      const flushed = await sender.flush()
      await Promise.all(sends)
      expect(maxInFlight).toBe(1)
      // Every kept entry in the order it was kept, each try of it under the same n, the n its place in that order.
      const expected = order.flatMap((i, n) => Array.from({ length: Math.min(steps[i]!.fails + 1, TRIES) }, () => [i, n] as [number, number]))
      expect(posts).toEqual(expected)
      const takenLost = order.some((i) => kind.get(i) === 'take' && steps[i]!.fails >= TRIES)
      expect(flushed).toBe(!takenLost)
      expect(lostCalls).toBe(takenLost ? 1 : 0)
      // A take is refused as lost only after a taken entry was lost.
      if (lostSeen) expect(takenLost).toBe(true)
      expect(sender.take(entry(steps.length))).toBe(takenLost ? 'lost' : 'taken')
    },
  )
})
