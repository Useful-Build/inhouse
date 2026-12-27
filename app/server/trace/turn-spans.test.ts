// A turn as Langfuse spans. Ways it can go wrong: the root misses the person's message, the answer or the ledger's
// amounts; a failed or denied tool reads as fine; a subagent's calls float at the top instead of under the call that
// started them; an approval's wait is lost; a resume's result lands in the wrong trace; a span carries a secret.
import { describe, expect, it } from 'vitest'
import { ROOT_KEY, spanIdOf, toOtlpJson, traceIdOf } from './langfuse.ts'
import type { TraceSpan } from './langfuse.ts'
import { buildTurnSpans } from './turn-spans.ts'
import { generationSpan } from './generation.ts'
import type { TurnFacts } from './turn-spans.ts'

const T = 1_800_000_000_000
const base: TurnFacts = {
  turnId: 't_a', runId: 'r_a', chatId: 'c_a', memberId: 'm_alice', memberName: 'Alice', requestId: 'req-1',
  text: 'How many orders came in today?', answer: 'Twelve orders.', model: 'claude-sonnet-5-6',
  outcome: 'done', failure: null, cancelWhy: null, createdAtMs: T, startedAtMs: T + 200, endedAtMs: T + 9_000,
  promptVersion: 9, jobId: null, source: 'person',
  ledger: { reservedMicro: 250_000, settledMicro: 41_000, how: 'settled' },
  steps: [], hooks: [], approvals: [],
}
const byKey = (spans: TraceSpan[], key: string) => spans.find(s => s.key === key)!

describe('the turn root', () => {
  it('a plain answer: one agent span with the message in, the answer out, the ledger and the person', () => {
    const spans = buildTurnSpans(base)
    expect(spans).toHaveLength(1)
    expect(spans[0]).toEqual({
      turnId: 't_a', key: ROOT_KEY, name: 'turn', type: 'agent', startMs: T, endMs: T + 9_000, status: 'ok',
      attributes: {
        'inhouse.turn_id': 't_a', 'inhouse.run_id': 'r_a', 'inhouse.chat_id': 'c_a', 'inhouse.request_id': 'req-1', 'inhouse.outcome': 'done',
        'inhouse.model': 'claude-sonnet-5-6', 'inhouse.prompt_version': 9, 'inhouse.source': 'person', 'inhouse.queue_wait_ms': 200,
        'inhouse.reserved_micro': 250_000, 'inhouse.settled_micro': 41_000, 'inhouse.ledger': 'settled',
      },
      input: 'How many orders came in today?', output: 'Twelve orders.',
      chatId: 'c_a', memberId: 'm_alice', memberName: 'Alice',
    })
  })

  it('a failed turn is an error with its reason; a structured answer is the output when there is no text', () => {
    const [root] = buildTurnSpans({ ...base, outcome: 'failed', failure: 'max_turns', answer: undefined, structuredOutput: { total: 12 } })
    expect(root).toMatchObject({ status: 'error', statusMessage: 'max_turns', output: { total: 12 } })
    expect(root!.attributes).toMatchObject({ 'inhouse.outcome': 'failed', 'inhouse.failure': 'max_turns' })
  })

  it('a turn cancelled after its hold landed says so; a released hold says released', () => {
    const [root] = buildTurnSpans({ ...base, outcome: null, cancelWhy: 'stopped', answer: undefined, endedAtMs: null, startedAtMs: null, ledger: { reservedMicro: 250_000, settledMicro: 0, how: 'released' } })
    expect(root).toMatchObject({ status: 'ok', endMs: T })
    expect(root!.attributes).toMatchObject({ 'inhouse.outcome': 'cancelled', 'inhouse.cancel_why': 'stopped', 'inhouse.ledger': 'released' })
    expect(root!.attributes).not.toHaveProperty('inhouse.queue_wait_ms')
    expect(root).not.toHaveProperty('output')
  })
})

