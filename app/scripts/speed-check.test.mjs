// The house speed bench's judge (qa/speed-check.mjs): the timing records of a night a new task's first answer took 16 s
// fail it, a good night passes, and a run its surroundings spoiled is neither.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { CASES, judge, propose, readEvents, report, sendsOf, verdictOf } from '../../qa/speed-check.mjs'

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
      { fail: "the session was ended and started again (tool_removed): a tool list changed or couldn't be read since the task's last send" },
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
    // A call with no result has no time: read as 0 ms it would be the fastest call of the night.
    ['a tool call with no result', { send: 'tool-warm', first: 1400, timing: record(240, { user: 1, spawn: 2, first_request: 70 }, { reconnects: 0, tools: [{ at: 900, ms: 450 }, { at: 1500, ms: null }] }) }, 'a tool call had no result by the end of the turn'],
    ['a timing record with no runner part', { send: 'warm1', first: 1400, timing: { start_ms: 240 } }, "the turn's timing record has no runner part"],
    ['a turn that ended with no timing record', { send: 'warm1', first: 1400, timing: {} }, "the turn's timing record has no runner part"],
    ['a timing record whose runner never asked the model', { send: 'warm1', first: 1400, timing: record(240, { user: 1, spawn: 2 }) }, "the turn's timing record has no runner part"],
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
    // The runner's reason and the page's signal are named; a full container is still a fail here, never the bench's surroundings.
    const pushedOut = record(282, { user: 1, skills_write: 9, first_request: 2400 }, { cold_why: 'displaced' }, { ready: 'cold', prestart: 'full' })
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 5800, timing: pushedOut }]))[0])).toEqual({ fail: "no resumed session was waiting for the idle task (displaced, page's signal: full)" })
    // A launch that differed is named.
    const other = record(282, { user: 1, skills_write: 9, first_request: 2400 }, { spare_why: 'another_launch', launch_differs: 'model' })
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 5800, timing: other }]))[0])).toEqual({ fail: 'no resumed session was waiting for the idle task (model)' })
    const silent = record(282, { user: 1, skills_write: 9, first_request: 2400 })
    expect(verdictOf(sendsOf(dump([{ send: 'idle', first: 5800, timing: silent }]))[0])).toEqual({ fail: 'no resumed session was waiting for the idle task (no reason recorded)' })
  })

  test('the report says for every send, returning ones too, whether a session was ready and, when not, why', () => {
    const timed = (more, container) => record(282, { user: 1, skills_write: 9, first_request: 2400 }, container, more)
    const out = report(judge(samplesOf(dump([
      { send: 'new', first: 1900, timing: ahead(420, { ready: 'ahead' }) },
      { send: 'warm1', first: 1400, timing: { ...kept(), ready: 'kept', prestart: 'none' } },
      { send: 'idle', first: 5800, timing: timed({ ready: 'cold', prestart: 'full' }, { cold_why: 'displaced' }) },
    ])), BUDGETS)).split('\n')
    const pathOf = send => out.find(l => l.startsWith(`| chat-1 | ${send} |`)).split(' | ').at(-2)
    expect(pathOf('new')).toContain('ready: ahead, ahead: started')
    expect(pathOf('warm1')).toContain('ready: kept, ahead: none')
    expect(pathOf('idle')).toContain('ready: cold, why: displaced, ahead: full')
  })

  test('a budgeted number that good samples lack breaks its budget: a build that stopped recording it never passes unseen', () => {
    // A tool read whose calls carry no time is caught as a sample; here the judge is handed samples that lost a number.
    const samples = samplesOf(good(), good()).map(s => (s.case === 'tool-follow-up' ? { ...s, tool_ms: null } : s))
    const r = judge(samples, BUDGETS)
    expect(r.cases.find(c => c.case === 'tool-follow-up').breaches).toEqual(['tool_ms is missing on 2 of 2 good samples'])
    expect(r.status).toBe('FAIL')
  })

  test("the idle flow's own run is judged on the idle case's budget alone, and a second send that failed or left its path still fails it", () => {
    const resumed = record(282, { user: 1, spawn: 3, mcp_ready: 20, first_request: 150 }, { spare: true, reconnects: 0 })
    const run = (first) => samplesOf(dump([{ send: 'idle', first, timing: resumed }, { send: 'warm-after-idle', first: 1400, timing: kept() }]))
    // Judged as the whole batch, a run with these two sends alone can never be more than inconclusive.
    expect(judge(run(1800), BUDGETS).status).toBe('INCONCLUSIVE')
    const r = judge(run(1800), BUDGETS, ['idle-resume'])
    expect(r.status).toBe('PASS')
    expect(r.cases.map(c => [c.case, c.status, c.samples])).toEqual([['idle-resume', 'PASS', 1]])
    expect(r.samples.map(s => s.send)).toEqual(['idle', 'warm-after-idle'])
    expect(judge(run(3800), BUDGETS, ['idle-resume']).status).toBe('FAIL')
    // Asked for by name and with no sample (a speed batch's folder judged on the idle case), it can't pass by being skipped.
    expect(judge(samplesOf(good(), good()), BUDGETS, ['idle-resume']).status).toBe('INCONCLUSIVE')
    // The second send proves the resumed session is then kept: one that failed or started fresh fails the run.
    const second = (send) => judge(samplesOf(dump([{ send: 'idle', first: 1800, timing: resumed }, { send: 'warm-after-idle', first: 1400, ...send }])), BUDGETS, ['idle-resume'])
    expect(second({ timing: kept(), outcome: 'failed' }).status).toBe('FAIL')
    expect(second({}).status).toBe('FAIL')
    expect(second({ timing: record(240, { user: 1, skills_write: 9, first_request: 70 }, { reconnects: 2 }) }).status).toBe('FAIL')
    // So does one whose message never went in: the flow marks a send before typing it, so it is in the dump with no press.
    const unsent = dump([{ send: 'idle', first: 1800, timing: resumed }, { send: 'warm-after-idle' }])
    unsent.input.pop()
    expect(judge(samplesOf(unsent), BUDGETS, ['idle-resume']).status).toBe('FAIL')
  })

  test("a run's events: the last dump a flow noted is the flow's, and each task id is kept", () => {
    const note = text => JSON.stringify({ type: 'note', text })
    const first = dump([{ send: 'new', first: 1900, timing: ahead() }])
    const whole = dump([{ send: 'new', first: 1900, timing: ahead() }, { send: 'warm1', first: 1400, timing: kept() }])
    const events = [
      note('probe ok'), note(`LAT chat-1 ${JSON.stringify(first)}`), JSON.stringify({ type: 'step', text: 'LAT chat-9 {}' }), note(`LAT chat-1 ${JSON.stringify(whole)}`),
      note('TASK abc123'), note(`LAT tool-1 ${JSON.stringify(first)}`), '',
    ].join('\n')
    const run = readEvents(events)
    expect(run.tasks).toEqual(['abc123'])
    expect(run.dumps.map(d => [d.label, sendsOf(d.dump).map(s => s.send)])).toEqual([['chat-1', ['new', 'warm1']], ['tool-1', ['new']]])
  })

  test('a run proposes budgets a quarter over its medians and half over its worst runs, to the next 50 ms', () => {
    expect(propose(judge(samplesOf(good(), good()), BUDGETS))['new-chat']).toEqual({ first_words_ms: { median: 2400, worst: 2850 }, to_model_ms: { median: 900, worst: 1050 } })
  })

  test('the committed budgets name only cases the flows send, each with its samples and a median under its worst', () => {
    const budgets = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../qa/speed-budgets.json'), 'utf8'))
    expect(Object.keys(budgets.cases).sort()).toEqual([...new Set(Object.values(CASES))].sort())
    for (const [name, b] of Object.entries(budgets.cases)) {
      expect(Number.isInteger(b.samples) && b.samples >= 1, name).toBe(true)
      expect(b.first_words_ms, name).toBeDefined()
      for (const m of ['first_words_ms', 'to_model_ms', 'tool_ms']) if (b[m] !== undefined) expect(b[m].median, `${name} ${m}`).toBeLessThanOrEqual(b[m].worst)
    }
  })
})

