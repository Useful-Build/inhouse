// A built connector's read or write mark: hashed with the definition, the floor at the confirm,
// and the floor again at the call. Ways it can fail, written first:
//  1. the mark is left out of the hash, so a connector that turns a read into a write is the same tool and keeps its confirm;
//  2. an address's hash changes (the mark is only for a built connector's transport);
//  3. a tool its code marks `write` is confirmed `read`, or confirmed read through a different mode name, or by an address's rules;
//  4. a read of a tool whose stored mark isn't `read` runs (a forged mode), whatever the stored mode says.
import type { Tool } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { driftBeforeCall } from './drift'
import { readToolsOf } from './read'
import { preparedRecord, type ConnectionRecord } from './record'
import { confirmed, readList, toolsOf, withList } from './snapshot'
import { binding } from './testing/kit'

const T = 1_800_000_000_000
const connectorRecord = (): ConnectionRecord => ({ ...preparedRecord({ slug: 'orders', input: { transport: 'connector', connector: 'fixture-rest', settings: {} }, memberId: 'mem_test_first_admin', nowMs: T, after: null }), listed: true })
const addressRecord = (): ConnectionRecord => ({ ...preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_test_first_admin', nowMs: T, after: null }), listed: true })
const tool = (name: string, readOnlyHint: boolean): Tool => ({ name, description: `${name} does a thing`, inputSchema: { type: 'object' }, annotations: { readOnlyHint } }) as Tool
const stored = async (r: ConnectionRecord, tools: Tool[], marked: boolean) => withList(r, await readList({ tools, excluded: [], ttlMs: 60_000, era: 'modern' }, marked), { era: 'modern', ttlMs: 60_000 }, T)
const confirmAs = (r: ConnectionRecord, name: string, mode: 'read' | 'write' | 'off') =>
  confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode }] }, null)

describe('the mark is hashed on a built connector, and only there', () => {
  it('the same tool marked read and marked write has two hashes; an address\'s tool has one whatever its hint', async () => {
    const [asRead] = await readList({ tools: [tool('a', true)], excluded: [], ttlMs: 0, era: 'modern' }, true)
    const [asWrite] = await readList({ tools: [tool('a', false)], excluded: [], ttlMs: 0, era: 'modern' }, true)
    expect(asRead!.defHash).not.toBe(asWrite!.defHash)
    // The control: the same mark is the same hash.
    expect((await readList({ tools: [tool('a', true)], excluded: [], ttlMs: 0, era: 'modern' }, true))[0]!.defHash).toBe(asRead!.defHash)
    // An address's hash is the definition alone: its server-set hint (a hint only) isn't part of it, as before.
    const [x] = await readList({ tools: [tool('a', true)], excluded: [], ttlMs: 0, era: 'modern' })
    const [y] = await readList({ tools: [tool('a', false)], excluded: [], ttlMs: 0, era: 'modern' })
    expect(x!.defHash).toBe(y!.defHash)
    expect(x!.defHash).not.toBe(asRead!.defHash)
  })

  it('a read whose mark turns write steps down to Ask each time: never run as a read, never hidden; other modes keep theirs', async () => {
    const r1 = await stored(connectorRecord(), [tool('a', true), tool('b', false)], true)
    const c = confirmed(r1, { generation: r1.generation, ifRev: r1.policyRev, tools: [{ name: 'a', defHash: r1.tools[0]!.defHash, mode: 'read' }, { name: 'b', defHash: r1.tools[1]!.defHash, mode: 'write' }] }, null)
    expect(c.ok).toBe(true)
    if (!c.ok) return
    const flipped = await stored(c.record, [tool('a', false), tool('b', true)], true)
    expect(flipped.tools[0]).toMatchObject({ hidden: null, mode: 'ask', readOnlyHint: false, confirmedHash: flipped.tools[0]!.defHash })
    // A write marked read now keeps On: the mark is a floor for reads, and an Admin's write stays their word.
    expect(flipped.tools[1]).toMatchObject({ hidden: null, mode: 'write', readOnlyHint: true, confirmedHash: flipped.tools[1]!.defHash })
    expect(flipped.policyRev).toBe(c.record.policyRev + 1)
    expect(driftBeforeCall({ record: flipped, request: { kind: 'read', tool: 'a', args: {} }, fence: { generation: flipped.generation, policyRev: flipped.policyRev, state: flipped.state }, nowMs: T })).toBe('unknown_tool')
    expect(readToolsOf(flipped).tools).toEqual([])
  })
})

