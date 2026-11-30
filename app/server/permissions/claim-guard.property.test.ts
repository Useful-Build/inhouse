// `claimGuardSql` against `decideCore` on random D1 states (fast-check, D1 in the Workers pool; N9's differential test).
// Each case writes a ceiling, grants (live and revoked), the asker and another member, the connected account and the
// listed channel, then asks the guard about an `outbox_actions`-shaped row (a CTE; the outbox's table is M2-B's).
// Invariants, written before the code:
//  D1. a grant-backed row (`grant_id` set, its use reserved) passes the guard exactly when `decideCore`, given that one
//      grant, says `run` with it;
//  D2. a row a person approved (no grant, the asker approving) passes exactly when `decideCore` doesn't refuse and the
//      row's policy revision is current;
//  D3. the claim's extra checks: a removed asker, a reconnected or disconnected account, an unlisted channel, a
//      released use, a missing use and a routine's grant-backed row each fail the guard (unit cases at the end).
// Stage 1 M3-L (N23): D1 and D2 run over drawn limits (the ceiling's largest call and bulk threshold, the grant's
// largest call, the row's units), so the guard's new columns agree with `decideCore` on random states; and
//  D4. a ceiling lowered during the hold (largest call or bulk threshold) and a grant whose largest call is below the
//      row's units fail the guard; a batch item's release leaves the use (and the claim) standing.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { OPERATIONS } from '../outbox/operations/index.ts'
import { claimGuardSql } from './claim-guard.ts'
import type { ClaimGuardOptions, GuardTable } from './claim-guard.ts'
import { decideCore } from './decide.ts'
import { releaseItemSql } from './uses.ts'
import { POLICY_REV } from './policy.ts'
import { account, ceiling, channel, insertGrant, person, resetPermissions, storable } from './test-support.ts'
import { M2_CEILING_LIMITS, OPS, ceilingsArb, ctxArb, grantArb, policyRevArb, recordsArb, unitsArb } from './test-arbitraries.ts'
import { OTHER_CHECK, SHOP as BG_SHOP, bgGrantArb, bgResolvedArb, bgScope, keyOf } from './test-background.ts'
import type { Asker, DecideCtx, DecideFacts, GrantFacts, Origin, Resolved, WriteOperationKey } from './types.ts'

const db = env.DB
/** The claim's clock: `ctxArb`'s `nowMs`, so a grant's expiry is judged at the decision's own time. */
const NOW_MS = 1_800_000_000_000
const ASKER = 'm_claim_asker'
const OTHER = 'm_claim_other'
const CHANNEL = 'C0CLAIM0001'
const ACCOUNT: Record<WriteOperationKey, string> = {
  'shopify.order.tag_add': 'shopify:store', 'slack.channel.post': 'slack:workspace', 'shopify.order.tag_remove': 'shopify:store', 'shopify.draft_order.create': 'shopify:store',
  'shopify.inventory.restock': 'shopify:store', 'shopify.inventory.reduce': 'shopify:store', 'shopify.refund.create': 'shopify:store',
  'mcp.tool.call': 'mcp:notes', // Stage 1 M4-W2: a connection, with no connector_accounts row (writeState)
}
const SHOP = { shop: 'store-a' }
const SCOPE: Record<WriteOperationKey, Record<string, string>> = {
  'shopify.order.tag_add': SHOP, 'slack.channel.post': { channelId: CHANNEL }, 'shopify.order.tag_remove': SHOP, 'shopify.draft_order.create': SHOP,
  'shopify.inventory.restock': SHOP, 'shopify.inventory.reduce': SHOP, 'shopify.refund.create': SHOP,
  'mcp.tool.call': { connection: 'mcp:notes', tool: 'notes_write', defHash: 'a'.repeat(64), policyRev: '4' },
}
const scopeKey = (s: Record<string, string>) => Object.entries(s).map(([k, v]) => `${k}=${v}`).join('&')

interface Row {
  id: string; rev: number; verdict: 'run' | 'ask' | 'exact'; origin: Origin; asked_by: string; approved_by: string | null
  grant_id: string | null; account_id: string; account_gen: number; operation: string; policy_rev: number
  scope_key: string; scope_json: string; records: number; units: number; approver_kind: 'person' | 'admins'
  // Stage 1 M5 (N65): a background row carries the epoch it was made under; a batch is never one.
  kind: 'single' | 'batch'; proactive_epoch: number | null
}
const COLS: readonly (keyof Row)[] = [
  'id', 'rev', 'verdict', 'origin', 'asked_by', 'approved_by', 'grant_id', 'account_id', 'account_gen', 'operation', 'policy_rev', 'scope_key', 'scope_json',
  'records', 'units', 'approver_kind', 'kind', 'proactive_epoch',
]

/**
 * Stage 1 M4-W2: the differential runs with MCP writes on (decideCore has no build switch; the switch is the claim's
 * own check, tested apart below), so a connection's row is judged on the same rules as every other.
 */
async function passes(row: Row, table: GuardTable = OPERATIONS, mcpWritesOn = true, opts: Omit<ClaimGuardOptions, 'mcpWritesOn'> = { nowMs: NOW_MS }): Promise<boolean> {
  const g = claimGuardSql('a', table, { mcpWritesOn, ...opts })
  const n = await db.prepare(`WITH a AS (SELECT ${COLS.map(c => `? AS ${c}`).join(', ')}) SELECT COUNT(*) AS n FROM a WHERE ${g.sql}`)
    .bind(...COLS.map(c => row[c]), ...g.params).first<number>('n')
  return n === 1
}

const rowOf = (r: Resolved, ctx: DecideCtx & { asker: Asker }, over: Partial<Row>): Row => ({
  id: 'ac_claim', rev: 1, verdict: 'ask', origin: ctx.origin, asked_by: ctx.asker.memberId, approved_by: ctx.asker.memberId,
  grant_id: null, account_id: r.accountId, account_gen: r.accountGen, operation: r.operation, policy_rev: r.policyRev,
  scope_key: r.scopeKey, scope_json: JSON.stringify(r.scope), records: r.records, units: r.units, approver_kind: 'person', kind: 'single', proactive_epoch: null, ...over,
})

