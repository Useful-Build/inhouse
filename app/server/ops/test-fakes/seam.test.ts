// The test-fakes seam (Stage 1 M5-F) and its first op, `clock`. The seam through route 76's whole /api path (the real route
// table, access matrix and sign-in) and through `runTestFakes`; the clock op on the real D1. Ways it can fail, written
// down first:
//  1. a seam op is unreachable, or reachable outside the test build, or by a person (the route's own guards cover it);
//  2. an op's name collides with a built-in op or another seam op (the built-in would be shadowed, or the seam's lost);
//  3. a malformed seam op body (an unknown field or action, a value out of range) isn't a 400, or acts anyway;
//  4. the clock isn't what a test set: `set` doesn't freeze it, `advance` moves from the wrong base, `clear` leaves it frozen,
//     the hook's `reset` leaves it behind, or a stale row (a spec that died) freezes every later run;
//  5. server code that asks for the brand's now (`testClockNow`) gets the frozen reading outside the test build, or real
//     time inside it with a clock set; a row it can't read is silently treated as real time.
// Expected values are literals written here, never read from the code under test.
import { env as baseEnv } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../api.ts'
import type { ApiParts } from '../../api.ts'
import { routes } from '../../routes.ts'
import { accessMatrix } from '../../access-matrix.ts'
import { authenticate, checkAccess, checkOrigin } from '../../auth/index.ts'
import { mintPerson, mintService } from '../../auth/test-issuer-mint.ts'
import { BRAND, RELEASE_ID, TEAM, authEnv, fakeStores, issuer } from '../../testing/auth-fixtures.ts'
import type { Issuer } from '../../testing/auth-fixtures.ts'
import { clearTestClock, readTestClock, setTestClock, TEST_CLOCK_KEY, TEST_CLOCK_MAX_MS, TEST_CLOCK_OWNER, TEST_CLOCK_TTL_MS, testClockNow } from '@test-controls'
import { testClockNow as offNow, setTestClock as offSet } from '../test-controls-off.ts'
import { compiledIn, testFakesHandler } from '../fakes-hook.ts'
import { runTestFakes, type TestFakesEnv } from '../test-fakes.ts'
import type { Route } from '../../routes.ts'
import { FAKES_OPS, fakesOpFor } from './index.ts'

const db = (baseEnv as unknown as { DB: D1Database }).DB
const env: TestFakesEnv = { DB: db, HUB_CONNECT: { testFakes: async () => ({ ok: true, value: { reset: true } }) } }
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
const quiet = () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}
const clockOp = (body: Record<string, unknown>) => runTestFakes({ op: 'clock', ...body }, env)
const rowText = async () => (await db.prepare('SELECT value_json FROM settings WHERE owner = ? AND key = ?').bind(TEST_CLOCK_OWNER, TEST_CLOCK_KEY).first<{ value_json: string }>())?.value_json ?? null

beforeEach(async () => {
  quiet()
  await clearTestClock(db)
})

let good: Issuer
beforeAll(async () => { good = await issuer() })
function route76(mode: { compiled: boolean; flag: string | undefined }) {
  const s = fakeStores({ people: { member: { role: 'member' }, admin: { role: 'admin' } }, grant: null })
  const table: readonly Route[] = routes.map(r => (r.method === 'POST' && r.pattern === '/api/ops/test-fakes' ? { ...r, handler: testFakesHandler(mode.compiled) } : r))
  const parts: ApiParts = { authenticate: (r, e, st, n, id) => authenticate(r, e, st, n, id, good.keys), checkOrigin, checkAccess, stores: () => s.stores, routes: table, accessMatrix }
  const e = { ...baseEnv, ...authEnv() } as Env & { INHOUSE_TEST_BUILD?: string }
  if (mode.flag === undefined) delete e.INHOUSE_TEST_BUILD
  else e.INHOUSE_TEST_BUILD = mode.flag
  return (init: RequestInit) => api(parts, new Request(`${BRAND.origin}/api/ops/test-fakes`, { method: 'POST', ...init }), e, ctx, 'req-1')
}
const release = async () => ({ 'Cf-Access-Jwt-Assertion': await mintService({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, clientId: RELEASE_ID }), Origin: BRAND.origin, 'Content-Type': 'application/json' })
const admin = async () => ({ 'Cf-Access-Jwt-Assertion': await mintPerson({ key: good.key.privateJwk, iss: TEAM, aud: BRAND.aud, sub: 'admin', email: 'admin@example.test' }), Origin: BRAND.origin, 'Content-Type': 'application/json' })

