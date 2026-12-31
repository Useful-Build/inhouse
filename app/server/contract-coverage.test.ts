// Every list or record keyed by one of the shared closed sets covers every member, so a member added
// to the set (a new hub code, guardrail, operation, effect flag or connector) can't be missed by a list
// that names them one by one. Each set's members are written out once below under a mapped type, so the compiler fails
// this file when the set gains or loses a member; each list is then compared with them, both ways.
// Ways it can go wrong, written first:
//  1. a list that names hub codes (the egress's relay list, the audit's outcomes, the hub's schema) misses a new code,
//     so it's answered as `internal` or a line is refused;
//  2. a guardrail has no words where a card or a line says why it's exact;
//  3. a write operation is missing from a written-out list (the audit's, the hub's schema, the words tables);
//  4. an effect flag is in `Effects` but not in a guardrail list (so it never names its guardrail), or an entry's effects
//     miss a flag;
//  5. a connector has no label on a screen, or an account connector has no account id.
import { describe, expect, it } from 'vitest'
import type { HubErrorCode } from '../hub/index/contract.ts'
import { WRITE_OPERATIONS as HUB_WRITES } from '../hub/index/contract.ts'
import { HubErrorCodeSchema, WriteOperationKeySchema } from '../hub/index/schemas.ts'
import { auditText } from '../shared/audit-text.ts'
import { CEILING_OPERATIONS, CONNECTED_TOOL_OPERATION, CORE_OPERATIONS, OWN_OPERATION, PACKS, WRITE_OPERATIONS, isCeilingOperation, operationData } from '../shared/packs/installed.ts'
import type { WriteOperationKey } from '../shared/packs/installed.ts'
import { ActionFailCodeSchema, ConnectOutcomeSchema, WriteOperationArgSchema } from '../shared/contract/audit.ts'
import type { Guardrail } from '../shared/contract/permissions.ts'
import { GuardrailSchema } from '../shared/contract/permissions.ts'
import { TOOL as CEILING_TOOL } from './api/ceiling-store.ts'
import { HUB_ERROR_CODES } from './egress/hub.ts'
import { ACCOUNT_IDS } from './outbox/facts.ts'
import { OPERATION_KEYS, OPERATIONS, ceilingEntry } from './outbox/operations/index.ts'
import type { AccountConnector, Effects } from './outbox/operations/types.ts'
import { EFFECT_GUARDRAILS } from './permissions/decide.ts'

// ---- each set's members, once; the mapped types make the compiler check them against the set ----
const HUB_CODES: { [K in HubErrorCode]: true } = {
  invalid_args: true, unknown_tool: true, write_refused: true, not_configured: true, credentials_rejected: true, scope_mismatch: true,
  key_unavailable: true, upstream_unavailable: true, upstream_rejected: true, upstream_malformed: true, upstream_version_mismatch: true, rate_limited: true,
  result_too_large: true, internal: true, state_invalid: true, workspace_mismatch: true, connect_stale: true, connect_refused: true, paused: true,
  needs_key: true, definition_changed: true, needs_input: true, leak: true, client_fault: true, not_built: true,
}
const GUARDRAILS: { [K in Guardrail]: true } = { money: true, customer: true, destructive: true, access: true, bulk: true, count: true, unreviewed: true, browser: true }
const OPERATION_SET: { [K in WriteOperationKey]: true } = {
  'shopify.order.tag_add': true, 'slack.channel.post': true, 'shopify.order.tag_remove': true, 'shopify.draft_order.create': true,
  'shopify.inventory.restock': true, 'shopify.inventory.reduce': true, 'shopify.refund.create': true, 'mcp.tool.call': true,
  'shopify.product.stop_overselling': true, 'shopify.product.allow_overselling': true, 'shopify.product.pause_selling': true, 'shopify.product.resume_selling': true,
  'shopify.order.hold': true, 'shopify.order.release_hold': true, 'shopify.order.cancel': true, 'shopify.discount.create': true, 'shopify.discount.end': true, 'purchase_order.create': true,
  'shopify.product.change_prices': true, 'shopify.product.edit_text': true, 'shopify.collection.add_products': true, 'shopify.collection.remove_products': true,
  'shopify.return.approve': true, 'shopify.return.decline': true, 'shopify.return.process': true, 'shopify.fulfillment.create': true, 'shopify.fulfillment.update_tracking': true,
}
const EFFECT_FLAGS: { [K in keyof Effects]: true } = { money: true, customer: true, destructive: true, access: true, unreviewed: true }
const ACCOUNT_CONNECTORS: { [K in AccountConnector]: true } = { shopify: true, slack: true }

const members = (set: Record<string, true>) => Object.keys(set).sort()
const sorted = (list: Iterable<string>) => [...list].sort()

describe('HubErrorCode (failure 1)', () => {
  it("every list of the hub's codes names each code once", () => {
    const all = members(HUB_CODES)
    expect(sorted(HubErrorCodeSchema.options)).toEqual(all)
    expect(sorted(HUB_ERROR_CODES)).toEqual(all)
    expect(new Set(HUB_ERROR_CODES).size).toBe(HUB_ERROR_CODES.length)
    expect(sorted(ConnectOutcomeSchema.options.filter(o => o !== 'ok'))).toEqual(all)
    expect(sorted(ActionFailCodeSchema.options)).toEqual(all)
    // The hub's own text table (hub/index/errors.ts) is checked against its schema in hub/index/schemas.test.ts.
  })
})

