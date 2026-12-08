// BrandAgent's connections sync: when it runs and that it never fails what it runs beside. Ways it
// can fail: the sweep runs it every minute (or never again after a failure); a hub outage throws into the sweep or the
// start; a failure goes unlogged.
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTIONS_SYNC_EVERY_MS, sweepToolConnections, syncToolConnections } from './connections-sync.ts'

const T = 1_800_000_000_000

/** The object's `flags` table, as the sweep reads and writes it. */
function fakeSql() {
  const flags = new Map<string, number>()
  const sql = {
    exec(query: string, ...args: unknown[]) {
      if (query.startsWith('SELECT')) {
        const v = flags.get(args[0] as string)
        return { toArray: () => (v === undefined ? [] : [{ value: v }]) }
      }
      flags.set(args[0] as string, args[1] as number)
      return { toArray: () => [] }
    },
  }
  return { sql: sql as unknown as SqlStorage, flags }
}

const hubWith = (answer: () => Promise<unknown>) => {
  let asked = 0
  return { hub: { listConnections: async () => { asked++; return answer() } }, asked: () => asked }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('syncToolConnections', () => {
  it('it syncs; a refusal or a throw resolves `failed` and is logged once, by its code or error name', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = hubWith(async () => ({ ok: true, value: [] }))
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: ok.hub }, 'run_start', () => {})).toBe('synced')
    expect(ok.asked()).toBe(1)
    const refused = hubWith(async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } }))
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: refused.hub }, 'sweep', () => {})).toBe('failed')
    const thrown = hubWith(async () => { throw new Error('hub gone') })
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: thrown.hub }, 'run_start', () => {})).toBe('failed')
    expect(errors.mock.calls.map(c => c[0])).toEqual([
      { event: 'tool_connections_sync_failed', why: 'sweep', requestId: expect.any(String), code: 'upstream_unavailable' },
      { event: 'tool_connections_sync_failed', why: 'run_start', requestId: expect.any(String), code: 'upstream_unavailable' },
    ])
  })
})

describe('the live notice', () => {
  it('a sync that wrote tells the sockets tools and notifications, once; one that wrote nothing tells nobody', async () => {
    const slug = `ls${Math.random().toString(36).slice(2, 8)}`
    const listed = { accountId: `mcp:${slug}`, slug, generation: 1, policyRev: 1, transport: 'https', path: 'none', connector: null, trusted: false, paused: false, state: 'needs_review', list: null, tools: [], owner: null }
    const hub = hubWith(async () => ({ ok: true, value: [listed] }))
    const changed = vi.fn()
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: hub.hub }, 'sweep', changed)).toBe('synced')
    expect(changed.mock.calls).toEqual([[['tools', 'notifications']]])
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: hub.hub }, 'sweep', changed)).toBe('synced')
    expect(changed).toHaveBeenCalledOnce()
  })
})

describe('sweepToolConnections', () => {
  it('runs at most every 5 minutes, a failed run included; the first pass runs at once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { sql } = fakeSql()
    let fail = true
    const h = hubWith(async () => (fail ? { ok: false, error: { code: 'internal', message: 'x' } } : { ok: true, value: [] }))
    const e = { DB: env.DB, HUB_CONNECT: h.hub }
    expect(await sweepToolConnections(sql, e, T, () => {})).toBe('failed')
    expect(await sweepToolConnections(sql, e, T + 60_000, () => {})).toBe('not_due')
    expect(await sweepToolConnections(sql, e, T + CONNECTIONS_SYNC_EVERY_MS - 1, () => {})).toBe('not_due')
    fail = false
    expect(await sweepToolConnections(sql, e, T + CONNECTIONS_SYNC_EVERY_MS, () => {})).toBe('synced')
    expect(h.asked()).toBe(2)
  })
})
