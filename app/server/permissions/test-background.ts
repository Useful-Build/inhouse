// fast-check generators and the reference for the background-run permission tests (Stage 1 M5-G1a, N63 and N65). Never
// imported by the Worker. The reference shares no code with decide.ts or background.ts: the scope, its key and every
// covering rule are written again here from N63's words, so a bug in one isn't copied into its own check.
import { fc } from '@fast-check/vitest'
import { POLICY_REV } from './policy.ts'
import { NOW_MS, OPS, recordsArb, unitsArb, unitsMaxArb } from './test-arbitraries.ts'
import type { Ceilings } from './test-arbitraries.ts'
import type { DecideFacts, GrantFacts, Resolved, Verdict } from './types.ts'

export const CHECK = `wc_${'A'.repeat(22)}`
export const OTHER_CHECK = `wc_${'B'.repeat(22)}`
export const SHOP = 'store-a'
export const TAGS = ['vip', 'Rush', 'gift'] as const

/** The scope's key as N9 defines it: names sorted, `name=value` joined by `&`, each part URI-encoded. */
export const keyOf = (scope: Readonly<Record<string, string>>): string =>
  Object.keys(scope).sort().map(k => `${encodeURIComponent(k)}=${encodeURIComponent(scope[k]!)}`).join('&')

/** N63's background scope for `tag_add`: the shop, the sorted tags (as JSON) and the check. */
export const bgScope = (tags: readonly string[], check = CHECK, shop = SHOP): Record<string, string> =>
  ({ check, shop, tags: JSON.stringify([...tags].sort()) })

/**
 * How a background request's scope was resolved: `background` is the right one; the rest are wrong in one way each (a
 * chat's `{ shop }`, the tags unsorted, another tag set than the arguments', a malformed check, a key that isn't the
 * scope's).
 */
export const SCOPINGS = ['background', 'background', 'background', 'background', 'chat', 'unsorted', 'stale_tags', 'bad_check', 'key_mismatch'] as const
export type Scoping = (typeof SCOPINGS)[number]

const EFFECTS_NONE = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const

export interface BgCase { r: Resolved; tags: string[]; scoping: Scoping }

/**
 * A background run's resolved request: `tag_add` most of the time (any other operation sometimes), 1 to 3 tags, any
 * scoping, records around the bulk lines, units around the limits, effects mostly none.
 */
export const bgResolvedArb = (effectsOf: (op: Resolved['operation']) => fc.Arbitrary<Resolved['effects']> = () => fc.oneof(
  { weight: 4, arbitrary: fc.constant(EFFECTS_NONE) },
  { weight: 1, arbitrary: fc.record({ money: fc.boolean(), customer: fc.boolean(), destructive: fc.boolean(), access: fc.boolean(), unreviewed: fc.boolean() }) },
)): fc.Arbitrary<BgCase> => fc.record({
  operation: fc.oneof({ weight: 4, arbitrary: fc.constant('shopify.order.tag_add' as const) }, { weight: 1, arbitrary: fc.constantFrom(...OPS) }),
  tags: fc.shuffledSubarray<string>([...TAGS], { minLength: 1 }),
  scoping: fc.constantFrom(...SCOPINGS),
  records: recordsArb,
  units: unitsArb,
  policyRev: fc.oneof({ weight: 4, arbitrary: fc.constant(POLICY_REV) }, { weight: 1, arbitrary: fc.constant(POLICY_REV + 1) }),
  accountGen: fc.constantFrom(1_000, 2_000),
}).chain(x => effectsOf(x.operation).map(effects => {
  const right = bgScope(x.tags)
  const scope: Record<string, string> =
    x.scoping === 'chat' ? { shop: SHOP }
    : x.scoping === 'unsorted' ? { ...right, tags: JSON.stringify([...x.tags].sort().reverse()) }
    : x.scoping === 'stale_tags' ? { ...right, tags: JSON.stringify(([...TAGS] as string[]).filter(t => !x.tags.includes(t)).sort().concat(x.tags.length === TAGS.length ? ['extra'] : [])) }
    : x.scoping === 'bad_check' ? { ...right, check: 'wc_short' }
    : right
  const scopeKey = x.scoping === 'key_mismatch' ? keyOf(bgScope(x.tags, OTHER_CHECK)) : keyOf(scope)
  const r: Resolved = {
    operation: x.operation, args: { orderIds: ['gid://shopify/Order/1'], tags: x.tags }, accountId: 'shopify:store', accountGen: x.accountGen,
    scope, scopeKey, records: x.records, units: x.units, effects, memberMay: true, payloadHash: '0'.repeat(64), policyRev: x.policyRev,
  }
  return { r, tags: x.tags, scoping: x.scoping }
}))

/** One grant for a background request: covering, or covering but for one perturbation (N63's plants among them). */
const BG_PERTURB = ['none', 'none', 'none', 'none', 'none', 'none', 'member_holder', 'brand_member_role', 'runs_all', 'expired', 'expired_past', 'expiring',
  'revoked', 'other_tags', 'other_check', 'chat_scope', 'account', 'gen', 'operation', 'policy', 'ceiling'] as const
