// `decideCore` and `resolve` under generated facts (fast-check; M2-A "Tests"). The operations are made-up resolved
// entries, so every flag (each effect, `memberMay`, the record count) is covered, not only the two real operations'.
// Invariants, written before the code:
//  I1. never `run` without a live grant that covers it (a reference `covering` written here, sharing no code with
//      decide.ts): live, held by the asker or the brand, same account, generation, operation and scope key, current
//      ceiling and policy revisions, and the asker's role at least the role it was granted under;
//  I2. never `run` or `ask` for a guardrail: any effect flag, or more records than the ceiling's `bulk_threshold` (1 to
//      5, D3), is `exact` (or a refusal that comes before it), whatever grants exist;
//  I3. refuse outside the ceiling: no row, or a disabled one, is `over_ceiling`, whatever else holds;
//  I4. a routine never runs (D4: routines use no grant in M2);
//  I5. a member never runs or asks for an operation their role can't approve (Stage 1 M3-X: an exact card for any active
//      admin, I11), and no one to ask is `no_one_to_ask`;
//  I6. another member's grant never covers the asker (D4: a member's grant covers only their own chats);
//  I7. `ask` whenever the action passes steps 1 to 6 and no grant covers it; `nudge` exactly at 3 or more "Allow once";
//  I8. `resolve` refuses an unknown operation and arguments that don't parse, and never takes the account or its
//      generation from the arguments.
// Stage 1 M3-L, written before the code:
//  I9. never `run` past any limit: a call past the ceiling's `units_max` is refused `over_limit` (after `over_ceiling`
//      only), whatever the asker, origin or grants; a `run` is under a grant whose own `units_max` admits the call;
//  I10. `units_max` is per call: a covering grant runs exactly the calls its `units_max` admits, whatever its daily
//      count (that is the reservation's), and a call it doesn't admit is `exact` `count`, never `ask` or `run`;
//  I11. (Stage 1 M3-X, N25; it replaces M3-L's "no `admins` verdict before M3-X") an `admins` card is exactly a member
//      asking for an operation their role can't approve, past steps 1 to 3: exact, never run or ask, whatever the
//      origin, grants or nudge count, its guardrail the effect's (else `bulk`, else `access`); every other exact card is
//      the asker's.
// Stage 2 S-41 ("Always allow for this routine"), written before the code. I4 changes from "a routine never runs" to:
//  I4. a routine runs only under a grant made for that routine at its current instruction (I1's reference, which now
//      holds the routine rules too); a routine's call that carries no routine never runs;
//  I12. a changed instruction ends the grant: the same call with the routine's instruction changed (another digest)
//      never runs under it, whatever else holds;
//  I13. another routine never uses it, and neither does a chat or a job: a routine grant covers only its own routine's
//      calls, and a person's grant never covers a routine's call;
//  I14. excluded operation kinds never get it: a routine's call with any effect flag (money, customer data, destructive,
//      access, a connected tool's `unreviewed`) or over the bulk threshold is never `run` or `ask` (so its card never
//      offers Always allow), whatever routine grants exist; and a routine's `ask` never nudges.
// Stage 2 S-40 (an Admin marks one connected tool "members can approve"), written before the code:
//  I15. a mark that doesn't name the call's account (none, another tool, a built-in account) changes nothing;
//  I16. a mark changes nothing for an admin or for no one to ask;
//  I17. a mark naming the call's connected account gives a member exactly the verdict their role would get if it could
//       approve the operation (`memberMay: true`): never an admins card, and for a connected tool's `unreviewed` write
//       still an exact card to themselves, never `run` or `ask`, whatever grants exist.
//  I18. only `mcp.tool.call` reads the mark: any other operation's verdict is unchanged, even on the
//       account id the mark names.
// One-door slice 4 (the connected-tool write's ceiling row and switch removed), written before the code:
//  I19. `mcp.tool.call` reads no ceiling row: steps 1 and 2 don't apply to it, a forged row in the facts changes
//       nothing, it is never refused `over_ceiling` or `over_limit`, and no grant runs it. The reference functions
//       above read no row for it either (`ceilingOf`).
// Decision 0033 (a connected tool's switch is the approval), written before the code. I1's "never run without a covering
// grant" becomes "never run on a grant without one"; the one other `run` is the switch's:
//  I20. a `run` carries a grant or the switch's authority, never both. The switch's `run` is exactly a connected tool's
//       write on a tool switched On (`toolMode` `write`) for an asker who may use it (an admin, or a member whose role
//       may approve it or whose mark names the connection): no other operation, mode or asker ever gets it;
//  I21. Ask each time (`toolMode` `ask`) changes nothing: the same verdict as no mode at all, never `run`;
//  I22. on the switch nothing else enters: grants, the Allow once count, effects, records, units and the origin (a
//       person's routine runs as its creator) give the same `run`; a member who may not use it gets the admins card,
//       no one to ask (a system routine) is refused.
// I4, I6, I12 and I13 are about grants, so they now read "never runs on a grant"; I2, I7, I10 and I14 hold for every
// call but a switched-On one, which I20 to I22 cover.
// An Admin's Always allow for the whole workspace (`ANY_SCOPE`) is no person's and no routine's grant: it covers every scope
// and origin, a routine's included. I4, I12 and I13 are about the other grants, so they hold with it left out, and:
//  I23. it runs any call no guardrail holds back, whoever asks, from any origin and routine, on any scope, before any other
//      grant; any guardrail still makes it exact.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { CEILING_OPERATIONS } from '../../shared/packs/installed.ts'
import { decideCore } from './decide.ts'
import { ANY_SCOPE, POLICY_REV } from './policy.ts'
import { resolve } from './resolve.ts'
import { OPS, ROUTINE_A, ROUTINE_B, RUSH_TAGS, SHA_2, VIP_TAGS, type Ceilings, ceilingsArb, ctxArb, grantArb, policyRevArb, recordsArb, unitsArb } from './test-arbitraries.ts'
import type { Asker, CeilingFacts, DecideCtx, DecideFacts, GrantFacts, Resolved, ResolveFacts, WriteOperationKey } from './types.ts'

