// A run's tool listing warms a stale list (read.ts `warmList`): the refresh a call would make first starts when the
// tools are listed, in the background. Counts are read from the fixture's own request log.
// Ways it can fail (each turns a test here red): the listing waiting on the server; the first call listing again; a
// fresh or paused connection listed anyway; two listings listing twice; a failed warm tried again at once, or breaking
// the listing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import * as G from './gateway'
import { objectOps } from './hooks'
import { connectionReads } from './read'
import type { ConnectionRecord } from './record'
import { LIST_TTL } from './snapshot'
import { binding, ConnWorld, deferred, firstAdmin, server } from './testing/kit'

const URL_2025 = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  w = new ConnWorld(req => through(req, fx.fetch))
  w.ops = objectOps
})

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const count = (rpc: string) => fx.log.for(HOSTS.legacy, '/mcp').filter(e => e.rpc === rpc).length
const reads = () => connectionReads(w.deps(), undefined)
const listed = async () => (await reads().list()).map(t => t.name)
const read = () => reads().call('helpdesk_notes_read', { id: 'n1' })
/** Room for a background refresh that shouldn't exist to show itself: only ever before a "nothing more happened" check. */
const settled = async () => { for (let i = 0; i < 200; i++) await new Promise<void>(r => setImmediate(r)) }
/** Waits for what the background refresh must do (it runs on its own, so its end is seen, never timed). */
const until = (check: () => void) => vi.waitFor(check, { timeout: 5000, interval: 5 })

/** Connected with `notes_read` confirmed a read, its list just stored. */
async function live(): Promise<void> {
  expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(URL_2025, { path: 'none' }) })).ok).toBe(true)
  expect((await G.listConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID })).ok).toBe(true)
  const tool = record().tools.find(t => t.name === 'notes_read')!
  expect(await G.confirmConnectionTools(w.deps(), server, { actor: firstAdmin, accountId: ID, generation: record().generation, ifRev: record().policyRev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'read' }] })).toMatchObject({ ok: true })
}

describe("a run's tool listing warms a stale list", () => {
  it('the listing answers the stored tools without waiting, and the call after it lists nothing', async () => {
    await live()
    w.clock.ms += LIST_TTL.legacyMs
    const held = deferred()
    through = async (req, next) => { if ((await req.clone().text()).includes('"tools/list"')) await held.promise; return next(req) }
    // The server's list is held: the listing still answers.
    expect(await listed()).toEqual(['helpdesk_notes_read'])
    held.resolve()
    await until(() => expect(record().list!.fetchedAtMs).toBe(w.clock.ms))
    const lists = count('tools/list')
    expect(await read()).toMatchObject({ ok: true })
    expect(count('tools/list')).toBe(lists)
  })

  it('a call that comes while the warm runs joins it: one list, not two', async () => {
    await live()
    const one = count('tools/list')
    w.clock.ms += LIST_TTL.legacyMs
    const before = count('tools/list')
    await listed()
    await listed()
    expect(await read()).toMatchObject({ ok: true })
    await settled()
    expect(count('tools/list') - before).toBe(one)
  })

  it('a fresh list, or a paused connection, is not listed again', async () => {
    await live()
    const lists = count('tools/list')
    await listed()
    await settled()
    expect(count('tools/list')).toBe(lists)
    await w.core(ID).setPaused(ID, true)
    w.clock.ms += LIST_TTL.legacyMs
    await listed()
    await settled()
    expect(count('tools/list')).toBe(lists)
  })

  it('an unconfirmed connection with no stored list is never warmed by a turn listing', async () => {
    expect((await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'helpdesk', binding: binding(URL_2025, { path: 'none' }) })).ok).toBe(true)
    expect(await listed()).toEqual([])
    await settled()
    expect(count('tools/list')).toBe(0)
    expect(record().list).toBeNull()
    expect(record().tools).toEqual([])
  })

  it('a warm that fails leaves the listing as it was, is recorded, and is not tried again for 30 s', async () => {
    await live()
    w.clock.ms += LIST_TTL.legacyMs
    let refused = 0
    through = async (req, next) => ((await req.clone().text()).includes('"tools/list"') ? (refused++, new Response('', { status: 500 })) : next(req))
    expect(await listed()).toEqual(['helpdesk_notes_read'])
    await until(() => expect(record().lastError).not.toBeNull())
    const once = refused
    expect(once).toBeGreaterThan(0)
    await listed()
    await settled()
    expect(refused).toBe(once)
    w.clock.ms += LIST_TTL.retryAfterFailureMs
    await listed()
    await until(() => expect(refused).toBeGreaterThan(once))
  })
})
