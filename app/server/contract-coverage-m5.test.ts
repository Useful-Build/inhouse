// Stage 1 M5 (M5-A): every list or record keyed by one of the closed sets M5 added to covers every member, so a member added
// later (an M5 package's new lapse reason, refusal, audit line or hub code) can't be left unmapped. Each set's members are written
// out once below under a mapped type, so the compiler fails this file when the set gains or loses one; each list is then compared
// with them, both ways. The pattern is contract-coverage.test.ts's (M4-A).
// Ways it can go wrong, written first:
//  1. an audit action has no words, shows its own key or an id, or says nothing of what changed (a new audit line with no copy);
//  2. a lapse reason has no card words, no audit words, or the off's withdrawal says nothing (the card would show a blank);
//  3. a refusal the agent reads has no text, so it reads `undefined`;
//  4. a revoke reason or a hub code has no audit words (the log would show the bare code);
//  5. an answer (`always_background`) has no audit words;
//  6. the egress's relay list, the schema and the audit's outcome list drift from the codes M5 added (the hub's own text table is hub/index/schemas.test.ts's).
import { describe, expect, it } from 'vitest'
import type { HubErrorCode } from '../hub/index/contract.ts'
import type { GateRefusal } from './do/brand-agent/gate.ts'
import type { AdmitAnswer, PoolRefusal, ReserveInput, UsageExtendRefusal, UsageLedgerPort } from './do/brand-agent/ports.ts'
import type { RunGrant } from './do/brand-agent/tokens.ts'
import { CancelWhySchema, TurnFailureSchema } from '../shared/contract/runs.ts'
import { HubErrorCodeSchema } from '../hub/index/schemas.ts'
import { auditText } from '../shared/audit-text.ts'
import { ActionChoiceSchema } from '../shared/contract/actions.ts'
import { AuditActionSchema, LapseReasonSchema, RevokeReasonSchema, ActionFailCodeSchema } from '../shared/contract/audit.ts'
import type { AuditArgs } from '../shared/contract/audit.ts'
import { HUB_ERROR_CODES } from './egress/hub.ts'
import { LAPSE_TEXT, REFUSAL_TEXT, WITHDRAWN_TEXT } from './outbox/words.ts'
import type { LapseReason } from './outbox/sql.ts'
import type { OutboxRefuseReason } from './outbox/types.ts'
import type { RefuseReason } from './permissions/types.ts'

// ---- each set's members, once ----
const R = 'AAAAAAAAAAAAAAAAAAAAAA'
const M5_AUDIT: { [K in 'proactive.switched' | 'proactive.settings_changed' | 'watch.suggested' | 'watch.accepted' | 'watch.declined' | 'watch.changed' | 'watch.removed' | 'slack_scope.changed' | 'action.reversed']: Extract<AuditArgs, { action: K }> } = {
  'proactive.switched': { action: 'proactive.switched', enabled: true, epoch: 1 },
  'proactive.settings_changed': { action: 'proactive.settings_changed', changed: ['budget', 'quiet_hours', 'brief_at'], budgetMicro: 50_000_000 },
  'watch.suggested': { action: 'watch.suggested', checkId: `wc_${R}`, mode: 'triage' },
  'watch.accepted': { action: 'watch.accepted', checkId: `wc_${R}`, scriptHash: 'ab'.repeat(32) },
  'watch.declined': { action: 'watch.declined', checkId: `wc_${R}` },
  'watch.changed': { action: 'watch.changed', checkId: `wc_${R}`, changed: ['name', 'every', 'urgent', 'may_act', 'enabled'] },
  'watch.removed': { action: 'watch.removed', checkId: `wc_${R}`, grantsRevoked: 2 },
  'slack_scope.changed': { action: 'slack_scope.changed', added: ['C0TEST0001'], removed: ['C0TEST0002'] },
  'action.reversed': { action: 'action.reversed', actionId: `ac_${R}`, reverses: `ac_${R}` },
}
const REFUSE_REASONS: { [K in OutboxRefuseReason]: true } = {
  unknown_operation: true, invalid_args: true, over_ceiling: true, account_unavailable: true, not_listed: true, needs_admin: true, no_one_to_ask: true,
  over_limit: true, batch_full: true, too_many_waiting: true, writes_off: true, not_in_background: true, invocation_conflict: true, chat_deleted: true, busy: true,
}
// The permission layer's own subset: a type-level check that `not_in_background` is one it can return.
const decideCanRefuse: RefuseReason = 'not_in_background'
void decideCanRefuse
const LAPSE_REASONS: { [K in LapseReason]: true } = {
  paused: true, restore_hold: true, expired: true, over_ceiling: true, policy_changed: true, account_changed: true, asker_removed: true, approver_not_allowed: true,
  channel_not_listed: true, permission_removed: true, count: true, stale_approval: true, chat_deleted: true, over_limit: true, proactive_off: true, quiet_hours: true,
}
const HUB_CODES_M5: (HubErrorCode & (typeof ActionFailCodeSchema.options)[number])[] = ['unattended_refused']