const ASKER_ID = 'm_asker'

const effectsArb = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ money: false, customer: false, destructive: false, access: false, unreviewed: false }) },
  { weight: 1, arbitrary: fc.record({ money: fc.boolean(), customer: fc.boolean(), destructive: fc.boolean(), access: fc.boolean(), unreviewed: fc.boolean() }) },
)
/** Made-up resolved entries: every flag drawn, not only the two real operations' values. */
const resolvedArb: fc.Arbitrary<Resolved> = fc.record({
  operation: fc.constantFrom(...OPS),
  accountId: fc.constantFrom('shopify:store', 'mcp:teamslack'),
  accountGen: fc.constantFrom(1_000, 2_000),
  // A tag call's key names its exact tag set (`tags=` digest).
  scopeKey: fc.constantFrom('shop=store-a', `shop=store-a&tags=${VIP_TAGS}`, `shop=store-a&tags=${RUSH_TAGS}`, 'channelId=C0123ABCD'),
  records: recordsArb,
  units: unitsArb,
  effects: effectsArb,
  memberMay: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  policyRev: policyRevArb,
  // Drawn for every operation, so a mode on anything but the connected tools' write is shown to change nothing.
  toolMode: fc.constantFrom(undefined, undefined, 'ask' as const, 'write' as const),
}).map(({ toolMode, ...x }) => ({ ...x, ...(toolMode !== undefined ? { toolMode } : {}), args: {}, scope: {}, payloadHash: '0'.repeat(64) }))

const caseArb = fc.tuple(resolvedArb, ctxArb(ASKER_ID, true)).chain(([r, ctx]) => ceilingsArb(r.operation).chain(ceiling => fc.record({
  r: fc.constant(r),
  ctx: fc.constant(ctx),
  f: fc.record({
    ceiling: fc.constant(ceiling),
    grants: fc.integer({ min: 0, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => grantArb(r, ceiling, ctx.asker, i, { other: 'm_other' }, ctx.routine ?? null)))),
    allowOnceCount: fc.integer({ min: 0, max: 5 }),
  }) as fc.Arbitrary<DecideFacts>,
})))

// ---------- the reference, written from N9's words ----------

const rank = (role: 'member' | 'admin') => (role === 'admin' ? 2 : 1)
/**
 * S-41's rule, written from the tracker's words: a routine grant only for its own routine's call at the same instruction;
 * a person's grant only for a chat's or a job's call.
 */
function routineOk(g: GrantFacts, ctx: Pick<DecideCtx, 'origin' | 'routine'>): boolean {
  const call = ctx.origin === 'routine' ? ctx.routine ?? null : null
  const grant = g.routine ?? null
  if (ctx.origin !== 'routine') return grant === null
  return call !== null && grant !== null && grant.id === call.id && grant.instructionSha === call.instructionSha
}
/**
 * The ceiling row the decision reads for this call: none at all (null) for the connected-tool write and Inhouse's own
 * (they have no row, and a forged one in the facts is never read), else the operation's row or undefined.
 */
const ceilingOf = (f: DecideFacts, r: Resolved): CeilingFacts | null | undefined =>
  r.operation === 'mcp.tool.call' || r.operation === 'purchase_order.create' ? null : f.ceiling[r.operation]