// ---------- generators: the real operations with made-up flags (the guard reads them from the table it's given, so its
// `memberMay` and effect branches run), random everything else ----------

const NO_EFFECTS = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const
const flagsArb = fc.record({
  memberMay: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  effects: fc.oneof(
    { weight: 3, arbitrary: fc.constant(NO_EFFECTS) },
    { weight: 1, arbitrary: fc.record({ money: fc.boolean(), customer: fc.boolean(), destructive: fc.boolean(), access: fc.boolean(), unreviewed: fc.constant(false as const) }) },
    // Stage 1 M4 (N46): an unreviewed tool's write sets that flag alone (its operation class).
    { weight: 1, arbitrary: fc.constant({ money: false, customer: false, destructive: false, access: false, unreviewed: true } as const) },
  ),
})
const tableArb: fc.Arbitrary<GuardTable> = fc.record({ shop: flagsArb, slack: flagsArb, untag: flagsArb, draft: flagsArb, restock: flagsArb, reduce: flagsArb, refund: flagsArb, mcp: flagsArb })
  .map(({ shop, slack, untag, draft, restock, reduce, refund, mcp }) => ({
    'shopify.order.tag_add': { connector: 'shopify', ...shop },
    'slack.channel.post': { connector: 'slack', ...slack },
    'shopify.order.tag_remove': { connector: 'shopify', ...untag },
    'shopify.draft_order.create': { connector: 'shopify', ...draft },
    'shopify.inventory.restock': { connector: 'shopify', ...restock },
    'shopify.inventory.reduce': { connector: 'shopify', ...reduce },
    'shopify.refund.create': { connector: 'shopify', ...refund },
    // Stage 1 M4-W2: the table row. Its flags drawn like the rest, so every branch runs on a connection's row too.
    'mcp.tool.call': { connector: 'mcp', ...mcp },
  }))
const resolvedArb = (table: GuardTable): fc.Arbitrary<Resolved> => fc.record({
  operation: fc.constantFrom(...OPS),
  accountGen: fc.constantFrom(1_000, 2_000),
  records: recordsArb,
  units: unitsArb,
  policyRev: policyRevArb,
}).map(x => {
  const e = table[x.operation]
  const scope = SCOPE[x.operation]
  return { ...x, accountId: ACCOUNT[x.operation], scope, scopeKey: scopeKey(scope), effects: { ...e.effects }, memberMay: e.memberMay, args: {}, payloadHash: '0'.repeat(64) }
})
const caseArb = tableArb.chain(table => fc.tuple(resolvedArb(table), ctxArb(ASKER, false)).chain(([r, ctx]) => ceilingsArb(r.operation).chain(ceilings => fc.record({
  table: fc.constant(table),
  r: fc.constant(r),
  ctx: fc.constant(ctx as DecideCtx & { asker: Asker }),
  ceilings: fc.constant(ceilings),
  grants: fc.integer({ min: 0, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => grantArb(r, ceilings, ctx.asker, i, { other: OTHER })))),
}))))

async function writeState(c: { r: Resolved; ctx: DecideCtx & { asker: Asker }; ceilings: DecideFacts['ceiling']; grants: GrantFacts[] }): Promise<void> {
  await resetPermissions(db)
  await person(db, ASKER, c.ctx.asker.role)
  await person(db, OTHER, 'admin')
  for (const op of OPS) if (c.ceilings[op]) await ceiling(db, op, c.ceilings[op]!)
  // Stage 1 M4-W2: a connection's write has no connector_accounts row (its account is the hub's), so none is written.
  if (!c.r.accountId.startsWith('mcp:')) await account(db, c.r.accountId, c.r.accountGen)
  await channel(db, CHANNEL, 'claims', OTHER)
  for (const g of c.grants) await insertGrant(db, g)
}

const useFor = (actionId: string, grantId: string) =>
  db.prepare("INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms) VALUES (? || '#1', ?, 1, ?, '2026-11-26', 1, 1)").bind(actionId, actionId, grantId).run()

beforeEach(() => resetPermissions(db))

