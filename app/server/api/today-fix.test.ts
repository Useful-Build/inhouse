// Route 179 through its handler, on the real D1 and the real BrandAgent. Ways it can fail, written first:
//  1. two clicks open two tasks or send two turns, a second click with another model is refused, or the task isn't the
//     caller's own;
//  2. someone else on it gets the task's id, a turn, or reaches the object check;
//  3. a refusal known beforehand (a paused brand, a model that's off, a bad body, an unknown card) claims the problem;
//  4. the turn is kept as the person's words, or its chat asks the side model for a title over the server's;
//  5. a task whose agent is at work reads as idle (someone could take it over), or an idle one as at work.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TodayFixSchema } from '../../shared/contract/today.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { checkBackTaskId } from '../do/brand-agent/check-back.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { CATALOG } from '../model/catalog.ts'
import { fixText } from '../prompt/fix.ts'
import type { HandlerContext } from '../routes.ts'
import { addSlot } from '../today/test-kit.ts'
import { startFixWith } from './today.ts'

const db = env.DB
const stores = openStores(env)
const route = startFixWith(CATALOG.map(m => ({
  ...m, price: { tiers: [{ uptoInputTokens: null, input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 }], fastModeMultiplier: null, geoMultipliers: {}, webSearchPerUse: 1 },
})))
let u = 0
let alice: string
let bob: string
let item: string
beforeEach(async () => {
  await db.batch(['today_fixes', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await reset(db)
  const make = (name: string) => person(stores, { email: `${name}-${++u}@example.test`, subject: `s-${name}-${u}`, role: 'member' })
  alice = await make('a')
  bob = await make('b')
  const slot = await addSlot({ claimed: Date.now(), kind: 'manual', state: 'ended', ended: Date.now(), text: 'found' })
  item = `p_${String(++u).padStart(22, '0')}`
  await db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, 'late-orders', '2026-06-01', ?, 1, 'r', '{}', 1)").bind(item, slot.key).run()
})
afterEach(async () => { await brandAgent(env).resume({ kind: 'person', memberId: alice }) })

const click = async (who: string, o: { id?: string; body?: unknown } = {}) => {
  const id = o.id ?? item
  const { c, objects } = ctx(stores, personPrincipal(who, 'member'), { method: 'POST', path: `/api/today/${id}/fix`, params: { id }, body: o.body ?? { model: 'sonnet' } })
  const res = await route({ ...c, nowMs: Date.now(), env, ctx: {} as ExecutionContext } as HandlerContext)
  return { status: res.status, body: await res.json() as { taskId?: string; error?: { code: string; reason?: string; current?: unknown } }, objects }
}
const turnsOf = (chatId: string) => runInDurableObject(brandAgent(env), (_i, s) =>
  s.storage.sql.exec<{ owner_id: string; source: string; text: string; start_json: string | null }>('SELECT owner_id, source, text, start_json FROM turns WHERE chat_id = ?', chatId).toArray().map(r => ({ ...r })))
const fixes = async () => (await db.prepare('SELECT started_by, chat_id FROM today_fixes').all<{ started_by: string; chat_id: string }>()).results

describe('route 179: start a fix', () => {
  it("opens the caller's own task with the server's instruction, once however often it's clicked (failures 1 and 4)", async () => {
    const both = await Promise.all([click(alice), click(alice)])
    const again = await click(alice, { body: { model: 'haiku' } })
    for (const r of [...both, again]) expect(r).toMatchObject({ status: 200, body: { taskId: both[0].body.taskId } })
    expect(again.objects).toEqual([{ ownerId: alice }])
    const taskId = both[0].body.taskId!
    expect(await fixes()).toEqual([{ started_by: alice, chat_id: taskId }])
    const turns = await turnsOf(taskId)
    expect(turns).toMatchObject([{ owner_id: alice, source: 'fix', text: fixText('late-orders') }])
    if (turns[0]!.start_json !== null) expect(JSON.parse(turns[0]!.start_json)).not.toHaveProperty('titleFrom')
  })

  it('someone else is told who is on it, never the task (failure 2)', async () => {
    const mine = await click(alice)
    const r = await click(bob)
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'conflict' } }, objects: [] })
    expect(TodayFixSchema.parse(r.body.error!.current)).toMatchObject({ state: 'working', by: alice, taskId: null })
    expect(JSON.stringify(r.body)).not.toContain(mine.body.taskId!)
    expect(await fixes()).toHaveLength(1)
  })

  it('the BrandAgent says which tasks have the agent at work: a live run or a check-back that is due, never an ended run (failure 5)', async () => {
    const at = Date.now()
    await runInDurableObject(brandAgent(env), (_i, s) => {
      const run = "INSERT INTO runs (run_id, chat_id, owner_id, state, started_at_ms, ended_at_ms) VALUES (?, ?, 'm_x', ?, ?, ?)"
      s.storage.sql.exec(run, 'r_fixlive', 'c_fixlive', 'live', at, null)
      s.storage.sql.exec(run, 'r_fixdone', 'c_fixdone', 'ended', at, at)
      const task = "INSERT INTO due_tasks (id, kind, gen, due_at_ms, payload_json, attempts, state) VALUES (?, 'check-back', 1, ?, NULL, 0, ?)"
      s.storage.sql.exec(task, checkBackTaskId('c_fixwaits'), at + 600_000, 'ready')
      s.storage.sql.exec(task, checkBackTaskId('c_fixdead'), at + 600_000, 'quarantined')
    })
    expect(await brandAgent(env).busyChats(['c_fixdone', 'c_fixwaits', 'c_fixlive', 'c_fixdead', 'c_nobody'])).toEqual(['c_fixwaits', 'c_fixlive'])
    await runInDurableObject(brandAgent(env), (_i, s) => {
      s.storage.sql.exec("DELETE FROM runs WHERE run_id LIKE 'r_fix%'")
      s.storage.sql.exec("DELETE FROM due_tasks WHERE id LIKE '%c_fix%'")
    })
  })

  it('a refusal claims nothing (failure 3)', async () => {
    expect(await click(alice, { body: {} })).toMatchObject({ status: 400 })
    expect(await click(alice, { body: { model: 'no-such-model' } })).toMatchObject({ status: 400 })
    expect(await click(alice, { id: `p_${'z'.repeat(22)}` })).toMatchObject({ status: 404, objects: [] })
    expect(await click(alice, { id: 'not-an-id' })).toMatchObject({ status: 404 })
    await brandAgent(env).pause({ kind: 'person', memberId: alice })
    expect(await click(alice)).toMatchObject({ status: 403, body: { error: { reason: 'paused' } } })
    expect(await fixes()).toEqual([])
    await brandAgent(env).resume({ kind: 'person', memberId: alice })
    expect(await click(alice)).toMatchObject({ status: 200 })
  })
})
