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
// Stage 1 M3-L (N23), written before the code:
//  I9. never `run` past any limit: a call past the ceiling's `units_max` is refused `over_limit` (after `over_ceiling`
//      only), whatever the asker, origin or grants; a `run` is under a grant whose own `units_max` admits the call;
//  I10. `units_max` is per call: a covering grant runs exactly the calls its `units_max` admits, whatever its daily
//      count (that is the reservation's), and a call it doesn't admit is `exact` `count`, never `ask` or `run`;
//  I11. (Stage 1 M3-X, N25; it replaces M3-L's "no `admins` verdict before M3-X") an `admins` card is exactly a member
//      asking for an operation their role can't approve, past steps 1 to 3: exact, never run or ask, whatever the
//      origin, grants or nudge count, its guardrail the effect's (else `bulk`, else `access`); every other exact card is
//      the asker's, and nothing is refused `needs_admin` any more.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { decideCore } from './decide.ts'
import { POLICY_REV } from './policy.ts'
import { resolve } from './resolve.ts'
import { NOW_MS, OPS, ceilingsArb, ctxArb, grantArb, policyRevArb, recordsArb, unitsArb } from './test-arbitraries.ts'
import { OTHER_CHECK, SHOP, bgGrantArb, bgResolvedArb, bgScope, bgWant, keyOf } from './test-background.ts'
import type { Asker, DecideCtx, DecideFacts, GrantFacts, Resolved, ResolveFacts, WriteOperationKey } from './types.ts'

const ASKER_ID = 'm_asker'

const effectsArb = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ money: false, customer: false, destructive: false, access: false, unreviewed: false }) },
  { weight: 1, arbitrary: fc.record({ money: fc.boolean(), customer: fc.boolean(), destructive: fc.boolean(), access: fc.boolean(), unreviewed: fc.boolean() }) },
)
/** Made-up resolved entries: every flag drawn, not only the two real operations' values. */
const resolvedArb: fc.Arbitrary<Resolved> = fc.record({
  operation: fc.constantFrom(...OPS),
  accountId: fc.constantFrom('shopify:store', 'slack:workspace'),
  accountGen: fc.constantFrom(1_000, 2_000),
  scopeKey: fc.constantFrom('shop=store-a', 'channelId=C0123ABCD'),
  records: recordsArb,
  units: unitsArb,
  effects: effectsArb,
  memberMay: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }),
  policyRev: policyRevArb,
}).map(x => ({ ...x, args: {}, scope: {}, payloadHash: '0'.repeat(64) }))

const caseArb = fc.tuple(resolvedArb, ctxArb(ASKER_ID, true)).chain(([r, ctx]) => ceilingsArb(r.operation).chain(ceiling => fc.record({
  r: fc.constant(r),
  ctx: fc.constant(ctx),
  f: fc.record({
    ceiling: fc.constant(ceiling),
    grants: fc.integer({ min: 0, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => grantArb(r, ceiling, ctx.asker, i, { other: 'm_other' })))),
    allowOnceCount: fc.integer({ min: 0, max: 5 }),
  }) as fc.Arbitrary<DecideFacts>,
})))

// ---------- the reference, written from N9's words ----------

const rank = (role: 'member' | 'admin') => (role === 'admin' ? 2 : 1)
/**
 * I1's reference: which grants cover this action for this asker. Stage 1 M5 (N63): only a grant made for chats, jobs and
 * routines (`runs_in = 'all'`), and not expired at the decision's time (`ctxArb`'s fixed `NOW_MS`).
 */
