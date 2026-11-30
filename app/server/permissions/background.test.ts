// Stage 1 M5-G1a (N63, N65): the background scope, the switch's SQL twin, expiry at the reservation, the facts a
// background decision reads, and the real claim statements on background rows. Ways it can fail, written down first:
//  1. the scope: the tags not sorted (one grant per order of the same tags), the check or the tags left out (a grant on one
//     card covers any tag or check), the payload hash over the chat's scope, an operation other than `tag_add` scoped;
//  2. the switch's twin (`gateOnAtSql`) looser or stricter than M5-S's `parseGate`: a row S calls corrupt reads as on at
//     the claim, or a row S calls on never claims;
//  3. a use reserved on an expired grant (at its expiry or after);
//  4. the facts: a background decision reading a member's or an `all` grant, or a chat's reading a background grant;
//  5. the real claims: a background single or batch row claimed through the statements on `main` before M5-G1b passes the
//     claim's options (a forged row included), or the guard's new columns missing from a statement's row (an SQL error).
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { PROACTIVE_BUDGET_MICRO } from '../../shared/contract/proactive.ts'
import { runBatch } from '../db/sql.ts'
import { claimStmt } from '../outbox/claim.ts'
import { outboxFacts } from '../outbox/facts.ts'
import { batchClaimStmt } from '../outbox/batch/send.ts'
import { parseGate, switchedOn } from '../proactive/gate.ts'
import { ADMIN, ASKER, HUB_FACTS, SHOP_GEN, outbox, requestCtx, rowOf, tagArgs, world } from '../outbox/test-support.ts'
import { BACKGROUND_OPERATIONS, backgroundScopeOf, gateOnAtSql, isBackgroundScoped, resolveBackground } from './background.ts'
import { POLICY_REV } from './policy.ts'
import { resolve } from './resolve.ts'
import { account, ceiling, insertGrant, person, resetPermissions } from './test-support.ts'
import { CHECK, OTHER_CHECK, bgScope, keyOf } from './test-background.ts'
import type { GrantFacts, ResolveFacts } from './types.ts'
import { reserveUseSql } from './uses.ts'

const db = env.DB
const NOW = 1_800_000_000_000

const facts = (): ResolveFacts => ({
  nowMs: NOW,
  accounts: {
    shopify: { accountId: 'shopify:store', connectedAtMs: SHOP_GEN, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: 'USD' },
    slack: { accountId: 'slack:workspace', connectedAtMs: 2_000, connected: true, paused: false, label: 'Slack', shop: null, currency: null },
  },
  listedChannels: [{ id: 'C0123ABCD', name: 'ops' }],
  connections: [],
})
const TAG_ARGS = (tags: string[]) => ({ orderIds: ['gid://shopify/Order/42', 'gid://shopify/Order/43'], tags })

describe('the background scope (failure 1)', () => {
  test.prop([fc.shuffledSubarray(['vip', 'Rush', 'gift', 'b2b'], { minLength: 1 })])('binds the shop, the sorted tags and the check; the order given never matters', async tags => {
    const r = await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(tags) }, CHECK)
    if ('refuse' in r) throw new Error('refused')
    expect(r.scope).toEqual({ check: CHECK, shop: 'store-a', tags: JSON.stringify([...tags].sort()) })
    expect(r.scopeKey).toBe(keyOf(bgScope(tags)))
    expect(isBackgroundScoped(r)).toBe(true)
    const reversed = await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS([...tags].reverse()) }, CHECK)
    if ('refuse' in reversed) throw new Error('refused')
    expect(reversed.scopeKey).toBe(r.scopeKey)
    // The chat's resolution of the same call: scope `{ shop }`, another key and hash, and not a background scope.
    const chat = await resolve(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(tags) })
    if ('refuse' in chat) throw new Error('refused')
    expect(chat.scopeKey).toBe('shop=store-a')
    expect(chat.payloadHash).not.toBe(r.payloadHash)
    expect(isBackgroundScoped(chat)).toBe(false)
    // Everything else is the chat's resolution, unchanged.
    expect({ ...r, scope: null, scopeKey: null, payloadHash: null }).toEqual({ ...chat, scope: null, scopeKey: null, payloadHash: null })
  })

  it('another check or another tag set is another key', async () => {
    const one = await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(['vip']) }, CHECK)
    const otherCheck = await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(['vip']) }, OTHER_CHECK)
    const more = await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(['vip', 'Rush']) }, CHECK)
    const keys = [one, otherCheck, more].map(x => ('refuse' in x ? null : x.scopeKey))
    expect(new Set(keys).size).toBe(3)
    expect(keys).not.toContain(null)
  })

  it('every other operation, and a malformed check, is refused not_in_background; a bad call keeps its own refusal', async () => {
    expect(BACKGROUND_OPERATIONS).toEqual(['shopify.order.tag_add'])
    const other = { operation: 'shopify.order.tag_remove' as const, args: TAG_ARGS(['vip']) }
    expect(await resolveBackground(facts(), other, CHECK)).toEqual({ refuse: { verdict: 'refuse', reason: 'not_in_background' } })
    for (const check of ['wc_short', `wc_${'A'.repeat(23)}`, `xx_${'A'.repeat(22)}`, '']) {
      expect(await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(['vip']) }, check), check)
        .toEqual({ refuse: { verdict: 'refuse', reason: 'not_in_background' } })
    }
    expect(await resolveBackground(facts(), { operation: 'shopify.order.tag_add', args: { orderIds: [], tags: ['vip'] } }, CHECK))
      .toEqual({ refuse: { verdict: 'refuse', reason: 'invalid_args' } })
    expect(backgroundScopeOf('shopify.order.tag_add', { tags: [] }, 'store-a', CHECK)).toBeNull()
    expect(backgroundScopeOf('shopify.order.tag_add', { tags: ['vip'] }, '', CHECK)).toBeNull()
  })
})

