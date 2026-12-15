// What a store check's turn read, by tool. Ways it could fail, written first:
//  1. a call is credited to the wrong tool, to a tool by a connection whose address earned no logo, or when it was
//     denied, or a script is credited with a tool it may not have read;
//  2. a card or lead of another tool stands when the turn never called that tool (the model's word taken for a read),
//     or one is dropped when the turn did;
//  3. Shopify's own kinds and leads lose the backstop they had (dropped, where before they were kept beside the
//     "couldn't read everything" card);
//  4. the receipt's tools miss one the run read or one a gap names, or list a tool it never touched.
import { describe, expect, it } from 'vitest'
import type { LeadKind } from '../../shared/contract/picks.ts'
import type { CheckTool, ProblemKey } from '../../shared/contract/today-kinds.ts'
import { checkedTools, keepRead, toolOwners, toolsRead } from './coverage.ts'

const TOOLS = [
  { name: 'orders_search', connector: 'shopify' },
  { name: 'payments_list_disputes', connector: 'mcp:payments' },
  { name: 'helpdesk_search', connector: 'mcp:helpdesk' },
  { name: 'email_get_flows', connector: 'mcp:email' },
  { name: 'gone_tool', connector: 'mcp:gone' },
]
const CONNECTIONS = [{ accountId: 'mcp:payments', logo: 'stripe' }, { accountId: 'mcp:helpdesk', logo: null }, { accountId: 'mcp:email', logo: 'klaviyo' }]
const owners = toolOwners(TOOLS, CONNECTIONS)
const call = (tool: string, decision = 'allow') => ({ tool: `mcp__apps__${tool}`, decision })

describe('toolOwners and toolsRead (failure 1)', () => {
  it("names each hub tool's check tool: a built-in connector by its id, a connection by its verified logo, else none", () => {
    expect([...owners.entries()]).toEqual([['orders_search', 'shopify'], ['payments_list_disputes', 'stripe'], ['email_get_flows', 'klaviyo']])
  })
  it('credits only allowed calls on the apps server to a tool it owns; a script or another server reads no tool by name', () => {
    expect([...toolsRead([call('orders_search'), call('payments_list_disputes', 'deny'), call('helpdesk_search'), call('code_run'), { tool: 'mcp__inhouse__memory_search', decision: 'allow' }, { tool: 'mcp__actions__email_get_flows', decision: 'allow' }], owners)]).toEqual(['shopify'])
    expect([...toolsRead([call('email_get_flows'), call('payments_list_disputes')], owners)].sort()).toEqual(['klaviyo', 'stripe'])
    expect(toolsRead([], owners).size).toBe(0)
  })
})

describe('keepRead (failures 2 and 3)', () => {
  const items = (...keys: ProblemKey[]) => keys.map(key => ({ key }))
  const leads = (...kinds: LeadKind[]) => kinds.map(kind => ({ kind }))
  const read = (...t: CheckTool[]) => new Set(t)
  it("keeps Shopify's eight and its leads whatever was read (the backstop decides those)", () => {
    expect(keepRead(items('late-orders', 'oversold'), leads('sales-change'), read())).toEqual({ items: items('late-orders', 'oversold'), leads: leads('sales-change'), unread: 0 })
  })
  it("drops another tool's card or lead when the turn never called it, and counts each", () => {
    const r = keepRead(items('late-orders', 'dispute-deadline', 'flow-stopped'), leads('payout-next', 'flow-revenue', 'sales-change'), read('shopify', 'klaviyo'))
    expect(r.items.map(i => i.key)).toEqual(['late-orders', 'flow-stopped'])
    expect(r.leads.map(l => l.kind)).toEqual(['flow-revenue', 'sales-change'])
    expect(r.unread).toBe(2)
  })
  it('a cross-tool card needs every one of its tools, the store included', () => {
    const wismo = items('fulfillment-wismo-risk')
    expect(keepRead(wismo, [], read('shipbob', 'gorgias')).items).toEqual([])
    expect(keepRead(wismo, [], read('shipbob', 'gorgias', 'shopify')).items).toEqual(wismo)
    expect(keepRead(items('klaviyo-flow-break'), [], read('klaviyo')).unread).toBe(1)
  })
})

describe('checkedTools (failure 4)', () => {
  it('is the store, every tool read and every tool a gap names, in table order', () => {
    expect(checkedTools(new Set(), [])).toEqual(['shopify'])
    expect(checkedTools(new Set(['shopify']), ['orders', 'too_many'])).toEqual(['shopify'])
    expect(checkedTools(new Set(['klaviyo']), ['stripe:disputes'])).toEqual(['shopify', 'stripe', 'klaviyo'])
  })
})
