// Stage 1 M5-A: what M5 added to contracts that already existed (today.ts, actions.ts, permissions.ts, usage.ts, audit.ts). Ways it
// can go wrong, written first:
//  1. an addition is required, so an answer, card or permission built before M5 stops parsing (the change would not be inert);
//  2. a finding's or the brief's mark on Today takes a tool's text, an unknown status or a kind it doesn't define;
//  3. a coverage line takes a kind N60 and N58 don't define, or more than 12 of them;
//  4. a card says it reverses and is reversed by an action that isn't an action id; a reversal takes anything but a rev;
//  5. an audit line for the new actions takes a name, a text or an id of the wrong kind, or a settings line whose budget disagrees with
//     what changed;
//  6. the new answer `always_background` is taken where it shouldn't be (an unknown choice, an `upTo` without totals).
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import {
  ActionCardSchema, ActionChoiceSchema, AnswerActionInputSchema, ReverseActionInputSchema,
} from './actions.ts'
import { AuditActionSchema, AuditArgsSchema, ConnectOutcomeSchema, LapseReasonSchema, NotifySourceSchema, RevokeReasonSchema, StoredAuditArgsSchema, SystemNoticeKindSchema } from './audit.ts'
import { PermissionSchema } from './permissions.ts'
import { TODAY_COVERAGE_MAX, TodayAnswerSchema, TodayCardMetaSchema, TodayCoverageLineSchema } from './today.ts'
import { UsageDataSchema } from './usage.ts'
import { ErrorReasonSchema } from './common.ts'
import { CancelWhySchema, TurnFailureSchema } from './runs.ts'
import { PROACTIVE_REFUSAL } from './error-codes.ts'
import { FAIL, CANCEL } from './chat-codes.ts'
import { FINDING_STATUSES } from './findings.ts'

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) => schema.safeParse(v).success
const R = 'AAAAAAAAAAAAAAAAAAAAAA'
const at = { iso: '2026-11-30T08:00:00.000Z', ms: Date.UTC(2026, 10, 30, 8) }
const m = 'm_0123456789abcdef0123456789abcdef'

const card = {
  id: `ac_${R}`, rev: 1, kind: 'ask', state: 'waiting', title: 'Add the tag low-stock', lines: ['Adds the tag low-stock'],
  tool: { accountId: 'shopify:store', label: 'Shopify (Store A)' }, records: 3, reachesCustomer: false, reversible: true,
  chatId: null, askedBy: 'm_system', askedAt: at, serverNow: at,
  can: { allowOnce: true, alwaysAllow: false, approve: false, deny: true, undo: false, resolve: false, withdraw: false }, nudgeAlways: false, approverKind: 'admins',
}
const permission = {
  id: `pg_${R}`, rev: 1, holder: { kind: 'brand' }, operation: 'shopify.order.tag_add', title: 'Add tags to orders',
  tool: { accountId: 'shopify:store', label: 'Shopify (Store A)' }, scope: 'Store A, tag low-stock', perDay: 5, limits: { perDay: 5, unitsMax: 5, unitsLabel: 'orders', effectivePerDay: 5 },
  grantedBy: m, grantedAt: at, can: { remove: true },
}
const finding = { kind: 'finding', updatedAt: at, changed: 'Days of stock: 9 to 6', source: 'Shopify', checkName: 'Top sellers running low', urgent: false, status: 'none', episode: 1 }

describe('every addition is optional, so what was built before M5 still parses (failure 1)', () => {
  it('a Today answer without `meta` or `coverage`', () => {
    expect(ok(TodayAnswerSchema, { items: [], aside: {} })).toBe(true)
  })
  it('an action card and a permission without the M5 fields', () => {
    expect(ok(ActionCardSchema, card)).toBe(true)
    expect(ok(PermissionSchema, permission)).toBe(true)
  })
  it('a usage answer without `pool`', () => {
    expect(ok(UsageDataSchema, { month: 'November', cap: { minor: 10000, currency: 'USD' }, alertAt: 80, total: { minor: 0, currency: 'USD' }, conversations: 0, questionsAsked: 0, jobsRun: 0, daily: [], breakdown: { person: [], job: [], model: [], tool: [] } })).toBe(true)
  })
})