const members = (set: Record<string, true>) => Object.keys(set).sort()
const sorted = (list: Iterable<string>) => [...list].sort()
const names = () => null
const text = (args: AuditArgs) => auditText(args, names)

describe('the new audit actions (failure 1)', () => {
  it('each is in the closed list with a sample line, and every action in the list has copy that is not its own key', () => {
    for (const a of Object.keys(M5_AUDIT)) expect(AuditActionSchema.options, a).toContain(a)
    for (const a of Object.values(M5_AUDIT)) {
      const t = text(a)
      expect(t.what, a.action).not.toBe('')
      expect(t.what, a.action).not.toBe(a.action)
      expect(JSON.stringify(t), a.action).not.toMatch(/[a-z]+\.[a-z_]+|wc_|ac_|C0TEST|[0-9a-f]{64}/)
    }
  })
  it('says what a settings edit and a check edit changed, in a fixed order, and what a removal ended', () => {
    expect(text(M5_AUDIT['proactive.settings_changed']).detail).toBe('Budget, quiet hours, brief time')
    expect(text({ action: 'proactive.settings_changed', changed: ['brief_at', 'budget'], budgetMicro: 20_000_000 }).detail).toBe('Budget, brief time')
    expect(text(M5_AUDIT['watch.changed']).detail).toBe('Name, how often, urgent, may act, on or off')
    expect(text({ action: 'watch.changed', checkId: `wc_${R}`, changed: ['enabled', 'name'] }).detail).toBe('Name, on or off')
    expect(text(M5_AUDIT['watch.removed']).detail).toBe('2 background permissions ended')
    expect(text({ action: 'watch.removed', checkId: `wc_${R}`, grantsRevoked: 1 }).detail).toBe('1 background permission ended')
    expect(text({ action: 'watch.removed', checkId: `wc_${R}`, grantsRevoked: 0 }).detail).toBe('')
    expect(text(M5_AUDIT['slack_scope.changed']).detail).toBe('1 channel added, 1 channel removed')
    expect(text({ action: 'proactive.switched', enabled: false, epoch: 2 }).what).toBe('turned Proactive off')
    expect(text(M5_AUDIT['proactive.switched']).what).toBe('turned Proactive on')
  })
  it('a background grant and a background answer say so', () => {
    const granted = { action: 'permission.granted', permissionId: `pg_${R}`, operation: 'shopify.order.tag_add', accountId: 'shopify:store', scopeKey: 'shop=s', holder: 'brand', perDay: 5 } as const
    expect(text({ ...granted, runsIn: 'background' }).what).toBe('let the agent act without asking in background work')
    expect(text(granted).what).toBe('let the agent act without asking')
  })
  it('no audit action is left without a sample line in the two typed tables (the M5 ones are counted here)', () => {
    const all = sorted(AuditActionSchema.options)
    for (const a of Object.keys(M5_AUDIT)) expect(all).toContain(a)
    expect(all.filter((a: string) => a.startsWith('proactive.') || a.startsWith('watch.') || a.startsWith('slack_scope.') || a === 'action.reversed')).toHaveLength(Object.keys(M5_AUDIT).length)
  })
})

describe('lapse reasons (failure 2)', () => {
  it('the schema, the card words and the audit words name the same set', () => {
    const all = members(LAPSE_REASONS)
    expect(sorted(LapseReasonSchema.options)).toEqual(all)
    expect(sorted(Object.keys(LAPSE_TEXT))).toEqual(all)
  })
  it('every reason has card words and audit words, none the bare key', () => {
    for (const reason of LapseReasonSchema.options) {
      expect(LAPSE_TEXT[reason], reason).toMatch(/\S/)
      expect(LAPSE_TEXT[reason], reason).not.toContain('_')
      const t = text({ action: 'action.lapsed', actionId: `ac_${R}`, reason, released: true })
      expect(t.detail, reason).toMatch(/\S/)
      expect(t.detail, reason).not.toContain('_')
    }
  })
  it("Proactive's off withdraws a row with words of its own, and a quiet-hours lapse asks again", () => {
    expect(WITHDRAWN_TEXT.proactive_off).toMatch(/Proactive was turned off.*withdrawn/)
    expect(LAPSE_TEXT.quiet_hours).toMatch(/quiet hours/)
    expect(LAPSE_TEXT.proactive_off).toMatch(/Proactive was turned off/)
  })
})