describe('the floor at the confirm', () => {
  it('a tool not marked read can be confirmed write or off, never read; a read mark can be confirmed any mode', async () => {
    const r = await stored(connectorRecord(), [tool('w', false), tool('r', true)], true)
    expect(confirmAs(r, 'w', 'read')).toEqual({ ok: false, code: 'invalid_args', detail: 'mark' })
    expect(confirmAs(r, 'w', 'write').ok).toBe(true)
    expect(confirmAs(r, 'w', 'off').ok).toBe(true)
    for (const mode of ['read', 'write', 'off'] as const) expect(confirmAs(r, 'r', mode).ok, mode).toBe(true)
    // One refused tool in a batch refuses the whole confirm: nothing is half applied.
    const batch = confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'r', defHash: r.tools[1]!.defHash, mode: 'read' }, { name: 'w', defHash: r.tools[0]!.defHash, mode: 'read' }] }, null)
    expect(batch).toEqual({ ok: false, code: 'invalid_args', detail: 'mark' })
  })

  it('a tool a built connector adds after connect keeps its read mark (our own code\'s word); an address\'s added tool does not', async () => {
    const later = async (r0: ConnectionRecord, marked: boolean) => {
      const c = confirmAs(await stored(r0, [tool('a', true)], marked), 'a', 'read')
      if (!c.ok) throw new Error(c.detail)
      return stored(c.record, [tool('a', true), tool('more', true)], marked)
    }
    const viaConnector = await later(connectorRecord(), true)
    expect(viaConnector.tools.find(t => t.name === 'more')).toMatchObject({ mode: 'ask', added: true })
    expect(confirmAs(viaConnector, 'more', 'read').ok).toBe(true)
    const viaAddress = await later(addressRecord(), false)
    const classIn = (r: ConnectionRecord) => toolsOf(r, null).tools.find(t => t.name === 'more')!.class
    expect([classIn(viaConnector), classIn(viaAddress)]).toEqual(['read', 'write'])
    const allowed = confirmAs(viaAddress, 'more', 'read')
    expect(allowed.ok && classIn(allowed.record)).toBe('read')
  })

  it('an address\'s tool is held to its class too: one hinted as a write is never confirmed read, one hinted read is', async () => {
    const r = await stored(addressRecord(), [tool('w', false), tool('r', true)], false)
    expect(confirmAs(r, 'w', 'read')).toEqual({ ok: false, code: 'invalid_args', detail: 'class' })
    expect(confirmAs(r, 'w', 'write').ok).toBe(true)
    expect(confirmAs(r, 'r', 'read').ok).toBe(true)
  })
})

describe('the floor at the call', () => {
  const confirmedRecord = async (hint: boolean) => {
    const r = await stored(connectorRecord(), [tool('t', hint)], true)
    const t = r.tools[0]!
    // A record holding a `read` mode for a tool whose mark isn't read (forged past the confirm): the call refuses it.
    return { ...r, generation: 2, tools: [{ ...t, mode: 'read' as const, confirmedHash: t.defHash, confirmedGen: 2 }], list: { fetchedAtMs: T, ttlMs: 300_000, complete: true } }
  }
  const before = (r: ConnectionRecord) => driftBeforeCall({ record: r, request: { kind: 'read', tool: 't', args: {} }, fence: { generation: r.generation, policyRev: r.policyRev, state: r.state }, nowMs: T })

  it('a read of a tool the code marks write never runs, whatever the stored mode; a read mark does', async () => {
    expect(before(await confirmedRecord(false))).toBe('write_refused')
    expect(before(await confirmedRecord(true))).toBeNull()
  })

  it('an address\'s read is not held to a mark (it has none)', async () => {
    const r = await stored(addressRecord(), [tool('t', false)], false)
    const t = r.tools[0]!
    const rec = { ...r, generation: 2, tools: [{ ...t, mode: 'read' as const, confirmedHash: t.defHash, confirmedGen: 2 }], list: { fetchedAtMs: T, ttlMs: 300_000, complete: true } }
    expect(before(rec)).toBeNull()
  })
})

describe('a built connector\'s confirmed read is listed for chat (M4-P2; M4-T listed addresses only)', () => {
  const live = async () => {
    const r = await stored(connectorRecord(), [tool('r', true), tool('w', false)], true)
    const c = confirmAs(r, 'r', 'read')
    if (!c.ok) throw new Error(c.detail)
    return { ...c.record, state: 'live' as const }
  }

  it('the confirmed read of a live connector is listed with its stored text; the write and the unconfirmed are not', async () => {
    const r = await live()
    expect(readToolsOf(r).tools.map(t => [t.hubName, t.description])).toEqual([['orders_r', 'r does a thing']])
  })

  it('and it is off, as for an address, while paused, unlisted or not live, and when the record holds no connector id', async () => {
    const r = await live()
    for (const off of [{ paused: true }, { listed: false }, { state: 'needs_key' }, { binding: { ...r.binding, connector: null } }]) {
      expect(readToolsOf({ ...r, ...off } as unknown as ConnectionRecord).tools, JSON.stringify(off)).toEqual([])
    }
    expect(readToolsOf({ ...r, state: 'unavailable' }).tools).toHaveLength(1)
  })
})