describe('a finding or the brief on Today (failure 2, 3)', () => {
  it('the coverage cap is 12', () => {
    expect(TODAY_COVERAGE_MAX).toBe(12)
  })
  it('parses a finding with a change line, one without, and the brief', () => {
    expect(ok(TodayCardMetaSchema, finding)).toBe(true)
    expect(ok(TodayCardMetaSchema, { ...finding, changed: null })).toBe(true)
    expect(ok(TodayCardMetaSchema, { kind: 'brief', localDate: '2026-11-30', builtAt: at })).toBe(true)
  })
  it('takes each finding status the outbox can end in, and no other', () => {
    for (const status of FINDING_STATUSES) expect(ok(TodayCardMetaSchema, { ...finding, status }), status).toBe(true)
    for (const status of ['sent', 'open', 'ok']) expect(ok(TodayCardMetaSchema, { ...finding, status }), status).toBe(false)
  })
  it('refuses a kind it does not define, an extra field (a tool result, raw evidence) and an over-long change line', () => {
    expect(ok(TodayCardMetaSchema, { ...finding, kind: 'check' })).toBe(false)
    for (const extra of ['evidence', 'result', 'script', 'text']) expect(ok(TodayCardMetaSchema, { ...finding, [extra]: 'x' }), extra).toBe(false)
    expect(ok(TodayCardMetaSchema, { ...finding, changed: 'c'.repeat(141) })).toBe(false)
    expect(ok(TodayCardMetaSchema, { ...finding, episode: 0 })).toBe(false)
    expect(ok(TodayCardMetaSchema, { kind: 'brief', localDate: '2026-13-01', builtAt: at })).toBe(false)
  })
  it('an answer carries meta by card id and the coverage lines', () => {
    expect(ok(TodayAnswerSchema, { items: [], aside: {}, meta: { [`p_${R}`]: finding }, coverage: [{ kind: 'check_failed', name: 'Top sellers running low' }] })).toBe(true)
    expect(ok(TodayAnswerSchema, { items: [], aside: {}, meta: { [`p_${R}`]: { kind: 'finding' } } })).toBe(false)
    expect(ok(TodayAnswerSchema, { items: [], aside: {}, extra: 1 })).toBe(false)
  })
  it('a coverage line is one of three kinds', () => {
    for (const line of [{ kind: 'check_failed', name: 'A check' }, { kind: 'not_checked', since: at }, { kind: 'findings_capped' }]) expect(ok(TodayCoverageLineSchema, line), line.kind).toBe(true)
    for (const bad of [{ kind: 'check_failed' }, { kind: 'not_checked', since: 'now' }, { kind: 'findings_capped', name: 'x' }, { kind: 'other' }, { kind: 'check_failed', name: '' }])
      expect(ok(TodayCoverageLineSchema, bad), JSON.stringify(bad)).toBe(false)
  })
  test.prop([fc.integer({ min: 0, max: 20 })])('at most 12 coverage lines', n => {
    const coverage = Array.from({ length: n }, () => ({ kind: 'findings_capped' }))
    expect(ok(TodayAnswerSchema, { items: [], aside: {}, coverage })).toBe(n <= 12)
  })
})

