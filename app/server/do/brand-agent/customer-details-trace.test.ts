// A task that read a customer's details, in the turn trace the BrandAgent sends and in what it keeps for it. Ways it
// can go wrong, written down first:
//  1. the lookup's arguments (an email) or its result (a name, an email) are kept on its step, so they sit in the
//     object's storage and ride the next export;
//  2. the trace of such a task carries the person's message, the answer, another tool's arguments or result, or a
//     failed tool's text: each may repeat what the lookup answered;
//  3. a task that read none loses its content too (the trace becomes useless for every brand);
//  4. the access log can't be read and the content goes out anyway;
//  5. the audit row of the lookup hashes its arguments: an email has few enough values that its hash can be guessed
//     back, and the row is never erased for one customer.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEventBody } from '../../../shared/protocol/index.ts'
import { CUSTOMER_DETAILS_LEFT_OUT, recordCustomerRead } from '../../db/customer-reads.ts'
import { ROOT_KEY } from '../../trace/langfuse.ts'
import type { TraceSpan } from '../../trace/langfuse.ts'
import { ev, fullAnswer, inAgent, ok, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { keepsToolIo } from './tool-io.ts'

const NAME = 'Ada Example'
const EMAIL = 'ada.example@example.com'
const LOOKUP = 'mcp__apps__customer_lookup'
const sdk = (message: Record<string, unknown>): RunEventBody => ({ type: 'sdk', truncated: false, message })
const call = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input })
const answer = (id: string, content: string, isError = false) => ({ type: 'tool_result', tool_use_id: id, is_error: isError, content })
/** One turn: the lookup, an order search that repeats the name, a tool that fails with it, and an answer that says it. */
const turn = () => [
  ev.started(),
  sdk({ type: 'assistant', message: { content: [call('tu_1', LOOKUP, { email: EMAIL }), call('tu_2', 'mcp__apps__orders_search', { query: `customer:"${NAME}"` }), call('tu_3', 'Bash', { command: `echo ${NAME}` })] } }),
  sdk({ type: 'user', message: { content: [answer('tu_1', JSON.stringify({ customer: { name: NAME, email: EMAIL, orders: 7 } })), answer('tu_2', `3 orders for ${NAME}`), answer('tu_3', `no such user ${EMAIL}`, true)] } }),
  ...fullAnswer(`${NAME} is a repeat buyer.`, 2),
]
const traced = (fn: (h: Harness, sent: TraceSpan[][]) => Promise<void>, db?: D1Database) => {
  const sent: TraceSpan[][] = []
  return inAgent(h => fn(h, sent), {
    ...(db ? { db } : {}),
    traceSink: spans => void (async () => {
      const s = await spans
      if (s !== null) sent.push([...s])
    })(),
  })
}
const stored = (h: Harness) => h.sql.exec<{ json: string }>('SELECT json FROM turn_trace').toArray().map(r => r.json).join('\n')
const read = (chatId: string) => recordCustomerRead(env.DB, { atMs: 1, memberId: 'm_owner', chatId, turnId: 't_cd_trace', tool: 'customer_lookup', customerId: '7001' })

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM customer_data_reads').run()
})

describe("a customer lookup's own arguments and result", () => {
  it('are never kept on its step, with or without a line in the access log; another tool\'s are (failure 1)', () => traced(async (h, sent) => {
    const a = ok(await h.submit('c1', 'key-cdt01'))
    await settle()
    h.push(a.turnId, ...turn())
    await settle()
    const step = (id: string) => h.sql.exec<{ json: string }>("SELECT json FROM turn_trace WHERE json_extract(json, '$.id') = ?", id).toArray().map(r => JSON.parse(r.json) as { tool: string; args?: string; result?: string })[0]!
    expect(step('tu_1')).toMatchObject({ tool: LOOKUP })
    expect(step('tu_1')).not.toHaveProperty('args')
    expect(step('tu_1')).not.toHaveProperty('result')
    expect(step('tu_2')).toMatchObject({ args: JSON.stringify({ query: `customer:"${NAME}"` }), result: `3 orders for ${NAME}` })
    const lookup = sent[0]!.find(s => s.key === 'tool:tu_1')!
    expect(lookup.input).toBeUndefined()
    expect(lookup.output).toBeUndefined()
  }))
  it('is decided by the name the model calls it', () => {
    expect(keepsToolIo(LOOKUP)).toBe(false)
    for (const kept of ['mcp__apps__orders_search', 'mcp__apps__disputes_search', 'mcp__apps__analytics_query', 'Bash', 'customer_lookup', 'mcp__inhouse__memory_save']) expect(keepsToolIo(kept), kept).toBe(true)
  })
})

