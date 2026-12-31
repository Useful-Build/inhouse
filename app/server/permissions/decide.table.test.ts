// `decideCore` over every combination, not a sample (review round 1: at 100 random runs, dropping the generation check
// from `covers` passed 1 time in 6). One grant per case, built as one that covers the action and then given exactly
// one perturbation (another holder, the brand at either role, an Admin's Always allow for the workspace, another account, generation, operation or scope, an old
// policy or ceiling revision, a higher granted role, revoked), crossed with every asker (member, admin, none), origin,
// ceiling state, record count either side of the bulk line, `memberMay`, an effect flag, the action's policy revision,
// the role the asker's own grant was made at, and the Allow once count either side of the nudge. The oracle is the
// scenario's meaning, written here from N9's words: which perturbations still cover, and for whom.
// Crossed too with the ceiling's bulk threshold (1 and 5, the records either side of it), the call's
// units either side of the ceiling's largest call, and either side of the grant's.
// A member asking for what their role can't approve is an exact card for any active admin, its
// guardrail the effect's, else `bulk`, else `access`.
import { describe, expect, it } from 'vitest'
import { decideCore } from './decide.ts'
import { ANY_SCOPE, POLICY_REV } from './policy.ts'
import type { Asker, CeilingFacts, DecideCtx, GrantFacts, Origin, Resolved, Verdict } from './types.ts'
import type { Ceilings } from './test-arbitraries.ts'

const PERTURBATIONS = ['none', 'holder_other', 'holder_brand_member', 'holder_brand_admin', 'for_all', 'account', 'gen', 'operation', 'scope', 'policy', 'role', 'ceiling', 'revoked'] as const
type Perturbation = (typeof PERTURBATIONS)[number]
const CEILINGS = ['enabled_rev1', 'enabled_rev2', 'disabled', 'absent'] as const

function grantFor(p: Perturbation, r: Resolved, loweredRev: number, mineRole: 'member' | 'admin'): GrantFacts {
  const g: GrantFacts = {
    id: 'pg_tableAAAAAAAAAAAAAAAAA', holder: 'member:m_asker', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
    scopeKey: r.scopeKey, perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: mineRole, ceilingRev: loweredRev, revokedAtMs: null,
  }
  switch (p) {
    case 'none': return g
    case 'holder_other': return { ...g, holder: 'member:m_other' }
    case 'holder_brand_member': return { ...g, holder: 'brand', grantedRole: 'member' }
    case 'holder_brand_admin': return { ...g, holder: 'brand', grantedRole: 'admin' }
    case 'for_all': return { ...g, holder: 'brand', grantedRole: 'admin', scopeKey: ANY_SCOPE }
    case 'account': return { ...g, accountId: 'shopify:other' }
    case 'gen': return { ...g, accountGen: r.accountGen + 1 }
    case 'operation': return { ...g, operation: 'slack.channel.post' }
    case 'scope': return { ...g, scopeKey: 'shop=store-b' }
    case 'policy': return { ...g, policyRev: POLICY_REV + 1 }
    case 'role': return { ...g, grantedRole: 'admin' }
    case 'ceiling': return { ...g, ceilingRev: loweredRev + 1 }
    case 'revoked': return { ...g, revokedAtMs: 1 }
  }
}

/** Whether the scenario's grant covers, from its meaning: the asker's own at or below their role, or an admin's brand grant. */
function stillCovers(p: Perturbation, asker: Asker, mineRole: 'member' | 'admin'): boolean {
  if (p === 'none') return asker.role === 'admin' || mineRole === 'member'
  if (p === 'holder_brand_admin' || p === 'for_all') return true
  if (p === 'role') return asker.role === 'admin'
  return false
}

