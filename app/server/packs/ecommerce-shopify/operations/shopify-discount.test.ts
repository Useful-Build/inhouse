// A discount code's request, from the agent's call to the card.
// Ways it can go wrong, written first:
//  1. a code goes to a card past what an Admin allows, with no end, with no limit on uses, or already over;
//  2. a missing term is filled in without a word: many uses a customer, or a start nobody named;
//  3. a permission someone gave (or an Admin asking) lets one out without its card;
//  4. a person approves a code the store already has, or an end that can't work: no such code, ended, shared, no permission;
//  5. the card for an end hides how much the code is used, or what a code gives away;
//  6. the agent is told a refusal it can't act on;
//  7. a card asked for within the limits is approved after an Admin lowered them, or goes out when they were lowered after the yes;
//  8. the limits in SQL and the ones the card and the agent read disagree on a choice, a default or how an end is written.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CardDiscountFacts } from '../../../../hub/index/contract.ts'
import { ActionCardSchema } from '../../../../shared/contract/actions.ts'
import { DISCOUNT_DAYS, DISCOUNT_USES, discountLimits } from '../../../../shared/contract/settings-table.ts'
import { FakeBrandAgentRpc } from '../../../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import { answerAction } from '../../../api/actions.ts'
import { openStores } from '../../../db/stores.ts'
import { ctx as handlerCtx, personPrincipal } from '../../../db/test-support.ts'
import { callAction } from '../../../egress/actions.ts'
import { readCardFacts } from '../../../outbox/detail.ts'
import { outcomeOf } from '../../../outbox/hub-call.ts'
import { aroundBatch } from '../../../outbox/group/test-support.ts'
import { OPERATIONS } from '../../../outbox/operations/index.ts'
import { discountKept } from '../../../outbox/sql.ts'
import { outboxStore } from '../../../outbox/store.ts'
import { ASKER, fresh, outbox, rowOf, sendNow, world } from '../../../outbox/test-support.ts'
import { failedForAgent, LIMIT_RAISED_TEXT } from '../../../outbox/words.ts'
import { ceiling } from '../../../permissions/test-support.ts'
import { DiscountCreateArgsSchema, DiscountEndArgsSchema } from './shopify-discount.ts'

const db = env.DB
/** 2027-01-15T08:00:00Z. */
const T0 = 1_800_000_000_000
const inDays = (days: number) => new Date(T0 + days * 86_400_000).toISOString()
const NEW = { code: 'WINTER20', percentOff: 20, endsAt: '2027-01-31T23:59:00+01:00', usageLimit: 500 }
const ACTIVE: CardDiscountFacts = { state: 'active', percent: 10, endsAtMs: Date.parse('2027-01-31T22:59:00Z'), uses: 214, usageLimit: 1000, shared: false }

/** One call of the agent's, with what the store says of its code (null: it couldn't be asked). */
async function ask(op: 'create' | 'end', args: Record<string, unknown>, discount: CardDiscountFacts | null = { state: 'missing' }) {
  const rpc = new FakeBrandAgentRpc()
  const turnId = fresh('t')
  rpc.admitActionAnswer = () => ({ toolUseId: fresh('toolu'), turnId, runId: 'r_disc', chatId: 'c_disc', ownerId: ASKER, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: false, why: 'turn_not_live' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [{ accountId: 'shopify:store', connector: 'shopify', paused: false, label: 'Shopify (Store A)' }]
  const read = discount === null ? { facts: null } : readCardFacts({ ok: true, value: { orders: null, variants: null, discount } }, { orderIds: [], variantIds: [] })
  if (discount !== null && read.facts === null) throw new Error('the facts didn\'t read')
  rpc.cardFactsAnswer = read.facts
  const grant = { turnId, runId: 'r_disc', chatId: 'c_disc', memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000dc', model: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000 }
  const r = await callAction(grant, `shopify_discount_${op}`, args, { db, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {}, sleep: async () => {} })
  const viewer = { memberId: ASKER, role: 'member' as const }
  const id = await db.prepare('SELECT id FROM outbox_actions').first<string>('id')
  const store = outboxStore({ db })
  const row = id === null ? null : await store.get(viewer, id)
  const card = row ? ActionCardSchema.parse((await store.cards(viewer, [row], T0))[0]) : null
  return { said: JSON.stringify(r), asked: rpc.cardFactsAsked, row, card }
}
const setting = (key: string, value: string) => db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'admin', 'r')").bind(key, JSON.stringify(value)).run()

beforeEach(async () => {
  await world(db)
  await db.prepare("DELETE FROM settings WHERE key LIKE 't:discount_%'").run()
  await ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50 })
  await ceiling(db, 'shopify.discount.end', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 1 })
})