// ---------- the switch's SQL twin (failure 2) ----------

/** M5-S's own read of the row (server/proactive/gate.ts): `parseGate`, then `switchedOn` with the build on, at `epoch`. */
const sOnAt = (row: Record<string, unknown> | null, epoch: number): boolean => {
  const read = parseGate(row)
  return switchedOn(true, read) && read.gate.epoch === epoch
}

const memberArb = fc.oneof(
  { weight: 4, arbitrary: fc.constant('m_admin_1') },
  { weight: 1, arbitrary: fc.constantFrom('nobody', 'm_', 'm_has space', `m_${'a'.repeat(64)}`, `m_${'a'.repeat(65)}`, 'm_ok-_9', 'M_upper', 'm_é', 'm_a\u0000!', 'm_a\u0000') },
)
const gateRowArb = fc.record({
  enabled: fc.constantFrom(0, 1, 1, 1),
  epoch: fc.oneof({ weight: 4, arbitrary: fc.constantFrom(7, 8) }, { weight: 1, arbitrary: fc.constantFrom(0, 999_999_999, 1_000_000_000, 7.5) }),
  budget_micro: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(PROACTIVE_BUDGET_MICRO.min, 100_000_000, PROACTIVE_BUDGET_MICRO.max) },
    { weight: 2, arbitrary: fc.constantFrom(PROACTIVE_BUDGET_MICRO.min - 1, PROACTIVE_BUDGET_MICRO.max + 1, Number.MAX_SAFE_INTEGER, 1, 12_000_000.5) },
    { weight: 1, arbitrary: fc.constant(null) },
  ),
  budget_set_by: fc.oneof({ weight: 6, arbitrary: memberArb }, { weight: 1, arbitrary: fc.constant(null) }),
  rev: fc.oneof({ weight: 4, arbitrary: fc.constantFrom(1, 2) }, { weight: 1, arbitrary: fc.constantFrom(999_999_999, 1_000_000_000, 1.5) }),
  updated_by: memberArb,
  updated_at_ms: fc.oneof({ weight: 4, arbitrary: fc.constant(1_800_000_000_000) }, { weight: 1, arbitrary: fc.constantFrom(-1, 2.5, Number.MAX_SAFE_INTEGER) }),
  quiet_from: fc.oneof({ weight: 6, arbitrary: fc.constant('20:00') }, { weight: 1, arbitrary: fc.constant('20:00\u0000') }),
  brief_at: fc.oneof({ weight: 6, arbitrary: fc.constant('07:30') }, { weight: 1, arbitrary: fc.constant('07:30\u0000x') }),
}).map(r => ({ id: 1, ...r, quiet_to: '07:00' }))

