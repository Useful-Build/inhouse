// The audit entries in the background (`AUDIT_BACKGROUND`), against real session processes (fixtures) and the sender
// alone. Ways it could fail, written first:
// - a call that can propose a write is acked before the Worker stored its entry, so the write proposal made right after
//   it finds no invocation (it is refused), on some interleaving of posts and acks;
// - entries reach the Worker out of order, two at once, or with a gap or a repeat in `n`;
// - a run ends (done, interrupted, stopped, fenced, timed out) and an entry taken before its end is never posted, or is
//   posted after `released` or after the root dropped the token (the route refuses it then);
// - an entry the Worker didn't store still lets the run end `finished`;
// - once an entry was lost, later calls still go;
// - a Worker below `SPEED_VERSION` (which closes the audit route at the terminal event) gets entries in the background;
// - the root's terminal event (a timeout) or a fence lands while the session's end is held, and the run gets two ends.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect } from 'vitest'
import type { AuditEntry, AuditPost, RunEvent } from '../../../shared/protocol/index.ts'
import { proposesWrite } from '../../../shared/protocol/writes.ts'
import { createAuditSender } from '../../src/server/app.ts'
import { AUDIT_LOST_MESSAGE } from '../../src/server/session-host.ts'
import { openRun, post, postRun, runStart, startTestRoot, waitFor, type TestRoot } from './support/root-client.ts'
import { gate, spawnFixture } from './support/test-seams.ts'

const turns = async (k: number) => {
  for (let i = 0; i < k; i++) await new Promise((r) => setImmediate(r))
}
const ends = (events: RunEvent[]) => events.filter((e) => e.type === 'finished' || e.type === 'failed')
const sdk = (events: RunEvent[], type: string) => events.flatMap((e) => (e.type === 'sdk' && e.message.type === type ? [e.message as Record<string, unknown>] : []))