describe('refusals the agent reads (failure 3)', () => {
  it('the text table names exactly the outbox refusals, `not_in_background` included', () => {
    expect(sorted(Object.keys(REFUSAL_TEXT))).toEqual(members(REFUSE_REASONS))
    for (const [reason, words] of Object.entries(REFUSAL_TEXT)) {
      expect(words, reason).toMatch(/\S/)
      expect(words, reason).not.toContain('_')
    }
  })
  it('`not_in_background` says nothing was asked or sent, and that a person decides', () => {
    expect(REFUSAL_TEXT.not_in_background).toContain('nothing was asked or sent')
    expect(REFUSAL_TEXT.not_in_background).toMatch(/person has to decide/)
  })
})

describe('revoke reasons and hub codes in the audit words (failure 4)', () => {
  it('every revoke reason but `removed` has words that are not the key', () => {
    for (const reason of RevokeReasonSchema.options.filter(r => r !== 'removed')) {
      const t = text({ action: 'permission.revoked', permissionId: `pg_${R}`, operation: 'shopify.order.tag_add', reason })
      expect(t.detail, reason).not.toContain('_')
      expect(t.detail, reason).not.toContain('undefined')
    }
    expect(text({ action: 'permission.revoked', permissionId: `pg_${R}`, operation: 'shopify.order.tag_add', reason: 'check_removed' }).detail).toContain('the check it belonged to was removed')
  })
  it('a failed send with each hub code the M5 added says why in words, never the bare code', () => {
    for (const code of HUB_CODES_M5) {
      const t = text({ action: 'action.failed', actionId: `ac_${R}`, attempt: 1, code, released: true })
      expect(t.detail, code).not.toContain('_')
      expect(t.detail, code).not.toBe('the tool couldn’t do it')
    }
  })
})

describe('the answer `always_background` (failure 5)', () => {
  it('every choice has audit words that are not its key', () => {
    for (const choice of ActionChoiceSchema.options) {
      const t = text({ action: 'action.answered', actionId: `ac_${R}`, choice })
      expect(t.what, choice).toMatch(/\S/)
      expect(t.what, choice).not.toContain('_')
    }
    expect(text({ action: 'action.answered', actionId: `ac_${R}`, choice: 'always_background' }).what).toBe('allowed an action and said always allow in background work')
  })
})

describe('hub codes (failure 6)', () => {
  it('`unattended_refused` is in every list of the hub\'s codes the product holds', () => {
    for (const code of HUB_CODES_M5) {
      expect(HubErrorCodeSchema.options, code).toContain(code)
      expect(HUB_ERROR_CODES, code).toContain(code)
      expect(ActionFailCodeSchema.options as readonly string[], code).toContain(code)
      // The hub's own text table (hub/index/errors.ts) is checked against the schema in hub/index/schemas.test.ts, which the app's project can't import.
    }
  })
})

// ---- the pool's refusals reach every port and gate that speaks the ledger's refusals (review round 1) ----
// Written as type assertions: the compiler fails this file when a pool refusal can't be returned by the reserve, the extend or the
// admit port or named by the gate, or when `RunGrant` can't carry the unattended fact, exactly as `JobBudgetRefusal` is carried.
const POOL_REFUSALS: { [K in PoolRefusal]: true } = { budget_day: true, budget_month: true, pace: true }
type Refused<T> = Extract<T, { refused: unknown }>['refused']
type Reserved = Awaited<ReturnType<UsageLedgerPort['reserve']>>
const poolIsReserveRefusal: PoolRefusal extends Refused<Reserved> ? true : never = true
const poolIsExtendRefusal: PoolRefusal extends UsageExtendRefusal ? true : never = true
const poolIsAdmitRefusal: PoolRefusal extends Refused<AdmitAnswer> ? true : never = true
const poolIsGateRefusal: PoolRefusal extends GateRefusal ? true : never = true
const grantCanBeUnattended: RunGrant['unattended'] = true
const reserveCanBePool: ReserveInput['pool'] = { urgent: false }
void [poolIsReserveRefusal, poolIsExtendRefusal, poolIsAdmitRefusal, poolIsGateRefusal, grantCanBeUnattended, reserveCanBePool]

describe('the pool refusals (review round 1)', () => {
  it('are the three N58 names, each a turn failure and a cancel reason', () => {
    expect(members(POOL_REFUSALS)).toEqual(['budget_day', 'budget_month', 'pace'])
    for (const w of members(POOL_REFUSALS)) {
      expect(TurnFailureSchema.options as readonly string[], w).toContain(w)
      expect(CancelWhySchema.options as readonly string[], w).toContain(w)
    }
  })
})
