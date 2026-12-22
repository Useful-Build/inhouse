// The server's copy of the hub contract's throttle wait (hub-call.ts): the product build takes only types from the
// hub's contract, so the value is copied, and this keeps the copy equal.
import { describe, expect, it } from 'vitest'
import { THROTTLE_WAIT_MS as HUB, WRITE_RESULT_MAX_BYTES as HUB_RESULT_MAX } from '../../hub/index/contract.ts'
import { actingOf, expectFor, expectOf, outcomeOf, partialJson, THROTTLE_WAIT_MS, WRITE_RESULT_MAX_BYTES } from './hub-call.ts'
import { needsCheckText, sentText } from './words.ts'
import { WriteRequestSchema } from '../../hub/index/schemas.ts'

describe('the throttle wait', () => {
  it('equals the hub contract\'s', () => {
    expect(THROTTLE_WAIT_MS).toEqual(HUB)
  })
  it('the write result cap equals the hub contract\'s', () => {
    expect(WRITE_RESULT_MAX_BYTES).toBe(HUB_RESULT_MAX)
  })
})

// A connected tool's answer rides beside the safe ref, at most 128 KiB of UTF-8 (the hub cuts it as a read's); anything longer is no result the
// dispatcher trusts (a check for a person), never cut here.
describe('the sent result', () => {
  it('keeps the ref and the tool\'s text apart; over the cap is a check', () => {
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', result: 'done' } } })).toEqual({ kind: 'sent', ref: 'x ran', result: 'done' })
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran' } } })).toEqual({ kind: 'sent', ref: 'x ran' })
    // A tool that ran and answered with an error of its own (hub write.ts): sent, never a check, its text kept for the waiter.
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x answered with an error', result: 'Folder is locked.', isError: true } } })).toEqual({ kind: 'sent', ref: 'x answered with an error', result: 'Folder is locked.', toolError: true })
    // An older hub sends no mark: still sent, told by its ref alone.
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x answered with an error', result: 'Folder is locked.' } } })).toEqual({ kind: 'sent', ref: 'x answered with an error', result: 'Folder is locked.' })
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', result: 'é'.repeat(64 * 1024 + 1) } } })).toEqual({ kind: 'needs_check', why: 'bad_result' })
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', result: 'a'.repeat(128 * 1024) } } })).toMatchObject({ kind: 'sent' })
  })
})

// An order held only in part. Ways it can go wrong: it reads as done, the permission that hides the rest isn't named, or
// once a person says it went out the card and the agent read that all of it did.
describe('an order held or released in part', () => {
  const stored = (detail: string) => {
    const o = outcomeOf({ value: { ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request: ${detail}` }, sent: 'unknown' } })
    expect(o.kind).toBe('needs_check')
    return partialJson(o)
  }
  it('is a check that keeps the hold ids and says what is held, what can still ship and which permission is missing', () => {
    const json = stored('part held; holds 501,502; missing write_third_party_fulfillment_orders')
    expect(JSON.parse(json!)).toMatchObject({ part: { did: 'held', holds: ['501', '502'], missingScope: 'write_third_party_fulfillment_orders' } })
    expect(needsCheckText(json)).toBe('Only part of this order is on hold. The rest can still ship. Shopify hasn’t given Inhouse the write_third_party_fulfillment_orders permission. An Admin needs to add it to Inhouse’s write app in Shopify and approve it for the store. Check the order in Shopify, then say whether that’s enough.')
    expect(needsCheckText(stored('part released; holds 501'))).toBe('Inhouse’s hold came off only part of this order. The rest is still held. Check the order in Shopify, then say whether that’s enough.')
  })
  it('still says only part of it once a person has said it went out', () => {
    expect(sentText(stored('part held; holds 501'))).toBe('Sent. only part of the order was put on hold')
  })
})

// Stage 1 M4 (#673): what the hub is asked to check, by connector. Ways it can go wrong, written first: a connection's
// write falls into Slack's branch and goes out with no pins; a Shopify write loses its store.
describe('expectOf by connector', () => {
  it('a compiled operation gets its generation, and Shopify its store', () => {
    expect(expectOf('slack.channel.post', 7, { channelId: 'C0123ABCD' }, 'ac_1', 'm_admin')).toEqual({ connectedAtMs: 7 })
    expect(expectOf('shopify.order.tag_add', 7, { shop: 'store-a' }, 'ac_1', 'm_admin')).toEqual({ connectedAtMs: 7, shop: 'store-a' })
    expect(() => expectOf('shopify.order.tag_add', 7, {}, 'ac_1', 'm_admin')).toThrow(/no shop/)
  })
  it("pins an MCP write's generation, defHash, policyRev and authority, and refuses any missing or malformed pin", () => {
    const hash = 'a'.repeat(64)
    expect(expectFor('mcp', 7, { connection: 'mcp:helpdesk', tool: 'notes_write', defHash: hash, policyRev: '3' }, 'ac_1', 'm_admin')).toEqual({
      connectedAtMs: 7,
      generation: 7,
      defHash: hash,
      policyRev: 3,
      authority: 'approval',
    })
    // What let it out: a row approved on the tool's switch says `switch`, which the hub takes only while the tool is On;
    // one with no approval at all is never sent.
    expect(expectFor('mcp', 7, { defHash: hash, policyRev: '3' }, 'ac_1', 'switch')).toMatchObject({ authority: 'switch' })
    expect(expectFor('mcp', 7, { defHash: hash, policyRev: '3' }, 'ac_1', 'grant:pg_1')).toMatchObject({ authority: 'approval' })
    expect(() => expectFor('mcp', 7, { defHash: hash, policyRev: '3' }, 'ac_1', null)).toThrow(/no approval/)
    expect(() => expectFor('mcp', 0, { defHash: hash, policyRev: '3' }, 'ac_1', 'm_admin')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', -1, { defHash: hash, policyRev: '3' }, 'ac_1', 'm_admin')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', 1.5, { defHash: hash, policyRev: '3' }, 'ac_1', 'm_admin')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', 7, { policyRev: '3' }, 'ac_1', 'm_admin')).toThrow(/no defHash/)
    expect(() => expectFor('mcp', 7, { defHash: 'not-a-hash', policyRev: '3' }, 'ac_1', 'm_admin')).toThrow(/no defHash/)
    expect(() => expectFor('mcp', 7, { defHash: hash }, 'ac_1', 'm_admin')).toThrow(/no policyRev/)
    expect(() => expectFor('mcp', 7, { defHash: hash, policyRev: '0' }, 'ac_1', 'm_admin')).toThrow(/no policyRev/)
    expect(() => expectFor('mcp', 7, { defHash: hash, policyRev: 'abc' }, 'ac_1', 'm_admin')).toThrow(/no policyRev/)
    // Control: the same generation for Slack is the bare expect the hub's schema still takes.
    const bare = expectFor('slack', 7, {}, 'ac_1', 'm_admin')
    expect(WriteRequestSchema.safeParse({ actionId: 'ac_1', attempt: 1, requestId: 'ac_1', accountId: 'mcp:teamslack', expect: bare, operation: 'slack.channel.post', args: {} }).success).toBe(true)
  })
})

describe('the member a write acts for', () => {
  it('its asker, a person; the routine principal names no one (no personal connection is written to)', () => {
    expect(actingOf({ asked_by: 'm_asker' })).toEqual({ actingMemberId: 'm_asker' })
    expect(actingOf({ asked_by: 'm_system' })).toEqual({})
  })
})
