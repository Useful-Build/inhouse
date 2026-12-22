// What a fix's state is read from, case by case, and what closes it. The orders of starts and stops are the property
// test's (fixes.property.test.ts). Ways it can fail, written first:
//  1. a state is read wrong: an unclear send or an action on its way reads as stopped (someone takes over a live fix), or
//     an old, told action reads as working for good (nobody ever can);
//  2. a fix just claimed, its first turn not out yet, is taken over by the next click;
//  3. a set-aside refused as stale closes the fix all the same, or an Undo does;
//  4. an open fix with nobody to say what its task is doing reads as something instead of failing;
//  5. the starter left the team and the fix stays theirs;
//  6. the starter's click on their own stopped fix sends nothing, or two clicks send two turns, or a click on one that's
//     at work or waiting sends one;
//  7. one fix nobody can read (no answer from the BrandAgent, its item gone) takes all of Today down;
//  8. a fix that began to wait between the read and the write is closed or started again all the same.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { STARTING_MS, fixState } from './fixes.ts'
import { todayStore } from './store.ts'
import { addSlot } from './test-kit.ts'

const db = env.DB
const ANA = 'm_fixes_ana'
const BO = 'm_fixes_bo'
const NOW = Date.parse('2026-06-01T15:00:00Z')
const ITEM = `p_${'a'.repeat(22)}`
/** What the BrandAgent answers in a test: nothing at work, unless a test says otherwise. */
let busyChats = async (_ids: string[]): Promise<string[]> => []
const today = todayStore({ db, tasks: { busyChats: ids => busyChats(ids) } })
const at = (actorId: string, nowMs = NOW) => ({ actorId, requestId: 'req_fixes', nowMs })