describe('tool calls', () => {
  it('ok, failed with its text, denied by a hook, and unknown each read as such', () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [
        { atMs: T + 1_000, tool: 'mcp__apps__shopify_orders_search', label: 'Looking at your Shopify', toolUseId: 'tu_ok', outcome: 'ok' },
        { atMs: T + 2_000, tool: 'mcp__actions__shopify_order_tag_add', label: 'Getting a change ready in Shopify', toolUseId: 'tu_err', outcome: 'error', errorText: 'The store said no: tag too long' },
        { atMs: T + 3_000, tool: 'WebFetch', label: 'Reading a web page', toolUseId: 'tu_deny' },
        { atMs: T + 4_000, tool: 'Read', label: 'Reading a file' },
      ],
      hooks: [
        { atMs: T + 1_000, tool: 'mcp__apps__shopify_orders_search', hook: 'PreToolUse', decision: 'allow', toolUseId: 'tu_ok' },
        { atMs: T + 3_000, tool: 'WebFetch', hook: 'PreToolUse', decision: 'deny', toolUseId: 'tu_deny' },
      ],
    })
    expect(spans.map(s => s.key)).toEqual([ROOT_KEY, 'tool:tu_ok', 'tool:tu_err', 'tool:tu_deny', 'step:3'])
    expect(byKey(spans, 'tool:tu_ok')).toMatchObject({ type: 'tool', name: 'mcp__apps__shopify_orders_search', status: 'ok', startMs: T + 1_000, attributes: { 'inhouse.outcome': 'ok', 'inhouse.tool_use_id': 'tu_ok' } })
    expect(byKey(spans, 'tool:tu_ok')).not.toHaveProperty('parentKey')
    expect(byKey(spans, 'tool:tu_err')).toMatchObject({
      status: 'error', statusMessage: 'The store said no: tag too long', output: { error: 'The store said no: tag too long' }, attributes: { 'inhouse.outcome': 'error' },
    })
    expect(byKey(spans, 'tool:tu_deny')).toMatchObject({ status: 'error', statusMessage: 'denied by PreToolUse', attributes: { 'inhouse.outcome': 'denied' } })
    expect(byKey(spans, 'step:3')).toMatchObject({ status: 'ok', attributes: { 'inhouse.outcome': 'unknown' } })
  })

  it("a call's span carries its arguments as input and its result as output; a failed one carries its error", () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [
        { atMs: T + 1_000, tool: 'Read', label: 'Reading a file', toolUseId: 'tu_ok', outcome: 'ok', args: '{"path":"a.csv"}', result: 'sku,qty [cut]' },
        { atMs: T + 2_000, tool: 'Bash', label: 'Working it out', toolUseId: 'tu_err', outcome: 'error', args: '{"command":"x"}', errorText: 'Exit code 1' },
        { atMs: T + 3_000, tool: 'Read', label: 'Reading a file', toolUseId: 'tu_off', outcome: 'ok' },
      ],
    })
    expect(byKey(spans, 'tool:tu_ok')).toMatchObject({ input: '{"path":"a.csv"}', output: 'sku,qty [cut]' })
    expect(byKey(spans, 'tool:tu_err')).toMatchObject({ input: '{"command":"x"}', output: { error: 'Exit code 1' } })
    expect(byKey(spans, 'tool:tu_off')).not.toHaveProperty('input')
    expect(byKey(spans, 'tool:tu_off')).not.toHaveProperty('output')
  })

  it("a subagent's calls nest under the call that started it; a parent outside the turn leaves them at the top", () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [
        { atMs: T + 1_000, tool: 'Agent', label: 'Bringing in helpers', toolUseId: 'tu_agent', outcome: 'ok' },
        { atMs: T + 1_500, tool: 'WebSearch', label: 'Searching the web', toolUseId: 'tu_inner', parentToolUseId: 'tu_agent', outcome: 'ok' },
        { atMs: T + 1_600, tool: 'Read', label: 'Reading a file', toolUseId: 'tu_orphan', parentToolUseId: 'tu_elsewhere', outcome: 'ok' },
      ],
    })
    expect(byKey(spans, 'tool:tu_inner').parentKey).toBe('tool:tu_agent')
    expect(byKey(spans, 'tool:tu_orphan')).not.toHaveProperty('parentKey')
  })

  it('a repeated tool_use id keeps one span per step (the first keyed by the id)', () => {
    const step = { atMs: T, tool: 'Read', label: 'Reading a file', toolUseId: 'tu_dup' }
    expect(buildTurnSpans({ ...base, steps: [step, { ...step, atMs: T + 1 }] }).map(s => s.key)).toEqual([ROOT_KEY, 'tool:tu_dup', 'step:1'])
  })
})

