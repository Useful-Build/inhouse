// warm.mjs: the warm-up polls the first drain until 200, with a deadline that fails with its reason. Ways it can
// fail, written down first: a deployment whose drain never answers passes or hangs; a 4xx (a wrong call) is polled
// instead of failing at once; a network error ends the step before the deadline, or is swallowed without a line;
// the later phases stop failing on what they failed on before; a hung call carries a phase past its deadline and the
// step past its timeout-minutes, where it's killed with no reason.
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'
import { LIMITS, WarmError, warm } from './warm.mjs'

/** A fake deployment: `answers[key]` is a list of answers (the last repeats); an answer that is an Error throws. */
function world(answers) {
  let t = 0
  const lines = []
  const seen = []
  const timeouts = []
  const call = async (method, path, timeoutMs) => {
    const key = `${method} ${path}`
    seen.push(key)
    timeouts.push(timeoutMs)
    const list = answers[key]
    if (!list) throw new Error(`unexpected call ${key}`)
    const a = list.length > 1 ? list.shift() : list[0]
    if (a instanceof Error) throw a
    return a
  }
  return { call, wait: async ms => { t += ms }, now: () => t, log: l => lines.push(l), lines, seen, timeouts, elapsed: () => t }
}

const OK = { status: 200, body: '{}' }
const IDLE = { status: 200, body: JSON.stringify({ live: 0, starting: 0, ending: 0, queued: 0, drainingUntilMs: null }) }
const DRAINING = { status: 200, body: JSON.stringify({ live: 0, starting: 0, ending: 0, drainingUntilMs: 1 }) }
const BUSY = { status: 200, body: JSON.stringify({ live: 1, starting: 0, ending: 0 }) }
/** The edge's own page, before the Worker is reachable. */
const EDGE = { status: 500, body: '<!DOCTYPE html><html><title>500 Internal Server Error</title></html>' }

