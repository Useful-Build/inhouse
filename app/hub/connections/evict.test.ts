// Room at the 20-connection cap: a connect left unfinished at a server the catalog has closed since holds a slot no screen
// shows. Ways it could go wrong, written first: such rows never make room; a visible connection, or a hidden-looking one
// that worked once, is taken for it; one that connected, or was removed and prepared again, between the read and the
// removal is taken; an unreadable object stops every connect; a removal goes unlogged.
import { describe, expect, it, vi } from 'vitest'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { CONNECTION_CAPS, type ConnectionActor, type ConnectionBindingInput } from '../index/contract'
import { signinDestinations } from '../oauth/testing/flow-kit'
import { EVICT_CLOSED } from './evict'
import { listConnections, prepareConnection } from './gateway'
import { objectOps } from './hooks'
import { INDEX_OBJECT } from './index'
import type { ConnectionRecord } from './record'
import { binding, ConnWorld, firstAdmin, otherAdmin, server } from './testing/kit'

const XERO = 'https://mcp.xero.com/mcp'
const INTERCOM_SSE = 'https://mcp.intercom.com/sse'
const signinAt = (mcp: string): ConnectionBindingInput => ({ transport: 'https', path: 'signin', destinations: signinDestinations('std', { mcp }), settings: {} })
const keyAt = (mcp: string) => binding(mcp, { path: 'key' })
const CAP = { ok: false, error: { message: 'invalid arguments: connections_cap' } }

function world(): ConnWorld {
  const w = new ConnWorld(createMcpFixtures().fetch)
  w.ops = objectOps
  return w
}
const prep = (w: ConnWorld, slug: string, b = binding(), actor: ConnectionActor = firstAdmin, personal = false) =>
  prepareConnection(w.deps(), server, { actor, slug, binding: b, ...(personal ? { personal: true } : {}) })
const record = (w: ConnWorld, slug: string) => w.raw(`mcp:${slug}`) as ConnectionRecord
const change = (w: ConnWorld, slug: string, fields: Partial<ConnectionRecord>) => w.store(`mcp:${slug}`).put('record', { ...record(w, slug), ...fields })
async function listedIds(w: ConnWorld): Promise<string[]> {
  const r = await w.core(INDEX_OBJECT).indexList()
  if (!r.ok) throw new Error('index')
  return r.value.map(e => e.accountId)
}
/** Open connections up to the cap, beside what is listed already. */
async function fill(w: ConnWorld): Promise<void> {
  for (let i = (await listedIds(w)).length; i < CONNECTION_CAPS.perBrand; i++) expect((await prep(w, `tool${i}`)).ok).toBe(true)
}

const envelope = { kid: 'k1', iv: 'aaaaaaaaaaaaaaaa', ct: 'bbbbbbbbbbbbbbbbbbbbbbbb' }
const tool: ConnectionRecord['tools'][number] = {
  name: 'notes_search', hubName: 'gone_notes_search', title: null, description: '', inputSchema: {}, readOnlyHint: true, defHash: 'a'.repeat(64),
  mode: 'new', confirmedHash: null, confirmedGen: null, hidden: null,
}

describe('at the cap, connects nobody can finish make room', () => {
  it('4 of them and 16 others: the next connect goes through, all 4 are removed and logged once each, and the 16 stay', async () => {
    const w = world()
    expect((await prep(w, 'gone1', signinAt(XERO))).ok).toBe(true)
    expect((await prep(w, 'gone2', signinAt(`${XERO}/`))).ok).toBe(true)
    expect((await prep(w, 'gone3', keyAt(INTERCOM_SSE))).ok).toBe(true)
    expect((await prep(w, 'gone4', signinAt(XERO), otherAdmin, true)).ok).toBe(true)
    // An app registered for a sign-in that never finished: still never connected.
    change(w, 'gone1', { client: envelope })
    await fill(w)
    const open = (await listedIds(w)).filter(id => id.startsWith('mcp:tool'))
    expect(open).toHaveLength(16)

    const lines = vi.spyOn(console, 'log').mockImplementation(() => {})
    let logged: unknown[]
    try {
      expect(await prep(w, 'onemore')).toMatchObject({ ok: true, value: { accountId: 'mcp:onemore' } })
      logged = lines.mock.calls.map(([line]) => JSON.parse(String(line)) as unknown)
    } finally {
      lines.mockRestore()
    }
    expect((await listedIds(w)).sort()).toEqual([...open, 'mcp:onemore'].sort())
    for (const slug of ['gone1', 'gone2', 'gone3', 'gone4']) expect(w.raw(`mcp:${slug}`)).toMatchObject({ removed: true, reason: 'removed', generation: 2 })
    expect(logged).toEqual(['gone1', 'gone2', 'gone3', 'gone4'].map(slug => ({ event: 'hub_internal', accountId: `mcp:${slug}`, code: 'connection_evicted_closed', generation: 2 })))
    // The slug is free again, its generation past the removed one's.
    expect(await prep(w, 'gone1')).toMatchObject({ ok: true, value: { generation: 3 } })
  })

  it('below the cap nothing is removed', async () => {
    const w = world()
    await prep(w, 'gone', signinAt(XERO))
    expect((await prep(w, 'onemore')).ok).toBe(true)
    expect(await listedIds(w)).toEqual(['mcp:gone', 'mcp:onemore'])
  })

  it('20 others, unfinished ones at open servers among them: still the cap message, and nothing is removed', async () => {
    const w = world()
    await prep(w, 'signin', signinAt('https://mcp.example.com/mcp'))
    await prep(w, 'key', keyAt('https://mcp.example.com/mcp'))
    await fill(w)
    const before = await listedIds(w)
    expect(await prep(w, 'onemore')).toMatchObject(CAP)
    expect(await listedIds(w)).toEqual(before)
    // What it wrote is given up: no live record, nothing held, and the slug is free.
    expect(w.raw('mcp:onemore')).toMatchObject({ removed: true, reason: 'abandoned' })
  })
})

