// The composer's tools ("Tools read in this chat") and what a send switches off. Ways it could fail, written down first:
//  1. a tool connected by address (a runtime MCP connection, `mcp:<slug>`) is left out of the menu, as only built-in
//     tools were listed;
//  2. a connection the agent can't read now (paused, a lost login, still being set up) is listed as if it reads;
//  3. the label's counts disagree with the Tools page (a connection that worked but stopped isn't counted as connected);
//  4. a send tells the server to leave out a built-in tool's key, a connection that isn't listed, or one that is on;
//  5. the empty menu says no tools are connected while the label counts a connection that has worked.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { HttpAgent } from '../agent/http/client'
import type { AgentData, Instant, ToolDetail, ToolsData } from '../agent/types'
import type { ToolConnectionDetail } from '../../shared/contract/tools'
import { runs } from '../../shared/testing/prop-runs.ts'
import { chatTools, connectionsOff, emptyToolsNote } from './derive'
import type { Ctx } from './derive'

const stub = new HttpAgent()
const EMPTY = stub.read()
const NO_STATE = stub.getSnapshot()
const ALL_READ = Object.fromEntries(Object.keys(EMPTY.resources).map(k => [k, { status: 'ready' }])) as AgentData['resources']
const SINCE: Instant = { iso: '2031-03-03T15:00:00.000Z', ms: Date.parse('2031-03-03T15:00:00.000Z') }
const tool = (name: string, extra: Partial<ToolDetail> = {}): ToolDetail => ({ name, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', ...extra })
const connection = (id: string, name: string, state: ToolConnectionDetail['state'], o: { paused?: boolean } = {}): ToolDetail =>
  tool(name, { accountId: id, paused: o.paused === true, connection: { id, state, path: 'signin', trusted: false, changed: 0 } })

const ctxOf = (tools: Partial<ToolsData>, paused: Record<string, true> = {}): Ctx => ({
  S: 1,
  agent: { ...NO_STATE, toolPaused: paused },
  data: { ...EMPTY, status: 'ready', tools: { ...EMPTY.tools, ...tools } } satisfies AgentData,
})

/** Shopify read now, Gorgias paused, and four connections: live, live and paused, a lost login, one still being set up. */
const BRAND = ctxOf({
  connected: ['shopify', 'gorgias'],
  details: {
    shopify: tool('Shopify', { since: SINCE, accountId: 'shopify:store' }),
    gorgias: tool('Gorgias', { since: SINCE }),
    'mcp:slackworkspace': connection('mcp:slackworkspace', 'Slack workspace', 'live'),
    'mcp:notes': connection('mcp:notes', 'Notes', 'live', { paused: true }),
    'mcp:desk': connection('mcp:desk', 'Help desk', 'sign_in_again'),
    'mcp:new': connection('mcp:new', 'New one', 'needs_review'),
  },
}, { gorgias: true })

describe('the composer\'s tools', () => {
  test('the built-in tools read now, then the live, unpaused connections; the counts are the Tools page\'s', () => {
    expect(chatTools(BRAND)).toEqual({
      keys: ['shopify', 'mcp:slackworkspace'],
      // Shopify, Gorgias and the three connections that have worked; the one being set up isn't connected yet.
      connected: 5,
      // Shopify and Slack.
      reading: 2,
    })
  })

  test('a built-in tool an Admin is still connecting is counted, never read or listed', () => {
    const ctx = ctxOf({
      connected: ['shopify', 'klaviyo'],
      details: { shopify: tool('Shopify', { since: SINCE }), klaviyo: tool('Klaviyo', { progress: true }) },
    })
    expect(chatTools(ctx)).toEqual({ keys: ['shopify'], connected: 2, reading: 1 })
  })

  test('connections alone fill the menu: a brand with no built-in tool still lists its live connection', () => {
    const ctx = ctxOf({ details: { 'mcp:slackworkspace': connection('mcp:slackworkspace', 'Slack workspace', 'live') } })
    expect(chatTools(ctx)).toEqual({ keys: ['mcp:slackworkspace'], connected: 1, reading: 1 })
  })

  test('a send leaves out the listed tools switched off by account id, built-in ones too; never one that isn\'t listed', () => {
    const off = { shopify: true, gorgias: true, 'mcp:slackworkspace': true, 'mcp:notes': true, 'mcp:desk': true, 'mcp:gone': true }
    expect(connectionsOff(BRAND, off)).toEqual(['shopify:store', 'mcp:slackworkspace'])
    // A built-in tool with no account id (the demo's) has none to send.
    expect(connectionsOff(ctxOf({ connected: ['shopify'], details: { shopify: tool('Shopify', { since: SINCE }) } }), off)).toEqual([])
    expect(connectionsOff(BRAND, { 'mcp:slackworkspace': false })).toEqual([])
    expect(connectionsOff(BRAND, {})).toEqual([])
  })

  test('connections alone, none read now: the menu says none can be read, never that none are connected, as the label counts one', () => {
    for (const c of [connection('mcp:notes', 'Notes', 'live', { paused: true }), connection('mcp:notes', 'Notes', 'sign_in_again')]) {
      const ctx = ctxOf({ details: { 'mcp:notes': c } })
      const data = { ...ctx.data, resources: ALL_READ }
      expect(chatTools(ctx)).toEqual({ keys: [], connected: 1, reading: 0 })
      expect(emptyToolsNote(data, chatTools(ctx).connected)).toEqual({ kind: 'unreadable', text: "Your Inhouse agent can't read any of your tools right now." })
    }
    // One still being set up hasn't worked: none are connected, and the note says so.
    const setup = ctxOf({ details: { 'mcp:new': connection('mcp:new', 'New one', 'needs_review') } })
    expect(chatTools(setup).connected).toBe(0)
    expect(emptyToolsNote({ ...setup.data, resources: ALL_READ }, 0)?.kind).toBe('none')
  })

  const STATES: ToolConnectionDetail['state'][] = ['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable']
  const conn = fc.record({ state: fc.constantFrom(...STATES), paused: fc.boolean(), off: fc.boolean() })
  test.prop([fc.dictionary(fc.stringMatching(/^[a-z][a-z0-9]{1,8}$/), conn, { maxKeys: 8 }), fc.boolean()], { numRuns: runs('default') })(
    'any connections: listed exactly when live and unpaused, and a send names exactly the listed ones switched off',
    (conns, shopifyOff) => {
      const details: Record<string, ToolDetail> = { shopify: tool('Shopify', { since: SINCE, accountId: 'shopify:store' }) }
      const off: Record<string, boolean> = { shopify: shopifyOff }
      for (const [slug, c] of Object.entries(conns)) {
        details[`mcp:${slug}`] = connection(`mcp:${slug}`, slug, c.state, { paused: c.paused })
        off[`mcp:${slug}`] = c.off
      }
      const ctx = ctxOf({ connected: ['shopify'], details })
      const readable = Object.entries(conns).filter(([, c]) => c.state === 'live' && !c.paused).map(([s]) => `mcp:${s}`)
      expect(chatTools(ctx).keys.sort()).toEqual(['shopify', ...readable].sort())
      expect(connectionsOff(ctx, off).sort()).toEqual([...(shopifyOff ? ['shopify:store'] : []), ...readable.filter(k => off[k])].sort())
    },
  )
})