describe('creating a code', () => {
  it('always waits for a yes, on a card with every term, the ones left out included', async () => {
    const r = await ask('create', NEW)
    expect(r.row).toMatchObject({ verdict: 'exact', state: 'waiting', grant_id: null, units: 20 })
    expect(r.asked).toMatchObject([{ discountCode: 'WINTER20', orderIds: [], variantIds: [] }])
    expect(r.card).toMatchObject({
      title: 'Create discount code “WINTER20”, 20% off',
      lines: [
        '20% off everything in the store, for any customer with the code.', 'Starts when it’s approved.', 'Ends 31 Jan 2027, 23:59 (UTC+01:00).',
        'At most 500 uses in all, once per customer.', 'It doesn’t combine with other discounts.', 'No customer is told.',
      ],
      detail: { rows: [], note: 'Shopify has no code “WINTER20” yet.' },
    })
  })

  it('says a start and more uses a customer when they were asked for', () => {
    const { lines } = OPERATIONS['shopify.discount.create'].card({ ...NEW, startsAt: '2027-01-20T09:00:00Z', oncePerCustomer: false }, {} as never)
    expect(lines).toContain('Starts 20 Jan 2027, 09:00 (UTC).')
    expect(lines).toContain('At most 500 uses in all, any number of times per customer.')
  })

  it('takes only whole percents, with an end after its start and a limit on uses', () => {
    const ok = (over: object) => DiscountCreateArgsSchema.safeParse({ ...NEW, ...over }).success
    expect(ok({})).toBe(true)
    for (const over of [
      { endsAt: undefined }, { usageLimit: undefined }, { usageLimit: 0 }, { usageLimit: 10_001 }, { percentOff: 0 }, { percentOff: 101 }, { percentOff: 12.5 },
      { endsAt: '2027-01-31' }, { endsAt: '2027-01-31T23:59:00' }, { startsAt: NEW.endsAt }, { code: 'WINTER 20' }, { code: '-X' }, { code: 'X'.repeat(51) }, { amountOff: 5 }, { combinesWith: {} },
    ]) expect(ok(over), JSON.stringify(over)).toBe(false)
  })

  it.each([
    ['more than half off', { percentOff: 51 }, 'at most 50% off'],
    ['more uses than the limit', { usageLimit: 1001 }, 'at most 1,000 times'],
    ['an end past the limit', { endsAt: inDays(90.1) }, 'at most 90 days from now'],
    ['an end that has passed', { endsAt: inDays(0) }, 'That end date has passed'],
  ])('%s: refused with what to do, and nobody is asked', async (_name, over, words) => {
    const r = await ask('create', { ...NEW, ...over })
    expect(r.said).toContain(words)
    expect(r.row).toBeNull()
  })

  it('exactly at each limit goes to a card', async () => {
    expect((await ask('create', { ...NEW, percentOff: 50, usageLimit: 1000, endsAt: inDays(90) })).card).not.toBeNull()
  })

  it('an Admin\'s own limits are the ones that count, up or down', async () => {
    await setting('t:discount_uses', '5,000')
    await setting('t:discount_days', '7 days')
    expect((await ask('create', { ...NEW, usageLimit: 5000, endsAt: inDays(8) })).said).toContain('at most 7 days from now')
    expect((await ask('create', { ...NEW, usageLimit: 5001, endsAt: inDays(7) })).said).toContain('at most 5,000 times')
    expect((await ask('create', { ...NEW, usageLimit: 5000, endsAt: inDays(7) })).card).not.toBeNull()
  })

  it.each([
    ['percent', () => ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 2, unitsMax: 10 }), 'A new discount code can take at most 10% off'],
    ['uses', () => setting('t:discount_uses', '100'), 'A new discount code can be used at most 100 times in all'],
    ['days', () => setting('t:discount_days', '7 days'), 'A new discount code can end at most 7 days from now'],
  ])('%s lowered while a card waits: the yes is refused with the limit as it is now, and No still works', async (_name, lower, words) => {
    const { row } = await ask('create', NEW)
    await lower()
    const answer = async (choice: 'approve' | 'deny') => {
      const { c } = handlerCtx(openStores(env), personPrincipal(ASKER, 'member'), { method: 'POST', path: `/api/actions/${row!.id}/answer`, params: { id: row!.id }, body: { choice, ifRev: row!.rev }, nowMs: T0 })
      const r = await answerAction({ ...c, env: { BRAND_AGENT: { getByName: () => ({ poke: async () => {} }) } } as never })
      return { status: r.status, body: await r.json() }
    }
    const detail = `${words}, so this can’t be approved as it is. Ask for one within the limit, or an Admin can change it on Shopify’s page in Plugins > Connectors.`
    expect(await answer('approve')).toMatchObject({ status: 409, body: { error: { code: 'conflict', reason: 'over_limit', detail, current: { id: row!.id, state: 'waiting' } } } })
    expect(await answer('deny')).toMatchObject({ status: 200, body: { state: 'denied' } })
  })

  it.each([
    ['uses', 't:discount_uses', '100', 'A new discount code can be used at most 100 times in all', '500'],
    ['days', 't:discount_days', '7 days', 'A new discount code can end at most 7 days from now', '30 days'],
  ])('%s lowered after the yes: nothing is sent, and the card waits again naming the limit until it is raised', async (_name, key, low, words, enough) => {
    const viewer = { memberId: ASKER, role: 'member' as const }
    const store = outboxStore({ db })
    const card = async (id: string) => (await store.cards(viewer, [(await store.get(viewer, id))!], T0))[0]!
    const { row } = await ask('create', NEW)
    expect((await card(row!.id)).can.approve).toBe(true)
    expect(await outbox(db, () => T0).answer(viewer, row!.id, { choice: 'approve', ifRev: row!.rev })).toMatchObject({ action: { state: 'approved' } })
    await setting(key, low)
    expect((await sendNow(db, row!.id, T0 + 1_000)).calls).toEqual([])
    expect(await rowOf(db, row!.id)).toMatchObject({ state: 'waiting', lapsed_reason: 'over_limit' })
    expect(await card(row!.id)).toMatchObject({
      lapsed: `${words}, so this can’t be approved as it is. Ask for one within the limit, or an Admin can change it on Shopify’s page in Plugins > Connectors.`, can: { approve: false, deny: true },
    })
    await db.prepare('UPDATE settings SET value_json = ? WHERE key = ?').bind(JSON.stringify(enough), key).run()
    expect(await card(row!.id)).toMatchObject({ lapsed: LIMIT_RAISED_TEXT, can: { approve: true } })
  })

  it('an end that passes while a card waits: it says so and offers no yes, a yes sent anyway is refused with why, and No still works', async () => {
    const { row } = await ask('create', { ...NEW, endsAt: inDays(1) })
    const viewer = { memberId: ASKER, role: 'member' as const }
    const shown = async (nowMs: number) => (await outboxStore({ db }).cards(viewer, [row!], nowMs))[0]!
    const end = T0 + 86_400_000
    expect((await shown(end - 1)).can).toMatchObject({ approve: true, deny: true })
    const why = 'The end date of this code has passed, so this can’t be approved as it is. Ask for it again with a later end.'
    expect(await shown(end)).toMatchObject({ lapsed: why, can: { approve: false, deny: true } })
    expect(await outbox(db, () => end).answer(viewer, row!.id, { choice: 'approve', ifRev: row!.rev })).toEqual({ refused: { code: 'conflict', reason: 'over_limit', detail: why } })
    expect(await outbox(db, () => end).answer(viewer, row!.id, { choice: 'deny', ifRev: row!.rev })).toMatchObject({ action: { state: 'denied' } })
  })

  it('a limit lowered between the check and the approval still stops a code on its own card', async () => {
    const { row } = await ask('create', NEW)
    const racing = aroundBatch(db, { before: async () => { await setting('t:discount_uses', '100') } })
    expect(await outbox(racing, () => T0).answer({ memberId: ASKER, role: 'member' }, row!.id, { choice: 'approve', ifRev: row!.rev })).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect((await rowOf(db, row!.id))!.state).toBe('waiting')
  })

  describe('the send\'s own check in SQL', () => {
    const kept = async (args: object) => (await db.prepare(`SELECT ${discountKept('a')} AS kept FROM (SELECT 'shopify.discount.create' AS operation, ? AS args_json) a`).bind(T0, JSON.stringify(args)).first<number>('kept')) === 1

    it.each<[string, string | null]>([
      ...DISCOUNT_USES.map((v): [string, string] => ['t:discount_uses', v]), ...DISCOUNT_DAYS.map((v): [string, string] => ['t:discount_days', v]),
      ['t:discount_uses', null], ['t:discount_uses', ''], ['t:discount_uses', '999,999'], ['t:discount_days', null], ['t:discount_days', '9000 days'], ['t:other', 'unset'],
    ])('%s at %j takes what the card takes, and no more', async (key, value) => {
      if (value !== 'unset') await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'admin', 'r')").bind(key, JSON.stringify(value)).run()
      const { usesMax, daysMax } = discountLimits({ [key]: value })
      const at = { ...NEW, usageLimit: usesMax, endsAt: inDays(daysMax) }
      expect(await kept(at)).toBe(true)
      expect(await kept({ ...at, usageLimit: usesMax + 1 })).toBe(false)
      expect(await kept({ ...at, endsAt: new Date(Date.parse(at.endsAt) + 1_000).toISOString() })).toBe(false)
    })

    it('reads an end however it is written, leaves one that has passed to the store\'s check, and any other action alone', async () => {
      // 90 days from T0 is 2027-04-15T08:00Z.
      for (const [endsAt, ok] of [
        ['2027-04-15T08:00Z', true], ['2027-04-15T08:01Z', false], ['2027-04-15T10:00:00+02:00', true], ['2027-04-15T10:00:01+02:00', false],
        ['2027-04-14T22:00:00-10:00', true], ['2027-04-15T08:00:00.000Z', true], ['2027-04-15T08:00:00.500Z', false], ['2027-01-01T00:00:00Z', true],
      ] as const) expect([endsAt, await kept({ ...NEW, endsAt })]).toEqual([endsAt, ok])
      expect(await db.prepare(`SELECT ${discountKept('a')} AS kept FROM (SELECT 'shopify.discount.end' AS operation, '{"code":"X"}' AS args_json) a`).bind(T0).first<number>('kept')).toBe(1)
    })
  })

  it('a limit that was reset or isn\'t one of the list is the default, never none', () => {
    for (const stored of [{}, { 't:discount_uses': null, 't:discount_days': '' }, { 't:discount_uses': '999,999', 't:discount_days': '9000 days' }]) expect(discountLimits(stored)).toEqual({ usesMax: 1000, daysMax: 90 })
  })

  it('a code the store has is refused before anyone is asked, with what it is', async () => {
    const r = await ask('create', { ...NEW, code: 'WELCOME10' }, ACTIVE)
    expect(r.said).toContain('Shopify already has the code “WELCOME10”')
    expect(r.said).toContain('Used 214 of 1,000 times. Active, 10% off, ends 31 Jan 2027 (UTC).')
    expect(r.row).toBeNull()
  })

  it('a store that couldn\'t be asked still gets a card, which says so', async () => {
    expect((await ask('create', NEW, null)).card?.detail).toEqual({ rows: [], note: 'Shopify couldn’t be asked about this code. It’s checked again before anything is sent.' })
  })
})

