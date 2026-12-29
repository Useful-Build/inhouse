// The character comes from the raw tool only. Ways it can fail: a listed tool gets another job's colour, a connection by
// address takes one from the name a person gave it, or a tool nobody listed throws or claims a job.
import { describe, expect, test } from 'vitest'
import type { AgentData } from '../../agent/types'
import { crewOf } from './crew'

describe('crewOf', () => {
  const tools = Object.fromEntries([
    ...['shopify', 'klaviyo', 'shipbob', 'zendesk'].map(k => [k, { name: k }]),
    ['mcp:books', { name: 'Our books', connection: { logo: 'stripe' } }], ['mcp:shop', { name: 'Shopify', connection: {} }],
  ])
  const crew = { tools: { details: tools }, resources: { tools: { status: 'ready' } } } as unknown as AgentData
  test.each([
    ['mcp__apps__shopify_orders_search', 'store'], ['mcp__apps__klaviyo_flows_search', 'talk'], ['mcp__apps__shipbob_shipments_list', 'ship'],
    ['Read', 'read'], ['WebSearch', 'web'], ['Bash', 'math'],
    ['mcp__apps__books_charges_list', 'money'], ['mcp__apps__shop_orders_list', 'home'],
    ['mcp__apps__zendesk_tickets_list', 'home'], ['toString', 'home'], ['', 'home'], [undefined, 'home'],
  ])('%s: %s', (tool, kind) => {
    expect(crewOf(crew, tool)).toBe(kind)
  })
  test('a connected tool has no colour until the tools are read; one of the agent’s own does', () => {
    const loading = { meta: { currentUser: { id: 'm_A' } }, tools: { details: {} }, resources: { tools: { status: 'loading' } } } as unknown as AgentData
    expect(crewOf(loading, 'mcp__apps__books_charges_list')).toBeUndefined()
    expect(crewOf(loading, 'Read')).toBe('read')
    expect(crewOf(loading, 'mcp__inhouse__memory_search')).toBe('home')
  })
})
