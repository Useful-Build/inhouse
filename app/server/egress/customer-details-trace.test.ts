// A model call's generation for a task that read a customer's details. Ways it can go wrong, written down first:
//  1. the request that carries the lookup's result (a name, an email) is sent to the trace store whole;
//  2. the answer in which the model calls the lookup (its arguments name the customer) is sent whole;
//  3. a later call of the same task, whose request no longer shows the lookup (a summary, another session), is sent
//     whole: only the access log says the task read them;
//  4. the access log can't be read and the content goes out anyway;
//  5. a task that read none loses its content, or a generation loses its usage and cost with its content.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { CUSTOMER_DETAILS_LEFT_OUT, recordCustomerRead } from '../db/customer-reads.ts'
import { callsCustomerRead } from '../trace/generation.ts'
import type { TraceSpan } from '../trace/langfuse.ts'
import { handleEgress } from './index.ts'
import { egressRequest, GRANT, harness, NO_CAPTURE } from './testing/harness.ts'
import type { Harness } from './testing/harness.ts'
import type { EgressDeps } from './deps.ts'

const MSG = '/model/v1/messages'
const NAME = 'Ada Example'
const EMAIL = 'ada.example@example.com'
const LOOKUP = 'mcp__apps__customer_lookup'
const LEFT_OUT = { leftOut: CUSTOMER_DETAILS_LEFT_OUT }
const plain = { model: 'claude-sonnet-5-6', max_tokens: 1000, system: 'You are Inhouse.', messages: [{ role: 'user', content: `What did ${NAME} order?` }] }
const afterLookup = {
  ...plain,
  messages: [
    { role: 'user', content: 'Who placed order #9001?' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: LOOKUP, input: { orderName: '#9001' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: JSON.stringify({ customer: { name: NAME, email: EMAIL } }) }] },
  ],
}
const says = (content: unknown[]) => async () => Response.json({ type: 'message', content, usage: { input_tokens: 1000, output_tokens: 500 } })

async function generation(body: unknown, answer: Harness['answer'], over: Partial<EgressDeps> = {}): Promise<TraceSpan> {
  const sunk: TraceSpan[] = []
  const h = await harness({ traceSink: spans => void (async () => sunk.push(...((await spans) ?? [])))(), ...over }, { ...GRANT, requestId: 'req-cdg' })
  h.answer = answer
  expect((await handleEgress(egressRequest(MSG, { body }), h.deps, NO_CAPTURE)).status).toBe(200)
  await Promise.all(h.waits)
  expect(sunk).toHaveLength(1)
  return sunk[0]!
}
const bare = (g: TraceSpan) => {
  expect(g).toMatchObject({ type: 'generation', input: LEFT_OUT, output: LEFT_OUT, status: 'ok', usage: { input: 1000, output: 500 }, chatId: GRANT.chatId })
  expect(g.type === 'generation' && g.costUsd).toBeGreaterThan(0)
  const all = JSON.stringify(g)
  for (const leaked of [NAME, 'Ada', EMAIL, '#9001', 'You are Inhouse']) expect(all, leaked).not.toContain(leaked)
}

beforeEach(async () => {
  await env.DB.prepare('DELETE FROM customer_data_reads').run()
})

describe('a generation of a task that read customer details', () => {
  it("leaves out a request that carries the lookup's call and result (failure 1)", async () => {
    bare(await generation(afterLookup, says([{ type: 'text', text: `${NAME} placed it.` }])))
  })
  it('leaves out the call whose answer asks for the lookup, before any line is in the access log (failure 2)', async () => {
    bare(await generation({ ...plain, messages: [{ role: 'user', content: 'Who placed order #9001?' }] }, says([{ type: 'tool_use', id: 'tu_1', name: LOOKUP, input: { email: EMAIL } }])))
  })
  it('leaves out a later call that no longer shows the lookup, by the access log (failure 3)', async () => {
    await recordCustomerRead(env.DB, { atMs: 1, memberId: GRANT.memberId, chatId: GRANT.chatId, turnId: 't_earlier', tool: 'customer_lookup', customerId: '7001' })
    bare(await generation(plain, says([{ type: 'text', text: `${NAME} ordered a mug.` }])))
  })
  it('leaves it out when the access log can not be read (failure 4)', async () => {
    const broken = new Proxy(env.DB, {
      get(t, key) {
        if (key === 'prepare') return (sql: string) => { if (sql.includes('customer_data_reads')) throw new Error('D1 down'); return t.prepare(sql) }
        const v = Reflect.get(t, key) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    })
    bare(await generation(plain, says([{ type: 'text', text: `${NAME} ordered a mug.` }]), { db: broken }))
  })
})

describe('a generation of a task that read none (failure 5)', () => {
  it('keeps its request and its answer, another task\'s line in the log or not', async () => {
    await recordCustomerRead(env.DB, { atMs: 1, memberId: GRANT.memberId, chatId: 'c_another_task', turnId: 't_other', tool: 'customer_lookup', customerId: '7001' })
    const g = await generation(plain, says([{ type: 'tool_use', id: 'tu_1', name: 'mcp__apps__orders_search', input: { query: 'mug' } }]))
    expect(g).toMatchObject({ input: { system: 'You are Inhouse.', messages: plain.messages }, output: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__apps__orders_search', input: { query: 'mug' } }] } })
  })
})

describe('which messages call the lookup', () => {
  it('a tool_use block by the name the model calls it, in any message; nothing else', () => {
    expect(callsCustomerRead(afterLookup.messages)).toBe(true)
    expect(callsCustomerRead([{ role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'tool_use', id: 'a', name: LOOKUP, input: {} }] }])).toBe(true)
    for (const none of [plain.messages, [{ role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'mcp__apps__orders_search', input: {} }] }], [{ role: 'user', content: `call ${LOOKUP}` }], [{ role: 'assistant', content: [{ type: 'text', name: LOOKUP }] }], undefined, null, 'x', [null]]) {
      expect(callsCustomerRead(none), JSON.stringify(none)).toBe(false)
    }
  })
})
