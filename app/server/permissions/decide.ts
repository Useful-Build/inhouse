// `decideCore`: run, ask, exact or refuse, from the ceiling, the asker, the operation's flags,
// the call's counts and the grants. Pure, and property-tested (decide.property.test.ts, decide.table.test.ts). Its steps,
// in order (steps 1 and 2, and the grants of 6 to 8, only for an operation on the ceiling: never the connected tools'
// write, `mcp.tool.call`, or Inhouse's own, `purchase_order.create`, which have no ceiling row):
//  1. the operation isn't enabled in the ceiling: refuse `over_ceiling`;
//  2. the call's units are past the ceiling's `units_max` (the largest single call, whatever approves it): refuse
//     `over_limit` ("over the limit set in Settings", the limit an Admin sets);
//  3. no one to ask (a system routine): refuse `no_one_to_ask`;
//  4. a member asks for an operation their role can't approve (`memberMay: false`, a refund): `exact` with approver
//     `admins`, a card any active admin answers, first answer wins. Its guardrail is the effect's (or
//     `bulk`); an admin-only operation with neither says `access` (only admins may approve it). Never a grant, whatever
//     the origin. An admin's own call goes on (an exact card to themselves when an effect applies);
//     a member's write to a connected tool an Admin marked "Members can use changes"
//     (`DecideFacts.membersApprove`, members-approve.ts) goes on as an admin's would;
//  4b. a connected tool's write on a tool switched On (`Resolved.toolMode` `write`, decision 0033): `run` with authority
//     `switch`, no grant (the switch is the approval; the outbox's insert holds the volume cap, the gate and the asker
//     again, store.ts). A tool on Ask each time goes on to step 5, where its `unreviewed` flag makes every call an exact
//     card to the asker, never a grant;
//  5. an effect flag, or more records than the ceiling's `bulk_threshold` (1 to 5, D3): `exact` with that guardrail,
//     never covered by "Always allow";
//  6. (Stage 2 S-41, replacing D4's "a routine: `ask`, routines use no grant") which grants may cover the call: a
//     routine's call only a grant made for that routine at its current instruction ("Always allow for this routine",
//     `covers`); a chat's or a job's only a person's grant, never a routine's; an Admin's Always allow on the connector's
//     page (`holdsForAll`) covers all of them, whatever the scope;
//  7. a live covering grant whose `units_max` admits the call's units: `run`;
//  8. a covering grant that doesn't admit them: `exact` with guardrail `count`;
//  9. otherwise `ask`, nudging toward "Always allow" after 3 "Allow once" answers in 30 days (a routine's never nudges).
// Steps 4 and 5 come first, so an operation that always needs an exact OK (money, customer data, destructive, access, a
// connected tool's `unreviewed`, more than the bulk threshold) is never covered by a routine grant and never offers one.
// The daily count isn't a fact here: the outbox's reservation (uses.ts) decides it atomically, and a `run` whose
// reservation fails becomes `exact` `count`. `claimGuardSql` (claim-guard.ts) states the same rules in SQL for the
// outbox's claim; a differential property test keeps the two equal.
import { CONNECTED_TOOL_OPERATION, isCeilingOperation, OWN_OPERATION } from '../../shared/packs/installed.ts'
import { membersMayApprove } from './members-approve.ts'
import { ANY_SCOPE, NUDGE_AFTER, POLICY_REV } from './policy.ts'
import type { Asker, CeilingFacts, DecideCtx, DecideFacts, GrantFacts, Guardrail, Resolved, RoutineRef, Verdict } from './types.ts'
import type { Effects } from '../outbox/operations/types.ts'

/**
 * The effect flags in the order they name a guardrail when several are set. `unreviewed` is never set
 * beside another (its operation class forbids it). contract-coverage.test.ts checks this names every flag of `Effects`.
 */
export const EFFECT_GUARDRAILS: readonly (keyof Effects & Guardrail)[] = ['money', 'customer', 'destructive', 'access', 'unreviewed']

const RANK = { member: 0, admin: 1 } as const

/** The holder string of a member's own grants. */
export const memberHolder = (memberId: string): string => `member:${memberId}`

/**
 * Stage 2 S-41 (step 6): whether a grant may cover a call from this origin at all. A routine's call: only a grant made
 * for the same routine at the same instruction digest (a changed instruction ends it; a call that carries no routine
 * gets none). A chat's or a job's: only a person's grant (no routine).
 */
export function routineMatches(grant: RoutineRef | null | undefined, ctx: Pick<DecideCtx, 'origin' | 'routine'>): boolean {
  const g = grant ?? null
  if (ctx.origin !== 'routine') return g === null
  const call = ctx.routine ?? null
  return g !== null && call !== null && g.id === call.id && g.instructionSha === call.instructionSha
}

/** Whether a grant is an Admin's Always allow for the whole workspace: held by the brand, on every scope and origin. */
export const holdsForAll = (g: Pick<GrantFacts, 'holder' | 'scopeKey' | 'routine'>): boolean =>
  g.holder === 'brand' && g.scopeKey === ANY_SCOPE && (g.routine ?? null) === null