/** Writes the row as given, or reports that the table's own CHECKs refused it (then the row is absent). */
async function writeGate(row: Record<string, unknown>): Promise<boolean> {
  await db.prepare('DELETE FROM proactive_gate').run()
  try {
    await db.prepare(
      `INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(row.id, row.enabled, row.epoch, row.budget_micro, row.budget_set_by, row.quiet_from, row.quiet_to, row.brief_at, row.rev, row.updated_by, row.updated_at_ms).run()
    return true
  } catch (e) {
    if (e instanceof Error && /CHECK constraint failed/.test(e.message)) return false
    throw e
  }
}
async function sqlOnAt(epoch: number): Promise<boolean> {
  const g = gateOnAtSql('?')
  // `?` as the epoch expression binds it first in the SQL's order: the epoch bound, then the row's epoch, then the rest.
  const [epochMax, ...rest] = g.params
  const n = await db.prepare(`SELECT COUNT(*) AS n WHERE ${g.sql}`).bind(epochMax, epoch, ...rest).first<number>('n')
  return n === 1
}

describe('gateOnAtSql: the claim reads the switch no looser than M5-S\'s parse (failure 2)', () => {
  beforeEach(() => db.prepare('DELETE FROM proactive_gate').run())

  it('agrees with the parse on random rows, corrupt ones among them', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(gateRowArb, fc.constantFrom(7, 8), async (row, epoch) => {
      const stored = await writeGate(row)
      const read = stored ? await db.prepare('SELECT * FROM proactive_gate WHERE id = 1').first<Record<string, unknown>>() : null
      const want = sOnAt(read, epoch)
      const got = await sqlOnAt(epoch)
      tally.push(`${want}/${got}`)
      expect(got, JSON.stringify({ row, read, epoch })).toBe(want)
    }), { numRuns: 400 })
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
  })

  // The shapes the #842 reviews found (each beside S's own answer): values a bound parameter can't carry are written
  // as SQL over a good row, so both sides read exactly what D1 holds.
  const PINNED: readonly { name: string; set: string; on: boolean }[] = [
    { name: 'a budget past the code maximum (S clamps it)', set: `budget_micro = ${PROACTIVE_BUDGET_MICRO.max + 1}`, on: true },
    { name: 'a budget at the largest safe integer', set: `budget_micro = ${Number.MAX_SAFE_INTEGER}`, on: true },
    { name: 'a budget past a safe integer', set: 'budget_micro = 9007199254740993', on: false },
    { name: 'a NUL inside budget_set_by', set: "budget_set_by = 'm_a' || char(0) || '!'", on: false },
    { name: 'a NUL at the end of budget_set_by', set: "budget_set_by = 'm_a' || char(0)", on: false },
    { name: 'a NUL inside updated_by', set: "updated_by = 'm_a' || char(0) || ' x'", on: false },
    { name: 'quiet_from as a BLOB', set: "quiet_from = CAST('20:00' AS BLOB)", on: false },
    { name: 'quiet_to with a NUL after it', set: "quiet_to = '07:00' || char(0)", on: false },
    { name: 'brief_at with a NUL and more after it', set: "brief_at = '07:30' || char(0) || 'x'", on: false },
    { name: 'updated_at_ms past a safe integer', set: 'updated_at_ms = 9007199254740993', on: false },
    { name: 'updated_at_ms at the largest safe integer', set: `updated_at_ms = ${Number.MAX_SAFE_INTEGER}`, on: true },
  ]
  it.each(PINNED)('pinned: $name', async ({ set, on }) => {
    expect(await writeGate({ id: 1, enabled: 1, epoch: 7, budget_micro: 100_000_000, budget_set_by: 'm_a', quiet_from: '20:00', quiet_to: '07:00', brief_at: '07:30', rev: 1, updated_by: 'm_a', updated_at_ms: 1 })).toBe(true)
    await db.prepare(`UPDATE proactive_gate SET ${set} WHERE id = 1`).run()
    const read = await db.prepare('SELECT * FROM proactive_gate WHERE id = 1').first<Record<string, unknown>>()
    expect(sOnAt(read, 7)).toBe(on)
    expect(await sqlOnAt(7)).toBe(on)
  })

  it('no row is off; a row on at its epoch is on (the control)', async () => {
    expect(await sqlOnAt(7)).toBe(false)
    expect(await writeGate({ id: 1, enabled: 1, epoch: 7, budget_micro: 100_000_000, budget_set_by: 'm_a', quiet_from: '20:00', quiet_to: '07:00', brief_at: '07:30', rev: 1, updated_by: 'm_a', updated_at_ms: 1 })).toBe(true)
    expect(await sqlOnAt(7)).toBe(true)
    expect(await sqlOnAt(6)).toBe(false)
  })
})

// ---------- expiry at the reservation (failure 3) ----------

describe('reserveUseSql and an expiry (failure 3)', () => {
  const grant = (expiresAtMs: number | null): GrantFacts => ({
    id: `pg_exp${String(expiresAtMs ?? 0).slice(-12).padStart(19, '0')}`, holder: 'brand', accountId: 'shopify:store', accountGen: SHOP_GEN,
    operation: 'shopify.order.tag_add', scopeKey: keyOf(bgScope(['vip'])), perDay: 50, unitsMax: 5, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1,
    revokedAtMs: null, runsIn: 'background', expiresAtMs,
  })
  beforeEach(async () => {
    await resetPermissions(db)
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 5 })
    await account(db, 'shopify:store', SHOP_GEN)
  })
  const reserve = async (g: GrantFacts, atMs: number, id: string) => {
    const s = reserveUseSql({ actionId: id, actionRev: 1, grantId: g.id, day: '2027-01-15', units: 1, atMs })
    return (await db.prepare(s.sql).bind(...s.params).run()).meta.changes
  }

  it('reserves before the expiry; never at it or after; a grant with no expiry always', async () => {
    const g = grant(NOW + 10)
    await insertGrant(db, g)
    expect(await reserve(g, NOW + 10, 'ac_exp_at')).toBe(0)
    expect(await reserve(g, NOW + 11, 'ac_exp_after')).toBe(0)
    expect(await reserve(g, NOW + 9, 'ac_exp_before')).toBe(1)
    const forever = grant(null)
    await insertGrant(db, { ...forever, scopeKey: keyOf(bgScope(['Rush'])) })
    expect(await reserve(forever, NOW * 2, 'ac_exp_never')).toBe(1)
  })
})

// ---------- the facts a decision reads (failure 4) ----------

describe('decideFacts reads background grants only for a background decision (failure 4)', () => {
  const base = { holder: 'brand', accountId: 'shopify:store', accountGen: SHOP_GEN, operation: 'shopify.order.tag_add' as const, perDay: 50, unitsMax: 5,
    policyRev: POLICY_REV, grantedRole: 'admin' as const, ceilingRev: 1, revokedAtMs: null }
  beforeEach(async () => {
    await resetPermissions(db)
    await person(db, 'm_bgf_member', 'member')
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1 })
    await insertGrant(db, { ...base, id: 'pg_bgfBrandBgAAAAAAAAAAA', scopeKey: keyOf(bgScope(['vip'])), runsIn: 'background', expiresAtMs: NOW + 5 })
    await insertGrant(db, { ...base, id: 'pg_bgfBrandAllAAAAAAAAAA', scopeKey: 'shop=store-a' })
    await insertGrant(db, { ...base, id: 'pg_bgfMemberBgAAAAAAAAAA', holder: 'member:m_bgf_member', grantedRole: 'member', scopeKey: keyOf(bgScope(['vip'])), runsIn: 'background' })
    await insertGrant(db, { ...base, id: 'pg_bgfMemberAllAAAAAAAAA', holder: 'member:m_bgf_member', grantedRole: 'member', scopeKey: 'shop=store-a' })
  })
  const read = async (ctx: Parameters<ReturnType<typeof outboxFacts>['decideFacts']>[1]) => {
    const r = await resolve(facts(), { operation: 'shopify.order.tag_add', args: TAG_ARGS(['vip']) })
    if ('refuse' in r) throw new Error('refused')
    return outboxFacts({ db, hubAccounts: async () => HUB_FACTS }).decideFacts(r, ctx)
  }

  it('a background decision reads the brand\'s background grants, with their expiry', async () => {
    const f = await read({ asker: null, origin: 'proactive', chatId: 'c_bg', nowMs: NOW })
    expect(f.grants.map(g => [g.id, g.runsIn, g.expiresAtMs])).toEqual([['pg_bgfBrandBgAAAAAAAAAAA', 'background', NOW + 5]])
    expect(f.allowOnceCount).toBe(0)
    // Even with an asker passed in, a background decision reads no member's grant.
    expect((await read({ asker: { memberId: 'm_bgf_member', role: 'member' }, origin: 'proactive', chatId: 'c_bg', nowMs: NOW })).grants.map(g => g.id))
      .toEqual(['pg_bgfBrandBgAAAAAAAAAAA'])
  })

  it('a chat, a job and a routine read only grants made for `all`', async () => {
    for (const origin of ['chat', 'job', 'routine'] as const) {
      const f = await read({ asker: { memberId: 'm_bgf_member', role: 'member' }, origin, chatId: 'c_1', nowMs: NOW })
      expect(f.grants.map(g => g.id).sort(), origin).toEqual(['pg_bgfBrandAllAAAAAAAAAA', 'pg_bgfMemberAllAAAAAAAAA'])
      expect(f.grants.every(g => g.runsIn === 'all' && g.expiresAtMs === null)).toBe(true)
    }
  })
})

// ---------- the real claim statements (failure 5) ----------

describe('the claims on main never take a background row before M5-G1b passes the options (failure 5)', () => {
  const T0 = 1_800_000_000_000
  let now = T0
  const clock = () => now
  const EPOCH = 3
  beforeEach(async () => {
    now = T0
    await world(db)
    await db.prepare('DELETE FROM proactive_gate').run()
    await db.prepare(
      `INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
       VALUES (1, 1, ?, 100000000, ?, '20:00', '07:00', '07:30', 1, ?, 1)`,
    ).bind(EPOCH, ADMIN, ADMIN).run()
  })
  /** An approved single card (the asker's own "Allow once"), past its hold. */
  async function approvedSingle(order: number): Promise<string> {
    const port = outbox(db, clock)
    const asked = await port.request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
    if (asked.outcome !== 'waiting') throw new Error(`expected a card, got ${asked.outcome}`)
    const r = await port.answer({ memberId: ASKER, role: 'member' }, asked.action.id, { choice: 'once', ifRev: asked.action.rev })
    if (!('action' in r)) throw new Error('answer refused')
    return r.action.id
  }
  /** Makes the row a background row as M5-G1b will store it: epoch, Admins card approved by an Admin, background scope. */
  const makeBackground = (id: string) => db.prepare(
    `UPDATE outbox_actions SET proactive_epoch = ?, origin = 'routine', approver_kind = 'admins', approved_by = ?, scope_json = ?, scope_key = ? WHERE id = ?`,
  ).bind(EPOCH, ADMIN, JSON.stringify(bgScope(['vip'])), keyOf(bgScope(['vip'])), id).run()
  const claim = async (id: string, at: number) =>
    (await runBatch(db, [claimStmt({ actionId: id, nowMs: at, pauseGen: 0, stamp: `st_${id}` })]))[0]!.meta.changes

  it('claim.ts: a background single row is not claimed; the same row as a chat\'s is (the control)', async () => {
    const bg = await approvedSingle(1)
    const chat = await approvedSingle(2)
    await makeBackground(bg)
    now = T0 + 11_000
    expect(await claim(bg, now)).toBe(0)
    expect((await rowOf(db, bg))?.state).toBe('approved')
    expect(await claim(chat, now)).toBe(1)
    expect((await rowOf(db, chat))?.state).toBe('sending')
  })

  it('send.ts: a batch row carrying an epoch is not claimed; the same batch without one is (the control)', async () => {
    const port = outbox(db, clock)
    // Five waiting singles, then calls that collect into one batch; approved by the asker for every item.
    for (let k = 1; k <= 5; k++) await port.request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(k) }, { mode: 'tool' })
    let batch = null
    for (let k = 100; k < 102; k++) {
      const r = await port.request(requestCtx({ nowMs: now }), { operation: 'shopify.order.tag_add', args: tagArgs(k) }, { mode: 'tool' })
      if (r.outcome === 'collected') batch = r.action
    }
    if (!batch) throw new Error('no batch')
    const answered = await port.answer({ memberId: ASKER, role: 'member' }, batch.id, { choice: 'approve', ifRev: batch.rev, upTo: 2, totals: { records: 2, units: 2 } })
    if (!('action' in answered)) throw new Error(`answer refused: ${JSON.stringify(answered)}`)
    now = T0 + 11_000
    await db.prepare('UPDATE outbox_actions SET proactive_epoch = ? WHERE id = ?').bind(EPOCH, batch.id).run()
    const tryClaim = async () => (await runBatch(db, [batchClaimStmt({ actionId: batch!.id, nowMs: now, pauseGen: 0, stamp: 'st_b' })]))[0]!.meta.changes
    expect(await tryClaim()).toBe(0)
    await db.prepare('UPDATE outbox_actions SET proactive_epoch = NULL WHERE id = ?').bind(batch.id).run()
    expect(await tryClaim()).toBe(1)
  })
})
