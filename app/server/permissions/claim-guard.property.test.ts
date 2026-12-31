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
// D1 and D2 run over drawn limits (the ceiling's largest call and bulk threshold, the grant's
// largest call, the row's units), so the guard's new columns agree with `decideCore` on random states; and
//  D4. a ceiling lowered during the hold (largest call or bulk threshold) and a grant whose largest call is below the
//      row's units fail the guard; a batch item's release leaves the use (and the claim) standing.
// D1 and D2 also draw routine calls and routine grants (the row carries its routine and instruction
// digest, as the outbox stores them), so the guard's routine arm agrees with `decideCore`; and
//  D6. a routine grant's row fails once its routine is deleted, or when the row names another routine or instruction;
//      a chat's row under a routine grant fails.
// The connected tool marked "members can approve" (`t:mcp_member_approve`), drawn as stored text (none, the
// row's own connection, another, forged texts):
//  D7. with the mark, a grant-backed row passes exactly when `decideCore` (given the mark as the server reads it) runs
//      with its grant, and a row the asker approved themselves passes exactly when `decideCore` neither refuses nor makes
//      it an admins card; a mark naming any other tool, or forged, leaves a member's connected write an admins card. Each
//      row is pinned as 0898's insert trigger pins it (the mark's revision if it names the row's tool); a row made before
//      the mark, or under a revision written since (moved, removed, put back), never passes as a member's (PR #915 H2).
// The connected-tool write has no ceiling row and no switch (one-door slice 4); the draws above still write a forged
// ceiling row for it, which both sides ignore, and:
//  D8. a forged ceiling row (any switch and limits) and a leftover `t:mcp_writes` row never change `decideCore` or the
//      guard: the card's own approval decides, never a grant.
// The mark is a set (0903): the draws add stored sets, read as `membersApproveStored` reads them. A tool switched On runs
// on the switch (decision 0033: approved at insert, `approved_by = 'switch'`, verdict `run`, no grant), and:
//  D9. a switch row passes exactly when `decideCore`, the tool On, says `run` on the switch and its policy is current;
//      as an admins card, not `run`, or naming a grant it never passes, nor does another operation's switch row.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { isCeilingOperation } from '../../shared/packs/installed.ts'
import { OPERATION_KEYS, OPERATIONS } from '../outbox/operations/index.ts'
import { claimGuardSql } from './claim-guard.ts'
import type { GuardTable } from './claim-guard.ts'
import { decideCore } from './decide.ts'
import { releaseItemSql } from './uses.ts'
import { POLICY_REV } from './policy.ts'
import { account, ceiling, channel, insertGrant, leftoverSwitchRow, membersApproveSetting, person, pinnedMarkRev, resetPermissions, routineRow, storable } from './test-support.ts'
import { membersApproveSql, membersApproveStored, membersMayApprove } from './members-approve.ts'
import { batchClaimStmt, itemClaimStmt } from '../outbox/batch/send.ts'
import { M2_CEILING_LIMITS, OPS, type Ceilings, ROUTINE_A, ROUTINE_B, SHA_2, VIP_TAGS, ceilingsArb, ctxArb, grantArb, policyRevArb, recordsArb, unitsArb } from './test-arbitraries.ts'
import type { Asker, DecideCtx, GrantFacts, Origin, Resolved, WriteOperationKey } from './types.ts'

const db = env.DB
const ASKER = 'm_claim_asker', OTHER = 'm_claim_other'
const CHANNEL = 'C0CLAIM0001'
const SHOP_ONLY = <T>(v: T) => ({ 'shopify.product.stop_overselling': v, 'shopify.product.allow_overselling': v, 'shopify.product.pause_selling': v, 'shopify.product.resume_selling': v, 'shopify.order.hold': v, 'shopify.order.release_hold': v, 'shopify.order.cancel': v, 'shopify.discount.create': v, 'shopify.discount.end': v, 'shopify.product.change_prices': v, 'shopify.product.edit_text': v, 'shopify.collection.add_products': v, 'shopify.collection.remove_products': v, 'shopify.return.approve': v, 'shopify.return.decline': v, 'shopify.return.process': v, 'shopify.fulfillment.create': v, 'shopify.fulfillment.update_tracking': v })
const ACCOUNT: Record<WriteOperationKey, string> = {
  'shopify.order.tag_add': 'shopify:store', 'slack.channel.post': 'mcp:teamslack', 'shopify.order.tag_remove': 'shopify:store', 'shopify.draft_order.create': 'shopify:store',
  'shopify.inventory.restock': 'shopify:store', 'shopify.inventory.reduce': 'shopify:store', 'shopify.refund.create': 'shopify:store', ...SHOP_ONLY('shopify:store'),
  'mcp.tool.call': 'mcp:notes', 'purchase_order.create': 'inhouse', // neither has a connector_accounts row (writeState)
}
const SHOP = { shop: 'store-a' }
/** Both tag operations' scope is the shop and one exact tag set. */
const TAGS = { shop: 'store-a', tags: VIP_TAGS }
const SCOPE: Record<WriteOperationKey, Record<string, string>> = {
  'shopify.order.tag_add': TAGS, 'slack.channel.post': { channelId: CHANNEL }, 'shopify.order.tag_remove': TAGS, 'shopify.draft_order.create': SHOP,
  'shopify.inventory.restock': SHOP, 'shopify.inventory.reduce': SHOP, 'shopify.refund.create': SHOP, ...SHOP_ONLY(SHOP),
  'mcp.tool.call': { connection: 'mcp:notes', tool: 'notes_write', defHash: 'a'.repeat(64), policyRev: '4' }, 'purchase_order.create': {},
}
const scopeKey = (s: Record<string, string>) => Object.entries(s).map(([k, v]) => `${k}=${v}`).join('&')

