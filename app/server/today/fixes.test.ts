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
//  9. "who it waits on" names someone who can't answer it, or is said of a fix that isn't waiting;
//  10. a card only its fix kept on Today is lost once it's set aside: not handled, no way back; or it stays past its day,
//     comes back with its closed fix, or shows beside the card of its kind the newest check found;
//  11. a problem a check found again after its fix closed or answered stays off To do, or loses its button; or one the
//     check was reading before then, or one started from yesterday's card, comes back;
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TodayItem } from '../../shared/contract/today.ts'
import { settleFix } from './fix-close.ts'
import { STARTING_MS, fixState } from './fixes.ts'
import { itemUpsert } from './result.ts'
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
const card = (chatId: string, state: string, o: { report?: string | null; final?: number | null; expires?: number; admins?: true } = {}) => db.prepare(
  `INSERT INTO outbox_actions (id, approver_kind, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation, policy_rev, scope_json, scope_key,
     args_json, payload_hash, records, units, card_json, report, final_at_ms, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES ('ac_fix', ?, 1, ?, 'ask', 'chat', 'tool', ?, ?, ?, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', 'h', 1, 1, '{}', ?, ?, ?, 1, 1)`,
).bind(o.admins ? 'admins' : 'person', state, ANA, ANA, chatId, o.report ?? null, o.final ?? null, o.expires ?? 9e15).run()
const question = (chatId: string, expires = 9e15) => db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms)
  VALUES (?, ?, 't', 'tu_fix', ?, 'owner', 'Which?', '[]', 'open', 1, ?)`).bind(`q_${'f'.repeat(22)}`, chatId, ANA, expires).run()
const LATER = NOW + STARTING_MS
const open = () => db.prepare('SELECT COUNT(*) AS n FROM today_fixes WHERE closed_at_ms IS NULL').first<number>('n')

it('keeps the records its card named, whatever a later check of the day makes of the card', async () => {
  const records = (names: string[]) => db.prepare("UPDATE today_items SET item_json = json_set(item_json, '$.sources', json(?))").bind(JSON.stringify(names.map(n => ({ n, text: '' })))).run()
  await records(['#1001', '#1002'])
  await start(ANA)
  await records(['#1003'])
  expect(await db.prepare('SELECT records_json FROM today_fixes').first('records_json')).toBe('["#1001","#1002"]')
})

describe('the state (failures 1, 2 and 4)', () => {
  it('reads each fact alone: what waits for a person first, then work, else stopped', () => {
    const f = { gone: 0, waits_for: null, moving: 0, started_at_ms: 0, answered_at_ms: null, again: 0 }
    expect(fixState(f, false, STARTING_MS)).toBe('stopped')
    expect(fixState(f, false, STARTING_MS - 1)).toBe('working')
    expect(fixState(f, true, STARTING_MS)).toBe('working')
    expect(fixState({ ...f, moving: 1 }, false, STARTING_MS)).toBe('working')
    expect(fixState({ ...f, waits_for: 'admin' as const }, true, STARTING_MS)).toBe('waiting')
    expect(fixState({ ...f, gone: 1, waits_for: 'starter' as const, moving: 1 }, true, 0)).toBe('stopped')
    // Answered: at once, over by nothing but a person or the agent at it again, and still so once its task is gone.
    const answered = { ...f, answered_at_ms: 1 }
    expect([fixState(answered, false, 1), fixState({ ...answered, gone: 1 }, false, 1), fixState(answered, true, 1), fixState({ ...answered, waits_for: 'starter' as const }, false, 1)])
      .toEqual(['answered', 'answered', 'working', 'waiting'])
    // Found again since: only an answer, whatever goes on in its task.
    expect(fixState({ ...answered, again: 1, waits_for: 'starter' as const }, true, 1)).toBe('answered')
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

describe('who a waiting fix waits on (failure 9)', () => {
  const role = (id: string, as: 'admin' | 'member') => db.prepare('UPDATE members SET role = ? WHERE id = ?').bind(as, id).run()
  const fixOf = async (viewer: string, nowMs = LATER) => (await today.read(nowMs, false, viewer)).fixes![ITEM]!

  it.each([
    ['their own card', 'waiting', false, 'member', 'starter'],
    ['their own unclear send', 'needs_check', false, 'member', 'starter'],
    ["an admins' card, from a Member", 'waiting', true, 'member', 'admin'],
    ["an unclear send of an admins' card, from a Member", 'needs_check', true, 'member', 'admin'],
    ["an admins' card, from an Admin", 'waiting', true, 'admin', 'starter'],
  ] as const)('%s', async (_what, state, admins, as, expected) => {
    await role(ANA, as)
    const fix = await start(ANA)
    await card(fix.chatId, state, admins ? { admins } : {})
    // The same for a teammate, who sees nothing else of the task.
    expect(await fixOf(BO)).toEqual({ state: 'waiting', waitingFor: expected, by: ANA, startedAt: { iso: new Date(NOW).toISOString(), ms: NOW }, taskId: null, result: expect.anything() })
    expect((await fixOf(ANA)).waitingFor).toBe(expected)
    await role(ANA, 'member')
  })

  it('on both: the starter, who can act now; once their question expires, the admin', async () => {
    const fix = await start(ANA)
    await card(fix.chatId, 'waiting', { admins: true })
    await question(fix.chatId, LATER + 1)
    expect((await fixOf(BO)).waitingFor).toBe('starter')
    expect((await fixOf(BO, LATER + 1)).waitingFor).toBe('admin')
  })

  it('a fix at work or stopped names nobody', async () => {
    await start(ANA)
    expect(await fixOf(ANA, NOW)).not.toHaveProperty('waitingFor')
    expect(await fixOf(ANA)).not.toHaveProperty('waitingFor')
  })
})

describe('a card only its fix kept on Today (failure 10)', () => {
  const DAY_MS = 86_400_000
  const NEXT = NOW + DAY_MS
  const ids = (answer: Awaited<ReturnType<typeof today.read>>) => ({ items: answer.items.filter(i => !i.id.startsWith('p_check_')).map(i => i.id), handled: answer.handled.map(h => h.item.id), previous: answer.previous.map(p => p.id) })
  /** The next day's check, which finds nothing (or the same kind again, under a new card). */
  const nextDay = async (found: string | null) => {
    const slot = await addSlot({ claimed: NEXT - 1000, kind: 'manual', state: 'ended', ended: NEXT - 500, text: 'found', localDate: '2026-06-02' })
    if (found === null) return
    await db.prepare(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms)
      SELECT ?, key, '2026-06-02', ?, ?, ?, json_set(item_json, '$.id', ?), ? FROM today_items WHERE id = ?`).bind(found, slot.key, NEXT, slot.runId, found, NEXT, ITEM).run()
  }

  it("set aside, it's handled that day; an Undo lists it with no fix, and it can be started again", async () => {
    await start(ANA)
    await nextDay(null)
    expect(ids(await today.read(NEXT, false, ANA))).toEqual({ items: [ITEM], handled: [], previous: [] })
    expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO, NEXT))).toHaveProperty('ok')
    expect(ids(await today.read(NEXT + 1, false, ANA))).toEqual({ items: [], handled: [ITEM], previous: [] })

    expect(await today.setAside({ id: ITEM, reason: null, ifRev: 1 }, at(BO, NEXT + 2))).toHaveProperty('ok')
    const back = await today.read(NEXT + 3, false, ANA)
    expect(ids(back)).toEqual({ items: [ITEM], handled: [], previous: [] })
    expect(back.fixes).toEqual({})
    expect(await open()).toBe(0)

    expect((await start(BO, NEXT + 4)).startedBy).toBe(BO)
    const again = await today.read(NEXT + 5, false, ANA)
    expect(ids(again)).toEqual({ items: [ITEM], handled: [], previous: [] })
    expect(again.fixes![ITEM]).toMatchObject({ by: BO })
  })

  it.each([['set aside', 1], ['brought back', 2]])('%s, it is gone the next day', async (_what, writes) => {
    await start(ANA)
    await nextDay(null)
    await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO, NEXT))
    if (writes === 2) await today.setAside({ id: ITEM, reason: null, ifRev: 1 }, at(BO, NEXT + 1))
    expect(ids(await today.read(NEXT + DAY_MS, false, ANA))).toEqual({ items: [], handled: [], previous: [] })
  })

  it("a kind today's check found has that card alone, before and after its own set-aside and Undo", async () => {
    const found = `p_${'c'.repeat(22)}`
    await start(ANA)
    await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO, NEXT))
    await nextDay(found)
    expect(ids(await today.read(NEXT + 1, false, ANA))).toEqual({ items: [found], handled: [], previous: [] })
    await today.setAside({ id: found, reason: 'done', ifRev: 0 }, at(BO, NEXT + 2))
    expect(ids(await today.read(NEXT + 3, false, ANA))).toEqual({ items: [], handled: [found], previous: [] })
    await today.setAside({ id: found, reason: null, ifRev: 1 }, at(BO, NEXT + 4))
    expect(ids(await today.read(NEXT + 5, false, ANA))).toEqual({ items: [found], handled: [], previous: [] })
  })

  it("beside a check that failed, it's today's to handle and bring back, not yesterday's", async () => {
    const THIRD = NEXT + DAY_MS
    await start(ANA)
    await nextDay(null)
    await addSlot({ claimed: THIRD - 1000, kind: 'manual', state: 'ended', failure: 'sdk_error', ended: THIRD - 500, localDate: '2026-06-03' })
    await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO, THIRD))
    expect(ids(await today.read(THIRD + 1, false, ANA))).toEqual({ items: [], handled: [ITEM], previous: [] })
    await today.setAside({ id: ITEM, reason: null, ifRev: 1 }, at(BO, THIRD + 2))
    expect(ids(await today.read(THIRD + 3, false, ANA))).toEqual({ items: [ITEM], handled: [], previous: [] })
  })
})

