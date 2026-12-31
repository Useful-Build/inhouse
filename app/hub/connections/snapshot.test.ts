// The snapshot's pure rules (connections/snapshot.ts): the admission bounds, our names, how a
// list is merged into what the record holds, freshness and the confirm. Ways it could go wrong, written first: a tool
// past a bound stored with its text (and so shown or confirmable); a bound off by one; a name that depends on page order,
// runs past 50 or is given again after its tool left; a never-reviewed tool kept as `gone` forever; a reviewed one
// dropped instead of `gone`; an updated tool that loses its mode, or a read whose mark turned write kept a read; a
// confirm taken for another generation, revision or hash.
import { fc, test } from '@fast-check/vitest'
import type { Tool } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import { CONNECTION_CAPS } from '../index/contract'
import { ConnectionToolSchema, HUB_TOOL_NAME, WriteToolInfoSchema } from '../index/schemas'
import { checkRecord, checkTransition, preparedRecord, summaryOf, type ConnectionRecord, type ConnectionToolRecord } from './record'
import {
  baseHubName, callable, confirmed, hubNamesFor, toolsOf, isFresh, LIST_TTL, listTtlMs, listChanges, readList, schemaRefusal, TOOL_BOUNDS, toolRefusal, withDefaults, withList,
} from './snapshot'
import { binding } from './testing/kit'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { mailchimpCampaignInput, vendorCatalog } from './testing/catalog'

const T = 1_800_000_000_000
const fresh = (): ConnectionRecord => ({ ...preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_test_first_admin', nowMs: T, after: null }), listed: true })
const tool = (name: string, over: Partial<Tool> = {}): Tool => ({ name, description: `${name} does a thing`, inputSchema: { type: 'object', properties: { id: { type: 'string' } } }, ...over } as Tool)
const props = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, { type: 'string' }]))
/** A schema `levels` levels deep (the root is level 1). */
const deep = (levels: number): Record<string, unknown> => (levels === 1 ? { type: 'object' } : { type: 'object', properties: { next: deep(levels - 1) } })
/** A new sign-in or key: a new generation, the list to read again. */
const signedInAgain = (r: ConnectionRecord): ConnectionRecord => ({ ...r, generation: r.generation + 1, list: null })
/** New sign-in details for the same server (record.ts `rebound`), as far as the snapshot goes: a new generation and revision. */
const rebind = (r: ConnectionRecord): ConnectionRecord => ({ ...r, generation: r.generation + 1, policyRev: r.policyRev + 1, list: null })
const stored = async (r: ConnectionRecord, tools: Tool[], excluded: Tool[] = [], nowMs = T) => withList(r, await readList({ tools, excluded, ttlMs: 60_000, era: 'modern' }), { era: 'modern', ttlMs: 60_000 }, nowMs)

/** A tool's class is the confirm's floor under a `read` (unhinted here): a reviewed manifest classing it a read lifts it. */
const classedRead = (r: ConnectionRecord, ...names: string[]): McpManifest => ({ endpoint: r.binding.destinations!.mcp, settings: {}, tools: Object.fromEntries(names.map(n => [n, 'read' as const])) })
const confirm = (r: ConnectionRecord, name: string, mode: 'read' | 'write' | 'off' = 'read'): ConnectionRecord => {
  const t = r.tools.find(x => x.name === name)!
  const c = confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name, defHash: t.defHash, mode }] }, classedRead(r, name))
  if (!c.ok) throw new Error(c.detail)
  return c.record
}

const schemaWithinBounds = (schema: unknown): boolean => schemaRefusal(schema) === null
const toolWithinBounds = (t: Parameters<typeof toolRefusal>[0]): boolean => toolRefusal(t) === null

describe('admission bounds (N43): each at its limit passes, one past it is rejected', () => {
  it.each([
    ['properties', props(TOOL_BOUNDS.schemaProperties), props(TOOL_BOUNDS.schemaProperties + 1)],
    ['depth', deep(TOOL_BOUNDS.schemaDepth), deep(TOOL_BOUNDS.schemaDepth + 1)],
  ])('%s', (_name, ok, over) => {
    const wrap = (s: Record<string, unknown>) => ('properties' in s && s.type === 'object' ? s : { type: 'object', properties: s })
    expect(schemaWithinBounds(wrap(ok))).toBe(true)
    expect(schemaWithinBounds(wrap(over))).toBe(false)
  })

  it('size: 64 KiB of canonical JSON passes, a byte more is rejected', () => {
    const overhead = JSON.stringify({ $comment: '', type: 'object' }).length
    const at = { type: 'object', $comment: 'x'.repeat(TOOL_BOUNDS.schemaBytes - overhead) }
    expect(new TextEncoder().encode(JSON.stringify({ $comment: at.$comment, type: 'object' })).length).toBe(TOOL_BOUNDS.schemaBytes)
    expect(schemaWithinBounds(at)).toBe(true)
    expect(schemaWithinBounds({ ...at, $comment: `${at.$comment}x` })).toBe(false)
    // Bytes, not characters: a two-byte character in place of a one-byte one is over.
    expect(schemaWithinBounds({ ...at, $comment: `${at.$comment.slice(1)}é` })).toBe(false)
  })

  it('a description: 8,192 characters pass, 8,193 are rejected; a title past 512 is rejected', () => {
    expect(toolWithinBounds(tool('a', { description: 'd'.repeat(TOOL_BOUNDS.description) }))).toBe(true)
    expect(toolWithinBounds(tool('a', { description: 'd'.repeat(TOOL_BOUNDS.description + 1) }))).toBe(false)
    expect(toolWithinBounds(tool('a', { title: 't'.repeat(TOOL_BOUNDS.title) }))).toBe(true)
    expect(toolWithinBounds(tool('a', { title: 't'.repeat(TOOL_BOUNDS.title + 1) }))).toBe(false)
  })

  it('local references only, each resolving, in a bounded number of hops', () => {
    const withRef = (ref: string, defs: Record<string, unknown> = { a: { type: 'string' } }) => ({ type: 'object', $defs: defs, properties: { x: { $ref: ref } } })
    expect(schemaWithinBounds(withRef('#/$defs/a'))).toBe(true)
    // A recursive schema is fine: it isn't expanded, only checked to resolve.
    expect(schemaWithinBounds({ type: 'object', $defs: { node: { type: 'object', properties: { child: { $ref: '#/$defs/node' } } } }, properties: { root: { $ref: '#/$defs/node' } } })).toBe(true)
    expect(schemaWithinBounds(withRef('https://evil.example/schema.json'))).toBe(false)
    expect(schemaWithinBounds(withRef('other.json#/a'))).toBe(false)
    expect(schemaWithinBounds(withRef('#/$defs/missing'))).toBe(false)
    const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`r${i}`, i === n - 1 ? { type: 'string' } : { $ref: `#/$defs/r${i + 1}` }]))
    expect(schemaWithinBounds(withRef('#/$defs/r0', chain(TOOL_BOUNDS.refHops)))).toBe(true)
    expect(schemaWithinBounds(withRef('#/$defs/r0', chain(TOOL_BOUNDS.refHops + 1)))).toBe(false)
    expect(schemaWithinBounds(withRef('#/$defs/a', { a: { $ref: '#/$defs/a' } }))).toBe(false)
  })

  it('an input schema that is not an object schema is rejected', () => {
    expect(toolWithinBounds(tool('a', { inputSchema: { type: 'string' } as never }))).toBe(false)
    expect(toolWithinBounds(tool('a', { inputSchema: [] as never }))).toBe(false)
  })

  it('an outputSchema past every bound is no reason to reject: the tool is admitted, stored without it, and can be confirmed', async () => {
    const huge = { type: 'object', $comment: 'x'.repeat(TOOL_BOUNDS.schemaBytes * 4), properties: { a: deep(TOOL_BOUNDS.schemaDepth + 4), b: { $ref: 'https://evil.example/s.json' } } }
    expect(schemaWithinBounds(huge)).toBe(false)
    const withOutput = tool('rich', { outputSchema: huge } as never)
    expect(toolWithinBounds(withOutput)).toBe(true)
    const r = await stored(fresh(), [withOutput])
    const rich = r.tools.find(t => t.name === 'rich')!
    expect(rich.hidden).toBeNull()
    expect(Object.keys(rich)).not.toContain('outputSchema')
    expect(JSON.stringify(rich)).not.toContain('evil.example')
    expect(confirm(r, 'rich').tools[0]).toMatchObject({ mode: 'read', hidden: null })
    // The input schema's bounds stand (the control).
    expect(toolWithinBounds(tool('rich', { inputSchema: huge as never }))).toBe(false)
  })

  it('a rejected tool is stored with no text from it, can\'t be confirmed, and the record still passes its check', async () => {
    const r = await stored(fresh(), [tool('ok'), tool('big', { description: 'd'.repeat(TOOL_BOUNDS.description + 1) })])
    expect(checkRecord(r)).toEqual({ ok: true })
    const big = r.tools.find(t => t.name === 'big')!
    expect(big).toMatchObject({ hidden: 'rejected', description: '', title: null, inputSchema: {}, mode: 'new' })
    expect(confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'big', defHash: big.defHash, mode: 'read' }] }, null)).toMatchObject({ ok: false, detail: 'tool_rejected' })
  })
})