describe('one that connected, or waits for nothing, is never taken', () => {
  const KEPT: [string, ConnectionBindingInput, Partial<ConnectionRecord>][] = [
    ['signed in once, disconnected since', signinAt(XERO), { signedInAtMs: 1 }],
    ['read once', signinAt(XERO), { lastReadAtMs: 1 }],
    ['held a key once: its tools are still there', keyAt(INTERCOM_SSE), { tools: [tool] }],
    ['not waiting for a sign-in or key, so listed', binding(XERO), {}],
    ['live', signinAt(XERO), { state: 'live', signedInAtMs: 1, token: envelope }],
  ]
  it.each(KEPT)('%s', async (_name, b, fields) => {
    const w = world()
    expect((await prep(w, 'gone', b)).ok).toBe(true)
    change(w, 'gone', fields)
    await fill(w)
    const before = record(w, 'gone')
    expect(await prep(w, 'onemore')).toMatchObject(CAP)
    expect(record(w, 'gone')).toEqual(before)
    expect(await listedIds(w)).toContain('mcp:gone')
    // Asked directly at its own generation, its object refuses too.
    expect(await w.core('mcp:gone').connectionOp('mcp:gone', EVICT_CLOSED, { generation: before.generation })).toEqual({ ok: true, value: { removedAt: null } })
    expect(record(w, 'gone')).toEqual(before)
  })
})

describe('a change between the read and the removal', () => {
  /** Runs `land` once, just before the object of `gone` is asked to remove it. */
  async function landingBeforeRemoval(land: (w: ConnWorld) => Promise<void> | void): Promise<ConnWorld> {
    const w = world()
    await prep(w, 'gone', signinAt(XERO))
    await fill(w)
    let landed = 0
    w.around = async (accountId, method, call) => {
      if (accountId === 'mcp:gone' && method === 'connectionOp' && landed++ === 0) await land(w)
      return call()
    }
    expect(await prep(w, 'onemore')).toMatchObject(CAP)
    expect(landed).toBe(1)
    expect(await listedIds(w)).toContain('mcp:gone')
    return w
  }

  it('it connected: kept, with its login', async () => {
    const w = await landingBeforeRemoval(w => change(w, 'gone', { generation: 2, state: 'live', signedInAtMs: w.clock.ms, token: envelope }))
    expect(record(w, 'gone')).toMatchObject({ removed: false, generation: 2, state: 'live', token: envelope })
  })

  it('it moved to another generation, still unfinished: kept', async () => {
    const w = await landingBeforeRemoval(w => change(w, 'gone', { generation: 2 }))
    expect(record(w, 'gone')).toMatchObject({ removed: false, generation: 2, state: 'waiting_signin' })
  })
})

it.each(['connectionSummary', 'connectionOp'])('one whose object throws on %s keeps its slot, and the others still make room', async failing => {
  const w = world()
  await prep(w, 'broken', signinAt(XERO))
  await prep(w, 'gone', signinAt(XERO))
  await fill(w)
  w.around = async (accountId, method, call) => {
    if (accountId === 'mcp:broken' && method === failing) throw new Error('object unreachable')
    return call()
  }
  expect((await prep(w, 'onemore')).ok).toBe(true)
  const ids = await listedIds(w)
  expect(ids).toContain('mcp:broken')
  expect(ids).not.toContain('mcp:gone')
  const listed = await listConnections(w.deps(), server, { only: 'mcp:gone' })
  expect(listed).toEqual({ ok: true, value: [] })
})

it('a connect that read a full index before another one made the room goes through too', async () => {
  const w = world()
  await prep(w, 'gone1', signinAt(XERO))
  await prep(w, 'gone2', signinAt(XERO))
  await fill(w)
  let overlapped = false
  w.around = async (_accountId, method, call) => {
    const answer = await call()
    if (method === 'indexList' && !overlapped) {
      overlapped = true
      expect((await prep(w, 'first')).ok).toBe(true)
    }
    return answer
  }
  expect((await prep(w, 'second')).ok).toBe(true)
  expect(await listedIds(w)).toEqual(expect.arrayContaining(['mcp:first', 'mcp:second']))
  expect(await listedIds(w)).toHaveLength(CONNECTION_CAPS.perBrand)
})
