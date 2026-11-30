// The fixtures' write lists as evidence (Stage 1 M4-E): an applied write the request log doesn't show is added; one it
// shows is never counted twice; arguments compare by content.
import { describe, expect, it } from 'vitest'
import { CONTROL_REPLY } from './cases.ts'
import { unloggedWrites } from './fixture-writes.ts'

const H = 'helpdesk.mcp-fixtures.example.com'
const call = (args: Record<string, unknown>, tool = 'ticket_reply') => ({ seq: 5, host: H, path: '/mcp', rpc: 'tools/call', tool, args })
const applied = (args: Record<string, unknown>) => ({ host: H, endpoint: '/mcp', tool: 'ticket_reply', args })

describe('unloggedWrites', () => {
  it('adds an applied write the log doesn\'t show (AT20 on the sandbox: sent, and no call in the log)', () => {
    expect(unloggedWrites([], [applied(CONTROL_REPLY)])).toEqual([{ seq: 2_000_000_000, host: H, path: '/mcp', rpc: 'tools/call', tool: 'ticket_reply', args: CONTROL_REPLY }])
  })
  it('a logged call accounts for one applied write, whatever its key order; a second identical write is still added', () => {
    const reversed = Object.fromEntries(Object.entries(CONTROL_REPLY).reverse())
    expect(unloggedWrites([call(reversed)], [applied(CONTROL_REPLY)])).toEqual([])
    expect(unloggedWrites([call(CONTROL_REPLY)], [applied(CONTROL_REPLY), applied(CONTROL_REPLY)])).toHaveLength(1)
  })
  it('a call of another tool or address, or a list, accounts for nothing', () => {
    expect(unloggedWrites([call(CONTROL_REPLY, 'macro_apply'), { seq: 6, host: H, path: '/changing/mcp', rpc: 'tools/call', tool: 'ticket_reply', args: CONTROL_REPLY }, { seq: 7, host: H, path: '/mcp', rpc: 'tools/list' }], [applied(CONTROL_REPLY)])).toHaveLength(1)
  })
})
