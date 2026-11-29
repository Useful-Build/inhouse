// The server's copy of the hub contract's throttle wait (hub-call.ts): the product build takes only types from the
// hub's contract, so the value is copied, and this keeps the copy equal.
import { describe, expect, it } from 'vitest'
import { THROTTLE_WAIT_MS as HUB } from '../../hub/index/contract.ts'
import { expectFor, expectOf, THROTTLE_WAIT_MS } from './hub-call.ts'
import { WriteRequestSchema } from '../../hub/index/schemas.ts'

describe('the throttle wait', () => {
  it('equals the hub contract\'s', () => {
    expect(THROTTLE_WAIT_MS).toEqual(HUB)
  })
})

// Stage 1 M4 (#673): what the hub is asked to check, by connector. Ways it can go wrong, written first: a connection's
// write falls into Slack's branch and goes out with no pins; a Shopify write loses its store.
describe('expectOf by connector', () => {
  it('a compiled operation gets its generation, and Shopify its store', () => {
    expect(expectOf('slack.channel.post', 7, { channelId: 'C0123ABCD' }, 'ac_1')).toEqual({ connectedAtMs: 7 })
    expect(expectOf('shopify.order.tag_add', 7, { shop: 'store-a' }, 'ac_1')).toEqual({ connectedAtMs: 7, shop: 'store-a' })
    expect(() => expectOf('shopify.order.tag_add', 7, {}, 'ac_1')).toThrow(/no shop/)
  })
  it("pins an MCP write's generation, defHash and policyRev, and refuses any missing or malformed pin", () => {
    const hash = 'a'.repeat(64)
    expect(expectFor('mcp', 7, { connection: 'mcp:helpdesk', tool: 'notes_write', defHash: hash, policyRev: '3' }, 'ac_1')).toEqual({
      connectedAtMs: 7,
      generation: 7,
      defHash: hash,
      policyRev: 3,
    })
    expect(() => expectFor('mcp', 0, { defHash: hash, policyRev: '3' }, 'ac_1')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', -1, { defHash: hash, policyRev: '3' }, 'ac_1')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', 1.5, { defHash: hash, policyRev: '3' }, 'ac_1')).toThrow(/no valid generation/)
    expect(() => expectFor('mcp', 7, { policyRev: '3' }, 'ac_1')).toThrow(/no defHash/)
    expect(() => expectFor('mcp', 7, { defHash: 'not-a-hash', policyRev: '3' }, 'ac_1')).toThrow(/no defHash/)
    expect(() => expectFor('mcp', 7, { defHash: hash }, 'ac_1')).toThrow(/no policyRev/)
    expect(() => expectFor('mcp', 7, { defHash: hash, policyRev: '0' }, 'ac_1')).toThrow(/no policyRev/)
    expect(() => expectFor('mcp', 7, { defHash: hash, policyRev: 'abc' }, 'ac_1')).toThrow(/no policyRev/)
    // Control: the same generation for Slack is the bare expect the hub's schema still takes.
    const bare = expectFor('slack', 7, {}, 'ac_1')
    expect(WriteRequestSchema.safeParse({ actionId: 'ac_1', attempt: 1, requestId: 'ac_1', accountId: 'slack:workspace', expect: bare, operation: 'slack.channel.post', args: {} }).success).toBe(true)
  })
})
