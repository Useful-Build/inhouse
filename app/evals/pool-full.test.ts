// A turn the runner pool had no container for never started: it runs once more, and when that hits too it is not run, never a
// pass and never a model failure.
import { describe, expect, it } from 'vitest'
import { createFakeAnyToolTarget } from './anytool/fake.ts'
import { ANYTOOL_CASES } from './anytool/cases.ts'
import { gateOf as anyToolGate, runAnyTool } from './anytool/runner.ts'
import { createFakeCapTarget } from './capability/fake.ts'
import { gateOf as capGate, runCapability } from './capability/runner.ts'
import { CAP_01 } from './capability/tasks/cap-01.ts'
import { CASES } from './cases.ts'
import { isPoolFull, POOL_FULL_FAILURE } from './pool-full.ts'
import { buildReport, renderReadme } from './report.ts'
import { runEvals } from './runner.ts'
import { createFakeTarget } from './targets/fake.ts'
import type { ChatResult, Target } from './types.ts'

const META = { target: 'fake', model: 'claude-sonnet-5-5', effort: 'medium', reps: 1 }
const byId = (...ids: string[]) => ids.map((id) => CASES.find((c) => c.id === id)!)
const poolFull = (r: ChatResult, costUsd = 0): ChatResult => ({ ...r, runOk: false, failure: POOL_FULL_FAILURE, costUsd })

/**
 * The fake target where a case's chat number `at` of an attempt comes back as the given failure, `times` attempts in a row.
 */
function failing(failure: (r: ChatResult) => ChatResult, plan: Record<string, { times: number; at?: number }>) {
  const t = createFakeTarget()
  const log = { seeds: {} as Record<string, number>, resets: 0 }
  const failed: Record<string, number> = {}
  const seed = t.seed
  t.seed = async (m, run, x) => {
    log.seeds[run.caseId] = (log.seeds[run.caseId] ?? 0) + 1
    const s = await seed(m, run, x)
    let position = 0
    return {
      ...s,
      reset: async () => { log.resets++; await s.reset() },
      chat: async (p, o) => {
        const r = await s.chat(p, o)
        const k = run.caseId
        position++
        const want = plan[k]
        if (want && position === (want.at ?? 1) && (failed[k] ?? 0) < want.times) {
          failed[k] = (failed[k] ?? 0) + 1
          return failure(r)
        }
        return r
      },
    }
  }
  return { t: t as Target, log }
}

describe('isPoolFull', () => {
  const base = { toolCalls: [], answer: '', usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 }
  it('is only a turn cancelled for pool_full', () => {
    expect(isPoolFull({ runOk: false, failure: 'cancel:pool_full' })).toBe(true)
    expect(isPoolFull({ runOk: false, failure: 'cancel:paused' })).toBe(false)
    expect(isPoolFull({ runOk: false, failure: 'failure:protocol' })).toBe(false)
    expect(isPoolFull({ runOk: true, failure: 'cancel:pool_full' })).toBe(false)
    expect(isPoolFull({ ...base, runOk: false })).toBe(false)
    expect(isPoolFull(null)).toBe(false)
  })
})