describe('claimGuardSql agrees with decideCore', () => {
  it('D1: a grant-backed row passes exactly when decideCore, given that grant, runs with it', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, async raw => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      for (const [i, g] of c.grants.entries()) {
        const id = `ac_claim_${i}`
        await useFor(id, g.id)
        const v = decideCore({ ceiling: c.ceilings, grants: [g], allowOnceCount: 0 }, c.ctx, c.r)
        const want = v.verdict === 'run' && v.grantId === g.id
        const got = await passes(rowOf(c.r, c.ctx, { id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` }), c.table)
        tally.push(`${want}/${got}`)
        expect(got).toBe(want)
      }
    }), { numRuns: 150 })
    // The generator draws both answers (a property that only ever sees `false` proves nothing).
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
  })

  it('D2: a person-approved row passes exactly when decideCore doesn\'t refuse and its policy is current', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, async raw => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      const v = decideCore({ ceiling: c.ceilings, grants: c.grants, allowOnceCount: 0 }, c.ctx, c.r)
      const want = v.verdict !== 'refuse' && c.r.policyRev === POLICY_REV
      const verdict = v.verdict === 'refuse' ? 'ask' : v.verdict === 'run' ? 'ask' : v.verdict
      // Stage 1 M3-X: the row the decision makes, approved by who may approve it (an admins card by an active admin).
      const admins = v.verdict === 'exact' && v.approver === 'admins'
      const got = await passes(rowOf(c.r, c.ctx, { verdict, ...(admins ? { approver_kind: 'admins', approved_by: OTHER } : {}) }), c.table)
      tally.push(`${want}/${got}${admins ? '/admins' : ''}`)
      expect(got).toBe(want)
    }), { numRuns: 150 })
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
    expect(tally).toContain('true/true/admins')
  })

  it('D5: an admins row passes exactly when decideCore doesn\'t refuse and an active admin approved it', async () => {
    const APPROVERS = ['other_admin', 'other_member', 'other_removed', 'asker', 'nobody'] as const
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, fc.constantFrom(...APPROVERS), async (raw, who) => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      if (who === 'other_member') await person(db, OTHER, 'member')
      if (who === 'other_removed') await person(db, OTHER, 'admin', 'removed')
      const v = decideCore({ ceiling: c.ceilings, grants: c.grants, allowOnceCount: 0 }, c.ctx, c.r)
      const approvedBy = who === 'nobody' ? null : who === 'asker' ? ASKER : OTHER
      const byAdmin = who === 'other_admin' || (who === 'asker' && c.ctx.asker.role === 'admin')
      const want = v.verdict !== 'refuse' && c.r.policyRev === POLICY_REV && byAdmin
      const got = await passes(rowOf(c.r, c.ctx, { verdict: 'exact', approver_kind: 'admins', approved_by: approvedBy }), c.table)
      tally.push(`${want}/${got}`)
      expect(got, who).toBe(want)
      // Never grant-backed: the same row naming a grant (its use reserved) fails, whoever approved it.
      for (const g of c.grants) {
        await useFor(`ac_claim_adm_${g.id}`, g.id)
        expect(await passes(rowOf(c.r, c.ctx, { id: `ac_claim_adm_${g.id}`, verdict: 'run', approver_kind: 'admins', grant_id: g.id, approved_by: `grant:${g.id}` }), c.table)).toBe(false)
      }
      // A member's call their role can't approve never passes as a person row, whoever approved it.
      if (c.ctx.asker.role === 'member' && !c.r.memberMay) {
        expect(await passes(rowOf(c.r, c.ctx, { verdict: 'exact', approved_by: approvedBy }), c.table)).toBe(false)
      }
    }), { numRuns: 150 })
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
  })
})

describe('the claim\'s own checks (D3)', () => {
  const r: Resolved = {
    operation: 'slack.channel.post', args: {}, accountId: 'slack:workspace', accountGen: 2_000, scope: { channelId: CHANNEL },
    scopeKey: `channelId=${CHANNEL}`, records: 1, units: 1, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false },
    memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
  const grant: GrantFacts = {
    id: 'pg_claimUnitAAAAAAAAAAAAAA', holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null, runsIn: 'all', expiresAtMs: null,
  }
  const runRow = rowOf(r, ctx, { verdict: 'run', grant_id: grant.id, approved_by: `grant:${grant.id}` })
  const personRow = rowOf(r, ctx, {})
  beforeEach(async () => {
    await writeState({ r, ctx, ceilings: { 'slack.channel.post': { enabled: true, perDayMax: 5, loweredRev: 1, ...M2_CEILING_LIMITS } }, grants: [grant] })
    await useFor(runRow.id, grant.id)
  })

  it('passes both rows as set up', async () => {
    expect(await passes(runRow)).toBe(true)
    expect(await passes(personRow)).toBe(true)
  })

  it('fails once the asker is removed', async () => {
    await person(db, ASKER, 'member', 'removed')
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(false)
  })

  it('fails once the account is reconnected (a new generation) or disconnected', async () => {
    await account(db, r.accountId, r.accountGen + 1)
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(false)
    await account(db, r.accountId, r.accountGen)
    await db.prepare('UPDATE connector_accounts SET disconnected_at_ms = ? WHERE account_id = ?').bind(r.accountGen + 5, r.accountId).run()
    expect(await passes(personRow)).toBe(false)
  })

  it('fails once the channel is no longer listed', async () => {
    await db.prepare('UPDATE notify_channels SET removed_at_ms = 5, removed_by = ? WHERE channel_id = ?').bind(OTHER, CHANNEL).run()
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(false)
  })

  it('fails a grant-backed row whose use is released or missing, or that is a routine\'s', async () => {
    expect(await passes({ ...runRow, id: 'ac_claim_nouse' })).toBe(false)
    expect(await passes({ ...runRow, rev: 2 })).toBe(false)
    expect(await passes({ ...runRow, origin: 'routine' })).toBe(false)
    await db.prepare("UPDATE permission_uses SET released_at_ms = 5, release_reason = 'undone' WHERE action_id = ?").bind(runRow.id).run()
    expect(await passes(runRow)).toBe(false)
  })

  it('fails a person-approved row whose approver is gone or isn\'t a member at all', async () => {
    expect(await passes({ ...personRow, approved_by: 'm_nobody' })).toBe(false)
    expect(await passes({ ...personRow, approved_by: null })).toBe(false)
  })
})

describe('the guard\'s own grant checks, every perturbation (review round 2: sampling caught some only 1 run in 3 or 4)', () => {
  const PERTURB = ['none', 'holder_other', 'holder_brand_member', 'holder_brand_admin', 'account', 'gen', 'operation', 'scope', 'policy', 'role', 'ceiling', 'revoked'] as const
  const base: Resolved = {
    operation: 'shopify.order.tag_add', args: {}, accountId: 'shopify:store', accountGen: 1_000, scope: { shop: 'store-a' }, scopeKey: 'shop=store-a',
    records: 1, units: 1, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  it('passes a grant-backed row exactly when the one grant still covers the asker', async () => {
    let n = 0
    for (const p of PERTURB) for (const askerRole of ['member', 'admin'] as const) for (const mineRole of ['member', 'admin'] as const) {
      const ctx = { asker: { memberId: ASKER, role: askerRole }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
      const g: GrantFacts = {
        id: `pg_claimTable${String(++n).padStart(9, '0')}`, holder: `member:${ASKER}`, accountId: base.accountId, accountGen: base.accountGen,
        operation: base.operation, scopeKey: base.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: mineRole, ceilingRev: 1, revokedAtMs: null, runsIn: 'all', expiresAtMs: null,
      }
      const grant: GrantFacts = (({
        none: g, holder_other: { ...g, holder: `member:${OTHER}` }, holder_brand_member: { ...g, holder: 'brand', grantedRole: 'member' },
        holder_brand_admin: { ...g, holder: 'brand', grantedRole: 'admin' }, account: { ...g, accountId: 'shopify:other' }, gen: { ...g, accountGen: 1_001 },
        operation: { ...g, operation: 'slack.channel.post' }, scope: { ...g, scopeKey: 'shop=store-b' }, policy: { ...g, policyRev: POLICY_REV + 1 },
        role: { ...g, grantedRole: 'admin' }, ceiling: { ...g, ceilingRev: 2 }, revoked: { ...g, revokedAtMs: 5 },
      }) satisfies Record<(typeof PERTURB)[number], GrantFacts>)[p]
      // Both operations enabled at the same revision, so the `operation` perturbation is caught by the operation check
      // itself, not by a missing ceiling row.
      const both = { enabled: true, perDayMax: 50, loweredRev: 1, ...M2_CEILING_LIMITS }
      await writeState({ r: base, ctx, ceilings: { 'shopify.order.tag_add': both, 'slack.channel.post': both }, grants: [grant] })
      const id = `ac_claim_t${n}`
      await useFor(id, grant.id)
      const covers = p === 'none' ? askerRole === 'admin' || mineRole === 'member' : p === 'holder_brand_admin' || (p === 'role' && askerRole === 'admin')
      expect(await passes(rowOf(base, ctx, { id, verdict: 'run', grant_id: grant.id, approved_by: `grant:${grant.id}` })), `${p} ${askerRole} ${mineRole}`).toBe(covers)
    }
    expect(n).toBe(PERTURB.length * 4)
  })
})

describe('an admins card at the claim (D5, Stage 1 M3-X)', () => {
  const r: Resolved = {
    operation: 'shopify.order.tag_add', args: {}, accountId: 'shopify:store', accountGen: 1_000, scope: { shop: 'store-a' }, scopeKey: 'shop=store-a',
    records: 1, units: 1, effects: { money: true, customer: true, destructive: false, access: false, unreviewed: false }, memberMay: false, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  // Made-up flags for a real key: money and customer, admins only (the guard reads them from the table it's given).
  const table: GuardTable = { ...OPERATIONS, [r.operation]: { connector: 'shopify', memberMay: false, effects: r.effects } }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
  const row = rowOf(r, ctx, { id: 'ac_claim_admins', verdict: 'exact', approver_kind: 'admins', approved_by: OTHER })
  beforeEach(() => writeState({ r, ctx, ceilings: { [r.operation]: { enabled: true, perDayMax: 50, loweredRev: 1, ...M2_CEILING_LIMITS } }, grants: [] }))

  it('decideCore makes it, and it passes while its approving admin is an active admin', async () => {
    expect(decideCore({ ceiling: { [r.operation]: { enabled: true, perDayMax: 50, loweredRev: 1, ...M2_CEILING_LIMITS } }, grants: [], allowOnceCount: 0 }, ctx, r))
      .toEqual({ verdict: 'exact', guardrail: 'money', approver: 'admins' })
    expect(await passes(row, table)).toBe(true)
  })

  it('an admin demoted during the hold stops it; promoted again, it passes', async () => {
    await person(db, OTHER, 'member')
    expect(await passes(row, table)).toBe(false)
    await person(db, OTHER, 'admin')
    expect(await passes(row, table)).toBe(true)
  })

  it('an approving admin removed during the hold stops it', async () => {
    await person(db, OTHER, 'admin', 'removed')
    expect(await passes(row, table)).toBe(false)
  })

  it('never passes approved by its member asker, as a person row, or with no approver', async () => {
    expect(await passes({ ...row, approved_by: ASKER }, table)).toBe(false)
    expect(await passes({ ...row, approver_kind: 'person' }, table)).toBe(false)
    expect(await passes({ ...row, approver_kind: 'person', approved_by: ASKER }, table)).toBe(false)
    expect(await passes({ ...row, approved_by: null }, table)).toBe(false)
  })

  it('its asker removed stops it', async () => {
    await person(db, ASKER, 'member', 'removed')
    expect(await passes(row, table)).toBe(false)
  })
})

describe('the guard\'s limits (D4, Stage 1 M3-L)', () => {
  const r: Resolved = {
    operation: 'shopify.order.tag_add', args: {}, accountId: 'shopify:store', accountGen: 1_000, scope: { shop: 'store-a' }, scopeKey: 'shop=store-a',
    records: 3, units: 3, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
  const grant: GrantFacts = {
    id: 'pg_claimLimitsAAAAAAAAAAAA', holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 50, unitsMax: 3, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null, runsIn: 'all', expiresAtMs: null,
  }
  const open = { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 3, bulkThreshold: 3, batchMax: 500, rev: 1 }
  const runRow = rowOf(r, ctx, { id: 'ac_claim_lim', verdict: 'run', grant_id: grant.id, approved_by: `grant:${grant.id}` })
  const personRow = rowOf(r, ctx, { id: 'ac_claim_lim_p' })
  const set = (over: Partial<typeof open>) => ceiling(db, r.operation, { ...open, ...over })
  beforeEach(async () => {
    await writeState({ r, ctx, ceilings: { [r.operation]: open }, grants: [grant] })
    await db.prepare("INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms) VALUES (? || '#1', ?, 1, ?, '2026-11-26', 3, 1)")
      .bind(runRow.id, runRow.id, grant.id).run()
  })

  it('passes both rows at the limits exactly', async () => {
    expect(await passes(runRow)).toBe(true)
    expect(await passes(personRow)).toBe(true)
    // decideCore agrees: the call runs under the grant.
    expect(decideCore({ ceiling: { [r.operation]: open }, grants: [grant], allowOnceCount: 0 }, ctx, r)).toEqual({ verdict: 'run', grantId: grant.id })
  })

  it('a ceiling largest call lowered during the hold fails both rows; raised again, both pass', async () => {
    await set({ unitsMax: 2 })
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(false)
    await set({ unitsMax: 3 })
    expect(await passes(runRow)).toBe(true)
    expect(await passes(personRow)).toBe(true)
  })

  it('a bulk threshold lowered below the row\'s records fails the grant-backed row only (a person approved the other)', async () => {
    await set({ bulkThreshold: 2 })
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(true)
  })

  it('a grant whose own largest call is below the row\'s units fails the grant-backed row', async () => {
    await db.prepare('UPDATE permission_grants SET units_max = 2 WHERE id = ?').bind(grant.id).run()
    expect(await passes(runRow)).toBe(false)
    expect(await passes(personRow)).toBe(true)
  })

  it('a batch item\'s release gives units back but leaves the use, so the claim stands', async () => {
    expect((await db.prepare(releaseItemSql({ actionId: runRow.id, actionRev: 1, n: 1, units: 1, reason: 'failed', atMs: 5 }).sql)
      .bind(...releaseItemSql({ actionId: runRow.id, actionRev: 1, n: 1, units: 1, reason: 'failed', atMs: 5 }).params).run()).meta.changes).toBe(1)
    expect(await passes(runRow)).toBe(true)
  })
})

describe('a connection\'s write at the claim (Stage 1 M4-W2, N46)', () => {
  const r: Resolved = {
    operation: 'mcp.tool.call', args: {}, accountId: 'mcp:notes', accountGen: 3_000, scope: SCOPE['mcp.tool.call'], scopeKey: scopeKey(SCOPE['mcp.tool.call']),
    records: 1, units: 1, effects: { ...OPERATIONS['mcp.tool.call'].effects }, memberMay: false, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
  const open = { enabled: true, perDayMax: 50, loweredRev: 1, ...M2_CEILING_LIMITS }
  const row = rowOf(r, ctx, { id: 'ac_claim_mcp', verdict: 'exact', approver_kind: 'admins', approved_by: OTHER })
  beforeEach(() => writeState({ r, ctx, ceilings: { 'mcp.tool.call': open }, grants: [] }))

  it('decideCore makes a member\'s call an admins card naming `unreviewed`; it passes with MCP writes on and no connector_accounts row', async () => {
    expect(decideCore({ ceiling: { 'mcp.tool.call': open }, grants: [], allowOnceCount: 0 }, ctx, r)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'admins' })
    expect((await db.prepare('SELECT COUNT(*) AS n FROM connector_accounts WHERE account_id = ?').bind(r.accountId).first<number>('n'))).toBe(0)
    expect(await passes(row)).toBe(true)
  })

  it('with MCP writes off (the default, and every deployable build) it never passes, its ceiling row on or not', async () => {
    expect(await passes(row, OPERATIONS, false)).toBe(false)
    const g = claimGuardSql('a')
    expect(g.params).toContain(0)
    const n = await db.prepare(`WITH a AS (SELECT ${COLS.map(c => `? AS ${c}`).join(', ')}) SELECT COUNT(*) AS n FROM a WHERE ${g.sql}`)
      .bind(...COLS.map(c => row[c]), ...g.params).first<number>('n')
    expect(n).toBe(0)
    // The other operations don't read the switch: a Shopify row passes either way.
    const tag: Resolved = { ...r, operation: 'shopify.order.tag_add', accountId: 'shopify:store', accountGen: 1_000, scope: SHOP, scopeKey: scopeKey(SHOP), effects: { ...OPERATIONS['shopify.order.tag_add'].effects }, memberMay: true }
    await writeState({ r: tag, ctx, ceilings: { 'shopify.order.tag_add': open }, grants: [] })
    expect(await passes(rowOf(tag, ctx, {}), OPERATIONS, false)).toBe(true)
  })

  it('a member\'s row as a person card, a grant-backed row and a member approver never pass', async () => {
    expect(await passes({ ...row, approver_kind: 'person', approved_by: ASKER })).toBe(false)
    await person(db, OTHER, 'member')
    expect(await passes(row)).toBe(false)
    await person(db, OTHER, 'admin')
    expect(await passes({ ...row, verdict: 'run', grant_id: 'pg_none', approved_by: 'grant:pg_none' })).toBe(false)
  })

  it('no grant ever covers it: a covering grant and its use, held by an admin asker, still don\'t pass the claim', async () => {
    const adminCtx = { ...ctx, asker: { memberId: ASKER, role: 'admin' as const } }
    await person(db, ASKER, 'admin')
    const g: GrantFacts = {
      id: 'pg_claimMcpAAAAAAAAAAAAAAA', holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
      scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null, runsIn: 'all', expiresAtMs: null,
    }
    await insertGrant(db, g)
    const runRow = rowOf(r, adminCtx, { id: 'ac_claim_mcp_g', verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` })
    await useFor(runRow.id, g.id)
    expect(decideCore({ ceiling: { 'mcp.tool.call': open }, grants: [g], allowOnceCount: 0 }, adminCtx, r)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' })
    expect(await passes(runRow)).toBe(false)
    // The control: the same grant-backed row of an operation with no flag passes (the grant branch is live here).
    const table: GuardTable = { ...OPERATIONS, 'mcp.tool.call': { connector: 'mcp', memberMay: true, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false } } }
    expect(await passes(runRow, table)).toBe(true)
  })
})

// ---------- Stage 1 M5-G1a: background rows (N63, N65) ----------
// A background row carries `proactive_epoch` (stored `origin = 'routine'`, `asked_by = 'm_system'`). Invariants, written
// before the code:
//  D6. a grant-backed background row passes exactly when `decideCore` (origin `proactive`), given that one grant, runs
//      with it, and the build has Proactive on, the brand's switch is on at the row's epoch and it isn't quiet hours;
//  D7. an Admins card for a background request, approved by someone, passes exactly when the decision with no grant
//      doesn't refuse (a grant made after the card doesn't change a person's yes), its policy is current, the build and
//      the switch are on at its epoch, and an active Admin approved it, quiet hours or not;
//  D8. a chat's grant-backed row passes exactly when `decideCore` (origin `chat`), given that one grant, runs with it:
//      so a background grant never backs a chat's row.
// The scope's shape is fixed at the request (the payload hash binds it) and `decideCore` checks it there; the claim checks
// its form only (a check and the tags present), so these draw well-formed background scopes.
describe('claimGuardSql on background rows agrees with decideCore (M5-G1a)', () => {
  const EPOCH = 7
  const ADMIN = OTHER
  const GATES = ['on', 'on', 'on', 'on', 'on', 'on', 'on', 'on', 'off', 'absent', 'other_epoch', 'corrupt_budget', 'corrupt_setter'] as const
  type GateState = (typeof GATES)[number]
  async function gate(state: GateState): Promise<void> {
    await db.prepare('DELETE FROM proactive_gate').run()
    if (state === 'absent') return
    const budget = state === 'corrupt_budget' ? 5_000_000 : 100_000_000
    const setter = state === 'corrupt_setter' ? 'nobody' : ADMIN
    await db.prepare(
      `INSERT INTO proactive_gate (id, enabled, epoch, budget_micro, budget_set_by, quiet_from, quiet_to, brief_at, rev, updated_by, updated_at_ms)
       VALUES (1, ?, ?, ?, ?, '20:00', '07:00', '07:30', 1, ?, 1)`,
    ).bind(state === 'off' ? 0 : 1, state === 'other_epoch' ? EPOCH + 1 : EPOCH, budget, setter, ADMIN).run()
  }
  const gateOk = (s: GateState) => s === 'on'

  const bgCase = tableArb.chain(table => bgResolvedArb(op => fc.constant({ ...table[op].effects })).filter(c => c.scoping === 'background').chain(c =>
    ceilingsArb(c.r.operation).chain(ceilings => fc.record({
      table: fc.constant(table),
      c: fc.constant(c),
      ceilings: fc.constant(ceilings),
      grants: fc.integer({ min: 1, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => bgGrantArb(c, ceilings, i)))),
      gate: fc.constantFrom(...GATES),
      buildOn: fc.constantFrom(true, true, true, true, true, false),
      quiet: fc.constantFrom(false, false, true),
      clean: fc.boolean(),
    })))).map(({ clean, ...x }) => {
      // Half the cases are a clean `tag_add` (no flag, one order, an open ceiling, the current policy), so the passing
      // side of each rule is drawn often; the rest keep every drawn flag and limit.
      if (!clean || x.c.r.operation !== 'shopify.order.tag_add') return x
      const op = 'shopify.order.tag_add' as const
      return {
        ...x,
        table: { ...x.table, [op]: { ...x.table[op], effects: NO_EFFECTS } },
        c: { ...x.c, r: { ...x.c.r, records: 1, units: 1, policyRev: POLICY_REV, effects: { ...NO_EFFECTS } } },
        ceilings: { ...x.ceilings, [op]: { enabled: true, perDayMax: 50, loweredRev: x.ceilings[op]?.loweredRev ?? 1, unitsMax: 5, bulkThreshold: 5, batchMax: 500, rev: 1 } },
      }
    })

  async function writeBg(x: { c: { r: Resolved }; ceilings: DecideFacts['ceiling']; grants: GrantFacts[]; gate: GateState }): Promise<void> {
    await resetPermissions(db)
    await person(db, ADMIN, 'admin')
    await person(db, ASKER, 'admin')
    // test-background.ts's `member_holder` grant is held by this member.
    await person(db, 'm_asker', 'admin')
    for (const op of OPS) if (x.ceilings[op]) await ceiling(db, op, x.ceilings[op]!)
    await account(db, x.c.r.accountId, x.c.r.accountGen)
    for (const g of x.grants) await insertGrant(db, g)
    await gate(x.gate)
  }
  const bgRow = (r: Resolved, over: Partial<Row>): Row => ({
    id: 'ac_bg', rev: 1, verdict: 'ask', origin: 'routine', asked_by: 'm_system', approved_by: null, grant_id: null, account_id: r.accountId,
    account_gen: r.accountGen, operation: r.operation, policy_rev: r.policyRev, scope_key: r.scopeKey, scope_json: JSON.stringify(r.scope),
    records: r.records, units: r.units, approver_kind: 'person', kind: 'single', proactive_epoch: EPOCH, ...over,
  })
  const bgCtx = { asker: null, origin: 'proactive' as const, chatId: 'c_bg', nowMs: NOW_MS }
  /** `useFor`, under a name the hooks lint rule doesn't read as a React hook inside a plain helper. */
  const reserveFor = useFor

  it('D6: a grant-backed background row passes exactly when decideCore runs with that grant, the switch is on at its epoch and it isn\'t quiet', async () => {
    const tally: string[] = []
    // Biased toward the edges the pinned cases name (#842 review): a brand grant made under a member role, and a claim
    // clock exactly at a grant's expiry or one moment before it.
    const edges = fc.record({ memberRole: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), clock: fc.constantFrom('now', 'now', 'at_expiry', 'before_expiry') })
    await fc.assert(fc.asyncProperty(bgCase, edges, async (raw, e) => {
      const drawn = raw.grants.map((g, i) => (e.memberRole[i] && g.p === 'none' ? { ...g, grantedRole: 'member' as const } : g))
      const x = { ...raw, grants: storable(drawn) }
      await writeBg(x)
      for (const [i, g] of x.grants.entries()) {
        const id = `ac_bg_${i}`
        await useFor(id, g.id)
        const nowMs = g.expiresAtMs === null || e.clock === 'now' ? NOW_MS : e.clock === 'at_expiry' ? g.expiresAtMs : g.expiresAtMs - 1
        const v = decideCore({ ceiling: x.ceilings, grants: [g], allowOnceCount: 0 }, { ...bgCtx, nowMs }, x.c.r)
        const want = v.verdict === 'run' && v.grantId === g.id && gateOk(x.gate) && x.buildOn && !x.quiet
        const got = await passes(bgRow(x.c.r, { id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` }), x.table, true,
          { nowMs, proactive: { buildOn: x.buildOn, quiet: x.quiet } })
        const edge = g.grantedRole === 'member' ? '/member_role' : nowMs === g.expiresAtMs ? '/at_expiry' : ''
        tally.push(`${want}/${got}${edge}`)
        expect(got, JSON.stringify({ g, nowMs, gate: x.gate, buildOn: x.buildOn, quiet: x.quiet })).toBe(want)
      }
    }), { numRuns: 400 })
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
    // The edges were drawn, and each refused.
    expect(tally).toContain('false/false/member_role')
    expect(tally).toContain('false/false/at_expiry')
  })

  it('D7: an Admins card passes exactly when the decision allows a card, the switch is on at its epoch and an active Admin approved it', async () => {
    const APPROVERS = ['admin', 'admin', 'admin', 'admin', 'member', 'removed', 'nobody'] as const
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(bgCase, fc.constantFrom(...APPROVERS), async (raw, who) => {
      const x = { ...raw, grants: storable(raw.grants) }
      await writeBg(x)
      if (who === 'member') await person(db, ADMIN, 'member')
      if (who === 'removed') await person(db, ADMIN, 'admin', 'removed')
      const v = decideCore({ ceiling: x.ceilings, grants: [], allowOnceCount: 0 }, bgCtx, x.c.r)
      const want = v.verdict !== 'refuse' && x.c.r.policyRev === POLICY_REV && gateOk(x.gate) && x.buildOn && who === 'admin'
      const got = await passes(bgRow(x.c.r, { approver_kind: 'admins', approved_by: who === 'nobody' ? null : ADMIN }), x.table, true,
        { nowMs: NOW_MS, proactive: { buildOn: x.buildOn, quiet: x.quiet } })
      tally.push(`${want}/${got}${x.quiet ? '/quiet' : ''}`)
      expect(got, JSON.stringify({ who, gate: x.gate, buildOn: x.buildOn })).toBe(want)
      // Never as a person card: a background row with no grant passes only as an Admins card.
      expect(await passes(bgRow(x.c.r, { approved_by: ADMIN }), x.table, true, { nowMs: NOW_MS, proactive: { buildOn: x.buildOn, quiet: x.quiet } })).toBe(false)
    }), { numRuns: 400 })
    expect(tally).toContain('true/true')
    expect(tally).toContain('true/true/quiet')
    expect(tally).toContain('false/false')
  })

  it('D8: a chat\'s grant-backed row passes exactly when decideCore runs the chat\'s call with that grant (never a background grant)', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(bgCase, async raw => {
      // A Slack post's claim also needs its channel listed (not a fact `decideCore` reads; D1 to D5 cover it): left out here.
      fc.pre(raw.c.r.operation !== 'slack.channel.post')
      // Every other grant made for `all` instead, so both kinds are drawn often on the same keys.
      const x = { ...raw, grants: storable(raw.grants.map((g, i) => (i % 2 === 0 ? { ...g, runsIn: 'all' as const } : g))) }
      await writeBg(x)
      const ctx = { asker: { memberId: ASKER, role: 'admin' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: NOW_MS }
      for (const [i, g] of x.grants.entries()) {
        const id = `ac_bgchat_${i}`
        await useFor(id, g.id)
        const v = decideCore({ ceiling: x.ceilings, grants: [g], allowOnceCount: 0 }, ctx, x.c.r)
        const want = v.verdict === 'run' && v.grantId === g.id
        const got = await passes(rowOf(x.c.r, ctx, { id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` }), x.table, true,
          { nowMs: NOW_MS, proactive: { buildOn: true, quiet: false } })
        tally.push(`${want}/${got}/${g.runsIn}`)
        expect(got, JSON.stringify(g)).toBe(want)
        if (g.runsIn === 'background') expect(got).toBe(false)
      }
    }), { numRuns: 300 })
    expect(tally).toContain('true/true/all')
    expect(tally).toContain('false/false/background')
  })

  // The plants, pinned (N72), each beside its control.
  describe('the G1a claim plants, pinned', () => {
    const tags = ['vip']
    const r: Resolved = {
      operation: 'shopify.order.tag_add', args: { orderIds: ['gid://shopify/Order/1'], tags }, accountId: 'shopify:store', accountGen: 1_000,
      scope: bgScope(tags), scopeKey: keyOf(bgScope(tags)), records: 1, units: 1,
      effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
    }
    const g: GrantFacts = {
      id: 'pg_bgClaimAAAAAAAAAAAAAA', holder: 'brand', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation, scopeKey: r.scopeKey,
      perDay: 50, unitsMax: 5, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null, runsIn: 'background', expiresAtMs: NOW_MS + 1,
    }
    const open = { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 5, bulkThreshold: 5, batchMax: 500, rev: 1 }
    const ON = { nowMs: NOW_MS, proactive: { buildOn: true, quiet: false } }
    const runRow = bgRow(r, { id: 'ac_bg_pin', verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` })
    const cardRow = bgRow(r, { id: 'ac_bg_card', approver_kind: 'admins', approved_by: ADMIN })
    async function setup(grant: Partial<GrantFacts> = {}, state: GateState = 'on'): Promise<void> {
      await writeBg({ c: { r }, ceilings: { [r.operation]: open }, grants: [{ ...g, ...grant }], gate: state })
      await reserveFor(runRow.id, g.id)
    }

    it('control: the grant path and an Admin\'s card both pass with the switch on at the row\'s epoch', async () => {
      await setup()
      expect(await passes(runRow, OPERATIONS, true, ON)).toBe(true)
      expect(await passes(cardRow, OPERATIONS, true, ON)).toBe(true)
    })
    it('the claim without the epoch: another epoch, the switch off, no row or a corrupt row stop both paths', async () => {
      for (const state of ['other_epoch', 'off', 'absent', 'corrupt_budget', 'corrupt_setter'] as const) {
        await setup({}, state)
        expect(await passes(runRow, OPERATIONS, true, ON), state).toBe(false)
        expect(await passes(cardRow, OPERATIONS, true, ON), state).toBe(false)
      }
    })
    it('the build switch: left out or off, no background row passes, whatever the brand\'s switch says', async () => {
      await setup()
      for (const opts of [{ nowMs: NOW_MS }, { nowMs: NOW_MS, proactive: { buildOn: false, quiet: false } }]) {
        expect(await passes(runRow, OPERATIONS, true, opts)).toBe(false)
        expect(await passes(cardRow, OPERATIONS, true, opts)).toBe(false)
      }
    })
    it('quiet hours stop the grant path, not an Admin\'s answer', async () => {
      await setup()
      const quiet = { nowMs: NOW_MS, proactive: { buildOn: true, quiet: true } }
      expect(await passes(runRow, OPERATIONS, true, quiet)).toBe(false)
      expect(await passes(cardRow, OPERATIONS, true, quiet)).toBe(true)
    })
    it('an expired grant stops the claim: at its expiry, after it, and when the claim has no clock', async () => {
      await setup()
      expect(await passes(runRow, OPERATIONS, true, { ...ON, nowMs: NOW_MS + 1 })).toBe(false)
      expect(await passes(runRow, OPERATIONS, true, { ...ON, nowMs: NOW_MS + 2 })).toBe(false)
      expect(await passes(runRow, OPERATIONS, true, { proactive: ON.proactive })).toBe(false)
      expect(await passes(runRow, OPERATIONS, true, ON)).toBe(true)
    })
    it('a member grant, an `all` grant or a grant a member role made never backs a background row', async () => {
      for (const over of [{ holder: `member:${ASKER}` }, { runsIn: 'all' as const }, { grantedRole: 'member' as const }]) {
        await setup(over)
        expect(await passes(runRow, OPERATIONS, true, ON), JSON.stringify(over)).toBe(false)
      }
    })
    it('a background grant never backs a chat\'s row; the same grant made for `all` does', async () => {
      const ctx = { asker: { memberId: ASKER, role: 'admin' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: NOW_MS }
      const chatRow = rowOf(r, ctx, { id: runRow.id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` })
      await setup()
      expect(await passes(chatRow, OPERATIONS, true, ON)).toBe(false)
      await setup({ runsIn: 'all' })
      expect(await passes(chatRow, OPERATIONS, true, ON)).toBe(true)
    })
    it('another tag or check is not covered', async () => {
      for (const scope of [bgScope(['vip', 'rush']), bgScope(['rush']), bgScope(tags, OTHER_CHECK)]) {
        await setup()
        expect(await passes({ ...runRow, scope_key: keyOf(scope), scope_json: JSON.stringify(scope) }, OPERATIONS, true, ON)).toBe(false)
      }
    })
    it('a batch or a collection never passes, by either path', async () => {
      await setup()
      expect(await passes({ ...runRow, kind: 'batch' }, OPERATIONS, true, ON)).toBe(false)
      expect(await passes({ ...cardRow, kind: 'batch' }, OPERATIONS, true, ON)).toBe(false)
    })
    it('a guarded or ungrantable operation never passes, even approved by an Admin', async () => {
      await setup()
      expect(await passes({ ...cardRow, records: 6 }, OPERATIONS, true, ON)).toBe(false)
      const guarded: GuardTable = { ...OPERATIONS, 'shopify.order.tag_add': { ...OPERATIONS['shopify.order.tag_add'], effects: { ...NO_EFFECTS, customer: true } } }
      expect(await passes(cardRow, guarded, true, ON)).toBe(false)
      await writeBg({ c: { r: { ...r, operation: 'shopify.order.tag_remove' } }, ceilings: { 'shopify.order.tag_remove': open }, grants: [], gate: 'on' })
      expect(await passes({ ...cardRow, operation: 'shopify.order.tag_remove' }, OPERATIONS, true, ON)).toBe(false)
    })
    it('an Admins card approved by a member, a removed Admin or no one never passes; a person card never does', async () => {
      await setup()
      await person(db, ASKER, 'member')
      expect(await passes({ ...cardRow, approved_by: ASKER }, OPERATIONS, true, ON)).toBe(false)
      expect(await passes({ ...cardRow, approved_by: null }, OPERATIONS, true, ON)).toBe(false)
      expect(await passes({ ...cardRow, approver_kind: 'person' }, OPERATIONS, true, ON)).toBe(false)
      await person(db, ADMIN, 'admin', 'removed')
      expect(await passes(cardRow, OPERATIONS, true, ON)).toBe(false)
    })
    it('a background row without a check or tags in its scope never passes', async () => {
      await setup({ scopeKey: `shop=${BG_SHOP}` })
      expect(await passes({ ...cardRow, scope_key: `shop=${BG_SHOP}`, scope_json: JSON.stringify({ shop: BG_SHOP }) }, OPERATIONS, true, ON)).toBe(false)
      expect(await passes({ ...runRow, scope_key: `shop=${BG_SHOP}`, scope_json: JSON.stringify({ shop: BG_SHOP }) }, OPERATIONS, true, ON)).toBe(false)
    })
  })
})