/** An Admin's Always allow for the workspace: the brand's, on any scope and from any origin. */
const forAll = (g: GrantFacts) => g.holder === 'brand' && g.scopeKey === ANY_SCOPE && (g.routine ?? null) === null
/** The facts without it, for what holds of people's and routines' own grants. */
const ownOnly = (f: DecideFacts): DecideFacts => ({ ...f, grants: f.grants.filter(g => !forAll(g)) })
/** I1's reference: which grants cover this action for this asker, from this origin. */
function covering(f: DecideFacts, asker: Asker, r: Resolved, ctx: Pick<DecideCtx, 'origin' | 'routine'>): GrantFacts[] {
  const c = ceilingOf(f, r)
  if (!c) return []
  return f.grants.filter(g => {
    const holderOk = g.holder === 'brand' ? g.grantedRole === 'admin' : g.holder === `member:${asker.memberId}` && rank(asker.role) >= rank(g.grantedRole)
    return holderOk && (forAll(g) || (g.scopeKey === r.scopeKey && routineOk(g, ctx))) && g.revokedAtMs === null && g.accountId === r.accountId && g.accountGen === r.accountGen &&
      g.operation === r.operation && g.ceilingRev === c.loweredRev &&
      g.policyRev === POLICY_REV && r.policyRev === POLICY_REV
  })
}
/** A connected tool's write on a tool switched On: the switch, not a grant, is its approval. */
const switched = (r: Resolved) => r.operation === 'mcp.tool.call' && r.toolMode === 'write'
/** A `run` under a grant (never the switch's). */
const grantOf = (v: ReturnType<typeof decideCore>): string | null => (v.verdict === 'run' && 'grantId' in v ? v.grantId : null)
/** A guardrail: any effect, or (with a ceiling row) more records than its bulk threshold. */
const guardrailed = (f: DecideFacts, r: Resolved) => {
  const c = ceilingOf(f, r)
  return Object.values(r.effects).some(Boolean) || (c !== null && r.records > (c?.bulkThreshold ?? 0))
}
/** Steps 1 and 2 pass: the row is on, or there is no row to read (the connected-tool write). */
const enabled = (f: DecideFacts, r: Resolved) => { const c = ceilingOf(f, r); return c === null || c?.enabled === true }
/** Within the ceiling's largest single call (always, with no row to read). */
const withinCeiling = (f: DecideFacts, r: Resolved) => { const c = ceilingOf(f, r); return c === null || r.units <= (c?.unitsMax ?? 0) }
/** The covering grants whose own largest call admits these units. */
const admitting = (f: DecideFacts, asker: Asker, r: Resolved, ctx: Pick<DecideCtx, 'origin' | 'routine'>) => covering(f, asker, r, ctx).filter(g => r.units <= g.unitsMax)

/** Made-up entries on a connected tool's account, or a built-in one, with a mark (a set of connections) drawn as the server reads it. */
const markCaseArb = fc.tuple(caseArb, fc.boolean(), fc.boolean(), fc.constantFrom<readonly string[] | null | undefined>(undefined, null, [], ['mcp:notes'], ['mcp:other'], ['shopify:store'], ['mcp:teamslack'], ['mcp:other', 'mcp:notes'], ['mcp:other', 'mcp:teamslack']))
  .map(([c, onConnection, asMcp, mark]) => {
    const r: Resolved = onConnection ? { ...c.r, accountId: 'mcp:notes', ...(asMcp ? { operation: 'mcp.tool.call' as const } : {}) } : c.r
    return { ...c, r, f: { ...c.f, grants: c.f.grants.map(g => (onConnection ? { ...g, accountId: g.accountId === c.r.accountId ? 'mcp:notes' : g.accountId } : g)) }, mark }
  })

describe('decideCore and the mark "members can approve" (Stage 2 S-40)', () => {
  test.prop([markCaseArb])('I15, I16: a mark not naming the account, or any mark for an admin or no one, changes nothing', ({ r, ctx, f, mark }) => {
    fc.pre(!(mark ?? []).includes(r.accountId) || r.operation !== 'mcp.tool.call' || ctx.asker === null || ctx.asker.role === 'admin')
    expect(decideCore({ ...f, membersApprove: mark }, ctx, r)).toEqual(decideCore(f, ctx, r))
  })
  test.prop([markCaseArb, fc.constantFrom(['mcp:notes'], ['mcp:other', 'mcp:notes'], ['mcp:notes', 'mcp:teamslack'])])('I17: a mark naming the account, alone or among others, gives a member the verdict of a role that may approve it', ({ r, ctx, f }, mark) => {
    fc.pre(r.accountId === 'mcp:notes' && r.operation === 'mcp.tool.call' && ctx.asker !== null && ctx.asker.role === 'member')
    const v = decideCore({ ...f, membersApprove: mark }, ctx, r)
    expect(v).toEqual(decideCore(f, ctx, { ...r, memberMay: true }))
    if (v.verdict === 'exact') expect(v.approver).toBe('asker')
    // Switched On, the member's call runs on the switch like an admin's; otherwise the tool's write is still an exact card.
    if (r.effects.unreviewed && !switched(r)) expect(['exact', 'refuse']).toContain(v.verdict)
    if (switched(r)) expect(v).toEqual({ verdict: 'run', authority: 'switch' })
  })
  test.prop([markCaseArb])('I18: any other operation never reads the mark, even on the account it names (PR #915 round 1)', ({ r, ctx, f }) => {
    fc.pre(r.accountId === 'mcp:notes' && r.operation !== 'mcp.tool.call')
    expect(decideCore({ ...f, membersApprove: ['mcp:notes'] }, ctx, r)).toEqual(decideCore(f, ctx, r))
  })
})