describe('decideCore, every combination', () => {
  it('gives the scenario\'s verdict in all of them', () => {
    let cases = 0
    const counts: Record<Verdict['verdict'] | 'overLimit' | 'countCard' | 'admins', number> = { run: 0, ask: 0, exact: 0, refuse: 0, overLimit: 0, countCard: 0, admins: 0 }
    for (const p of PERTURBATIONS) for (const askerRole of ['member', 'admin', null] as const) for (const origin of ['chat', 'job', 'routine'] as Origin[])
      for (const c of CEILINGS) for (const bulkThreshold of [1, 5]) for (const over of [false, true]) for (const memberMay of [true, false]) for (const money of [false, true])
        for (const policyRev of [POLICY_REV, POLICY_REV + 1]) for (const mineRole of ['member', 'admin'] as const) for (const allowOnce of [2, 3])
        for (const ceilingAdmits of [true, false]) for (const grantAdmits of [true, false]) {
          const records = over ? bulkThreshold + 1 : bulkThreshold
          const units = 2
          const r: Resolved = {
            operation: 'shopify.order.tag_add', args: {}, accountId: 'shopify:store', accountGen: 1_000, scope: {}, scopeKey: 'shop=store-a',
            records, units, effects: { money, customer: false, destructive: false, access: false, unreviewed: false }, memberMay, payloadHash: '0'.repeat(64), policyRev,
          }
          const loweredRev = c === 'enabled_rev2' ? 2 : 1
          const ceiling: CeilingFacts | undefined = c === 'absent' ? undefined
            : { enabled: c !== 'disabled', perDayMax: 50, loweredRev, unitsMax: ceilingAdmits ? units : units - 1, bulkThreshold, batchMax: 500, rev: 1 }
          const asker: Asker | null = askerRole === null ? null : { memberId: 'm_asker', role: askerRole }
          const ctx: DecideCtx = { asker, origin, chatId: 'c_t', nowMs: 1 }
          const g = { ...grantFor(p, r, loweredRev, mineRole), unitsMax: grantAdmits ? units : units - 1 }
          const got = decideCore({ ceiling: ceiling ? { 'shopify.order.tag_add': ceiling } : {}, grants: [g], allowOnceCount: allowOnce }, ctx, r)

          let want: Verdict
          if (!ceiling?.enabled) want = { verdict: 'refuse', reason: 'over_ceiling' }
          else if (!ceilingAdmits) want = { verdict: 'refuse', reason: 'over_limit' }
          else if (asker === null) want = { verdict: 'refuse', reason: 'no_one_to_ask' }
          else if (asker.role === 'member' && !memberMay) want = { verdict: 'exact', guardrail: money ? 'money' : over ? 'bulk' : 'access', approver: 'admins' }
          else if (money) want = { verdict: 'exact', guardrail: 'money', approver: 'asker' }
          else if (over) want = { verdict: 'exact', guardrail: 'bulk', approver: 'asker' }
          // No routine's own grant is drawn here, so only the workspace's Always allow covers a routine's call.
          else if (origin === 'routine' && p !== 'for_all') want = { verdict: 'ask', nudge: false }
          else if (policyRev === POLICY_REV && stillCovers(p, asker, mineRole)) want = grantAdmits ? { verdict: 'run', grantId: g.id } : { verdict: 'exact', guardrail: 'count', approver: 'asker' }
          else want = { verdict: 'ask', nudge: origin !== 'routine' && allowOnce >= 3 }
          expect(got, JSON.stringify({ p, askerRole, origin, c, bulkThreshold, records, memberMay, money, policyRev, mineRole, allowOnce, ceilingAdmits, grantAdmits })).toEqual(want)
          counts[got.verdict]++
          if (got.verdict === 'refuse' && got.reason === 'over_limit') counts.overLimit++
          if (got.verdict === 'exact' && got.guardrail === 'count') counts.countCard++
          if (got.verdict === 'exact' && got.approver === 'admins') counts.admins++
          cases++
        }
    expect(cases).toBe(PERTURBATIONS.length * 3 * 3 * CEILINGS.length * 2 * 2 * 2 * 2 * 2 * 2 * 2 * 2 * 2)
    for (const v of ['run', 'ask', 'exact', 'refuse'] as const) expect(counts[v], v).toBeGreaterThan(0)
    expect(counts.overLimit, 'over_limit').toBeGreaterThan(0)
    expect(counts.countCard, 'exact count').toBeGreaterThan(0)
    expect(counts.admins, 'admins card').toBeGreaterThan(0)
  })
})

