// A turn's Langfuse export from the BrandAgent. Ways it can go wrong: a turn whose start hold never landed (`cap_reached`,
// `job_budget`) is sent, so its trace could never be deleted; a turn is sent before its money is settled, or not at
// all; the trace misses the message, the answer, a tool's failure, a subagent's nesting, the ledger's amounts, or the
// deferred call's outcome that came in the resume turn; no key still reads and builds.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { ROOT_KEY } from '../../trace/langfuse.ts'
import type { TraceSpan } from '../../trace/langfuse.ts'
import { spanSink } from '../../trace/export.ts'
import { d1Chat, ev, fullAnswer, inAgent, settle, ok } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { ModelCallUsage } from './ports.ts'
import { internalSubmit } from './task-ops.ts'
import { TOOL_ERROR_MAX_BYTES } from './map-events.ts'
import { TOOL_IO_TURN_MAX_BYTES } from './tool-io.ts'
import type { ApprovalRow } from './trace-export.ts'

const U = (micro: number): ModelCallUsage => ({ inputTokens: 100, outputTokens: 50, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, cacheReadTokens: 0, webSearches: 0, micro })
const sdk = (message: Record<string, unknown>): RunEventBody => ({ type: 'sdk', truncated: false, message })
const toolUse = (id: string, name: string, parent?: string) =>
  sdk({ type: 'assistant', ...(parent ? { parent_tool_use_id: parent } : {}), message: { content: [{ type: 'tool_use', id, name, input: {} }] } })
const toolResult = (id: string, isError: boolean, text: string) =>
  sdk({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } })

/** A harness whose export sink records each batch of spans it is handed (after its build settled). */
const traced = (fn: (h: Harness, sent: TraceSpan[][]) => Promise<void>) => {
  const sent: TraceSpan[][] = []
  return inAgent(h => fn(h, sent), {
    traceSink: spans => void (async () => {
      const s = await spans
      if (s !== null) sent.push([...s])
    })(),
  })
}
const root = (spans: TraceSpan[]) => spans.find(s => s.key === ROOT_KEY)!

describe('which turns are sent, and when', () => {
  it('a whole answer is sent once its hold is given back: the message in, the answer out, the ledger on the root', () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-tex01'))
    await settle()
    expect(sent).toEqual([])
    h.push(a.turnId, ...fullAnswer('Twelve orders.', 2))
    await settle()
    expect(sent).toHaveLength(1)
    const r = root(sent[0]!)
    expect(r).toMatchObject({
      turnId: a.turnId, type: 'agent', input: 'question key-tex01', output: 'Twelve orders.', chatId: 'c1', memberId: 'm_owner', status: 'ok',
      attributes: { 'inhouse.outcome': 'done', 'inhouse.reserved_micro': 250_000, 'inhouse.settled_micro': 0, 'inhouse.ledger': 'released' },
    })
    await h.tick(60_000)
    expect(sent).toHaveLength(1)
  }))

  it("a turn that made a model call is sent at its settle, with the tally the ledger booked", () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-tex02'))
    await settle()
    expect(await h.core.admitModelCall(a.turnId, 'c1', { model: 'claude-sonnet-5-6', inputTokens: 1000, maxTokens: 1000, modifiers: {}, micro: 100_000 })).toEqual({ granted: true })
    await h.core.renewModelCall(a.turnId, 'c1', U(0))
    await h.core.releaseModelCall(a.turnId, 'c1', { usage: U(30_000), cut: false })
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    expect(h.usage.calls.filter(c => c.method === 'settle').map(c => c.args[1])).toEqual([30_000])
    expect(root(sent[0]!).attributes).toMatchObject({ 'inhouse.settled_micro': 30_000, 'inhouse.ledger': 'settled' })
  }))

  for (const refused of ['cap_reached', 'job_budget'] as const) {
    it(`a ${refused} turn (no usage_turns row) makes no Langfuse call`, async () => {
      const fetches = vi.fn(async () => new Response('{}'))
      const kept: Promise<unknown>[] = []
      const sink = spanSink({ TRACE_EXPORT_KEY: btoa('pk-lf-test:sk-lf-test') }, p => void kept.push(p), fetches)!
      await inAgent(async h => {
        h.usage.reserveAnswer = { refused }
        const a = ok(await h.submit('c1', `key-ref-${refused}`))
        await settle()
        await h.tick(60_000)
        expect(h.turn(a.turnId)).toMatchObject({ state: 'cancelled', cancel_why: refused, reserved: 1 })
        // Its hold was given back all the same (a reservation may have landed late), and that settle sent nothing.
        expect(h.usage.calls.map(c => c.method)).toContain('release')
      }, { traceSink: sink })
      await Promise.all(kept)
      expect(fetches).not.toHaveBeenCalled()
    })
  }

  it('a settle the ledger drops (no usage_turns row, as after a D1 restore) sends nothing', () => traced(async (h, sent) => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = ok(await h.submit('c1', 'key-drop01'))
    await settle()
    h.usage.release = async (...args) => { h.usage.calls.push({ method: 'release', args }); throw new Error('usage: no row for the turn') }
    h.usage.settle = async (...args) => { h.usage.calls.push({ method: 'settle', args }); throw new Error('usage: no row for the turn') }
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    await h.tick(60_000)
    expect(h.turn(a.turnId).settled).toBe(1)
    expect(errors.mock.calls.some(c => (c[0] as { event?: string }).event === 'ledger_call_dropped')).toBe(true)
    expect(sent).toEqual([])
    errors.mockRestore()
  }))

  it('the same turn with the key and a landed hold does call Langfuse, once', async () => {
    const fetches = vi.fn(async () => new Response('{}'))
    const kept: Promise<unknown>[] = []
    const sink = spanSink({ TRACE_EXPORT_KEY: btoa('pk-lf-test:sk-lf-test') }, p => void kept.push(p), fetches)!
    await inAgent(async h => {
      const a = ok(await h.submit('c1', 'key-ref-ok'))
      await settle()
      h.push(a.turnId, ...fullAnswer('fine', 2))
      await settle()
    }, { traceSink: sink })
    expect(await Promise.all(kept)).toEqual(['sent'])
    expect(fetches).toHaveBeenCalledTimes(1)
  })
})