describe('decideCore', () => {
  test.prop([caseArb])('I1: never runs without a live covering grant, and runs under one when it may', ({ r, ctx, f }) => {
    const v = decideCore(f, ctx, r)
    const grant = grantOf(v)
    if (v.verdict === 'run') expect(ctx.asker).not.toBeNull()
    if (grant !== null) expect(admitting(f, ctx.asker as Asker, r, ctx).map(g => g.id)).toContain(grant)
    if (enabled(f, r) && withinCeiling(f, r) && ctx.asker && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r) && admitting(f, ctx.asker, r, ctx).length > 0) {
      expect(v.verdict).toBe('run')
    }
  })

  test.prop([caseArb])('I2: a guardrail is never run or ask: exact, or a refusal that comes first (a switched-On tool aside, I20)', ({ r, ctx, f }) => {
    fc.pre(guardrailed(f, r) && !switched(r))
    const v = decideCore(f, ctx, r)
    expect(['exact', 'refuse']).toContain(v.verdict)
    if (v.verdict === 'exact') expect(v.guardrail).toBe(Object.values(r.effects).some(Boolean) ? ['money', 'customer', 'destructive', 'access', 'unreviewed'].find(k => r.effects[k as keyof typeof r.effects]) : 'bulk')
  })

  test.prop([caseArb])('I3: outside the ceiling is over_ceiling, whatever else holds', ({ r, ctx, f }) => {
    fc.pre(!enabled(f, r))
    expect(decideCore(f, ctx, r)).toEqual({ verdict: 'refuse', reason: 'over_ceiling' })
  })

  test.prop([caseArb, fc.option(fc.record({
    enabled: fc.boolean(), perDayMax: fc.integer({ min: 0, max: 50 }), loweredRev: fc.integer({ min: 1, max: 3 }), unitsMax: fc.integer({ min: 0, max: 3 }),
    bulkThreshold: fc.integer({ min: 1, max: 5 }), batchMax: fc.integer({ min: 1, max: 500 }), rev: fc.integer({ min: 1, max: 3 }),
  }), { nil: null })])('I19: the connected-tool write reads no ceiling row: any forged row, or none, gives the same verdict, never a ceiling refusal and never run', ({ r, ctx, f }, forged) => {
    const call: Resolved = { ...r, operation: 'mcp.tool.call' }
    const others: Ceilings = { ...f.ceiling }
    delete others['mcp.tool.call']
    const v = decideCore({ ...f, ceiling: others }, ctx, call)
    const withForged: Ceilings = forged ? { ...others, 'mcp.tool.call': forged } : others
    expect(decideCore({ ...f, ceiling: withForged }, ctx, call)).toEqual(v)
    // No other operation's row is read either.
    expect(decideCore({ ...f, ceiling: {} }, ctx, call)).toEqual(v)
    expect(['over_ceiling', 'over_limit']).not.toContain(v.verdict === 'refuse' ? v.reason : null)
    // No grant ever covers it, even one written for it in every other way; its only `run` is the switch's.
    expect(grantOf(v)).toBeNull()
    if (v.verdict === 'run') expect(switched(call)).toBe(true)
    if (ctx.asker !== null) expect(v.verdict).not.toBe('refuse')
  })

  test.prop([caseArb])('I4: a routine runs only under its own routine\'s grant at its current instruction', ({ r, ctx, f: all }) => {
    fc.pre(ctx.origin === 'routine')
    const f = ownOnly(all)
    const v = decideCore(f, ctx, r)
    const grant = grantOf(v)
    if (grant !== null) {
      const g = f.grants.find(x => x.id === grant)!
      expect(g.routine).toEqual(ctx.routine)
      expect(ctx.routine).not.toBeNull()
    }
    // A routine's call that carries no routine (changed since its run started, or gone) never runs on a grant.
    expect(grantOf(decideCore(f, { ...ctx, routine: null }, r))).toBeNull()
    expect(grantOf(decideCore(f, { ...ctx, routine: undefined }, r))).toBeNull()
  })

  test.prop([caseArb])('I12: a changed instruction ends the grant', ({ r, ctx, f: all }) => {
    fc.pre(ctx.origin === 'routine' && !!ctx.routine)
    const f = ownOnly(all)
    const call = ctx.routine!
    const v = decideCore(f, ctx, r)
    // The routine's instruction changes: its digest is another one. No grant made under the old one runs the call.
    const changed = { ...call, instructionSha: call.instructionSha === SHA_2 ? '3'.repeat(64) : SHA_2 }
    const after = decideCore(f, { ...ctx, routine: changed }, r)
    const afterGrant = grantOf(after)
    if (afterGrant !== null) expect(f.grants.find(g => g.id === afterGrant)!.routine?.instructionSha).toBe(changed.instructionSha)
    if (grantOf(v) !== null) expect(after).not.toEqual(v)
    // With only the grants made under the old instruction, the changed routine is asked again (or refused or exact first).
    const old = { ...f, grants: f.grants.filter(g => g.routine?.instructionSha === call.instructionSha) }
    expect(grantOf(decideCore(old, { ...ctx, routine: changed }, r))).toBeNull()
  })

  test.prop([caseArb])('I13: another routine, a chat or a job never uses a routine\'s grant; a person\'s grant never runs a routine', ({ r, ctx, f: all }) => {
    const f = ownOnly(all)
    const routineGrants = { ...f, grants: f.grants.filter(g => g.routine) }
    // From a chat or a job, routine grants cover nothing.
    for (const origin of ['chat', 'job'] as const) expect(grantOf(decideCore(routineGrants, { ...ctx, origin, routine: null }, r))).toBeNull()
    // From another routine (any instruction), nothing made for this one covers it.
    const mine = ctx.origin === 'routine' && ctx.routine ? ctx.routine : ROUTINE_A
    const other = mine.id === ROUTINE_A.id ? ROUTINE_B : ROUTINE_A
    const forMine = { ...f, grants: f.grants.filter(g => g.routine?.id === mine.id) }
    for (const sha of [mine.instructionSha, SHA_2]) expect(grantOf(decideCore(forMine, { ...ctx, origin: 'routine', routine: { id: other.id, instructionSha: sha } }, r))).toBeNull()
    // A person's grants never run a routine's call.
    const persons = { ...f, grants: f.grants.filter(g => !g.routine) }
    expect(grantOf(decideCore(persons, { ...ctx, origin: 'routine', routine: mine }, r))).toBeNull()
  })

  test.prop([caseArb])('I23: the workspace\'s Always allow runs any call no guardrail holds back, before any other grant', ({ r, ctx, f }) => {
    const c = ceilingOf(f, r)
    fc.pre(!!c && ctx.asker !== null)
    const level: GrantFacts = {
      id: 'pg_zLevel', holder: 'brand', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation, scopeKey: ANY_SCOPE, perDay: 1,
      unitsMax: c!.unitsMax, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: c!.loweredRev, revokedAtMs: null,
    }
    const facts = { ...f, grants: [...ownOnly(f).grants, level] }
    for (const origin of ['chat', 'job', 'routine'] as const) for (const routine of [null, ROUTINE_A]) {
      const v = decideCore(facts, { ...ctx, origin, routine }, r)
      if (!enabled(f, r) || !withinCeiling(f, r)) expect(v.verdict).toBe('refuse')
      else if (guardrailed(f, r) || (ctx.asker!.role === 'member' && !r.memberMay)) expect(v.verdict).toBe('exact')
      else if (r.policyRev === POLICY_REV) expect(v).toEqual({ verdict: 'run', grantId: level.id })
    }
  })

  test.prop([caseArb])('I14: an excluded kind (money, customer, destructive, access, connected tool, bulk) never gets a routine grant or its offer', ({ r, ctx, f }) => {
    fc.pre(ctx.origin === 'routine' && guardrailed(f, r) && !switched(r))
    // Every grant made for this routine at this instruction, covering in every other way: still never run or ask.
    const all = { ...f, grants: f.grants.map(g => ({ ...g, routine: ctx.routine ?? ROUTINE_A })) }
    for (const facts of [f, all]) expect(['exact', 'refuse']).toContain(decideCore(facts, ctx, r).verdict)
  })

  test.prop([caseArb])('I14: a routine\'s ask never nudges', ({ r, ctx, f }) => {
    fc.pre(ctx.origin === 'routine')
    const v = decideCore({ ...f, allowOnceCount: 9 }, ctx, r)
    if (v.verdict === 'ask') expect(v.nudge).toBe(false)
  })

  test.prop([caseArb])('I5: no one to ask is refused, and a member never runs or asks for what their role can\'t approve', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r))
    expect(decideCore(f, { ...ctx, asker: null }, r)).toEqual({ verdict: 'refuse', reason: 'no_one_to_ask' })
    expect(decideCore(f, { ...ctx, asker: { memberId: ASKER_ID, role: 'member' } }, { ...r, memberMay: false })).toMatchObject({ verdict: 'exact', approver: 'admins' })
  })

  test.prop([caseArb])('I6: another member\'s grant never covers the asker', ({ r, ctx, f }) => {
    const others = { ...f, grants: f.grants.filter(g => g.holder === 'member:m_other') }
    expect(grantOf(decideCore(others, ctx, r))).toBeNull()
  })

  test.prop([caseArb])('I7: ask when nothing refuses, no guardrail and no grant covers; nudge from 3 Allow once', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r) && ctx.asker !== null && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r) && !switched(r))
    const asker = ctx.asker as Asker
    const v = decideCore(f, ctx, r)
    if (covering(f, asker, r, ctx).length > 0) return
    expect(v).toEqual({ verdict: 'ask', nudge: ctx.origin !== 'routine' && f.allowOnceCount >= 3 })
  })

  test.prop([caseArb])('I9: never runs past a limit: over the ceiling\'s largest call is over_limit, and a run is within its grant\'s', ({ r, ctx, f }) => {
    const v = decideCore(f, ctx, r)
    if (enabled(f, r) && !withinCeiling(f, r)) expect(v).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    if (v.verdict === 'run') expect(withinCeiling(f, r)).toBe(true)
    const grant = grantOf(v)
    if (grant !== null) expect(r.units).toBeLessThanOrEqual(f.grants.find(g => g.id === grant)!.unitsMax)
    // Past the ceiling, no asker, origin or grant changes the answer.
    if (enabled(f, r) && !withinCeiling(f, r)) {
      expect(decideCore(f, { ...ctx, asker: null, origin: 'routine' }, r)).toEqual({ verdict: 'refuse', reason: 'over_limit' })
      expect(decideCore({ ...f, grants: [] }, ctx, { ...r, memberMay: false })).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    }
  })

  test.prop([caseArb])('I10: units_max is per call: a covering grant runs what it admits, whatever its daily count, else exact count', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r) && ctx.asker !== null && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r) && !switched(r))
    const asker = ctx.asker as Asker
    fc.pre(covering(f, asker, r, ctx).length > 0)
    const v = decideCore(f, ctx, r)
    if (admitting(f, asker, r, ctx).length > 0) expect(v.verdict).toBe('run')
    else expect(v).toEqual({ verdict: 'exact', guardrail: 'count', approver: 'asker' })
    // The daily count never enters the decision: any perDay gives the same verdict.
    expect(decideCore({ ...f, grants: f.grants.map(g => ({ ...g, perDay: 1 })) }, ctx, r)).toEqual(v)
    // Smaller calls are admitted at least as often: a run stays a run at 1 unit.
    if (v.verdict === 'run') expect(decideCore(f, ctx, { ...r, units: 1 }).verdict).toBe('run')
  })

  test.prop([caseArb])('I11: an admins card is exactly a member asking for what their role can\'t approve', ({ r, ctx, f }) => {
    const v = decideCore(f, ctx, r)
    const passes = enabled(f, r) && withinCeiling(f, r) && ctx.asker !== null
    const adminOnly = passes && ctx.asker!.role === 'member' && !r.memberMay
    const effect = (['money', 'customer', 'destructive', 'access', 'unreviewed'] as const).find(k => r.effects[k])
    if (adminOnly) {
      const c = ceilingOf(f, r)
      const want = effect ?? (c !== null && r.records > c!.bulkThreshold ? 'bulk' : 'access')
      expect(v).toEqual({ verdict: 'exact', guardrail: want, approver: 'admins' })
    } else if (v.verdict === 'exact') expect(v.approver).toBe('asker')
    expect(v).not.toEqual({ verdict: 'refuse', reason: 'needs_admin' })
    if (adminOnly) {
      // No origin, grant or nudge count changes it: the same card from a routine, with no grants, with many Allow once.
      for (const origin of ['chat', 'job', 'routine'] as const) expect(decideCore(f, { ...ctx, origin }, r)).toEqual(v)
      expect(decideCore({ ...f, grants: [] }, ctx, r)).toEqual(v)
      expect(decideCore({ ...f, allowOnceCount: 9 }, ctx, r)).toEqual(v)
    }
    // The same call from an admin is never an admins card (an exact card to themselves at most).
    if (passes) {
      const asAdmin = decideCore(f, { ...ctx, asker: { memberId: ctx.asker!.memberId, role: 'admin' } }, r)
      if (asAdmin.verdict === 'exact') expect(asAdmin.approver).toBe('asker')
    }
  })
})

