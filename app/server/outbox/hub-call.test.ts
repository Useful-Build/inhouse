// The server's copy of the hub contract's throttle wait (hub-call.ts): the product build takes only types from the
// hub's contract, so the value is copied, and this keeps the copy equal.
import { describe, expect, it } from 'vitest'
import { THROTTLE_WAIT_MS as HUB, WRITE_RESULT_MAX_BYTES as HUB_RESULT_MAX } from '../../hub/index/contract.ts'
import { actingOf, expectFor, expectOf, outcomeOf, partialJson, THROTTLE_WAIT_MS, WRITE_RESULT_MAX_BYTES } from './hub-call.ts'
import { needsCheckText, sentText, partForAgent } from './words.ts'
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
    // Inline pictures are saved as the addresses are, with or without any.
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', pictures: ['AAAA'] } } })).toEqual({ kind: 'sent', ref: 'x ran', media: { hosts: [], urls: [], pictures: ['AAAA'] } })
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
    expect(needsCheckText(json)).toBe('Only part of this order is on hold. The rest may still ship. Shopify hasn’t given Inhouse the write_third_party_fulfillment_orders permission. An Admin needs to add it to Inhouse’s write app in Shopify and approve it for the store.')
    expect(needsCheckText(stored('part released; holds 501'))).toBe('Inhouse’s hold came off only part of this order. The rest may still be on hold.')
  })
  it('never reads our hold beside another’s as the whole order, and says a part had shipped', () => {
    const json = stored('part held; holds 501; others; shipped')
    expect(needsCheckText(json)).toBe('Inhouse holds only part of this order. Another app or a person holds some of the rest. What Inhouse doesn’t hold may still ship. Part of it had already shipped.')
    expect(sentText(json)).toBe(needsCheckText(json))
    expect(JSON.parse(json!)).toMatchObject({ ref: 'only part of the order was put on hold' })
  })
  it('says the same once a person has seen it, and the agent is told to say exactly that', () => {
    for (const detail of ['part held; holds 501', 'part released; holds 501; missing write_third_party_fulfillment_orders']) {
      const json = stored(detail)
      expect(sentText(json)).toBe(needsCheckText(json))
      for (const state of ['needs_check', 'sent']) expect(partForAgent(state, json)).toContain(`${sentText(json)} Tell the person exactly that, never that all of it was done or that nothing was changed.`)
    }
    for (const json of [null, '{"ref":"order 1"}']) expect(partForAgent('sent', json)).toBeNull()
  })
  it('a call that did some orders and not others says which, once nothing about it is unclear', () => {
    const split = (unclear: string[]) => JSON.stringify({ partial: { sent: ['1'], refused: ['2'], unclear } })
    for (const state of ['needs_check', 'sent', 'failed']) expect(partForAgent(state, split([]))).toContain('Order 1 went out. Order 2 didn’t.')
    expect(partForAgent('needs_check', split(['3']))).toBeNull()
    expect(partForAgent('sent', split(['3']))).toContain('Orders 1, 3 went out. Order 2 didn’t.')
    expect(partForAgent('failed', split(['3']))).toContain('Order 1 went out. Orders 2, 3 didn’t.')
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
    expect(actingOf({ asked_by: 'm_asker', asker_admin: 1 })).toEqual({ actingMemberId: 'm_asker' })
    expect(actingOf({ asked_by: 'm_asker', asker_admin: 0 })).toEqual({})
    expect(actingOf({ asked_by: 'm_system', asker_admin: 0 })).toEqual({})
  })
})