/**
 * Whether one grant covers this resolved action for this asker (steps 6 to 8; its `units_max` is checked apart): live;
 * for the call's origin and scope key (`routineMatches`), or for all of them (`holdsForAll`); held by the asker (their own chats, jobs and routines) or by the brand; the
 * same account, generation and operation; made under the current ceiling and policy; and the asker's role at
 * least the role it was granted under (a brand grant: only an admin grants for the brand, D4).
 */
export function covers(g: GrantFacts, asker: Asker, r: Resolved, ceiling: CeilingFacts, ctx: Pick<DecideCtx, 'origin' | 'routine'>): boolean {
  if (g.revokedAtMs !== null) return false
  if (!holdsForAll(g) && (g.scopeKey !== r.scopeKey || !routineMatches(g.routine, ctx))) return false
  if (g.operation !== r.operation || g.accountId !== r.accountId || g.accountGen !== r.accountGen) return false
  if (g.ceilingRev !== ceiling.loweredRev || g.policyRev !== POLICY_REV || r.policyRev !== POLICY_REV) return false
  if (g.holder === memberHolder(asker.memberId)) return RANK[asker.role] >= RANK[g.grantedRole]
  if (g.holder === 'brand') return g.grantedRole === 'admin'
  return false
}

/** Step 5: the guardrail this action needs under this ceiling (null: an operation with none), or null. */
export function guardrailOf(r: Pick<Resolved, 'effects' | 'records'>, ceiling: Pick<CeilingFacts, 'bulkThreshold'> | null): Guardrail | null {
  const flag = EFFECT_GUARDRAILS.find(k => r.effects[k])
  if (flag) return flag
  return ceiling !== null && r.records > ceiling.bulkThreshold ? 'bulk' : null
}

export function decideCore(f: DecideFacts, ctx: DecideCtx, r: Resolved): Verdict {
  // The connected tools' write has no ceiling row: steps 1 and 2 don't apply, whatever `f.ceiling` holds for it, and no
  // grant covers it (a grant is made under a ceiling). On, it runs on the switch (step 4b); otherwise its `unreviewed`
  // flag makes every call an exact card at step 4 or 5. The hub checks the tool's mode again at the send. Inhouse's own operation has none either, and its
  // money flag makes every call an exact card. Only those two keys are allowed past the ceiling: any other key that
  // names no ceiling operation reads as no row and fails closed (`over_ceiling`), as the claim guard does.
  const ceiling = r.operation === CONNECTED_TOOL_OPERATION || r.operation === OWN_OPERATION
    ? null
    : (isCeilingOperation(r.operation) && Object.hasOwn(f.ceiling, r.operation) ? f.ceiling[r.operation] : undefined)
  if (ceiling !== null) {
    if (!ceiling || !ceiling.enabled) return { verdict: 'refuse', reason: 'over_ceiling' }
    if (r.units > ceiling.unitsMax) return { verdict: 'refuse', reason: 'over_limit' }
  }
  const asker = ctx.asker
  if (asker === null) return { verdict: 'refuse', reason: 'no_one_to_ask' }
  const guardrail = guardrailOf(r, ceiling)
  // What a member's role can't approve is a card for any active admin (claimGuardSql's asker and
  // approver checks name the same rule), never a refusal and never a grant.
  if (asker.role === 'member' && !r.memberMay && !membersMayApprove(f.membersApprove, r.accountId, r.operation)) return { verdict: 'exact', guardrail: guardrail ?? 'access', approver: 'admins' }
  // The switch is the approval (step 4b): only the connected tools' write, only On, only for someone who may use it.
  if (r.operation === CONNECTED_TOOL_OPERATION && r.toolMode === 'write') return { verdict: 'run', authority: 'switch' }
  if (guardrail) return { verdict: 'exact', guardrail, approver: 'asker' }
  // The workspace's Always allow first (its limits are the ceiling's, so a person's own smaller grant never makes them ask
  // sooner than the rest of the team), the asker's own grant before the brand's others, then by id: one answer for the same facts.
  const covering = ceiling === null ? [] : f.grants.filter(g => covers(g, asker, r, ceiling, ctx))
    .sort((a, b) => Number(holdsForAll(b)) - Number(holdsForAll(a)) || Number(a.holder === 'brand') - Number(b.holder === 'brand') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  // `units_max` is per call: the first covering grant that admits these units runs it.
  const admits = covering.find(g => r.units <= g.unitsMax)
  if (admits) return { verdict: 'run', grantId: admits.id }
  if (covering.length > 0) return { verdict: 'exact', guardrail: 'count', approver: 'asker' }
  // A routine's card offers "Always allow for this routine" without the nudge (its count is a person's chats').
  return { verdict: 'ask', nudge: ctx.origin !== 'routine' && f.allowOnceCount >= NUDGE_AFTER }
}
