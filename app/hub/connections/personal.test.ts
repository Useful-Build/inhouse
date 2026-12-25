// A personal connection ("Only me"): its record holds its owner, and the hub refuses it to anyone else on every path,
// whatever the product asks. Through the gateway's deps, each connection's own object and the fixture server; every
// "nothing reached the server" is read from the fixture's own log, with the owner's call in the same test as the control.
// Ways it can fail, written first:
//  1. the owner lands in the account id, or a prepare makes a connection someone else's, or an owner changes or goes;
//  2. another person (an Admin included) or no one (a system routine's run) lists its read or write tools, reads it, runs
//     a script read on it, proposes a write to it or sends a write to it;
//  3. another Admin reads, edits, trusts, confirms, signs in to, keys, checks or lists its tools, so the Tools page could
//     show it or reshape what its owner's runs use;
//  4. a call that reaches connectionCall without the owner (a path that skipped the object's gate) goes out;
//  5. everyone's connection stops working for another Admin or for no one (the control).
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { CallerScope, ConnectionActor } from '../index/contract'
import { mcpWriteVia } from '../outbox-entry/gateway'
import * as G from './gateway'
import * as OG from '../oauth/gateway'
import { buildRegistry } from '../registry/registry'
import { objectOps } from './hooks'
import { connectionReads } from './read'
import { checkRecord, checkTransition, type ConnectionRecord } from './record'
import { binding, ConnWorld, firstAdmin, otherAdmin, server } from './testing/kit'
import type { McpWriteInput } from './write-call'

const URL_OPEN = `https://${HOSTS.modern}/open/mcp`
const MINE = 'mcp:minedesk'
const TEAM = 'mcp:teamdesk'
const owner = firstAdmin
const ownerId = owner.memberId

let fx: McpFixtures
let w: ConnWorld

beforeEach(() => {
  fx = createMcpFixtures()
  w = new ConnWorld(req => fx.fetch(req))
  w.ops = { ...objectOps }
})

const record = (id: string): ConnectionRecord => w.raw(id) as ConnectionRecord
const toolCalls = () => fx.log.for(new URL(URL_OPEN).host, new URL(URL_OPEN).pathname).filter(e => e.rpc === 'tools/call').length
const reached = () => fx.log.for(new URL(URL_OPEN).host, new URL(URL_OPEN).pathname).length

/** Prepared by `owner` (personal or everyone's), listed, its search a read and its write On, trusted (so scripts reach it). */
async function connect(id: string, personal: boolean) {
  const slug = id.slice('mcp:'.length)
  const p = await G.prepareConnection(w.deps(), server, { actor: owner, slug, binding: binding(URL_OPEN), ...(personal ? { personal: true } : {}) })
  expect(p.ok, JSON.stringify(p)).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: owner, accountId: id })).ok).toBe(true)
  const r = record(id)
  const hash = (name: string) => r.tools.find(t => t.name === name)!.defHash
  expect((await G.confirmConnectionTools(w.deps(), server, {
    actor: owner, accountId: id, generation: r.generation, ifRev: r.policyRev,
    tools: [{ name: 'notes_search', defHash: hash('notes_search'), mode: 'read' }, { name: 'notes_write', defHash: hash('notes_write'), mode: 'write' }],
  })).ok).toBe(true)
  expect((await G.setTrusted(w.deps(), server, { actor: owner, accountId: id, trusted: true, ifRev: record(id).policyRev })).ok).toBe(true)
}

const reads = (as: string | undefined) => connectionReads(w.deps(), as)
const listedNames = async (as: string | undefined) => (await reads(as).list()).map(t => t.name).sort()
const writeInput = (id: string, as: string | undefined): McpWriteInput => {
  const r = record(id)
  return {
    accountId: id, tool: 'notes_write', args: { folder: 'ops', text: 'ship it' },
    expect: { generation: r.generation, defHash: r.tools.find(t => t.name === 'notes_write')!.defHash, policyRev: r.policyRev, authority: 'switch' },
    ...(as !== undefined ? { as } : {}),
  }
}
const scopeFor = (as: string | undefined): CallerScope => ({ ...server, ...(as !== undefined ? { actingMemberId: as } : {}) })