interface Row {
  id: string; rev: number; verdict: 'run' | 'ask' | 'exact'; origin: Origin; asked_by: string; approved_by: string | null
  grant_id: string | null; account_id: string; account_gen: number; operation: string; policy_rev: number
  scope_key: string; scope_json: string; records: number; units: number; approver_kind: 'person' | 'admins'
  /** Stage 2 S-41 (0895): a routine's row carries its routine and instruction digest; null otherwise. */
  routine_id: string | null; instruction_sha: string | null
  /** Stage 2 S-40 (0898): the mark's revision pinned when the row was made, if it named the row's tool then. */
  mark_rev: number | null
}
const COLS: readonly (keyof Row)[] = [
  'id', 'rev', 'verdict', 'origin', 'asked_by', 'approved_by', 'grant_id', 'account_id', 'account_gen', 'operation', 'policy_rev', 'scope_key', 'scope_json',
  'records', 'units', 'approver_kind', 'routine_id', 'instruction_sha', 'mark_rev',
]

/** Whether the guard passes this row, against the real operation table or a made-up one. */
async function passes(row: Row, table: GuardTable = OPERATIONS): Promise<boolean> {
  const g = claimGuardSql('a', table)
  const n = await db.prepare(`WITH a AS (SELECT ${COLS.map(c => `? AS ${c}`).join(', ')}) SELECT COUNT(*) AS n FROM a WHERE ${g.sql}`)
    .bind(...COLS.map(c => row[c]), ...g.params).first<number>('n')
  return n === 1
}

const rowOf = (r: Resolved, ctx: DecideCtx & { asker: Asker }, over: Partial<Row>): Row => ({
  id: 'ac_claim', rev: 1, verdict: 'ask', origin: ctx.origin, asked_by: ctx.asker.memberId, approved_by: ctx.asker.memberId,
  grant_id: null, account_id: r.accountId, account_gen: r.accountGen, operation: r.operation, policy_rev: r.policyRev,
  scope_key: r.scopeKey, scope_json: JSON.stringify(r.scope), records: r.records, units: r.units, approver_kind: 'person',
  routine_id: ctx.origin === 'routine' ? ctx.routine?.id ?? null : null, instruction_sha: ctx.origin === 'routine' ? ctx.routine?.instructionSha ?? null : null,
  mark_rev: null, ...over,
})

// ---------- generators: the real operations with made-up flags (the guard reads them from the table it's given, so its
// `memberMay` and effect branches run), random everything else ----------

const NO_EFFECTS = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const
const flagsArb = fc.record({
  memberMay: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  effects: fc.oneof(
    { weight: 3, arbitrary: fc.constant(NO_EFFECTS) },
    { weight: 1, arbitrary: fc.record({ money: fc.boolean(), customer: fc.boolean(), destructive: fc.boolean(), access: fc.boolean(), unreviewed: fc.constant(false as const) }) },
    // An unreviewed tool's write sets that flag alone (its operation class).
    { weight: 1, arbitrary: fc.constant({ money: false, customer: false, destructive: false, access: false, unreviewed: true } as const) },
  ),
})
const tableArb: fc.Arbitrary<GuardTable> = fc.record({ shop: flagsArb, slack: flagsArb, untag: flagsArb, draft: flagsArb, restock: flagsArb, reduce: flagsArb, refund: flagsArb, stop: flagsArb, allow: flagsArb, pause: flagsArb, resume: flagsArb, hold: flagsArb, release: flagsArb, cancel: flagsArb, make: flagsArb, end: flagsArb, prices: flagsArb, text: flagsArb, add: flagsArb, remove: flagsArb, answer: flagsArb, refuse: flagsArb, receive: flagsArb, ship: flagsArb, track: flagsArb, mcp: flagsArb, own: flagsArb })
  .map(({ shop, slack, untag, draft, restock, reduce, refund, stop, allow, pause, resume, hold, release, cancel, make, end, prices, text, add, remove, answer, refuse, receive, ship, track, mcp, own }) => ({
    'shopify.order.tag_add': { connector: 'shopify', ...shop },
    'slack.channel.post': { connector: 'slack', ...slack },
    'shopify.order.tag_remove': { connector: 'shopify', ...untag },
    'shopify.draft_order.create': { connector: 'shopify', ...draft },
    'shopify.inventory.restock': { connector: 'shopify', ...restock },
    'shopify.inventory.reduce': { connector: 'shopify', ...reduce },
    'shopify.refund.create': { connector: 'shopify', ...refund }, 'shopify.product.stop_overselling': { connector: 'shopify', ...stop }, 'shopify.product.allow_overselling': { connector: 'shopify', ...allow }, 'shopify.product.pause_selling': { connector: 'shopify', ...pause }, 'shopify.product.resume_selling': { connector: 'shopify', ...resume }, 'shopify.order.hold': { connector: 'shopify', ...hold }, 'shopify.order.release_hold': { connector: 'shopify', ...release }, 'shopify.order.cancel': { connector: 'shopify', ...cancel }, 'shopify.discount.create': { connector: 'shopify', ...make }, 'shopify.discount.end': { connector: 'shopify', ...end }, 'shopify.product.change_prices': { connector: 'shopify', ...prices }, 'shopify.product.edit_text': { connector: 'shopify', ...text }, 'shopify.collection.add_products': { connector: 'shopify', ...add }, 'shopify.collection.remove_products': { connector: 'shopify', ...remove }, 'shopify.return.approve': { connector: 'shopify', ...answer }, 'shopify.return.decline': { connector: 'shopify', ...refuse }, 'shopify.return.process': { connector: 'shopify', ...receive }, 'shopify.fulfillment.create': { connector: 'shopify', ...ship }, 'shopify.fulfillment.update_tracking': { connector: 'shopify', ...track },
    'mcp.tool.call': { connector: 'mcp', ...mcp }, 'purchase_order.create': { connector: 'inhouse', ...own }, // flags drawn like the rest, so every branch runs on their rows too
  }))