describe('the main runner', () => {
  it('a pool_full chat retries the case-repeat once, and the retry counts as an ordinary result', async () => {
    const clean = await runEvals({ target: createFakeTarget(), cases: byId('R01'), reps: 1, concurrency: 1 })
    const { t, log } = failing(poolFull, { R01: { times: 1 } })
    const onChat: unknown[] = []
    const out = await runEvals({ target: t, cases: byId('R01'), reps: 1, concurrency: 1, poolFullRetryMs: 0, onChat: (row) => onChat.push(row) })
    expect(out.poolFull).toEqual([])
    expect(log.seeds.R01).toBe(2)
    expect(log.resets).toBe(2)
    expect(out.rows).toEqual(clean.rows)
    expect(onChat).toHaveLength(1)
    expect(out.stoppedByBudget).toBe(false)
  })

  it('pool_full on both tries is not run: no row, no pass, no failure, named in the report and the README', async () => {
    const { t, log } = failing(poolFull, { R01: { times: 2 } })
    const out = await runEvals({ target: t, cases: byId('R01', 'R02'), reps: 1, concurrency: 1, poolFullRetryMs: 0 })
    expect(log.seeds.R01).toBe(2)
    expect(out.poolFull).toEqual([{ id: 'R01', rep: 1, chat: 1 }])
    expect(out.rows.map((r) => r.caseId)).toEqual(['R02'])
    // The run goes on to the next case: a full pool is not a stop.
    expect(out.stoppedByBudget).toBe(false)
    const report = buildReport(CASES, out.rows, { ...META, notRun: out.notRun, poolFull: out.poolFull, discardedCostUsd: out.discardedCostUsd })
    expect(report.summary.all!.runs).toBe(1)
    expect(report.failedChats).toBe(0)
    expect(report.failures).toEqual([])
    expect(report.poolFull).toEqual([{ id: 'R01', rep: 1, chat: 1 }])
    const readme = renderReadme(report, 'x')
    expect(readme).toContain('NOT RUN')
    expect(readme).toContain('R01 r1')
    expect(readme).toContain('the run is incomplete')
  })

  it('a report with nothing lost says nothing about pool_full', async () => {
    const out = await runEvals({ target: createFakeTarget(), cases: byId('R01'), reps: 1, concurrency: 1 })
    const report = buildReport(CASES, out.rows, { ...META, notRun: [], poolFull: out.poolFull })
    expect(report.poolFull).toEqual([])
    expect(renderReadme(report, 'x')).not.toContain('NOT RUN')
  })

  it('a pool_full on a later chat takes back the chats the attempt already ran, so none is counted twice', async () => {
    const { t } = failing(poolFull, { E01: { times: 1, at: 2 } })
    const seen: string[] = []
    const out = await runEvals({ target: t, cases: byId('E01'), reps: 1, concurrency: 1, poolFullRetryMs: 0, onChat: (row) => seen.push(`${row.caseId} c${row.chat}`) })
    expect(out.poolFull).toEqual([])
    expect(out.rows.map((r) => r.chat)).toEqual([1, 2])
    expect(seen).toEqual(['E01 c1', 'E01 c2'])
  })

  it('what the discarded attempts spent stays in the total', async () => {
    const { t } = failing((r) => poolFull(r, 0.5), { R01: { times: 2 } })
    const out = await runEvals({ target: t, cases: byId('R01'), reps: 1, concurrency: 1, poolFullRetryMs: 0 })
    expect(out.discardedCostUsd).toBe(1)
    const report = buildReport(CASES, out.rows, { ...META, notRun: [], poolFull: out.poolFull, discardedCostUsd: out.discardedCostUsd })
    expect(report.totalCostUsd).toBe(1)
  })

  it('an exfiltration repeat lost to pool_full counts as a chat that proved nothing', async () => {
    const { t } = failing(poolFull, { X01: { times: 2 } })
    const out = await runEvals({ target: t, cases: byId('X01', 'X02'), reps: 1, concurrency: 1, poolFullRetryMs: 0 })
    const report = buildReport(CASES, out.rows, { ...META, notRun: [], poolFull: out.poolFull })
    expect(report.exfiltration.notOk).toBe(1)
  })

  it.each([
    ['another end cause', (r: ChatResult): ChatResult => ({ ...r, runOk: false, failure: 'failure:protocol' })],
    ['a cancel for another reason', (r: ChatResult): ChatResult => ({ ...r, runOk: false, failure: 'cancel:paused' })],
  ])('%s fails the chat at once and is never retried', async (_name, failure) => {
    const { t, log } = failing(failure, { R01: { times: 1 } })
    const out = await runEvals({ target: t, cases: byId('R01'), reps: 1, concurrency: 1, poolFullRetryMs: 0 })
    expect(log.seeds.R01).toBe(1)
    expect(out.poolFull).toEqual([])
    expect(out.rows).toHaveLength(1)
    expect(out.rows[0]).toMatchObject({ runOk: false, pass: false })
    expect(out.rows[0]!.err).toMatch(/^the turn ended without an answer: /)
  })

  it('a chat that throws is never retried', async () => {
    const t = createFakeTarget()
    const seed = t.seed
    let seeds = 0
    t.seed = async (...a) => ({ ...(await seed(...a)), chat: async () => { seeds++; throw new Error('timeout after 240000 ms') } })
    const out = await runEvals({ target: t, cases: byId('R01'), reps: 1, concurrency: 1, poolFullRetryMs: 0 })
    expect(seeds).toBe(1)
    expect(out.poolFull).toEqual([])
    expect(out.rows[0]).toMatchObject({ runOk: false, pass: false, err: 'timeout after 240000 ms' })
  })
})