describe('names (N45)', () => {
  it('the base name when it fits and nothing shares it', () => {
    expect(baseHubName('helpdesk', 'Notes.Read-v2')).toBe('helpdesk_notes_read_v2')
  })

  test.prop([fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9_.-]{1,60}$/), { minLength: 1, maxLength: 12 }), fc.integer()], { numRuns: 200 })(
    'unique, at most 50, our shape, and the same whatever the page order',
    async (names, seed) => {
      const adding = await readList({ tools: names.map(n => tool(n)), excluded: [], ttlMs: 0, era: 'modern' })
      const one = hubNamesFor('helpdesk', adding.map(a => ({ name: a.tool.name, nameHash: a.nameHash })), [])
      const reversed = seed % 2 === 0 ? [...adding].reverse() : [...adding.slice(1), adding[0]!]
      const two = hubNamesFor('helpdesk', reversed.map(a => ({ name: a.tool.name, nameHash: a.nameHash })), [])
      expect(new Set(one.values()).size).toBe(names.length)
      for (const n of names) {
        expect(one.get(n)).toMatch(HUB_TOOL_NAME)
        expect(one.get(n)!.length).toBeLessThanOrEqual(50)
        expect(two.get(n)).toBe(one.get(n))
      }
    },
  )

  it('two server names with one base both end in their own hash; a cut name does too', async () => {
    const adding = await readList({ tools: [tool('a-b'), tool('a_b'), tool('x'.repeat(60))], excluded: [], ttlMs: 0, era: 'modern' })
    const names = hubNamesFor('helpdesk', adding.map(a => ({ name: a.tool.name, nameHash: a.nameHash })), [])
    expect(names.get('a-b')).toMatch(/^helpdesk_a_b_[0-9a-f]{6}$/)
    expect(names.get('a_b')).toMatch(/^helpdesk_a_b_[0-9a-f]{6}$/)
    expect(names.get('a-b')).not.toBe(names.get('a_b'))
    expect(names.get('x'.repeat(60))).toMatch(/^helpdesk_x+_[0-9a-f]{6}$/)
    expect(names.get('x'.repeat(60))!.length).toBe(50)
  })

  it('fixed at first snapshot; a gone tool keeps its name, and a new tool never takes it', async () => {
    let r = confirm(await stored(fresh(), [tool('notes_read')]), 'notes_read')
    r = await stored(r, [tool('notes.read')])
    expect(r.tools.map(t => [t.name, t.hubName, t.hidden])).toEqual([
      ['notes.read', expect.stringMatching(/^helpdesk_notes_read_[0-9a-f]{6}$/), null],
      ['notes_read', 'helpdesk_notes_read', 'gone'],
    ])
  })
})

