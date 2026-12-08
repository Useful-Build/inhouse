// The product's mirror of the hub's tool caps. The hub stores a tool's description and title up to its `TOOL_TEXT_MAX`
// and up to `CONNECTION_CAPS.snapshotTools` tools a connection, and route 168 and the write list carry them as stored, so
// a product cap below the hub's would refuse a whole answer the hub sent: the Admin's review page, or every connected
// write tool. The reasons a tool is rejected for are the hub's too: one the product didn't know would refuse the answer.
import { describe, expect, it } from 'vitest'
import { CONNECTION_CAPS } from '../../hub/index/contract.ts'
import { TOOL_TEXT_MAX as HUB_TOOL_TEXT_MAX, ToolRefusalSchema as HubToolRefusalSchema } from '../../hub/index/schemas.ts'
import { CONNECTION_TOOLS_MAX, ConnectionToolSchema, ConnectionToolsAnswerSchema, ToolRefusalSchema, TOOL_TEXT_MAX } from './connections.ts'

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

describe('the tool count cap and the rejection reasons', () => {
  const t = (i: number) => ({
    name: `tool_${i}`, hubName: `helpdesk_tool_${i}`, title: null, description: '', inputSchema: {}, defHash: 'a'.repeat(64), mode: 'new', confirmedHash: null,
    hidden: null, readOnlyHint: null, class: 'write', start: 'ask',
  })
  const answer = (n: number) => ({ generation: 1, rev: 1, list: null, manifest: false, tools: Array.from({ length: n }, (_, i) => t(i)) })

  it('equal the hub\'s', () => {
    expect(CONNECTION_TOOLS_MAX).toBe(CONNECTION_CAPS.snapshotTools)
    expect(ToolRefusalSchema.options).toEqual(HubToolRefusalSchema.options)
  })

  it('route 168 takes a full snapshot with its left-out count, and refuses a tool more', () => {
    expect(ConnectionToolsAnswerSchema.safeParse({ ...answer(CONNECTION_TOOLS_MAX), notStored: 12 }).success).toBe(true)
    expect(ConnectionToolsAnswerSchema.safeParse(answer(CONNECTION_TOOLS_MAX + 1)).success).toBe(false)
  })

  it('a rejected tool carries its reason; an older hub\'s answer, with neither field, still reads', () => {
    const rejected = { ...t(0), hidden: 'rejected', start: null }
    for (const why of ToolRefusalSchema.options) expect(ConnectionToolSchema.safeParse({ ...rejected, rejectedWhy: why }).success, why).toBe(true)
    expect(ConnectionToolSchema.safeParse({ ...rejected, rejectedWhy: null }).success).toBe(true)
    expect(ConnectionToolSchema.safeParse({ ...rejected, rejectedWhy: 'because' }).success).toBe(false)
    expect(ConnectionToolsAnswerSchema.safeParse({ ...answer(1), tools: [rejected] }).success).toBe(true)
  })

  it('a tool the hub added after connect carries the mark; an older hub\'s answer, without it, still reads', () => {
    expect(ConnectionToolSchema.parse({ ...t(0), mode: 'ask', added: true }).added).toBe(true)
    expect(ConnectionToolSchema.parse(t(0)).added).toBeUndefined()
    expect(ConnectionToolSchema.safeParse({ ...t(0), added: 'yes' }).success).toBe(false)
  })
})