describe("a tool call's arguments and result", () => {
  const KEY = 'sk-ant-api03-abcdefghijklmnop'
  const call = (id: string, input: unknown) => ({ type: 'tool_use', id, name: 'Bash', input })
  const answer = (id: string, content: string, isError = false) => ({ type: 'tool_result', tool_use_id: id, is_error: isError, content })
  const turn = (calls: unknown[], results: unknown[]) => [
    ev.started(), sdk({ type: 'assistant', message: { content: calls } }), sdk({ type: 'user', message: { content: results } }), ...fullAnswer('done', 2),
  ]
  const rows = (h: Harness) => h.sql.exec<{ json: string }>('SELECT json FROM turn_trace').toArray().map(r => r.json).join('\n')

  it('go out on its span, scrubbed of credentials and capped, and the run trace a person reads has neither', () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-tio01'))
    await settle()
    h.push(a.turnId, ...turn(
      [call('tu_1', { command: `lookup order 4821 --key ${KEY}`, password: 'hunter2-not-real' }), call('tu_2', {}), call('tu_3', { password: 'p'.repeat(100_000) })],
      [answer('tu_1', `key ${KEY} ${'r'.repeat(TOOL_ERROR_MAX_BYTES * 2)}`), answer('tu_2', 'Exit code 1', true), answer('tu_3', `key ${KEY} ${'z'.repeat(100_000)}`)],
    ))
    await settle()
    const by = (k: string) => sent[0]!.find(s => s.key === k)!
    const input = by('tool:tu_1').input as string
    const output = by('tool:tu_1').output as string
    expect(input).toContain('lookup order 4821')
    expect(output).toContain('[secret:anthropic]')
    expect(output.endsWith('r [cut]')).toBe(true)
    expect(new TextEncoder().encode(output).byteLength).toBe(TOOL_ERROR_MAX_BYTES + ' [cut]'.length)
    for (const text of [input, output, rows(h)]) {
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('hunter2-not-real')
    }
    expect(by('tool:tu_2')).toMatchObject({ input: '{}', output: { error: 'Exit code 1' } })
    // Far over what the scrubber reads: still scrubbed, capped and marked, even when only that first cut shortened it.
    expect(by('tool:tu_3').input).toMatch(/^\{"password":"\[secret:[a-z-]+\]"\} \[cut\]$/)
    expect(by('tool:tu_3').output).toMatch(/^key \[secret:anthropic\] z+ \[cut\]$/)
    const shown = JSON.stringify(h.core.readTrace(a.turnId, { owner: 'm_owner' }))
    expect(shown).toContain('Bash')
    expect(shown).not.toContain('lookup order 4821')
    expect(shown).not.toContain('rrrr')
  }))

  it('stop being kept once a turn holds its most, however many calls it makes', () => traced(async h => {
    const ids = Array.from({ length: 70 }, (_, i) => `tu_${i}`)
    const long = 'x'.repeat(TOOL_ERROR_MAX_BYTES)
    const a = ok(await h.submit('c1', 'key-tio02'))
    await settle()
    h.push(a.turnId, ...turn(ids.map(id => call(id, { text: long })), ids.map(id => answer(id, long))))
    await settle()
    const kept = h.sql.exec<{ json: string }>('SELECT json FROM turn_trace').toArray()
      .flatMap(r => { const rec = JSON.parse(r.json) as { args?: string; result?: string }; return [rec.args ?? '', rec.result ?? ''] })
    const bytes = kept.reduce((n, t) => n + t.replace(/ \[cut\]$/, '').length, 0)
    // Within the turn's most (the marks count toward it), and filled up to it.
    expect(bytes).toBeLessThanOrEqual(TOOL_IO_TURN_MAX_BYTES)
    expect(bytes).toBeGreaterThan(TOOL_IO_TURN_MAX_BYTES - 1024)
    expect(kept.at(-1)).toBe(' [cut]')
  }))

  it('are not stored at all while trace export is off', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-tio03'))
    await settle()
    h.push(a.turnId, ...turn([call('tu_1', { command: 'lookup order 4821' })], [answer('tu_1', 'twelve rows')]))
    await settle()
    expect(rows(h)).toContain('tu_1')
    expect(rows(h)).not.toContain('lookup order 4821')
    expect(rows(h)).not.toContain('twelve rows')
  }))
})