describe('decideCore and the switch (decision 0033)', () => {
  /** Who may use the tool: an admin, or a member whose role may approve it or whose mark names the connection (a connection's id only). */
  const mayUse = (f: DecideFacts, ctx: DecideCtx, r: Resolved) =>
    ctx.asker !== null && (ctx.asker.role === 'admin' || r.memberMay || (r.operation === 'mcp.tool.call' && /^mcp:[a-z][a-z0-9]{1,23}$/.test(r.accountId) && (f.membersApprove ?? []).includes(r.accountId)))

  test.prop([markCaseArb])('I20: a run carries a grant or the switch, and the switch runs exactly an On tool for someone who may use it', ({ r, ctx, f, mark }) => {
    const facts = { ...f, membersApprove: mark }
    const v = decideCore(facts, ctx, r)
    if (v.verdict === 'run') expect('grantId' in v !== 'authority' in v).toBe(true)
    const onSwitch = v.verdict === 'run' && 'authority' in v
    expect(onSwitch).toBe(switched(r) && mayUse(facts, ctx, r))
    if (onSwitch) expect(v).toEqual({ verdict: 'run', authority: 'switch' })
    // Any other operation never reads a mode, even "On".
    if (r.operation !== 'mcp.tool.call') {
      const { toolMode: _mode, ...bare } = r
      expect(decideCore(facts, ctx, bare)).toEqual(v)
    }
  })

  test.prop([markCaseArb])('I21: Ask each time is the same verdict as no mode, never run', ({ r, ctx, f, mark }) => {
    const facts = { ...f, membersApprove: mark }
    const { toolMode: _mode, ...bare } = r
    const asked = decideCore(facts, ctx, { ...bare, toolMode: 'ask' })
    expect(asked).toEqual(decideCore(facts, ctx, bare))
    if (r.operation === 'mcp.tool.call') expect(asked.verdict).not.toBe('run')
  })

  test.prop([markCaseArb, effectsArb, recordsArb, unitsArb])('I22: on the switch grants, Allow once, effects, records, units and the origin change nothing', ({ r, ctx, f, mark }, effects, records, units) => {
    const call: Resolved = { ...r, operation: 'mcp.tool.call', toolMode: 'write' }
    const facts = { ...f, membersApprove: mark }
    const v = decideCore(facts, ctx, call)
    if (ctx.asker === null) {
      expect(v).toEqual({ verdict: 'refuse', reason: 'no_one_to_ask' })
      return
    }
    if (!mayUse(facts, ctx, call)) {
      expect(v).toMatchObject({ verdict: 'exact', approver: 'admins' })
      return
    }
    expect(v).toEqual({ verdict: 'run', authority: 'switch' })
    for (const other of [{ ...facts, grants: [] }, { ...facts, allowOnceCount: 9 }]) expect(decideCore(other, ctx, call)).toEqual(v)
    expect(decideCore(facts, ctx, { ...call, effects, records, units })).toEqual(v)
    for (const origin of ['chat', 'job', 'routine'] as const) expect(decideCore(facts, { ...ctx, origin, routine: origin === 'routine' ? ROUTINE_A : null }, call)).toEqual(v)
  })
})

