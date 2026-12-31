// An open tab reads an answer a newer server added a field to, at every level of it, and still refuses a value of a
// kind it doesn't know.
import { describe, expect, test } from 'vitest'
import { ANSWERS, SOCKET } from './schemas'

/** `v` with one field more on every object in it. */
const grown = (v: unknown): unknown => Array.isArray(v) ? v.map(grown)
  : typeof v === 'object' && v !== null ? { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, grown(x)])), addedLater: 1 }
  : v

const AT = { iso: '2026-12-01T10:00:00.000Z', ms: Date.parse('2026-12-01T10:00:00.000Z') }
const MEMBER = 'm_AAAAAAAAAAAAAAAAAAAAAA'
const detail = { rows: [{ ref: 'Order 9001', order: 'No. 9001', customer: 'Alex Moore', amount: '$2.00', currency: 'USD', product: 'Shirt', sku: 'S1', quantity: 1, notFound: true }], note: 'Read by hand.' }
const batch = { itemCount: 1, firstLines: ['Order 9001'], firstRows: [{ ref: 'No. 9001', change: 'add VIP' }], totals: { records: 1, units: 1, unitsLabel: 'orders' }, firstDetails: [detail] }
const card = {
  id: 'ac_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, kind: 'ask', state: 'waiting', title: 'Add a tag', lines: ['Tag: vip'],
  tool: { accountId: 'shopify:store', label: 'Shopify' }, records: 1, reachesCustomer: false, reversible: true, chatId: null, askedBy: MEMBER, askedAt: AT, serverNow: AT,
  can: { allowOnce: true, alwaysAllow: true, approve: false, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'person',
  batch, levelTool: { name: 'add_tag', defHash: 'a'.repeat(64) }, plain: { title: 'Add a tag', reads: false, result: 'Sent.' },
  spend: { makes: 'image', what: 'A hat', model: 'm1', count: 1, price: { credits: 2, balance: 9, after: 7, until: AT }, quote: 'old', maybe: true },
}
const question = {
  id: 'q_AAAAAAAAAAAAAAAAAAAAAA', state: 'open', question: 'Which box?', options: ['Small', 'Large'], chatId: null, askedAt: AT, expiresAt: AT, answer: null, answeredBy: null, answeredAt: null,
  steps: [{ question: 'Which box?', options: ['Small', 'Large'] }, { question: 'How many?', options: ['One', 'Two'] }],
  libraryDelete: { files: [{ id: 'f_1', name: 'a.csv', type: 'CSV', size: '1 KB' }] },
}
const connect = (proposal: object) => ({ items: [{ ...question, connect: proposal }] })
const ceiling = {
  enabled: true, perDayMax: 5, unitsMax: 1, bulkThreshold: 5, batchMax: 5, operation: 'o', title: 'Add tags', description: 'Adds tags.', tool: 'Shopify', measure: { kind: 'count', label: 'orders' },
  applies: { perDay: true, batch: true }, guardrails: ['money'], customerNotTold: true, approverKind: 'admins', suggested: { perDayMax: 5, unitsMax: 1 }, always: false, rev: 1, updatedAt: AT, updatedBy: MEMBER,
}
const address = 'https://mcp.example.com/mcp'
const detect = { outcome: 'open', reason: null, era: null, connector: null, destinations: { mcp: address, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null } }

const usageRow = { name: 'Sam', sub: '', spent: { minor: 1, currency: 'USD' }, conversations: 1 }
const usage = {
  month: 'December', cap: { minor: 9, currency: 'USD' }, alertAt: 80, total: { minor: 1, currency: 'USD' }, conversations: 1, questionsAsked: 1, jobsRun: 0, daily: [],
  breakdown: { person: [usageRow], job: [], model: [], tool: [] },
}

test.each<[keyof typeof ANSWERS, unknown]>([
  ['actions', { items: [card] }],
  ['questions', connect({ kind: 'catalog', catalogKey: 'slack' })],
  ['questions', connect({ kind: 'address', address, host: 'mcp.example.com' })],
  ['ceiling', { items: [ceiling], can: { edit: true } }],
  ['connectionDetect', detect],
  ['usage', usage],
])('%s is read with a field added at every level', (name, answer) => {
  expect(ANSWERS[name].parse(grown(answer))).toEqual(answer)
})

test('a tool step’s kept input is read with a field added', () => {
  const trace = { id: 't', title: 'T', durationMs: 1, cost: { minor: 1, currency: 'USD' }, tokens: '1', steps: [{ label: 'Read', kind: 'tool', startMs: 0, endMs: 1, depth: 0, detail: '', io: { input: '{}', cut: true, denied: true } }] }
  expect(ANSWERS.trace.parse(grown(trace))).toEqual(trace)
})

test('a finished turn’s timing is read with a field added', () => {
  const event = {
    type: 'turn.finished', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', outcome: 'done',
    timing: {
      turn_ms: 9, start: {}, model_calls: [], unaccounted_ms: 0,
      container: {
        marks: {}, sdk: {}, tools: [],
        mcp_down: { at: 1, servers: [{ server: 'apps', status: 'failed' }] },
        sdk_end: { retries: [{ at: 1, status: 500, error: 'overloaded' }], retries_n: 1, errors: [], errors_n: 0 },
        store: { n: { append: 1, load: 1, list: 1 }, slowest_ms: { append: 1, load: 1, list: 1 }, failed: [{ op: 'load', at: 1, ms: 1, status: null }], failed_n: 1, mirror_errors: 0 },
      },
    },
  }
  expect(SOCKET.event.parse(grown(event))).toEqual(event)
})

describe('what a reload is still for', () => {
  test('a value of a kind this build doesn’t know', () => {
    expect(ANSWERS.actions.safeParse({ items: [{ ...card, state: 'unheard_of' }] }).success).toBe(false)
  })
  test('a check on an object still holds', () => {
    expect(ANSWERS.actions.safeParse({ items: [{ ...card, batch: { ...batch, firstDetails: [{ rows: [] }] } }] }).success).toBe(false)
  })
})
