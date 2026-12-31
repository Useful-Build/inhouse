// fast-check generators for the permission property tests. Never imported by the Worker. A grant starts as one that
// covers the action and then gets at most one perturbation (another holder, account, generation, operation, scope, an
// old policy or ceiling revision, a higher granted role, revoked), so both sides of every rule are drawn often; a
// generator of independent random fields almost never draws a covering grant.
import { fc } from '@fast-check/vitest'
import { WRITE_OPERATIONS } from '../../shared/packs/installed.ts'
import { ANY_SCOPE, POLICY_REV } from './policy.ts'
import type { Asker, CeilingFacts, DecideCtx, GrantFacts, Resolved, RoutineRef, WriteOperationKey } from './types.ts'

/** Every write operation, in `WRITE_OPERATIONS` order (Stage 1 M7-K: its one source, shared/packs/installed.ts). */
export const OPS: readonly WriteOperationKey[] = WRITE_OPERATIONS

export type Ceilings = Partial<Record<WriteOperationKey, CeilingFacts>>

/** Records around the bulk lines (1 to 5) as often as far from them. */
export const recordsArb = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 6 }) },
  { weight: 1, arbitrary: fc.constantFrom(5, 6) },
  { weight: 1, arbitrary: fc.integer({ min: 6, max: 500 }) },
)

/** A call's units: small most of the time (so grants admit them), sometimes past every limit drawn. */
export const unitsArb = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 3 }) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 10 }) },
)

/** A largest-call limit (ceiling or grant): above most calls most of the time, at or below them sometimes. */
export const unitsMaxArb = fc.oneof(
  { weight: 3, arbitrary: fc.integer({ min: 3, max: 10 }) },
  { weight: 1, arbitrary: fc.integer({ min: 1, max: 3 }) },
)

/**
 * The ceiling's M3 limits, drawn: the largest call around the drawn units, the bulk threshold 1 to 5
 * (D3's 5 half the time, so a grant can still cover a few records), any batch size, any row revision.
 */
export const ceilingLimitsArb = fc.record({
  unitsMax: unitsMaxArb,
  bulkThreshold: fc.oneof({ weight: 1, arbitrary: fc.constant(5) }, { weight: 1, arbitrary: fc.integer({ min: 1, max: 5 }) }),
  batchMax: fc.integer({ min: 1, max: 500 }),
  rev: fc.integer({ min: 1, max: 3 }),
})

/** The ceiling's M3 limits at 0760's defaults (M2's rules: one unit per call, bulk past 5, batches of 500). */
export const M2_CEILING_LIMITS = { unitsMax: 1, bulkThreshold: 5, batchMax: 500, rev: 1 } as const

/** The ceilings: the action's operation enabled most of the time, either revision; the other one anything or absent. */
export const ceilingsArb = (op: WriteOperationKey): fc.Arbitrary<Ceilings> => fc.record({
  mine: fc.oneof(
    { weight: 4, arbitrary: fc.record({ enabled: fc.constant(true), perDayMax: fc.integer({ min: 1, max: 50 }), loweredRev: fc.integer({ min: 1, max: 2 }), limits: ceilingLimitsArb }).map(({ limits, ...c }) => ({ ...c, ...limits })) },
    { weight: 1, arbitrary: fc.record({ enabled: fc.constant(false), perDayMax: fc.integer({ min: 1, max: 50 }), loweredRev: fc.integer({ min: 1, max: 2 }), limits: ceilingLimitsArb }).map(({ limits, ...c }) => ({ ...c, ...limits })) },
    { weight: 1, arbitrary: fc.constant(null) },
  ),
  other: fc.option(fc.record({ enabled: fc.boolean(), perDayMax: fc.integer({ min: 1, max: 50 }), loweredRev: fc.integer({ min: 1, max: 2 }), limits: ceilingLimitsArb }).map(({ limits, ...c }) => ({ ...c, ...limits })), { nil: null }),
}).map(({ mine, other }) => {
  const out: Ceilings = {}
  if (mine) out[op] = mine
  const otherOp = OPS.find(o => o !== op)!
  if (other) out[otherOp] = other
  return out
})

const PERTURB = ['none', 'none', 'none', 'none', 'none', 'none', 'none', 'none', 'holder_other', 'holder_brand', 'account', 'gen', 'operation', 'scope', 'tags', 'policy', 'role', 'ceiling', 'revoked', 'for_all', 'for_all'] as const

/**
 * Two routines, and two instruction digests (`instructionSha`: SHA-256 of the instruction, lower-case hex).
 * A routine's call carries one of them (or none); a grant is a person's (no routine), the call's own routine at its
 * instruction, or that routine at another instruction (it changed since), or another routine.
 */
export const SHA_1 = '1'.repeat(64)
export const SHA_2 = '2'.repeat(64)
export const ROUTINE_A: RoutineRef = { id: 'rt_AAAAAAAAAAAAAAAAAAAAAA', instructionSha: SHA_1 }
export const ROUTINE_B: RoutineRef = { id: 'rt_BBBBBBBBBBBBBBBBBBBBBB', instructionSha: SHA_1 }
const ROUTINE_PERTURB = ['person', 'person', 'own', 'own', 'own', 'other_instruction', 'other_routine'] as const

/**
 * The routine a grant is for, relative to the call's: a person's grant (null), the call's own routine and instruction,
 * the same routine at another instruction, or another routine. A call with no routine (a chat's or a job's) gets
 * routine A's grant for `own`, so a routine grant meets a chat's call too.
 */