/** Calls of every kind: the four that can propose a write, and reads (built-in and connected). */
const TOOLS = ['Bash', 'Read', 'WebFetch', 'mcp__apps__orders_search', 'mcp__actions__shopify_order_tag_add', 'mcp__inhouse__approval_request', 'mcp__inhouse__notification_send', 'mcp__apps__code_run']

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
      if (reply.type === 'audit_ack' && proposesWrite(toolName) && !stored(batch.turnId, toolUseId)) violations.push(`${toolName} (${toolUseId}) acked before it was stored`)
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
      const start = runStart({ prompt: `tools:${names.join(',')}:finish${burst ? ':burst' : ''}` })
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
    const start = runStart({ prompt: 'tools:Bash,Read,WebFetch:finish' })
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

  it.each(['mcp__actions__shopify_order_tag_add', 'mcp__inhouse__approval_request', 'mcp__inhouse__notification_send', 'mcp__apps__code_run'])(
    'a call to %s waits for its own 204, after the entries taken before it',
    async (tool) => {
      const w = watch(root)
      const held = gate()
      w.delayOf.fn = () => held.promise
      const run = openRun(root, runStart({ prompt: `tools:Bash,${tool}:finish` }))
      await waitFor(() => sdk(run.events, 'acked').length === 1, 'the read acked')
      await turns(50)
      expect(sdk(run.events, 'acked').map((m) => m.toolUseId)).toEqual(['toolu_0'])
      held.open()
      const events = await run.done
      expect(sdk(events, 'acked').map((m) => (m.reply as { type: string }).type)).toEqual(['audit_ack', 'audit_ack'])
      expect(w.violations).toEqual([])
    },
  )

  it('an entry the Worker did not store fails a run that finished', async () => {
    root.egress.onAudit = (p) => (p.n === 0 ? new Response('down', { status: 500 }) : null)
    const events = await postRun(root, runStart({ prompt: 'tools:Bash:finish' }))
    expect(ends(events)).toEqual([{ runId: expect.any(String), seq: expect.any(Number), type: 'failed', reason: 'protocol', message: AUDIT_LOST_MESSAGE }])
  })

  it('lines the session sends after its end, while that end is held, are still read: a late query_started, a late entry nacked', async () => {
    const late = runStart({ prompt: 'late-query-started' })
    expect(ends(await postRun(root, late))).toEqual([expect.objectContaining({ type: 'finished' })])
    expect(await root.egress.released(late.runId).then((es) => es.at(-1))).toMatchObject({ type: 'released', queryRan: true })
    const after = runStart({ prompt: 'audit-after-end' })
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
      const start = runStart({ prompt: 'late-title' })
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

  it('a run started by a v9 Worker gets no background entries: each call waits for its 204', async () => {
    const w = watch(root)
    const held = gate()
    let posted = false
    w.delayOf.fn = () => {
      posted = true
      return held.promise
    }
    const run = openRun(root, runStart({ prompt: 'tools:Bash:finish' }), 9)
    await waitFor(() => posted, 'the entry posted')
    await turns(50)
    expect(sdk(run.events, 'acked')).toEqual([])
    held.open()
    expect(ends(await run.done)).toEqual([expect.objectContaining({ type: 'finished' })])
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
    'timed out': async () => {},
  }
  const outcome = { interrupted: { reason: 'interrupted' }, stopped: { reason: 'stopped' }, fenced: { reason: 'stopped' }, 'timed out': { reason: 'timeout' } }

  it.each(Object.keys(how) as (keyof typeof how)[])('%s: every entry is posted with the run token, in order, before released', async (end) => {
    // A timeout's root has a short limit; a fence's a short heartbeat, so its stop answer comes without waiting 30 s.
    let closed: Promise<void> | null = null
    const spawn = spawnFixture('fake-session.ts', { onSpawn: (c) => void (closed = new Promise((res) => c.once('close', () => res()))) })
    const r = await startTestRoot(spawn, { auditBackground: true, ...(end === 'timed out' ? { runTimeoutMs: 1500, stopGraceMs: 50 } : end === 'fenced' ? { pushHeartbeatMs: 20 } : {}) })
    try {
      const w = watch(r)
      const held = gate()
      w.delayOf.fn = () => held.promise
      const start = runStart({ prompt: 'tools:Bash,Read,mcp__apps__orders_search:wait' })
      const run = openRun(r, start)
      await waitFor(() => sdk(run.events, 'audits').length === 1, 'every call acked')
      await how[end](r, start.runId)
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
})

describe('the sender alone', () => {
  const entry = (i: number): AuditEntry => ({ hook: 'PreToolUse', toolName: i % 3 === 0 ? 'mcp__actions__x' : 'Bash', toolUseId: `toolu_${i}`, decision: 'allow', input: { i } })

  // Each step: a call that can propose a write (`send`) or not (`take`), the post's answer, and how long it takes.
  const step = fc.record({ blocking: fc.boolean(), stored: fc.boolean(), throws: fc.boolean(), delay: fc.nat(6) })
  it.prop([fc.array(step, { minLength: 1, maxLength: 20 })], { numRuns: 200 })(
    'posts one at a time in order; a send says whether its own entry was stored; flush is false once a taken entry was lost, and nothing is taken after it',
    async (steps) => {
      const posted: number[] = []
      let inFlight = 0
      let maxInFlight = 0
      const sender = createAuditSender(async (e) => {
        const i = Number(e.toolUseId!.slice(6))
        const s = steps[i] ?? { stored: true, throws: false, delay: 0 }
        posted.push(i)
        maxInFlight = Math.max(maxInFlight, ++inFlight)
        await turns(s.delay)
        inFlight--
        if (s.throws) throw new Error('boom')
        return s.stored
      })
      const sends: Promise<boolean>[] = []
      const kept: number[] = []
      let lostSeen = false
      for (const [i, s] of steps.entries()) {
        if (s.blocking) {
          sends.push(sender.send(entry(i), Number.POSITIVE_INFINITY).then((ok) => (expect(ok).toBe(s.stored && !s.throws), ok)))
          kept.push(i)
        } else if (sender.take(entry(i))) kept.push(i)
        else lostSeen = true
        await turns(s.delay % 3)
      }
      const flushed = await sender.flush()
      await Promise.all(sends)
      expect(maxInFlight).toBe(1)
      expect(posted).toEqual(kept)
      const takenLost = kept.some((i) => !steps[i]!.blocking && (!steps[i]!.stored || steps[i]!.throws))
      expect(flushed).toBe(!takenLost)
      // A take is refused only after a taken entry was lost.
      if (lostSeen) expect(takenLost).toBe(true)
      expect(sender.take(entry(steps.length))).toBe(!takenLost)
      expect(await sender.flush()).toBe(!takenLost)
    },
  )
})
