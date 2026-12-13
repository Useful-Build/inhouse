// Route 176 (a connected tool's own icon) and the Tools list's background ask, with a fake ConnectGateway. Ways they can
// fail, written down first:
//  1. someone who may not read the tool loads its icon, or the answer tells them apart from an unknown id (a personal
//     connection's icon to another person, a stale hash, an id that names nothing);
//  2. the bytes go out with a type the browser could sniff or run (no pinned type, no `nosniff`, no sandbox), or the year
//     of caching the hash allows is lost to the site's `no-store`;
//  3. the list asks for an icon a bundled logo already covers, or doesn't ask for one that's missing or a month old, or
//     an old hub's refusal is logged as a failure.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ConnectGateway, ConnectionIconAnswer, HubResult } from '../../../hub/index/contract.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { checkAccess } from '../../auth/matrix.ts'
import type { Principal } from '../../auth/principal.ts'
import { openStores } from '../../db/stores.ts'
import { ctx, person, personPrincipal } from '../../db/test-support.ts'
import { SECURITY_HEADERS, keepPhotoHeaders } from '../../http.ts'
import { withSecurityHeaders } from '../../../shared/security-headers.ts'
import { askIcons, getConnectionIcon } from './icon.ts'

const stores = openStores(env)
const T = 1_800_000_000_000
const HASH = '0123456789abcdef'
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]

type Gateway = Pick<ConnectGateway, 'connectionIcon' | 'refreshConnectionIcon'>
afterEach(() => vi.restoreAllMocks())

/** A hub holding one icon for `mcp:desk`, answered only to `owner` when it's personal (as the hub's `mayUse`). */
function fakeHub(init: { owner?: string; refresh?: (id: string) => Promise<HubResult<{ refreshed: boolean; icon: string | null }>> } = {}) {
  const calls: { method: string; req: { actor: { memberId: string }; accountId: string; hash?: string } }[] = []
  const hub: Gateway = {
    async connectionIcon(_scope, req): Promise<HubResult<ConnectionIconAnswer>> {
      calls.push({ method: 'connectionIcon', req })
      if (req.accountId !== 'mcp:desk' || req.hash !== HASH || (init.owner !== undefined && req.actor.memberId !== init.owner)) return { ok: false, error: { code: 'unknown_tool', message: 'unknown tool: icon' } }
      return { ok: true, value: { type: 'png', data: btoa(String.fromCharCode(...PNG)) } }
    },
    async refreshConnectionIcon(_scope, req) {
      calls.push({ method: 'refreshConnectionIcon', req })
      return init.refresh ? init.refresh(req.accountId) : { ok: true, value: { refreshed: true, icon: null } }
    },
  }
  return { hub, calls }
}

let admin: Principal
let member: Principal
let other: Principal
beforeAll(async () => {
  const k = Math.random().toString(36).slice(2, 8)
  admin = personPrincipal(await person(stores, { email: `a-${k}@example.test`, subject: `a-${k}`, role: 'admin' }), 'admin')
  member = personPrincipal(await person(stores, { email: `m-${k}@example.test`, subject: `m-${k}`, role: 'member' }), 'member')
  other = personPrincipal(await person(stores, { email: `o-${k}@example.test`, subject: `o-${k}`, role: 'member' }), 'member')
})
const idOf = (p: Principal) => ('memberId' in p ? p.memberId : '')

const load = (hub: Gateway, p: Principal, params: { id?: string; hash?: string } = {}) => {
  const { c } = ctx(stores, p, { method: 'GET', path: '', params: { id: params.id ?? 'mcp:desk', hash: params.hash ?? HASH }, nowMs: T })
  return getConnectionIcon({ ...c, env: { HUB_CONNECT: hub } } as unknown as Parameters<typeof getConnectionIcon>[0])
}
/** The answer as the API sends it: the site headers, then the route's own kept (api.ts's last step). */
const wrapped = (res: Response) => keepPhotoHeaders(res, withSecurityHeaders(SECURITY_HEADERS, res))

