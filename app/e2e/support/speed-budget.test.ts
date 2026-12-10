import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GATES, checkScenario, parseBenchLines, perReadMs, proposeBudgets, runsOf, validateBudgets } from './speed-budget.ts'
import type { Budgets, Run } from './speed-budget.ts'

const M = 'record.container.marks.'
/** A send: the container took `before` ms to its first request after the run was admitted, and `save` to save after the result. */
const send = (before: number, save = 100, start = 300, facts = 8): Run => ({
  [`${M}user`]: 80, [`${M}spawn`]: 200, [`${M}first_request`]: 80 + before, [`${M}result`]: 3000, [`${M}end`]: 3000 + save,
  'record.start_ms': start, 'record.start.facts_ms': facts,
})
const many = (n: number, make: (i: number) => Run) => Array.from({ length: n }, (_, i) => make(i))

const budgets: Budgets = {
  from: 'test', do_d1_ms: 10, minRuns: 3,
  scenarios: {
    'S2-fresh': {
      pre_request_ms: { median: 1000, worst: 1500, why: 'x' },
      save_ms: { median: 200, worst: 400, why: 'x' },
      start_ms: { median: 400, worst: 600, why: 'x' },
    },
    S3: { kept_turn: { minShare: 0.75, why: 'x' } },
  },
}
const only = (scenario: string, runs: Run[]) => checkScenario(scenario, runs, budgets)

describe('the speed bench\'s clock budgets', () => {
  it('passes runs under both budgets', () => {
    const v = only('S2-fresh', many(5, () => send(900)))
    expect(v.map(x => [x.metric, x.status])).toEqual([['pre_request_ms', 'ok'], ['save_ms', 'ok'], ['start_ms', 'ok']])
  })

  it('fails when the median is over, naming the scenario, the number, both values and what to do', () => {
    const runs = many(5, () => send(1100))
    const [over] = only('S2-fresh', runs).filter(x => x.status === 'over')
    expect(over!.metric).toBe('pre_request_ms')
    expect(over!.note).toContain('S2-fresh pre_request_ms: median 1100 ms against 1000 ms')
    expect(over!.note).toContain('Dispatch the bench once more on the same commit')
    expect(over!.note).toContain('red only if it is over in two dispatches')
    expect(over!.note).toContain('Lane 4')
  })

  it('fails when only the worst run is over, and says it is the worst run', () => {
    const runs = [...many(4, () => send(900)), send(1600)]
    const [over] = only('S2-fresh', runs).filter(x => x.status === 'over')
    expect(over!.note).toContain('worst run 1600 ms against 1500 ms')
    expect(over!.note).not.toContain('median')
  })

  it('skips a number with fewer than 3 values, with a note, and does not pass it', () => {
    const v = only('S2-fresh', many(2, () => send(5000)))
    expect(v.every(x => x.status === 'skipped')).toBe(true)
    expect(v[0]!.note).toBe('S2-fresh pre_request_ms: only 2 values (fewer than 3), so this budget was not checked')
    expect(only('S2-fresh', [])[0]!.note).toContain('only 0 values')
  })

  it('leaves out of the count a run that lacks a mark the number needs', () => {
    const runs = [send(5000), send(5000), { 'record.start_ms': 300 }]
    expect(only('S2-fresh', runs).find(x => x.metric === 'pre_request_ms')!.status).toBe('skipped')
  })

  it('checks a scenario with no budgets as nothing', () => {
    expect(only('S1', many(5, () => send(99999)))).toEqual([])
  })

  describe('a phase that crosses object to database', () => {
    const slow = many(5, () => send(900, 100, 700, 110))
    it('is allowed 4 more reads at this dispatch\'s per-read cost over the reference\'s', () => {
      const v = only('S2-fresh', slow).find(x => x.metric === 'start_ms')!
      expect(v.status).toBe('ok')
      expect(v.allowed).toEqual({ median: 400 + 4 * 100, worst: 600 + 4 * 100 })
    })
    it('is over when it grows by more than the reads explain, and says what it added', () => {
      const v = only('S2-fresh', many(5, () => send(900, 100, 1200, 110))).find(x => x.metric === 'start_ms')!
      expect(v.status).toBe('over')
      expect(v.note).toContain('median 1200 ms against 800 ms')
      expect(v.note).toContain('per-read cost of 110 ms against 10 ms')
    })
    it('never gets tighter when the dispatch reads faster than the reference', () => {
      const v = only('S2-fresh', many(5, () => send(900, 100, 350, 2))).find(x => x.metric === 'start_ms')!
      expect(v.allowed).toEqual({ median: 400, worst: 600 })
    })
    it('is reported and not gated without a per-read cost', () => {
      const runs = many(5, () => { const { 'record.start.facts_ms': _, ...rest } = send(900, 100, 99999); return rest })
      const v = only('S2-fresh', runs).find(x => x.metric === 'start_ms')!
      expect(v.status).toBe('skipped')
      expect(v.note).toContain('not gated')
    })
  })

  it('gates the share of follow-ups a kept session served by its floor', () => {
    const kept = (): Run => ({ [`${M}end`]: 4000 })
    const fresh = (): Run => ({ [`${M}end`]: 4000, [`${M}spawn`]: 200 })
    expect(only('S3', [kept(), kept(), kept(), fresh()])[0]!.status).toBe('ok')
    const v = only('S3', [kept(), fresh(), fresh(), fresh()])[0]!
    expect(v.status).toBe('over')
    expect(v.note).toContain('S3 kept_turn: 0.25 of runs against a floor of 0.75')
  })

  it('reads a run\'s per-read cost as the median of its facts reads', () => {
    expect(perReadMs(many(5, i => send(1, 1, 1, [5, 9, 7, 20, 8][i]!)))).toBe(8)
    expect(perReadMs([{ x: 1 }])).toBeNull()
  })
})