describe('found again (failure 11)', () => {
  const DAY_MS = 86_400_000
  const NEXT = NOW + DAY_MS
  const TODAYS = `p_${'d'.repeat(22)}`
  /** A check of the first day, or of the next one with a card of its own, that began at `claimed`, was saved a minute later and found the kind. */
  const check = async (claimed: number, id = ITEM) => {
    const slot = await addSlot({ claimed, kind: 'manual', state: 'ended', ended: claimed + 60_000, text: 'found', localDate: id === ITEM ? '2026-06-01' : '2026-06-02' })
    const item = JSON.parse((await db.prepare('SELECT item_json FROM today_items WHERE id = ?').bind(ITEM).first<string>('item_json'))!) as TodayItem
    await itemUpsert(db, { slot_key: slot.key, local_date: id === ITEM ? '2026-06-01' : '2026-06-02', claimed_at_ms: claimed }, slot.runId, { ...item, id }, claimed + 60_000).run()
  }
  /** The fix's end: its change went out and it closed, or its agent answered with nothing proposed. */
  const end = async (chatId: string, how: 'closed' | 'answered', atMs: number) => {
    if (how === 'closed') await card(chatId, 'sent', { report: 'tool', final: atMs })
    expect(await settleFix(db, chatId, { finished: true, endedAtMs: atMs }, { busyChats: async () => [] }, atMs)).toBe(true)
  }
  /** What Today has of the kind: its card, the state of the fix on it, and the card its closed fix covers. */
  const seen = async (nowMs: number) => {
    const t = await today.read(nowMs, false, ANA)
    return { cards: t.items.filter(i => !i.id.startsWith('p_check_')).map(i => [i.id, t.fixes![i.id]?.state]), closed: t.fixed!.map(f => f.cardId) }
  }

  it.each([['closed', undefined, [ITEM], [null]], ['answered', 'answered', [], []]] as const)('a fix that %s holds its card until a check that began after it finds the problem again', async (how, state, covers, after) => {
    const { chatId } = await start(ANA)
    await end(chatId, how, LATER)
    expect(await seen(LATER)).toEqual({ cards: [[ITEM, state]], closed: covers })
    // Already reading then, saved since: what it saw is from before.
    await check(LATER - 1)
    expect(await seen(LATER + 60_000)).toEqual({ cards: [[ITEM, state]], closed: covers })
    await check(LATER + 1)
    expect(await seen(LATER + 120_000)).toEqual({ cards: [[ITEM, undefined]], closed: after })
    // And its button starts a new fix, for whoever had the last one too.
    const again = await start(ANA, LATER + 120_000)
    expect(again.chatId).not.toBe(chatId)
    expect(await start(ANA, LATER + 120_001)).toMatchObject({ chatId: again.chatId })
    expect(await seen(LATER + 120_002)).toEqual({ cards: [[ITEM, 'working']], closed: after })
  })

  it.each([['closed', undefined, [TODAYS], [null]], ['answered', 'answered', [], []]] as const)("yesterday's fix that %s today leaves today's card of its kind handled, until it is found again", async (how, state, covers, after) => {
    const { chatId } = await start(ANA)
    await check(NEXT, TODAYS)
    await end(chatId, how, NEXT + 120_000)
    expect(await seen(NEXT + 120_000)).toEqual({ cards: [[TODAYS, state]], closed: covers })
    await check(NEXT + 180_000, TODAYS)
    expect(await seen(NEXT + 300_000)).toEqual({ cards: [[TODAYS, undefined]], closed: after })
  })

  it("answered yesterday: tomorrow's card has its button, and a day whose check couldn't read the area has no card", async () => {
    await end((await start(ANA)).chatId, 'answered', LATER)
    await addSlot({ claimed: NEXT - 60_000, kind: 'manual', state: 'ended', failure: 'incomplete', ended: NEXT - 30_000, localDate: '2026-06-02' })
    expect((await seen(NEXT)).cards).toEqual([])
    await check(NEXT, TODAYS)
    expect((await seen(NEXT + 60_000)).cards).toEqual([[TODAYS, undefined]])
    expect((await today.startFix(TODAYS, at(BO, NEXT + 60_000)))).toMatchObject({ fix: { startedBy: BO, send: true } })
  })

  it.each([
    ['the agent is at it', async () => { busyChats = async ids => ids }],
    ['it asks something', question],
    ['it has answered', (chat: string) => settleFix(db, chat, { finished: true, endedAtMs: LATER + 90_000 }, { busyChats: async () => [] }, LATER + 90_000)],
    ['it has failed', (chat: string) => settleFix(db, chat, { finished: false, endedAtMs: LATER + 90_000 }, { busyChats: async () => [] }, LATER + 90_000)],
  ])('found again after the answer, then the person asks more in the old task and %s: the card keeps its button, and it starts a new fix', async (_what, asks) => {
    const { chatId } = await start(ANA)
    await end(chatId, 'answered', LATER)
    await check(LATER + 1)
    await asks(chatId)
    expect((await seen(LATER + 120_000)).cards).toEqual([[ITEM, undefined]])
    const next = await today.startFix(ITEM, at(BO, LATER + 120_000))
    expect(next).toMatchObject({ fix: { startedBy: BO, send: true } })
    expect(await open()).toBe(1)
  })

  it('answered, and the person goes on in the task: the change it then proposes is on the card again', async () => {
    const { chatId } = await start(ANA)
    await end(chatId, 'answered', LATER)
    await check(LATER + 1)
    await card(chatId, 'waiting')
    expect((await seen(LATER + 120_000)).cards).toEqual([[ITEM, 'waiting']])
    expect(await today.startFix(ITEM, at(BO, LATER + 120_000))).toMatchObject({ taken: { by: ANA, state: 'waiting' } })
  })

  it("beside a check that failed, a card its fix closed today isn't among yesterday's still open", async () => {
    const { chatId } = await start(ANA)
    await addSlot({ claimed: NEXT, kind: 'manual', state: 'ended', failure: 'sdk_error', ended: NEXT + 1, localDate: '2026-06-02' })
    await end(chatId, 'closed', NEXT + 2)
    expect((await today.read(NEXT + 3, false, ANA)).previous).toEqual([])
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

  it("a set-aside withdraws the closed fix's waiting card, so it can't be approved after a new fix starts; a stale one and an approved card stay", async () => {
    const { chatId } = await start(ANA)
    await card(chatId, 'waiting')
    const action = () => db.prepare('SELECT state, rev, lapsed_reason, final_at_ms, report FROM outbox_actions').first()
    await today.setAside({ id: ITEM, reason: 'done', ifRev: 7 }, at(BO))
    expect(await action()).toMatchObject({ state: 'waiting', rev: 1 })
    expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 0 }, at(BO, LATER))).toHaveProperty('ok')
    expect(await action()).toEqual({ state: 'withdrawn', rev: 2, lapsed_reason: 'set_aside', final_at_ms: LATER, report: 'none' })
    expect(await db.prepare("SELECT actor_id, args_json FROM audit_log WHERE action = 'action.withdrawn' AND target_id = 'ac_fix' ORDER BY id DESC").first()).toEqual({ actor_id: BO, args_json: JSON.stringify({ actionId: 'ac_fix', by: 'member' }) })
    // An Undo and a new fix: only what that fix proposes waits, and a card someone approved keeps its course.
    expect(await today.setAside({ id: ITEM, reason: null, ifRev: 1 }, at(BO, LATER))).toHaveProperty('ok')
    const again = await start(BO, LATER)
    expect(again.chatId).not.toBe(chatId)
    await db.prepare('DELETE FROM outbox_actions').run()
    await card(again.chatId, 'approved')
    expect(await today.setAside({ id: ITEM, reason: 'done', ifRev: 2 }, at(BO, LATER + 1))).toHaveProperty('ok')
    expect(await action()).toMatchObject({ state: 'approved', rev: 1 })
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