const grantRoutine = (p: (typeof ROUTINE_PERTURB)[number], call: RoutineRef | null): RoutineRef | null => {
  const own = call ?? ROUTINE_A
  switch (p) {
    case 'person': return null
    case 'own': return own
    case 'other_instruction': return { ...own, instructionSha: own.instructionSha === SHA_1 ? SHA_2 : SHA_1 }
    case 'other_routine': return own.id === ROUTINE_A.id ? ROUTINE_B : ROUTINE_A
  }
}

/** The digests of the tag sets "vip" and "rush" (`tagsDigest`, pinned in operations.test.ts for "vip"). */
export const VIP_TAGS = 'f9505a739a8fb8e851942c3f973d4bbb'
export const RUSH_TAGS = '2d1fd0086934aca9129323fd90ba6b15'
/** The same shop for another exact tag set (a store-wide key gets one). */
const otherTags = (key: string): string =>
  /tags=[0-9a-f]{32}/.test(key) ? key.replace(/tags=([0-9a-f]{32})/, (_, d: string) => `tags=${d === VIP_TAGS ? RUSH_TAGS : VIP_TAGS}`) : `${key}&tags=${RUSH_TAGS}`

/** One grant for this action: covering, or covering but for one perturbation. */
export const grantArb = (r: Resolved, ceilings: Ceilings, asker: Asker | null, i: number, ids: { other: string }, routine: RoutineRef | null = null): fc.Arbitrary<GrantFacts> =>
  fc.record({
    p: fc.constantFrom(...PERTURB), perDay: fc.integer({ min: 1, max: 50 }), unitsMax: unitsMaxArb, brandRole: fc.constantFrom('member' as const, 'admin' as const), mineRole: fc.constantFrom('member' as const, 'admin' as const),
    rp: fc.constantFrom(...ROUTINE_PERTURB),
  }).map(({ p, perDay, unitsMax, brandRole, mineRole, rp }) => {
    const loweredRev = ceilings[r.operation]?.loweredRev ?? 1
    const askerId = asker?.memberId ?? 'm_nobody'
    // A covering grant for the asker: granted at or below their role.
    const role = asker?.role === 'admin' ? mineRole : 'member'
    const g: GrantFacts = {
      id: `pg_t${String(i).padStart(21, '0')}`, holder: `member:${askerId}`, accountId: r.accountId, accountGen: r.accountGen,
      operation: r.operation, scopeKey: r.scopeKey, perDay, unitsMax, policyRev: POLICY_REV, grantedRole: role, ceilingRev: loweredRev, revokedAtMs: null,
      routine: grantRoutine(rp, routine),
    }
    switch (p) {
      case 'none': return g
      case 'holder_other': return { ...g, holder: `member:${ids.other}` }
      case 'holder_brand': return { ...g, holder: 'brand', grantedRole: brandRole }
      // An Admin's Always allow for the workspace, whatever the call's scope or routine; a routine's own is no such grant.
      case 'for_all': return { ...g, holder: 'brand', grantedRole: brandRole, scopeKey: ANY_SCOPE, routine: rp === 'other_routine' ? g.routine! : null }
      case 'account': return { ...g, accountId: `${r.accountId}x` }
      case 'gen': return { ...g, accountGen: r.accountGen + 1 }
      case 'operation': return { ...g, operation: OPS.find(o => o !== r.operation)! }
      case 'scope': return { ...g, scopeKey: `${r.scopeKey}x` }
      case 'tags': return { ...g, scopeKey: otherTags(r.scopeKey) }
      case 'policy': return { ...g, policyRev: POLICY_REV + 1 }
      case 'role': return { ...g, grantedRole: 'admin' }
      case 'ceiling': return { ...g, ceilingRev: loweredRev + 1 }
      case 'revoked': return { ...g, revokedAtMs: 5 }
    }
  })

export const originArb = fc.constantFrom('chat' as const, 'job' as const, 'chat' as const, 'routine' as const)

/**
 * A routine's call carries its routine most of the time (A or B), sometimes none (the routine was changed
 * since its run started); a chat's or a job's carries none.
 */
const callRoutineArb = fc.oneof({ weight: 4, arbitrary: fc.constant(ROUTINE_A) }, { weight: 1, arbitrary: fc.constant(ROUTINE_B) }, { weight: 1, arbitrary: fc.constant(null) })

export const ctxArb = (askerId: string, withNull: boolean): fc.Arbitrary<DecideCtx> => fc.record({
  asker: withNull
    ? fc.oneof({ weight: 6, arbitrary: fc.record({ memberId: fc.constant(askerId), role: fc.constantFrom('member' as const, 'admin' as const) }) }, { weight: 1, arbitrary: fc.constant(null) })
    : fc.record({ memberId: fc.constant(askerId), role: fc.constantFrom('member' as const, 'admin' as const) }),
  origin: originArb,
  chatId: fc.constant('c_chat'),
  nowMs: fc.constant(1_800_000_000_000),
  routine: callRoutineArb,
}).map(c => ({ ...c, routine: c.origin === 'routine' ? c.routine : null }))

/** The action's policy revision: current most of the time. */
export const policyRevArb = fc.oneof({ weight: 4, arbitrary: fc.constant(POLICY_REV) }, { weight: 1, arbitrary: fc.constant(POLICY_REV + 1) })
