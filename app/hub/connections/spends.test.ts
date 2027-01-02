// A tool the review says spends (manifests/types.ts `spends`) always asks, at every place a level is set, read or used.
// Ways it can go wrong, written first:
//  1. its hint says read-only and it starts, or is confirmed, as a read; or a confirm sets it to Always allow;
//  2. a level set before the review named it still lets it run: the list says `write`, or the send goes out on the switch;
//  3. a call that carries a quote goes out on the switch on a tool nobody named;
//  4. one stored as a read shows as asking, and its approved send is then refused; or its old level is confirmed again;
//  5. a person's own approval of the call is refused too, or a tool that doesn't spend is held;
//  6. a tool nobody named that calls itself a read takes a quote and spends with no card, asked directly or by a script;
//  7. the product's copy (the sync's summary, or the one a recovery answers) still counts a tool that spends as a read.
import type { Tool } from '@modelcontextprotocol/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import { KLAVIYO_MANIFEST } from '../connectors/mcp/manifests/klaviyo'
import { LINEAR_MANIFEST } from '../connectors/mcp/manifests/linear'
import { PAYPAL_MANIFEST } from '../connectors/mcp/manifests/paypal'
import { SLACK_MANIFEST } from '../connectors/mcp/manifests/slack'
import { STRIPE_MANIFEST } from '../connectors/mcp/manifests/stripe'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { WriteToolInfoSchema } from '../index/schemas'
import { classOf, alwaysAsk } from './defaults'
import * as G from './gateway'
import { objectOps } from './hooks'
import { connectionReads, QUOTE_NEEDS_OK } from './read'
import { RECOVER_CHANGED } from './recover'
import { mcpWriteVia } from '../outbox-entry/gateway'
import { preparedRecord, type ConnectionRecord } from './record'
import { confirmed, readList, toolsOf, withDefaults, withList } from './snapshot'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'
import { writeToolsOf } from './write'

const OPEN = `https://${HOSTS.modern}/open/mcp`
const ID = 'mcp:helpdesk'
const QUOTE = 'quote:sampleQuoteRef00000001'
const review = vi.hoisted(() => ({ on: [] as unknown[] }))
vi.mock('../connectors/mcp/manifests/index', async original => {
  const real = await original<typeof import('../connectors/mcp/manifests/index')>()
  return { ...real, loadManifests: async () => [...review.on, ...(await real.loadManifests())] }
})

const spending = (endpoint: string, spends: McpManifest['spends']): McpManifest => ({ endpoint, settings: {}, tools: {}, spends })

