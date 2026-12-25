// The character comes from the raw tool only. Ways it can fail: a listed tool gets another job's colour, a connection by
// address takes one from the name a person gave it, or a tool nobody listed throws or claims a job.
import { describe, expect, test } from 'vitest'
import type { AgentData } from '../../agent/types'
import { crewOf } from './crew'

describe('crewOf', () => {
  const tools = Object.fromEntries([
    ...['shopify', 'stripe', 'klaviyo', 'gorgias', 'slack', 'gmail', 'shipbob', 'loopreturns', 'notion', 'triplewhale', 'zendesk'].map(k => [k, { name: k }]),
    ['mcp:books', { name: 'Our books', connection: { logo: 'stripe' } }], ['mcp:shop', { name: 'Shopify', connection: {} }],
  ])
  const crew = { tools: { details: tools } } as unknown as AgentData
  test.each([
    ['mcp__apps__shopify_orders_search', 'store'], ['mcp__actions__shopify_order_tag_add', 'store'], ['mcp__apps__stripe_payouts_list', 'money'],
    ['mcp__apps__klaviyo_flows_search', 'talk'], ['mcp__apps__gorgias_tickets_list', 'talk'], ['mcp__apps__slack_messages_search', 'talk'], ['mcp__apps__gmail_threads_search', 'talk'],
    ['mcp__apps__shipbob_shipments_list', 'ship'], ['mcp__apps__loopreturns_returns_list', 'ship'],
    ['mcp__apps__notion_pages_search', 'read'], ['Read', 'read'], ['Write', 'read'], ['Edit', 'read'], ['Glob', 'read'], ['Grep', 'read'],
    ['mcp__inhouse__library_search', 'read'], ['mcp__inhouse__library_get', 'read'], ['mcp__inhouse__history_search', 'read'], ['mcp__inhouse__history_read', 'read'],
    ['WebSearch', 'web'], ['WebFetch', 'web'],
    ['Bash', 'math'], ['mcp__apps__code_run', 'math'], ['mcp__apps__triplewhale_metrics_get', 'math'],
    ['mcp__apps__books_charges_list', 'money'], ['mcp__apps__shop_orders_list', 'home'],
    ['mcp__apps__zendesk_tickets_list', 'home'], ['mcp__apps__unknown_list', 'home'], ['mcp__inhouse__memory_search', 'home'], ['SomethingNew', 'home'], ['toString', 'home'], ['', 'home'], [undefined, 'home'],
  ])('%s: %s', (tool, kind) => {
    expect(crewOf(crew, tool)).toBe(kind)
  })
})