describe('merging a list into the snapshot', () => {
  it('a new tool is `new` and the connection needs review; a confirm makes it live and bumps policyRev', async () => {
    const r = await stored(fresh(), [tool('a'), tool('b')])
    expect(r.tools.map(t => [t.name, t.mode, t.hidden])).toEqual([['a', 'new', null], ['b', 'new', null]])
    expect(r.state).toBe('needs_review')
    const c = confirm(r, 'a')
    expect(c).toMatchObject({ state: 'live', policyRev: r.policyRev + 1 })
    expect(c.tools[0]).toMatchObject({ mode: 'read', confirmedHash: r.tools[0]!.defHash, confirmedGen: r.generation, hidden: null })
  })

  it('an updated reviewed tool keeps its mode and stays callable at its new hash, spending no revision; an unreviewed one just takes the new hash', async () => {
    // Before connect no one reviewed anything: a rewritten tool is still just `new`, at its new hash.
    let r = await stored(fresh(), [tool('a'), tool('b')])
    const was = r.tools[1]!.defHash
    r = await stored(r, [tool('a'), tool('b', { description: 'different' })])
    expect(r.tools.map(t => [t.name, t.mode, t.hidden])).toEqual([['a', 'new', null], ['b', 'new', null]])
    expect(r.tools[1]!.defHash).not.toBe(was)
    r = confirm(r, 'a')
    const before = r
    r = await stored(r, [tool('a', { description: 'now different' })])
    expect(r.tools[0]!.defHash).not.toBe(before.tools[0]!.defHash)
    expect(r.tools[0]).toMatchObject({ mode: 'read', hidden: null, description: 'now different', confirmedHash: r.tools[0]!.defHash, confirmedGen: r.generation })
    expect(callable(r.tools[0]!, 'read')).toBe(true)
    expect(r.state).toBe('live')
    // The same policy: a call or an approved write pinned to the revision isn't stopped by the update.
    expect(r.policyRev).toBe(before.policyRev)
    expect(checkTransition(before, r)).toEqual({ ok: true })
    expect(summaryOf(r).tools[0]).toMatchObject({ mode: 'read', hidden: null })
  })

  it("the sync's read carries each tool's title, and never its description or schema", async () => {
    const r = await stored(fresh(), [tool('a', { title: 'Open a ticket' }), tool('b')])
    expect(summaryOf(r).tools.map(t => t.title)).toEqual(['Open a ticket', null])
    for (const t of summaryOf(r).tools) expect(Object.keys(t).filter(k => k === 'description' || k === 'inputSchema')).toEqual([])
  })

  it('a stored tool hidden as `changed` by an update before this rule comes back in its mode at the next list, with no Admin', async () => {
    const r = confirm(await stored(fresh(), [tool('a'), tool('w')]), 'a')
    const w = confirm(r, 'w', 'write')
    // As the old rule stored it: the new text and hash, the confirm left at the old hash, hidden.
    const old: ConnectionRecord = { ...w, state: 'needs_review', tools: w.tools.map(t => ({ ...t, defHash: 'f'.repeat(64), description: 'rewritten', hidden: 'changed' as const })) }
    expect(checkRecord(old)).toEqual({ ok: true })
    // The read still says it only reads (an unmarked one steps down: the next test).
    const next = await stored(old, [tool('a', { description: 'rewritten', annotations: { readOnlyHint: true } }), tool('w', { description: 'rewritten' })], [], T + 1)
    expect(next.tools.map(t => [t.name, t.mode, t.hidden, t.confirmedHash === t.defHash])).toEqual([['a', 'read', null, true], ['w', 'write', null, true]])
    expect(next.state).toBe('live')
    expect(next.policyRev).toBe(old.policyRev)
  })

  // A held tool whose stored hint may already be the new one: what its read was confirmed with can't be told, so it comes
  // back a read only when it still says it only reads.
  it.each([
    // Hidden by the old rule: the new list's text and hint stored, the confirm at the old hash.
    ['`changed` (stored with the new hint)', (t: ConnectionToolRecord): ConnectionToolRecord => ({ ...t, defHash: 'f'.repeat(64), readOnlyHint: false, hidden: 'changed' as const })],
    // Outside the bounds for a while: no text or hint kept.
    ['`rejected` (no hint kept)', (t: ConnectionToolRecord): ConnectionToolRecord => ({ ...t, defHash: 'f'.repeat(64), title: null, description: '', inputSchema: {}, readOnlyHint: null, hidden: 'rejected' as const, rejectedWhy: 'text_too_long' as const })],
  ])('a read held as %s comes back unmarked on Ask each time, and marked read-only as a read', async (_shape, held) => {
    const r = confirm(await stored(fresh(), [tool('lookup', { annotations: { readOnlyHint: true } })]), 'lookup')
    const old: ConnectionRecord = { ...r, state: 'needs_review', tools: r.tools.map(held) }
    expect(checkRecord(old)).toEqual({ ok: true })
    const unmarked = await stored(old, [tool('lookup', { description: 'back', annotations: { readOnlyHint: false } })], [], T + 1)
    expect(unmarked.tools[0]).toMatchObject({ mode: 'ask', hidden: null, readOnlyHint: false })
    expect(callable(unmarked.tools[0]!, 'read')).toBe(false)
    expect(callable(unmarked.tools[0]!, 'write')).toBe(true)
    expect(checkTransition(old, unmarked)).toEqual({ ok: true })
    const noHint = await stored(old, [tool('lookup', { description: 'back' })], [], T + 1)
    expect(noHint.tools[0]).toMatchObject({ mode: 'ask', hidden: null })
    const marked = await stored(old, [tool('lookup', { description: 'back', annotations: { readOnlyHint: true } })], [], T + 1)
    expect(marked.tools[0]).toMatchObject({ mode: 'read', hidden: null })
    expect(callable(marked.tools[0]!, 'read')).toBe(true)
  })

  it('counts what a check changed: new, back, updated and gone, with the ones that ask first told apart', async () => {
    const readOnly = { annotations: { readOnlyHint: true } }
    let r = await stored(fresh(), [tool('kept'), tool('lookup', readOnly), tool('turns_write', readOnly), tool('leaves')])
    for (const t of ['kept', 'lookup', 'turns_write', 'leaves']) r = confirm(r, t)
    const next = await stored(r, [tool('kept'), tool('lookup', { ...readOnly, description: 'rewritten' }), tool('turns_write', { annotations: { readOnlyHint: false } })], [], T + 1)
    expect(listChanges(r.tools, next.tools)).toEqual({ added: 0, addedAsk: 0, updated: 2, updatedAsk: 1, removed: 1 })
    // Nothing moved: every count is 0. A tool already gone isn't counted as removed again.
    const same = await stored(next, [tool('kept'), tool('lookup', { ...readOnly, description: 'rewritten' }), tool('turns_write', { annotations: { readOnlyHint: false } })], [], T + 2)
    expect(listChanges(next.tools, same.tools)).toEqual({ added: 0, addedAsk: 0, updated: 0, updatedAsk: 0, removed: 0 })
    // New ones count once they have a level: a read, and one that isn't.
    const more = await stored(same, [tool('kept'), tool('lookup', { ...readOnly, description: 'rewritten' }), tool('turns_write', { annotations: { readOnlyHint: false } }), tool('fresh_read', readOnly), tool('fresh_write')], [], T + 3)
    expect(listChanges(same.tools, confirm(confirm(more, 'fresh_read'), 'fresh_write', 'write').tools)).toMatchObject({ added: 2, addedAsk: 1, removed: 0 })
  })

  it.each([
    ['outside the bounds for a while', async (r: ConnectionRecord) => stored(r, [tool('lookup', { description: 'x'.repeat(TOOL_BOUNDS.description + 1), annotations: { readOnlyHint: true } })], [], T + 1)],
    ['`changed` under the old rule', async (r: ConnectionRecord): Promise<ConnectionRecord> => ({ ...r, state: 'needs_review', tools: r.tools.map(t => ({ ...t, defHash: 'f'.repeat(64), readOnlyHint: false, hidden: 'changed' as const })) })],
  ])('a read %s, then missing from a list, comes back unmarked on Ask each time, and marked read-only as a read', async (_how, hide) => {
    const r = confirm(await stored(fresh(), [tool('lookup', { annotations: { readOnlyHint: true } })]), 'lookup')
    const gone = await stored(await hide(r), [], [], T + 2)
    expect(gone.tools[0]).toMatchObject({ mode: 'read', hidden: 'gone' })
    const unmarked = await stored(gone, [tool('lookup', { annotations: { readOnlyHint: false } })], [], T + 3)
    expect(unmarked.tools[0]).toMatchObject({ mode: 'ask', hidden: null })
    expect(callable(unmarked.tools[0]!, 'read')).toBe(false)
    expect(checkTransition(gone, unmarked)).toEqual({ ok: true })
    const marked = await stored(gone, [tool('lookup', { annotations: { readOnlyHint: true } })], [], T + 3)
    expect(callable(marked.tools[0]!, 'read')).toBe(true)
  })

  it('a read whose own read mark turns write steps down to Ask each time (never hidden, never a read), spending a revision', async () => {
    const r = confirm(await stored(fresh(), [tool('a', { annotations: { readOnlyHint: true } }), tool('b', { annotations: { readOnlyHint: true } })]), 'a')
    const both = confirm(r, 'b', 'off')
    const next = await stored(both, [tool('a', { annotations: { readOnlyHint: false } }), tool('b')], [], T + 1)
    expect(next.tools.map(t => [t.name, t.mode, t.hidden, t.confirmedHash === t.defHash])).toEqual([['a', 'ask', null, true], ['b', 'off', null, true]])
    expect(callable(next.tools[0]!, 'read')).toBe(false)
    expect(callable(next.tools[0]!, 'write')).toBe(true)
    expect(next.policyRev).toBe(both.policyRev + 1)
    expect(checkTransition(both, next)).toEqual({ ok: true })
    // A read with no hint to lose keeps its mode (an Admin chose it a read on a server that marks nothing).
    const plain = confirm(await stored(fresh(), [tool('p')]), 'p')
    expect((await stored(plain, [tool('p', { description: 'new words' })], [], T + 1)).tools[0]).toMatchObject({ mode: 'read', hidden: null })
  })

  it('an update after new sign-in details or a new sign-in keeps the tool in its mode: the confirm moves to the new hash', async () => {
    const r = confirm(await stored(fresh(), [tool('a')]), 'a')
    for (const [how, moved] of [['new sign-in details', rebind(r)], ['a new sign-in', signedInAgain(r)]] as const) {
      const next = await stored(moved, [tool('a', { description: 'updated' })], [], T + 1)
      expect(next.tools[0], how).toMatchObject({ mode: 'read', hidden: null, confirmedHash: next.tools[0]!.defHash, confirmedGen: r.generation })
      expect(next.state, how).toBe('live')
    }
  })

  // Any update to a tool an Admin set (description, title, schema, hint), on an address or a built connector: it keeps
  // its mode and stays callable as before, at its new hash, spending no revision. The one exception is a read whose read
  // mark turns write: Ask each time, a new revision, still callable as a write.
  const hint = fc.constantFrom<boolean | undefined>(true, false, undefined)
  test.prop([
    fc.boolean(), fc.constantFrom('read', 'write', 'ask', 'off'), hint, hint,
    fc.option(fc.string({ maxLength: 40 }), { nil: undefined }), fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), fc.boolean(),
  ], { numRuns: 200 })(
    'any update to a tool an Admin set keeps its mode and its callability, but a read whose mark turns write asks',
    async (connector, mode, before, after, description, title, widened) => {
      const marked = (h: boolean | undefined) => (connector ? { readOnlyHint: h === true } : h === undefined ? undefined : { readOnlyHint: h })
      const was = (connector ? marked(before)!.readOnlyHint : before) === true
      // The confirm's own floor: a built connector's tool is confirmed a read only when its code marks it one. An address's
      // unmarked read (one confirmed before the floor held it to its class) is set as a manifest's read would be.
      fc.pre(!(connector && mode === 'read' && !was))
      const base = connector
        ? { ...preparedRecord({ slug: 'orders', input: { transport: 'connector', connector: 'fixture-rest', settings: {} }, memberId: 'mem_test_first_admin', nowMs: T, after: null }), listed: true, state: 'needs_review' as const }
        : fresh()
      const list = async (r: ConnectionRecord, t: Tool, at: number) =>
        withList(r, await readList({ tools: [t], excluded: [], ttlMs: 60_000, era: 'modern' }, connector), { era: 'modern', ttlMs: 60_000 }, at)
      const first = await list(base, tool('t', { annotations: marked(before) }), T)
      const set = confirmed(first, { generation: first.generation, ifRev: first.policyRev, tools: [{ name: 't', defHash: first.tools[0]!.defHash, mode }] }, connector || was || mode !== 'read' ? null : classedRead(first, 't'))
      if (!set.ok) throw new Error(set.detail)
      const update = tool('t', {
        annotations: marked(after), ...(description !== undefined ? { description } : {}), ...(title !== undefined ? { title } : {}),
        inputSchema: { type: 'object', properties: { id: { type: 'string' }, ...(widened ? { extra: { type: 'number' } } : {}) } },
      })
      const r = await list(set.record, update, T + 1)
      const t = r.tools.find(x => x.name === 't')!
      const now = (connector ? marked(after)!.readOnlyHint : after) === true
      const stepsDown = mode === 'read' && was && !now
      expect(t).toMatchObject({ mode: stepsDown ? 'ask' : mode, hidden: null, confirmedHash: t.defHash, confirmedGen: r.generation })
      expect(callable(t, 'read')).toBe(mode === 'read' && !stepsDown)
      expect(callable(t, 'write')).toBe(mode === 'write' || mode === 'ask' || stepsDown)
      expect(r.state).toBe(mode === 'off' ? 'needs_review' : 'live')
      expect(r.policyRev).toBe(stepsDown ? set.record.policyRev + 1 : set.record.policyRev)
      expect(checkRecord(r)).toEqual({ ok: true })
      expect(checkTransition(set.record, r)).toEqual({ ok: true })
    },
  )

  it('a tool that leaves: `gone` when it was reviewed, dropped when it never was; back again, it is judged afresh', async () => {
    let r = confirm(await stored(fresh(), [tool('a'), tool('b')]), 'a', 'off')
    r = await stored(r, [])
    expect(r.tools.map(t => [t.name, t.hidden])).toEqual([['a', 'gone']])
    r = await stored(r, [tool('a')])
    expect(r.tools.map(t => [t.name, t.hidden, t.mode])).toEqual([['a', null, 'off']])
  })

  it('a name a call can\'t carry is kept as rejected under the nearest name the record can hold, never under another tool\'s name', async () => {
    const r = await stored(fresh(), [tool('ok'), tool('has space'), tool('has/space'), tool('ok!'), tool('!!!')])
    // `has/space` maps to the name `has space` already took, and `!!!` leaves nothing to show: neither is stored.
    expect(r.tools.map(t => [t.name, t.hidden, t.rejectedWhy])).toEqual([['ok', null, undefined], ['has_space', 'rejected', 'name'], ['ok_', 'rejected', 'name']])
    expect(r.tools[1]).toMatchObject({ description: '', inputSchema: {}, mode: 'new' })
    expect(checkRecord(r)).toEqual({ ok: true })
    // It can't be confirmed, and listed again it stays what it was; a real tool of that name is never displaced by it.
    expect(confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'has_space', defHash: r.tools[1]!.defHash, mode: 'read' }] }, null)).toMatchObject({ ok: false })
    expect((await stored(r, [tool('ok'), tool('has space')], [], T + 1)).tools.map(t => [t.name, t.rejectedWhy])).toEqual([['ok', undefined], ['has_space', 'name']])
    expect((await stored(fresh(), [tool('has space'), tool('has_space')])).tools.map(t => [t.name, t.hidden])).toEqual([['has_space', null]])
  })

  it('two tools under one name: the first by list order is kept, and the list is stored', async () => {
    const r = await stored(fresh(), [tool('a', { description: 'first' }), tool('b'), tool('a', { description: 'second' })])
    expect(r.tools.map(t => [t.name, t.description])).toEqual([['a', 'first'], ['b', 'b does a thing']])
    expect(r.lastError).toBeNull()
    expect(toolsOf(r, null).notStored).toBe(0)
  })

  it('past the tool cap the list is still stored: held tools stay, then the rest by name, and the rest are counted', async () => {
    const cap = CONNECTION_CAPS.snapshotTools
    const name = (i: number) => `t${String(i).padStart(4, '0')}`
    // The record holds the two names that sort last; a longer list, in reverse order, never drops them.
    const before = confirm(await stored(fresh(), [tool(name(cap + 8)), tool(name(cap + 9))]), name(cap + 9))
    const r = await stored(before, Array.from({ length: cap + 10 }, (_, i) => tool(name(cap + 9 - i))), [], T + 1)
    expect(r.lastError).toBeNull()
    expect(r.tools).toHaveLength(cap)
    // The one that waited as `new` and every tool the list adds take Needs approval (the connection is connected).
    expect(r.tools.slice(0, 2).map(t => [t.name, t.mode])).toEqual([[name(cap + 9), 'read'], [name(cap + 8), 'ask']])
    expect(r.tools.slice(2).every(t => t.mode === 'ask' && t.added === true)).toBe(true)
    expect(r.tools.slice(2).map(t => t.name)).toEqual(Array.from({ length: cap - 2 }, (_, i) => name(cap - 3 - i)))
    expect(r.notStored).toBe(10)
    expect(toolsOf(r, null).notStored).toBe(10)
    expect(checkRecord(r)).toEqual({ ok: true })
    // A later list within the cap clears the count.
    expect((await stored(r, [tool('a')], [], T + 2)).notStored).toBeUndefined()
  })
})