function covering(f: DecideFacts, asker: Asker, r: Resolved): GrantFacts[] {
  const c = f.ceiling[r.operation]
  if (!c) return []
  return f.grants.filter(g => {
    const holderOk = g.holder === 'brand' ? g.grantedRole === 'admin' : g.holder === `member:${asker.memberId}` && rank(asker.role) >= rank(g.grantedRole)
    return holderOk && g.revokedAtMs === null && g.runsIn === 'all' && (g.expiresAtMs === null || NOW_MS < g.expiresAtMs) && g.accountId === r.accountId && g.accountGen === r.accountGen &&
      g.operation === r.operation && g.scopeKey === r.scopeKey && g.ceilingRev === c.loweredRev &&
      g.policyRev === POLICY_REV && r.policyRev === POLICY_REV
  })
}
const guardrailed = (f: DecideFacts, r: Resolved) => Object.values(r.effects).some(Boolean) || r.records > (f.ceiling[r.operation]?.bulkThreshold ?? 0)
const enabled = (f: DecideFacts, r: Resolved) => f.ceiling[r.operation]?.enabled === true
/** Within the ceiling's largest single call (N23). */
const withinCeiling = (f: DecideFacts, r: Resolved) => r.units <= (f.ceiling[r.operation]?.unitsMax ?? 0)
/** The covering grants whose own largest call admits these units. */
const admitting = (f: DecideFacts, asker: Asker, r: Resolved) => covering(f, asker, r).filter(g => r.units <= g.unitsMax)

