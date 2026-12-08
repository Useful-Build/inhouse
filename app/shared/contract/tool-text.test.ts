// The product's mirror of the hub's tool text caps (issue #1080). The hub stores a tool's description and title up to
// its `TOOL_TEXT_MAX`, and route 168 and the write list carry them as stored, so a product cap below the hub's would
// refuse a whole answer the hub sent: the Admin's review page, or every connected write tool.
import { describe, expect, it } from 'vitest'
import { TOOL_TEXT_MAX as HUB_TOOL_TEXT_MAX } from '../../hub/index/schemas.ts'
import { ConnectionToolSchema, TOOL_TEXT_MAX } from './connections.ts'

describe('tool text caps', () => {
  it('equal the hub\'s', () => {
    expect(TOOL_TEXT_MAX).toEqual(HUB_TOOL_TEXT_MAX)
  })

  it('route 168\'s tool takes a description and title at the cap, and refuses one past it', () => {
    const t = {
      name: 'slack_search_public', hubName: 'slack_slack_search_public', title: 't'.repeat(TOOL_TEXT_MAX.title), description: 'd'.repeat(TOOL_TEXT_MAX.description),
      inputSchema: { type: 'object' }, defHash: 'a'.repeat(64), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null, class: 'read', start: 'read',
    }
    expect(ConnectionToolSchema.safeParse(t).success).toBe(true)
    expect(ConnectionToolSchema.safeParse({ ...t, description: `${t.description}d` }).success).toBe(false)
    expect(ConnectionToolSchema.safeParse({ ...t, title: `${t.title}t` }).success).toBe(false)
  })
})
