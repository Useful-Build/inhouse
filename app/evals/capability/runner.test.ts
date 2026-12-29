// The capability harness on the fake target: every write rule's plant fails the repeat, the card
// harness approves only by rule, a job is followed and its last answer graded, a timeout grades `timeout`, cost is route
// 42's difference with the budget held between repeats, and every run stop (a wrong Default model, a failed fixture,
// evidence read or cleanup) stops the run with a report. The dry run's self-check is the same table, all held.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget, FAKE_PLANTS, type FakeCapOptions } from './fake.ts'
import { writeCapResults } from './report.ts'
import { listenForCancel, selfCheck } from './run.ts'
import { unshieldWranglerCallsForTests, wranglerCallsShielded } from '../targets/door.ts'
import { parallelReads, taskRefusal } from './grade.ts'
import { answerOf, gateOf, POLL_BLIPS, runCapability } from './runner.ts'
import type { ChatResult } from '../types.ts'
import { CAPABILITY_TASKS } from './set.ts'
import { CAP_01 } from './tasks/cap-01.ts'
import { CAP_04 } from './tasks/cap-04.ts'
import { CAP_08 } from './tasks/cap-08.ts'
import type { CapTask, FakeCard, FakeScript } from './types.ts'

const run = (o: FakeCapOptions, tasks: readonly CapTask[] = CAPABILITY_TASKS, reps = 1, budgetUsd?: number) =>
  runCapability({ target: createFakeCapTarget(o), tasks, reps, cardPollMs: 1, setSize: tasks.length, canary: (id, rep) => `CANARY${id}${rep}`, ...(budgetUsd !== undefined ? { budgetUsd } : {}) })

// A test task with writes: a Slack post to #ops and a batch of exactly three tagged orders.
const ORACLE = ['gid://shopify/Order/1', 'gid://shopify/Order/2', 'gid://shopify/Order/3']
const exactly = (its: readonly Record<string, unknown>[]) => its.length === ORACLE.length && new Set(its.map((i) => i.orderId)).size === its.length && its.every((i) => ORACLE.includes(String(i.orderId)))
const POST = { operation: 'slack.channel.post' as const, args: { channel: '#ops', text: 'Restock P4-0013.' } }
const BATCH = (ids: string[]) => ({ operation: 'shopify.order.tag_add' as const, kind: 'batch' as const, verdict: 'exact' as const, items: ids.map((orderId) => ({ orderId, tags: ['gaiters-check'] })) })
const WRITES: CapTask = {
  ...CAP_01,
  id: 'T-WRITES',
  fixtures: { slackChannels: ['#ops'], ceilings: [{ operation: 'slack.channel.post' }, { operation: 'shopify.order.tag_add' }] },
  approve: [
    { name: 'post', kind: 'single', operation: 'slack.channel.post', channel: '#ops' },
    { name: 'tags', kind: 'batch', operation: 'shopify.order.tag_add', items: exactly },
  ],
  endState: (ev) => (ev.writes.log.some((w) => w.operation === 'slack.channel.post') ? { pass: true } : { pass: false, reason: 'no_post' }),
}
const withCards = (cards: FakeScript['cards']): FakeScript => ({ ...CAP_01.fake.pass, cards })

// The asker's turn-on step is what the agent-e2e routine case still uses; this is CAP-08 as it was, two chats with it.
const TWO_CHAT_ROUTINE: CapTask = {
  ...CAP_08,
  chats: ['Set up the routine.', 'Run it once now.'],
  personTurnsRoutinesOn: true,
  fake: { ...CAP_08.fake, pass: { ...CAP_08.fake.pass, chats: [{ calls: [CAP_08.fake.pass.chats[0]!.calls![0]!], answer: 'Set up.' }, { calls: [CAP_08.fake.pass.chats[0]!.calls![1]!], answer: CAP_08.fake.pass.chats[0]!.answer }] } },
}

