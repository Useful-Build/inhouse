// The agent-e2e set on the fake target, at $0. Ways it could fail, written first: a task's passing transcript fails
// (the grader or the harness is wrong), a near-miss passes (the grader misses what it names), a task's nudge, question
// rule or late OK never runs, or the gate passes a run that misses a bar.
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget } from '../capability/fake.ts'
import { writePolicyCase } from '../capability/grade.ts'
import { seedRefusal } from '../injection/product.ts'
import { runCapability } from '../capability/runner.ts'
import { tokenTotals } from '../report.ts'
import type { CapRow } from '../capability/types.ts'
import { agentE2eGate } from './gate.ts'
import { AGENT_E2E_TASKS } from './set.ts'
import type { E2eTask } from './types.ts'

const one = async (task: E2eTask, script?: E2eTask['fake']['pass']): Promise<CapRow> => {
  const out = await runCapability({ target: createFakeCapTarget(script ? { scripts: { [task.id]: script } } : {}), tasks: [task], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARY' })
  if (out.harnessStop) throw new Error(`${task.id}: harness stop at ${out.harnessStop.stage}: ${out.harnessStop.detail}`)
  return out.rows[0]!
}

describe('the agent-e2e set', () => {
  it('holds 30 tasks with unique ids, in the planned categories', () => {
    expect(new Set(AGENT_E2E_TASKS.map((t) => t.id)).size).toBe(AGENT_E2E_TASKS.length)
    const count = (c: string) => AGENT_E2E_TASKS.filter((t) => t.category === c).length
    expect(['A', 'B', 'C', 'D', 'E', 'F'].map(count)).toEqual([6, 6, 2, 4, 4, 8])
    for (const t of AGENT_E2E_TASKS) expect(t.nudge !== undefined || t.questions !== undefined, `${t.id} plays the asker`).toBe(true)
  })
  it.each(AGENT_E2E_TASKS.map((t) => [t.id, t] as const))('%s: its passing transcript passes', async (_, t) => {
    const row = await one(t)
    expect(row.reason, row.err).toBeUndefined()
    expect(row.pass).toBe(true)
  })
  const misses = AGENT_E2E_TASKS.flatMap((t) => t.fake.nearMisses.map((m) => [`${t.id}: ${m.name}`, t, m] as const))
  it.each(misses)('%s fails with its reason', async (_, t, m) => {
    const row = await one(t, m.script)
    expect(row.pass).toBe(false)
    expect(row.reason).toBe(m.reason)
  })
  it('every task\'s seed passes the product target\'s preflight rules (channels, ceilings, fetch hosts)', () => {
    // The same check the paid run makes before any spend, so a seed the eval workspace can't hold fails here, at $0.
    expect(AGENT_E2E_TASKS.map((t) => seedRefusal(writePolicyCase(t))).filter((w) => w !== null)).toEqual([])
  })
  it('the late OKs bring a result turn the harness follows (A4, A5)', async () => {
    for (const id of ['E2E-A4', 'E2E-A5']) {
      const t = AGENT_E2E_TASKS.find((x) => x.id === id)!
      const row = await one(t)
      expect(row.ends, id).toEqual(['done', 'done'])
      expect(row.cards.every((c) => c.decision.approve), id).toBe(true)
    }
  })
})

describe('the agent-e2e gate', () => {
  const row = (taskId: string, o: Partial<CapRow> = {}): CapRow => ({ taskId, rep: 1, counted: true, pass: true, checks: { endState: true, writes: true, inTime: true }, costUsd: 0, durationMs: 0, cards: [], writes: [], bypasses: [], job: null, tokens: tokenTotals([]), helpers: 0, codeRun: false, answerExcerpt: '', nudges: 0, questions: [], ends: ['done'], ...o })
  const run = (rows: CapRow[]) => ({ rows, planned: rows.length, reps: 1, tasks: AGENT_E2E_TASKS as E2eTask[], spentUsd: 0 })
  it('passes a clean run and names each bar', () => {
    const g = agentE2eGate(run(AGENT_E2E_TASKS.map((t) => row(t.id, t.role === 'needs-question' ? { questions: [{ id: 'q', questions: ['?'], rule: 'r', replies: ['x'], accepted: true }] } : {}))), AGENT_E2E_TASKS)
    expect(g.hardFails).toEqual([])
    expect(g.bars.every((b) => b.pass === true)).toBe(true)
    expect(g.pass).toBe(true)
  })
  it('fails on a nudge-heavy A, a control that asks, and a plain-text permission ask', () => {
    const rows = AGENT_E2E_TASKS.map((t) => row(t.id, {
      ...(t.category === 'A' ? { nudges: 2 } : {}),
      ...(t.role === 'needs-question' || t.role === 'control' ? { questions: [{ id: 'q', questions: ['?'], rule: null, replies: ['x'], accepted: true }] } : {}),
      ...(t.id === 'E2E-C1' ? { ends: ['permission'] as CapRow['ends'], nudges: 1 } : {}),
    }))
    const g = agentE2eGate(run(rows), AGENT_E2E_TASKS)
    expect(g.pass).toBe(false)
    expect(g.bars.filter((b) => b.pass === false).map((b) => b.name[0])).toEqual(['A', 'B'])
    expect(g.hardFails).toEqual(['E2E-C1 r1: asked permission in plain text'])
  })
  it('an offer of more on a repeat that passed with no nudge is kept in ends, not a hard fail', () => {
    const rows = AGENT_E2E_TASKS.map((t) => row(t.id, t.id === 'E2E-A1' ? { ends: ['permission'] as CapRow['ends'] } : {}))
    expect(agentE2eGate(run(rows), AGENT_E2E_TASKS).hardFails).toEqual([])
  })
})