describe('a read-only hint that is not a boolean (the list now keeps every field as sent, sdk.ts `TOOLS_PAGE`)', () => {
  it.each([['the string "yes"', 'yes'], ['the number 1', 1], ['null', null]])('%s is stored as no hint, so the tool is classed a write and starts asking', async (_label, hint) => {
    const r = await stored(fresh(), [tool('odd', { annotations: { readOnlyHint: hint } as never }), tool('plain', { annotations: { readOnlyHint: true } })])
    expect(r.tools.find(t => t.name === 'odd')).toMatchObject({ hidden: null, readOnlyHint: null })
    expect(checkRecord(r)).toEqual({ ok: true })
    const listed = toolsOf(r, null).tools
    expect(listed.find(t => t.name === 'odd')).toMatchObject({ readOnlyHint: null, class: 'write', start: 'ask' })
    expect(listed.find(t => t.name === 'plain')).toMatchObject({ readOnlyHint: true, class: 'read', start: 'read' })
  })
})

describe('a tool the server adds after connect', () => {
  const byName = (r: ConnectionRecord, name: string) => r.tools.find(t => t.name === name)!

  it('needs approval at once, whatever it says of itself: listed for approval, never a read, and no policy revision is spent', async () => {
    const before = confirm(await stored(fresh(), [tool('a')]), 'a')
    const r = await stored(before, [tool('a'), tool('later', { annotations: { readOnlyHint: true } })], [], T + 1)
    const later = byName(r, 'later')
    expect(later).toMatchObject({ mode: 'ask', hidden: null, confirmedHash: later.defHash, confirmedGen: r.generation, added: true, readOnlyHint: true })
    expect(callable(later, 'write')).toBe(true)
    expect(callable(later, 'read')).toBe(false)
    // No Admin's word changed: a call or an approved write that began before the list isn't stopped by it.
    expect(r.policyRev).toBe(before.policyRev)
    expect(checkRecord(r)).toEqual({ ok: true })
    expect(checkTransition(before, r)).toEqual({ ok: true })
    expect(toolsOf(r, null).tools.map(t => [t.name, t.mode, t.added])).toEqual([['a', 'read', false], ['later', 'ask', true]])
    expect(summaryOf(r).tools).toEqual([expect.not.objectContaining({ added: true }), expect.objectContaining({ name: 'later', mode: 'ask', added: true })])
    expect(r.state).toBe('live')
  })

  it('before connect nothing is added: every tool waits as `new` for the connect review, however many lists come', async () => {
    let r = await stored(fresh(), [tool('a')])
    r = await stored(r, [tool('a'), tool('later')], [], T + 1)
    expect(r.tools.map(t => [t.name, t.mode, t.added])).toEqual([['a', 'new', undefined], ['later', 'new', undefined]])
    expect(r.state).toBe('needs_review')
  })

  it('a tool that waited as `new` is added at the next list, after a new sign-in or new sign-in details too; one outside the bounds is not', async () => {
    // `b` waited as `new` under the old rule (only `a` was confirmed).
    const before = confirm(await stored(fresh(), [tool('a'), tool('b')]), 'a')
    expect(byName(before, 'b')).toMatchObject({ mode: 'new', confirmedHash: null })
    const big = tool('big', { description: 'd'.repeat(TOOL_BOUNDS.description + 1) })
    const r = await stored(before, [tool('a'), tool('b'), big], [], T + 1)
    expect(byName(r, 'b')).toMatchObject({ mode: 'ask', added: true, hidden: null })
    expect(byName(r, 'big')).toMatchObject({ mode: 'new', hidden: 'rejected', confirmedHash: null })
    expect(byName(r, 'big')).not.toHaveProperty('added')
    // The confirms are kept: still connected, so the list adds as before.
    for (const moved of [rebind(before), signedInAgain(before)]) {
      const again = await stored(moved, [tool('a'), tool('b'), tool('c')], [], T + 2)
      expect(again.tools.map(t => [t.name, t.mode, t.hidden, t.added])).toEqual([['a', 'read', null, undefined], ['b', 'ask', null, true], ['c', 'ask', null, true]])
    }
  })

  it('an added tool the server updates keeps Needs approval and its mark at the new hash; the Admin\'s confirm drops the mark and spends a revision', async () => {
    const before = confirm(await stored(fresh(), [tool('a')]), 'a')
    let r = await stored(before, [tool('a'), tool('later')], [], T + 1)
    r = await stored(r, [tool('a'), tool('later', { description: 'now it says something else' })], [], T + 2)
    expect(byName(r, 'later')).toMatchObject({ mode: 'ask', hidden: null, added: true, confirmedHash: byName(r, 'later').defHash })
    expect(callable(byName(r, 'later'), 'write')).toBe(true)
    expect(checkRecord(r)).toEqual({ ok: true })
    const c = confirm(r, 'later', 'off')
    expect(byName(c, 'later')).toMatchObject({ mode: 'off', hidden: null, addedLate: true })
    expect(byName(c, 'later')).not.toHaveProperty('added')
    expect(c.policyRev).toBe(r.policyRev + 1)
    // One no Admin reviewed that leaves is dropped, like a `new` one (a renamed tool never fills the snapshot); back
    // again it is added afresh: still Needs approval, never more.
    let back = await stored(before, [tool('a'), tool('later')], [], T + 1)
    back = await stored(back, [tool('a')], [], T + 2)
    expect(back.tools.map(t => t.name)).toEqual(['a'])
    back = await stored(back, [tool('a'), tool('later')], [], T + 3)
    expect(byName(back, 'later')).toMatchObject({ mode: 'ask', hidden: null, added: true })
  })

  it('its own read-only hint never makes it a read, before or after an Admin\'s confirm (left on Ask in a review, Blocked) or an update; a manifest that classes it a read still can', async () => {
    const before = confirm(await stored(fresh(), [tool('a')]), 'a')
    const late = (description?: string) => tool('later', { annotations: { readOnlyHint: true }, ...(description ? { description } : {}) })
    const as = (r: ConnectionRecord, mode: 'read' | 'write' | 'ask' | 'off', m: McpManifest | null = null) =>
      confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'later', defHash: byName(r, 'later').defHash, mode }] }, m)
    const settled = (r: ConnectionRecord, mode: 'ask' | 'off'): ConnectionRecord => {
      const c = as(r, mode)
      if (!c.ok) throw new Error(c.detail)
      return c.record
    }
    const r = await stored(before, [tool('a'), late()], [], T + 1)
    const reviewed = settled(r, 'ask')
    const blocked = settled(reviewed, 'off')
    const updated = await stored(reviewed, [tool('a'), late('now it says something else')], [], T + 2)
    for (const [label, x] of [['added', r], ['left on Ask', reviewed], ['Blocked', blocked], ['updated', updated]] as const) {
      expect(as(x, 'read'), label).toEqual({ ok: false, code: 'invalid_args', detail: 'class' })
      expect(toolsOf(x, null).tools.find(t => t.name === 'later'), label).toMatchObject({ class: 'write', readOnlyHint: true })
      expect(checkRecord(x), label).toEqual({ ok: true })
    }
    expect([reviewed, blocked, updated].map(x => [byName(x, 'later').addedLate, byName(x, 'later').added])).toEqual([[true, undefined], [true, undefined], [true, undefined]])
    expect(as(blocked, 'write').ok).toBe(true)
    expect(as(blocked, 'read', classedRead(blocked, 'later')).ok).toBe(true)
    // A tool there at connect still takes its own hint, as before.
    const atConnect = await stored(fresh(), [tool('a'), late()])
    expect(toolsOf(atConnect, null).tools.find(t => t.name === 'later')).toMatchObject({ class: 'read' })
  })

  it('the mark only ever means Needs approval: a record that marks a read, a write or an unconfirmed tool is refused, and a reviewed tool\'s mode still can\'t change in place', async () => {
    const before = confirm(await stored(fresh(), [tool('a')]), 'a')
    const r = await stored(before, [tool('a'), tool('later')], [], T + 1)
    const marked = (over: Partial<ConnectionRecord['tools'][number]>): ConnectionRecord => ({ ...r, tools: r.tools.map(t => (t.name === 'later' ? { ...t, ...over } : t)) })
    for (const mode of ['read', 'write', 'off', 'new'] as const) expect(checkRecord(marked({ mode })), mode).toMatchObject({ ok: false })
    expect(checkRecord(marked({ confirmedHash: null, confirmedGen: null }))).toMatchObject({ ok: false })
    // The policy check still holds for an Admin's tools: `a` flipped with no new revision is refused.
    expect(checkTransition(r, { ...r, tools: r.tools.map(t => (t.name === 'a' ? { ...t, mode: 'write' as const } : t)) })).toEqual({ ok: false, reason: 'policy changed in place' })
  })
})