describe('decideCore', () => {
  test.prop([caseArb])('I1: never runs without a live covering grant, and runs under one when it may', ({ r, ctx, f }) => {
    const v = decideCore(f, ctx, r)
    if (v.verdict === 'run') {
      expect(ctx.asker).not.toBeNull()
      expect(admitting(f, ctx.asker as Asker, r).map(g => g.id)).toContain(v.grantId)
    }
    if (enabled(f, r) && withinCeiling(f, r) && ctx.asker && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r) && ctx.origin !== 'routine' && admitting(f, ctx.asker, r).length > 0) {
      expect(v.verdict).toBe('run')
    }
  })

  test.prop([caseArb])('I2: a guardrail is never run or ask: exact, or a refusal that comes first', ({ r, ctx, f }) => {
    fc.pre(guardrailed(f, r))
    const v = decideCore(f, ctx, r)
    expect(['exact', 'refuse']).toContain(v.verdict)
    if (v.verdict === 'exact') expect(v.guardrail).toBe(Object.values(r.effects).some(Boolean) ? ['money', 'customer', 'destructive', 'access', 'unreviewed'].find(k => r.effects[k as keyof typeof r.effects]) : 'bulk')
  })

  test.prop([caseArb])('I3: outside the ceiling is over_ceiling, whatever else holds', ({ r, ctx, f }) => {
    fc.pre(!enabled(f, r))
    expect(decideCore(f, ctx, r)).toEqual({ verdict: 'refuse', reason: 'over_ceiling' })
  })

  test.prop([caseArb])('I4: a routine never runs', ({ r, ctx, f }) => {
    expect(decideCore(f, { ...ctx, origin: 'routine' }, r).verdict).not.toBe('run')
  })

  test.prop([caseArb])('I5: no one to ask is refused, and a member never runs or asks for what their role can\'t approve', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r))
    expect(decideCore(f, { ...ctx, asker: null }, r)).toEqual({ verdict: 'refuse', reason: 'no_one_to_ask' })
    expect(decideCore(f, { ...ctx, asker: { memberId: ASKER_ID, role: 'member' } }, { ...r, memberMay: false })).toMatchObject({ verdict: 'exact', approver: 'admins' })
  })

  test.prop([caseArb])('I6: another member\'s grant never covers the asker', ({ r, ctx, f }) => {
    const others = { ...f, grants: f.grants.filter(g => g.holder === 'member:m_other') }
    expect(decideCore(others, ctx, r).verdict).not.toBe('run')
  })

  test.prop([caseArb])('I7: ask when nothing refuses, no guardrail and no grant covers; nudge from 3 Allow once', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r) && ctx.asker !== null && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r))
    const asker = ctx.asker as Asker
    const v = decideCore(f, ctx, r)
    if (ctx.origin === 'routine') expect(v).toEqual({ verdict: 'ask', nudge: false })
    else if (covering(f, asker, r).length === 0) expect(v).toEqual({ verdict: 'ask', nudge: f.allowOnceCount >= 3 })
  })

  test.prop([caseArb])('I9: never runs past a limit: over the ceiling\'s largest call is over_limit, and a run is within its grant\'s', ({ r, ctx, f }) => {
    const v = decideCore(f, ctx, r)
    if (enabled(f, r) && !withinCeiling(f, r)) expect(v).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    if (v.verdict === 'run') {
      expect(withinCeiling(f, r)).toBe(true)
      expect(r.units).toBeLessThanOrEqual(f.grants.find(g => g.id === v.grantId)!.unitsMax)
    }
    // Past the ceiling, no asker, origin or grant changes the answer.
    if (enabled(f, r) && !withinCeiling(f, r)) {
      expect(decideCore(f, { ...ctx, asker: null, origin: 'routine' }, r)).toEqual({ verdict: 'refuse', reason: 'over_limit' })
      expect(decideCore({ ...f, grants: [] }, ctx, { ...r, memberMay: false })).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    }
  })

  test.prop([caseArb])('I10: units_max is per call: a covering grant runs what it admits, whatever its daily count, else exact count', ({ r, ctx, f }) => {
    fc.pre(enabled(f, r) && withinCeiling(f, r) && ctx.asker !== null && (ctx.asker.role === 'admin' || r.memberMay) && !guardrailed(f, r) && ctx.origin !== 'routine')
    const asker = ctx.asker as Asker
    fc.pre(covering(f, asker, r).length > 0)
    const v = decideCore(f, ctx, r)
    if (admitting(f, asker, r).length > 0) expect(v.verdict).toBe('run')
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
      const want = effect ?? (r.records > f.ceiling[r.operation]!.bulkThreshold ? 'bulk' : 'access')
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

// ---------- resolve ----------

const facts = (over: Partial<ResolveFacts> = {}): ResolveFacts => ({
  nowMs: 1_800_000_000_000,
  accounts: {
    // Stage 1 M3-S2: the shop's currency, so a refund in it resolves.
    shopify: { accountId: 'shopify:store', connectedAtMs: 1_000, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: 'USD' },
    slack: { accountId: 'slack:workspace', connectedAtMs: 2_000, connected: true, paused: false, label: 'Slack', shop: null, currency: null },
  },
  listedChannels: [{ id: 'C0123ABCD', name: 'ops' }],
  // Stage 1 M4-W2 (N46): one live connection with one confirmed write tool, as the hub's `listWriteTools` answers it.
  connections: [{
    accountId: 'mcp:notes', label: 'Notes desk', generation: 3_000, policyRev: 4, paused: false, trusted: false, live: true,
    writeTools: [{ name: 'notes_write', hubName: 'notes_notes_write', defHash: 'a'.repeat(64) }],
  }],
  ...over,
})
const validArgs = {
  'shopify.order.tag_add': { orderIds: ['gid://shopify/Order/42'], tags: ['vip'] },
  'slack.channel.post': { channel: '#ops', text: 'Restock done' },
  'shopify.order.tag_remove': { orderIds: ['gid://shopify/Order/42'], tags: ['vip'] },
  'shopify.draft_order.create': { lines: [{ variantId: 'gid://shopify/ProductVariant/7', quantity: 1 }] },
  // Stage 1 M3-S2: one unit each (a stock unit, a cent), so every operation resolves to 1 record and 1 unit here.
  'shopify.inventory.restock': { inventoryItemId: 'gid://shopify/InventoryItem/8', locationId: 'gid://shopify/Location/6', quantity: 1, reason: 'restock' },
  'shopify.inventory.reduce': { inventoryItemId: 'gid://shopify/InventoryItem/8', locationId: 'gid://shopify/Location/6', quantity: 1, reason: 'damaged' },
  'shopify.refund.create': { orderId: 'gid://shopify/Order/42', lines: [{ lineItemId: 'gid://shopify/LineItem/1', quantity: 1 }], amount: { minor: 1, currency: 'USD' }, restock: false, notifyCustomer: false },
  // Stage 1 M4-W2: the server sets `connection` and `tool` (egress/actions.ts); the model's own are `arguments`.
  'mcp.tool.call': { connection: 'mcp:notes', tool: 'notes_write', arguments: { folder: 'ops', text: 'hi' } },
} as const

describe('resolve (I8)', () => {
  test.prop([fc.string().filter(s => !OPS.includes(s as WriteOperationKey)), fc.anything()])('refuses an unknown operation', async (op, args) => {
    expect(await resolve(facts(), { operation: op as WriteOperationKey, args })).toEqual({ refuse: { verdict: 'refuse', reason: 'unknown_operation' } })
  })

  test.prop([fc.constantFrom(...OPS), fc.anything().filter(a => typeof a !== 'object' || a === null || Array.isArray(a))])('refuses arguments that aren\'t an object', async (op, args) => {
    expect(await resolve(facts(), { operation: op, args })).toEqual({ refuse: { verdict: 'refuse', reason: 'invalid_args' } })
  })

  test.prop([fc.constantFrom(...OPS), fc.dictionary(fc.constantFrom('accountId', 'accountGen', 'connectedAtMs', 'shop', 'extra', 'defHash', 'generation', 'policyRev'), fc.jsonValue(), { minKeys: 1 })])(
    'refuses any extra key (the account never comes from the arguments)',
    async (op, extra) => {
      expect(await resolve(facts(), { operation: op, args: { ...validArgs[op], ...extra } })).toEqual({ refuse: { verdict: 'refuse', reason: 'invalid_args' } })
    },
  )

  test.prop([fc.constantFrom(...OPS.filter(o => o !== 'mcp.tool.call')), fc.integer({ min: 1, max: 9e12 })])('takes the account and its generation from the connected account', async (op, gen) => {
    const f = facts()
    const key = op === 'slack.channel.post' ? 'slack' : 'shopify'
    const got = await resolve({ ...f, accounts: { ...f.accounts, [key]: { ...f.accounts[key]!, connectedAtMs: gen } } }, { operation: op, args: validArgs[op] })
    expect(got).toMatchObject({ operation: op, accountId: f.accounts[key]!.accountId, accountGen: gen, policyRev: POLICY_REV, records: 1, units: 1 })
  })

  // Stage 1 M4-W2 (N46): a connection's write takes its account, generation, hash and policy revision from the hub's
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

// ---------- Stage 1 M5-G1a: a background run's request (N63, N65) ----------
// Invariants, written before the code (the reference is test-background.ts, sharing no code with decide.ts):
//  B1. for origin `proactive`, `decideCore` gives exactly N65's verdict: over_ceiling, then over_limit past the ceiling's
//      largest call, then `not_in_background` for any operation but `tag_add`, a request not on its own background scope
//      (the chat's `{ shop }`, unsorted or other tags, a malformed check, a key that isn't the scope's) or any guardrail;
//      then `run` under a live, unexpired brand grant an Admin made for background work on that scope that admits the
//      units, `over_limit` when such grants exist and none admits them, else an Admins card (`ask`, no nudge);
//  B2. the asker never matters to a background decision (it has none; one passed in is ignored);
//  B3. a background grant never covers a chat, a job or a routine, whatever its scope;
//  B4. never an `exact` card, never a nudge, and never a grant held by a member, made for `all`, made by a member role,
//      expired, revoked or on another tag or check.
describe('decideCore for a background run (M5-G1a)', () => {
  const bgCaseArb = bgResolvedArb().chain(c => ceilingsArb(c.r.operation).chain(ceilings => fc.record({
    c: fc.constant(c),
    f: fc.record({
      ceiling: fc.constant(ceilings),
      grants: fc.integer({ min: 0, max: 4 }).chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => bgGrantArb(c, ceilings, i)))),
      allowOnceCount: fc.integer({ min: 0, max: 5 }),
    }) as fc.Arbitrary<DecideFacts>,
  })))
  const bgCtx = { asker: null, origin: 'proactive' as const, chatId: 'c_bg', nowMs: NOW_MS }
  const tally = new Map<string, number>()
  const count = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1)

  test.prop([bgCaseArb], { numRuns: 2_000 })('B1: exactly N65\'s verdict', ({ c, f }) => {
    const v = decideCore(f, bgCtx, c.r)
    expect(v, JSON.stringify({ scoping: c.scoping, grants: f.grants })).toEqual(bgWant(f, c.r, NOW_MS))
    count(v.verdict === 'refuse' ? v.reason : v.verdict)
  })

  test.prop([bgCaseArb, fc.constantFrom('member' as const, 'admin' as const)])('B2: the asker never matters', ({ c, f }, role) => {
    expect(decideCore(f, { ...bgCtx, asker: { memberId: ASKER_ID, role } }, c.r)).toEqual(decideCore(f, bgCtx, c.r))
  })

  test.prop([bgCaseArb, fc.constantFrom('chat' as const, 'job' as const, 'routine' as const), fc.constantFrom('member' as const, 'admin' as const)])(
    'B3: a background grant never covers a chat, a job or a routine', ({ c, f }, origin, role) => {
      const v = decideCore(f, { ...bgCtx, origin, asker: { memberId: ASKER_ID, role } }, c.r)
      if (v.verdict === 'run') expect(f.grants.find(g => g.id === v.grantId)!.runsIn).toBe('all')
      // Every grant drawn here is a brand grant; only those made for `all` may run anything outside background work.
      if (f.grants.every(g => g.runsIn === 'background')) expect(v.verdict).not.toBe('run')
    },
  )

  test.prop([bgCaseArb])('B4: never exact, never a nudge, never a grant N63 rules out', ({ c, f }) => {
    const v = decideCore(f, bgCtx, c.r)
    expect(v.verdict).not.toBe('exact')
    if (v.verdict === 'ask') expect(v).toEqual({ verdict: 'ask', nudge: false, approver: 'admins' })
    if (v.verdict === 'run') {
      const g = f.grants.find(x => x.id === v.grantId) as GrantFacts & { p: string }
      expect(['none', 'expiring']).toContain(g.p)
    }
  })

  it('reached every answer (a generator that stops drawing one proves nothing)', () => {
    for (const k of ['run', 'ask', 'over_ceiling', 'over_limit', 'not_in_background']) expect(tally.get(k) ?? 0, k).toBeGreaterThan(10)
  })

  // The plants, one by one (N72): each is a grant the property draws, pinned here so its answer is never left to chance.
  describe('the G1a plants, pinned', () => {
    const ceiling = { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 5, bulkThreshold: 5, batchMax: 500, rev: 1 }
    const r: Resolved = {
      operation: 'shopify.order.tag_add', args: { orderIds: ['gid://shopify/Order/1'], tags: ['vip'] }, accountId: 'shopify:store', accountGen: 1_000,
      scope: bgScope(['vip']), scopeKey: keyOf(bgScope(['vip'])), records: 1, units: 1,
      effects: { money: false, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, payloadHash: '0'.repeat(64), policyRev: POLICY_REV,
    }
    const grant: GrantFacts = {
      id: 'pg_bgPinAAAAAAAAAAAAAAAA', holder: 'brand', accountId: r.accountId, accountGen: r.accountGen, operation: r.operation, scopeKey: r.scopeKey,
      perDay: 50, unitsMax: 5, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null, runsIn: 'background', expiresAtMs: NOW_MS + 1,
    }
    const decide = (g: Partial<GrantFacts>, rr: Partial<Resolved> = {}, ctx: Partial<DecideCtx> = {}) =>
      decideCore({ ceiling: { [r.operation]: ceiling }, grants: [{ ...grant, ...g }], allowOnceCount: 9 }, { ...bgCtx, ...ctx }, { ...r, ...rr })
    const ASKS = { verdict: 'ask', nudge: false, approver: 'admins' }

    it('control: the covering background grant runs it', () => expect(decide({})).toEqual({ verdict: 'run', grantId: grant.id }))
    it('a member grant used in background asks', () => expect(decide({ holder: 'member:m_asker' })).toEqual(ASKS))
    it('an `all` grant used in background asks', () => expect(decide({ runsIn: 'all' })).toEqual(ASKS))
    it('a background grant used in a chat never runs', () => {
      expect(decide({}, { scope: { shop: SHOP }, scopeKey: `shop=${SHOP}` }, { origin: 'chat', asker: { memberId: ASKER_ID, role: 'admin' } }).verdict).toBe('ask')
      expect(decide({ scopeKey: `shop=${SHOP}` }, { scope: { shop: SHOP }, scopeKey: `shop=${SHOP}` }, { origin: 'chat', asker: { memberId: ASKER_ID, role: 'admin' } }).verdict).toBe('ask')
      // Control: the same grant made for `all` runs the chat's call.
      expect(decide({ scopeKey: `shop=${SHOP}`, runsIn: 'all' }, { scope: { shop: SHOP }, scopeKey: `shop=${SHOP}` }, { origin: 'chat', asker: { memberId: ASKER_ID, role: 'admin' } }).verdict).toBe('run')
    })
    it('an expired grant asks, at its expiry and after; a moment before, it runs', () => {
      expect(decide({ expiresAtMs: NOW_MS })).toEqual(ASKS)
      expect(decide({ expiresAtMs: NOW_MS - 1 })).toEqual(ASKS)
      expect(decide({ expiresAtMs: NOW_MS + 1 })).toEqual({ verdict: 'run', grantId: grant.id })
      // The same in a chat: an expired `all` grant covers nothing.
      const chat = { scope: { shop: SHOP }, scopeKey: `shop=${SHOP}` }
      const asker = { origin: 'chat' as const, asker: { memberId: ASKER_ID, role: 'admin' as const } }
      expect(decide({ scopeKey: `shop=${SHOP}`, runsIn: 'all', expiresAtMs: NOW_MS }, chat, asker).verdict).toBe('ask')
      expect(decide({ scopeKey: `shop=${SHOP}`, runsIn: 'all', expiresAtMs: NOW_MS + 1 }, chat, asker).verdict).toBe('run')
    })
    it('another tag is not covered: a grant for vip never runs vip and rush, or rush', () => {
      for (const tags of [['vip', 'Rush'], ['Rush']]) {
        expect(decide({}, { args: { orderIds: ['gid://shopify/Order/1'], tags }, scope: bgScope(tags), scopeKey: keyOf(bgScope(tags)) })).toEqual(ASKS)
      }
      // Nor the same tag for another check.
      expect(decide({}, { scope: bgScope(['vip'], OTHER_CHECK), scopeKey: keyOf(bgScope(['vip'], OTHER_CHECK)) })).toEqual(ASKS)
    })
    it('a guarded operation is refused, never carded', () => {
      expect(decide({}, { effects: { ...r.effects, customer: true } })).toEqual({ verdict: 'refuse', reason: 'not_in_background' })
      expect(decide({}, { records: 6, units: 1 })).toEqual({ verdict: 'refuse', reason: 'not_in_background' })
      for (const op of OPS.filter(o => o !== 'shopify.order.tag_add')) {
        expect(decideCore({ ceiling: { [op]: ceiling }, grants: [], allowOnceCount: 0 }, bgCtx, { ...r, operation: op }), op).toEqual({ verdict: 'refuse', reason: 'not_in_background' })
      }
    })
    it('a request on the chat\'s scope is refused, so no grant made from it could cover any tag', () => {
      expect(decide({ scopeKey: `shop=${SHOP}` }, { scope: { shop: SHOP }, scopeKey: `shop=${SHOP}` })).toEqual({ verdict: 'refuse', reason: 'not_in_background' })
    })
    it('a covering grant past its largest call is refused over_limit, never a count card', () => {
      expect(decide({ unitsMax: 1 }, { units: 2, records: 2 })).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    })
  })
})