describe('Guardrail (failure 2)', () => {
  it('the schema names each guardrail', () => {
    expect(sorted(GuardrailSchema.options)).toEqual(members(GUARDRAILS))
  })
  it('the audit log says each guardrail in words, never its key', () => {
    for (const guardrail of GuardrailSchema.options) {
      const t = auditText({ action: 'action.requested', actionId: 'ac_AAAAAAAAAAAAAAAAAAAAAA', operation: 'shopify.order.tag_add', verdict: 'exact', guardrail, origin: 'chat', records: 1, units: 1 }, () => null, () => null,
        // Its card is stored without the reviewed mark: the only state that says a tool isn't reviewed.
        () => true)
      expect(t.detail, guardrail).toMatch(/needs an exact approval, \S+ \S+/)
      expect(t.detail, guardrail).not.toMatch(new RegExp(`, ${guardrail}$`))
    }
  })
})

describe('WriteOperationKey (failure 3)', () => {
  it('every written-out list and table names each operation', () => {
    const all = members(OPERATION_SET)
    expect(sorted(WRITE_OPERATIONS)).toEqual(all)
    // The hub never hears of the one that stays in Inhouse.
    for (const hubs of [HUB_WRITES, WriteOperationKeySchema.options]) expect(sorted([...hubs, OWN_OPERATION])).toEqual(all)
    expect(HUB_WRITES).not.toContain(OWN_OPERATION)
    expect(sorted(WriteOperationArgSchema.options)).toEqual(all)
    expect(sorted(Object.keys(OPERATIONS))).toEqual(all)
    expect(sorted(OPERATION_KEYS)).toEqual(all)
    // Each key's words are its data (shared/packs) and its entry's server-only fields.
    // Compared with the declared data (core and every installed pack), not with the key list it was built from.
    // The connected-tool write and Inhouse's own are declared apart: no data, no ceiling row, no page line.
    const declared = [...CORE_OPERATIONS, ...PACKS.flatMap(p => p.operations)]
    expect(sorted([...declared.map(o => o.key), CONNECTED_TOOL_OPERATION, OWN_OPERATION])).toEqual(all)
    expect(sorted(CEILING_OPERATIONS)).toEqual(sorted(declared.map(o => o.key)))
    expect(sorted(CEILING_OPERATIONS.map(k => operationData(k).key))).toEqual(sorted(declared.map(o => o.key)))
    for (const k of all as WriteOperationKey[]) expect(OPERATIONS[k].promptWords.trim().length, k).toBeGreaterThan(0)
    for (const k of CEILING_OPERATIONS) {
      for (const words of [operationData(k).title, operationData(k).toolLabel, ceilingEntry(k).pageLine]) expect(words.trim().length, k).toBeGreaterThan(0)
    }
    for (const k of [CONNECTED_TOOL_OPERATION, OWN_OPERATION] as const) {
      expect(isCeilingOperation(k), k).toBe(false)
      expect(OPERATIONS[k].pageLine, k).toBeUndefined()
    }
  })
})

describe('Effects (failure 4)', () => {
  it('each effect flag names its guardrail', () => {
    const all = members(EFFECT_FLAGS)
    expect(sorted(EFFECT_GUARDRAILS)).toEqual(all)
    for (const flag of all) expect(GuardrailSchema.options as readonly string[], flag).toContain(flag)
  })
  it("every operation's effects hold each flag, and no compiled operation is unreviewed", () => {
    for (const k of OPERATION_KEYS) {
      // Exactly the connection's write is unreviewed; every compiled operation isn't.
      expect(OPERATIONS[k].effects.unreviewed, k).toBe(OPERATIONS[k].connector === 'mcp')
    }
    expect(OPERATION_KEYS.filter(k => OPERATIONS[k].effects.unreviewed)).toEqual(['mcp.tool.call'])
  })
})

describe('Connectors (failure 5)', () => {
  it("the ceiling screen names each connector's tool", () => {
    // Only account connectors have operations on the ceiling; a connected tool's write has no row there.
    expect(sorted(Object.keys(CEILING_TOOL))).toEqual(members(ACCOUNT_CONNECTORS))
    for (const c of members(ACCOUNT_CONNECTORS)) expect(CEILING_TOOL[c as AccountConnector], c).toMatch(/^[A-Z]/)
  })
  it('each account connector has its account (Shopify\'s fixed, Slack\'s the brand\'s Slack connection), and the audit log names each by its label', () => {
    // Slack's account is the connection the hub names (open-tools T3b), so only Shopify's id is fixed.
    expect(sorted(Object.keys(ACCOUNT_IDS))).toEqual(members(ACCOUNT_CONNECTORS).filter(c => c !== 'slack'))
    for (const accountId of [ACCOUNT_IDS.shopify]) {
      expect(auditText({ action: 'tools.pause', accountId, paused: true }, () => null).detail, accountId).not.toContain(accountId)
    }
    expect(auditText({ action: 'tools.pause', accountId: 'mcp:teamslack', paused: true }, () => null).detail).toBe('Connected tool teamslack')
    expect(auditText({ action: 'tools.pause', accountId: 'mcp:helpdesk', paused: true }, () => null).detail).toBe('Connected tool helpdesk')
  })
})
