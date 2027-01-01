// Route 42 on the real migrations, numbers from a literal fixture (expected values written out by hand). Ways it can fail:
//  1. totals, counts or rows built from unsettled turns, or a refused turn counted;
//  2. money rounded wrongly (micro-USD to cents), a day taken in UTC rather than the brand's zone;
//  3. `capReached` taken from a stored mark instead of the cap as it is now (a raised cap must clear);
//  4. a bad, future or extra query parameter reaching the store;
//  5. a routine's turns (chats `m_system` owns) counted as questions or a person's row, left out of Jobs run and the Job
//     breakdown, or the split not adding up (spend by person + spend by job = total, spend by model = total);
//  6. a routine run counted per turn (a run that parks on a question and resumes adds a second turn in the same chat), or
//     routine chats left out of `conversations` (the page's cost per conversation is total / conversations, and the total
//     holds the routines' spend).
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { UsageDataSchema } from '../../shared/contract/usage.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import { getUsage, toUsageData } from './api.ts'
import { createUsageLedger } from './ledger.ts'
import { insertRoutine, insertSlot, routine } from '../routines/test-kit.ts'
import { db, resetUsage, setSetting, turnIn } from './test-fixtures.ts'

const stores = openStores(env)
const ledger = createUsageLedger({ db })
const NOW = Date.UTC(2026, 10, 15, 12, 0)
const settle = async (t: string, o: Parameters<typeof turnIn>[1], micro: number) => {
  await ledger.reserve(turnIn(t, o))
  await ledger.settle(t, micro, NOW)
}
const sum = (rows: { spent: { minor: number } }[]) => rows.reduce((n, r) => n + r.spent.minor, 0)

const read = async (query = '') => {
  const res = await getUsage(ctx(stores, personPrincipal('m_u_ada', 'member'), { path: `/api/usage${query}`, nowMs: NOW }).c)
  return { status: res.status, body: (await res.json()) as unknown }
}
const usage = async (query = '') => {
  const r = await read(query)
  expect(r.status).toBe(200)
  return UsageDataSchema.parse(r.body)
}
const usd = (minor: number) => ({ minor, currency: 'USD' })

beforeAll(async () => {
  await resetUsage('$10')
  await setSetting('s:alert', '50%')
  for (const [id, name] of [['m_u_ada', 'Ada Example'], ['m_u_ben', 'Ben Example']]) {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'member', 'active', ?, ?, 1)")
      .bind(id, name, `${id}@example.com`).run()
  }
  // Nov 1, 00:30 GMT: day 1 in London.
  // On the model id Fast ran on before: its own row.
  await settle('t1', { memberId: 'm_u_ada', chatId: 'c1', nowMs: Date.UTC(2026, 10, 1, 0, 30), model: 'claude-sonnet-5-5' }, 1_234_567)
  await settle('t2', { memberId: 'm_u_ada', chatId: 'c1', nowMs: NOW }, 500_000)
  await settle('t3', { memberId: 'm_u_ben', chatId: 'c2', nowMs: NOW, model: 'claude-haiku-5-5' }, 3_000_000)
  // Held, not settled: not in any number.
  await ledger.reserve(turnIn('t4', { memberId: 'm_u_ben', chatId: 'c9', nowMs: NOW }))
  // Cancelled before any call: a settled turn of $0.
  await ledger.reserve(turnIn('t5', { memberId: 'm_u_ben', chatId: 'c3', nowMs: NOW }))
  await ledger.release('t5', NOW)
  // October has a ledger row.
  await settle('t_oct', { memberId: 'm_u_ada', chatId: 'c0', nowMs: Date.UTC(2026, 9, 20, 12) }, 2_000_000)
})