describe('what a turn carries', () => {
  it('tool calls with their outcomes, a failure with its text, and a subagent nested under its call', () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-tool01'))
    await settle()
    h.push(a.turnId,
      ev.started(),
      toolUse('tu_read', 'mcp__apps__shopify_orders_search'),
      toolResult('tu_read', false, '12 orders'),
      toolUse('tu_agent', 'Agent'),
      toolUse('tu_inner', 'WebFetch', 'tu_agent'),
      toolResult('tu_inner', true, 'Fetch failed: 404'),
      toolResult('tu_agent', false, 'done'),
      ev.text('Twelve.'), ev.checkpoint(4, 'u4', 3), ev.success(), ev.released({ mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }))
    await settle()
    const spans = sent[0]!
    const by = (k: string) => spans.find(s => s.key === k)!
    expect(by('tool:tu_read')).toMatchObject({ type: 'tool', name: 'mcp__apps__shopify_orders_search', status: 'ok', attributes: { 'inhouse.outcome': 'ok' } })
    expect(by('tool:tu_agent')).toMatchObject({ status: 'ok' })
    expect(by('tool:tu_agent')).not.toHaveProperty('parentKey')
    expect(by('tool:tu_inner')).toMatchObject({ parentKey: 'tool:tu_agent', status: 'error', statusMessage: 'Fetch failed: 404', output: { error: 'Fetch failed: 404' } })
  }))

  it("the member's display name comes from D1", () => traced(async (h, sent) => {
    await env.DB.prepare("INSERT OR REPLACE INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_owner', 'person', 'member', 'active', 'Owner Person', 0)").run()
    const a = ok(await h.submit('c-name', 'key-name01'))
    await settle()
    h.push(a.turnId, ...fullAnswer('ok', 2))
    await settle()
    expect(root(sent[0]!)).toMatchObject({ memberName: 'Owner Person' })
  }))

  it('a D1 that fails the reads leaves the name and approvals out, logs once, and still sends the turn', async () => {
    const sent: TraceSpan[][] = []
    const down = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === 'batch') return async () => { throw new Error('D1_ERROR: down') }
        const v = Reflect.get(target, prop) as unknown
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v
      },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await inAgent(async h => {
      const a = ok(await h.submit('c-down', 'key-down01'))
      await settle()
      h.push(a.turnId, ...fullAnswer('ok', 2))
      await settle()
    }, { db: down, traceSink: spans => void (async () => { const s = await spans; if (s) sent.push([...s]) })() })
    expect(sent).toHaveLength(1)
    expect(root(sent[0]!)).not.toHaveProperty('memberName')
    expect(warn.mock.calls.filter(c => (c[0] as { event?: string }).event === 'trace_export_partial')).toEqual([[expect.objectContaining({ part: 'd1', error: 'Error' })]])
    vi.restoreAllMocks()
  })

  it("a resume turn sends the deferred call's outcome into the parked turn's trace, and names the parked turn", () => traced(async (h, sent) => {
    await d1Chat('c-res', 'm_system')
    h.core.setOnDeferred(async () => ({ ok: true }))
    const a = ok(await internalSubmit(h.core, h.sql, h.registry, {
      chatId: 'c-res', by: { kind: 'service', memberId: 'm_system' }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'high', sideModel: 'claude-haiku-5-5',
      maxTurns: 25, webFetchDomains: null,
      input: { clientTurnKey: 'key-res01', text: 'routine', priority: 'next', model: 'sonnet', attachments: [] },
    }))
    await settle()
    const CP = { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }
    h.push(a.turnId, ev.started(), toolUse('tu_9', 'mcp__inhouse__ask_approval'), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success(), ev.released(CP))
    await settle()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.find(s => s.key === 'tool:tu_9')!.attributes['inhouse.outcome']).toBe('unknown')
    const r = ok(await h.core.resumeDeferred('c-res', 'allow', `q_${a.turnId.slice(2)}`))
    await settle()
    h.push(r.turnId, ev.started(), toolResult('tu_9', false, 'approved'), ev.text('Done.'), ev.checkpoint(4, 'u4', 3), ev.success(), ev.released({ mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }))
    await settle()
    expect(sent).toHaveLength(2)
    const resumeSpans = sent[1]!
    expect(root(resumeSpans)).toMatchObject({ turnId: r.turnId, attributes: { 'inhouse.resumes_turn_id': a.turnId } })
    expect(resumeSpans.find(s => s.turnId === a.turnId)).toMatchObject({ key: 'tool:tu_9', status: 'ok', attributes: { 'inhouse.outcome': 'ok' } })
  }))
})

