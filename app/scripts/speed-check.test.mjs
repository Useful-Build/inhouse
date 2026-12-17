// The house speed bench's judge (qa/speed-check.mjs): the timing records of a night a new task's first answer took 16 s
// fail it, a good night passes, and a run its surroundings spoiled is neither.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { CASES, judge, propose, report, sendsOf, verdictOf } from '../../qa/speed-check.mjs'

/** A probe dump of one flow: each send pressed `gap` ms apart, its first words and its end as given. */
function dump(sends, gap = 20_000) {
  const d = { labels: [], input: [], ws: [] }
  sends.forEach((s, n) => {
    const press = 5_000 + n * gap
    d.labels.push({ label: `click:${s.send}`, t: press - 100 })
    d.input.push({ ty: 'pointerdown', t: press, on: 'Send' })
    if (s.first !== undefined) d.ws.push({ t: press + s.first, k: 'live', len: 5 })
    if (s.timing !== undefined) d.ws.push({ t: press + (s.first ?? 0) + 500, k: 'frame', type: 'turn.finished', outcome: s.outcome ?? 'done', timing: s.timing })
  })
  return d
}
const record = (start_ms, marks, container = {}, more = {}) => ({ start_ms, container: { marks, tools: [], ...container }, ...more })
/** A new task's first turn on the session started ahead, a kept follow-up, and a kept follow-up that reads a tool. */
const ahead = (first_request = 420, more = {}) => record(270, { user: 1, spawn: 3, mcp_ready: 20, first_request }, { spare: true, reconnects: 0 }, { prestart: 'started', ...more })
const kept = (first_request = 70) => record(240, { user: 1, spawn: 2, mcp_ready: 20, first_request }, { reconnects: 0 })
const keptTool = () => record(240, { user: 1, spawn: 2, mcp_ready: 20, first_request: 70 }, { reconnects: 0, tools: [{ at: 900, ms: 450 }] })

const BUDGETS = {
  cases: {
    'new-chat': { samples: 2, first_words_ms: { median: 2500, worst: 3500 }, to_model_ms: { median: 900, worst: 1500 } },
    'follow-up': { samples: 2, first_words_ms: { median: 1800, worst: 3000 }, to_model_ms: { median: 450, worst: 900 } },
    'tool-follow-up': { samples: 1, first_words_ms: { median: 5000, worst: 7000 }, tool_ms: { median: 600, worst: 1300 } },
    'idle-resume': { samples: 1, optional: true, first_words_ms: { median: 3000, worst: 3700 } },
  },
}
const samplesOf = (...dumps) => dumps.flatMap((d, i) => sendsOf(d).map(s => ({ run: `chat-${i + 1}`, ...s })))
const good = () => dump([{ send: 'new', first: 1900, timing: ahead() }, { send: 'warm1', first: 1400, timing: kept() }, { send: 'tool-warm', first: 4200, timing: keptTool() }])