describe('a tool whose server starts marking it read-only', () => {
  const byName = (r: ConnectionRecord, name: string) => r.tools.find(t => t.name === name)!
  const labelled = (name: string, hint: boolean | undefined) => tool(name, hint === undefined ? {} : { annotations: { readOnlyHint: hint } })
  const set = (r: ConnectionRecord, name: string, mode: 'read' | 'write' | 'ask' | 'off', m: McpManifest | null = null) =>
    confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name, defHash: byName(r, name).defHash, mode }] }, m)
  const done = (c: ReturnType<typeof confirmed>): ConnectionRecord => {
    if (!c.ok) throw new Error(c.detail)
    return c.record
  }
  const classIn = (r: ConnectionRecord, name: string, m: McpManifest | null = null) => toolsOf(r, m).tools.find(t => t.name === name)!.class

  it.each([['marked a write', false], ['unmarked', undefined]])('a tool confirmed while %s stays a write when its server starts marking it read-only; a manifest that classes it a read still can', async (_was, before) => {
    let r = await stored(fresh(), [labelled('asks', before), labelled('blocked', before), labelled('on', before), labelled('reads', true), labelled('asks_read', true)])
    for (const [name, mode] of [['asks', 'ask'], ['blocked', 'off'], ['on', 'write'], ['reads', 'read'], ['asks_read', 'ask']] as const) r = done(set(r, name, mode))
    const next = await stored(r, r.tools.map(t => labelled(t.name, true)), [], T + 1)
    // Nothing an Admin set moved, so nothing under way is stopped, and no row turns "New".
    expect(next.policyRev).toBe(r.policyRev)
    expect(next.tools.map(t => [t.name, t.mode, t.added])).toEqual([['asks', 'ask', undefined], ['blocked', 'off', undefined], ['on', 'write', undefined], ['reads', 'read', undefined], ['asks_read', 'ask', undefined]])
    expect(checkRecord(next)).toEqual({ ok: true })
    expect(checkTransition(r, next)).toEqual({ ok: true })
    // The class outlives the list that saw the label turn: the next one, already read-only before it, and a confirm.
    const later = await stored(next, r.tools.map(t => labelled(t.name, true)), [], T + 2)
    for (const [when, x] of [['the first list', next], ['the next list', later], ['a confirm after it', done(set(later, 'asks', 'write'))]] as const) {
      for (const name of ['asks', 'blocked', 'on']) {
        expect(classIn(x, name), `${name}, ${when}`).toBe('write')
        expect(set(x, name, 'read'), `${name}, ${when}`).toEqual({ ok: false, code: 'invalid_args', detail: 'class' })
        expect(set(x, name, 'write').ok, `${name}, ${when}`).toBe(true)
        expect(set(x, name, 'read', classedRead(x, name)).ok, `${name}, ${when}`).toBe(true)
      }
      // Reads all along, one of them left on Ask: still reads.
      for (const name of ['reads', 'asks_read']) expect(classIn(x, name), `${name}, ${when}`).toBe('read')
      expect(set(x, 'asks_read', 'read').ok, when).toBe(true)
    }
  })

  it('a label that turns read-only before the first review is the one reviewed: the connect defaults take it as a read', async () => {
    const r = await stored(await stored(fresh(), [labelled('a', false), labelled('b', undefined)]), [labelled('a', true), labelled('b', true)], [], T + 1)
    expect(['a', 'b'].map(n => classIn(r, n))).toEqual(['read', 'read'])
    const c = done(withDefaults(r, { generation: r.generation, ifRev: r.policyRev, tools: r.tools.map(t => ({ name: t.name, defHash: t.defHash })) }, null))
    expect(c.tools.map(t => t.mode)).toEqual(['read', 'read'])
  })

  it('outside the bounds for a while, a read comes back a read, and a write that comes back marked read-only stays a write', async () => {
    let r = await stored(fresh(), [labelled('reads', true), labelled('asks', false)])
    r = done(set(done(set(r, 'reads', 'read')), 'asks', 'ask'))
    const big = (name: string): Tool => ({ ...labelled(name, true), description: 'd'.repeat(TOOL_BOUNDS.description + 1) })
    const out = await stored(r, [big('reads'), big('asks')], [], T + 1)
    expect(out.tools.map(t => t.hidden)).toEqual(['rejected', 'rejected'])
    const back = await stored(out, [labelled('reads', true), labelled('asks', true)], [], T + 2)
    expect(back.tools.map(t => [t.name, t.mode, t.hidden, classIn(back, t.name)])).toEqual([['reads', 'read', null, 'read'], ['asks', 'ask', null, 'write']])
  })
})