describe('an approval that changes after the turn was sent', () => {
  const row = (turnId: string, over: Partial<ApprovalRow> = {}): ApprovalRow => ({
    id: 'ac_late', turn_id: turnId, tool_use_id: 'tu_ask', verdict: 'ask', state: 'failed', created_at_ms: 1_000,
    approved_at_ms: 61_000, resolved_at_ms: null, final_at_ms: 70_000, error_code: 'upstream_error', ...over,
  })

  it('a send that failed later goes out with its error, wait and parent; nothing before the settle, for a run write, or another turn', () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-late01'))
    await settle()
    h.push(a.turnId, ev.started(), toolUse('tu_ask', 'mcp__actions__shopify_order_tag_add'))
    await settle()
    h.core.approvalChanged(row(a.turnId))
    await settle()
    expect(sent).toEqual([])
    h.push(a.turnId, toolResult('tu_ask', false, 'asked'), ev.text('Asked.'), ev.checkpoint(4, 'u4', 3), ev.success(), ev.released({ mainEntries: 4, lastUuid: 'u4', lastUuidIndex: 3 }))
    await settle()
    expect(sent).toHaveLength(1)
    h.core.approvalChanged(row(a.turnId))
    h.core.approvalChanged(row(a.turnId, { verdict: 'run' }))
    h.core.approvalChanged(row('t_elsewhere'))
    await settle()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual([expect.objectContaining({
      turnId: a.turnId, key: 'approval:ac_late', parentKey: 'tool:tu_ask', status: 'error', statusMessage: 'upstream_error', startMs: 1_000, endMs: 70_000,
      attributes: expect.objectContaining({ 'inhouse.decision': 'failed', 'inhouse.error_code': 'upstream_error', 'inhouse.wait_ms': 60_000 }),
    })])
  }))

  it('a span that can\'t be built is logged once and never throws into the delivery', () => traced(async (h, sent) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => h.core.approvalChanged(null as unknown as ApprovalRow)).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'trace_export_failed', status: 'build' }))
    await settle()
    expect(sent).toEqual([])
    vi.restoreAllMocks()
  }))

  it('nothing goes for a turn whose settle the ledger dropped', () => traced(async (h, sent) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = ok(await h.submit('c1', 'key-late02'))
    await settle()
    h.usage.release = async (...args) => { h.usage.calls.push({ method: 'release', args }); throw new Error('usage: no row for the turn') }
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    expect(h.turn(a.turnId).settled).toBe(1)
    h.core.approvalChanged(row(a.turnId))
    await settle()
    expect(sent).toEqual([])
    vi.restoreAllMocks()
  }))
})