describe('the committed budgets file', () => {
  it('is a valid file whose every number is one a gate defines for that scenario', () => {
    const file = validateBudgets(JSON.parse(readFileSync(new URL('../real/speed-budgets.json', import.meta.url), 'utf8')))
    expect(Object.keys(file.scenarios).length).toBeGreaterThan(0)
    for (const [scenario, metrics] of Object.entries(file.scenarios)) {
      for (const id of Object.keys(metrics)) expect(GATES.some(g => g.id === id && g.scenarios.includes(scenario)), `${scenario} ${id}`).toBe(true)
    }
  })

  it('never gates S1 or an end-to-end time seen from the runner', () => {
    for (const g of GATES) {
      expect(g.scenarios).not.toContain('S1')
      expect(g.id).not.toMatch(/^(first_words|last_word|send_ack|first_frame|badge_live)_ms$|^turn_ms$/)
    }
  })

  it('refuses a budget for a number no gate defines, and a share given a median', () => {
    const bad = { ...budgets, scenarios: { 'S2-fresh': { nothing_ms: { median: 1, worst: 2, why: 'x' } } } }
    expect(() => validateBudgets(bad)).toThrow(/not a gated metric/)
    const wrong = { ...budgets, scenarios: { S3: { kept_turn: { median: 1, worst: 2, why: 'x' } } } }
    expect(() => validateBudgets(wrong)).toThrow(/needs minShare/)
  })
})

describe('proposing budgets from results', () => {
  const line = (scenario: string, runs: Run[]) => {
    const names = [...new Set(runs.flatMap(r => Object.keys(r)))]
    return { scenario, runs: runs.length, metrics: Object.fromEntries(names.map(n => [n, { n: runs.filter(r => r[n] !== undefined).length, values: runs.flatMap(r => (r[n] === undefined ? [] : [r[n]!])) }])) }
  }
  const file = (name: string, before: number[]) => ({ name, lines: [line('S2', before.map(b => send(b)))] })

  it('sets the median 25% over and the worst run 50% over, at least 5 ms over, and passes its own source', () => {
    const f = file('a.jsonl', [800, 800, 800, 1000, 1000])
    const proposed = proposeBudgets([f])
    expect(proposed.scenarios['S2-fresh']!.pre_request_ms).toMatchObject({ median: 1000, worst: 1500 })
    expect(proposed.scenarios['S2-fresh']!.save_ms).toMatchObject({ median: 125, worst: 150 })
    expect(proposed.do_d1_ms).toBe(8)
    for (const v of checkScenario('S2-fresh', runsOf(f.lines[0]!), proposed)) expect(v.status).toBe('ok')
  })

  it('adds the spread between two dispatches when it is larger than the percentage', () => {
    const proposed = proposeBudgets([file('a', [800, 800, 800]), file('b', [1400, 1400, 1400])])
    expect(proposed.scenarios['S2-fresh']!.pre_request_ms).toMatchObject({ median: 2000, worst: 2100 })
    expect(proposed.from).toBe('a, b')
  })

  it('budgets no number a file has fewer than 3 values of, and valid output always validates', () => {
    const proposed = proposeBudgets([file('a', [800, 800])])
    expect(proposed.scenarios).toEqual({})
    expect(() => validateBudgets(proposeBudgets([file('a', [800, 800, 900])]))).not.toThrow()
  })

  it('reads the bench\'s lines out of a log and the baseline file, and budgets the baseline', () => {
    expect(parseBenchLines('noise\n{"speedBench":1,"scenario":"S5","runs":0}\n{"other":1}\n').map(l => l.scenario)).toEqual(['S5'])
    const text = readFileSync(new URL('../../evals/results/2026-12-10-speed-baseline-sandbox.jsonl', import.meta.url), 'utf8')
    const proposed = proposeBudgets([{ name: 'baseline', lines: parseBenchLines(text) }])
    expect(Object.keys(proposed.scenarios).sort()).toEqual(['S10', 'S2-fresh', 'S3', 'S4', 'S6'])
    expect(() => validateBudgets(proposed)).not.toThrow()
  })
})