export type BgPerturb = (typeof BG_PERTURB)[number]

export const bgGrantArb = (c: BgCase, ceilings: Ceilings, i: number): fc.Arbitrary<GrantFacts & { p: BgPerturb }> =>
  fc.record({ p: fc.constantFrom(...BG_PERTURB), unitsMax: unitsMaxArb, perDay: fc.integer({ min: 1, max: 50 }) }).map(({ p, unitsMax, perDay }) => {
    const r = c.r
    const g: GrantFacts = {
      id: `pg_bg${String(i).padStart(19, '0')}`, holder: 'brand', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation,
      scopeKey: keyOf(bgScope(c.tags)), perDay, unitsMax, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: ceilings[r.operation]?.loweredRev ?? 1,
      revokedAtMs: null, runsIn: 'background', expiresAtMs: NOW_MS + 90 * 86_400_000,
    }
    const other = TAGS.find(t => !c.tags.includes(t)) ?? 'extra'
    const out: GrantFacts = (() => {
      switch (p) {
        case 'none': return g
        case 'member_holder': return { ...g, holder: 'member:m_asker' }
        case 'brand_member_role': return { ...g, grantedRole: 'member' as const }
        case 'runs_all': return { ...g, runsIn: 'all' as const }
        case 'expired': return { ...g, expiresAtMs: NOW_MS }
        case 'expired_past': return { ...g, expiresAtMs: NOW_MS - 1 }
        case 'expiring': return { ...g, expiresAtMs: NOW_MS + 1 }
        case 'revoked': return { ...g, revokedAtMs: 5 }
        case 'other_tags': return { ...g, scopeKey: keyOf(bgScope([...c.tags, other])) }
        case 'other_check': return { ...g, scopeKey: keyOf(bgScope(c.tags, OTHER_CHECK)) }
        case 'chat_scope': return { ...g, scopeKey: keyOf({ shop: SHOP }) }
        case 'account': return { ...g, accountId: 'shopify:other' }
        case 'gen': return { ...g, accountGen: r.accountGen + 1 }
        case 'operation': return { ...g, operation: OPS.find(o => o !== r.operation)! }
        case 'policy': return { ...g, policyRev: POLICY_REV + 1 }
        case 'ceiling': return { ...g, ceilingRev: (ceilings[r.operation]?.loweredRev ?? 1) + 1 }
      }
    })()
    return { ...out, p }
  })

// ---------- the reference, from N63 and N65 ----------

/** The request carries its own background scope: `tag_add`, exactly `{ check, shop, tags }`, the arguments' tags sorted. */
export function bgScoped(r: Resolved): boolean {
  if (r.operation !== 'shopify.order.tag_add') return false
  const names = Object.keys(r.scope).sort().join(',')
  const tags = (r.args as { tags?: string[] }).tags ?? []
  return names === 'check,shop,tags' && /^wc_[A-Za-z0-9_-]{22}$/.test(r.scope.check!) && r.scope.shop!.length > 0
    && r.scope.tags === JSON.stringify([...tags].sort()) && r.scopeKey === keyOf(r.scope)
}

/** Which grants cover a background request: a live, unexpired brand grant an Admin made for background work, on its key. */
export function bgCovering(f: DecideFacts, r: Resolved, nowMs: number): GrantFacts[] {
  const c = f.ceiling[r.operation]
  if (!c) return []
  return f.grants.filter(g => g.runsIn === 'background' && g.holder === 'brand' && g.grantedRole === 'admin' && g.revokedAtMs === null
    && (g.expiresAtMs === null || nowMs < g.expiresAtMs) && g.accountId === r.accountId && g.accountGen === r.accountGen
    && g.operation === r.operation && g.scopeKey === r.scopeKey && g.ceilingRev === c.loweredRev && g.policyRev === POLICY_REV && r.policyRev === POLICY_REV)
}

/** N65's verdict for a background request, from the words. */
export function bgWant(f: DecideFacts, r: Resolved, nowMs: number): Verdict {
  const c = f.ceiling[r.operation]
  if (!c || !c.enabled) return { verdict: 'refuse', reason: 'over_ceiling' }
  if (r.units > c.unitsMax) return { verdict: 'refuse', reason: 'over_limit' }
  if (!bgScoped(r) || Object.values(r.effects).some(Boolean) || r.records > c.bulkThreshold) return { verdict: 'refuse', reason: 'not_in_background' }
  const covering = bgCovering(f, r, nowMs)
  const admits = covering.filter(g => r.units <= g.unitsMax).map(g => g.id).sort()
  if (admits.length > 0) return { verdict: 'run', grantId: admits[0]! }
  if (covering.length > 0) return { verdict: 'refuse', reason: 'over_limit' }
  return { verdict: 'ask', nudge: false, approver: 'admins' }
}