beforeEach(async () => {
  busyChats = async () => []
  await db.batch(['today_fixes', 'today_aside', 'today_items', 'tool_calls', 'routine_slots', 'outbox_actions', 'questions', 'activity_lines'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.batch([ANA, BO].map(id => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, 1) ON CONFLICT (id) DO UPDATE SET status = 'active'").bind(id, id)))
  const slot = await addSlot({ claimed: NOW - 1000, kind: 'manual', state: 'ended', ended: NOW - 500, text: 'found' })
  const item = { id: ITEM, key: 'late-orders', sev: '#b23c22', area: 'Orders', title: 'Late', sub: '', cost: null, costNote: '', next: 'Next', found: [], sources: [], since: null, foundAt: { iso: new Date(NOW).toISOString(), ms: NOW }, routineRun: slot.runId }
  await db.prepare("INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms) VALUES (?, 'late-orders', '2026-06-01', ?, ?, ?, ?, ?)")
    .bind(ITEM, slot.key, NOW, slot.runId, JSON.stringify(item), NOW).run()
})

const start = async (who: string, nowMs = NOW) => {
  const r = await today.startFix(ITEM, at(who, nowMs))
  if (!('fix' in r)) throw new Error(`not started: ${JSON.stringify(r)}`)
  return r.fix
}
const stateAt = async (nowMs = NOW + STARTING_MS) => (await today.read(nowMs, false, ANA)).fixes![ITEM]?.state
const card = (chatId: string, state: string, o: { report?: string | null; final?: number | null; expires?: number } = {}) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
     args_json, payload_hash, records, units, card_json, report, final_at_ms, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES ('ac_fix', 1, ?, 'ask', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', ?, ?, ?, 1, 1)`,
).bind(state, ANA, ANA, chatId, o.report ?? null, o.final ?? null, o.expires ?? 9e15).run()
const question = (chatId: string, expires = 9e15) => db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
  VALUES (?, ?, 't', 'tu_fix', ?, 'owner', 'Which?', '[]', 'open', 1, ?)`).bind(`q_${'f'.repeat(22)}`, chatId, ANA, expires).run()
const LATER = NOW + STARTING_MS
const open = () => db.prepare('SELECT COUNT(*) AS n FROM today_fixes WHERE closed_at_ms IS NULL').first<number>('n')

describe('the state (failures 1, 2 and 4)', () => {
  it('reads each fact alone: what waits for a person first, then work, else stopped', () => {
    const f = { gone: 0, asking: 0, moving: 0, started_at_ms: 0 }
    expect(fixState(f, false, STARTING_MS)).toBe('stopped')
    expect(fixState(f, false, STARTING_MS - 1)).toBe('working')
    expect(fixState(f, true, STARTING_MS)).toBe('working')
    expect(fixState({ ...f, moving: 1 }, false, STARTING_MS)).toBe('working')
    expect(fixState({ ...f, asking: 1 }, true, STARTING_MS)).toBe('waiting')
    expect(fixState({ ...f, gone: 1, asking: 1, moving: 1 }, true, 0)).toBe('stopped')
  })

  it.each([
    ['waiting', null, 'waiting'], ['needs_check', null, 'waiting'], ['approved', null, 'working'], ['sending', null, 'working'],
    // Done but the agent hasn't been told: it goes on in a moment. Told, or nobody to tell: nothing more comes.
    ['sent', null, 'working'], ['denied', 'later', 'working'], ['sent', 'tool', 'stopped'], ['failed', 'resume', 'stopped'], ['withdrawn', 'none', 'stopped'],
  ])('an action that is %s (report %s) reads as %s', async (state, report, expected) => {
    const fix = await start(ANA)
    const final = ['sent', 'denied', 'failed', 'withdrawn'].includes(state) ? NOW : null
    await card(fix.chatId, state, { report, final })
    expect(await stateAt()).toBe(expected)
  })

  it.each([
    ['card', (chat: string, expires: number) => card(chat, 'waiting', { expires })],
    ['question', question],
  ])('a %s waits only until it expires, swept or not; then someone else may take the fix over', async (_what, ask) => {
    await ask((await start(ANA)).chatId, LATER + 1)
    expect(await stateAt(LATER)).toBe('waiting')
    expect(await today.startFix(ITEM, at(BO, LATER))).toMatchObject({ taken: { state: 'waiting', by: ANA } })
    expect(await stateAt(LATER + 1)).toBe('stopped')
    expect((await start(BO, LATER + 1)).startedBy).toBe(BO)
  })

  it('an unclear send waits for a person whatever its expiry', async () => {
    await card((await start(ANA)).chatId, 'needs_check', { expires: 1 })
    expect(await stateAt()).toBe('waiting')
  })

  it('a fix just claimed is at work, so the next person is told who is on it; later, with no turn, they take it over', async () => {
    const first = await start(ANA)
    expect(await today.startFix(ITEM, at(BO, NOW + STARTING_MS - 1))).toMatchObject({ taken: { state: 'working', by: ANA, taskId: null } })
    const second = await start(BO, NOW + STARTING_MS)
    expect(second.chatId).not.toBe(first.chatId)
    expect(await db.prepare('SELECT outcome, closed_at_ms FROM today_fixes WHERE chat_id = ?').bind(first.chatId).first()).toEqual({ outcome: 'replaced', closed_at_ms: NOW + STARTING_MS })
    expect(await db.prepare('SELECT owner_id, title FROM chats WHERE id = ?').bind(second.chatId).first()).toEqual({ owner_id: BO, title: 'Fix: Unshipped orders' })
  })

  it('an open fix and no BrandAgent to ask throws', async () => {
    await start(ANA)
    await expect(todayStore({ db }).read(NOW)).rejects.toThrow(/no BrandAgent/)
  })
})

describe('started again (failures 6 and 8)', () => {
  it("the starter's own stopped fix goes on in its task under a new key, the same one for two clicks", async () => {
    const first = await start(ANA)
    expect(first.send).toBe(true)
    const [a, b] = await Promise.all([start(ANA, LATER), start(ANA, LATER + 1)])
    expect(a).toEqual({ ...first, turnKey: a.turnKey })
    expect(b).toEqual(a)
    expect(a.turnKey).not.toBe(first.turnKey)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM today_fixes').first('n')).toBe(1)
    // At work from that moment, so nobody takes it over before its turn is out.
    expect(await today.startFix(ITEM, at(BO, LATER + 2))).toMatchObject({ taken: { state: 'working', by: ANA } })
  })

  it('a click while it works or waits only opens it', async () => {
    const first = await start(ANA)
    busyChats = async ids => ids
    expect(await start(ANA, LATER)).toEqual({ ...first, send: false })
    busyChats = async () => []
    await question(first.chatId)
    expect(await start(ANA, LATER)).toEqual({ ...first, send: false })
    expect(await start(ANA, NOW + 1)).toEqual({ ...first, send: false })
  })

  it.each([
    ['a question opens', question, 'waiting'],
    ['a change is approved', (chat: string) => card(chat, 'approved'), 'working'],
  ])('%s between the read and the write: the fix stays, for its starter and for anyone else', async (_what, begins, state) => {
    const first = await start(ANA)
    let began = false
    // The answer is asked for after D1 was read, so what happens here is what the read missed.
    busyChats = async () => { if (!began) { began = true; await begins(first.chatId) } return [] }
    expect(await today.startFix(ITEM, at(BO, LATER))).toMatchObject({ taken: { state, by: ANA, taskId: null } })
    expect(await db.prepare('SELECT chat_id, started_at_ms, closed_at_ms FROM today_fixes').all().then(r => r.results)).toEqual([{ chat_id: first.chatId, started_at_ms: NOW, closed_at_ms: null }])
    await db.batch([db.prepare('DELETE FROM questions'), db.prepare('DELETE FROM outbox_actions')])
    began = false
    expect(await start(ANA, LATER)).toEqual({ ...first, send: false })
  })

  it('two people on one stopped fix: one of them has it', async () => {
    await start(ANA)
    const r = await Promise.all([today.startFix(ITEM, at(ANA, LATER)), today.startFix(ITEM, at(BO, LATER))])
    expect(r.filter(x => 'fix' in x)).toHaveLength(1)
    expect(r.filter(x => 'taken' in x)).toHaveLength(1)
    expect(await open()).toBe(1)
  })
})

describe('a fix nobody can read (failure 7)', () => {
  it('no answer from the BrandAgent: Today opens and the fix reads as at work; a click still fails', async () => {
    await start(ANA)
    busyChats = async () => { throw new Error('the object was reset') }
    expect(await stateAt()).toBe('working')
    await expect(today.startFix(ITEM, at(BO, LATER))).rejects.toThrow('the object was reset')
    expect(await open()).toBe(1)
  })

  it('its item gone: that fix is left out and the rest of Today opens', async () => {
    await start(ANA)
    await db.prepare("UPDATE today_fixes SET item_id = 'p_gone', kind = 'oversold'").run()
    const answer = await today.read(LATER, false, ANA)
    expect(answer.fixes).toEqual({})
    expect(answer.items.map(i => i.id)).toContain(ITEM)
  })
})

describe('closing and leaving (failures 3 and 5)', () => {
  it('a set-aside closes the fix; a stale one and an Undo change nothing', async () => {
    await start(ANA)
    expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 7 }, at(BO))).not.toHaveProperty('ok')
    expect(await open()).toBe(1)
    expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO))).toHaveProperty('ok')
    expect(await db.prepare('SELECT outcome FROM today_fixes').first('outcome')).toBe('set_aside')
    // Started again, the card is back whatever its record says; an Undo of that record leaves the new fix alone.
    await start(BO)
    expect((await today.read(NOW)).items.map(i => i.id)).toContain(ITEM)
    expect(await today.setAside({ id: ITEM, reason: null, ifRev: 1 }, at(BO))).toHaveProperty('ok')
    expect(await open()).toBe(1)
  })

  it('the starter removed from the team: stopped, and anyone may start it again', async () => {
    await start(ANA)
    await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(ANA).run()
    expect((await today.read(NOW, false, BO)).fixes![ITEM]).toMatchObject({ state: 'stopped', taskId: null })
    expect((await start(BO)).startedBy).toBe(BO)
  })

  it("an id no item has, and an item of a kind this build doesn't know, start nothing", async () => {
    expect(await today.startFix(`p_${'b'.repeat(22)}`, at(ANA))).toEqual({ refused: 'not_found' })
    await db.prepare("UPDATE today_items SET key = 'a-newer-kind'").run()
    expect(await today.startFix(ITEM, at(ANA))).toEqual({ refused: 'not_found' })
    expect(await open()).toBe(0)
  })
})