// The connected tools an Admin marked "members can use changes" (a set of connections), per role, per tool and per
// mode, with the real flags of a connected write (`mcp.tool.call`: `unreviewed`, `memberMay: false`). The oracle, from
// decision 0033's words: a tool switched On runs on the switch for anyone who may use it (an admin, or a member whose
// tool is in the set), never under a grant; Ask each time (or no mode) is an exact card, every time, to the asker when
// they may use it (never `run`, never `ask`, so never "Always allow"); a member whose tool isn't in the set, or with no
// set or one the server reads as none, gets a card for the admins whatever the mode; a built-in operation never reads
// the set.
describe('decideCore and the mark "members can use changes"', () => {
  const UNREVIEWED = { money: false, customer: false, destructive: false, access: false, unreviewed: true }
  const mcp = (accountId: string): Resolved => ({
    operation: 'mcp.tool.call', args: {}, accountId, accountGen: 7, scope: {}, scopeKey: `connection=${accountId}`,
    records: 1, units: 1, effects: UNREVIEWED, memberMay: false, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
  })
  const ceiling: CeilingFacts = { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 1, bulkThreshold: 1, batchMax: 1, rev: 1 }
  const MARKS: readonly (readonly string[] | null | undefined)[] = [undefined, null, [], ['mcp:notes'], ['mcp:other'], ['shopify:store'], ['mcp:other', 'mcp:notes']]
  const MODES = [undefined, 'ask', 'write'] as const

  it('per role, per tool, per mode, per origin, with and without a covering grant', () => {
    let cases = 0
    for (const role of ['member', 'admin'] as const) for (const tool of ['mcp:notes', 'mcp:other'] as const) for (const mark of MARKS)
      for (const mode of MODES) for (const origin of ['chat', 'job', 'routine'] as Origin[]) for (const withGrant of [false, true]) {
        const r: Resolved = { ...mcp(tool), ...(mode ? { toolMode: mode } : {}) }
        const ctx: DecideCtx = { asker: { memberId: 'm_asker', role }, origin, chatId: 'c_t', nowMs: 1 }
        const g: GrantFacts = {
          id: 'pg_markAAAAAAAAAAAAAAAAAA', holder: 'member:m_asker', accountId: tool, accountGen: 7, operation: 'mcp.tool.call', scopeKey: r.scopeKey,
          perDay: 5, unitsMax: 1, policyRev: POLICY_REV, grantedRole: role, ceilingRev: 1, revokedAtMs: null,
        }
        const got = decideCore({ ceiling: {}, grants: withGrant ? [g] : [], allowOnceCount: 5, membersApprove: mark }, ctx, r)
        const theirs = role === 'admin' || (mark ?? []).includes(tool)
        const want = !theirs ? { verdict: 'exact', guardrail: 'unreviewed', approver: 'admins' }
          : mode === 'write' ? { verdict: 'run', authority: 'switch' }
          : { verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' }
        expect(got, JSON.stringify({ role, tool, mark, mode, origin, withGrant })).toEqual(want)
        cases++
      }
    expect(cases).toBe(2 * 2 * MARKS.length * MODES.length * 3 * 2)
  })

  it('a built-in operation never reads the mark, even one naming its account', () => {
    const r: Resolved = {
      operation: 'shopify.refund.create', args: {}, accountId: 'shopify:store', accountGen: 1, scope: {}, scopeKey: 'shop=store-a',
      records: 1, units: 1, effects: { money: true, customer: true, destructive: false, access: false, unreviewed: false }, memberMay: false, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
    }
    const ctx: DecideCtx = { asker: { memberId: 'm_asker', role: 'member' }, origin: 'chat', chatId: 'c_t', nowMs: 1 }
    for (const mark of MARKS) {
      expect(decideCore({ ceiling: { 'shopify.refund.create': ceiling }, grants: [], allowOnceCount: 0, membersApprove: mark }, ctx, r)).toEqual({ verdict: 'exact', guardrail: 'money', approver: 'admins' })
      // PR #915 round 1 (Sonnet L4): only `mcp.tool.call` reads the mark, even on an account id the mark names.
      const onMarked = { ...r, accountId: 'mcp:notes' }
      expect(decideCore({ ceiling: { 'shopify.refund.create': ceiling }, grants: [], allowOnceCount: 0, membersApprove: mark }, ctx, onMarked)).toEqual({ verdict: 'exact', guardrail: 'money', approver: 'admins' })
    }
  })

  it('refusals before the approver step stand, marked or not', () => {
    const ctx: DecideCtx = { asker: { memberId: 'm_asker', role: 'member' }, origin: 'chat', chatId: 'c_t', nowMs: 1 }
    // One-door slice 4: no ceiling row, and a forged one (off, or with no room), isn't a refusal for a connected write:
    // the member's own card under the mark, every time.
    const forged: Ceilings[] = [{}, { 'mcp.tool.call': { ...ceiling, enabled: false } }, { 'mcp.tool.call': { ...ceiling, unitsMax: 0 } }, { 'mcp.tool.call': ceiling }]
    for (const c of forged) {
      expect(decideCore({ ceiling: c, grants: [], allowOnceCount: 0, membersApprove: ['mcp:notes'] }, ctx, mcp('mcp:notes')), JSON.stringify(c)).toEqual({ verdict: 'exact', guardrail: 'unreviewed', approver: 'asker' })
      expect(decideCore({ ceiling: c, grants: [], allowOnceCount: 0, membersApprove: ['mcp:notes'] }, { ...ctx, asker: null }, mcp('mcp:notes'))).toEqual({ verdict: 'refuse', reason: 'no_one_to_ask' })
      // Switched On, no one to ask (a system routine) is still refused, never run.
      expect(decideCore({ ceiling: c, grants: [], allowOnceCount: 0, membersApprove: ['mcp:notes'] }, { ...ctx, asker: null }, { ...mcp('mcp:notes'), toolMode: 'write' })).toEqual({ verdict: 'refuse', reason: 'no_one_to_ask' })
    }
  })
})