describe('the trace of a task', () => {
  it('that read customer details goes out with its shape, timing and money, and no content at all (failure 2)', () => traced(async (h, sent) => {
    await read('c1')
    const a = ok(await h.submit('c1', 'key-cdt02'))
    await settle()
    h.push(a.turnId, ...turn())
    await settle()
    expect(sent).toHaveLength(1)
    const spans = sent[0]!
    const root = spans.find(s => s.key === ROOT_KEY)!
    expect(root).toMatchObject({ turnId: a.turnId, chatId: 'c1', memberId: 'm_owner', input: CUSTOMER_DETAILS_LEFT_OUT, attributes: { 'inhouse.outcome': 'done' } })
    expect(root.output).toBeUndefined()
    expect(spans.map(s => s.key)).toEqual(expect.arrayContaining(['tool:tu_1', 'tool:tu_2', 'tool:tu_3']))
    for (const s of spans.filter(x => x.key.startsWith('tool:'))) {
      expect(s.input, s.key).toBeUndefined()
      expect(s.output, s.key).toBeUndefined()
    }
    const all = JSON.stringify(spans)
    for (const leaked of [NAME, 'Ada', EMAIL, 'repeat buyer', 'key-cdt02', 'no such user']) expect(all, leaked).not.toContain(leaked)
  }))

  it('that read none keeps its content: the message, the answer, each tool\'s arguments and result (failure 3)', () => traced(async (h, sent) => {
    await read('c_another_task')
    const a = ok(await h.submit('c1', 'key-cdt03'))
    await settle()
    h.push(a.turnId, ...turn())
    await settle()
    const spans = sent[0]!
    const root = spans.find(s => s.key === ROOT_KEY)!
    expect(root).toMatchObject({ input: 'question key-cdt03', output: `${NAME} is a repeat buyer.` })
    expect(spans.find(s => s.key === 'tool:tu_2')).toMatchObject({ input: JSON.stringify({ query: `customer:"${NAME}"` }), output: `3 orders for ${NAME}` })
    expect(spans.find(s => s.key === 'tool:tu_3')).toMatchObject({ output: { error: `no such user ${EMAIL}` } })
  }))

  it('whose access log can not be read goes out with no content: nothing says it read none (failure 4)', () => {
    const broken = new Proxy(env.DB, {
      get(t, key) {
        if (key === 'prepare') return (sql: string) => { if (sql.includes('customer_data_reads')) throw new Error('D1 down'); return t.prepare(sql) }
        const v = Reflect.get(t, key) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    })
    return traced(async (h, sent) => {
      const a = ok(await h.submit('c1', 'key-cdt04'))
      await settle()
      h.push(a.turnId, ...turn())
      await settle()
      const all = JSON.stringify(sent[0]!)
      expect(sent[0]!.find(s => s.key === ROOT_KEY)!.input).toBe(CUSTOMER_DETAILS_LEFT_OUT)
      for (const leaked of [NAME, EMAIL, 'key-cdt04']) expect(all, leaked).not.toContain(leaked)
      // Kept in the object for the next try, as before: only the export leaves it out.
      expect(stored(h)).toContain('3 orders for')
    }, broken)
  })
})

describe('the audit row of a call (failure 5)', () => {
  it("measures and hashes nothing for a customer lookup, and the arguments for any other tool", () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-cdt05'))
    await h.core.writeToolCall(a.turnId, 0, { hook: 'PreToolUse', toolName: LOOKUP, toolUseId: 'tu_a', decision: 'allow', input: { email: EMAIL } })
    await h.core.writeToolCall(a.turnId, 1, { hook: 'PreToolUse', toolName: 'mcp__apps__orders_search', toolUseId: 'tu_b', decision: 'allow', input: { query: 'mug' } })
    const rows = (await env.DB.prepare('SELECT n, tool, input_bytes, input_sha256 FROM tool_calls WHERE turn_id = ? ORDER BY n').bind(a.turnId).all()).results
    // sha256('null') and sha256('{"query":"mug"}'), computed outside this code.
    expect(rows).toEqual([
      { n: 0, tool: LOOKUP, input_bytes: 4, input_sha256: '74234e98afe7498fb5daf1f36ac2d78acc339464f950703b8c019892f982b90b' },
      { n: 1, tool: 'mcp__apps__orders_search', input_bytes: 15, input_sha256: '32bf5ca1ba8a2f4049e158be8271c64eca9a7144fe7760ee56eb368d2ef36c68' },
    ])
  }))
})