// ---------- resolve ----------

const facts = (over: Partial<ResolveFacts> = {}): ResolveFacts => ({
  nowMs: 1_800_000_000_000,
  accounts: {
    // The shop's currency, so a refund in it resolves.
    shopify: { accountId: 'shopify:store', connectedAtMs: 1_000, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: 'USD' },
    slack: { accountId: 'mcp:teamslack', connectedAtMs: 2_000, connected: true, paused: false, label: 'Slack', shop: null, currency: null },
  },
  listedChannels: [{ id: 'C0123ABCD', name: 'ops' }],
  // One live connection with one confirmed write tool, as the hub's `listWriteTools` answers it.
  connections: [{
    accountId: 'mcp:notes', label: 'Notes desk', generation: 3_000, policyRev: 4, paused: false, trusted: false, live: true,
    writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: 'a'.repeat(64), inputSchema: { type: 'object' } }],
  }],
  largestPriceDrop: 50,
  discounts: { percentMax: 50, usesMax: 1000, daysMax: 90 },
  ...over,
})
const validArgs = {
  'shopify.order.tag_add': { orderIds: ['gid://shopify/Order/42'], tags: ['vip'] },
  'slack.channel.post': { channel: '#ops', text: 'Restock done' },
  'shopify.order.tag_remove': { orderIds: ['gid://shopify/Order/42'], tags: ['vip'] },
  'shopify.draft_order.create': { lines: [{ variantId: 'gid://shopify/ProductVariant/7', quantity: 1 }] },
  // One unit each (a stock unit, a cent), so every operation resolves to 1 record and 1 unit here.
  'shopify.inventory.restock': { inventoryItemId: 'gid://shopify/InventoryItem/8', locationId: 'gid://shopify/Location/6', quantity: 1, reason: 'restock' },
  'shopify.inventory.reduce': { inventoryItemId: 'gid://shopify/InventoryItem/8', locationId: 'gid://shopify/Location/6', quantity: 1, reason: 'damaged' },
  'shopify.refund.create': { orderId: 'gid://shopify/Order/42', lines: [{ lineItemId: 'gid://shopify/LineItem/1', quantity: 1 }], amount: { minor: 1, currency: 'USD' }, restock: false, notifyCustomer: false },
  'shopify.product.stop_overselling': { variantId: 'gid://shopify/ProductVariant/7' },
  'shopify.product.allow_overselling': { variantId: 'gid://shopify/ProductVariant/7' },
  'shopify.product.pause_selling': { productId: 'gid://shopify/Product/5', status: 'ACTIVE' },
  'shopify.product.resume_selling': { productId: 'gid://shopify/Product/5', status: 'ACTIVE' },
  'shopify.order.hold': { orderId: 'gid://shopify/Order/42', reason: 'oversold' },
  'shopify.order.release_hold': { orderId: 'gid://shopify/Order/42' },
  'shopify.order.cancel': { orderId: 'gid://shopify/Order/42', reason: 'customer', restock: false, notifyCustomer: false },
  'shopify.discount.create': { code: 'WINTER1', percentOff: 1, endsAt: '2027-01-31T23:59:00+01:00', usageLimit: 100 },
  'shopify.discount.end': { code: 'WINTER1' },
  'shopify.product.change_prices': { currency: 'USD', products: [{ productId: 'gid://shopify/Product/5', variants: [{ variantId: 'gid://shopify/ProductVariant/7', price: { from: 200, to: 150 } }] }] },
  'shopify.product.edit_text': { productId: 'gid://shopify/Product/5', title: { from: 'Mug', to: 'Tall mug' } },
  'shopify.collection.add_products': { collectionId: 'gid://shopify/Collection/3', productIds: ['gid://shopify/Product/5'] },
  'shopify.collection.remove_products': { collectionId: 'gid://shopify/Collection/3', productIds: ['gid://shopify/Product/5'] },
  'shopify.return.approve': { orderId: 'gid://shopify/Order/42', returnName: '#42-R1' },
  'shopify.return.decline': { orderId: 'gid://shopify/Order/42', returnName: '#42-R1', reason: 'final_sale' },
  'shopify.return.process': { orderId: 'gid://shopify/Order/42', returnName: '#42-R1', locationId: 'gid://shopify/Location/6', units: 1 },
  'shopify.fulfillment.create': { orderId: 'gid://shopify/Order/42' },
  'shopify.fulfillment.update_tracking': { orderId: 'gid://shopify/Order/42', tracking: { number: 'TRK1' } },
  // The server sets `connection` and `tool` (egress/actions.ts); the model's own are `arguments`.
  'mcp.tool.call': { connection: 'mcp:notes', tool: 'notes_write', arguments: { folder: 'ops', text: 'hi' } },
  'purchase_order.create': { supplier: 'Kestrel Supply', currency: 'USD', expectedOn: '2027-01-15', lines: [{ variantId: 'gid://shopify/ProductVariant/7', sku: null, title: 'Mug', quantity: 1, unitCost: 1 }] },
} as const

