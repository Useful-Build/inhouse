// A tool's page says only what the agent may do with it. Ways it can fail, written first:
//  1. it offers "Do by itself", which no tool has;
//  2. it claims drafting while no write operation on the tool is enabled, or hides it once one is.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, ToolDetail } from '../agent/types'
import { toolView } from './derive'
import type { Ctx } from './derive'

const stub = new HttpAgent()
const EMPTY = stub.read()
/** Every list read: the data has arrived (U-03 judges Today on its own lists, not on `status` alone). */
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const NO_STATE = stub.getSnapshot()
const at = (iso: string): Instant => ({ iso, ms: Date.parse(iso) })
const SHOPIFY: ToolDetail = { accountId: 'shopify:store', name: 'Shopify', desc: 'd', ex: ['Q?'], read: 'r', draft: 'd', run: 'by itself', conn: 'c', site: 'shopify.com', since: at('2026-11-20T09:00:00.000Z') }
const ctxOf = (data: Partial<AgentData> = {}): Ctx =>
  ({ agent: NO_STATE, data: { ...EMPTY, status: 'ready', resources: ALL_READ, ...data } as AgentData })

describe("a tool's abilities and access", () => {
  const toolsWith = (acts: boolean) => ({ ...EMPTY.tools, connected: ['shopify'], details: { shopify: { ...SHOPIFY, ...(acts ? { acts: true } : {}) } } })
  test('the product says read only while no write operation on the tool is enabled', () => {
    const ctx = ctxOf({ tools: toolsWith(false) })
    expect(toolView(ctx, 'shopify').abilities.map(a => [a.key, a.tag])).toEqual([['read', 'On']])
  })
  test('once one is enabled, the product offers Draft for your approval too, and never a stage tag or "Do by itself"', () => {
    const ctx = ctxOf({ tools: toolsWith(true) })
    expect(toolView(ctx, 'shopify').abilities.map(a => [a.key, a.tag])).toEqual([['read', 'On'], ['draft', 'On']])
  })
})
