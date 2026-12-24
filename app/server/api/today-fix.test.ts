// Route 179 through its handler, on the real D1 and the real BrandAgent. Ways it can fail, written first:
//  1. two clicks open two tasks or send two turns, a second click with another model is refused, or the task isn't the
//     caller's own;
//  2. someone else on it gets the task's id, a turn, or reaches the object check;
//  3. a refusal known beforehand (a paused brand, a model that's off, a bad body, an unknown card) claims the problem;
//  4. the turn is kept as the person's words, or its chat asks the side model for a title over the server's;
//  5. a task whose agent is at work reads as idle (someone could take it over), or an idle one as at work;
//  6. the starter's click on their own stopped fix answers 200 and the agent never gets the instruction again, or a double
//     click there sends it twice, or a click while it works or waits sends it;
//  7. a turn that ends in the task never leads to the fix closing;
//  8. the task isn't told what the team's rules leave out of its kind.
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
import { STARTING_MS } from '../today/fixes.ts'
import { checkRuleStore } from '../today/rules-store.ts'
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
  await db.batch(['check_rules', 'today_fixes', 'today_items', 'tool_calls', 'routine_slots'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await reset(db)
  const make = (name: string) => person(stores, { email: `${name}-${++u}@example.test`, subject: `s-${name}-${u}`, role: 'member' })
  alice = await make('a')
  bob = await make('b')
  const slot = await addSlot({ claimed: Date.now(), kind: 'manual', state: 'ended', ended: Date.now(), text: 'found' })
  item = `p_${String(++u).padStart(22, '0')}`
  await db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, 'late-orders', '2026-06-01', ?, 1, 'r', '{}', 1)").bind(item, slot.key).run()
})
afterEach(async () => { await brandAgent(env).resume({ kind: 'person', memberId: alice }) })

const click = async (who: string, o: { id?: string; body?: unknown; nowMs?: number } = {}) => {
  const id = o.id ?? item
  const { c, objects } = ctx(stores, personPrincipal(who, 'member'), { method: 'POST', path: `/api/today/${id}/fix`, params: { id }, body: o.body ?? { model: 'sonnet' } })
  const res = await route({ ...c, nowMs: o.nowMs ?? Date.now(), env, ctx: {} as ExecutionContext } as HandlerContext)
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
    expect(turns).toMatchObject([{ owner_id: alice, source: 'fix', text: fixText('late-orders', { stopped: false, rules: [] }) }])
    if (turns[0]!.start_json !== null) expect(JSON.parse(turns[0]!.start_json)).not.toHaveProperty('titleFrom')
  })

  it("gives the task the team's open rules of that kind (failure 8)", async () => {
    const rule = { kind: 'late-orders', words: 'preorders', skus: [] } as const
    const at = { actorId: alice, nowMs: Date.now(), requestId: 'r-rule' }
    const added = await checkRuleStore({ db }).add({ ...rule, skus: [] }, at)
    if (!('ok' in added)) throw new Error('the rule was refused')
    const r = await click(alice)
    const [turn] = await turnsOf(r.body.taskId!)
    expect(turn!.text).toBe(fixText('late-orders', { stopped: false, rules: [{ ...rule, id: added.ok.rule.id }] }))
    expect(turn!.text).toContain('"preorders"')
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

  /** Ends the task's turns as a crash or a cancel before the start leaves them; nothing here runs a container. */
  const stop = (chatId: string, how: 'failed' | 'cancelled') => runInDurableObject(brandAgent(env), (_i, s) => {
    const at = Date.now()
    if (how === 'failed') s.storage.sql.exec("UPDATE turns SET state = 'ended', outcome = 'failed', failure = 'sdk_error', cancel_why = NULL, ended_at_ms = ? WHERE chat_id = ?", at, chatId)
    else s.storage.sql.exec("UPDATE turns SET state = 'cancelled', outcome = NULL, failure = NULL, cancel_why = 'pool_full', ended_at_ms = ? WHERE chat_id = ?", at, chatId)
    s.storage.sql.exec("UPDATE runs SET state = 'ended', ended_at_ms = ? WHERE chat_id = ?", at, chatId)
    s.storage.sql.exec('UPDATE chat_state SET live_run_id = NULL WHERE chat_id = ?', chatId)
  })

  it("a turn that ends in the fix's task may close the fix: its settle is due in the same step (failure 7)", async () => {
    const taskId = (await click(alice)).body.taskId!
    const due = await runInDurableObject(brandAgent(env), async (i, s) => {
      const turnId = s.storage.sql.exec<{ turn_id: string }>('SELECT turn_id FROM turns WHERE chat_id = ?', taskId).one().turn_id
      expect(await i.stop(turnId, { kind: 'person', memberId: alice })).toEqual({ ok: true })
      return s.storage.sql.exec<{ id: string; payload_json: string }>("SELECT id, payload_json FROM due_tasks WHERE id = ?", `fix-settle:${taskId}`).toArray().map(r => ({ id: r.id, payload: JSON.parse(r.payload_json) as unknown }))
    })
    expect(due).toEqual([{ id: `fix-settle:${taskId}`, payload: { finished: false, endedAtMs: expect.any(Number) } }])
  })

  it.each(['failed', 'cancelled'] as const)("the starter's click on their own fix whose turn %s sends the instruction again in the same task, once for a double click (failure 6)", async how => {
    const taskId = (await click(alice)).body.taskId!
    await stop(taskId, how)
    const later = Date.now() + STARTING_MS
    const both = await Promise.all([click(alice, { nowMs: later }), click(alice, { nowMs: later + 1 })])
    for (const r of both) expect(r).toMatchObject({ status: 200, body: { taskId } })
    const turns = await turnsOf(taskId)
    expect(turns.map(t => [t.source, t.text])).toEqual([['fix', fixText('late-orders', { stopped: false, rules: [] })], ['fix', fixText('late-orders', { stopped: false, rules: [] })]])
    expect(await fixes()).toEqual([{ started_by: alice, chat_id: taskId }])
  })

  it('a click while it works or waits only opens the task (failure 6)', async () => {
    const taskId = (await click(alice)).body.taskId!
    await stop(taskId, 'failed')
    const later = Date.now() + STARTING_MS
    await runInDurableObject(brandAgent(env), (_i, s) => { s.storage.sql.exec("UPDATE runs SET state = 'live' WHERE chat_id = ?", taskId) })
    expect(await click(alice, { nowMs: later })).toMatchObject({ status: 200, body: { taskId } })
    await stop(taskId, 'failed')
    await db.prepare("INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms) VALUES (?, ?, 't', ?, ?, 'owner', 'Which?', '[]', 'open', 1, 9e15)")
      .bind(`q_${String(++u).padStart(22, '0')}`, taskId, `tu_${u}`, alice).run()
    expect(await click(alice, { nowMs: later })).toMatchObject({ status: 200, body: { taskId } })
    expect(await turnsOf(taskId)).toHaveLength(1)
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