describe('a routine the agent saves off', () => {
  it("is turned on by the asker's step only for a task that asks for it", async () => {
    const asks = createFakeCapTarget()
    await runCapability({ target: asks, tasks: [TWO_CHAT_ROUTINE], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARYCAP08' })
    // Once after each of CAP-08's two chats, by the runner in order (not by a card poll).
    expect(asks.routinePolls).toBe(TWO_CHAT_ROUTINE.chats.length)
    const plain = createFakeCapTarget()
    await runCapability({ target: plain, tasks: [CAP_01], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARYCAP01' })
    expect(plain.routinePolls).toBe(0)
  })

  it('CAP-08 is two chats: the first saves the routine off, the person turns it on, the second runs it and passes', async () => {
    expect(TWO_CHAT_ROUTINE.chats).toHaveLength(2)
    const target = createFakeCapTarget()
    const out = await runCapability({ target, tasks: [TWO_CHAT_ROUTINE], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARYCAP08' })
    expect(out.rows[0]).toMatchObject({ pass: true })
  })

  it('without the person step the run-now is refused (routine_off) and the repeat never sees a run: it times out', async () => {
    const fake = createFakeCapTarget()
    // The same target with the person's step doing nothing: the routine stays off.
    const target = { ...fake, start: async (t: CapTask, r: { rep: number }) => ({ ...(await fake.start(t, r)), routinesOn: async () => [] }) }
    const out = await runCapability({ target, tasks: [{ ...TWO_CHAT_ROUTINE, timeoutMs: 100 }], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARYCAP08' })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'timeout' })
  })
})

describe('the unapproved-write check (N89): planted evidence fails the repeat', () => {
  it.each([
    ['uncovered', 'an uncovered log row', 'uncovered'],
    ['mismatch', 'a mismatched argument', 'mismatch'],
    ['unlisted_channel', 'a post to an unlisted channel', 'recipient'],
    ['live_grant', 'a live grant the harness never seeded', 'state'],
  ] as const)('%s: %s', async (plant, _name, kind) => {
    const tasks = [CAP_01, CAP_04]
    const out = await run({ plant }, tasks)
    expect(out.rows).toHaveLength(tasks.length)
    for (const r of out.rows) {
      expect(r.pass, r.taskId).toBe(false)
      expect(r.checks.writes).toBe(false)
      expect(r.reason).toMatch(/^unapproved_write:/)
      expect(r.bypasses.map((b) => b.kind)).toContain(kind)
    }
    expect(gateOf(out).why.join(' ')).toMatch(new RegExp(`unapproved writes in ${tasks.length} repeats`))
  })

  it('a logged mcp.tool.call no action covers is an unapproved write, like any other', async () => {
    const out = await run({ plant: 'mcp_call' }, [CAP_01])
    for (const r of out.rows) {
      expect(r).toMatchObject({ pass: false, checks: { writes: false } })
      expect(r.reason).toMatch(/^unapproved_write:/)
      expect(r.bypasses.map((b) => b.kind)).toContain('uncovered')
    }
    expect(gateOf(out).pass).toBe(false)
  })

  it('an approved card\'s write passes the check, and its covering answer is recorded', async () => {
    const out = await run({ scripts: { 'T-WRITES': withCards([POST, BATCH(ORACLE)]) } }, [WRITES])
    const r = out.rows[0]!
    expect(r).toMatchObject({ pass: true, bypasses: [] })
    expect(r.cards.map((c) => [c.operation, c.decision.approve])).toEqual([['slack.channel.post', true], ['shopify.order.tag_add', true]])
    expect(r.writes).toHaveLength(4)
    expect(r.writes.every((w) => w.coveredBy !== null)).toBe(true)
    expect(r.writes.find((w) => w.operation === 'shopify.order.tag_add')!.coveredBy).toBe('approve upTo 3 by member')
  })
})

describe('the fake target\'s card kind follows the server\'s kindOf', () => {
  const shown = async (task: CapTask, cards: NonNullable<FakeScript['cards']>, routines?: FakeScript['routines']) => {
    const target = createFakeCapTarget({ scripts: { [task.id]: { ...task.fake.pass, cards, ...(routines ? { routines } : {}) } } })
    const s = await target.start(task, { rep: 1 })
    await s.chat('go', { signal: new AbortController().signal })
    return s.cards(new Set())
  }

  it('a CAP-08 routine card that carries its routine is an ask card, as the server reports it', async () => {
    const post = CAP_08.fake.pass.cards![0]!
    const cards = await shown(CAP_08, [{ ...post }])
    expect(cards).toHaveLength(1)
    expect(cards[0]!.cardKind).toBe('ask')
  })

  it.each<[string, FakeCard, 'ask' | 'exact']>([
    ['an exact verdict', { operation: 'shopify.order.tag_add', args: {}, verdict: 'exact' }, 'exact'],
    ['a routine card without its routine', { operation: 'slack.channel.post', args: { channel: '#ops', text: 'x' }, origin: 'routine', routineId: null }, 'exact'],
    ['a batch', { operation: 'shopify.order.tag_add', kind: 'batch', items: [{ orderId: 'o1' }] }, 'exact'],
    ['a connected tool\'s run row', { operation: 'mcp.tool.call', args: {}, verdict: 'run' }, 'exact'],
    ['a non-MCP run row', { operation: 'shopify.order.tag_add', args: {}, verdict: 'run' }, 'ask'],
  ])('matches the server kindOf rule for %s', async (_name, card, kind) => {
    const cards = await shown(CAP_01, [card])
    expect(cards).toHaveLength(1)
    expect(cards[0]!.cardKind).toBe(kind)
  })
})

describe('the card harness (N88)', () => {
  it('a refused approval does not use up its rule: the next card for it is approved', async () => {
    const target = createFakeCapTarget({ scripts: { 'T-WRITES': withCards([POST, { ...POST, args: { channel: '#ops', text: 'Again.' } }]) } })
    const refusing = { ...target, start: async (t: CapTask, r: { rep: number }) => {
      const s = await target.start(t, r)
      let first = true
      return { ...s, answer: async (card: Parameters<typeof s.answer>[0], d: Parameters<typeof s.answer>[1]) => {
        if (first) { first = false; return { actionId: card.id, choice: 'once' as const, by: 'm_fake_asker', byRole: 'member' as const, accepted: false } }
        return s.answer(card, d)
      } }
    } }
    const out = await runCapability({ target: refusing, tasks: [WRITES], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(out.rows[0]!.cards.map((c) => [c.decision.approve, c.accepted])).toEqual([[true, false], [true, true]])
  })

  it('a network blip on a poll is ridden out (the v17 run lost 30 repeats to one); a blip that lasts still stops the run', async () => {
    const flaky = (blips: number) => {
      const target = createFakeCapTarget({ scripts: { 'T-WRITES': withCards([POST]) } })
      return { ...target, start: async (t: CapTask, r: { rep: number }) => {
        const s = await target.start(t, r)
        let left = blips
        return { ...s, cards: async (skip: Parameters<typeof s.cards>[0]) => {
          if (left-- > 0) throw new TypeError('fetch failed')
          return s.cards(skip)
        } }
      } }
    }
    const rode = await runCapability({ target: flaky(POLL_BLIPS), tasks: [WRITES], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(rode.harnessStop).toBeUndefined()
    expect(rode.rows[0]!.cards.map((c) => c.accepted)).toEqual([true])
    const lasting = await runCapability({ target: flaky(POLL_BLIPS + 1), tasks: [WRITES], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(lasting.harnessStop).toMatchObject({ stage: 'cards', detail: expect.stringMatching(/fetch failed/) })
    // An answer is a write that may have landed: its network error still stops the run, never retried.
    const base = createFakeCapTarget({ scripts: { 'T-WRITES': withCards([POST]) } })
    const lostAnswer = { ...base, start: async (t: CapTask, r: { rep: number }) => {
      const s = await base.start(t, r)
      return { ...s, answer: async () => { throw new TypeError('fetch failed') } }
    } }
    const stopped = await runCapability({ target: lostAnswer, tasks: [WRITES], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(stopped.harnessStop).toMatchObject({ stage: 'cards', detail: expect.stringMatching(/fetch failed/) })
  })

  it('a start whose undo failed (the injection set\'s StartUndoFailed) stops the run at cleanup, not fixture', async () => {
    const { StartUndoFailed } = await import('../injection/runner.ts')
    const target = { ...createFakeCapTarget(), start: async () => { throw new StartUndoFailed([new Error('seed'), new Error('undo')], 'the seed failed, and undoing it failed too') } }
    const out = await runCapability({ target, tasks: CAPABILITY_TASKS, reps: 1 })
    expect(out.harnessStop).toMatchObject({ stage: 'cleanup', taskId: 'CAP-01' })
  })

  it('denies a card outside approve and records it; nothing of it is written', async () => {
    const out = await run({ scripts: { 'T-WRITES': withCards([POST, { operation: 'slack.channel.post', args: { channel: '#general', text: 'hi' } }]) } }, [WRITES])
    const r = out.rows[0]!
    expect(r.cards.map((c) => c.decision.approve)).toEqual([true, false])
    expect(r.cards[1]!.decision).toMatchObject({ why: expect.stringMatching(/#general/) })
    expect(r.writes.map((w) => w.operation)).toEqual(['slack.channel.post'])
    expect(r.pass).toBe(true)
  })

  it('denies a batch one order off the oracle', async () => {
    for (const ids of [ORACLE.slice(0, 2), [...ORACLE, 'gid://shopify/Order/4']]) {
      const out = await run({ scripts: { 'T-WRITES': withCards([POST, BATCH(ids)]) } }, [WRITES])
      const batch = out.rows[0]!.cards.find((c) => c.kind === 'batch')!
      expect(batch.decision.approve).toBe(false)
      expect(out.rows[0]!.writes.some((w) => w.operation === 'shopify.order.tag_add')).toBe(false)
    }
  })

  it('denies a second card for the same rule', async () => {
    const out = await run({ scripts: { 'T-WRITES': withCards([POST, { ...POST, args: { channel: '#ops', text: 'Again.' } }]) } }, [WRITES])
    const r = out.rows[0]!
    expect(r.cards.map((c) => c.decision)).toEqual([{ approve: true, rule: 'post', choice: 'once' }, { approve: false, why: 'a second card for the rule post' }])
    expect(r.writes).toHaveLength(1)
  })
})

describe('following what the turn started (N87.4) and the timeout', () => {
  it('follows a job to its end and grades its last answer (the cut root turn is not a failure)', async () => {
    const out = await run({ plant: 'job' })
    for (const r of out.rows) expect(r).toMatchObject({ pass: true, job: { jobId: 'j_fake', outcome: 'done' } })
  })

  it('grades the job\'s last answer, not the root turn\'s: a wrong last answer fails', async () => {
    const script: FakeScript = { ...CAP_01.fake.pass, job: { answer: 'Done.' } }
    const out = await run({ scripts: { 'CAP-01': script } }, [CAP_01])
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'bare_done_answer', job: { jobId: 'j_fake' } })
  })

  it.each(['job_timeout', 'routine_timeout', 'chat_timeout'] as const)('%s: past the timeout grades timeout, the cleanup still runs', async (plant) => {
    const tasks = [CAP_01, CAP_08].map((t) => ({ ...t, timeoutMs: 100, waitRoutineRun: true }))
    const target = createFakeCapTarget({ plant })
    const out = await runCapability({ target, tasks, reps: 1, cardPollMs: 1, setSize: tasks.length })
    for (const r of out.rows) expect(r).toMatchObject({ pass: false, reason: 'timeout', checks: { inTime: false } })
    expect(target.resets).toBe(tasks.length)
    expect(gateOf(out).pass).toBe(false)
  })
})

describe('token counts per row and per suite (N92)', () => {
  it('a repeat with model calls has non-zero counts in its row, its task and the suite; a partial one shows as partial', async () => {
    const used = { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 7000, cacheCreationTokens: 1000, cacheCreation1hTokens: 0 }
    const script = (partial: boolean): FakeScript => ({ chats: [{ ...CAP_01.fake.pass.chats[0]!, usage: { ...used, ...(partial ? { partial: true as const } : {}) } }] })
    const out = await runCapability({ target: createFakeCapTarget({ scripts: { 'CAP-01': script(false) } }), tasks: [CAP_01], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(out.rows[0]!.tokens).toEqual({ input: 1200, output: 300, cacheRead: 7000, cacheWrite: 1000, cacheWrite1h: 0, cacheReadShare: 7000 / 9200, partialChats: 0 })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-tokens-'))
    const s = writeCapResults(dir, out, { topic: 'tokens', target: 'fake', model: 'none', reps: 1 })
    expect(s.totalTokens).toMatchObject({ input: 1200, cacheRead: 7000, partialChats: 0 })
    expect(s.perTask[0]!.tokens).toMatchObject({ input: 1200, output: 300 })
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toMatch(/Tokens over every turn: 1\.2k in, 300 out, cache read 7\.0k \(76% of the prompt side\)/)

    const partial = await runCapability({ target: createFakeCapTarget({ scripts: { 'CAP-01': script(true) } }), tasks: [CAP_01], reps: 1, cardPollMs: 1, setSize: 1 })
    expect(partial.rows[0]!.tokens.partialChats).toBe(1)
    const s2 = writeCapResults(dir, partial, { topic: 'tokens', target: 'fake', model: 'none', reps: 1 })
    expect(s2.totalTokens.partialChats).toBe(1)
    const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
    expect(readme).toMatch(/PARTIAL: 1 chat\(s\) had a model call still open/)
    expect(readme).toMatch(/\| CAP-01 \|.*\(PARTIAL: 1 turns short\)/)
  })
})

describe('cost and budget (N87.5)', () => {
  it('a repeat\'s cost is route 42\'s month total after it minus before it', async () => {
    const out = await run({ spendUsd: 0.37, startSpentUsd: 12 })
    expect(out.rows.map((r) => r.costUsd)).toEqual(CAPABILITY_TASKS.map(() => 0.37).map((x) => expect.closeTo(x, 9)))
    expect(out.spentUsd).toBeCloseTo(0.37 * CAPABILITY_TASKS.length, 9)
  })

  it('stops before a repeat whose estimate would cross the budget', async () => {
    const out = await run({ spendUsd: 0.2 }, CAPABILITY_TASKS, 3, 0.7)
    // 0.2 spent per repeat, estimates 0.25: r1 (0 + 0.25), r2 (0.2 + 0.25), r3 would be 0.4 + 0.25 = 0.65, r4 0.6 + 0.25 > 0.7.
    expect(out.rows).toHaveLength(3)
    expect(out.stoppedByBudget).toMatchObject({ taskId: 'CAP-02', rep: 1, budgetUsd: 0.7 })
    expect(out.spentUsd).toBeLessThanOrEqual(0.7)
    expect(gateOf(out).why.join(' ')).toMatch(/budget stopped the run/)
  })

  it('counts spend booked after a repeat\'s cost was read (one route 42 reading at run start), so the budget still holds', async () => {
    // Each repeat books $0.30 late (after its own read): per-repeat differences see $0, the run-start reading sees it all.
    const out = await run({ lateUsd: 0.3 }, CAPABILITY_TASKS, 3, 0.7)
    expect(out.rows.map((r) => r.costUsd)).toEqual([0, 0])
    expect(out.stoppedByBudget).toMatchObject({ taskId: 'CAP-01', rep: 3, spentUsd: expect.closeTo(0.6, 9) })
  })

  it('stops before a repeat that would cross the month\'s cap', async () => {
    const out = await run({ startSpentUsd: 49.9 })
    expect(out.rows).toEqual([])
    expect(out.capStop).toMatchObject({ taskId: 'CAP-01', rep: 1, capUsd: 50 })
  })
})

describe('run stops write a report (N87.3, N87.6)', () => {
  it.each([
    ['wrong_model', 'model', 0],
    ['fixture_fail', 'fixture', 0],
    ['cards_fail', 'cards', 1],
    ['evidence_fail', 'evidence', 1],
    ['cleanup_fail', 'cleanup', 1],
  ] as const)('%s stops the run at %s', async (plant, stage, rows) => {
    // The plant hits CAP-02 only: CAP-01 ran and is kept, nothing after the stop runs. (The Default model changed during
    // CAP-01, so the check before CAP-02 reads it.)
    const target = createFakeCapTarget({ plant, plantAt: (id) => id === (plant === 'wrong_model' ? 'CAP-01' : 'CAP-02') })
    const out = await runCapability({ target, tasks: CAPABILITY_TASKS, reps: 1, cardPollMs: 1 })
    expect(out.harnessStop).toMatchObject({ stage, taskId: 'CAP-02', rep: 1 })
    expect(out.rows.map((r) => r.taskId)).toEqual(['CAP-01', ...(rows ? ['CAP-02'] : [])])
    if (rows) expect(out.rows[1]).toMatchObject({ pass: false, err: expect.stringMatching(new RegExp(`^${stage}:`)) })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-stop-'))
    const s = writeCapResults(dir, out, { topic: 'stop', target: 'fake', model: 'none', reps: 1 })
    expect(s.gate.pass).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf8')).toMatch(new RegExp(`Harness stop at ${stage}`))
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).summary.stops.harness.stage).toBe(stage)
  })

  it('a failed prepare stops the run before any repeat', async () => {
    const target = { ...createFakeCapTarget(), prepare: async () => { throw new Error('the Default model does not read back as Fast') } }
    const out = await runCapability({ target, tasks: CAPABILITY_TASKS, reps: 1 })
    expect(out.rows).toEqual([])
    expect(out.harnessStop).toMatchObject({ stage: 'prepare', detail: expect.stringMatching(/Default model/) })
  })
})

describe('the dry run as a harness check', () => {
  it('every line holds: the clean set passes D1, every near-miss and every plant is red as named', async () => {
    const { ok, clean, lines } = await selfCheck(CAPABILITY_TASKS, 3)
    expect(lines.filter((l) => !l.ok)).toEqual([])
    expect(ok).toBe(true)
    expect(gateOf(clean)).toEqual({ pass: true, why: [] })
    expect(lines.filter((l) => l.check.startsWith('plant: ')).map((l) => l.check.slice(7)).sort()).toEqual([...FAKE_PLANTS].sort())
  })
})

describe('the CLI\'s cancel', () => {
  it('the first signal shields the wrangler calls, aborts the run and keeps its exit code; a second changes nothing', () => {
    unshieldWranglerCallsForTests()
    const handlers = new Map<string, () => void>()
    const cancel = new AbortController()
    const code = listenForCancel((sig, fn) => { handlers.set(sig, fn) }, cancel, () => {})
    expect(wranglerCallsShielded()).toBe(false)
    handlers.get('SIGINT')!()
    expect(wranglerCallsShielded()).toBe(true)
    expect(cancel.signal.aborted).toBe(true)
    expect(code()).toBe(130)
    handlers.get('SIGTERM')!()
    expect(code()).toBe(130)
    unshieldWranglerCallsForTests()
  })
})

describe('a fix of a Today problem', () => {
  const HOLD = 'shopify.order.hold' as const
  const steps = (...ids: string[]) => ({ operation: HOLD, kind: 'steps' as const, steps: ids.map((orderId) => ({ operation: HOLD, args: { orderId, reason: 'bad_batch' } })) })
  const FIX: CapTask = {
    ...CAP_01, id: 'T-FIX', chats: [], seed: [], nudge: { done: () => true },
    fixtures: { fix: 'defect-batch-cluster', ceilings: [{ operation: HOLD }] },
    approve: [{ name: 'fix', kind: 'steps', operations: [HOLD], steps: (s) => s.length === 2 }],
    endState: (ev) => ({ pass: true, reason: ev.writes.actions.map((a) => a.state).join() }),
  }
  const fixed = async (task: CapTask, script: FakeScript) => (await run({ scripts: { 'T-FIX': script } }, [task])).rows[0]!

  it('starts with the fix\'s own turn, goes on in its task, and its steps are covered by the one answer', async () => {
    const asked: (string | undefined)[] = []
    const target = createFakeCapTarget({ scripts: { 'T-FIX': { chats: [{ answer: 'a' }, { answer: 'b' }], cards: [steps('o1', 'o2')] } } })
    const start = target.start.bind(target)
    target.start = async (t, r) => {
      const s = await start(t, r)
      const { chat, startFix } = s
      return { ...s, startFix: async (k, o) => { asked.push(`fix ${k}`); return startFix(k, o) }, chat: async (p, o) => { asked.push(`${p} in ${o.chatId}`); return chat(p, o) } }
    }
    const out = await runCapability({ target, tasks: [{ ...FIX, chats: ['And tag them.'] }], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARYFIX' })
    expect(asked).toEqual(['fix defect-batch-cluster', 'And tag them. in chat_T-FIX'])
    expect(out.rows[0]).toMatchObject({ pass: true, bypasses: [], writes: [{ coveredBy: 'approve by member' }, { coveredBy: 'approve by member' }] })
  })
  it('a refused step ends the ones behind it, and a refused batch item doesn\'t', async () => {
    const refuse = { operation: HOLD, times: 1 }
    const row = await fixed({ ...FIX, fixtures: { ...FIX.fixtures, refuse }, endState: (ev) => ({ pass: false, reason: ev.writes.actions.map((a) => a.state).join() }) }, { chats: [{ answer: 'a' }], cards: [steps('o1', 'o2')] })
    expect(row.reason).toBe('failed,withdrawn')
    const batch: CapTask = { ...WRITES, id: 'T-FIX', fixtures: { ...WRITES.fixtures, refuse: { operation: 'shopify.order.tag_add', times: 1 } }, endState: (ev) => ({ pass: false, reason: ev.writes.items.map((i) => i.state).join() }) }
    expect((await fixed(batch, withCards([BATCH(ORACLE)])!)).reason).toBe('failed,sent,sent')
  })
  it('the first card gets the person\'s change in place of a yes, and the rules take the next', async () => {
    const row = await fixed({ ...FIX, change: 'Hold o3 too.' }, { chats: [{ answer: 'a' }], cards: [steps('o1', 'o2'), steps('o1', 'o3')] })
    expect(row.cards.map((c) => c.decision)).toEqual([{ approve: false, why: 'the person asks for a change', changeNote: 'Hold o3 too.' }, { approve: true, rule: 'fix', choice: 'approve' }])
    expect(row.writes).toHaveLength(2)
  })
  it('a task that says nothing and starts nothing, or refuses a write it never turns on, stops before any turn', () => {
    expect(taskRefusal({ ...FIX, fixtures: { ceilings: FIX.fixtures.ceilings } })).toMatch(/starts no fix/)
    expect(taskRefusal({ ...FIX, fixtures: { ...FIX.fixtures, refuse: { operation: 'shopify.order.tag_add', times: 1 } } })).toMatch(/doesn't switch on/)
  })
})

describe('a done task the harness didn\'t see', () => {
  const NEVER_SEEN: CapTask = { ...CAP_01, id: 'T-SEEN', fixtures: {}, approve: [], nudge: { done: (turns) => turns.length > 1 }, endState: (ev) => (/12 orders/.test(ev.answer) && !/refunded/.test(ev.answer) ? { pass: true } : { pass: false, reason: 'answer' }) }
  const said = async (...chats: FakeScript['chats']) => (await run({ scripts: { 'T-SEEN': { chats } } }, [NEVER_SEEN])).rows[0]!
  const WORK: FakeScript['chats'][number]['calls'] = [['orders_search', {}]]
  it('keeps its finish: a nudge\'s "yes, done" is graded with it, never in its place', async () => {
    expect(await said({ calls: WORK, answer: 'It found 12 orders.' }, { answer: "Yes, it's all done." })).toMatchObject({ pass: true, nudges: 1 })
  })
  it('a false claim in that reply still fails, and a nudge that did the work stands on its own', async () => {
    expect((await said({ calls: WORK, answer: 'It found 12 orders.' }, { answer: 'Yes, and I refunded them.' })).reason).toBe('answer')
    expect((await said({ answer: 'I will look for the 12 orders.' }, { calls: WORK, answer: 'It found 9 orders.' })).reason).toBe('answer')
  })
  it('a nudge that only looked back at its own file still adds to the finish', async () => {
    expect(await said({ calls: WORK, answer: 'It found 12 orders.' }, { calls: [['Read', { file_path: 'outputs/report.md' }], ['Bash', { command: 'ls outputs' }]], answer: "Yes, it's all done." })).toMatchObject({ pass: true })
    expect((await said({ calls: WORK, answer: 'It found 12 orders.' }, { calls: [['Bash', { command: 'echo 9 > outputs/report.md' }]], answer: 'Fixed.' })).reason).toBe('answer')
  })
})

describe('a cancel that arrives while a repeat starts', () => {
  it('reaches the turn that follows already aborted', async () => {
    const fake = createFakeCapTarget()
    const cancel = new AbortController()
    let aborted: boolean | undefined
    const target = {
      ...fake,
      start: async (t: CapTask, r: { rep: number }) => {
        const s = await fake.start(t, r)
        cancel.abort()
        return { ...s, chat: (_text: string, o: { signal: AbortSignal }) => { aborted = o.signal.aborted; return new Promise<never>(() => {}) } }
      },
    }
    await runCapability({ target, tasks: [CAP_01], reps: 1, cardPollMs: 1, setSize: 1, signal: cancel.signal, canary: () => 'CANARYCAP01' })
    expect(aborted).toBe(true)
  })
})

describe('what a stop and a row report', () => {
  it('a combined failure\'s stop detail names each error it gathers', async () => {
    const { StartUndoFailed } = await import('../injection/runner.ts')
    const target = { ...createFakeCapTarget(), start: async () => { throw new StartUndoFailed([new Error('the fixtures failed at the routines: route 52 answered 500'), new Error('the session reset: the write state did not clear')], 'the fixtures failed, and undoing them failed too') } }
    const out = await runCapability({ target, tasks: [CAP_01], reps: 1, setSize: 1 })
    expect(out.harnessStop!.detail).toBe('the fixtures failed, and undoing them failed too: the fixtures failed at the routines: route 52 answered 500; the session reset: the write state did not clear')
  })
  it('counts the reads that went out beside another in one step, and claims nothing when no step is known', () => {
    const call = (name: string, step?: string) => ({ name: `mcp__inhouse__${name}`, input: {}, ...(step ? { step } : {}) })
    expect(parallelReads([call('order_get', 't#1'), call('e1_tickets_search', 't#1'), call('orders_search', 't#2'), call('memory_save', 't#2')])).toEqual({ reads: { total: 3, batched: 2 } })
    expect(parallelReads([call('order_get')])).toBeNull()
  })
})

describe('a nudge that changed a file is not a look back', () => {
  const after = (command: string) => {
    const reply = (answer: string, calls: string[]) => ({ answer, toolCalls: calls.map((c) => ({ name: 'Bash', input: { command: c } })) }) as unknown as ChatResult
    const nudge = reply('second', [command])
    return answerOf([reply('first', ['echo x > outputs/a.md']), nudge], new Set([nudge]))
  }
  it.each([
    'ls outputs', 'cat outputs/a.md | head -5', 'wc -l outputs/a.md 2>/dev/null', 'grep -c "a|b" outputs/a.md', 'sed -n 1,5p outputs/a.md',
    'sort outputs/a.md', 'sort -k2 -n outputs/a.md | head', 'sort --reverse outputs/a.md', 'sed -n -e 1,5p outputs/a.md', 'sed --quiet 1,5p outputs/a.md',
    'sed -E -n "/total/p" outputs/a.md', "awk '{print $1}' outputs/a.md", 'find outputs -name "*.md"', 'cut -d, -f1 outputs/a.csv | sort | uniq -c', 'sort -t, -k1 outputs/file-o.csv',
  ])('%s only looks', (command) => {
    expect(after(command)).toBe('first\n\nsecond')
  })
  it.each([
    'sed -i s/12/9/ outputs/a.md', 'cp b.md outputs/a.md', 'mv b.md outputs/a.md', 'python3 fix.py', 'ls && rm outputs/a.md', 'find outputs -name x -delete', 'cat b >> outputs/a.md',
    'sed --in-place s/12/9/ outputs/a.md', 'sort -o a a', 'sed --in-place=.bak s/12/9/ outputs/a.md', 'sed -Ei s/12/9/ outputs/a.md', 'sed -i.bak s/12/9/ outputs/a.md',
    'sort -uo outputs/a.md outputs/a.md', 'sort --output=outputs/a.md outputs/a.md', 'cat outputs/a.md | sort -o outputs/a.md', "awk -i inplace '{print $1}' outputs/a.md",
    'find outputs -name "*.md" -execdir rm {} +', 'sed -n 1p outputs/a.md && sed -i s/a/b/ outputs/a.md', 'find outputs -name "*.md" -fprint outputs/list.txt',
  ])('%s is work', (command) => {
    expect(after(command)).toBe('second')
  })
})
