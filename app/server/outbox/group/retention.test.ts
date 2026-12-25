// How long a fix's card and its parts are kept, on the real D1: a two-step card whose batch step finished over a year ago
// and whose later step still waits for a person's check. Ways it can fail, written first:
//  1. retention takes the finished batch step, or its items, while the card is still open or newer: the card then says the
//     step failed, or can't be answered;
//  2. the replay of the deletion log after a restore takes what retention kept, from a log written before items followed
//     their action too;
//  3. the overdue signal calls the kept rows late;
//  4. something is kept for good: the whole card once its last step is old, or an item whose action is gone.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import type { RestoreRecord } from '../../../ops/backup/manifest.ts'
import { replayDeletionLog } from '../../../ops/backup/reconcile/replay.ts'
import { runLog } from '../../../ops/delete/log.ts'
import { outboxTables } from '../../../ops/tables/outbox.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { retentionPass } from '../../ops/retention-handlers.ts'
import { retentionOverdue } from '../../ops/signals/data.ts'
import { itemsOf } from '../batch/test-support.ts'
import { cardRow, stepsOfOne } from './read.ts'
import { cardWith, drain, fixWorld, ME, port, rowsOf, statesOf, stepHub, tag } from './test-support.ts'

const db = env.DB
const bucket = env.FILES as R2Bucket
const DAY = 86_400_000
const T0 = 1_800_000_000_000
const PERIOD = 365 * DAY
const LATER = T0 + 400 * DAY

const retain = async (nowMs: number) => expect((await retentionPass({ db, bucket, nowMs, requestId: 'req_keep', from: 0, registry: outboxTables })).failed).toEqual([])

/** The log a night's runs leave (cutoffs only: the rule is read at the replay), replayed on this database as the restored one. */
async function replay(nowMs: number): Promise<void> {
  for (const store of ['outbox_actions', 'outbox_items']) {
    const log = runLog(bucket, () => nowMs, { kind: 'retention', actorId: SYSTEM_MEMBER_ID, cutoffs: [{ store, cutoffMs: nowMs - PERIOD }] })
    await log.write('start')
    await log.write('done', { removed: [{ store, count: 0 }] })
  }
  const record = { d1: { restorePointMs: nowMs - DAY }, watermarkMs: nowMs - DAY, durableObjects: [] } as unknown as RestoreRecord
  const done = await replayDeletionLog({ bucket, target: db, at: { actorId: SYSTEM_MEMBER_ID, requestId: 'req_replay', nowMs }, registry: outboxTables }, record)
  expect(done.runs.flatMap(r => r.stores)).toEqual(expect.arrayContaining(['outbox_actions', 'outbox_items']))
}

beforeEach(async () => {
  await fixWorld(db)
  await db.prepare('DELETE FROM outbox_items').run()
  for (const o of (await bucket.list({ prefix: 'deletion-log/' })).objects) await bucket.delete(o.key)
})

it.each([['retention', retain], ['the replay after a restore', replay]])('%s keeps every part of a card that still has a step to check, and takes all of it once the last is old', async (_name, clean) => {
  const card = await cardWith(db, () => T0, [tag([1, 2, 3, 4]), tag([9])])
  expect(await port(db, () => T0).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })).toHaveProperty('action')
  await drain(db, card.id, stepHub(db, (_req, step) => (step === 1 ? 'ok' : 'unknown')).gateway, () => T0)
  expect(await statesOf(db, card.id)).toEqual(['sent', 'needs_check'])
  await db.prepare(`INSERT INTO outbox_items (item_id, action_id, n, chat_id, args_json, payload_hash, line, records, units, state, created_at_ms, final_at_ms, updated_at_ms)
    VALUES ('oi_orphan', 'act_gone', 1, 'c_gone', '{}', 'h', 'l', 1, 1, 'sent', ?, ?, ?)`).bind(T0, T0, T0).run()

  await clean(LATER)
  expect(await statesOf(db, card.id)).toEqual(['sent', 'needs_check'])
  expect((await itemsOf(db, card.id)).map(i => i.state)).toEqual(['sent', 'sent', 'sent', 'sent'])
  expect(await itemsOf(db, 'act_gone')).toEqual([])
  expect((await retentionOverdue(db, LATER)).detail ?? '').not.toContain('outbox')

  const open = (await rowsOf(db, card.id))[1]!
  expect(await port(db, () => LATER).resolve(ME, open.id, { outcome: 'sent', ifRev: open.rev })).toMatchObject({ action: { id: card.id, state: 'sent' } })
  expect((await stepsOfOne(db, card.id)).map(s => s.done)).toEqual([1, 1])

  // Finished today: the card is newer than its first step, and still whole.
  await clean(LATER + 1)
  expect((await cardRow(db, card.id))!.state).toBe('sent')
  expect(await itemsOf(db, card.id)).toHaveLength(4)

  expect((await retentionOverdue(db, LATER + PERIOD + 3 * DAY)).detail).toContain('outbox_actions 2')
  await clean(LATER + PERIOD + 3 * DAY)
  expect(await rowsOf(db, card.id)).toEqual([])
  expect(await itemsOf(db, card.id)).toEqual([])
})
