// An Admin allows the actions a server added after it was connected and marks read-only, as reads. Ways it could go wrong,
// written first:
//  1. a list makes one a read by itself, with no confirm;
//  2. the confirm takes `read` for a tool with no read-only mark, one that always asks, or one on a server a review classed;
//  3. one refused tool in the list still lets the others through, so what saved isn't what the Admin was shown;
//  4. the server turns its mark to write afterwards and the tool keeps running as a read;
//  5. the mark turned between the page's read and the confirm (an address's hash doesn't hold the mark), and it saves;
//  6. the record holds something an older version's strict check refuses.
import type { Tool } from '@modelcontextprotocol/client'
import { describe, expect, it } from 'vitest'
import type { McpManifest } from '../connectors/mcp/manifests/types'
import { readToolsOf } from './read'
import { checkRecord, checkTransition, preparedRecord, type ConnectionRecord } from './record'
import { confirmed, readList, toolsOf, withDefaults, withList } from './snapshot'
import { binding } from './testing/kit'
import { writeToolsOf } from './write'

const T = 1_800_000_000_000
const fresh = (): ConnectionRecord => ({ ...preparedRecord({ slug: 'helpdesk', input: binding(), memberId: 'mem_test_first_admin', nowMs: T, after: null }), listed: true })
const tool = (name: string, hint?: boolean): Tool =>
  ({ name, description: `${name} does a thing`, inputSchema: { type: 'object' }, ...(hint === undefined ? {} : { annotations: { readOnlyHint: hint } }) }) as Tool
const listed = async (r: ConnectionRecord, tools: Tool[], nowMs: number, m: McpManifest | null = null) =>
  withList(r, await readList({ tools, excluded: [], ttlMs: 60_000, era: 'modern' }), { era: 'modern', ttlMs: 60_000 }, nowMs, m)
const review = (over: Partial<McpManifest>): McpManifest => ({ endpoint: fresh().binding.destinations!.mcp, settings: {}, tools: {}, ...over })

/** Connected with one read, then the server added two reads, a write and a tool that says nothing of itself. */
async function renamed(m: McpManifest | null = null): Promise<ConnectionRecord> {
  const first = await listed(fresh(), [tool('list', true)], T, m)
  const on = withDefaults(first, { generation: first.generation, ifRev: first.policyRev, tools: first.tools.map(t => ({ name: t.name, defHash: t.defHash })) }, m)
  if (!on.ok) throw new Error(on.detail)
  return listed(on.record, [tool('list', true), tool('list_issues', true), tool('get_issue', true), tool('save_issue', false), tool('unmarked')], T + 1, m)
}
const allow = (r: ConnectionRecord, names: string[], m: McpManifest | null = null) =>
  confirmed(r, { generation: r.generation, ifRev: r.policyRev, tools: names.map(name => ({ name, defHash: r.tools.find(t => t.name === name)!.defHash, mode: 'read' as const })) }, m)
const allowed = (r: ConnectionRecord, names: string[]): ConnectionRecord => {
  const c = allow(r, names)
  if (!c.ok) throw new Error(c.detail)
  return c.record
}
const modes = (r: ConnectionRecord) => Object.fromEntries(r.tools.map(t => [t.name, t.mode]))
const REFUSED = { ok: false, code: 'invalid_args', detail: 'class' }

