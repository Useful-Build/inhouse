// A manifest's `refusedExpands` holds on the real call path (connections/call.ts): a read that expands a refused field
// is refused `invalid_args` with nothing sent, and the same read without it reaches the server. The manifest is the
// test's own, for the fixture's open server, so the check is call.ts's wiring, not Stripe's list.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { prepareConnection } from './gateway'
import { checkRecord, type ConnectionRecord, type ConnectionToolRecord } from './record'
import { binding, ConnWorld, firstAdmin, OPEN, server } from './testing/kit'

vi.mock('../connectors/mcp/manifests/index', async importOriginal => {
  const real = await importOriginal<typeof import('../connectors/mcp/manifests/index')>()
  const { HOSTS } = await import('../../test/upstreams/mcp/wire')
  const open = `https://${HOSTS.modern}/open/mcp`
  return { ...real, loadManifests: async () => [{ endpoint: new URL(open).href, settings: {}, tools: {}, refusedExpands: { notes_search: ['secret'] } }] }
})

const ID = 'mcp:helpdesk'
let fx: McpFixtures
let w: ConnWorld
beforeEach(() => {
  fx = createMcpFixtures()
  w = new ConnWorld(fx.fetch)
})

async function liveWithSearch() {
  expect((await prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(OPEN, { path: 'none' }) })).ok).toBe(true)
  const listed = await w.core(ID).connectionCall(ID, { kind: 'list' })
  const def = (listed.ok && listed.value.kind === 'list' ? listed.value.tools : []).find(t => t.name === 'notes_search')!
  const r = w.raw(ID) as ConnectionRecord
  const hash = 'b'.repeat(64)
  const tool: ConnectionToolRecord = { name: 'notes_search', hubName: 'helpdesk_notes_search', title: null, description: '', inputSchema: def.inputSchema as Record<string, unknown>, readOnlyHint: null, defHash: hash, mode: 'read', confirmedHash: hash, confirmedGen: r.generation, hidden: null }
  const live: ConnectionRecord = { ...r, state: 'live', tools: [tool] }
  expect(checkRecord(live)).toEqual({ ok: true })
  w.store(ID).put('record', live)
  w.hooks.beforeCall = () => null
  fx.log.clear()
  const { loadManifests, manifestFor } = await import('../connectors/mcp/manifests/index')
  expect(manifestFor(live.binding.destinations!.mcp, await loadManifests())?.refusedExpands).toEqual({ notes_search: ['secret'] })
}

describe("a manifest's refused expand on the call path", () => {
  it('is refused before anything leaves; the same read without it goes', async () => {
    await liveWithSearch()
    expect(await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'fern', expand: ['data.secret'] } }))
      .toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: expand secret' }, sent: 'no' })
    expect(fx.log.entries).toEqual([])
    expect(await w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_search', args: { query: 'fern' } })).toMatchObject({ ok: true, value: { kind: 'read' } })
    // The control: the same read did reach the server.
    expect(fx.log.entries.length).toBeGreaterThan(0)
  })
})