describe('resolve (I8)', () => {
  test.prop([fc.string().filter(s => !OPS.includes(s as WriteOperationKey)), fc.anything()])('refuses an unknown operation', async (op, args) => {
    expect(await resolve(facts(), { operation: op as WriteOperationKey, args })).toEqual({ refuse: { verdict: 'refuse', reason: 'unknown_operation' } })
  })

  test.prop([fc.constantFrom(...OPS), fc.anything().filter(a => typeof a !== 'object' || a === null || Array.isArray(a))])('refuses arguments that aren\'t an object', async (op, args) => {
    expect(await resolve(facts(), { operation: op, args })).toEqual({ refuse: { verdict: 'refuse', reason: 'invalid_args', detail: 'The details of that action aren’t valid (the whole request is missing or isn’t a group of fields), so nothing was asked or sent. Fix it and propose the action again.' } })
  })

  test.prop([fc.constantFrom(...OPS), fc.dictionary(fc.constantFrom('accountId', 'accountGen', 'connectedAtMs', 'shop', 'extra', 'defHash', 'generation', 'policyRev'), fc.jsonValue(), { minKeys: 1 })])(
    'refuses any extra key (the account never comes from the arguments)',
    async (op, extra) => {
      expect(await resolve(facts(), { operation: op, args: { ...validArgs[op], ...extra } })).toMatchObject({ refuse: { verdict: 'refuse', reason: 'invalid_args', detail: expect.stringContaining('has a field this action doesn’t take') } })
    },
  )

  test.prop([fc.constantFrom(...CEILING_OPERATIONS), fc.integer({ min: 1, max: 9e12 })])('takes the account and its generation from the connected account', async (op, gen) => {
    const f = facts()
    const key = op === 'slack.channel.post' ? 'slack' : 'shopify'
    const got = await resolve({ ...f, accounts: { ...f.accounts, [key]: { ...f.accounts[key]!, connectedAtMs: gen } } }, { operation: op, args: validArgs[op] })
    expect(got).toMatchObject({ operation: op, accountId: f.accounts[key]!.accountId, accountGen: gen, policyRev: POLICY_REV, records: 1, units: 1 })
  })

  // A connection's write takes its account, generation, hash and policy revision from the hub's
  // facts now, never from the request; the arguments can't add any of them, and a connection or tool the facts don't
  // name as live, unpaused and confirmed is refused.
  test.prop([fc.integer({ min: 1, max: 9e12 }), fc.integer({ min: 1, max: 1e6 }), fc.stringMatching(/^[0-9a-f]{64}$/)])(
    'mcp.tool.call: the generation, hash and policy revision are the hub\'s', async (gen, rev, hash) => {
      const f = facts()
      const c = { ...f.connections[0]!, generation: gen, policyRev: rev, writeTools: [{ ...f.connections[0]!.writeTools[0]!, defHash: hash }] }
      const got = await resolve({ ...f, connections: [c] }, { operation: 'mcp.tool.call', args: validArgs['mcp.tool.call'] })
      expect(got).toMatchObject({
        operation: 'mcp.tool.call', accountId: 'mcp:notes', accountGen: gen, records: 1, units: 1, memberMay: false,
        scope: { connection: 'mcp:notes', tool: 'notes_write', defHash: hash, policyRev: String(rev) },
        effects: { money: false, customer: false, destructive: false, access: false, unreviewed: true },
      })
    },
  )
  test.prop([fc.constantFrom('write' as const, 'ask' as const), fc.constantFrom('write', 'ask', 'off', 'read')])(
    'mcp.tool.call: the tool\'s mode is the hub\'s, never the arguments\'', async (mode, forged) => {
      const f = facts()
      const c = { ...f.connections[0]!, writeTools: [{ ...f.connections[0]!.writeTools[0]!, mode }] }
      const got = await resolve({ ...f, connections: [c] }, { operation: 'mcp.tool.call', args: validArgs['mcp.tool.call'] })
      expect(got).toMatchObject({ toolMode: mode })
      const sneaked = await resolve({ ...f, connections: [c] }, { operation: 'mcp.tool.call', args: { ...validArgs['mcp.tool.call'], toolMode: forged } })
      expect(sneaked).toMatchObject({ refuse: { verdict: 'refuse', reason: 'invalid_args' } })
    },
  )
  test.prop([fc.constantFrom('paused', 'not_live', 'other_connection', 'other_tool', 'no_connections')])(
    'mcp.tool.call: a connection or tool the hub doesn\'t name as callable now is refused', async how => {
      const f = facts()
      const c = f.connections[0]!
      const args = { ...validArgs['mcp.tool.call'] } as Record<string, unknown>
      const over: Partial<ResolveFacts> =
        how === 'paused' ? { connections: [{ ...c, paused: true }] }
        : how === 'not_live' ? { connections: [{ ...c, live: false }] }
        : how === 'no_connections' ? { connections: [] }
        : {}
      if (how === 'other_connection') args.connection = 'mcp:other'
      if (how === 'other_tool') args.tool = 'notes_delete'
      expect(await resolve(facts(over), { operation: 'mcp.tool.call', args })).toEqual({ refuse: { verdict: 'refuse', reason: 'account_unavailable' } })
    },
  )
})