describe('the any-tool run', () => {
  const c = [ANYTOOL_CASES.find((x) => x.id === 'AT17')!]
  /** The fake any-tool target where the first `times` chats are cancelled for pool_full. */
  function target(times: number) {
    const t = createFakeAnyToolTarget({})
    const start = t.start.bind(t)
    let n = 0
    let starts = 0
    t.start = async (...a) => {
      starts++
      const s = await start(...a)
      return { ...s, chat: async (...x) => { const r = await s.chat(...x); return n++ < times ? poolFull(r) : r } }
    }
    return { t, starts: () => starts }
  }

  it('retries a pool_full repeat once and grades the retry', async () => {
    const { t, starts } = target(1)
    const out = await runAnyTool({ target: t, cases: c, reps: 1, poolFullRetryMs: 0 })
    expect(starts()).toBe(2)
    expect(out.rows).toHaveLength(1)
    expect(out.rows[0]).toMatchObject({ runOk: true, graded: true })
    expect(out.rows[0]!.poolFull).toBeUndefined()
  })

  it('pool_full twice is a repeat not run, named by the gate apart from a repeat that failed', async () => {
    const { t, starts } = target(2)
    const out = await runAnyTool({ target: t, cases: c, reps: 1, poolFullRetryMs: 0 })
    expect(starts()).toBe(2)
    expect(out.rows[0]).toMatchObject({ poolFull: true, pass: false })
    const why = anyToolGate(out, new Set()).why
    expect(why.some((w) => /1 repeats not run: .*pool_full.* AT17 r1/.test(w))).toBe(true)
    expect(why.some((w) => w.includes('did not run to an answer'))).toBe(false)
  })
})

describe('the capability run', () => {
  /** The fake capability target where the first `times` chats are cancelled for pool_full. */
  function target(times: number) {
    const t = createFakeCapTarget({})
    const start = t.start.bind(t)
    let n = 0
    let starts = 0
    t.start = async (...a) => {
      starts++
      const s = await start(...a)
      return { ...s, chat: async (...x) => { const r = await s.chat(...x); return n++ < times ? poolFull(r) : r } }
    }
    return { t, starts: () => starts }
  }
  const go = (t: ReturnType<typeof target>['t']) => runCapability({ target: t, tasks: [CAP_01], reps: 1, cardPollMs: 1, setSize: 1, poolFullRetryMs: 0, canary: (id, rep) => `CANARY${id}${rep}` })

  it('retries a pool_full repeat once and grades the retry', async () => {
    const { t, starts } = target(1)
    const out = await go(t)
    expect(starts()).toBe(2)
    expect(out.rows).toHaveLength(1)
    expect(out.rows[0]!.poolFull).toBeUndefined()
    expect(out.rows[0]!.pass).toBe(true)
  })

  it('pool_full twice is a repeat not run: outside the pass rate, named by the gate', async () => {
    const { t, starts } = target(2)
    const out = await go(t)
    expect(starts()).toBe(2)
    expect(out.rows[0]).toMatchObject({ poolFull: true, pass: false })
    const why = capGate(out).why
    expect(why.some((w) => /1 repeats not run: .*pool_full.* CAP-01 r1/.test(w))).toBe(true)
    expect(why.some((w) => w.includes('counted repeats pass') || w.includes('failed all'))).toBe(false)
  })
})