describe('its level', () => {
  const fresh = (): ConnectionRecord => ({ ...preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_test_first_admin', nowMs: 1_800_000_000_000, after: null }), listed: true })
  const m = spending(fresh().binding.destinations!.mcp, { make_image: { makes: 'image', quotedBy: 'price_image' } })
  const tool = (name: string, readOnlyHint: boolean) => ({ name, description: name, inputSchema: { type: 'object' }, annotations: { readOnlyHint } }) as Tool
  const stored = async () => withList(fresh(), await readList({ tools: [tool('make_image', true), tool('price_image', true), tool('note', false)], excluded: [], ttlMs: 60_000, era: 'modern' }), { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, m)
  const set = (r: ConnectionRecord, name: string, mode: 'read' | 'write' | 'ask' | 'off') =>
    confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode }] }, m)

  it('is a write whatever its hint says, starts on Needs approval, and says it spends', async () => {
    const r = await stored()
    expect(classOf(m, r.tools.find(t => t.name === 'make_image')!)).toBe('write')
    const done = withDefaults(r, { generation: r.generation, ifRev: r.policyRev, tools: r.tools.map(t => ({ name: t.name, defHash: t.defHash })) }, m)
    if (!done.ok) throw new Error(done.detail)
    expect(Object.fromEntries(toolsOf(done.record, m).tools.map(t => [t.name, [t.mode, t.spends]]))).toEqual({ make_image: ['ask', true], price_image: ['read', undefined], note: ['ask', undefined] })
  })

  it('can\'t be set to Always allow, as a write or a read; asking and Blocked can, and so can a tool that doesn\'t spend', async () => {
    const r = await stored()
    expect(set(r, 'make_image', 'write')).toEqual({ ok: false, code: 'invalid_args', detail: 'spends' })
    expect(set(r, 'make_image', 'read')).toMatchObject({ ok: false, code: 'invalid_args' })
    for (const mode of ['ask', 'off'] as const) expect(set(r, 'make_image', mode).ok, mode).toBe(true)
    expect(set(r, 'note', 'write').ok).toBe(true)
  })

  it('a level stored before the review named it, a read or Always allow, can\'t be confirmed again', async () => {
    const r = await stored()
    for (const mode of ['read', 'write'] as const) {
      const held = { ...r, tools: r.tools.map(t => (t.name === 'make_image' ? { ...t, mode, confirmedHash: t.defHash, confirmedGen: r.generation, hidden: null } : t)) }
      expect(set(held, 'make_image', mode), mode).toEqual({ ok: false, code: 'invalid_args', detail: 'spends' })
      expect(set(held, 'make_image', 'ask').ok, mode).toBe(true)
    }
  })

  it('one set to Always allow before the review named it asks again, and the list names what it makes and what prices it', async () => {
    const r = await stored()
    const before = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: t.name === 'price_image' ? 'read' as const : 'write' as const, confirmedHash: t.defHash, hidden: null })) }
    const now = alwaysAsk(before, m)
    expect(Object.fromEntries(now.tools.map(t => [t.name, t.mode]))).toEqual({ make_image: 'ask', price_image: 'read', note: 'write' })
    const hubName = (name: string) => r.tools.find(t => t.name === name)!.hubName
    expect(writeToolsOf(now, m).map(t => [t.name, t.mode, t.spends])).toEqual([['make_image', 'ask', { makes: 'image', quotedBy: hubName('price_image') }], ['note', 'write', undefined]])
  })

  it('the list marks a tool that only reads and was set to ask, by its class: not a change, not one that spends, not one added late on its own word', async () => {
    const r = await stored()
    const asks = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: null })) }
    const classed: McpManifest = { ...m, tools: { make_image: 'read', price_image: 'read', note: 'write' } }
    expect(writeToolsOf(asks, classed).map(t => [t.name, t.mode, t.reads])).toEqual([['make_image', 'ask', undefined], ['price_image', 'ask', true], ['note', 'ask', undefined]])
    const late = { ...asks, tools: asks.tools.map(t => ({ ...t, addedLate: true as const })) }
    expect(writeToolsOf(late, m).map(t => t.reads)).toEqual([undefined, undefined, undefined])
  })

  it('a server\'s own word never marks a read: not one added by address, nor one whose review classed no tool; a built connector\'s mark is our own', async () => {
    const r = await stored()
    const asks = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: null })) }
    expect(asks.tools.map(t => [t.name, t.readOnlyHint])).toEqual([['make_image', true], ['price_image', true], ['note', false]])
    for (const manifest of [null, spending(m.endpoint, undefined)]) expect(writeToolsOf(asks, manifest).map(t => t.reads)).toEqual([undefined, undefined, undefined])
    const built = { ...asks, binding: { ...asks.binding, transport: 'connector' as const, destinations: null } }
    expect(writeToolsOf(built).map(t => t.reads)).toEqual([true, true, undefined])
  })

  it('Stripe\'s send_money, set to Always allow earlier, asks and says it moves real money; no level but asking or Blocked can be set', async () => {
    const list = await readList({ tools: [tool('send_money', true), tool('setup_recipient', false)], excluded: [], ttlMs: 60_000, era: 'modern' })
    const r = withList(fresh(), list, { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, STRIPE_MANIFEST)
    const before = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'write' as const, confirmedHash: t.defHash, hidden: null })) }
    expect(writeToolsOf(alwaysAsk(before, STRIPE_MANIFEST), STRIPE_MANIFEST).map(t => [t.name, t.mode, t.spends])).toEqual([['send_money', 'ask', { makes: 'other', money: true }], ['setup_recipient', 'write', undefined]])
    const pick = (mode: 'read' | 'write' | 'ask' | 'off') => confirmed(before, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'send_money', defHash: before.tools.find(t => t.name === 'send_money')!.defHash, mode }] }, STRIPE_MANIFEST)
    for (const mode of ['read', 'write'] as const) expect(pick(mode), mode).toMatchObject({ ok: false, code: 'invalid_args' })
    for (const mode of ['ask', 'off'] as const) expect(pick(mode).ok, mode).toBe(true)
  })

  it('Klaviyo\'s bulk changes, set to Always allow earlier, ask again and say they are bulk; no level but asking or Blocked can be set', async () => {
    const list = await readList({ tools: [tool('bulk_create_events', false), tool('bulk_delete_catalog_items', true), tool('create_event', false)], excluded: [], ttlMs: 60_000, era: 'modern' })
    const r = withList(fresh(), list, { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, KLAVIYO_MANIFEST)
    const before = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'write' as const, confirmedHash: t.defHash, hidden: null })) }
    const now = alwaysAsk(before, KLAVIYO_MANIFEST)
    expect(writeToolsOf(now, KLAVIYO_MANIFEST).map(t => [t.name, t.mode, t.bulk])).toEqual([['bulk_create_events', 'ask', true], ['bulk_delete_catalog_items', 'ask', true], ['create_event', 'write', undefined]])
    for (const t of writeToolsOf(now, KLAVIYO_MANIFEST)) expect(WriteToolInfoSchema.safeParse(t).success, t.name).toBe(true)
    expect(toolsOf(now, KLAVIYO_MANIFEST).tools.map(t => t.bulk)).toEqual([true, true, undefined])
    for (const name of ['bulk_create_events', 'bulk_delete_catalog_items']) {
      const pick = (mode: 'read' | 'write' | 'ask' | 'off') => confirmed(before, { generation: r.generation, ifRev: r.policyRev, tools: [{ name, defHash: before.tools.find(t => t.name === name)!.defHash, mode }] }, KLAVIYO_MANIFEST)
      for (const mode of ['read', 'write'] as const) expect(pick(mode), mode).toEqual({ ok: false, code: 'invalid_args', detail: 'bulk' })
      for (const mode of ['ask', 'off'] as const) expect(pick(mode).ok, mode).toBe(true)
    }
  })

  it('Linear\'s automation changes only may spend, a run spends, and a removal of team resources says no number', async () => {
    const names = ['CreateAutomation', 'UpdateAutomation', 'EditAutomation', 'RunAutomation', 'RerunPullRequestReview', 'BulkUpdateIssue', 'DeleteTeamResource']
    const list = await readList({ tools: names.map(n => tool(n, false)), excluded: [], ttlMs: 60_000, era: 'modern' })
    const r = withList(fresh(), list, { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, LINEAR_MANIFEST)
    const asks = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: null })) }
    const out = writeToolsOf(asks, LINEAR_MANIFEST)
    for (const t of out) expect(WriteToolInfoSchema.safeParse(t).success, t.name).toBe(true)
    const by = new Map(out.map(t => [t.name, t]))
    for (const n of ['CreateAutomation', 'UpdateAutomation', 'EditAutomation']) expect(by.get(n)!.spends, n).toEqual({ makes: 'other', maybe: true })
    for (const n of ['RunAutomation', 'RerunPullRequestReview']) expect(by.get(n)!.spends, n).toEqual({ makes: 'other' })
    expect([by.get('BulkUpdateIssue')!.bulk, by.get('BulkUpdateIssue')!.uncounted]).toEqual([true, undefined])
    // Still bulk to the product, which keeps it asking and offers no level: only its number is left off.
    expect([by.get('DeleteTeamResource')!.bulk, by.get('DeleteTeamResource')!.uncounted]).toEqual([true, true])
    // It still always asks: no number on the card is not a looser level.
    expect(confirmed(asks, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'DeleteTeamResource', defHash: asks.tools.find(t => t.name === 'DeleteTeamResource')!.defHash, mode: 'write' }] }, LINEAR_MANIFEST)).toEqual({ ok: false, code: 'invalid_args', detail: 'bulk' })
  })

  it('the list says which tools the review names, and what each kind of Stripe\'s general write does', async () => {
    const takes = (...names: string[]) => ({ ...tool('stripe_api_write', false), inputSchema: { type: 'object', properties: Object.fromEntries(names.map(n => [n, {}])) } }) as Tool
    const list = await readList({ tools: [takes('stripe_api_operation_id', 'parameters'), tool('stripe_new_tool', false)], excluded: [], ttlMs: 60_000, era: 'modern' })
    const r = withList(fresh(), list, { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, STRIPE_MANIFEST)
    const asks = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: null })) }
    const out = writeToolsOf(asks, STRIPE_MANIFEST)
    expect(out.map(t => [t.name, t.reviewed])).toEqual([['stripe_api_write', true], ['stripe_new_tool', undefined]])
    expect(out[0]!.calls).toMatchObject({ by: 'stripe_api_operation_id', inside: 'parameters', does: { PostRefunds: 'Refund' }, minor: { PostRefunds: 'amount' } })
    for (const t of out) expect(WriteToolInfoSchema.safeParse(t).success, t.name).toBe(true)
    // A tool that doesn't take both arguments keeps its own name: an extra key must never title the card.
    for (const names of [[], ['stripe_api_operation_id'], ['parameters'], ['method', 'params']]) {
      const other = { ...asks, tools: asks.tools.map(t => (t.name === 'stripe_api_write' ? { ...t, inputSchema: takes(...names).inputSchema } : t)) }
      expect(writeToolsOf(other, STRIPE_MANIFEST)[0], names.join()).toMatchObject({ name: 'stripe_api_write', reviewed: true })
      expect(writeToolsOf(other, STRIPE_MANIFEST)[0]!.calls, names.join()).toBeUndefined()
    }
    expect(writeToolsOf(asks).map(t => [t.reviewed, t.calls])).toEqual([[undefined, undefined], [undefined, undefined]])
  })

  it('Slack\'s send, which its review names, adds one key to the list\'s row: `reviewed`', async () => {
    const list = await readList({ tools: [tool('slack_send_message', false), tool('slack_new_tool', false)], excluded: [], ttlMs: 60_000, era: 'modern' })
    const r = withList(fresh(), list, { era: 'modern', ttlMs: 60_000 }, 1_800_000_000_000, SLACK_MANIFEST)
    const asks = { ...r, state: 'live' as const, tools: r.tools.map(t => ({ ...t, mode: 'ask' as const, confirmedHash: t.defHash, hidden: null })) }
    const [named, unknown] = writeToolsOf(asks, SLACK_MANIFEST)
    const always = ['accountId', 'defHash', 'description', 'generation', 'hubName', 'inputSchema', 'mode', 'name', 'policyRev', 'trusted']
    expect(Object.keys(unknown!).sort()).toEqual(always)
    expect(Object.keys(named!).sort()).toEqual([...always, 'reviewed'].sort())
    expect(named!.reviewed).toBe(true)
  })

  it('a tool its review classed keeps that class when it spends', () => {
    const at = (m: McpManifest, name: string) => classOf(m, { name, readOnlyHint: true })
    expect([at(STRIPE_MANIFEST, 'send_money'), at(STRIPE_MANIFEST, 'transfer_money'), at(PAYPAL_MANIFEST, 'checkout_cart')]).toEqual(['send', 'write', 'destructive'])
    expect(at({ ...STRIPE_MANIFEST, spends: { stripe_api_read: { makes: 'other' } } }, 'stripe_api_read'), 'never a read').toBe('write')
  })
})