// qa/run.mjs puts a flow's `qa-include` in front of it and live-qa pastes both inside one `try` block, where a name both
// declare is a syntax error that no file shows alone.
describe('every QA flow, assembled as the runner does it', () => {
  const qaDir = path.join(import.meta.dirname, '../../qa')
  const read = file => fs.readFileSync(path.join(qaDir, file), 'utf8')
  const AsyncFunction = (async () => {}).constructor
  test.each(['preview', 'house'].flatMap(dir => fs.readdirSync(path.join(qaDir, dir)).map(f => `${dir}/${f}`)))('%s parses', flow => {
    const include = /^\/\/ qa-include: ([\w./-]+)$/m.exec(read(flow))?.[1]
    expect(() => new AsyncFunction(`try {\n${include ? read(include) : ''}${read(flow)}\n} finally {}`)).not.toThrow()
  })
})

test("the speed probe keeps each step's tool, so an extra tool search shows in the dump", () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '../../qa/lib/speed-probe.js'), 'utf8')
  class Socket {
    addEventListener(_type, hear) { this.hear = hear }
    send() {}
  }
  const window = {}
  const probe = new Function(`${source}\nreturn PROBE`)()
  new Function('window', 'WebSocket', 'addEventListener', 'location', `return ${probe}`)(window, Socket, () => {}, { hash: '' })
  const socket = new Socket()
  socket.send('{"type":"attach"}')
  socket.hear({ data: JSON.stringify({ type: 'frame', frame: { seq: 1, event: { type: 'step', turnId: 't1', stepId: 't1.s1', label: 'Finding a tool', tool: 'ToolSearch' } } }) })
  expect(JSON.parse(window.__latDump()).ws).toContainEqual(expect.objectContaining({ k: 'frame', type: 'step', tool: 'ToolSearch' }))
})
