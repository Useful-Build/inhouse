// The run's timing record (`SPEED_VERSION`) end to end through the root, with the real session core and a fake query
// (fixtures/core-session.ts). Ways it could fail, written first: a v9 Worker, whose strict schema has no `timing`, gets a
// terminal event with one (its whole stream refused) or a `/boot` answer; the root's marks are missing, out of order or
// taken from the session; a tool call loses its id or its duration; a mark is spread to make the phases add up.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BootMarks, OWN_LIMITS, PROTOCOL_HEADER, RunTiming, SDK_END_MAX, type RunEvent } from '../../../shared/protocol/index.ts'
import { TEST_BOOT_MARKS, postRun, protocolHeaders, runStart, startTestRoot, type TestRoot } from './support/root-client.ts'
import { spawnFixture } from './support/test-seams.ts'
import { SessionTiming } from '../../src/session/timing.ts'

let root: TestRoot
beforeEach(async () => {
  root = await startTestRoot(spawnFixture('core-session.ts'))
})
afterEach(async () => {
  await root.close()
})

const terminal = (events: RunEvent[]) => events.find((e) => e.type === 'finished' || e.type === 'failed')!

describe('the timing record', () => {
  it('a v10 run: the terminal event carries every mark in run order, the SDK timings and the tool call', async () => {
    const end = terminal(await postRun(root, runStart({ prompt: 'timed' }), 10))
    expect(end.type).toBe('finished')
    const timing = RunTiming.parse((end as { timing?: unknown }).timing)
    const m = timing.marks
    const order = [m.user, m.skills_write, m.spawn, m.restore, m.mcp_ready, m.sdk_init, m.first_delta, m.first_text, m.result, m.save, m.end]
    expect(order.every((v) => typeof v === 'number')).toBe(true)
    expect(order).toEqual(order.toSorted((a, b) => a! - b!))
    // `first_request` is `mcp_ready` plus the SDK's own `time_to_request_ms`, never a spread of the rest.
    expect(m.first_request).toBe(m.mcp_ready! + 25)
    expect(timing.sdk).toEqual({ ttft_ms: 900, time_to_request_ms: 25, duration_api_ms: 1200 })
    expect(timing.tools).toEqual([{ id: 'toolu_t1', at: expect.any(Number), ms: expect.any(Number) }])
    expect(timing.tools[0]!.at).toBeGreaterThanOrEqual(m.first_text!)
  })

  // v9 is no longer spoken (v11 accepts [11, 10]): a v9 Worker's start is refused before a run starts, so no v9 stream
  // ever carries a timing.
  it('a v9 Worker gets no run, so no timing: its start is refused (426)', async () => {
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: { ...protocolHeaders, [PROTOCOL_HEADER]: '9' }, body: JSON.stringify(runStart({ prompt: 'timed' })) })
    expect(res.status).toBe(426)
    await res.body?.cancel()
  })

  it('GET /boot answers a v10 and a v11 Worker with the container start, and a v9 one (no longer spoken) with 426', async () => {
    const at = (v: number) => fetch(`${root.url}/boot`, { headers: { ...protocolHeaders, [PROTOCOL_HEADER]: String(v) } })
    for (const v of [10, 11]) {
      const res = await at(v)
      expect(res.status, `v${v}`).toBe(200)
      expect(BootMarks.parse(await res.json())).toEqual(TEST_BOOT_MARKS)
    }
    const v9 = await at(9)
    expect(v9.status).toBe(426)
    await v9.body?.cancel()
  })
})

describe('timing adds no wait', () => {
  it("every method of the session's timing answers at once (never a promise), and only stores numbers", () => {
    let now = 100
    const t = new SessionTiming(100, () => now)
    const answers: unknown[] = [
      t.mark('restore'),
      t.see({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'secret' } }] } } as never),
      (now += 40, t.see({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'secret output' }] } } as never)),
      t.audited('toolu_1', 7),
      t.record(),
    ]
    for (const a of answers) expect(typeof (a as { then?: unknown } | undefined)?.then).not.toBe('function')
    const record = t.record()
    expect(record.tools).toEqual([{ id: 'toolu_1', at: 0, ms: 40, audit_ms: 7 }])
    // No tools check ran: the record says nothing of reconnects. One that ran keeps its first count.
    expect(record).not.toHaveProperty('reconnects')
    expect(t.reconnected(2)).toBeUndefined()
    t.reconnected(3)
    expect(t.record().reconnects).toBe(2)
    expect(JSON.stringify(record)).not.toContain('secret')
  })
})

