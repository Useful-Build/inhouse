// Why the per-call check found nothing (read.ts `whyNotListedOf`, `whyNotListed`): the egress turns the reason into
// words the agent passes on. Ways it could go wrong, written first:
//  - a reason for a name no connection holds as a read tool (a guess learns a connection's state);
//  - someone else's personal connection answering with its state instead of nothing, as an unknown name does;
//  - a removed or switched-off connection, or one whose object fails, answering anything but nothing;
//  - a listed tool given a reason, or the connection's state hidden behind a dropped tool's.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import * as G from './gateway'
import { objectOps } from './hooks'
import { connectionReads, whyNotListedOf } from './read'
import type { ConnectionRecord } from './record'
import { binding, ConnWorld, firstAdmin, otherAdmin, server } from './testing/kit'

const URL_OPEN = `https://${HOSTS.modern}/open/mcp`

let fx: McpFixtures
let w: ConnWorld

beforeEach(() => {
  fx = createMcpFixtures()
  w = new ConnWorld(req => fx.fetch(req))
  w.ops = objectOps
})

const record = (id: string): ConnectionRecord => w.raw(id) as ConnectionRecord

/** Prepared by firstAdmin (personal or everyone's), its search confirmed as a read. */
async function connect(slug: string, personal = false) {
  const id = `mcp:${slug}`
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: binding(URL_OPEN), ...(personal ? { personal: true } : {}) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: id })).ok).toBe(true)
  const r = record(id)
  expect((await G.confirmConnectionTools(w.deps(), server, {
    actor: firstAdmin, accountId: id, generation: r.generation, ifRev: r.policyRev,
    tools: [{ name: 'notes_search', defHash: r.tools.find(t => t.name === 'notes_search')!.defHash, mode: 'read' }],
  })).ok).toBe(true)
}

/** The stored record changed by hand (a state only a sign-in's failure or a list refresh would set), its object fresh. */
function rewrite(id: string, change: (r: ConnectionRecord) => ConnectionRecord) {
  w.store(id).put('record', change(record(id)))
  w.evict(id)
}

const gone = (r: ConnectionRecord): ConnectionRecord => ({ ...r, tools: r.tools.map(t => (t.name === 'notes_search' ? { ...t, hidden: 'gone' as const } : t)) })

describe('whyNotListedOf: a reason only for a read tool the record holds and doesn\'t list', () => {
  it('each state, in order: paused, then a sign-in or key again, then a tool the server dropped', async () => {
    await connect('notes')
    const r = record('mcp:notes')
    const name = 'notes_notes_search'
    expect(whyNotListedOf(r, name)).toBeNull()
    expect(whyNotListedOf({ ...r, paused: true }, name)).toBe('paused')
    expect(whyNotListedOf({ ...r, paused: true, state: 'sign_in_again' }, name)).toBe('paused')
    expect(whyNotListedOf({ ...r, state: 'sign_in_again' }, name)).toBe('sign_in_again')
    expect(whyNotListedOf({ ...r, state: 'needs_key' }, name)).toBe('needs_key')
    expect(whyNotListedOf(gone(r), name)).toBe('tool_gone')
    expect(whyNotListedOf({ ...gone(r), state: 'unavailable' }, name)).toBe('tool_gone')
    // The connection's own state is what to fix first.
    expect(whyNotListedOf({ ...gone(r), state: 'sign_in_again' }, name)).toBe('sign_in_again')
    // Nothing to say: a state that isn't one of these, a tool changed rather than dropped, or not a read.
    expect(whyNotListedOf({ ...r, state: 'needs_review' }, name)).toBeNull()
    expect(whyNotListedOf({ ...gone(r), state: 'needs_review' }, name)).toBeNull()
    expect(whyNotListedOf({ ...r, tools: r.tools.map(t => (t.name === 'notes_search' ? { ...t, hidden: 'changed' as const } : t)) }, name)).toBeNull()
    expect(whyNotListedOf({ ...r, paused: true }, 'notes_notes_write')).toBeNull()
    expect(whyNotListedOf({ ...r, paused: true }, 'notes_made_up')).toBeNull()
  })

  it('a tool set to run as a write now says so, On or Ask each time; Blocked, or on a paused connection, it says nothing', async () => {
    await connect('notes')
    const r = record('mcp:notes')
    const as = (mode: 'write' | 'ask' | 'off'): ConnectionRecord => ({ ...r, tools: r.tools.map(t => (t.name === 'notes_search' ? { ...t, mode } : t)) })
    expect(whyNotListedOf(as('ask'), 'notes_notes_search')).toBe('write_now')
    expect(whyNotListedOf(as('write'), 'notes_notes_search')).toBe('write_now')
    expect(whyNotListedOf(as('off'), 'notes_notes_search')).toBeNull()
    expect(whyNotListedOf({ ...as('ask'), paused: true }, 'notes_notes_search')).toBeNull()
  })
})