const resolvedArb = (table: GuardTable): fc.Arbitrary<Resolved> => fc.record({
  operation: fc.constantFrom(...OPS),
  accountGen: fc.constantFrom(1_000, 2_000),
  records: recordsArb,
  units: unitsArb,
  policyRev: policyRevArb,
  // Drawn for every operation: only the connected tools' write reads it, and the guard never does (the hub checks it).
  toolMode: fc.constantFrom(undefined, 'ask' as const, 'write' as const),
}).map(({ toolMode, ...x }) => {
  const e = table[x.operation]
  const scope = SCOPE[x.operation]
  return {
    ...x, accountId: ACCOUNT[x.operation], scope, scopeKey: scopeKey(scope), effects: { ...e.effects }, memberMay: e.memberMay, args: {}, payloadHash: '0'.repeat(64),
    ...(toolMode !== undefined ? { toolMode } : {}),
  }
})
const caseArb = tableArb.chain(table => fc.tuple(resolvedArb(table), ctxArb(ASKER, false)).chain(([r, ctx]) => ceilingsArb(r.operation).chain(ceilings => fc.record({
  table: fc.constant(table),
  r: fc.constant(r),
  ctx: fc.constant(ctx as DecideCtx & { asker: Asker }),
  ceilings: fc.constant(ceilings),
  grants: fc.integer({ min: 0, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => grantArb(r, ceilings, ctx.asker, i, { other: OTHER }, ctx.routine ?? null)))),
}))))

/** `ceilings` may hold a forged row for the connected-tool write, which has none: it is written so the guard meets it. */
async function writeState(c: { r: Resolved; ctx: DecideCtx & { asker: Asker }; ceilings: Ceilings; grants: GrantFacts[] }): Promise<void> {
  await resetPermissions(db)
  await person(db, ASKER, c.ctx.asker.role)
  await person(db, OTHER, 'admin')
  for (const op of OPS) if (c.ceilings[op]) await ceiling(db, op, c.ceilings[op]!)
  // A connected tool's write has no connector_accounts row (its account is the hub's); Slack's connection has one, as Shopify.
  if (isCeilingOperation(c.r.operation)) await account(db, c.r.accountId, c.r.accountGen)
  await channel(db, CHANNEL, 'claims', OTHER)
  // Both routines live (the claim checks a routine grant's routine isn't deleted).
  for (const rt of [ROUTINE_A, ROUTINE_B]) await routineRow(db, { id: rt.id, creatorId: ASKER })
  for (const g of c.grants) await insertGrant(db, g)
}

const useFor = (actionId: string, grantId: string) =>
  db.prepare("INSERT INTO permission_uses (id, action_id, action_rev, grant_id, day, units, at_ms) VALUES (? || '#1', ?, 1, ?, '2026-11-26', 1, 1)").bind(actionId, actionId, grantId).run()

// ---------- fixed cases, so the coverage checks below never rest on the draw (each outcome pair can be a rare draw: a CI run that
// missed `true/true` failed a green property). Examples count toward numRuns in fast-check. ----------