describe('a run whose tools did not connect', () => {
  it('records when the check gave up and each server down with its status, fixed names and codes only', () => {
    let now = 100
    const t = new SessionTiming(100, () => now)
    expect(t.record().mcp_down).toBeUndefined()
    now = 3100
    t.toolsDown([{ name: 'apps', status: 'needs-auth' }, { name: 'inhouse', status: 'something new' }, { name: 'a-server-we-never-run', status: 'failed' }])
    const record = RunTiming.parse(t.record())
    expect(record.mcp_down).toEqual({ at: 3000, servers: [{ server: 'apps', status: 'needs-auth' }, { server: 'inhouse', status: 'missing' }] })
    expect(JSON.stringify(record)).not.toContain('something new')
    expect(JSON.stringify(record)).not.toContain('a-server-we-never-run')
  })
})

describe('how the SDK ended the query', () => {
  it('keeps each API retry and error and the result by code and number, never their text', () => {
    let now = 100
    const t = new SessionTiming(100, () => now)
    expect(t.record().sdk_end).toBeUndefined()
    now = 400
    t.see({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 500, error_status: 529, error: 'overloaded', uuid: 'u', session_id: 's' } as never)
    now = 900
    t.see({ type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 900, error_status: null, error: 'a kind the SDK added later' } as never)
    t.see({ type: 'assistant', parent_tool_use_id: null, error: 'invalid_request', message: { content: [{ type: 'text', text: 'API Error: 400 secret detail' }] } } as never)
    now = 1100
    t.see({ type: 'result', subtype: 'success', is_error: true, api_error_status: 400, num_turns: 3, result: 'secret detail', duration_api_ms: 50 } as never)
    const record = RunTiming.parse(t.record())
    expect(record.sdk_end).toEqual({
      result: 'success', is_error: true, api_status: 400, num_turns: 3,
      retries: [{ at: 300, status: 529, error: 'overloaded' }, { at: 800, status: null, error: 'other' }], retries_n: 2,
      errors: [{ at: 800, status: null, error: 'invalid_request' }], errors_n: 1,
    })
    expect(JSON.stringify(record)).not.toContain('secret')
  })

  it("keeps our own gate's limit when the result's code is one, and drops any other code", () => {
    const endOn = (code: unknown) => {
      const t = new SessionTiming(0, () => 5)
      t.see({ type: 'result', subtype: 'success', is_error: true, api_error_status: 400, api_error_code: code } as never)
      return RunTiming.parse(t.record()).sdk_end
    }
    for (const limit of OWN_LIMITS) expect(endOn(limit)).toMatchObject({ api_status: 400, own_limit: limit })
    for (const other of ['enforced_spend_limit_reached', 7, undefined]) expect(endOn(other)).not.toHaveProperty('own_limit')
  })

  it('keeps the first retries up to its cap and counts the rest', () => {
    const t = new SessionTiming(0, () => 5)
    for (let i = 0; i < SDK_END_MAX + 3; i++) t.see({ type: 'system', subtype: 'api_retry', error_status: 503, error: 'server_error' } as never)
    const end = RunTiming.parse(t.record()).sdk_end!
    expect(end.retries).toHaveLength(SDK_END_MAX)
    expect(end.retries_n).toBe(SDK_END_MAX + 3)
    expect(end.result).toBeUndefined()
  })
})

describe("the run's session store calls", () => {
  it('counts each op, keeps its slowest and each failure by status, the mirror errors and the checkpoint end', () => {
    let now = 0
    const t = new SessionTiming(0, () => now)
    expect(t.record().store).toBeUndefined()
    t.storeCall('load', 200, 40.4)
    now = 100
    t.storeCall('append', 200, 12)
    t.storeCall('append', 503, 900)
    now = 250
    t.storeCall('append', null, 30_000)
    t.see({ type: 'system', subtype: 'mirror_error', error: 'secret detail', key: { projectKey: 'p', sessionId: 's' } } as never)
    t.checkpoint('failed')
    const store = RunTiming.parse(t.record()).store
    expect(store).toEqual({
      n: { append: 3, load: 1, list: 0 }, slowest_ms: { append: 30_000, load: 40, list: 0 },
      failed: [{ op: 'append', at: 100, ms: 900, status: 503 }, { op: 'append', at: 250, ms: 30_000, status: null }], failed_n: 2,
      mirror_errors: 1, checkpoint: 'failed',
    })
    expect(JSON.stringify(t.record())).not.toContain('secret')
  })
})