describe('route 42', () => {
  it('this month from settled turns, in cents, by day in the brand\'s zone (failures 1, 2)', async () => {
    const u = await usage()
    expect(u).toMatchObject({
      month: 'November', monthKey: '2026-11', cap: usd(1000), alertAt: 50, total: usd(473), conversations: 3, questionsAsked: 4, jobsRun: 0,
      capReached: false, months: ['2026-11', '2026-10'],
    })
    expect(u.daily).toEqual([usd(123), ...Array.from({ length: 13 }, () => usd(0)), usd(350)])
    expect(u.breakdown.person).toEqual([
      { name: 'Ben Example', sub: '2 questions', spent: usd(300), conversations: 2 },
      { name: 'Ada Example', sub: '2 questions', spent: usd(173), conversations: 1 },
    ])
    expect(u.breakdown.model).toEqual([
      { name: 'Haiku 5.5', sub: '1 question', spent: usd(300), conversations: 1 },
      { name: 'Sonnet 5.5', sub: '1 question', spent: usd(123), conversations: 1 },
      { name: 'Sonnet 5.6', sub: '2 questions', spent: usd(50), conversations: 2 },
    ])
    expect(u.breakdown.job).toEqual([])
    expect(u.breakdown.tool).toEqual([])
  })

  it("an image model's spend is a row under its own name", () => {
    const row = (key: string) => ({ key, name: null, micro: 30_000, conversations: 1, questions: 2 })
    const view = { month: '2026-11', current: true, capMicro: 0, alertPct: 80, spentMicro: 90_000, conversations: 1, questions: 2, jobsRun: 0, dailyMicro: [], people: [], jobs: [], months: ['2026-11'], alertsChannel: false }
    expect(toUsageData({ ...view, models: ['meta/muse-image-2.0', 'google/nano-banana-3', 'someone/else'].map(row) }).breakdown.model).toEqual([
      { name: 'Muse Image 2.0', sub: '2 questions', spent: usd(3), conversations: 1 }, { name: 'Nano Banana 3', sub: '2 questions', spent: usd(3), conversations: 1 },
      { name: 'someone/else', sub: '2 questions', spent: usd(3), conversations: 1 },
    ])
  })

  it('`capReached` follows the cap as it is now: lowered, it is reached; raised, it clears (failure 3)', async () => {
    await setSetting('s:cap', '$4')
    expect(await usage()).toMatchObject({ cap: usd(400), capReached: true })
    await setSetting('s:cap', '$100')
    expect(await usage()).toMatchObject({ cap: usd(10000), capReached: false })
    await setSetting('s:cap', null)
    expect(await usage()).toMatchObject({ cap: usd(0), capReached: true })
    await setSetting('s:cap', '$10')
  })

  it('says whether an alerts channel is set, so the page only promises a post there when one is', async () => {
    expect((await usage()).alertsChannel).toBe(false)
    await db.prepare("INSERT INTO notify_channels (channel_id, name, alerts, added_by, added_at_ms) VALUES ('C0USAGE001', 'usage-alerts', 1, 'm_system', 1)").run()
    expect((await usage()).alertsChannel).toBe(true)
    await db.prepare("UPDATE notify_channels SET removed_at_ms = 2 WHERE channel_id = 'C0USAGE001'").run()
    expect((await usage()).alertsChannel).toBe(false)
  })

  it('capReached means new chats are refused: cap − spent under the $0.25 start hold', async () => {
    // Spent $4.734567: $4.98 leaves $0.245433 < $0.25 → reached; $4.99 leaves $0.255433 → not.
    await setSetting('s:cap', '$4.98')
    expect(await usage()).toMatchObject({ capReached: true })
    await setSetting('s:cap', '$4.99')
    expect(await usage()).toMatchObject({ capReached: false })
    await setSetting('s:cap', '$10')
    const view = { month: '2026-11', current: true, capMicro: 250_000_000, alertPct: 80, spentMicro: 249_800_000, conversations: 0, questions: 0, jobsRun: 0, dailyMicro: [], people: [], jobs: [], models: [], months: ['2026-11'], alertsChannel: false }
    expect(toUsageData(view).capReached).toBe(true)
    // A month that stopped there closed just under its cap: finished, it still reads as reached. One with no cap doesn't.
    const finished = { ...view, month: '2026-10', current: false, capMicro: 150_000_000 }
    expect(toUsageData({ ...finished, spentMicro: 149_900_000 }).capReached).toBe(true)
    expect(toUsageData({ ...finished, spentMicro: 149_700_000 }).capReached).toBe(false)
    expect(toUsageData({ ...finished, capMicro: 0, spentMicro: 0 }).capReached).toBe(false)
  })

  it('a refused reserve leaves no empty month in the picker', async () => {
    await setSetting('s:cap', '$0.10')
    await ledger.reserve(turnIn('t_refused', { nowMs: Date.UTC(2026, 8, 10, 12) }))
    await setSetting('s:cap', '$10')
    expect((await usage()).months).toEqual(['2026-11', '2026-10'])
  })

  it('a finished month: every day, its own spend and the cap its ledger recorded', async () => {
    const u = await usage('?month=2026-10')
    expect(u).toMatchObject({ month: 'October', monthKey: '2026-10', cap: usd(1000), total: usd(200), questionsAsked: 1, capReached: false })
    expect(u.daily).toHaveLength(31)
    expect(u.daily[19]).toEqual(usd(200))
  })

  it('a routine\'s turns are jobs: Jobs run and the Job rows by routine, never questions or a person (failure 5)', async () => {
    // August: no other test reads it. Ada asks one question ($0.80, Sonnet); two routines run: Morning check twice ($0.60,
    // $0.20, Sonnet) and Stock sweep once ($0.30, Haiku), each run in its own chat that `m_system` owns. The Stock sweep run
    // parked on a question and resumed: a second turn ($0.10, Haiku) in the same chat, which is still one run.
    const aug = Date.UTC(2026, 7, 10, 12)
    const morning = await insertRoutine(routine({ name: 'Morning check', creator_id: 'm_u_ada', checked_until_ms: aug }))
    const sweep = await insertRoutine(routine({ name: 'Stock sweep', creator_id: 'm_u_ada', checked_until_ms: aug }))
    // A slot names its chat's first turn (`turn_id`); the resume turn is in the chat only.
    await insertSlot({ routine_id: morning.id, local_date: '2026-08-10', claimed_at_ms: aug, chat_id: 'rc_aug_1', turn_id: 't_a2' })
    await insertSlot({ routine_id: morning.id, local_date: '2026-08-11', claimed_at_ms: aug, chat_id: 'rc_aug_2', turn_id: 't_a3' })
    await insertSlot({ routine_id: sweep.id, local_date: '2026-08-10', claimed_at_ms: aug, chat_id: 'rc_aug_3', turn_id: 't_a4' })
    await settle('t_a1', { memberId: 'm_u_ada', chatId: 'c_aug_q', nowMs: aug }, 800_000)
    await settle('t_a2', { memberId: 'm_system', chatId: 'rc_aug_1', nowMs: aug }, 600_000)
    await settle('t_a3', { memberId: 'm_system', chatId: 'rc_aug_2', nowMs: aug }, 200_000)
    await settle('t_a4', { memberId: 'm_system', chatId: 'rc_aug_3', nowMs: aug, model: 'claude-haiku-5-5' }, 300_000)
    await settle('t_a5', { memberId: 'm_system', chatId: 'rc_aug_3', nowMs: aug, model: 'claude-haiku-5-5' }, 100_000)
    const u = await usage('?month=2026-08')
    // Three runs (not four turns); the routine chats are conversations too, so conversations = questions + runs here (one
    // question per person chat) and the cost per conversation is $2.00 / 4 = $0.50.
    expect(u).toMatchObject({ total: usd(200), conversations: 4, questionsAsked: 1, jobsRun: 3 })
    expect(u.conversations).toBe(u.questionsAsked + u.jobsRun)
    expect(u.total.minor / u.conversations).toBe(50)
    expect(u.breakdown.person).toEqual([{ name: 'Ada Example', sub: '1 question', spent: usd(80), conversations: 1 }])
    expect(u.breakdown.job).toEqual([
      { name: 'Morning check', sub: '2 runs', spent: usd(80), conversations: 2 },
      { name: 'Stock sweep', sub: '1 run', spent: usd(40), conversations: 1 },
    ])
    expect(u.breakdown.job.map(r => r.conversations).reduce((a, b) => a + b, 0)).toBe(u.jobsRun)
    // The model rows keep every turn's spend and count every chat they worked in. Only routines ran on Haiku: no count of questions.
    expect(u.breakdown.model).toEqual([
      { name: 'Sonnet 5.6', sub: '1 question', spent: usd(160), conversations: 3 },
      { name: 'Haiku 5.5', sub: '', spent: usd(40), conversations: 1 },
    ])
    expect(sum(u.breakdown.person) + sum(u.breakdown.job)).toBe(u.total.minor)
    expect(sum(u.breakdown.model)).toBe(u.total.minor)
    // The month a routine runs in is a month with usage: it is offered in the picker.
    expect((await usage()).months).toContain('2026-08')
  })

  it('keeps the routine name in both months of a resumed run after its slot expires', async () => {
    const apr = Date.UTC(2026, 3, 30, 12)
    const digest = await insertRoutine(routine({ name: 'Monthly digest', creator_id: 'm_u_ada', checked_until_ms: apr }))
    const chat = { memberId: 'm_system', chatId: 'rc_apr_digest' }
    const slot = await insertSlot({ routine_id: digest.id, local_date: '2026-04-30', claimed_at_ms: apr, chat_id: chat.chatId })
    // The slot already owns the chat when the first turn reserves, before the scheduler records its turn id.
    await settle('t_apr', { ...chat, nowMs: apr }, 300_000)
    await db.prepare("UPDATE routine_slots SET turn_id = 't_apr' WHERE slot_key = ?").bind(slot.slot_key).run()
    await settle('t_may', { ...chat, nowMs: Date.UTC(2026, 4, 1, 12) }, 100_000)
    const row = (cents: number) => [{ name: 'Monthly digest', sub: '1 run', spent: usd(cents), conversations: 1 }]
    expect((await usage('?month=2026-05')).breakdown.job).toEqual(row(10))
    await db.prepare('DELETE FROM routine_slots WHERE slot_key = ?').bind(slot.slot_key).run()
    expect((await usage('?month=2026-04')).breakdown.job).toEqual(row(30))
    expect((await usage('?month=2026-05')).breakdown.job).toEqual(row(10))
  })

  it('a routine turn with no slot row is one run under "Other routines" and still adds up (failure 5)', async () => {
    // July: no other test reads it. Ada asks one question ($0.50). Digest runs once ($0.30, its slot names the first turn).
    // A second run ($0.20) has no surviving slot from which to recover its routine id.
    const jul = Date.UTC(2026, 6, 10, 12)
    const digest = await insertRoutine(routine({ name: 'Digest', creator_id: 'm_u_ada', checked_until_ms: jul }))
    await insertSlot({ routine_id: digest.id, local_date: '2026-07-10', claimed_at_ms: jul, chat_id: 'rc_jul_1', turn_id: 't_j2' })
    await settle('t_j1', { memberId: 'm_u_ada', chatId: 'c_jul_q', nowMs: jul }, 500_000)
    await settle('t_j2', { memberId: 'm_system', chatId: 'rc_jul_1', nowMs: jul }, 300_000)
    await settle('t_j3', { memberId: 'm_system', chatId: 'rc_jul_2', nowMs: jul }, 200_000)
    const u = await usage('?month=2026-07')
    expect(u).toMatchObject({ total: usd(100), conversations: 3, questionsAsked: 1, jobsRun: 2 })
    expect(u.breakdown.job).toEqual([
      { name: 'Digest', sub: '1 run', spent: usd(30), conversations: 1 },
      { name: 'Other routines', sub: '1 run', spent: usd(20), conversations: 1 },
    ])
    expect(sum(u.breakdown.person) + sum(u.breakdown.job)).toBe(u.total.minor)
    expect(sum(u.breakdown.model)).toBe(u.total.minor)
  })

  it('spend by model is each model\'s own part of a turn, helpers and side calls included, and an older turn is its own model\'s', async () => {
    // June: no other test reads it. One Opus turn with a helper on Sonnet, and an Opus turn from before parts were kept.
    const jun = Date.UTC(2026, 5, 10, 12)
    await ledger.reserve(turnIn('t_jun_1', { memberId: 'm_u_ada', chatId: 'c_jun_1', nowMs: jun, model: 'claude-opus-5-6' }))
    await ledger.settle('t_jun_1', 1_000_000, NOW, null, { 'claude-opus-5-6': 400_000, 'claude-sonnet-5-6': 600_000 })
    const first = await usage('?month=2026-06')
    expect(first.breakdown.model.map(r => [r.name, r.spent, r.conversations])).toEqual([['Sonnet 5.6', usd(60), 1], ['Opus 5.6', usd(40), 1]])
    await ledger.reserve(turnIn('t_jun_2', { memberId: 'm_u_ben', chatId: 'c_jun_2', nowMs: jun, model: 'claude-opus-5-6' }))
    await ledger.settle('t_jun_2', 500_000, NOW)
    const u = await usage('?month=2026-06')
    expect(u.breakdown.model.map(r => [r.name, r.spent, r.conversations])).toEqual([['Opus 5.6', usd(90), 2], ['Sonnet 5.6', usd(60), 1]])
    expect(u.breakdown.model.reduce((n, r) => n + r.spent.minor, 0)).toBe(u.total.minor)
  })

  it('refuses a future month, a bad month and an extra parameter (failure 4)', async () => {
    for (const q of ['?month=2026-12', '?month=2026-13', '?month=nov', '?month=2026-11&x=1', '?month=2026-11&month=2026-10']) {
      expect((await read(q)).status).toBe(400)
    }
  })
})

it('a count of questions or runs has its thousands separator', () => {
  const row = { key: 'k', name: 'Ada Example', micro: 0, questions: 2190, conversations: 1 }
  const u = toUsageData({
    month: '2026-11', current: true, capMicro: 0, alertPct: 80, spentMicro: 0, conversations: 0, questions: 0, jobsRun: 0,
    dailyMicro: [], people: [row], jobs: [row], models: [], months: ['2026-11'], alertsChannel: false,
  })
  expect([u.breakdown.person[0]!.sub, u.breakdown.job[0]!.sub]).toEqual(['2,190 questions', '2,190 runs'])
})
