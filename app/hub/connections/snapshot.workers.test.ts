// Stage 1 M4-H in workerd (N43): routes 168 and 169 through the Worker's ConnectGateway, the real SignIn objects and
// the test seam's open fixture. Route 168 refreshes a never-listed snapshot and answers what it stored (every tool
// `new`); route 169 confirms one for its hash and generation; a stale confirm changes nothing; the sync's read
// (`listConnections`) then says what the object holds.
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, ConnectionSummary, ConnectionTools, HubResult } from '../index/contract'
import { HOSTS } from '../../test/upstreams/mcp/wire'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-h' }
type Method = (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>
const connect = (exports as unknown as Record<'ConnectGateway', Record<string, Method>>).ConnectGateway
const actor = { kind: 'inhouse', memberId: 'mem_test_h' }
const OPEN = `https://${HOSTS.modern}/open/mcp`
const binding = { transport: 'https', path: 'none', destinations: { mcp: OPEN, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} }

describe('routes 168 and 169 through the gateway', () => {
  it('the stored snapshot, a confirm, a stale confirm refused, and the sync\'s read', async () => {
    expect((await connect.prepareConnection!(server, { actor, slug: 'wksnap', adminMaySignIn: false, binding })).ok).toBe(true)
    const ref = { actor, accountId: 'mcp:wksnap' }
    const first = (await connect.listConnectionTools!(server, ref)) as HubResult<ConnectionTools>
    expect(first.ok).toBe(true)
    const t = first.ok ? first.value : null
    expect(t!.list).toMatchObject({ complete: true })
    expect(t!.tools.map(x => [x.name, x.mode, x.hidden])).toEqual([['notes_search', 'new', null], ['notes_read', 'new', null], ['notes_write', 'new', null], ['region_lookup', 'new', null]])
    const read = t!.tools.find(x => x.name === 'notes_read')!
    const confirm = { ...ref, generation: t!.generation, ifRev: t!.policyRev, tools: [{ name: 'notes_read', defHash: read.defHash, mode: 'read' }] }
    expect(await connect.confirmConnectionTools!(server, confirm)).toEqual({ ok: true, value: { policyRev: t!.policyRev + 1 } })
    // The same confirm again: its revision moved, so it's refused and nothing changes.
    expect(await connect.confirmConnectionTools!(server, confirm)).toMatchObject({ ok: false, error: { code: 'connect_stale' } })
    const listed = (await connect.listConnections!(server)) as HubResult<ConnectionSummary[]>
    const mine = listed.ok ? listed.value.find(c => c.accountId === 'mcp:wksnap') : undefined
    expect(mine).toMatchObject({ state: 'live', policyRev: t!.policyRev + 1 })
    expect(mine!.tools.find(x => x.name === 'notes_read')).toMatchObject({ mode: 'read', hidden: null, defHash: read.defHash })
    await connect.removeConnection!(server, ref)
  })
})
