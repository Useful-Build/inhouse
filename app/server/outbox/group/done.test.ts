// One rule for "everything approved happened" (sql.ts `stepDone`), read by the claim, the stop and the card, beside the way
// Today counts the same rows (today/fix-result.ts). Ways it can fail:
//  1. the two differ on any stored result in any state: a card says all is done while Today says some of it isn't, or a step
//     runs behind one that Today calls failed.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { ActionStateSchema } from '../../../shared/contract/actions.ts'
import { fixResult, fixSteps } from '../../today/fix-result.ts'
import { cardRow, stepsOfOne } from './read.ts'
import { cardWith, FIX, fixWorld, tag } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
/** Every kind of result a send stores (hub-call.ts `partialJson` and `failedJson`, dispatch.ts `sentJson`), a part of each group named. */
const RESULTS = [
  null, { ref: 'vip' }, { ref: 'Notes desk', result: 'Saved.' }, { ref: 'Notes desk', result: 'No.', toolError: true }, { already: true }, { changed: true }, { already_held: true }, { missingScope: 'write_products' },
  { part: { did: 'held', holds: ['1'] }, ref: 'x' }, { part: { did: 'released', holds: ['1'], missingScope: 'write_x' }, ref: 'x' },
  { partial: { sent: ['1'], refused: ['2'], unclear: [] } }, { partial: { sent: ['1'], refused: [], unclear: ['2'] } },
  { partial: { sent: ['1'], refused: ['2'], unclear: ['3'] } }, { partial: { sent: [], refused: ['1'], unclear: ['2'] } }, { partial: { sent: [], refused: [], unclear: ['1'] } },
].map(r => (r === null ? null : JSON.stringify(r)))
const finished = (verdict: string | undefined) => verdict === 'done' || verdict === 'cleared'
const today = async () => finished(fixResult((await fixSteps(db, [FIX], T0)).get(FIX)!)?.verdict)

beforeEach(() => fixWorld(db))

it('a single step and the card with it, in every state with every result (failure 1)', async () => {
  const card = await cardWith(db, () => T0, [tag([1]), tag([2])])
  await db.prepare("UPDATE outbox_actions SET state = 'sent', result_json = '{\"ref\":\"x\"}' WHERE group_id = ?").bind(card.id).run()
  let done = 0
  for (const state of ActionStateSchema.options) {
    for (const result of RESULTS) {
      await db.prepare('UPDATE outbox_actions SET state = ?, result_json = ? WHERE id = ?').bind(state, result, card.id).run()
      const all = await today()
      expect((await stepsOfOne(db, card.id)).map(s => s.done), `${state} ${result}`).toEqual([all ? 1 : 0, 1])
      expect((await cardRow(db, card.id))!.state === 'sent', `${state} ${result}`).toBe(all)
      if (all) done++
    }
  }
  // Sent whole (12 results less the tool's error, the 2 parts and the 3 with a refusal), and already that way.
  expect(done).toBe(RESULTS.length - 6 + 1)
})

it('a batch step, with every pair of item results (failure 1)', async () => {
  const card = await cardWith(db, () => T0, [tag([1, 2, 3, 4]), tag([9])])
  await db.batch([
    db.prepare("UPDATE outbox_actions SET state = 'sent', result_json = '{\"ref\":\"x\"}' WHERE group_id = ?").bind(card.id),
    db.prepare("UPDATE outbox_items SET state = 'sent', result_json = '{\"ref\":\"x\"}' WHERE action_id = ?").bind(card.id),
  ])
  const ends = (['sent', 'failed', 'needs_check'] as const).flatMap(state => RESULTS.map(result => ({ state, result })))
  for (const [i, a] of ends.entries()) {
    // Each result beside a good one, and beside the next in the list.
    for (const b of [{ state: 'sent', result: null }, ends[(i + 1) % ends.length]!]) {
      const states = [a.state, b.state, 'sent']
      const batch = states.includes('needs_check') ? 'needs_check' : 'sent'
      await db.batch([
        db.prepare('UPDATE outbox_actions SET state = ? WHERE id = ?').bind(batch, card.id),
        db.prepare('UPDATE outbox_items SET state = ?, result_json = ? WHERE action_id = ? AND n = 1').bind(a.state, a.result, card.id),
        db.prepare('UPDATE outbox_items SET state = ?, result_json = ? WHERE action_id = ? AND n = 2').bind(b.state, b.result, card.id),
      ])
      expect((await stepsOfOne(db, card.id))[0]!.done === 1, JSON.stringify([a, b])).toBe(await today())
    }
  }
})