describe('the clock op through route 76 (failures 1 and 3)', () => {
  it('release token, test build, switched on: a set answers the frozen reading; the reading is in D1', async () => {
    const res = await route76({ compiled: true, flag: '1' })({ headers: await release(), body: JSON.stringify({ op: 'clock', action: 'set', atMs: 1_700_000_000_000 }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ nowMs: 1_700_000_000_000, frozen: true })
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' })).toBe(1_700_000_000_000)
  })

  it('outside the test build (product build, or compiled in and not switched on): 404 and nothing set; a person: 403', async () => {
    for (const mode of [{ compiled: false, flag: '1' }, { compiled: true, flag: undefined }, { compiled: true, flag: '0' }]) {
      const res = await route76(mode)({ headers: await release(), body: JSON.stringify({ op: 'clock', action: 'set', atMs: 5 }) })
      expect(res.status, JSON.stringify(mode)).toBe(404)
    }
    expect(await rowText()).toBeNull()
    expect((await route76({ compiled: true, flag: '1' })({ headers: await admin(), body: JSON.stringify({ op: 'clock', action: 'set', atMs: 5 }) })).status).toBe(403)
    expect(await rowText()).toBeNull()
    expect(compiledIn(true, false)).toBe(true)
  })

  it('a malformed clock body is 400 invalid and changes nothing', async () => {
    await clockOp({ action: 'set', atMs: 1000 })
    const before = await rowText()
    for (const body of [
      { action: 'tick' }, { action: 'get', extra: 1 }, { action: 'set' }, { action: 'set', atMs: -1 }, { action: 'set', atMs: 1.5 },
      { action: 'set', atMs: TEST_CLOCK_MAX_MS + 1 }, { action: 'set', atMs: '5' }, { action: 'advance', byMs: -1 }, { action: 'advance' },
      { action: 'advance', byMs: 366 * 24 * 3_600_000 + 1 }, { action: 'clear', atMs: 1 }, {},
    ]) {
      const r = await clockOp(body)
      expect(r.status, JSON.stringify(body)).toBe(400)
      expect(r.body, JSON.stringify(body)).toMatchObject({ error: { code: 'invalid' } })
    }
    expect(await rowText()).toBe(before)
  })
})

describe('the clock (failure 4)', () => {
  it('set freezes it where asked; get reads it back; the real clock keeps going beside it', async () => {
    const set = await clockOp({ action: 'set', atMs: 1_700_000_000_000 })
    expect(set).toMatchObject({ status: 200, body: { nowMs: 1_700_000_000_000, frozen: true } })
    const a = (await clockOp({ action: 'get' })).body as { nowMs: number; frozen: boolean; realMs: number }
    expect(a).toMatchObject({ nowMs: 1_700_000_000_000, frozen: true })
    expect(a.realMs).toBeGreaterThan(1_700_000_000_000 + 1)
  })

  it('advance moves a frozen clock on by exactly byMs, each time, from where it stands', async () => {
    await clockOp({ action: 'set', atMs: 1_000_000 })
    expect((await clockOp({ action: 'advance', byMs: 3_600_000 })).body).toMatchObject({ nowMs: 4_600_000, frozen: true })
    expect((await clockOp({ action: 'advance', byMs: 0 })).body).toMatchObject({ nowMs: 4_600_000 })
    expect((await clockOp({ action: 'advance', byMs: 86_400_000 })).body).toMatchObject({ nowMs: 91_000_000 })
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' })).toBe(91_000_000)
  })

  it('advance with no clock set starts from real time and freezes there', async () => {
    const before = Date.now()
    const r = (await clockOp({ action: 'advance', byMs: 7_200_000 })).body as { nowMs: number; frozen: boolean }
    expect(r.frozen).toBe(true)
    expect(r.nowMs).toBeGreaterThanOrEqual(before + 7_200_000)
    expect(r.nowMs).toBeLessThanOrEqual(Date.now() + 7_200_000)
  })

  it('an advance past the largest date is refused and leaves the clock where it was', async () => {
    await clockOp({ action: 'set', atMs: TEST_CLOCK_MAX_MS - 10 })
    const r = await clockOp({ action: 'advance', byMs: 11 })
    expect(r).toMatchObject({ status: 400, body: { error: { code: 'invalid', detail: 'byMs' } } })
    expect((await clockOp({ action: 'get' })).body).toMatchObject({ nowMs: TEST_CLOCK_MAX_MS - 10 })
  })

  it('clear is real time again: not frozen, the row gone', async () => {
    await clockOp({ action: 'set', atMs: 5 })
    const r = (await clockOp({ action: 'clear' })).body as { nowMs: number; frozen: boolean; realMs: number }
    expect(r.frozen).toBe(false)
    expect(Math.abs(r.nowMs - r.realMs)).toBeLessThan(5_000)
    expect(await rowText()).toBeNull()
  })

  it('the hook\'s reset clears it too (after the hub\'s own reset), and a hub that refuses the reset leaves it', async () => {
    await clockOp({ action: 'set', atMs: 5 })
    const refused = await runTestFakes({ op: 'reset' }, { DB: db, HUB_CONNECT: { testFakes: async () => ({ ok: false, error: { code: 'internal', message: 'x' } }) } })
    expect(refused.status).toBe(502)
    expect(await rowText()).not.toBeNull()
    expect((await runTestFakes({ op: 'reset' }, env)).status).toBe(200)
    expect(await rowText()).toBeNull()
  })

  it('a row older than an hour of real time is ignored (a spec that died before its teardown)', async () => {
    const real = Date.now()
    await setTestClock(db, 5, real - TEST_CLOCK_TTL_MS - 1)
    expect(await readTestClock(db, real)).toBeNull()
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' }, real)).toBe(real)
    await setTestClock(db, 5, real - TEST_CLOCK_TTL_MS)
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' }, real)).toBe(5)
  })
})

describe('what reads the clock (failure 5)', () => {
  it('without a clock set it is real time; outside the test build it is real time whatever is stored, and reads nothing', async () => {
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' }, 123)).toBe(123)
    await clockOp({ action: 'set', atMs: 5 })
    expect(await testClockNow(db, {}, 123)).toBe(123)
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '0' }, 123)).toBe(123)
    expect(await testClockNow(db, { INHOUSE_TEST_BUILD: '1' }, 123)).toBe(5)
    // The off stand-in (every other build): real time, and no way to set one.
    expect(await offNow(db, { INHOUSE_TEST_BUILD: '1' }, 123)).toBe(123)
    expect(() => offSet(db, 5)).toThrow('not in this build')
  })

  it('a row that is not a clock fails loud, never real time', async () => {
    for (const bad of ['not json', '{}', '{"atMs":-1,"setAtMs":1}', '{"atMs":1.5,"setAtMs":1}', `{"atMs":${TEST_CLOCK_MAX_MS + 1},"setAtMs":1}`, '{"atMs":5}', 'null', '"x"']) {
      await db.prepare(
        `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES (?, ?, ?, 1, 0, 'x', 'x')
         ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json`,
      ).bind(TEST_CLOCK_OWNER, TEST_CLOCK_KEY, bad).run()
      await expect(testClockNow(db, { INHOUSE_TEST_BUILD: '1' }, 123), bad).rejects.toThrow('test clock')
    }
  })

  it('the row is owned by test-control, so no person or brand setting is touched', async () => {
    const before = (await db.prepare("SELECT count(*) AS n FROM settings WHERE owner <> 'test-control'").first<{ n: number }>())!.n
    await clockOp({ action: 'set', atMs: 5 })
    await clockOp({ action: 'advance', byMs: 5 })
    await clockOp({ action: 'clear' })
    expect((await db.prepare("SELECT count(*) AS n FROM settings WHERE owner <> 'test-control'").first<{ n: number }>())!.n).toBe(before)
  })
})