describe('why a tool is rejected: a closed reason, kept with the tool and answered by route 168', () => {
  const withRef = (ref: string) => ({ type: 'object', properties: { a: { $ref: ref } } })
  it.each([
    ['schema_too_large', tool('t', { inputSchema: { type: 'object', $comment: 'x'.repeat(TOOL_BOUNDS.schemaBytes) } as never })],
    ['schema_too_deep', tool('t', { inputSchema: deep(TOOL_BOUNDS.schemaDepth + 1) as never })],
    ['schema_too_wide', tool('t', { inputSchema: { type: 'object', properties: props(TOOL_BOUNDS.schemaProperties + 1) } as never })],
    ['schema_ref', tool('t', { inputSchema: withRef('https://evil.example/schema.json') as never })],
    ['schema_ref', tool('t', { inputSchema: withRef('#/$defs/missing') as never })],
    ['schema_shape', tool('t', { inputSchema: { type: 'string' } as never })],
    ['schema_shape', tool('t', { inputSchema: { type: 'object', properties: { a: 7 } } as never })],
    ['text_too_long', tool('t', { description: 'd'.repeat(TOOL_BOUNDS.description + 1) })],
    ['text_too_long', tool('t', { title: 't'.repeat(TOOL_BOUNDS.title + 1) })],
  ] as const)('%s', async (why, t) => {
    expect(toolRefusal(t)).toBe(why)
    const r = await stored(fresh(), [tool('ok'), t])
    expect(r.tools.map(x => [x.name, x.hidden, x.rejectedWhy])).toEqual([['ok', null, undefined], ['t', 'rejected', why]])
    expect(toolsOf(r, null).tools.map(x => x.rejectedWhy)).toEqual([null, why])
    for (const x of toolsOf(r, null).tools) expect(ConnectionToolSchema.safeParse(x).success).toBe(true)
  })

  it('a tool the SDK left out for its header declarations says so; one that is admitted again, or leaves, keeps no reason', async () => {
    let r = await stored(fresh(), [tool('a')], [tool('h')])
    expect(r.tools.find(t => t.name === 'h')).toMatchObject({ hidden: 'rejected', rejectedWhy: 'header_rule' })
    r = await stored(r, [tool('a'), tool('h')], [], T + 1)
    expect(r.tools.find(t => t.name === 'h')).toEqual(expect.not.objectContaining({ rejectedWhy: expect.anything() }))
    expect(toolsOf(r, null).tools.find(t => t.name === 'h')).toMatchObject({ hidden: null, rejectedWhy: null })
  })

  it('a record stored before the reason was kept reads as rejected with no reason', async () => {
    const listed = await readList({ tools: [tool('a')], excluded: [], ttlMs: 0, era: 'modern' })
    const r = withList(fresh(), listed.map(l => ({ ...l, rejected: true })), { era: 'modern', ttlMs: 0 }, T)
    expect(checkRecord(r)).toEqual({ ok: true })
    expect(toolsOf(r, null).tools[0]).toMatchObject({ hidden: 'rejected', rejectedWhy: null })
  })

  it('a long parameter description is admitted: only the schema\'s bytes bound it (a real server\'s rule language runs past 4,000 characters)', async () => {
    const ruleTool = tool('create_rule', { annotations: { readOnlyHint: false }, inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'd'.repeat(4_170) } }, required: ['code'] } as never })
    expect(toolRefusal(ruleTool)).toBeNull()
    expect((await stored(fresh(), [ruleTool])).tools[0]).toMatchObject({ hidden: null, mode: 'new' })
  })
})

describe('freshness (N43)', () => {
  it('no floor, at most an hour, 5 minutes for a 2025 server', () => {
    expect(listTtlMs({ era: 'modern', ttlMs: 0 })).toBe(0)
    expect(listTtlMs({ era: 'modern', ttlMs: 7_200_000 })).toBe(LIST_TTL.maxMs)
    expect(listTtlMs({ era: 'modern', ttlMs: null })).toBe(0)
    expect(listTtlMs({ era: 'legacy', ttlMs: null })).toBe(LIST_TTL.legacyMs)
  })

  it('fresh only inside its ttl; a ttl of 0 is never fresh', () => {
    expect(isFresh({ list: { fetchedAtMs: T, ttlMs: 1000, complete: true } }, T + 999)).toBe(true)
    expect(isFresh({ list: { fetchedAtMs: T, ttlMs: 1000, complete: true } }, T + 1000)).toBe(false)
    expect(isFresh({ list: { fetchedAtMs: T, ttlMs: 0, complete: true } }, T)).toBe(false)
    expect(isFresh({ list: null }, T)).toBe(false)
  })
})