describe('who may load a connected tool\'s icon (failure 1)', () => {
  it('the matrix: a Member and an Admin, as for the tool\'s own tools', () => {
    const row = accessMatrix.find(x => x.method === 'GET' && x.pattern === '/api/tools/connections/:id/icon/:hash')!
    expect(row.allow).toEqual(['member', 'admin'])
    expect(checkAccess(member, row, undefined, T)).toEqual({ ok: true })
    expect(checkAccess(admin, row, undefined, T)).toEqual({ ok: true })
  })

  it('a Member and an Admin load it, each asking the hub as themselves', async () => {
    const f = fakeHub()
    expect((await load(f.hub, member)).status).toBe(200)
    expect((await load(f.hub, admin)).status).toBe(200)
    expect(f.calls.map(c => c.req)).toEqual([
      { actor: { memberId: idOf(member) }, accountId: 'mcp:desk', hash: HASH },
      { actor: { memberId: idOf(admin) }, accountId: 'mcp:desk', hash: HASH },
    ])
  })

  it('another person\'s personal connection, a stale hash and an unknown id all answer the same 404', async () => {
    const f = fakeHub({ owner: idOf(member) })
    expect((await load(f.hub, member)).status).toBe(200)
    const answers = [await load(f.hub, other), await load(f.hub, member, { hash: 'fedcba9876543210' }), await load(f.hub, member, { id: 'mcp:nothere' })]
    const bodies = await Promise.all(answers.map(async r => [r.status, await r.text()]))
    expect(bodies).toEqual([[404, '{"error":{"code":"not_found"}}'], [404, '{"error":{"code":"not_found"}}'], [404, '{"error":{"code":"not_found"}}']])
  })

  it('a connection not set up yet (`not_configured`) is the same 404, never a 409 for an image', async () => {
    const hub: Gateway = { ...fakeHub().hub, connectionIcon: async () => ({ ok: false, error: { code: 'not_configured', message: 'not configured' } }) }
    const res = await load(hub, member)
    expect([res.status, await res.text()]).toEqual([404, '{"error":{"code":"not_found"}}'])
  })

  it('a malformed id or hash is 404 and asks nothing', async () => {
    const f = fakeHub()
    for (const params of [{ id: 'desk' }, { hash: 'ABCDEF0123456789' }, { hash: '0123' }, { hash: `${HASH}0` }]) expect((await load(f.hub, admin, params)).status).toBe(404)
    expect(f.calls).toEqual([])
  })
})

describe('the bytes and their headers (failure 2)', () => {
  it('the type the hub proved, nosniff, a sandbox and a year of private caching survive the site\'s headers', async () => {
    const res = wrapped(await load(fakeHub().hub, member))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('cache-control')).toBe('private, max-age=31536000, immutable')
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual(PNG)
  })

  it('an answer outside the hub\'s own shape is never served', async () => {
    for (const value of [{ type: 'svg', data: btoa('<svg/>') }, { type: 'png', data: '%%%' }, { type: 'png', data: '' }]) {
      const hub: Gateway = { ...fakeHub().hub, connectionIcon: async () => ({ ok: true, value: value as ConnectionIconAnswer }) }
      expect((await load(hub, admin)).status).toBe(502)
    }
  })
})

describe('the Tools list asks for missing icons in the background (failure 3)', () => {
  const run = (hub: Gateway | undefined, p: Principal, listed: Parameters<typeof askIcons>[2]) => {
    const waited: Promise<unknown>[] = []
    const c = { ctx: { waitUntil: (w: Promise<unknown>) => { waited.push(w) } } as unknown as ExecutionContext, requestId: 'req-icons', principal: p }
    askIcons(c, hub, listed)
    return Promise.all(waited)
  }

  it('asks for each connection the hub says is due (none yet, or an old one); never one a bundled logo covers, one not due, or a paused one (the hub never says due)', async () => {
    const f = fakeHub()
    await run(f.hub, member, [{ id: 'mcp:a', iconDue: true }, { id: 'mcp:b', logo: 'notion', iconDue: true }, { id: 'mcp:c', icon: HASH }, { id: 'mcp:d', icon: HASH, iconDue: true }, { id: 'mcp:e' }])
    expect(f.calls).toEqual([
      { method: 'refreshConnectionIcon', req: { actor: { memberId: idOf(member) }, accountId: 'mcp:a' } },
      { method: 'refreshConnectionIcon', req: { actor: { memberId: idOf(member) }, accountId: 'mcp:d' } },
    ])
  })

  it('an old hub (`not_built`) is no icon, quietly; any other refusal or a throw is logged with its code only', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answers: Record<string, () => Promise<HubResult<{ refreshed: boolean; icon: string | null }>>> = {
      'mcp:old': async () => ({ ok: false, error: { code: 'not_built', message: 'not built yet' } }),
      'mcp:down': async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'down' } }),
      'mcp:throws': async () => { throw new Error('rpc gone') },
    }
    const f = fakeHub({ refresh: id => answers[id]!() })
    await run(f.hub, admin, [{ id: 'mcp:old', iconDue: true }, { id: 'mcp:down', iconDue: true }, { id: 'mcp:throws', iconDue: true }])
    expect(logged.mock.calls.map(([e]) => (e as { event: string; code?: string }).code ?? (e as { event: string }).event)).toEqual(['upstream_unavailable', 'tool_icon_refresh_failed'])
  })

  it('nothing is asked with no hub bound or nothing wanted', async () => {
    const f = fakeHub()
    await run(undefined, admin, [{ id: 'mcp:a', iconDue: true }])
    await run(f.hub, admin, [{ id: 'mcp:b', logo: 'notion' }, { id: 'mcp:c' }])
    expect(f.calls).toEqual([])
  })
})