describe('the seam (failure 2)', () => {
  // The hook's built-in ops, written out: a seam op may never take one of these names.
  const BUILT_IN = ['state', 'reset', 'set', 'alarm', 'var', 'seed', 'authorize', 'ext', 'hub', 'notify', 'prompt', 'systemNotice', 'logs', 'transcripts', 'items', 'egress', 'ceiling', 'action']

  it('lists the clock op, with unique names, none a built-in\'s', () => {
    const names = FAKES_OPS.map(o => o.name)
    expect(names).toContain('clock')
    expect(new Set(names).size).toBe(names.length)
    for (const n of BUILT_IN) expect(fakesOpFor(n), n).toBeUndefined()
    expect(fakesOpFor('clock')?.name).toBe('clock')
  })

  it('the built-in ops still answer as before (a hub op is forwarded, a built-in op is validated by its own schema)', async () => {
    expect(await runTestFakes({ op: 'var', name: 'SLACK_PRIVATE_SEARCH', value: 'on' }, env)).toEqual({ status: 200, body: { reset: true } })
    expect(await runTestFakes({ op: 'prompt', extra: 1 }, env)).toMatchObject({ status: 400, body: { error: { code: 'invalid' } } })
    expect(await runTestFakes({ op: 'nope' }, env)).toMatchObject({ status: 400, body: { error: { code: 'invalid' } } })
  })

  it('an op nobody registered is a 400, and a seam op runs once, with the env the hook has', async () => {
    expect(await runTestFakes({ op: 'clockwork' }, env)).toMatchObject({ status: 400 })
    const log = vi.spyOn(console, 'log')
    log.mockClear()
    await clockOp({ action: 'get' })
    expect(log.mock.calls.filter(([e]) => (e as { event?: unknown })?.event === 'test_fakes')).toEqual([[{ event: 'test_fakes', op: 'clock', canary: 'inhouse-test-fakes-canary-6b2f90d4' }]])
  })
})