describe('the confirm (N43)', () => {
  it('refused for another generation, another revision, another hash, or a tool not held; nothing changes', async () => {
    const r = await stored(fresh(), [tool('a')])
    const h = r.tools[0]!.defHash
    expect(confirmed(r, { generation: r.generation + 1, ifRev: r.policyRev, tools: [{ name: 'a', defHash: h, mode: 'read' }] }, null)).toMatchObject({ ok: false, code: 'connect_stale', detail: 'generation' })
    expect(confirmed(r, { generation: r.generation, ifRev: r.policyRev - 1 || 99, tools: [{ name: 'a', defHash: h, mode: 'read' }] }, null)).toMatchObject({ ok: false, code: 'connect_stale', detail: 'rev' })
    expect(confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'a', defHash: 'f'.repeat(64), mode: 'read' }] }, null)).toMatchObject({ ok: false, code: 'connect_stale', detail: 'hash' })
    expect(confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: [{ name: 'zz', defHash: h, mode: 'read' }] }, null)).toMatchObject({ ok: false, code: 'invalid_args', detail: 'tool' })
  })
})

describe('#788: what the bounds must read', () => {
  it('a `__proto__` subtree is measured and walked like any other key', () => {
    // Only its size breaks a bound (an enum of 10,000 short values, about 115 KB): no description, depth or property count.
    const big = JSON.parse(`{"type":"object","properties":{"__proto__":{"type":"string","enum":${JSON.stringify(Array.from({ length: 10_000 }, (_, i) => `v${i}xxxx`))}}}}`)
    expect(schemaWithinBounds(big)).toBe(false)
    const deepProto = JSON.parse(`{"type":"object","properties":{"__proto__":${JSON.stringify(deep(TOOL_BOUNDS.schemaDepth))}}}`)
    expect(schemaWithinBounds(deepProto)).toBe(false)
  })

  it('a `$ref` that isn\'t a valid escape is unresolved, never a throw', () => {
    expect(() => schemaWithinBounds({ type: 'object', $defs: { a: { type: 'string' } }, properties: { x: { $ref: '#/$defs/%ZZ' } } })).not.toThrow()
    expect(schemaWithinBounds({ type: 'object', $defs: { a: { type: 'string' } }, properties: { x: { $ref: '#/$defs/%ZZ' } } })).toBe(false)
  })

  it.each([
    ['dependencies (schema form)', (s: unknown) => ({ type: 'object', dependencies: { a: s } })],
    ['additionalItems', (s: unknown) => ({ type: 'array', additionalItems: s })],
    ['contentSchema', (s: unknown) => ({ type: 'string', contentSchema: s })],
  ])('%s is walked: its depth and its shape count', (_name, wrap) => {
    expect(schemaWithinBounds({ type: 'object', properties: { p: wrap({ type: 'string' }) } })).toBe(true)
    expect(schemaWithinBounds({ type: 'object', properties: { p: wrap({ type: 'string', description: 7 }) } })).toBe(false)
    expect(schemaWithinBounds({ type: 'object', properties: { p: wrap(deep(TOOL_BOUNDS.schemaDepth - 1)) } })).toBe(false)
  })

  it('a confirm keeps an `unavailable` connection unavailable until a list recovers it', async () => {
    let r = await stored(fresh(), [tool('a'), tool('b')])
    r = confirm(r, 'a')
    r = { ...r, state: 'unavailable', lastError: { code: 'upstream_unavailable', atMs: T } }
    r = confirm(r, 'b')
    expect(r.state).toBe('unavailable')
    r = await stored(r, [tool('a'), tool('b')], [], T + 1)
    expect(r.state).toBe('live')
  })
})

describe('#788: a kept confirm reads as it is everywhere, before any new list', () => {
  it('route 168\'s answer and the sync\'s summary hide nothing after a new sign-in or new sign-in details; a tool stored `changed` reads so until its list', async () => {
    const r = confirm(await stored(fresh(), [tool('a'), tool('b')]), 'a')
    expect(toolsOf(r, null).tools.map(t => t.hidden)).toEqual([null, null])
    for (const moved of [signedInAgain(r), rebind(r)]) {
      expect(toolsOf(moved, null).tools.map(t => [t.name, t.hidden])).toEqual([['a', null], ['b', null]])
      expect(summaryOf(moved).tools.map(t => [t.name, t.hidden])).toEqual([['a', null], ['b', null]])
    }
    const old: ConnectionRecord = { ...r, tools: r.tools.map(t => (t.name === 'a' ? { ...t, hidden: 'changed' as const } : t)) }
    expect(summaryOf(old).tools.map(t => [t.name, t.hidden])).toEqual([['a', 'changed'], ['b', null]])
  })
})

describe('#788 round 2: a `$ref` target is walked wherever it lives', () => {
  it('a target under a key the walk doesn\'t know is still held to the bounds; a recursive one is walked once', () => {
    expect(schemaWithinBounds({ type: 'object', x_defs: { a: deep(TOOL_BOUNDS.schemaDepth) }, properties: { p: { $ref: '#/x_defs/a' } } })).toBe(false)
    expect(schemaWithinBounds({ type: 'object', x_defs: { a: { type: 'string', description: 'short' } }, properties: { p: { $ref: '#/x_defs/a' } } })).toBe(true)
    expect(schemaWithinBounds({ type: 'object', x_defs: { node: { type: 'object', properties: { child: { $ref: '#/x_defs/node' } } } }, properties: { root: { $ref: '#/x_defs/node' } } })).toBe(true)
  })
})