const FIXED_OP = 'shopify.order.tag_add' as const
const FIXED_FLAGS = { memberMay: true, effects: NO_EFFECTS }
const fixedCase = (over: { flags?: { memberMay: boolean; effects: typeof NO_EFFECTS }; role?: 'member' | 'admin'; enabled?: boolean; grants?: 'covering' | 'covering_and_revoked' | 'none'; routine?: boolean } = {}) => {
  const flags = over.flags ?? FIXED_FLAGS
  const table: GuardTable = Object.fromEntries(OPS.map(op => [op, { connector: OPERATIONS[op].connector, ...flags }])) as GuardTable
  const scope = SCOPE[FIXED_OP]
  const r: Resolved = {
    operation: FIXED_OP, args: {}, accountId: ACCOUNT[FIXED_OP], accountGen: 1_000, scope, scopeKey: scopeKey(scope), records: 1, units: 1,
    effects: { ...flags.effects }, memberMay: flags.memberMay, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = {
    asker: { memberId: ASKER, role: over.role ?? 'member' }, origin: over.routine ? 'routine' : 'chat', chatId: 'c_chat', nowMs: 1_800_000_000_000,
    routine: over.routine ? ROUTINE_A : null,
  } as DecideCtx & { asker: Asker }
  const ceilings = { [FIXED_OP]: { enabled: over.enabled ?? true, perDayMax: 50, loweredRev: 1, ...M2_CEILING_LIMITS } }
  const covering: GrantFacts = {
    id: `pg_t${'0'.padStart(21, '0')}`, holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 5, unitsMax: 3, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
    routine: over.routine ? ROUTINE_A : null,
  }
  const grants = over.grants === 'none' ? [] : over.grants === 'covering_and_revoked' ? [covering, { ...covering, id: `pg_t${'1'.padStart(21, '0')}`, revokedAtMs: 5 }] : [covering]
  return { table, r, ctx, ceilings, grants }
}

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
        const want = v.verdict === 'run' && 'grantId' in v && v.grantId === g.id
        const got = await passes(rowOf(c.r, c.ctx, { id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}`, mark_rev: await pinnedMarkRev(db, c.r.accountId) }), c.table)
        tally.push(`${want}/${got}${g.routine ? '/routine' : ''}`)
        expect(got).toBe(want)
      }
    }), {
      // 150 random runs plus the fixed examples (a covering grant that runs, a revoked one that doesn't; Stage 2 S-41: the
      // same for a routine's call under its own routine's grant): 152.
      numRuns: 152,
      examples: [[fixedCase({ grants: 'covering_and_revoked' })], [fixedCase({ grants: 'covering_and_revoked', routine: true })]],
    })
    // The generator draws both answers (a property that only ever sees `false` proves nothing).
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
    expect(tally).toContain('true/true/routine')
    expect(tally).toContain('false/false/routine')
  })

  it('D2: a person-approved row passes exactly when decideCore doesn\'t refuse and its policy is current', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, async raw => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      const v = decideCore({ ceiling: c.ceilings, grants: c.grants, allowOnceCount: 0 }, c.ctx, c.r)
      const want = v.verdict !== 'refuse' && c.r.policyRev === POLICY_REV
      const verdict = v.verdict === 'refuse' ? 'ask' : v.verdict === 'run' ? 'ask' : v.verdict
      // The row the decision makes, approved by who may approve it (an admins card by an active admin). A switch `run`
      // stored as a person's approval: the asker may use the tool, so the asker's own approval passes too.
      const admins = v.verdict === 'exact' && v.approver === 'admins'
      const got = await passes(rowOf(c.r, c.ctx, { verdict, ...(admins ? { approver_kind: 'admins', approved_by: OTHER } : {}) }), c.table)
      tally.push(`${want}/${got}${admins ? '/admins' : ''}`)
      expect(got).toBe(want)
    }), {
      // 150 random runs plus three fixed examples: a person row that passes, a refused call (ceiling off) and an admins card.
      numRuns: 153,
      examples: [
        [fixedCase()],
        [fixedCase({ enabled: false })],
        [fixedCase({ flags: { memberMay: false, effects: NO_EFFECTS } })],
      ],
    })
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
    }), {
      // 150 random runs plus two fixed examples: an active admin approved it (passes), nobody did (doesn't).
      numRuns: 152,
      examples: [[fixedCase({ grants: 'none' }), 'other_admin'], [fixedCase({ grants: 'none' }), 'nobody']],
    })
    expect(tally).toContain('true/true')
    expect(tally).toContain('false/false')
  })
})

describe('the mark "members can use changes" at the claim (D7, D9)', () => {
  /**
   * Stored texts: none, the connection the rows name, another, sets of two (the rows' connection first or second, or
   * only its longer near miss), and near misses that must read as none.
   */
  const MARKS = [
    null, '"mcp:notes"', '"mcp:other"', '"mcp:other\\nmcp:notes"', '"mcp:notes\\nmcp:other"', '"mcp:notesdesk\\nmcp:other"',
    '"mcp:NOTES"', '"shopify:store"', '"mcp:notes" ', 'mcp:notes', 'true', 'null', '"mcp:n"', '["mcp:notes"]',
  ] as const
  /** A connected write with the real flags (`unreviewed`, `memberMay: false`), as the request would resolve it. */
  const mcpCase = (role: 'member' | 'admin' = 'member', toolMode?: 'write' | 'ask') => {
    const scope = SCOPE['mcp.tool.call']
    const r: Resolved = {
      operation: 'mcp.tool.call', args: {}, accountId: ACCOUNT['mcp.tool.call'], accountGen: 1_000, scope, scopeKey: scopeKey(scope), records: 1, units: 1,
      effects: { ...OPERATIONS['mcp.tool.call'].effects }, memberMay: OPERATIONS['mcp.tool.call'].memberMay, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
      ...(toolMode ? { toolMode } : {}),
    }
    const ctx = { asker: { memberId: ASKER, role }, origin: 'chat', chatId: 'c_chat', nowMs: 1_800_000_000_000, routine: null } as DecideCtx & { asker: Asker }
    return { table: OPERATIONS as GuardTable, r, ctx, ceilings: {} as Ceilings, grants: [] as GrantFacts[] }
  }

  it('D7: with any mark, the guard agrees with decideCore given the mark as the server reads it', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, fc.constantFrom(...MARKS), async (raw, mark) => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      await membersApproveSetting(db, mark)
      const membersApprove = membersApproveStored(mark)
      for (const [i, g] of c.grants.entries()) {
        const id = `ac_claim_m_${i}`
        await useFor(id, g.id)
        const v = decideCore({ ceiling: c.ceilings, grants: [g], allowOnceCount: 0, membersApprove }, c.ctx, c.r)
        const got = await passes(rowOf(c.r, c.ctx, { id, verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}`, mark_rev: await pinnedMarkRev(db, c.r.accountId) }), c.table)
        expect(got).toBe(v.verdict === 'run' && 'grantId' in v && v.grantId === g.id)
      }
      const v = decideCore({ ceiling: c.ceilings, grants: c.grants, allowOnceCount: 0, membersApprove }, c.ctx, c.r)
      const admins = v.verdict === 'exact' && v.approver === 'admins'
      const want = v.verdict !== 'refuse' && !admins && c.r.policyRev === POLICY_REV
      // The row made now, so pinned as 0898's insert trigger pins it (the mark's revision, if it names the row's tool).
      const got = await passes(rowOf(c.r, c.ctx, { verdict: v.verdict === 'exact' ? 'exact' : 'ask', mark_rev: await pinnedMarkRev(db, c.r.accountId) }), c.table)
      tally.push(`${want}/${got}${membersApprove.includes(c.r.accountId) ? '/marked' : ''}`)
      expect(got).toBe(want)
    }), {
      // 150 random runs plus fixed examples: the real connected write by a member, its tool marked alone or in a set
      // (passes as theirs), another tool marked, a forged mark and a near miss in a set (an admins card, so their own
      // approval fails).
      numRuns: 155,
      examples: [[mcpCase(), '"mcp:notes"'], [mcpCase(), '"mcp:other\\nmcp:notes"'], [mcpCase(), '"mcp:other"'], [mcpCase(), '"mcp:notes" '], [mcpCase(), '"mcp:notesdesk\\nmcp:other"']],
    })
    expect(tally).toContain('true/true/marked')
    expect(tally).toContain('false/false')
  })

  it('the real connected write: made under the mark, the member\'s own row passes; the mark moved, removed, or put back since, it fails; an admin\'s is unaffected', async () => {
    const c = mcpCase()
    await writeState(c)
    // PR #915 GPT H2: a row made before the mark (none pinned) never passes as the member's, whatever the mark says later.
    const before = rowOf(c.r, c.ctx, { verdict: 'exact' })
    expect(await passes(before)).toBe(false)
    await membersApproveSetting(db, '"mcp:notes"')
    expect(decideCore({ ceiling: c.ceilings, grants: [], allowOnceCount: 0, membersApprove: ['mcp:notes'] }, c.ctx, c.r)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' })
    expect(await passes(before)).toBe(false)
    const own = rowOf(c.r, c.ctx, { verdict: 'exact', mark_rev: await pinnedMarkRev(db, 'mcp:notes') })
    expect(own.mark_rev).toBeGreaterThan(0)
    expect(await passes(own)).toBe(true)
    await membersApproveSetting(db, '"mcp:other"')
    expect(await passes(own)).toBe(false)
    await membersApproveSetting(db, null)
    expect(await passes(own)).toBe(false)
    // Put back: the same tool at a new revision still doesn't cover a row made under the old one.
    await membersApproveSetting(db, '"mcp:notes"')
    expect(await passes(own)).toBe(false)
    expect(await passes({ ...own, mark_rev: await pinnedMarkRev(db, 'mcp:notes') })).toBe(true)
    // An admin's own row passes whatever the mark says, pinned or not.
    await person(db, ASKER, 'admin')
    for (const mark of [null, '"mcp:notes"', '"mcp:other"']) {
      await membersApproveSetting(db, mark)
      expect(await passes(own), String(mark)).toBe(true)
      expect(await passes(before), String(mark)).toBe(true)
    }
  })

  it('D9: a switch row passes exactly when decideCore, the tool On, runs it on the switch and its policy is current', async () => {
    const tally: string[] = []
    await fc.assert(fc.asyncProperty(caseArb, fc.constantFrom(...MARKS), async (raw, mark) => {
      const c = { ...raw, grants: storable(raw.grants) }
      await writeState(c)
      await membersApproveSetting(db, mark)
      const membersApprove = membersApproveStored(mark)
      // The guard reads no mode (the hub checks it at the send), so the row is compared with the decision made On.
      const v = decideCore({ ceiling: c.ceilings, grants: c.grants, allowOnceCount: 0, membersApprove }, c.ctx, { ...c.r, toolMode: 'write' })
      const want = v.verdict === 'run' && 'authority' in v && c.r.policyRev === POLICY_REV
      const row = rowOf(c.r, c.ctx, { id: 'ac_claim_sw', verdict: 'run', approved_by: 'switch', mark_rev: await pinnedMarkRev(db, c.r.accountId) })
      const got = await passes(row, c.table)
      const mcp = c.r.operation === 'mcp.tool.call'
      tally.push(`${want}/${got}${mcp ? `/mcp/${c.ctx.asker.role}` : ''}`)
      expect(got).toBe(want)
      // Only a switch row: as an admins card, or with any verdict but `run`, it never passes.
      expect(await passes({ ...row, approver_kind: 'admins' }, c.table)).toBe(false)
      for (const verdict of ['ask', 'exact'] as const) expect(await passes({ ...row, verdict }, c.table)).toBe(false)
      // A connected tool's write never on a grant, even one with its use reserved.
      if (mcp) {
        for (const g of c.grants) {
          await useFor(`ac_claim_sw_${g.id}`, g.id)
          expect(await passes({ ...row, id: `ac_claim_sw_${g.id}`, grant_id: g.id }, c.table)).toBe(false)
        }
      }
    }), {
      // 150 random runs plus fixed examples: an admin's On tool (passes), a member's with the tool in a set of two
      // (passes), a member's with another tool marked (doesn't), and a member's under an old revision of the mark below.
      numRuns: 153,
      examples: [[mcpCase('admin', 'write'), null], [mcpCase('member', 'write'), '"mcp:other\\nmcp:notes"'], [mcpCase('member', 'write'), '"mcp:other"']],
    })
    expect(tally).toContain('true/true/mcp/admin')
    expect(tally).toContain('true/true/mcp/member')
    expect(tally).toContain('false/false/mcp/member')
    expect(tally).toContain('false/false')
  })

  it('D9: a switch row stops at the claim once its asker is removed or demoted, or the mark it was made under moves', async () => {
    const c = mcpCase('member', 'write')
    await writeState(c)
    await membersApproveSetting(db, '"mcp:other\\nmcp:notes"')
    const row = rowOf(c.r, c.ctx, { verdict: 'run', approved_by: 'switch', mark_rev: await pinnedMarkRev(db, 'mcp:notes') })
    expect(row.mark_rev).toBeGreaterThan(0)
    expect(await passes(row)).toBe(true)
    // The set rewritten (even still holding the tool) is a new revision: a row made under the old one stops.
    await membersApproveSetting(db, '"mcp:notes"')
    expect(await passes(row)).toBe(false)
    expect(await passes({ ...row, mark_rev: await pinnedMarkRev(db, 'mcp:notes') })).toBe(true)
    // An admin's switch row needs no mark; demoted to a member with no mark, or removed, it stops; so does an old policy.
    await membersApproveSetting(db, null)
    const adminRow = { ...row, mark_rev: 0 }
    for (const [role, status, want] of [['admin', 'active', true], ['member', 'active', false], ['admin', 'removed', false]] as const) {
      await person(db, ASKER, role, status)
      expect(await passes(adminRow), `${role} ${status}`).toBe(want)
    }
    expect(await passes({ ...adminRow, policy_rev: POLICY_REV + 1 })).toBe(false)
  })

  it('reads the stored text as membersApproveStored does, for any text, any account id and any operation (only mcp.tool.call)', async () => {
    const ids = fc.oneof(fc.constantFrom('mcp:notes', 'mcp:ab', `mcp:${'a'.repeat(24)}`, `mcp:${'a'.repeat(25)}`, 'mcp:a', 'mcp:Notes', 'mcp:1ab', 'shopify:store', 'MCP:notes', 'mcp:no-tes', 'mcp:notes '),
      fc.stringMatching(/^mcp:[a-z0-9A-Z_]{0,26}$/))
    const texts = fc.oneof(ids.map(id => JSON.stringify(id)), fc.array(ids, { maxLength: 4 }).map(set => JSON.stringify(set.join('\n'))), fc.string(),
      fc.constantFrom('true', 'null', '"mcp:notes" ', ' "mcp:notes"', '"mcp:no\\u0074es"', '"mcp:other\\nmcp:notes"', '"\\nmcp:notes\\n"', '["mcp:notes"]'))
    // PR #915 round 1 (Sonnet L4): the mark covers only a connected tool's write, whatever another operation's account.
    const ops = fc.oneof({ weight: 3, arbitrary: fc.constant('mcp.tool.call') }, fc.constantFrom(...OPERATION_KEYS.filter(k => k !== 'mcp.tool.call')), fc.constantFrom('MCP.tool.call', 'mcp.tool.call ', ''))
    await fc.assert(fc.asyncProperty(texts, ids, ops, async (text, id, op) => {
      await membersApproveSetting(db, text)
      const rev = await db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = 't:mcp_member_approve'`).first<number>('rev')
      const covered = (markRev: number | null) => db.prepare(`WITH a AS (SELECT ? AS account_id, ? AS operation, ? AS mark_rev) SELECT COUNT(*) AS n FROM a WHERE ${membersApproveSql('a')}`)
        .bind(id, op, markRev).first<number>('n')
      // Pinned to the mark's revision now: exactly as `membersMayApprove` reads the text.
      const sql = await covered(rev)
      expect(sql === 1, `${text} / ${id} / ${op}`).toBe(membersMayApprove(membersApproveStored(text), id, op))
      if (op !== 'mcp.tool.call') expect(sql, `${op} never reads the mark`).toBe(0)
      // PR #915 GPT H2: pinned to another revision, or to none, never.
      expect(await covered(rev === null ? 1 : rev + 1)).toBe(0)
      expect(await covered(0)).toBe(0)
      expect(await covered(null)).toBe(0)
    }), { numRuns: 200, examples: [['"mcp:notes"', 'mcp:notes', 'mcp.tool.call'], ['"mcp:notes"', 'mcp:notes', 'shopify.order.tag_add'], ['"mcp:a"', 'mcp:a', 'mcp.tool.call'], ['"MCP:notes"', 'MCP:notes', 'mcp.tool.call']] })
  })
})

describe('the claim\'s own checks (D3)', () => {
  const r: Resolved = {
    operation: 'slack.channel.post', args: {}, accountId: 'mcp:teamslack', accountGen: 2_000, scope: { channelId: CHANNEL },
    scopeKey: `channelId=${CHANNEL}`, records: 1, units: 1, effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false },
    memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'chat' as const, chatId: 'c_claim', nowMs: 10 }
  const grant: GrantFacts = {
    id: 'pg_claimUnitAAAAAAAAAAAAAA', holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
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

describe('a routine grant at the claim (D6)', () => {
  const r: Resolved = {
    operation: 'shopify.order.tag_add', args: {}, accountId: 'shopify:store', accountGen: 1_000, scope: TAGS, scopeKey: scopeKey(TAGS),
    records: 1, units: 1, effects: NO_EFFECTS, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  }
  const ctx = { asker: { memberId: ASKER, role: 'member' as const }, origin: 'routine' as const, chatId: 'c_claim', nowMs: 10, routine: ROUTINE_A }
  const grant: GrantFacts = {
    id: 'pg_claimRoutineAAAAAAAAAA', holder: `member:${ASKER}`, accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null, routine: ROUTINE_A,
  }
  const runRow = rowOf(r, ctx, { verdict: 'run', grant_id: grant.id, approved_by: `grant:${grant.id}` })
  beforeEach(async () => {
    await writeState({ r, ctx, ceilings: { 'shopify.order.tag_add': { enabled: true, perDayMax: 5, loweredRev: 1, ...M2_CEILING_LIMITS } }, grants: [grant] })
    await useFor(runRow.id, grant.id)
  })

  it('passes its own routine\'s row at the same instruction, as decideCore runs it', async () => {
    expect(decideCore({ ceiling: { 'shopify.order.tag_add': { enabled: true, perDayMax: 5, loweredRev: 1, ...M2_CEILING_LIMITS } }, grants: [grant], allowOnceCount: 0 }, ctx, r))
      .toEqual({ verdict: 'run', grantId: grant.id })
    expect(await passes(runRow)).toBe(true)
  })

  it('fails another routine\'s row, another instruction\'s, a row with no routine, and a chat\'s or a job\'s', async () => {
    expect(await passes({ ...runRow, routine_id: ROUTINE_B.id })).toBe(false)
    expect(await passes({ ...runRow, instruction_sha: SHA_2 })).toBe(false)
    expect(await passes({ ...runRow, routine_id: null, instruction_sha: null })).toBe(false)
    expect(await passes({ ...runRow, origin: 'chat', routine_id: null, instruction_sha: null })).toBe(false)
    expect(await passes({ ...runRow, origin: 'job' })).toBe(false)
  })

  it('fails once the routine is deleted', async () => {
    await routineRow(db, { id: ROUTINE_A.id, creatorId: ASKER, deleted: true })
    expect(await passes(runRow)).toBe(false)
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
        operation: base.operation, scopeKey: base.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: mineRole, ceilingRev: 1, revokedAtMs: null,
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
    scopeKey: r.scopeKey, perDay: 50, unitsMax: 3, policyRev: POLICY_REV, grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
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
  /** Ceiling rows a brand's D1 may still hold for it, or a forged one: off, on with no room left, and on. */
  const FORGED = [{ ...open, enabled: false }, { ...open, perDayMax: 0, unitsMax: 0 }, open] as const
  const row = rowOf(r, ctx, { id: 'ac_claim_mcp', verdict: 'exact', approver_kind: 'admins', approved_by: OTHER })
  beforeEach(() => writeState({ r, ctx, ceilings: {}, grants: [] }))

  it('decideCore makes a member\'s call an admins card naming `unreviewed`; it passes with no ceiling row and no connector_accounts row', async () => {
    expect(decideCore({ ceiling: {}, grants: [], allowOnceCount: 0 }, ctx, r)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'admins' })
    expect((await db.prepare('SELECT COUNT(*) AS n FROM permission_ceiling').first<number>('n'))).toBe(0)
    expect((await db.prepare('SELECT COUNT(*) AS n FROM connector_accounts WHERE account_id = ?').bind(r.accountId).first<number>('n'))).toBe(0)
    expect(await passes(row)).toBe(true)
  })

  it('a forged ceiling row, or a row of the removed switch, changes nothing: the guard reads neither, and still wants its approval', async () => {
    expect(claimGuardSql('a').sql).not.toContain('t:mcp_writes')
    for (const f of FORGED) {
      await ceiling(db, 'mcp.tool.call', f)
      for (const text of [null, 'false', '"off"', '0']) {
        await leftoverSwitchRow(db, text)
        const at = `${JSON.stringify(f)} / ${String(text)}`
        expect(await passes(row), at).toBe(true)
        expect(await passes({ ...row, approved_by: null }), at).toBe(false)
        expect(await passes({ ...row, approved_by: ASKER }), at).toBe(false)
      }
    }
  })

  it('the batch claims are built on the same guard; and a connection\'s write never makes a batch', () => {
    // batch/send.ts builds both of its claims on `claimGuardSql('ba')`, so a batch holds the same rule even if
    // `mcp.tool.call` ever coalesced. Today it never does (one call, one card).
    for (const s of [batchClaimStmt({ actionId: 'ac_b', nowMs: 1, pauseGen: 0, stamp: 's' }), itemClaimStmt({ actionId: 'ac_b', itemId: 'it_b', nowMs: 1, pauseGen: 0, stamp: 's' })]) {
      expect(s.sql).toContain(claimGuardSql('ba').sql)
      expect(s.sql).not.toContain('t:mcp_writes')
    }
    expect(OPERATIONS['mcp.tool.call'].coalesces).toBe(false)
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
      scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null,
    }
    await insertGrant(db, g)
    const runRow = rowOf(r, adminCtx, { id: 'ac_claim_mcp_g', verdict: 'run', grant_id: g.id, approved_by: `grant:${g.id}` })
    await useFor(runRow.id, g.id)
    const forged: Ceilings = { 'mcp.tool.call': open }
    for (const ceilings of [{}, forged]) {
      expect(decideCore({ ceiling: ceilings, grants: [g], allowOnceCount: 0 }, adminCtx, r)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' })
    }
    expect(await passes(runRow)).toBe(false)
    await ceiling(db, 'mcp.tool.call', open)
    expect(await passes(runRow)).toBe(false)
    // Made-up flags with no effect: still never, the connection's write alone holds it off the grant branch.
    const noFlags: GuardTable = { ...OPERATIONS, 'mcp.tool.call': { connector: 'mcp', memberMay: true, effects: NO_EFFECTS } }
    expect(await passes(runRow, noFlags)).toBe(false)
    // The control: the same row under a table that calls it an account operation on the ceiling (its account connected,
    // its forged row on) passes, so the grant branch is live here and only the connected-tool rule holds it.
    await account(db, r.accountId, r.accountGen)
    const asAccountOp: GuardTable = { ...noFlags, 'mcp.tool.call': { ...noFlags['mcp.tool.call'], connector: 'shopify' } }
    expect(await passes(runRow, asAccountOp)).toBe(true)
  })

  /**
   * D8 (one-door slice 4): with the ceiling row gone, the per-call approval rule decides exactly as before. Drawn: a
   * forged ceiling row (none, any switch and limits), a row of the removed switch, the asker's role, the mark, and who
   * approved. decideCore with the forged row equals decideCore with none (never a refusal, always an exact card), and the
   * guard passes exactly when the card's own approver rule says so, never on a grant.
   */
  it('D8: a forged ceiling row and a leftover switch row never change the decision or the claim; only the approval decides', async () => {
    const forgedArb = fc.option(fc.record({
      enabled: fc.boolean(), perDayMax: fc.integer({ min: 0, max: 50 }), loweredRev: fc.integer({ min: 1, max: 3 }),
      unitsMax: fc.integer({ min: 0, max: 3 }), bulkThreshold: fc.integer({ min: 1, max: 5 }), batchMax: fc.integer({ min: 1, max: 500 }), rev: fc.integer({ min: 1, max: 3 }),
    }), { nil: null })
    const WHO = ['asker', 'other_admin', 'other_member', 'nobody'] as const
    const tally = new Set<string>()
    await fc.assert(fc.asyncProperty(
      forgedArb, fc.constantFrom('member' as const, 'admin' as const), fc.constantFrom(null, '"mcp:notes"', '"mcp:other"', '"mcp:other\\nmcp:notes"'), fc.constantFrom(null, 'false', 'true'), fc.constantFrom(...WHO),
      async (forged, role, mark, switchText, who) => {
        const askerCtx = { ...ctx, asker: { memberId: ASKER, role } }
        await writeState({ r, ctx: askerCtx, ceilings: forged ? { 'mcp.tool.call': forged } : {}, grants: [] })
        await person(db, OTHER, who === 'other_member' ? 'member' : 'admin')
        await leftoverSwitchRow(db, switchText)
        await membersApproveSetting(db, mark)
        const membersApprove = membersApproveStored(mark)
        const withRow: Ceilings = forged ? { 'mcp.tool.call': forged } : {}
        const v = decideCore({ ceiling: withRow, grants: [], allowOnceCount: 0, membersApprove }, askerCtx, r)
        expect(v).toEqual(decideCore({ ceiling: {}, grants: [], allowOnceCount: 0, membersApprove }, askerCtx, r))
        if (v.verdict !== 'exact') throw new Error(`a connected write is always an exact card, got ${JSON.stringify(v)}`)
        const approvedBy = who === 'nobody' ? null : who === 'asker' ? ASKER : OTHER
        const byAdmin = who === 'other_admin' || (who === 'asker' && role === 'admin')
        const marked = membersApprove.includes(r.accountId)
        // The card's approver rule: an admins card needs an active admin; the asker's own card (an admin's, or a member's
        // under the mark) needs an active person who may approve it (an admin, or a member under the mark it was made at).
        const want = v.approver === 'admins' ? byAdmin : who !== 'nobody' && (byAdmin || marked)
        const card = rowOf(r, askerCtx, { verdict: 'exact', approver_kind: v.approver === 'admins' ? 'admins' : 'person', approved_by: approvedBy, mark_rev: await pinnedMarkRev(db, r.accountId) })
        const got = await passes(card)
        tally.add(`${want}/${got}/${v.approver}${forged && !forged.enabled ? '/forged_off' : ''}`)
        expect(got, `${JSON.stringify(forged)} ${role} ${String(mark)} ${String(switchText)} ${who}`).toBe(want)
        // The same card on a grant (its use reserved) never passes.
        expect(await passes({ ...card, id: 'ac_claim_d8_g', verdict: 'run', grant_id: 'pg_none', approved_by: 'grant:pg_none' })).toBe(false)
      }), {
      numRuns: 120,
      examples: [
        [{ enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0, bulkThreshold: 1, batchMax: 1, rev: 1 }, 'member', null, 'false', 'other_admin'],
        [{ enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0, bulkThreshold: 1, batchMax: 1, rev: 1 }, 'member', '"mcp:notes"', 'false', 'asker'],
        [{ enabled: false, perDayMax: 0, loweredRev: 1, unitsMax: 0, bulkThreshold: 1, batchMax: 1, rev: 1 }, 'admin', null, null, 'asker'],
      ],
    })
    // Every approver kind passes with a forged row off, and refusals are drawn too.
    expect(tally).toContain('true/true/admins/forged_off')
    expect(tally).toContain('true/true/asker/forged_off')
    expect(tally).toContain('false/false/admins')
  })
})