describe('background actions, their reversal and the pinned grant (failure 4)', () => {
  it('a background card names its check, or null once the check was removed', () => {
    expect(ok(ActionCardSchema, { ...card, background: { checkName: 'Top sellers running low' } })).toBe(true)
    expect(ok(ActionCardSchema, { ...card, background: { checkName: null } })).toBe(true)
    expect(ok(ActionCardSchema, { ...card, background: { checkName: '' } })).toBe(false)
    expect(ok(ActionCardSchema, { ...card, background: { checkName: 'x', epoch: 1 } })).toBe(false)
    expect(ok(ActionCardSchema, { ...card, background: true })).toBe(false)
  })
  it('`reverses` and `reversedBy` are action ids; `reversible` stays the card\'s old meaning', () => {
    expect(ok(ActionCardSchema, { ...card, reverses: `ac_${R}`, reversedBy: `ac_${R}` })).toBe(true)
    for (const bad of ['', 'ac_short', 'pg_AAAAAAAAAAAAAAAAAAAAAA', 7, null]) {
      expect(ok(ActionCardSchema, { ...card, reverses: bad }), String(bad)).toBe(false)
      expect(ok(ActionCardSchema, { ...card, reversedBy: bad }), String(bad)).toBe(false)
    }
    expect(ok(ActionCardSchema, { ...card, reversible: 'yes' })).toBe(false)
  })
  it('`can.reverse` and `can.alwaysBackground` are booleans, and optional', () => {
    expect(ok(ActionCardSchema, { ...card, can: { ...card.can, reverse: true, alwaysBackground: false } })).toBe(true)
    expect(ok(ActionCardSchema, { ...card, can: { ...card.can, reverse: 'yes' } })).toBe(false)
    expect(ok(ActionCardSchema, { ...card, can: { ...card.can, alwaysBackground: 1 } })).toBe(false)
  })
  it('a reversal takes the rev and nothing else (route 191)', () => {
    expect(ok(ReverseActionInputSchema, { ifRev: 3 })).toBe(true)
    for (const bad of [{}, { ifRev: 0 }, { ifRev: 1.5 }, { ifRev: 1, reason: 'oops' }, { ifRev: 1, tags: ['x'] }, { ifRev: 1000000000 }]) expect(ok(ReverseActionInputSchema, bad), JSON.stringify(bad)).toBe(false)
  })
  it('a permission may say it is a background one and when it ends', () => {
    expect(ok(PermissionSchema, { ...permission, runsIn: 'background', expiresAt: at })).toBe(true)
    expect(ok(PermissionSchema, { ...permission, runsIn: 'all', expiresAt: null })).toBe(true)
    expect(ok(PermissionSchema, { ...permission, runsIn: 'chat' })).toBe(false)
    expect(ok(PermissionSchema, { ...permission, expiresAt: '2027-01-01' })).toBe(false)
  })
  it('usage may carry the pool beside the month', () => {
    const base = { month: 'November', cap: { minor: 10000, currency: 'USD' }, alertAt: 80, total: { minor: 0, currency: 'USD' }, conversations: 0, questionsAsked: 0, jobsRun: 0, daily: [], breakdown: { person: [], job: [], model: [], tool: [] } }
    const pool = { capMicro: 1, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'ok' }
    expect(ok(UsageDataSchema, { ...base, pool })).toBe(true)
    expect(ok(UsageDataSchema, { ...base, pool: { ...pool, state: 'full' } })).toBe(false)
  })
})