describe('whyNotListed: asked of the one object, as the acting member', () => {
  it('paused, a sign-in again and a dropped tool each answer their reason with the connection\'s account; listed again, nothing', async () => {
    await connect('notes')
    const reads = connectionReads(w.deps(), undefined)
    expect(await reads.whyNotListed('notes_notes_search')).toBeNull()
    expect(await w.core('mcp:notes').setPaused('mcp:notes', true)).toMatchObject({ ok: true })
    expect(await reads.list('notes_notes_search')).toEqual([])
    expect(await reads.whyNotListed('notes_notes_search')).toEqual({ why: 'paused', source: 'mcp:notes' })
    expect(await w.core('mcp:notes').setPaused('mcp:notes', false)).toMatchObject({ ok: true })
    rewrite('mcp:notes', r => ({ ...r, state: 'sign_in_again' }))
    expect(await reads.whyNotListed('notes_notes_search')).toEqual({ why: 'sign_in_again', source: 'mcp:notes' })
    rewrite('mcp:notes', r => gone({ ...r, state: 'live' }))
    expect(await reads.whyNotListed('notes_notes_search')).toEqual({ why: 'tool_gone', source: 'mcp:notes' })
    rewrite('mcp:notes', r => ({ ...r, tools: r.tools.map(t => (t.name === 'notes_search' ? { ...t, mode: 'ask' as const, hidden: null } : t)) }))
    expect(await reads.whyNotListed('notes_notes_search')).toEqual({ why: 'write_now', source: 'mcp:notes' })
    // A made-up name on the same connection, and one no connection can have, say nothing.
    expect(await reads.whyNotListed('notes_made_up')).toBeNull()
    expect(await reads.whyNotListed('nounderscore')).toBeNull()
  })

  it("someone else's personal connection says nothing, as an unknown name; its owner hears why", async () => {
    await connect('minedesk', true)
    expect(await w.core('mcp:minedesk').setPaused('mcp:minedesk', true, firstAdmin.memberId)).toMatchObject({ ok: true })
    expect(await connectionReads(w.deps(), otherAdmin.memberId).whyNotListed('minedesk_notes_search')).toBeNull()
    expect(await connectionReads(w.deps(), undefined).whyNotListed('minedesk_notes_search')).toBeNull()
    expect(await connectionReads(w.deps(), firstAdmin.memberId).whyNotListed('minedesk_notes_search')).toEqual({ why: 'paused', source: 'mcp:minedesk' })
  })

  it('a removed connection, one switched off for the message and an object that fails say nothing', async () => {
    await connect('notes')
    await connect('desk')
    expect(await w.core('mcp:notes').setPaused('mcp:notes', true)).toMatchObject({ ok: true })
    expect(await w.core('mcp:desk').setPaused('mcp:desk', true)).toMatchObject({ ok: true })
    expect(await connectionReads(w.deps(), undefined, new Set(['mcp:notes'])).whyNotListed('notes_notes_search')).toBeNull()
    w.around = async (accountId, _method, call) => (accountId === 'mcp:desk' ? Promise.reject(new Error('object down')) : call())
    expect(await connectionReads(w.deps(), undefined).whyNotListed('desk_notes_search')).toBeNull()
    w.around = (_a, _m, call) => call()
    expect((await G.removeConnection(w.deps(), server, { actor: firstAdmin, accountId: 'mcp:notes' })).ok).toBe(true)
    expect(await connectionReads(w.deps(), undefined).whyNotListed('notes_notes_search')).toBeNull()
  })
})