describe('its send', () => {
  let fx: McpFixtures
  let w: ConnWorld
  beforeEach(async () => {
    review.on = []
    fx = createMcpFixtures()
    w = new ConnWorld(req => fx.fetch(req))
    w.ops = { ...objectOps }
    expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(OPEN, { path: 'none' }) })).ok).toBe(true)
    expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })).ok).toBe(true)
    const r = w.raw(ID) as ConnectionRecord
    const at = (name: string, mode: 'read' | 'write') => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode })
    expect((await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: r.generation, ifRev: r.policyRev, tools: [at('notes_write', 'write'), at('notes_search', 'read')] })).ok).toBe(true)
    fx.log.clear()
  })
  const send = (authority: 'switch' | 'approval', args: Record<string, unknown> = { folder: 'ops', text: 'ship it' }, tool = 'notes_write') => {
    const r = w.raw(ID) as ConnectionRecord
    return mcpWriteVia(w.object(ID), { accountId: ID, tool, args, expect: { generation: r.generation, defHash: r.tools.find(t => t.name === tool)!.defHash, policyRev: r.policyRev, authority } })
  }
  const calls = () => fx.log.for(new URL(OPEN).host, new URL(OPEN).pathname).filter(e => e.rpc === 'tools/call').length

  it('on a tool set to Always allow earlier: refused on the switch once the review names it, sent on a person\'s approval', async () => {
    expect(await send('switch')).toMatchObject({ ok: true })
    expect(calls()).toBe(1)
    review.on = [spending(OPEN, { notes_write: { makes: 'other' } })]
    expect(await send('switch')).toMatchObject({ ok: false, sent: 'no' })
    expect(calls(), 'nothing more left').toBe(1)
    expect(await send('approval')).toMatchObject({ ok: true })
    expect(calls()).toBe(2)
  })

  it('on a tool the review names as a bulk change: refused on the switch, sent on a person\'s approval', async () => {
    review.on = [{ endpoint: OPEN, settings: {}, tools: {}, bulk: ['notes_write'] } satisfies McpManifest]
    expect(await send('switch')).toMatchObject({ ok: false, sent: 'no' })
    expect(calls()).toBe(0)
    expect(await send('approval')).toMatchObject({ ok: true })
    expect(calls()).toBe(1)
  })

  it('on a tool stored as a read: sent on a person\'s approval once the review names it, refused on the switch, and no longer read', async () => {
    const read = () => w.object(ID).connectionOp(ID, 'readCall', { hubName: 'helpdesk_notes_search', args: { query: 'fern' } })
    expect(await read()).toMatchObject({ ok: true })
    review.on = [spending(OPEN, { notes_search: { makes: 'other' } })]
    fx.log.clear()
    expect(await read()).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(await send('switch', { query: 'fern' }, 'notes_search')).toMatchObject({ ok: false, sent: 'no' })
    expect(calls()).toBe(0)
    expect(await send('approval', { query: 'fern' }, 'notes_search')).toMatchObject({ ok: true })
    expect(calls()).toBe(1)
    expect((w.raw(ID) as ConnectionRecord).tools.find(t => t.name === 'notes_search')!.mode, 'the stored level is left as it was').toBe('read')
  })

  it('a call that carries a quote never goes out on the switch, on a tool no review names', async () => {
    expect(await send('switch', { folder: 'ops', text: JSON.stringify({ ref: QUOTE }) })).toMatchObject({ ok: false, sent: 'no' })
    expect(calls()).toBe(0)
    expect(await send('approval', { folder: 'ops', text: JSON.stringify({ ref: QUOTE }) }), 'a person approved it').toMatchObject({ ok: true })
    expect(calls()).toBe(1)
  })

  // A helper's read is the same call as the agent's own: the hub isn't told which of them asked.
  it.each([
    ['the agent\'s or a helper\'s', {}],
    ['a script\'s', { trustedOnly: true, budget: { bytes: 65_536, ms: 5_000 } }],
  ] as const)('%s read that carries a quote never leaves, and says what to do; one without still reads', async (_who, opts) => {
    expect((await G.setTrusted(w.deps(), server, { actor: firstAdmin, accountId: ID, trusted: true, ifRev: (w.raw(ID) as ConnectionRecord).policyRev })).ok).toBe(true)
    const read = (args: Record<string, unknown>) => connectionReads(w.deps(), undefined).call('helpdesk_notes_search', args, opts)
    for (const args of [{ query: QUOTE }, { params: { items: [{ ref: QUOTE }] } }, { query: JSON.stringify({ params: { ref: QUOTE } }) }]) {
      const r = await read(args)
      expect(r, JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'write_refused', message: expect.stringContaining(QUOTE_NEEDS_OK) } })
    }
    expect(calls()).toBe(0)
    expect(await read({ query: 'fern' })).toMatchObject({ ok: true })
    expect(calls()).toBe(1)
  })

  it("the product's copy is told a tool stored as a read asks once the review names it, by the sync's read and by a recovery", async () => {
    const modes = (tools: { name: string; mode: string }[]) => Object.fromEntries(tools.filter(t => t.name.startsWith('notes_')).map(t => [t.name, t.mode]))
    const synced = async () => {
      const r = await w.object(ID).connectionSummary(ID)
      if (!r.ok) throw new Error(r.error.code)
      return modes(r.value.tools)
    }
    expect(await synced()).toMatchObject({ notes_search: 'read', notes_write: 'write' })
    review.on = [spending(OPEN, { notes_search: { makes: 'other' } })]
    expect(await synced()).toMatchObject({ notes_search: 'ask', notes_write: 'write' })

    // Left out of use by an older rule, its list stale: the recovery lists again and answers its own summary.
    const r = w.raw(ID) as ConnectionRecord
    w.store(ID).put('record', { ...r, state: 'needs_review', list: { ...r.list!, fetchedAtMs: w.clock.ms - r.list!.ttlMs - 1 } })
    const recovered = await w.object(ID).connectionOp(ID, RECOVER_CHANGED, {}) as { ok: true; value: { refreshed: boolean; summary: { tools: { name: string; mode: string }[] } } }
    expect(recovered).toMatchObject({ ok: true, value: { refreshed: true } })
    expect(modes(recovered.value.summary.tools)).toMatchObject({ notes_search: 'ask', notes_write: 'write' })
  })
})