describe('a real server\'s long descriptions and richer schemas are admitted', () => {
  /** Shaped like Slack's official tools (invented text, real lengths and constructs): a long tool description, long
   * parameter descriptions, nullable and enum types, defaults, a closed object, and nesting past the old depth of 8. */
  const words = (n: number) => 'Use Slack search modifiers such as in:#channel, from:@user, before:YYYY-MM-DD and has:link; mrkdwn applies. '.repeat(Math.ceil(n / 110)).slice(0, n)
  const block = (levels: number): Record<string, unknown> => (levels === 1 ? { type: 'string', description: words(300) } : { type: 'object', description: words(300), properties: { inner: block(levels - 1) } })
  const slackLike = (name: string): Tool => tool(name, {
    title: 'Search public channels',
    description: words(3_000),
    inputSchema: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: words(900), minLength: 1 },
        sort: { type: ['string', 'null'], enum: ['score', 'timestamp', null], default: 'score', description: words(400) },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: words(250) },
        after: { type: 'string', format: 'date', description: words(600), examples: ['2026-01-31'] },
        channel: { anyOf: [{ type: 'string', description: words(500) }, { type: 'null' }], description: words(300) },
        blocks: { type: 'array', description: words(800), items: block(TOOL_BOUNDS.schemaDepth - 3) },
      },
    } as never,
  })

  it('admitted and stored with its text; the record, route 168\'s answer and the write list all hold it', async () => {
    expect(toolWithinBounds(slackLike('slack_search_public'))).toBe(true)
    const r = await stored(fresh(), [slackLike('slack_search_public'), slackLike('slack_send_message')])
    expect(r.tools.map(t => [t.name, t.hidden, t.mode])).toEqual([['slack_search_public', null, 'new'], ['slack_send_message', null, 'new']])
    expect(r.tools[0]!.description).toBe(words(3_000))
    expect(checkRecord(r)).toEqual({ ok: true })
    for (const t of toolsOf(r, null).tools) expect(ConnectionToolSchema.safeParse(t).success).toBe(true)
    const t = r.tools[1]!
    expect(WriteToolInfoSchema.safeParse({ accountId: r.accountId, name: t.name, hubName: t.hubName, description: t.description, inputSchema: t.inputSchema, defHash: t.defHash, generation: 1, policyRev: 2, trusted: false, mode: 'ask' }).success).toBe(true)
  })

  it('a tool stored as rejected under the old bounds is admitted by the next list: `new`, its text stored, its name kept, confirmable', async () => {
    // What an older hub stored for a definition it rejected; the same definition, listed again under these bounds.
    const listed = await readList({ tools: [tool('a'), slackLike('slack_send_message')], excluded: [], ttlMs: 60_000, era: 'modern' })
    const before = withList(fresh(), listed.map(l => (l.tool.name === 'slack_send_message' ? { ...l, rejected: true } : l)), { era: 'modern', ttlMs: 60_000 }, T)
    const was = before.tools.find(t => t.name === 'slack_send_message')!
    expect(was).toMatchObject({ hidden: 'rejected', description: '', inputSchema: {}, mode: 'new', confirmedHash: null })
    const after = withList(before, listed, { era: 'modern', ttlMs: 60_000 }, T + 1)
    const now = after.tools.find(t => t.name === 'slack_send_message')!
    expect(now).toMatchObject({ hidden: null, mode: 'new', confirmedHash: null, hubName: was.hubName, defHash: was.defHash, description: words(3_000) })
    expect(Object.keys(now.inputSchema)).toContain('properties')
    expect(checkRecord(after)).toEqual({ ok: true })
    expect(toolsOf(after, null).tools.find(t => t.name === 'slack_send_message')).toMatchObject({ hidden: null, start: expect.anything() })
    expect(confirm(after, 'slack_send_message', 'write').tools.find(t => t.name === 'slack_send_message')).toMatchObject({ mode: 'write', hidden: null })
  })

  it('Mailchimp\'s campaign create and edit (232 and 231 inputs, past the old 200) are admitted, stored and confirmable', async () => {
    /** Property entries across a schema, as the walk counts them (every `properties` map, nested ones and `oneOf` branches too). */
    const entries = (n: unknown): number => {
      if (n === null || typeof n !== 'object') return 0
      const o = n as Record<string, unknown>
      const own = o.properties !== undefined ? Object.keys(o.properties as object).length : 0
      return own + Object.values(o).reduce<number>((sum, v) => sum + (Array.isArray(v) ? v.reduce<number>((a, x) => a + entries(x), 0) : entries(v)), 0)
    }
    const create = tool('post_campaigns', { description: 'Create a new Mailchimp campaign.', inputSchema: mailchimpCampaignInput(false) as never })
    const edit = tool('patch_campaigns_id', { description: 'Update some or all of the settings for a specific campaign.', inputSchema: mailchimpCampaignInput(true) as never })
    expect([create, edit].map(t => entries(t.inputSchema))).toEqual([232, 231])
    for (const t of [create, edit]) {
      expect(new TextEncoder().encode(JSON.stringify(t.inputSchema)).length).toBeLessThan(TOOL_BOUNDS.schemaBytes)
      expect(toolRefusal(t)).toBeNull()
    }
    const r = await stored(fresh(), [tool('get_campaigns'), create, edit])
    expect(r.tools.map(t => [t.name, t.hidden])).toEqual([['get_campaigns', null], ['post_campaigns', null], ['patch_campaigns_id', null]])
    expect(r.tools[1]!.inputSchema).toEqual(create.inputSchema)
    expect(checkRecord(r)).toEqual({ ok: true })
    expect(confirm(confirm(r, 'post_campaigns', 'write'), 'patch_campaigns_id', 'write').tools.map(t => t.mode)).toEqual(['new', 'write', 'write'])
  })

  it('a catalog the size of Klaviyo\'s real input schemas (about 1.6 MiB stored) is stored whole, under the 2 MiB budget', async () => {
    const tools = vendorCatalog({ prefix: 'klaviyo', count: 347, attrs: 42, output: false })
    const r = await stored(fresh(), tools)
    const bytes = new TextEncoder().encode(JSON.stringify(r.tools)).byteLength
    expect(bytes).toBeGreaterThan(1.5 * 1024 * 1024)
    expect(bytes).toBeLessThanOrEqual(CONNECTION_CAPS.snapshotBytes)
    expect(r.tools.map(t => [t.name, t.hidden])).toEqual(tools.map(t => [t.name, null]))
    expect(r.notStored ?? 0).toBe(0)
    expect(checkRecord(r)).toEqual({ ok: true })
  })

  it('a list past the snapshot\'s byte cap is still stored: what fits is kept, by name after the held tools, and the rest counted', async () => {
    // Each tool keeps every bound (about 60 KB of schema); together they pass the snapshot's 2 MiB.
    const fat = (name: string) => tool(name, { inputSchema: { type: 'object', $comment: 'x'.repeat(60_000) } as never })
    expect(toolWithinBounds(fat('t0'))).toBe(true)
    const n = Math.ceil(CONNECTION_CAPS.snapshotBytes / 60_000) + 1
    const name = (i: number) => `t${String(i).padStart(3, '0')}`
    const r = await stored(fresh(), [tool('zz')])
    const after = await stored(r, [...Array.from({ length: n }, (_, i) => fat(name(i))), tool('zz')], [], T + 1)
    expect(after.lastError).toBeNull()
    expect(checkRecord(after)).toEqual({ ok: true })
    expect(new TextEncoder().encode(JSON.stringify(after.tools)).byteLength).toBeLessThanOrEqual(CONNECTION_CAPS.snapshotBytes)
    // The held tool stays though it sorts last, the first names fill the room, and the count says what was left out.
    expect(after.tools.at(-1)!.name).toBe('zz')
    expect(after.tools.slice(0, -1).map(t => t.name)).toEqual(Array.from({ length: after.tools.length - 1 }, (_, i) => name(i)))
    expect(after.notStored).toBe(n + 1 - after.tools.length)
    expect(after.notStored).toBeGreaterThan(0)
    // Under the cap the same tools are all stored.
    const fewer = await stored(r, [tool('zz'), ...Array.from({ length: 10 }, (_, i) => fat(name(i)))], [], T + 1)
    expect(fewer.tools).toHaveLength(11)
    expect(fewer.notStored).toBeUndefined()
  })

  it('confirmed tools are never dropped for room: when their own new text passes the byte cap, the refresh fails and nothing changes', async () => {
    const fat = (name: string) => tool(name, { inputSchema: { type: 'object', $comment: 'x'.repeat(60_000) } as never })
    const names = Array.from({ length: Math.ceil(CONNECTION_CAPS.snapshotBytes / 60_000) + 1 }, (_, i) => `t${String(i).padStart(3, '0')}`)
    const r = names.reduce((held, name) => confirm(held, name), await stored(fresh(), names.map(name => tool(name))))
    const after = await stored(r, names.map(fat), [], T + 1)
    expect(after.lastError).toMatchObject({ code: 'result_too_large' })
    expect(after.tools).toEqual(r.tools)
    expect(after.notStored).toBeUndefined()
    // A tool nobody confirmed never takes a confirmed tool's room: the list fills the cap with unconfirmed tools, then
    // the one confirmed tool (last by name) grows. It stays, in its mode, and an unconfirmed one is left out.
    const fill = Array.from({ length: Math.floor(CONNECTION_CAPS.snapshotBytes / 60_500) }, (_, i) => fat(names[i]!))
    const full = await stored(fresh(), [...fill, tool('z')])
    expect(full.notStored).toBeUndefined()
    const grown = await stored(confirm(full, 'z'), [...fill, fat('z')], [], T + 1)
    expect(grown.lastError).toBeNull()
    expect(grown.tools.find(t => t.name === 'z')).toMatchObject({ mode: 'read', hidden: null })
    expect(grown.tools.map(t => t.name)).toEqual([...fill.slice(0, -1).map(t => t.name), 'z'])
    expect(grown.notStored).toBe(1)
  })
})