describe('a personal connection is its owner\'s alone, by the hub\'s own record', () => {
  it('the owner is on the record and the view, never in the account id; set only to the preparing Admin, and never changed', async () => {
    await connect(MINE, true)
    const r = record(MINE)
    expect(r.accountId).toBe(MINE)
    expect(r.owner).toBe(ownerId)
    expect(r.accountId).not.toContain(ownerId)
    const view = await G.getConnection(w.deps(), server, { actor: owner, accountId: MINE })
    expect(view).toMatchObject({ ok: true, value: { accountId: MINE, owner: ownerId } })
    // The sync's read names it, so the product can show it only to its owner.
    expect(await G.listConnections(w.deps(), server)).toMatchObject({ ok: true, value: [expect.objectContaining({ accountId: MINE, owner: ownerId })] })
    // A prepare can't name another owner: the request has no owner field, only `personal`.
    expect((await G.prepareConnection(w.deps(), server, { actor: owner, slug: 'other', binding: binding(URL_OPEN), owner: 'm_someone' } as never)).ok).toBe(false)
    // The same prepare again answers the same record; another owner for the slug (another Admin's "Only me", or
    // everyone's) is refused, and the record stays as it was.
    expect((await G.prepareConnection(w.deps(), server, { actor: owner, slug: 'minedesk', binding: binding(URL_OPEN), personal: true })).ok).toBe(true)
    expect(await G.prepareConnection(w.deps(), server, { actor: otherAdmin, slug: 'minedesk', binding: binding(URL_OPEN), personal: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await G.prepareConnection(w.deps(), server, { actor: owner, slug: 'minedesk', binding: binding(URL_OPEN) })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(record(MINE)).toEqual(r)
    // Every write keeps the owner: a change of owner, or one that drops it, never stores.
    expect(checkTransition(r, { ...r, owner: otherAdmin.memberId })).toEqual({ ok: false, reason: 'another owner' })
    const { owner: _o, ...noOwner } = r
    expect(checkTransition(r, noOwner)).toEqual({ ok: false, reason: 'another owner' })
    expect(checkTransition(noOwner, r)).toEqual({ ok: false, reason: 'another owner' })
    expect(checkRecord({ ...r, owner: '' })).toMatchObject({ ok: false })
  })

  it.each([
    ['another Admin', otherAdmin.memberId],
    ['no one (a system routine)', undefined],
  ])('%s: lists none of its tools, and no read, script read, proposal or write reaches the server; the owner\'s do (the control)', async (_who, as) => {
    await connect(MINE, true)
    fx.log.clear()
    // Read tools: the whole list, and the per-call "listed now" check by name.
    expect(await listedNames(as)).toEqual([])
    expect(await reads(as).list('minedesk_notes_search')).toEqual([])
    // A read, a script's read (trusted, within a budget) and a script's write proposal.
    expect(await reads(as).call('minedesk_notes_search', { query: 'fern' })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(await reads(as).call('minedesk_notes_search', { query: 'fern' }, { trustedOnly: true, budget: { bytes: 65_536, ms: 5_000 } })).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(await reads(as).writeTool!('minedesk_notes_write')).toBeNull()
    // The `actions` server's write list, and an outbox write (an approved or switch write the product somehow aimed at it).
    expect(await G.listWriteTools(w.deps(), scopeFor(as))).toEqual({ ok: true, value: [] })
    expect(await mcpWriteVia(w.object(MINE), writeInput(MINE, as))).toEqual({ ok: false, error: expect.objectContaining({ code: 'unknown_tool' }), sent: 'no' })
    expect(reached(), 'nothing reached the server, not even a list').toBe(0)

    // The control: the owner's run lists, reads, proposes and writes, each once.
    expect(await listedNames(ownerId)).toEqual(['minedesk_notes_search'])
    expect(await reads(ownerId).call('minedesk_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
    expect(await reads(ownerId).writeTool!('minedesk_notes_write')).toMatchObject({ accountId: MINE, hubName: 'minedesk_notes_write' })
    expect(await G.listWriteTools(w.deps(), scopeFor(ownerId))).toMatchObject({ ok: true, value: [expect.objectContaining({ accountId: MINE, hubName: 'minedesk_notes_write' })] })
    expect(await mcpWriteVia(w.object(MINE), writeInput(MINE, ownerId))).toMatchObject({ ok: true })
    expect(toolCalls()).toBe(2)
  })

  it('a call that reaches connectionCall without its owner is refused at its start too (the object gate is not the only word)', async () => {
    await connect(MINE, true)
    fx.log.clear()
    const core = w.core(MINE)
    const r = record(MINE)
    const write = { kind: 'write' as const, tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: writeInput(MINE, undefined).expect }
    for (const as of [undefined, otherAdmin.memberId]) {
      expect(await core.connectionCall(MINE, { kind: 'read', tool: 'notes_search', args: { query: 'fern' }, ...(as ? { as } : {}) })).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
      expect(await core.connectionCall(MINE, { ...write, ...(as ? { as } : {}) })).toMatchObject({ ok: false, error: { code: 'unknown_tool' }, sent: 'no' })
    }
    expect(reached()).toBe(0)
    expect(await core.connectionCall(MINE, { kind: 'read', tool: 'notes_search', args: { query: 'fern' }, as: ownerId, refreshed: { fetchedAtMs: r.list!.fetchedAtMs, untilMs: Infinity } })).toMatchObject({ ok: true })
    expect(toolCalls()).toBe(1)
  })

  it('another Admin can\'t read, change, trust, confirm, sign in to, key, check or list it; nothing about it moves; they may remove it', async () => {
    await connect(MINE, true)
    const before = record(MINE)
    fx.log.clear()
    const b: ConnectionActor = otherAdmin
    const ref = { actor: b, accountId: MINE }
    const refused = { ok: false, error: expect.objectContaining({ code: 'unknown_tool' }) }
    expect(await G.getConnection(w.deps(), server, ref)).toMatchObject(refused)
    expect(await G.updateConnection(w.deps(), server, { ...ref, ifRev: before.policyRev, settings: {} })).toMatchObject(refused)
    expect(await G.setTrusted(w.deps(), server, { ...ref, trusted: false, ifRev: before.policyRev })).toMatchObject(refused)
    expect(await G.listConnectionTools(w.deps(), server, ref)).toMatchObject(refused)
    const t = before.tools.find(x => x.name === 'notes_write')!
    expect(await G.confirmConnectionTools(w.deps(), server, { ...ref, generation: before.generation, ifRev: before.policyRev, tools: [{ name: t.name, defHash: t.defHash, mode: 'off' }] })).toMatchObject(refused)
    expect(await G.applyConnectionDefaults(w.deps(), server, { ...ref, generation: before.generation, ifRev: before.policyRev, tools: [{ name: t.name, defHash: t.defHash }] })).toMatchObject(refused)
    expect(await G.startConnectionSignIn(w.deps(), server, ref)).toMatchObject(refused)
    expect(await G.setConnectionCredential(w.deps(), server, { ...ref, credential: { kind: 'key', key: 'sk_other_admin' } })).toMatchObject(refused)
    expect(await G.checkConnection(w.deps(), server, ref)).toMatchObject(refused)
    expect(record(MINE)).toEqual(before)
    expect(reached()).toBe(0)
    // A remove only takes away, and a connection whose owner left must still go: any Admin may.
    expect(await G.removeConnection(w.deps(), server, ref)).toMatchObject({ ok: true })
    expect(record(MINE)).toMatchObject({ removed: true })
  })

  it('another Admin\'s pause, status and disconnect through the gateway answer `unknown_tool` and change nothing; its owner\'s go through', async () => {
    await connect(MINE, true)
    const before = record(MINE)
    const deps: OG.ConnectDeps = { registry: buildRegistry(w.modules), isConfigured: () => true, signIn: id => w.core(id) as unknown as OG.ConnectStub }
    const refused = { ok: false, error: expect.objectContaining({ code: 'unknown_tool' }) }
    for (const as of [otherAdmin.memberId, undefined]) {
      expect(await OG.setPaused(deps, scopeFor(as), MINE, true)).toMatchObject(refused)
      expect(await OG.disconnect(deps, scopeFor(as), MINE)).toMatchObject(refused)
      expect(await w.core(MINE).accountStatus(MINE, as)).toMatchObject(refused)
    }
    expect(record(MINE)).toEqual(before)
    expect(await w.core(MINE).accountStatus(MINE, ownerId)).toMatchObject({ ok: true, value: { kind: 'mcp_runtime' } })
    expect(await OG.setPaused(deps, scopeFor(ownerId), MINE, true)).toEqual({ ok: true, value: { paused: true } })
    expect(record(MINE)).toMatchObject({ paused: true })
    expect(await OG.disconnect(deps, scopeFor(ownerId), MINE)).toMatchObject({ ok: true })
    expect(record(MINE).generation).toBeGreaterThan(before.generation)
  })

  it('everyone\'s connection is unchanged: another Admin and no one list it, read it and write to it (the control)', async () => {
    await connect(TEAM, false)
    expect(record(TEAM).owner).toBeUndefined()
    expect((await G.getConnection(w.deps(), server, { actor: otherAdmin, accountId: TEAM }))).toMatchObject({ ok: true, value: { owner: null } })
    fx.log.clear()
    for (const as of [otherAdmin.memberId, undefined]) {
      expect(await listedNames(as)).toEqual(['teamdesk_notes_search'])
      expect(await reads(as).call('teamdesk_notes_search', { query: 'fern' })).toMatchObject({ ok: true })
      expect(await G.listWriteTools(w.deps(), scopeFor(as))).toMatchObject({ ok: true, value: [expect.objectContaining({ accountId: TEAM })] })
      expect(await mcpWriteVia(w.object(TEAM), writeInput(TEAM, as))).toMatchObject({ ok: true })
    }
    expect(toolCalls()).toBe(4)
  })

  it('each personal connection has its own snapshot: two people\'s connections to one server are two records', async () => {
    await connect(MINE, true)
    const theirs = await G.prepareConnection(w.deps(), server, { actor: otherAdmin, slug: 'theirdesk', binding: binding(URL_OPEN), personal: true })
    expect(theirs).toMatchObject({ ok: true, value: { accountId: 'mcp:theirdesk', owner: otherAdmin.memberId } })
    expect(record('mcp:theirdesk').tools).toEqual([])
    expect(record(MINE).tools.length).toBeGreaterThan(0)
    // Each owner lists only their own.
    expect(await listedNames(ownerId)).toEqual(['minedesk_notes_search'])
    expect(await listedNames(otherAdmin.memberId)).toEqual([])
  })
})
