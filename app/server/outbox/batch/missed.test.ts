// What the agent reads of a batch with items that didn't go out, on real D1. Ways it can fail, written down first:
//  1. the agent reads only the count, so it can't say which orders to look at;
//  2. a long list is read out whole;
//  3. a batch with everything gone out reads differently than it did.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { resumeFacts } from '../../do/brand-agent/asks.ts'
import { cardWords } from '../../egress/action-words.ts'
import { approvalHandlers } from '../../mcp/tools/approvals/index.ts'
import { ceiling } from '../../permissions/test-support.ts'
import { ACTION_TEXTS } from '../../prompt/actions.ts'
import { ASKER, fresh, outbox, requestCtx, rowOf, tagArgs, world } from '../test-support.ts'
import type { OutboxRequestResult } from '../types.ts'
import { missedText, MISSED_NAMED_MAX } from '../words.ts'
import { batchMissed } from './answer.ts'
import { itemHub, pass } from './test-support.ts'
import type { ItemMode } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const ME = { memberId: ASKER, role: 'member' as const }

beforeEach(async () => {
  now = T0
  await world(db)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 100 })
})

/** Five waiting single cards, then 11 collected calls (orders 101 to 111), approved whole and sent. */
async function sentBatch(mode: (order: number) => ItemMode) {
  const ask = (order: number) =>
    outbox(db, clock).request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  for (let k = 1; k <= 5; k++) expect((await ask(k)).outcome).toBe('waiting')
  let last: OutboxRequestResult | null = null
  for (let k = 101; k <= 111; k++) last = await ask(k)
  if (!last || last.outcome !== 'collected') throw new Error('expected a collected call')
  const a = await outbox(db, clock).answer(ME, last.action.id, { choice: 'approve', ifRev: last.action.rev, upTo: 11, totals: { records: 11, units: 11 } })
  if (!('action' in a)) throw new Error(`answer refused: ${a.refused.code}`)
  now += 10_000
  await pass(db, a.action.id, { nowMs: now, hub: itemHub(db, req => mode(100 + req.item!.n)).gateway })
  return (await rowOf(db, a.action.id))!
}

/** The resume turn, the waiting turn and `approval_get`. */
async function told(row: Awaited<ReturnType<typeof sentBatch>>): Promise<string[]> {
  const resume = ACTION_TEXTS.result({ title: 'Tag', lines: [], state: row.state, ...resumeFacts(row, ASKER, await batchMissed(db, row)), laterWait: false })
  const get = approvalHandlers(() => null).approval_get!
  const r = await get.call({ approval_id: row.id }, { memberId: ASKER, chatId: row.chat_id!, runId: 'r_missed', turnId: 't_missed', nowMs: now, requestId: fresh('req') }, { db })
  return [resume, await cardWords(db, row, 'Asker', false), r.content[0].text]
}

describe("a batch's words to the agent name what didn't go out", () => {
  it('11 orders, 2 refused: each text names both', async () => {
    const row = await sentBatch(order => (order === 103 || order === 107 ? 'no' : 'ok'))
    for (const text of await told(row)) {
      expect(text).toContain('9 of 11 went out')
      expect(text).toContain('Orders 103, 107 didn’t go out.')
    }
  })

  it('all sent: no list is added', async () => {
    const row = await sentBatch(() => 'ok')
    expect(await batchMissed(db, row)).toBeNull()
    const [resume, waiting, got] = await told(row)
    expect(resume).not.toMatch(/didn’t go out|order ids/)
    expect(waiting).toBe('Done: 11 of 11 went out.')
    expect(got).toBe(`Approval ${row.id} is sent.`)
  })

  it('an item nobody can answer for yet is named as unclear, beside a refused one', async () => {
    const row = await sentBatch(order => (order === 102 ? 'no' : order === 105 ? 'unknown' : 'ok'))
    expect(row.state).toBe('needs_check')
    for (const text of await told(row)) expect(text).toContain('Order 102 didn’t go out. Order 105 is unclear.')
  })

  it('a long list names the first ten and counts the rest', () => {
    const refs = Array.from({ length: MISSED_NAMED_MAX + 3 }, (_, k) => `Order ${k + 1}`)
    expect(missedText(refs, [])).toMatch(/^Orders 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 3 more didn’t go out\./)
    expect(missedText(['Variant 7001'], [])).toBe('Variant 7001 didn’t go out.')
  })
})
