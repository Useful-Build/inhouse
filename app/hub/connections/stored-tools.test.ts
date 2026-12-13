// Route 168 asked for the snapshot as stored (tools-read.ts `snapshotToolsOp`): what a page shows at once, before it
// asks for a refreshed one. Counts are read from the fixture's own request log.
// Ways it can fail (each turns a test here red): a stored read that lists the server; `stale` that disagrees with what
// the next plain read does; a connection never listed answered empty; one tool's read answering the rest, or another's.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import * as G from './gateway'
import { objectOps } from './hooks'
import { LIST_TTL } from './snapshot'
import { binding, ConnWorld, firstAdmin, server } from './testing/kit'

const URL_2025 = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld

beforeEach(() => {
  fx = createMcpFixtures()
  w = new ConnWorld(req => fx.fetch(req))
  w.ops = objectOps
})

const lists = () => fx.log.for(HOSTS.legacy, '/mcp').filter(e => e.rpc === 'tools/list').length
const prepare = async () => expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(URL_2025, { path: 'none' }) })).ok).toBe(true)
const tools = (over: { stored?: true; tool?: string } = {}) => G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, ...over })
const value = async (over: { stored?: true; tool?: string } = {}) => {
  const r = await tools(over)
  if (!r.ok) throw new Error(r.error.code)
  return r.value
}

describe('the tool snapshot as stored', () => {
  it('a stale list is answered at once with `stale`, and the plain read after it is the one that lists', async () => {
    await prepare()
    const first = await value()
    const before = lists()
    w.clock.ms += LIST_TTL.legacyMs
    const stored = await value({ stored: true })
    expect(lists()).toBe(before)
    expect(stored).toEqual({ ...first, stale: true })
    const fresh = await value()
    expect(lists()).toBeGreaterThan(before)
    expect(fresh.stale).toBeUndefined()
    expect(fresh.list!.fetchedAtMs).toBeGreaterThan(stored.list!.fetchedAtMs)
    expect(await value({ stored: true })).toEqual({ ...fresh, stale: false })
  })

  it('a connection never listed is listed first: there is nothing to show yet', async () => {
    await prepare()
    expect(lists()).toBe(0)
    const stored = await value({ stored: true })
    expect(lists()).toBeGreaterThan(0)
    expect(stored.tools.length).toBeGreaterThan(0)
    expect(stored.stale).toBe(false)
  })

  it('one tool by name: that tool whole, no other; a name the snapshot lacks answers none', async () => {
    await prepare()
    const all = await value()
    const one = await value({ stored: true, tool: 'notes_read' })
    expect(one.tools).toEqual(all.tools.filter(t => t.name === 'notes_read'))
    expect(one.tools).toHaveLength(1)
    expect(one.tools[0]!.inputSchema).toEqual(all.tools.find(t => t.name === 'notes_read')!.inputSchema)
    expect({ ...one, tools: [], stale: undefined }).toEqual({ ...all, tools: [], stale: undefined })
    expect((await value({ stored: true, tool: 'no_such_tool' })).tools).toEqual([])
  })

  it('anything else in the request is refused, never ignored', async () => {
    await prepare()
    expect(await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, stored: false as unknown as true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, tool: 'bad name' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
  })
})