describe('approvals and waits', () => {
  it('a write that waited for a person is an approval span under its call, from the ask to the decision', () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [{ atMs: T + 1_000, tool: 'mcp__actions__shopify_order_tag_add', label: 'Getting a change ready in Shopify', toolUseId: 'tu_w', outcome: 'ok' }],
      approvals: [
        { actionId: 'ac_1', toolUseId: 'tu_w', verdict: 'ask', state: 'sent', createdAtMs: T + 1_100, decidedAtMs: T + 61_100 },
        { actionId: 'ac_2', toolUseId: 'tu_w', verdict: 'run', state: 'sent', createdAtMs: T + 1_200 },
        { actionId: 'ac_3', verdict: 'exact', state: 'failed', createdAtMs: T + 2_000, decidedAtMs: T + 3_000, errorCode: 'upstream_error' },
        { actionId: 'ac_4', verdict: 'ask', state: 'waiting', createdAtMs: T + 4_000 },
      ],
    })
    expect(spans.map(s => s.key)).toEqual([ROOT_KEY, 'tool:tu_w', 'approval:ac_1', 'approval:ac_3', 'approval:ac_4'])
    expect(byKey(spans, 'approval:ac_1')).toMatchObject({
      parentKey: 'tool:tu_w', name: 'approval', type: 'span', startMs: T + 1_100, endMs: T + 61_100, status: 'ok',
      attributes: { 'inhouse.action_id': 'ac_1', 'inhouse.verdict': 'ask', 'inhouse.decision': 'sent', 'inhouse.wait_ms': 60_000 },
    })
    expect(byKey(spans, 'approval:ac_3')).toMatchObject({ status: 'error', statusMessage: 'upstream_error', attributes: { 'inhouse.error_code': 'upstream_error' } })
    // Still waiting when the turn settled: the wait runs to the turn's end and has no decision time.
    expect(byKey(spans, 'approval:ac_4')).toMatchObject({ endMs: T + 9_000 })
    expect(byKey(spans, 'approval:ac_4').attributes).not.toHaveProperty('inhouse.wait_ms')
  })

  it('a hook that deferred a call to a person is an event under the call', () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [{ atMs: T + 1_000, tool: 'mcp__inhouse__ask_approval', label: 'Asking you', toolUseId: 'tu_q' }],
      hooks: [{ atMs: T + 1_000, tool: 'mcp__inhouse__ask_approval', hook: 'PreToolUse', decision: 'defer', toolUseId: 'tu_q' }],
    })
    expect(byKey(spans, 'hook:0')).toMatchObject({ type: 'event', name: 'hook.defer', parentKey: 'tool:tu_q', attributes: { 'inhouse.decision': 'defer' } })
  })

  it("a resume turn sends the deferred call's step again into the parked turn's trace, now with its outcome", async () => {
    const parkedStep = { atMs: T - 60_000, tool: 'mcp__inhouse__ask_approval', label: 'Asking you', toolUseId: 'tu_q', outcome: 'error' as const, errorText: 'declined' }
    const spans = buildTurnSpans({ ...base, turnId: 't_resume', resumed: { parkedTurnId: 't_parked', step: parkedStep } })
    const root = byKey(spans, ROOT_KEY)
    expect(root.attributes['inhouse.resumes_turn_id']).toBe('t_parked')
    const again = spans.find(s => s.turnId === 't_parked')!
    expect(again).toMatchObject({ key: 'tool:tu_q', status: 'error', statusMessage: 'declined', startMs: T - 60_000 })
    // The same span id as the parked turn's own export of that step, so Langfuse updates it rather than adding one.
    const parkedOwn = buildTurnSpans({ ...base, turnId: 't_parked', steps: [{ ...parkedStep, outcome: undefined, errorText: undefined }] })
    const [a, b] = await Promise.all([toOtlpJson([again], {}, []), toOtlpJson([byKey(parkedOwn, 'tool:tu_q')], {}, [])])
    const spanA = a.resourceSpans[0].scopeSpans[0].spans[0]!
    const spanB = b.resourceSpans[0].scopeSpans[0].spans[0]!
    expect(spanA.traceId).toBe(await traceIdOf('t_parked'))
    expect(spanA.spanId).toBe(spanB.spanId)
    expect(spanA.spanId).toBe(await spanIdOf('t_parked', 'tool:tu_q'))
  })

  it("a resumed call made inside a subagent keeps that subagent's call as its parent", () => {
    const inner = { atMs: T - 60_000, tool: 'mcp__inhouse__ask_approval', label: 'Asking you', toolUseId: 'tu_q', parentToolUseId: 'tu_agent' }
    const parkedOwn = buildTurnSpans({ ...base, turnId: 't_parked', steps: [{ atMs: T - 61_000, tool: 'Agent', label: 'Agent', toolUseId: 'tu_agent' }, inner] })
    const spans = buildTurnSpans({ ...base, turnId: 't_resume', resumed: { parkedTurnId: 't_parked', step: { ...inner, outcome: 'ok' } } })
    const again = spans.find(s => s.turnId === 't_parked')!
    expect(again.parentKey).toBe('tool:tu_agent')
    expect(again.parentKey).toBe(byKey(parkedOwn, 'tool:tu_q').parentKey)
  })

  it('an approval that reached a final state ends there, after its decision', () => {
    const spans = buildTurnSpans({
      ...base,
      approvals: [{ actionId: 'ac_9', verdict: 'ask', state: 'failed', createdAtMs: T + 1_000, decidedAtMs: T + 2_000, finalAtMs: T + 20_000, errorCode: 'upstream_error' }],
    })
    expect(byKey(spans, 'approval:ac_9')).toMatchObject({ startMs: T + 1_000, endMs: T + 20_000, status: 'error', attributes: { 'inhouse.wait_ms': 1_000 } })
  })

  it("a call's generation (built in the egress) lands in the turn's trace, a child of the turn root", async () => {
    const [root] = buildTurnSpans(base)
    const gen = generationSpan({
      turnId: 't_a', callId: 'call_1', chatId: 'c_a', memberId: 'm_alice', model: 'claude-sonnet-5-6', startMs: T + 300, endMs: T + 2_000,
      close: 'tally', status: 200, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, webSearches: 0 },
      micro: 10, input: {}, output: {},
    })
    const [r, g] = (await toOtlpJson([root!, gen], {}, [])).resourceSpans[0].scopeSpans[0].spans
    expect(g!.traceId).toBe(r!.traceId)
    expect(g!.parentSpanId).toBe(r!.spanId)
    expect(r!).not.toHaveProperty('parentSpanId')
  })
})