describe('the speed bench judge', () => {
  test('a good night passes: every send on its path, every case within budget', () => {
    const r = judge(samplesOf(good(), good()), BUDGETS)
    expect(r.status).toBe('PASS')
    expect(r.cases.map(c => [c.case, c.status, c.samples])).toEqual([['new-chat', 'PASS', 2], ['follow-up', 'PASS', 2], ['tool-follow-up', 'PASS', 2], ['idle-resume', 'SKIPPED', 0]])
    expect(r.cases[0].metrics).toEqual([
      { metric: 'first_words_ms', median: 1900, worst: 1900, budget: { median: 2500, worst: 3500 } },
      { metric: 'to_model_ms', median: 690, worst: 690, budget: { median: 900, worst: 1500 } },
    ])
    expect(report(r)).toContain('# Speed bench: PASS')
  })

  // The records house wrote on 2026-12-17: the session started ahead was used, but its tool lists were read again and
  // two servers connected again one after another; the next send found its session ended over a tool that had gone.
  test('the night a new task took 16 s fails on both sends, each for its path, whatever the budgets say', () => {
    const slowNew = record(277, { user: 1, spawn: 4498, mcp_ready: 14881, first_request: 15004 }, { spare: true, reconnects: 2 }, { prestart: 'started' })
    const respawned = record(254, { user: 1, skills_write: 1324, spawn: 1581, mcp_ready: 3683, first_request: 3876 }, { tools_removed: 'tool_removed' })
    const night = dump([{ send: 'new', first: 16884, timing: slowNew }, { send: 'warm1', first: 6093, timing: respawned }, { send: 'warm2', first: 2031, timing: kept(76) }])
    const loose = { cases: Object.fromEntries(Object.entries(BUDGETS.cases).map(([k, b]) => [k, { ...b, samples: 1, first_words_ms: { median: 60_000, worst: 60_000 }, to_model_ms: { median: 60_000, worst: 60_000 } }])) }
    const r = judge(samplesOf(night), loose)
    expect(r.status).toBe('FAIL')
    expect(r.samples.map(s => s.verdict)).toEqual([
      { fail: '2 tool servers connected again before the message went in' },
      { fail: 'the session was ended and started again (tool_removed)' },
      null,
    ])
    // And on the numbers alone, had the path been the right one.
    const onPath = dump([{ send: 'new', first: 16884, timing: record(277, { user: 1, spawn: 4498, mcp_ready: 14881, first_request: 15004 }, { spare: true, reconnects: 0 }, { prestart: 'started' }) }])
    expect(judge(samplesOf(onPath, onPath), BUDGETS).cases[0].breaches).toEqual([
      'first_words_ms median 16884 ms is over its budget of 2500 ms', 'first_words_ms worst 16884 ms is over its budget of 3500 ms',
      'to_model_ms median 15281 ms is over its budget of 900 ms', 'to_model_ms worst 15281 ms is over its budget of 1500 ms',
    ])
  })

  test('a median within budget with one run over the worst budget fails: the tail is judged too', () => {
    const slowOnce = dump([{ send: 'new', first: 3600, timing: ahead() }])
    const r = judge(samplesOf(good(), good(), slowOnce), BUDGETS)
    expect(r.status).toBe('FAIL')
    expect(r.cases[0].breaches).toEqual(['first_words_ms worst 3600 ms is over its budget of 3500 ms'])
  })

  test.each([
    ['rate_limited', 'no session was started ahead of the new task (rate_limited)'],
    ['full', 'no session was started ahead of the new task (full)'],
  ])("a new task with no session started ahead because of the bench's surroundings (%s) is inconclusive, never a pass", (code, why) => {
    const cold = record(495, { user: 201, skills_write: 204, spawn: 479, mcp_ready: 2230, first_request: 2450 }, { spare_why: 'none' }, { prestart: code })
    const r = judge(samplesOf(good(), good(), dump([{ send: 'new', first: 5300, timing: cold }])), BUDGETS)
    expect(r.samples.at(-1).verdict).toEqual({ inconclusive: why })
    expect(r.status).toBe('INCONCLUSIVE')
  })

  test('too few good samples of a case is inconclusive; an optional case with none is skipped', () => {
    const r = judge(samplesOf(good()), BUDGETS)
    expect(r.cases.map(c => c.status)).toEqual(['INCONCLUSIVE', 'INCONCLUSIVE', 'PASS', 'SKIPPED'])
    expect(r.status).toBe('INCONCLUSIVE')
  })

  test.each([
    ['a new task whose session ahead failed in the product', { send: 'new', first: 1900, timing: ahead(420, { prestart: 'failed' }) }, 'no session was started ahead of the new task (failed)'],
    ['a session started ahead and not used', { send: 'new', first: 1900, timing: record(270, { user: 1, skills_write: 9, first_request: 420 }, { launch_differs: 'model' }, { prestart: 'started' }) }, "the session started ahead wasn't used (model)"],
    ['a follow-up on a fresh session', { send: 'warm1', first: 1400, timing: record(240, { user: 1, skills_write: 9, first_request: 70 }) }, "the task's session wasn't kept for its follow-up"],
    ['a tool read that called no tool', { send: 'tool-warm', first: 1400, timing: kept() }, 'the answer made no tool call'],
    ['a turn that failed', { send: 'warm1', first: 1400, timing: kept(), outcome: 'failed' }, 'the turn ended failed'],
    ['a turn that never finished', { send: 'warm1', first: 1400 }, 'the turn never finished'],
    ['an answer with no words', { send: 'warm1', timing: kept() }, 'no words reached the page'],
    ['a send the bench has no case for', { send: 'other', first: 1400, timing: kept() }, 'a send the bench has no case for: other'],
  ])('%s fails', (_what, send, why) => {
    const [s] = sendsOf(dump([send]))
    expect(verdictOf(s)).toEqual({ fail: why })
    expect(judge(samplesOf(good(), good(), dump([send])), BUDGETS).status).toBe('FAIL')
  })

  test('the idle case: a resumed session passes, a session still kept is inconclusive, none waiting fails', () => {
    const resumed = record(282, { user: 1, spawn: 3, mcp_ready: 20, first_request: 150 }, { spare: true, reconnects: 0 })
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 1800, timing: resumed }]))[0])).toBeNull()
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 1400, timing: kept() }]))[0])).toEqual({ inconclusive: "the task's session was still kept: let it sit idle for 15 minutes" })
    const fresh = record(282, { user: 1, skills_write: 9, first_request: 2400 }, { spare_why: 'none' })
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 5800, timing: fresh }]))[0])).toEqual({ fail: 'no resumed session was waiting for the idle task (none)' })
  })

  test('a run proposes budgets a quarter over its medians and half over its worst runs, to the next 50 ms', () => {
    expect(propose(judge(samplesOf(good(), good()), BUDGETS))['new-chat']).toEqual({ first_words_ms: { median: 2400, worst: 2850 }, to_model_ms: { median: 900, worst: 1050 } })
  })

  test('the committed budgets name only cases the flows send, each with its samples and a median under its worst', () => {
    const budgets = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../qa/speed-budgets.json'), 'utf8'))
    const known = new Set(Object.values(CASES))
    expect(Object.keys(budgets.cases).sort()).toEqual([...known].sort())
    for (const [name, b] of Object.entries(budgets.cases)) {
      expect(known.has(name), name).toBe(true)
      expect(Number.isInteger(b.samples) && b.samples >= 1, name).toBe(true)
      expect(b.first_words_ms, name).toBeDefined()
      for (const m of ['first_words_ms', 'to_model_ms', 'tool_ms']) if (b[m] !== undefined) expect(b[m].median, `${name} ${m}`).toBeLessThanOrEqual(b[m].worst)
    }
  })
})
