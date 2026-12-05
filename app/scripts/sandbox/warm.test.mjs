// warm.mjs (CH-49): the warm-up polls the first drain until 200, with a deadline that fails with its reason. Ways it can
// fail, written down first: a deployment whose drain never answers passes or hangs; a 4xx (a wrong call) is polled
// instead of failing at once; a network error ends the step before the deadline, or is swallowed without a line;
// the later phases stop failing on what they failed on before.
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { parse } from 'yaml'
import { LIMITS, WarmError, warm } from './warm.mjs'

/** A fake deployment: `answers[key]` is a list of answers (the last repeats); an answer that is an Error throws. */
function world(answers) {
  let t = 0
  const lines = []
  const seen = []
  const call = async (method, path) => {
    const key = `${method} ${path}`
    seen.push(key)
    const list = answers[key]
    if (!list) throw new Error(`unexpected call ${key}`)
    const a = list.length > 1 ? list.shift() : list[0]
    if (a instanceof Error) throw a
    return a
  }
  return { call, wait: async ms => { t += ms }, now: () => t, log: l => lines.push(l), lines, seen, elapsed: () => t }
}

const OK = { status: 200, body: '{}' }
const IDLE = { status: 200, body: JSON.stringify({ live: 0, starting: 0, ending: 0, queued: 0, drainingUntilMs: null }) }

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

  test('a drain that never answers at all fails at the deadline, naming the network error', async () => {
    const w = world({ 'POST /api/ops/drain': [new Error('The operation was aborted due to timeout')] })
    await expect(warm(w)).rejects.toThrow(/never answered 200 within 90 s .*the last: no answer \(The operation was aborted due to timeout\)/)
  })

  test('a 4xx on the first drain fails at once: a wrong call never heals', async () => {
    for (const status of [401, 403, 404]) {
      const w = world({ 'POST /api/ops/drain': [{ status, body: '{"error":{"code":"forbidden"}}' }] })
      await expect(warm(w)).rejects.toThrow(`the drain was refused: ${status} {"error":{"code":"forbidden"}}`)
      expect(w.seen).toHaveLength(1)
    }
  })

  test('the later phases fail as before: a refused drain state, a warm-up other than 503, runs that never settle, a refused undrain', async () => {
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [{ status: 500, body: 'x' }] }))).rejects.toThrow('the drain state was refused: 500 x')
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 500, body: 'x' }] }))).rejects.toThrow('the warm-up answered 500 x')
    const busy = { status: 200, body: JSON.stringify({ live: 1, starting: 0, ending: 0 }) }
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [busy] }))).rejects.toThrow(/runs still in flight 120 s after the drain/)
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [{ status: 503, body: '' }] }))).rejects.toThrow(/no warm-up 200 within 600 s/)
    const draining = { status: 200, body: JSON.stringify({ live: 0, starting: 0, ending: 0, drainingUntilMs: 1 }) }
    await expect(warm(world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [draining], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [{ status: 403, body: 'no' }] }))).rejects.toThrow('the undrain was refused: 403 no')
  })

  // The step's own timeout is a hard kill with no reason; the deadlines must end the step first, each with its reason.
  test('the three deadlines end before the workflow step\'s timeout', () => {
    const wf = parse(readFileSync(new URL('../../../.github/workflows/sandbox-test-deploy.yml', import.meta.url), 'utf8'))
    const step = wf.jobs['pr-code'].steps.find(s => s.id === 'warm')
    expect(step.run).toContain('/app/scripts/sandbox/warm.mjs')
    expect(LIMITS.firstDrainMs + LIMITS.settleMs + LIMITS.warmMs).toBeLessThan(step['timeout-minutes'] * 60_000)
  })

  test('undrains only while the drain is still on', async () => {
    const draining = { status: 200, body: JSON.stringify({ live: 0, starting: 0, ending: 0, drainingUntilMs: 1 }) }
    const w = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [draining], 'POST /api/ops/warmup': [OK], 'DELETE /api/ops/drain': [OK] })
    await warm(w)
    expect(w.seen.at(-1)).toBe('DELETE /api/ops/drain')
    const idle = world({ 'POST /api/ops/drain': [OK], 'GET /api/ops/drain': [IDLE], 'POST /api/ops/warmup': [OK] })
    await warm(idle)
    expect(idle.seen).not.toContain('DELETE /api/ops/drain')
  })
})