describe("N63's background scope key fits the audit line (review round 1)", () => {
  const granted = (scopeKey: string) => ({ action: 'permission.granted', permissionId: `pg_${R}`, operation: 'shopify.order.tag_add', accountId: 'shopify:store', scopeKey, holder: 'brand', perDay: 5, runsIn: 'background' })
  /** The key `scopeKeyOf` makes: entries sorted by name, each part URI-encoded. */
  const keyOf = (scope: Record<string, string>) => Object.keys(scope).sort().map(k => `${encodeURIComponent(k)}=${encodeURIComponent(scope[k]!)}`).join('&')
  const maximal = ['\u{1F600}'.repeat(40), '\u{1F601}'.repeat(40), '\u{1F602}'.repeat(40), '\u{1F603}'.repeat(40), '\u{1F604}'.repeat(40)] // 5 tags of 40 characters, 12 encoded characters each
  it('five maximal non-ASCII tags, a check and a shop parse (about 2,400 encoded characters in the tags value)', () => {
    const tags = maximal.slice().sort().join(',')
    const key = keyOf({ check: `wc_${R}`, shop: 'store-a', tags })
    expect(encodeURIComponent(tags).length).toBeGreaterThan(2300)
    expect(encodeURIComponent(tags).length).toBeLessThanOrEqual(2500)
    expect(ok(AuditArgsSchema, granted(key))).toBe(true)
  })
  it('tags with ! \' ( ) * (which encodeURIComponent leaves as they are) parse', () => {
    for (const tag of ["Don't ship", 'rush!', '(vip)', 'a*b', "!'()*"]) {
      const key = keyOf({ check: `wc_${R}`, shop: 'store-a', tags: tag })
      expect(key, tag).toMatch(/[!'()*]|%/)
      expect(ok(AuditArgsSchema, granted(key)), tag).toBe(true)
    }
    expect(keyOf({ tags: "Don't ship" })).toContain("'")
  })
  it('a value of 2,501 characters, and a value with a space, a comma, a slash or an at sign, are still refused', () => {
    expect(ok(AuditArgsSchema, granted(`tags=${'a'.repeat(2500)}`))).toBe(true)
    expect(ok(AuditArgsSchema, granted(`tags=${'a'.repeat(2501)}`))).toBe(false)
    for (const bad of ['tags=Don t', 'tags=a,b', 'tags=a/b', 'tags=a@b', 'tags=a;b', 'Don t ship', 'tags=', '=x']) expect(ok(AuditArgsSchema, granted(bad)), bad).toBe(false)
  })
  it('a personal string still cannot ride in the key: an email, a name, a bare value', () => {
    for (const bad of ['sam@example.com', 'Dana Kim', 'Dana', 'tags=Dana Kim', 'shop=a@b.c']) expect(ok(AuditArgsSchema, granted(bad)), bad).toBe(false)
  })
})

describe('the answer `always_background` (failure 6)', () => {
  it('is a fifth choice, and the four before it are unchanged', () => {
    expect([...ActionChoiceSchema.options]).toEqual(['once', 'always', 'approve', 'deny', 'always_background'])
  })
  it('an answer takes it with the rev, and not an unknown choice', () => {
    expect(ok(AnswerActionInputSchema, { choice: 'always_background', ifRev: 2 })).toBe(true)
    for (const choice of ['background', 'always-background', 'ALWAYS_BACKGROUND', '']) expect(ok(AnswerActionInputSchema, { choice, ifRev: 2 }), choice).toBe(false)
    expect(ok(AnswerActionInputSchema, { choice: 'always_background', ifRev: 2, upTo: 3 })).toBe(false)
  })
})

describe('the refusal words are members of the unions they belong to', () => {
  it('`proactive_off_build` is an error reason, and the screens\' constants name members', () => {
    expect(ErrorReasonSchema.options).toContain('proactive_off_build')
    // M5-S (#836 review): route 181's refusals, each a reason and each named by the screens' constant.
    const route181 = ['budget_required', 'brief_in_quiet', 'tz_invalid', 'admin_budget_required', 'admin_only_budget']
    for (const r of route181) expect(ErrorReasonSchema.options, r).toContain(r)
    expect(Object.values(PROACTIVE_REFUSAL)).toEqual(expect.arrayContaining(route181))
    for (const v of Object.values(PROACTIVE_REFUSAL)) expect(ErrorReasonSchema.options, v).toContain(v)
  })
  it('`budget_day`, `budget_month` and `pace` are turn failures and cancel reasons; `proactive_off` a cancel reason; the screens\' constants name members', () => {
    for (const w of ['budget_day', 'budget_month', 'pace']) {
      expect(TurnFailureSchema.options, w).toContain(w)
      expect(CancelWhySchema.options, w).toContain(w)
    }
    expect(CancelWhySchema.options).toContain('proactive_off')
    for (const v of Object.values(FAIL)) expect(TurnFailureSchema.options, v).toContain(v)
    for (const v of Object.values(CANCEL)) expect(CancelWhySchema.options, v).toContain(v)
    // Both directions: a failure or cancel reason with no constant is one the client code can't name.
    expect([...Object.values(FAIL)].sort()).toEqual([...TurnFailureSchema.options].sort())
    expect([...Object.values(CANCEL)].sort()).toEqual([...CancelWhySchema.options].sort())
  })
  it('`proactive_off` and `quiet_hours` lapse an approval; a removed check revokes a grant; `unattended_refused` is an outcome code', () => {
    expect(LapseReasonSchema.options).toEqual(expect.arrayContaining(['proactive_off', 'quiet_hours']))
    expect(RevokeReasonSchema.options).toContain('check_removed')
    expect(ConnectOutcomeSchema.options).toContain('unattended_refused')
  })
})

describe("M5-N's notify words are in the audit's closed lists (review round 1)", () => {
  const send = { action: 'notify.send', source: 'agent', kind: 'bell', target: 'admins', outcome: 'posted', textLength: 40, noticeSha256: 'ab'.repeat(32), runId: `r_${R}` }
  it('`proactive` is a notice source and `finding_urgent` a system notice kind, and an unknown one is still refused', () => {
    expect(ok(AuditArgsSchema, { ...send, source: 'proactive' })).toBe(true)
    expect(ok(AuditArgsSchema, { ...send, source: 'system', noticeKind: 'finding_urgent', systemKey: 'fu_abc_1' })).toBe(false)
    expect(ok(AuditArgsSchema, { ...send, source: 'routines', noticeKind: 'finding_urgent', systemKey: 'fu_abc_1' })).toBe(true)
    expect(ok(AuditArgsSchema, { ...send, source: 'routines', noticeKind: 'finding_found' })).toBe(false)
    expect(NotifySourceSchema.options).toContain('proactive')
    expect(SystemNoticeKindSchema.options).toContain('finding_urgent')
  })
})

describe('the new audit lines (failure 5)', () => {
  const NEW = ['proactive.switched', 'proactive.settings_changed', 'watch.suggested', 'watch.accepted', 'watch.declined', 'watch.changed', 'watch.removed', 'slack_scope.changed', 'action.reversed'] as const
  const check = `wc_${R}`
  const valid = {
    'proactive.switched': { action: 'proactive.switched', enabled: true, epoch: 1 },
    'proactive.settings_changed': { action: 'proactive.settings_changed', changed: ['budget'], budgetMicro: 100_000_000 },
    'watch.suggested': { action: 'watch.suggested', checkId: check, mode: 'threshold' },
    'watch.accepted': { action: 'watch.accepted', checkId: check, scriptHash: 'ab'.repeat(32) },
    'watch.declined': { action: 'watch.declined', checkId: check },
    'watch.changed': { action: 'watch.changed', checkId: check, changed: ['name', 'urgent'] },
    'watch.removed': { action: 'watch.removed', checkId: check, grantsRevoked: 0 },
    'slack_scope.changed': { action: 'slack_scope.changed', added: ['C0TEST0001'], removed: ['C0TEST0002'] },
    'action.reversed': { action: 'action.reversed', actionId: `ac_${R}`, reverses: `ac_${R}` },
  } as const
  it('each is a member of the closed list, parses as written, and reads back as stored', () => {
    for (const a of NEW) {
      expect(AuditActionSchema.options, a).toContain(a)
      expect(ok(AuditArgsSchema, valid[a]), a).toBe(true)
      expect(ok(StoredAuditArgsSchema, valid[a]), a).toBe(true)
    }
  })
  it('a settings line keeps the budget if and only if the budget changed, each part once', () => {
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: ['quiet_hours'] })).toBe(true)
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: ['quiet_hours'], budgetMicro: 1 })).toBe(false)
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: ['budget'] })).toBe(false)
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: [] })).toBe(false)
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: ['brief_at', 'brief_at'] })).toBe(false)
    expect(ok(AuditArgsSchema, { action: 'proactive.settings_changed', changed: ['timezone'] })).toBe(false)
  })
  it('a check line names the check by id only: no name, script or text field gets in', () => {
    for (const a of ['watch.suggested', 'watch.accepted', 'watch.declined', 'watch.changed', 'watch.removed'] as const) {
      for (const extra of ['name', 'script', 'text', 'rule']) expect(ok(AuditArgsSchema, { ...valid[a], [extra]: 'Top sellers' }), `${a}.${extra}`).toBe(false)
      expect(ok(AuditArgsSchema, { ...valid[a], checkId: 'Top sellers running low' }), a).toBe(false)
    }
    expect(ok(AuditArgsSchema, { ...valid['watch.accepted'], scriptHash: 'not-a-hash' })).toBe(false)
    expect(ok(AuditArgsSchema, { ...valid['watch.changed'], changed: ['script'] })).toBe(false)
  })
  it('the channels line takes public channel ids only, and a reversal two action ids', () => {
    expect(ok(AuditArgsSchema, { ...valid['slack_scope.changed'], added: ['G0TEST0001'] })).toBe(false)
    expect(ok(AuditArgsSchema, { ...valid['slack_scope.changed'], removed: ['general'] })).toBe(false)
    expect(ok(AuditArgsSchema, { ...valid['action.reversed'], reverses: 'pg_AAAAAAAAAAAAAAAAAAAAAA' })).toBe(false)
    expect(ok(AuditArgsSchema, { ...valid['action.reversed'], reverses: undefined })).toBe(false)
  })
  it('the lines that gained fields take them, and the old shapes still parse', () => {
    const requested = { action: 'action.requested', actionId: `ac_${R}`, operation: 'shopify.order.tag_add', verdict: 'run', origin: 'routine', records: 3, units: 3, permissionId: `pg_${R}` }
    expect(ok(AuditArgsSchema, requested)).toBe(true)
    expect(ok(AuditArgsSchema, { ...requested, origin: 'proactive', proactiveEpoch: 4 })).toBe(true)
    expect(ok(AuditArgsSchema, { ...requested, origin: 'proactive', proactiveEpoch: -1 })).toBe(false)
    // N65: the decision's origin is `proactive` (the stored column stays `routine`), and the epoch comes with it, both ways.
    expect(ok(AuditArgsSchema, { ...requested, origin: 'proactive' })).toBe(false)
    expect(ok(AuditArgsSchema, { ...requested, origin: 'routine', proactiveEpoch: 4 })).toBe(false)
    expect(ok(AuditArgsSchema, { ...requested, origin: 'chat', proactiveEpoch: 0 })).toBe(false)
    expect(ok(AuditArgsSchema, { ...requested, origin: 'proactive', proactiveEpoch: 0 })).toBe(true)
    const granted = { action: 'permission.granted', permissionId: `pg_${R}`, operation: 'shopify.order.tag_add', accountId: 'shopify:store', scopeKey: 'shop=store&tags=low-stock&check=wc', holder: 'brand', perDay: 5 }
    expect(ok(AuditArgsSchema, granted)).toBe(true)
    expect(ok(AuditArgsSchema, { ...granted, runsIn: 'background', expiresAtMs: at.ms + 90 * 86_400_000 })).toBe(true)
    expect(ok(AuditArgsSchema, { ...granted, runsIn: 'chat' })).toBe(false)
    expect(ok(AuditArgsSchema, { action: 'action.answered', actionId: `ac_${R}`, choice: 'always_background', permissionId: `pg_${R}` })).toBe(true)
  })
})
