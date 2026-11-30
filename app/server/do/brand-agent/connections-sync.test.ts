// BrandAgent's connections sync (Stage 1 M4-H, N35): when it runs and that it never fails what it runs beside. Ways it
// can fail: it asks the hub in a build where connections are off; the sweep runs it every minute (or never again after a
// failure); a hub outage throws into the sweep or the start; a failure goes unlogged.
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTIONS_SYNC_EVERY_MS, sweepToolConnections, syncToolConnections } from './connections-sync.ts'

const T = 1_800_000_000_000
// The kill switch's paths: `constant: false` stands in for `CONNECTIONS_ON` off (switch.ts), now that it's on.
const ON = { testBuild: true, constant: false }
const OFF = { testBuild: false, constant: false }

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
  it('off in this build (a product build, whatever its env says): the hub is never asked', async () => {
    const h = hubWith(async () => ({ ok: true, value: [] }))
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: h.hub, INHOUSE_TEST_BUILD: '1' }, 'run_start', OFF)).toBe('off')
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: h.hub }, 'run_start', ON)).toBe('off')
    expect(h.asked()).toBe(0)
  })

  it('on: it syncs; a refusal or a throw resolves `failed` and is logged once, by its code or error name', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ok = hubWith(async () => ({ ok: true, value: [] }))
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: ok.hub, INHOUSE_TEST_BUILD: '1' }, 'run_start', ON)).toBe('synced')
    expect(ok.asked()).toBe(1)
    const refused = hubWith(async () => ({ ok: false, error: { code: 'upstream_unavailable', message: 'x' } }))
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: refused.hub, INHOUSE_TEST_BUILD: '1' }, 'sweep', ON)).toBe('failed')
    const thrown = hubWith(async () => { throw new Error('hub gone') })
    expect(await syncToolConnections({ DB: env.DB, HUB_CONNECT: thrown.hub, INHOUSE_TEST_BUILD: '1' }, 'run_start', ON)).toBe('failed')
    expect(errors.mock.calls.map(c => c[0])).toEqual([
      { event: 'tool_connections_sync_failed', why: 'sweep', requestId: expect.any(String), code: 'upstream_unavailable' },
      { event: 'tool_connections_sync_failed', why: 'run_start', requestId: expect.any(String), code: 'upstream_unavailable' },
    ])
  })
})

describe('sweepToolConnections', () => {
  it('off in this build: writes nothing to the object and asks nothing (#788)', async () => {
    const { sql, flags } = fakeSql()
    const h = hubWith(async () => ({ ok: true, value: [] }))
    expect(await sweepToolConnections(sql, { DB: env.DB, HUB_CONNECT: h.hub, INHOUSE_TEST_BUILD: '1' }, T, OFF)).toBe('off')
    expect(flags.size).toBe(0)
    expect(h.asked()).toBe(0)
  })

  it('runs at most every 5 minutes, a failed run included; the first pass runs at once', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { sql } = fakeSql()
    let fail = true
    const h = hubWith(async () => (fail ? { ok: false, error: { code: 'internal', message: 'x' } } : { ok: true, value: [] }))
    const e = { DB: env.DB, HUB_CONNECT: h.hub, INHOUSE_TEST_BUILD: '1' }
    expect(await sweepToolConnections(sql, e, T, ON)).toBe('failed')
    expect(await sweepToolConnections(sql, e, T + 60_000, ON)).toBe('not_due')
    expect(await sweepToolConnections(sql, e, T + CONNECTIONS_SYNC_EVERY_MS - 1, ON)).toBe('not_due')
    fail = false
    expect(await sweepToolConnections(sql, e, T + CONNECTIONS_SYNC_EVERY_MS, ON)).toBe('synced')
    expect(h.asked()).toBe(2)
  })
})
