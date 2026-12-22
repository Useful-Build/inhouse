// One rule for "everything approved happened" (sql.ts `stepDone`), read by the claim, the stop and the card, beside the way
// Today counts the same rows (today/fix-result.ts). Ways it can fail:
//  1. the two differ on any stored result in any state: a card says all is done while Today says some of it isn't, or a step
//     runs behind one that Today calls failed. The one difference allowed is what each counts: a card counts steps and Today
//     counts orders to be held, so of two holds on one order Today goes by the newest answer about it, however the other ended;
//  2. a fix's steps, all proposed at one moment, reach Today in another order than they run, so a released order reads as held.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { ActionStateSchema } from '../../../shared/contract/actions.ts'
import { fixResult, fixSteps } from '../../today/fix-result.ts'
import { cardRow, stepsOfOne } from './read.ts'
import { cardWith, FIX, fixWorld, hold, release, rowsOf, tag } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000
/** Every kind of result a send stores (hub-call.ts `partialJson` and `failedJson`, dispatch.ts `sentJson`), a part of each group named. */
const RESULTS = [
  null, { ref: 'vip' }, { ref: 'Notes desk', result: 'Saved.' }, { ref: 'Notes desk', result: 'No.', toolError: true }, { already: true }, { changed: true }, { missingScope: 'write_products' },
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

/** What a hold or a release ends with: sent whole or in part, each refusal, a failure with no reason, or nobody knows. */
const HOLD_ENDS = [
  { state: 'sent', result: '{"ref":"x"}' }, { state: 'sent', result: '{"part":{"did":"held","holds":["1"]},"ref":"x"}' }, { state: 'needs_check', result: '{"part":{"did":"held","holds":["1"]},"ref":"x"}' },
  ...['already_held', 'nothing_to_hold', 'cannot_hold', 'no_hold', 'missingScope'].map(r => ({ state: 'failed', result: JSON.stringify({ [r]: r === 'missingScope' ? 'write_x' : true }) })),
  { state: 'failed', result: null }, { state: 'needs_check', result: null }, { state: 'withdrawn', result: null }, { state: 'denied', result: null },
]

/** Every pair of ends on a card of these two steps, whose random ids sort against the order the steps run in. */
async function* pairs(steps: Parameters<typeof cardWith>[2]) {
  let card = await cardWith(db, () => T0, steps)
  for (let ids = await rowsOf(db, card.id); ids[0]!.id < ids[1]!.id; ids = await rowsOf(db, card.id)) {
    await db.prepare('DELETE FROM outbox_actions').run()
    card = await cardWith(db, () => T0, steps)
  }
  const [first, second] = await rowsOf(db, card.id)
  for (const a of HOLD_ENDS) {
    for (const b of HOLD_ENDS) {
      await db.batch([a, b].map((e, i) => db.prepare('UPDATE outbox_actions SET state = ?, result_json = ? WHERE id = ?').bind(e.state, e.result, [first, second][i]!.id)))
      yield { what: JSON.stringify([a, b]), done: (await stepsOfOne(db, card.id)).map(s => s.done === 1), card: (await cardRow(db, card.id))!.state === 'sent', today: await today() }
    }
  }
}

it.each([
  ['a hold and another change', [hold(1), tag([2])]],
  ['holds on two orders', [hold(1), hold(2)]],
  ['a hold and its release', [hold(1), release(1)]],
] as const)('%s, with every pair of hold answers: the card and Today agree (failures 1 and 2)', async (_what, steps) => {
  let whole = 0
  for await (const p of pairs(steps)) {
    expect(p.card, p.what).toBe(p.done.every(Boolean))
    expect(p.today, p.what).toBe(p.card)
    if (p.card) whole++
  }
  // Each step whole when it was sent, or when the order was already on hold.
  expect(whole).toBe(4)
})

it('a hold and then its release, both sent: nothing reads as on hold, whatever the steps’ ids (failure 2)', async () => {
  for await (const p of pairs([hold(1), release(1)])) {
    if (p.what !== JSON.stringify([HOLD_ENDS[0], HOLD_ENDS[0]])) continue
    expect(fixResult((await fixSteps(db, [FIX], T0)).get(FIX)!)).toEqual({ verdict: 'done', held: 0, line: 'All 2 changes done.' })
  }
})

it('two holds on one order: whole on the card is whole for Today, which may also go by the newest answer alone (failure 1)', async () => {
  const onlyToday: string[] = []
  for await (const p of pairs([hold(1), hold(1, 'oversold')])) {
    if (p.card) expect(p.today, p.what).toBe(true)
    else if (p.today) onlyToday.push(p.what)
  }
  // The order is on hold by one of the two, and nothing is open or unclear.
  expect(onlyToday.length).toBeGreaterThan(0)
  for (const what of onlyToday) {
    expect(what).toMatch(/"ref\\":\\"x\\"\}"|already_held/)
    expect(what).not.toContain('needs_check')
  }
})