describe('new actions the server marks read-only, allowed by an Admin', () => {
  it('ask until the confirm, however often the server lists them; then those alone are reads, on a record an older version still takes', async () => {
    const r = await renamed()
    const asking = { list: 'read', list_issues: 'ask', get_issue: 'ask', save_issue: 'ask', unmarked: 'ask' }
    expect(modes(r)).toEqual(asking)
    expect(modes(await listed(r, [tool('list', true), tool('list_issues', true), tool('get_issue', true), tool('save_issue', false), tool('unmarked')], T + 2))).toEqual(asking)

    const now = allowed(r, ['list_issues', 'get_issue'])
    expect(modes(now)).toEqual({ ...asking, list_issues: 'read', get_issue: 'read' })
    expect(readToolsOf(now).tools.map(t => t.hubName)).toEqual(['helpdesk_list', 'helpdesk_list_issues', 'helpdesk_get_issue'])
    expect(writeToolsOf(now).map(t => [t.hubName, t.mode])).toEqual([['helpdesk_save_issue', 'ask'], ['helpdesk_unmarked', 'ask']])
    // The page files them with the reads from here on.
    expect(toolsOf(now, null).tools.map(t => [t.name, t.class, t.added])).toEqual([['list', 'read', false], ['list_issues', 'read', false], ['get_issue', 'read', false], ['save_issue', 'write', true], ['unmarked', 'write', true]])
    expect(now.policyRev).toBe(r.policyRev + 1)
    expect(checkTransition(r, now)).toEqual({ ok: true })
    expect(checkRecord(now)).toEqual({ ok: true })
    expect(Object.keys(now.tools[1]!).sort()).toEqual([...Object.keys(now.tools[0]!), 'addedLate'].sort())
  })

  it('a write, or one with no mark, is refused, and so is the whole list it came in', async () => {
    const r = await renamed()
    for (const name of ['save_issue', 'unmarked']) expect(allow(r, [name]), name).toEqual(REFUSED)
    expect(allow(r, ['list_issues', 'save_issue'])).toEqual(REFUSED)
  })

  it('one that always asks is refused, whatever its mark: it spends, or changes many records at once', async () => {
    const spends = review({ spends: { list_issues: { makes: 'image' } } })
    const bulk = review({ bulk: ['list_issues'] })
    for (const [m, detail] of [[spends, 'spends'], [bulk, 'bulk']] as const) {
      const r = await renamed(m)
      expect(allow(r, ['list_issues'], m), detail).toEqual({ ok: false, code: 'invalid_args', detail })
      // The same server's other new read isn't held back: its review classed no tool.
      expect(allow(r, ['get_issue'], m).ok, detail).toBe(true)
    }
  })

  it('on a server a review classed, one the review doesn\'t name is refused: its own mark counts for nothing there', async () => {
    const m = review({ tools: { list: 'read', save_issue: 'write' } })
    expect(allow(await renamed(m), ['list_issues'], m)).toEqual(REFUSED)
  })

  it('one the server later marks a write, or stops marking, steps back to asking, and can\'t be allowed as a read again', async () => {
    const now = allowed(await renamed(), ['list_issues', 'get_issue'])
    const flipped = await listed(now, [tool('list', true), tool('list_issues', false), tool('get_issue'), tool('save_issue', false), tool('unmarked')], T + 2)
    expect(modes(flipped)).toMatchObject({ list: 'read', list_issues: 'ask', get_issue: 'ask' })
    expect(readToolsOf(flipped).tools.map(t => t.hubName)).toEqual(['helpdesk_list'])
    // What began under the old level is stopped.
    expect(flipped.policyRev).toBe(now.policyRev + 1)
    for (const name of ['list_issues', 'get_issue']) expect(allow(flipped, [name]), name).toEqual(REFUSED)
    // Marked read-only once more, it still asks: that takes an Admin again.
    expect(modes(await listed(flipped, [tool('list', true), tool('list_issues', true), tool('get_issue', true), tool('save_issue', false), tool('unmarked')], T + 3))).toMatchObject({ list_issues: 'ask', get_issue: 'ask' })
  })

  it('a mark that turned to write after the page read it is refused, though the definition\'s hash is the same', async () => {
    const seen = await renamed()
    const moved = await listed(seen, [tool('list', true), tool('list_issues', false), tool('get_issue', true), tool('save_issue', false), tool('unmarked')], T + 2)
    const hash = (r: ConnectionRecord) => r.tools.find(t => t.name === 'list_issues')!.defHash
    expect([hash(moved), moved.policyRev]).toEqual([hash(seen), seen.policyRev])
    expect(allow(moved, ['list_issues', 'get_issue'])).toEqual(REFUSED)
  })

  it('set back to asking by an Admin, it can be allowed as a read again (the page\'s Undo)', async () => {
    const now = allowed(await renamed(), ['list_issues'])
    const back = confirmed(now, { generation: now.generation, ifRev: now.policyRev, tools: [{ name: 'list_issues', defHash: now.tools[1]!.defHash, mode: 'ask' }] }, null)
    if (!back.ok) throw new Error(back.detail)
    // How the page knows it from here, with the list's own mark gone: a write by class, read-only by its server's mark.
    expect(toolsOf(back.record, null).tools.find(t => t.name === 'list_issues')).toMatchObject({ class: 'write', readOnlyHint: true, added: false })
    expect(modes(allowed(back.record, ['list_issues']))).toMatchObject({ list_issues: 'read' })
  })
})