describe('warm.mjs', () => {
  test('a first drain that answers 500 is polled until it answers 200, then the warm-up runs as before', async () => {
    const w = world({ 'POST /api/ops/drain': [{ status: 500, body: '{"error":{"code":"unknown"}}' }, new Error('fetch failed'), OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 503, body: '' }, OK] })
    const times = await warm(w)
    expect(w.seen).toEqual(['POST /api/ops/drain', 'POST /api/ops/drain', 'POST /api/ops/drain', 'GET /api/ops/drain', 'POST /api/ops/warmup', 'POST /api/ops/warmup', 'GET /api/ops/drain'])
    // Every answer is printed, the network error too.
    expect(w.lines).toContain('POST /api/ops/drain: 500 {"error":{"code":"unknown"}} (0 ms)')
    expect(w.lines).toContain('POST /api/ops/drain: no answer (fetch failed) (5000 ms)')
    expect(Object.keys(times)).toEqual(['first drain', 'settle', 'warm-up', 'undrain'])
    expect(times['first drain']).toBe(10_000)
    expect(w.lines.filter(l => l.startsWith('phase '))).toEqual(['phase first drain: 10.0 s', 'phase settle: 0.0 s', 'phase warm-up: 5.0 s', 'phase undrain: 0.0 s'])
  })

  test('a deployment whose drain never answers 200 fails at the deadline, with the last answer as the reason', async () => {
    const w = world({ 'POST /api/ops/drain': [{ status: 500, body: '{"error":{"code":"unknown"}}' }] })
    await expect(warm(w)).rejects.toThrow(new WarmError('the drain never answered 200 within 90 s of its first try (19 tries; the last: 500 {"error":{"code":"unknown"}})'))
    expect(w.elapsed()).toBeLessThanOrEqual(LIMITS.firstDrainMs)
    expect(w.seen.every(k => k === 'POST /api/ops/drain')).toBe(true)
  })

  test('a 4xx on the first drain fails at once: a wrong call never heals', async () => {
    for (const status of [401, 403, 404]) {
      const w = world({ 'POST /api/ops/drain': [{ status, body: '{"error":{"code":"forbidden"}}' }] })
      await expect(warm(w)).rejects.toThrow(`the drain was refused: ${status} {"error":{"code":"forbidden"}}`)
      expect(w.seen).toHaveLength(1)
    }
  })

  test('the later phases fail as before: a refused drain state, a warm-up other than 503, runs that never settle, a refused undrain', async () => {
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [{ status: 500, body: '{"error":{"code":"unavailable"}}' }] }))).rejects.toThrow('the drain state was refused: 500 {"error":{"code":"unavailable"}}')
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 500, body: '{"error":{"code":"unknown"}}' }] }))).rejects.toThrow('the warm-up answered 500 {"error":{"code":"unknown"}}')
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [BUSY] }))).rejects.toThrow(/runs still in flight 120 s after the drain/)
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 503, body: '' }] }))).rejects.toThrow(/no warm-up 200 within 540 s/)
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [{ status: 403, body: 'no' }] }))).rejects.toThrow('the undrain was refused: 403 no')
  })

  // The edge answered HTML 500s right after a deploy, before the Worker was reachable (no invocation
  // logged); the warm-up treated the second as fatal.
  test('an HTML 5xx from the edge during the warm-up is polled like a 503, within the same deadline', async () => {
    const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [EDGE, { status: 502, body: 'Bad gateway' }, { status: 503, body: '' }, OK] })
    const times = await warm(w)
    expect(w.seen.filter(k => k === 'POST /api/ops/warmup')).toHaveLength(4)
    expect(times['warm-up']).toBe(3 * LIMITS.everyMs)
    // Never a way past the deadline: an edge that never recovers fails with its last answer, at warmMs.
    const down = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [EDGE] })
    await expect(warm(down)).rejects.toThrow(/no warm-up 200 within 540 s \(the last: 500 .*500 Internal Server Error/)
    expect(down.elapsed()).toBeLessThanOrEqual(LIMITS.warmMs)
  })

  test('a 503 naming the runner\'s failure reason is printed and asked again', async () => {
    const body = '{"error":{"code":"unavailable","reason":"runner_start"}}'
    const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 503, body }, OK] })
    await warm(w)
    expect(w.seen.filter(k => k === 'POST /api/ops/warmup')).toHaveLength(2)
    expect(w.lines).toContain(`POST /api/ops/warmup: 503 ${body} (0 ms)`)
  })

  // The edge answers an HTML 500 for about 40 s after a deploy while two Worker versions roll out, on any call.
  describe('an edge page in the other phases', () => {
    const json500 = { status: 500, body: '{"error":{"code":"unknown"}}' }

    test('the settle GET is asked again after an edge page, every everyMs', async () => {
      const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [EDGE, EDGE, IDLE], 'POST /api/ops/warmup': [OK] })
      const times = await warm(w)
      expect(w.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(4)
      expect(times.settle).toBe(2 * LIMITS.everyMs)
    })

    test('the undrain GET and the DELETE are asked again after an edge page', async () => {
      const g = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, EDGE, DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [EDGE, { status: 502, body: 'Bad gateway' }, OK] })
      const times = await warm(g)
      expect(g.seen.slice(-5)).toEqual(['GET /api/ops/drain', 'GET /api/ops/drain', 'DELETE /api/ops/drain', 'DELETE /api/ops/drain', 'DELETE /api/ops/drain'])
      expect(times.undrain).toBe(3 * LIMITS.everyMs)
    })

    test('a JSON 500 stays fatal at once in each of them', async () => {
      const other = { status: 500, body: '{"error":{"code":"unavailable"}}' }
      const settle = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [other, IDLE] })
      await expect(warm(settle)).rejects.toThrow('the drain state was refused: 500 {"error":{"code":"unavailable"}}')
      expect(settle.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(1)
      const undrainGet = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, other], 'POST /api/ops/warmup': [OK] })
      await expect(warm(undrainGet)).rejects.toThrow('the drain state was refused: 500 {"error":{"code":"unavailable"}}')
      expect(undrainGet.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(2)
      const del = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [other, OK] })
      await expect(warm(del)).rejects.toThrow('the undrain was refused: 500 {"error":{"code":"unavailable"}}')
      expect(del.seen.filter(k => k === 'DELETE /api/ops/drain')).toHaveLength(1)
    })

    test('the rollout\'s 500 unknown is asked again in each of them, within the same deadline', async () => {
      const settle = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [json500, IDLE], 'POST /api/ops/warmup': [OK] })
      expect(Object.keys(await warm(settle))).toEqual(['first drain', 'settle', 'warm-up', 'undrain'])
      expect(settle.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(3)
      const undrainGet = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, json500, IDLE], 'POST /api/ops/warmup': [OK] })
      await warm(undrainGet)
      expect(undrainGet.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(3)
      const del = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [json500, OK] })
      await warm(del)
      expect(del.seen.filter(k => k === 'DELETE /api/ops/drain')).toHaveLength(2)
      const down = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [json500] })
      await expect(warm(down)).rejects.toThrow(/the drain state: the rollout 500 unknown until the phase's deadline \(the last: 500 \{"error":\{"code":"unknown"\}\}\)/)
      expect(down.elapsed()).toBeLessThanOrEqual(LIMITS.settleMs)
    })

    test('no answer is asked again in each of them, and fails at the deadline with its last error', async () => {
      const settle = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [new Error('fetch failed'), IDLE], 'POST /api/ops/warmup': [OK] })
      await warm(settle)
      expect(settle.seen.filter(k => k === 'GET /api/ops/drain')).toHaveLength(3)
      expect(settle.lines).toContain('GET /api/ops/drain: no answer (fetch failed) (0 ms)')
      const del = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [new Error('fetch failed'), OK] })
      await warm(del)
      expect(del.seen.filter(k => k === 'DELETE /api/ops/drain')).toHaveLength(2)
      const down = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [new Error('fetch failed')] })
      await expect(warm(down)).rejects.toThrow(/the drain state: no answer until the phase's deadline \(the last: no answer \(fetch failed\)\)/)
      expect(down.elapsed()).toBeLessThanOrEqual(LIMITS.settleMs)
    })

    test('edge pages until a phase\'s deadline fail with the last answer, never later', async () => {
      const settle = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [EDGE] })
      await expect(warm(settle)).rejects.toThrow(/the drain state: an edge page until the phase's deadline \(the last: 500 .*500 Internal Server Error/)
      expect(settle.elapsed()).toBeLessThanOrEqual(LIMITS.settleMs)
      const undrain = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, EDGE], 'POST /api/ops/warmup': [OK] })
      await expect(warm(undrain)).rejects.toThrow(/the drain state: an edge page until the phase's deadline/)
      const del = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE, DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [EDGE] })
      await expect(warm(del)).rejects.toThrow(/the undrain: an edge page until the phase's deadline/)
    })
  })

  test('an error page is shown by its title, which can sit past the first 200 characters', async () => {
    const page = `<!DOCTYPE html><html><head>${'<meta name="x" content="y">'.repeat(12)}<title>Error 1101 | Worker threw exception</title></head><body>${'x'.repeat(500)}</body></html>`
    const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 500, body: page }, OK] })
    await warm(w)
    expect(w.lines.find(l => l.startsWith('POST /api/ops/warmup: 500'))).toBe('POST /api/ops/warmup: 500 page titled "Error 1101 | Worker threw exception" (0 ms)')
    const plain = world({ 'POST /api/ops/drain': [{ status: 500, body: 'Bad gateway' }, OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [OK] })
    await warm(plain)
    expect(plain.lines).toContain('POST /api/ops/drain: 500 Bad gateway (0 ms)')
  })

  test('a JSON answer from the Worker other than 503 stays fatal in the warm-up, and so does any 4xx', async () => {
    for (const [status, body] of [[500, '{"error":{"code":"unknown"}}'], [502, '{"error":{"code":"unavailable"}}'], [403, '<!DOCTYPE html>'], [401, '']]) {
      const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status, body }, OK] })
      await expect(warm(w)).rejects.toThrow(`the warm-up answered ${status} ${body}`)
      expect(w.seen.filter(k => k === 'POST /api/ops/warmup')).toHaveLength(1)
    }
  })

  test('each call\'s timeout is the time left before its phase\'s deadline, at most callMs, never under minCallMs', async () => {
    const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [OK] })
    await warm(w)
    expect(w.timeouts).toEqual([LIMITS.firstDrainMs, LIMITS.settleMs, LIMITS.callMs, LIMITS.undrainMs])
    const d = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [DRAINING], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [OK] })
    await warm({ ...d, limits: { ...LIMITS, undrainMs: 0 } })
    expect(d.timeouts.slice(-2)).toEqual([LIMITS.minCallMs, LIMITS.minCallMs])
  })

  // The step's own timeout is a hard kill with no reason; the deadlines must end the step first, each with its reason.
  // The worst case: every call hangs for its whole timeout, and each phase gets its good answer only on its last
  // possible try (the one whose timeout the deadline cut short), so every phase runs to its deadline.
  test('the worst case, every call hanging to its timeout, ends well before the workflow step\'s timeout', async () => {
    const wf = parse(readFileSync(new URL('../../../.github/workflows/sandbox-test-deploy.yml', import.meta.url), 'utf8'))
    const step = wf.jobs['pr-code'].steps.find(s => s.id === 'warm')
    expect(step.run).toContain('/app/scripts/sandbox/warm.mjs')
    const bad = { 'POST /api/ops/drain': { status: 500, body: 'x' }, 'GET /api/ops/drain': BUSY, 'POST /api/ops/warmup': { status: 503, body: '' }, 'DELETE /api/ops/drain': OK }
    const good = { 'POST /api/ops/drain': OK, 'GET /api/ops/drain': DRAINING, 'POST /api/ops/warmup': OK, 'DELETE /api/ops/drain': OK }
    let t = 0
    const timeouts = []
    const call = async (method, path, timeoutMs) => {
      timeouts.push(timeoutMs)
      t += timeoutMs
      return (timeoutMs < LIMITS.callMs ? good : bad)[`${method} ${path}`]
    }
    const times = await warm({ call, wait: async ms => { t += ms }, now: () => t, log: () => {} })
    expect(Object.keys(times)).toEqual(['first drain', 'settle', 'warm-up', 'undrain'])
    expect(Math.max(...timeouts)).toBe(LIMITS.callMs)
    expect(times['warm-up']).toBe(LIMITS.warmMs)
    const budget = LIMITS.firstDrainMs + LIMITS.settleMs + LIMITS.warmMs + LIMITS.undrainMs + 4 * LIMITS.minCallMs
    expect(t).toBeLessThanOrEqual(budget)
    // A clear margin for Node's start, the issuer imports and the runner's own timing.
    expect(budget + 45_000).toBeLessThan(step['timeout-minutes'] * 60_000)
  })

  test('a phase whose every call hangs fails at its deadline with the reason, never later', async () => {
    let t = 0
    const hang = async (method, path, timeoutMs) => { t += timeoutMs; throw new Error('The operation was aborted due to timeout') }
    await expect(warm({ call: hang, wait: async ms => { t += ms }, now: () => t, log: () => {} })).rejects.toThrow(/never answered 200 within 90 s .*no answer \(The operation was aborted due to timeout\)/)
    expect(t).toBeLessThanOrEqual(LIMITS.firstDrainMs + LIMITS.minCallMs)
    t = 0
    const slow503 = async (method, path, timeoutMs) => {
      if (path === '/api/ops/warmup') { t += timeoutMs; return { status: 503, body: '' } }
      return method === 'POST' ? OK : IDLE
    }
    await expect(warm({ call: slow503, wait: async ms => { t += ms }, now: () => t, log: () => {} })).rejects.toThrow(/no warm-up 200 within 540 s/)
    expect(t).toBeLessThanOrEqual(LIMITS.warmMs + LIMITS.minCallMs)
  })
})
