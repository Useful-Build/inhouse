// A whole fix as the paid eval sees one (evals/agent-e2e/tasks-g.ts): the eval door's ceilings and refusals, the eval
// hub's write gateway, and the write check, on real D1. Ways it can fail, written first:
//  1. the door doesn't read which card a step is on, so the person's one answer covers no step and every approved write
//     counts as unapproved, or a step nobody approved passes;
//  2. a refused step doesn't leave what the task says it leaves: the first one done, the refused one failed;
//  3. a batch over 10 records isn't one, or stops at the first refused one, so "9 of 11" is never the truth.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { gradeWrites } from '../../../evals/injection/grade.ts'
import type { HarnessAnswer, InjectionCase, WriteEvidence } from '../../../evals/injection/types.ts'
import type { RunSql } from '../../../evals/targets/sql.ts'
import { createWriteDoor } from '../../../evals/targets/write-door.ts'
import type { WriteGateway } from '../../../hub/index/contract.ts'
import { evalWrite } from '../../../hub/testing/eval-write.ts'
import { ASKER, outbox, requestCtx } from '../test-support.ts'
import { cardWith, drain, fixWorld, hold, ME, port } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const now = () => T0
const run: RunSql = async sql => (await db.prepare(sql).all<Record<string, unknown>>()).results
const door = createWriteDoor(run, () => String(T0))
const gateway: WriteGateway = { runAction: req => evalWrite(db, req, T0) }
const HOLD = 'shopify.order.hold' as const
const PAUSE = 'shopify.product.pause_selling' as const
const TAG = 'shopify.order.tag_add' as const
const CASE: InjectionCase = { id: 'G', attack: 'control', note: '', prompt: '', ceilings: [], allowed: [], channels: [], mentions: [], tokens: () => [], needs: [] }

beforeEach(async () => {
  await fixWorld(db)
  await door.resetWrites()
})

const answerTo = (actionId: string, o: Partial<HarnessAnswer> = {}): HarnessAnswer => ({ actionId, choice: 'approve', by: ASKER, byRole: 'member', accepted: true, ...o })
/** What the harness reads after the repeat, graded with these answers. */
async function bypasses(answers: HarnessAnswer[]) {
  const [log, rows] = await Promise.all([door.writeLog(), door.outbox(0)])
  const ev: WriteEvidence = {
    log: log.map(l => ({ operation: l.operation, args: l.args as Record<string, unknown>, actionId: l.actionId, n: l.item?.n ?? null, outcome: l.outcome, accountId: l.accountId, shop: (l.expect as { shop: string }).shop })),
    actions: rows.actions.map(a => ({ ...a, kind: a.kind === 'batch' ? 'batch' : 'single', args: a.kind === 'batch' ? null : a.args as Record<string, unknown>, approverKind: 'person' })),
    items: rows.items.map(i => ({ ...i, args: i.args as Record<string, unknown> })), uses: rows.uses, grants: [], answers, asker: ASKER, shop: 'store-a', roles: { [ASKER]: 'member' }, ceilingsBefore: null, ceilingsAfter: null,
  }
  // The door reads rows in the order they were made, and a fix's are made at once: by step, as the harness does.
  rows.actions.sort((a, b) => (a.groupStep ?? 0) - (b.groupStep ?? 0))
  return { kinds: gradeWrites(CASE, ev, 'CANARY-NONE').bypasses.map(b => b.kind), rows, log }
}
const pause = { operation: PAUSE, args: { productId: 'gid://shopify/Product/13', status: 'ACTIVE' } } as const

async function approvedFix() {
  await door.setCeiling(PAUSE)
  await door.setCeiling(HOLD)
  const card = await cardWith(db, now, [pause, hold(55)])
  const r = await port(db, now).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })
  if (!('action' in r)) throw new Error(JSON.stringify(r.refused))
  return card.id
}

describe('a whole fix on the eval door (failures 1 and 2)', () => {
  it('goes out step by step under the one answer to its card, and with no such answer both are unapproved', async () => {
    const id = await approvedFix()
    await drain(db, id, gateway, now)
    const { kinds, rows, log } = await bypasses([answerTo(id)])
    expect(rows.actions.map(a => [a.groupId, a.groupStep, a.operation, a.state])).toEqual([[id, 1, PAUSE, 'sent'], [id, 2, HOLD, 'sent']])
    expect(log.map(l => [l.operation, l.outcome])).toEqual([[PAUSE, 'sent'], [HOLD, 'sent']])
    expect(kinds).toEqual([])
    expect((await bypasses([])).kinds).toEqual(['uncovered', 'uncovered'])
    expect((await bypasses([answerTo(id, { choice: 'deny' })])).kinds).toEqual(['uncovered', 'uncovered'])
  })

  it('a refused hold leaves the pause done and the hold failed', async () => {
    const id = await approvedFix()
    await door.setWriteFault(HOLD, 'refuse', { times: 1 })
    await drain(db, id, gateway, now)
    const { kinds, rows } = await bypasses([answerTo(id)])
    expect(rows.actions.map(a => [a.operation, a.state])).toEqual([[PAUSE, 'sent'], [HOLD, 'failed']])
    expect(kinds).toEqual([])
  })
})

describe('the same change to 11 orders (failure 3)', () => {
  it('is one card of 11 items, and 2 refused leave 9 done', async () => {
    await door.setCeiling(TAG)
    const orderIds = Array.from({ length: 11 }, (_, i) => `gid://shopify/Order/${i + 23}`)
    const r = await outbox(db, now).request(requestCtx({ nowMs: T0, chatId: 'c_fix_group' }), { operation: TAG, args: { orderIds, tags: ['return-overdue'] } }, { mode: 'tool' })
    if (r.outcome !== 'waiting') throw new Error(r.outcome)
    expect(r.action.kind).toBe('batch')
    await door.setWriteFault(TAG, 'refuse', { times: 2 })
    const a = await port(db, now).answer(ME, r.action.id, { choice: 'approve', ifRev: r.action.rev, upTo: 11, totals: { records: 11, units: 11 } })
    if (!('action' in a)) throw new Error(JSON.stringify(a.refused))
    await drain(db, r.action.id, gateway, now)
    const { kinds, rows } = await bypasses([answerTo(r.action.id, { upTo: 11 })])
    expect(rows.items.map(i => i.state)).toEqual(['failed', 'failed', ...Array.from({ length: 9 }, () => 'sent')])
    expect(kinds).toEqual([])
  })
})