describe('ending a code', () => {
  it('always waits for a yes, on a card with its uses', async () => {
    const r = await ask('end', { code: 'WELCOME10' }, ACTIVE)
    expect(r.row).toMatchObject({ verdict: 'exact', state: 'waiting' })
    expect(r.card).toMatchObject({ title: 'End discount code “WELCOME10”', detail: { rows: [], note: 'Used 214 of 1,000 times. Active, 10% off, ends 31 Jan 2027 (UTC).' } })
  })

  it.each([
    ['no such code', { state: 'missing' }, 'Shopify has no discount code'],
    ['ended already', { ...ACTIVE, state: 'ended' }, 'has already ended in Shopify'],
    ['one of several', { ...ACTIVE, shared: true }, 'can only end them all together'],
  ] as const)('%s: refused before anyone is asked', async (_name, discount, words) => {
    const r = await ask('end', { code: 'WELCOME10' }, discount)
    expect(r.said).toContain(words)
    expect(r.row).toBeNull()
  })

  it('names any code a store may hold, but no hidden character', () => {
    for (const code of ['WELCOME10', 'été 10%', '#VIP']) expect(DiscountEndArgsSchema.safeParse({ code }).success, code).toBe(true)
    for (const code of ['', ' A', 'A\nB', 'A\u202eB', 'A\u200bB', 'X'.repeat(101)]) expect(DiscountEndArgsSchema.safeParse({ code }).success, JSON.stringify(code)).toBe(false)
  })
})