describe('secrets', () => {
  it('every content field is scrubbed of the Worker secret values before it is encoded', async () => {
    const SECRET = 'gw-token-0123456789abcdef'
    const spans = buildTurnSpans({
      ...base, memberName: `Alice ${SECRET}`, text: `my key is ${SECRET}`, answer: `you said ${SECRET}`, requestId: SECRET,
      steps: [{ atMs: T, tool: `tool_${SECRET}`, label: SECRET, toolUseId: SECRET, outcome: 'error', errorText: `failed with ${SECRET}` }],
      hooks: [{ atMs: T, tool: SECRET, hook: 'PreToolUse', decision: 'defer', toolUseId: 'nope' }],
      approvals: [{ actionId: SECRET, verdict: 'ask', state: 'failed', createdAtMs: T, errorCode: SECRET }],
    })
    const body = JSON.stringify(await toOtlpJson(spans, {}, [SECRET]))
    expect(body).not.toContain(SECRET)
    expect(body).toContain('my key is [secret:')
  })
})

describe('the timing record (numbers only)', () => {
  it("a timed tool call's span ends at its real length, with its audit's wait; an untimed one stays a moment", () => {
    const spans = buildTurnSpans({
      ...base,
      steps: [
        { atMs: T + 1_000, tool: 'Bash', label: 'Working it out', toolUseId: 'tu_timed', outcome: 'ok', ms: 450, auditMs: 20 },
        { atMs: T + 2_000, tool: 'Read', label: 'Reading a file', toolUseId: 'tu_untimed', outcome: 'ok' },
      ],
    })
    expect(byKey(spans, 'tool:tu_timed')).toMatchObject({ startMs: T + 1_000, endMs: T + 1_450 })
    expect(byKey(spans, 'tool:tu_timed').attributes).toMatchObject({ 'inhouse.t.ms': 450, 'inhouse.t.audit_ms': 20 })
    expect(byKey(spans, 'tool:tu_untimed')).toMatchObject({ startMs: T + 2_000, endMs: T + 2_000 })
    expect(byKey(spans, 'tool:tu_untimed').attributes).not.toHaveProperty('inhouse.t.ms')
  })

  it("the root carries the record's numbers under inhouse.t, and nothing of it without one", () => {
    const [root] = buildTurnSpans({
      ...base,
      timing: {
        turn_ms: 9_000, start_ms: 1_200, start: { reserve_ms: 30, place_ms: 900 },
        container: { marks: { user: 10, sdk_init: 700, end: 7_000 }, sdk: { ttft_ms: 1_500 }, tools: [{ at: 900, ms: 450 }] },
        model_calls: [{ token_ms: 2, settings_ms: 3, count_ms: 0, room_ms: 0, admit_ms: 4, confirm_ms: 5, asked_max_tokens: 32_000 }],
        unaccounted_ms: 1_080,
      },
    })
    expect(root!.attributes).toMatchObject({
      'inhouse.t.turn_ms': 9_000, 'inhouse.t.start_ms': 1_200, 'inhouse.t.reserve_ms': 30, 'inhouse.t.place_ms': 900,
      'inhouse.t.mark.user': 10, 'inhouse.t.mark.sdk_init': 700, 'inhouse.t.mark.end': 7_000, 'inhouse.t.ttft_ms': 1_500,
      'inhouse.t.tools': 1, 'inhouse.t.model_calls': 1, 'inhouse.t.unaccounted_ms': 1_080,
    })
    for (const code of ['ready', 'prestart', 'cold_why', 'tools_removed', 'launch_differs']) expect(root!.attributes).not.toHaveProperty(`inhouse.t.${code}`)
    for (const v of Object.values(root!.attributes)) expect(typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean').toBe(true)
    expect(Object.keys(buildTurnSpans(base)[0]!.attributes).filter(k => k.startsWith('inhouse.t.'))).toEqual([])
  })

  it('the root says whether a session was ready for the turn and, when not, why: codes and field names only', () => {
    const timing = { turn_ms: 1, start_ms: 1, start: {}, model_calls: [], unaccounted_ms: 0 }
    const [cold] = buildTurnSpans({ ...base, timing: { ...timing, ready: 'cold', prestart: 'full', container: { marks: {}, sdk: {}, tools: [], cold_why: 'another_launch', launch_differs: 'model', tools_removed: 'tool_changed' } } })
    expect(cold!.attributes).toMatchObject({ 'inhouse.t.ready': 'cold', 'inhouse.t.prestart': 'full', 'inhouse.t.cold_why': 'another_launch', 'inhouse.t.launch_differs': 'model', 'inhouse.t.tools_removed': 'tool_changed' })
    const [kept] = buildTurnSpans({ ...base, timing: { ...timing, ready: 'kept', prestart: 'none', container: { marks: {}, sdk: {}, tools: [] } } })
    expect(kept!.attributes).toMatchObject({ 'inhouse.t.ready': 'kept', 'inhouse.t.prestart': 'none' })
    expect(kept!.attributes).not.toHaveProperty('inhouse.t.cold_why')
  })
})