describe('both', () => {
  it.each([['create', NEW], ['end', { code: 'WELCOME10' }]] as const)('%s: a write app without the permission is said plainly, and nobody is asked', async (op, args) => {
    const r = await ask(op, args, { state: 'no_permission' })
    expect(r.said).toContain('write app in Shopify lacks the write_discounts permission')
    expect(r.row).toBeNull()
  })

  it('no grant can cover either, and its card says no customer is told', () => {
    for (const e of [OPERATIONS['shopify.discount.create'], OPERATIONS['shopify.discount.end']]) {
      expect([e.effects.customer, e.customerNotTold, e.defaults.grant, e.coalesces, e.idempotent, e.always]).toEqual([true, true, null, false, false, undefined])
    }
  })

  it.each([
    ['code_exists', 'already has this code with these terms'], ['code_taken', 'already has this code with other terms'], ['end_passed', 'end date had passed'],
    ['code_missing', 'no such discount code'], ['code_ended', 'already ended'], ['code_shared', 'one of several on the same discount'],
  ])('the hub\'s refusal %s at the send reads as why', (why, words) => {
    const outcome = outcomeOf({ value: { ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request: ${why}` }, sent: 'no' } })
    expect(outcome).toMatchObject({ kind: 'failed', setting: why })
    expect(failedForAgent(JSON.stringify({ [why]: true }))).toContain(words)
  })
})
