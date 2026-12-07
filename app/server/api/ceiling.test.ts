// Routes 150 and 151 on real D1 in the Workers runtime. Ways they can fail, written down first:
//  1. a member changes or reads the ceiling (past the matrix too), or an admin can't change it;
//  2. a change goes through while the kill switch is off (`CEILING_EDIT_ON` false: the test build's switch not compiled in,
//     or compiled in but not switched on, or the eval build, which runs with the switch on), through the route or
//     straight through the store; or, with the constant on, an admin or the Inhouse team can't change the
//     ceiling in a deployable build, or the page's `can.edit` says otherwise;
//  3. a change made against a stale `rev` (or a "create" for a row that exists) changes anything or writes a line;
//  4. lowering a value doesn't raise `lowered_rev`, or raising one does (an old grant would come back to life);
//  5. a change and its `ceiling.changed` line don't land together (one without the other), or the line's old and new
//     values aren't the row's;
//  6. the list leaves out an operation, shows a row it doesn't have as on, or tells someone they may edit who can't; an
//     operation added to the table without its words here fails the whole read, or a money
//     operation's limit isn't said in the connected shop's currency;
//  7. two changes racing at one `rev` both apply: the writer's own `ifRev` guard, inside the statement, is all that
//     holds once the store's read has passed;
//  8. an Admin demoted or removed while a change is on its way still changes a row, writes its line, or is shown the
//     row as it is now (a 409) instead of a plain refusal.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { CeilingListSchema, CeilingRowSchema } from '../../shared/contract/ceiling.ts'
import type { CeilingRow, CeilingValues } from '../../shared/contract/ceiling.ts'
import { accessMatrix } from '../access-matrix.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import type { AuditHook } from '../db/audit.ts'
import { openStores } from '../db/stores.ts'
import { brokenAudit, ctx, lastLineId, linesSince, personPrincipal } from '../db/test-support.ts'
import { stmt } from '../db/sql.ts'
import { CEILING_OPERATIONS, operationData } from '../../shared/packs/installed.ts'
import { account, resetPermissions } from '../permissions/test-support.ts'
import { ceilingAtRev, setCeilingStmt } from '../permissions/ceiling.ts'
import { ceilingHandlers } from './ceiling.ts'
import { CEILING_EDIT_ON, ceilingStore } from './ceiling-store.ts'
import type { CeilingBuild } from './ceiling-store.ts'

const db = env.DB
const stores = openStores(env)
const NOW = 1_800_000_000_000
const IH = 'm_ceiling_ih'
const inhouse: Principal = { kind: 'inhouse', memberId: IH, subject: 's_ih', requestId: 'r', expMs: 4_102_444_800_000 }
const AD = 'm_ceiling_admin'
const admin = personPrincipal(AD, 'admin')
const member = personPrincipal('m_ceiling_member', 'member')

/** A build as compiled (the defines the store reads), its env's switch, and `constant` standing in for `CEILING_EDIT_ON` (unset: the real one). */
type Build = CeilingBuild & { flag: string | undefined; constant?: boolean }
/** The test build compiled in and switched on: where the specs change the ceiling (editing is on in every build). */
const ON: Build = { testBuild: true, evalBuild: false, flag: '1' }
/** A deployable build with nothing switched on in its env: only the constant decides. */
const DEPLOYED: Build = { testBuild: false, evalBuild: false, flag: undefined }
/** The stores of a build: the ceiling's store stands in for that build's defines, env and constant. */
const storesFor = (build: Build, hook?: AuditHook) =>
  ({ ...openStores(env, hook), ceiling: ceilingStore({ db, hook, env: build.flag === undefined ? {} : { INHOUSE_TEST_BUILD: build.flag }, build, ...(build.constant === undefined ? {} : { constant: build.constant }) }) })
const h = ceilingHandlers()

function call(p: Principal, init: { method?: 'GET' | 'PUT'; operation?: string; body?: unknown }, build: Build = ON, hook?: AuditHook) {
  const path = init.operation === undefined ? '/api/ceiling' : `/api/ceiling/${init.operation}`
  const { c } = ctx(storesFor(build, hook), p, { method: init.method ?? 'GET', path, body: init.body, params: init.operation === undefined ? {} : { operation: init.operation }, nowMs: NOW })
  const hc = { ...c, env: {} } as Parameters<typeof h.get>[0]
  return (init.method === 'PUT' ? h.put : h.get)(hc)
}
const json = async (r: Response) => ({ status: r.status, body: (await r.json()) as Record<string, unknown> })

const TAG = 'shopify.order.tag_add'
const values = (o: Partial<CeilingValues> = {}): CeilingValues => ({ enabled: true, perDayMax: 200, unitsMax: 100, bulkThreshold: 5, batchMax: 500, ...o })
const put = (p: Principal, body: unknown, build: Build = ON, hook?: AuditHook) => call(p, { method: 'PUT', operation: TAG, body }, build, hook).then(json)
const dbRow = () => db.prepare('SELECT enabled, per_day_max, units_max, bulk_threshold, batch_max, lowered_rev, rev, updated_by, updated_at_ms FROM permission_ceiling WHERE operation = ?').bind(TAG).first()
const ceilingLines = async (since: number) => (await linesSince(db, since)).filter(l => l.action === 'ceiling.changed')

beforeEach(async () => {
  await resetPermissions(db)
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'inhouse', NULL, 'active', 'Inhouse', 0) ON CONFLICT (id) DO NOTHING").bind(IH).run()
  // Upserted back to an active Admin: a test below demotes or removes them.
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Admin', 0) ON CONFLICT (id) DO UPDATE SET role = 'admin', status = 'active'").bind(AD).run()
})

describe('who reaches the routes (failure 1)', () => {
  const row = (method: string, pattern: string) => accessMatrix.find(r => r.method === method && r.pattern === pattern)!
  it('the Inhouse team and admins read; a member is refused', () => {
    const get = row('GET', '/api/ceiling')
    expect(checkAccess(inhouse, get, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(admin, get, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(member, get, undefined, NOW)).toMatchObject({ refused: 'forbidden' })
  })
  it('admins and the Inhouse team write, with no support grant or object needed; a member is refused plain forbidden', () => {
    const w = row('PUT', '/api/ceiling/:operation')
    expect(checkAccess(inhouse, w, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(admin, w, undefined, NOW)).toEqual({ ok: true })
    expect(checkAccess(member, w, undefined, NOW)).toEqual({ refused: 'forbidden' })
  })
  it('a person who got past the matrix by a wiring bug fails loud and writes nothing', async () => {
    await expect(put(member, { ...values(), ifRev: null })).rejects.toThrow(/only an Admin or the Inhouse team/)
    expect(await dbRow()).toBeNull()
  })
})

describe('editing is on in every build since M3-J (failure 2)', () => {
  it('the constant ships true, so the stores as vitest compiles them (both defines false, no switch) have editing on', () => {
    expect(CEILING_EDIT_ON).toBe(true)
    expect(stores.ceiling.editOn()).toBe(true)
    expect(openStores({ ...env, INHOUSE_TEST_BUILD: '1' }).ceiling.editOn()).toBe(true)
  })
  const ANY: [string, Build][] = [
    ['the deployable build', DEPLOYED],
    ['the deployable build with the switch in its env', { testBuild: false, evalBuild: false, flag: '1' }],
    ['the eval build', { testBuild: true, evalBuild: true, flag: '1' }],
    ['the test build', ON],
  ]
  for (const [name, build] of ANY) {
    it(`${name}: an admin's change and the Inhouse team's each go through with their line; the list offers both the edit`, async () => {
      const since = await lastLineId(db)
      const made = await put(admin, { ...values(), ifRev: null }, build)
      expect(made.status).toBe(200)
      expect(await dbRow()).toMatchObject({ enabled: 1, per_day_max: 200, rev: 1, updated_by: AD })
      expect((await put(inhouse, { ...values({ perDayMax: 150 }), ifRev: 1 }, build)).status).toBe(200)
      expect(await dbRow()).toMatchObject({ per_day_max: 150, rev: 2, updated_by: IH })
      expect((await ceilingLines(since)).map(l => l.actor_id)).toEqual([AD, IH])
      for (const who of [admin, inhouse]) expect((await json(await call(who, {}, build))).body).toMatchObject({ can: { edit: true }, writesOff: false })
    })
  }
})

describe('the kill switch: `CEILING_EDIT_ON` false refuses every change in a product-shaped build (failure 2)', () => {
  const OFF: [string, Build][] = [
    ['the deployable build', { testBuild: false, evalBuild: false, flag: '1', constant: false }],
    ['the eval build (test issuer and switch on, but deployed)', { testBuild: true, evalBuild: true, flag: '1', constant: false }],
    ['the test build switched off', { testBuild: true, evalBuild: false, flag: undefined, constant: false }],
    ['the test build with another flag', { testBuild: true, evalBuild: false, flag: 'true', constant: false }],
  ]
  for (const [name, build] of OFF) {
    it(`${name}: refused writes_off, nothing written, no line; the list says so and offers no edit`, async () => {
      const since = await lastLineId(db)
      for (const who of [admin, inhouse]) {
        const r = await put(who, { ...values(), ifRev: null }, build)
        expect(r.status).toBe(403)
        expect(r.body).toEqual({ error: { code: 'forbidden', reason: 'writes_off' } })
        expect((await json(await call(who, {}, build))).body).toMatchObject({ can: { edit: false }, writesOff: true })
      }
      expect(await dbRow()).toBeNull()
      expect(await ceilingLines(since)).toEqual([])
    })
    it(`${name}: the store itself refuses, for any caller holding the stores (#520)`, async () => {
      const since = await lastLineId(db)
      const done = await storesFor(build).ceiling.set({ operation: TAG, ifRev: null, ...values() }, { actorId: IH, requestId: 'r-direct', nowMs: NOW })
      expect(done).toEqual({ writesOff: true })
      expect(await dbRow()).toBeNull()
      expect(await ceilingLines(since)).toEqual([])
    })
  }
})

describe('a change (failures 3 to 5)', () => {
  it('creates a row with ifRev null, then changes it at its rev; each change has its line with the old and new values', async () => {
    const since = await lastLineId(db)
    const made = await put(inhouse, { ...values(), ifRev: null })
    expect(made.status).toBe(200)
    expect(CeilingRowSchema.parse(made.body)).toMatchObject({ ...values(), operation: TAG, rev: 1, updatedBy: IH, updatedAt: { ms: NOW } })
    expect(await dbRow()).toMatchObject({ enabled: 1, per_day_max: 200, units_max: 100, lowered_rev: 1, rev: 1, updated_by: IH })
    const raised = await put(inhouse, { ...values({ perDayMax: 300 }), ifRev: 1 })
    expect(raised.status).toBe(200)
    expect(raised.body).toMatchObject({ perDayMax: 300, rev: 2 })
    const lines = await ceilingLines(since)
    expect(lines.map(l => [l.actor_id, JSON.parse(l.args_json)])).toEqual([
      [IH, { operation: TAG, old: null, new: values() }],
      [IH, { operation: TAG, old: values(), new: values({ perDayMax: 300 }) }],
    ])
  })

  it('a stale rev, or a create for a row that exists, changes nothing, writes no line and answers the row as it is', async () => {
    await put(inhouse, { ...values(), ifRev: null })
    const before = await dbRow()
    const since = await lastLineId(db)
    for (const ifRev of [null, 2, 7]) {
      const r = await put(inhouse, { ...values({ enabled: false }), ifRev })
      expect(r.status, String(ifRev)).toBe(409)
      expect((r.body.error as { code: string; current: CeilingRow }).code).toBe('conflict')
      expect(CeilingRowSchema.parse((r.body.error as { current: unknown }).current)).toMatchObject({ enabled: true, rev: 1 })
    }
    expect(await dbRow()).toEqual(before)
    expect(await ceilingLines(since)).toEqual([])
  })

  it('a rev given for an operation with no row is a conflict too, and creates nothing', async () => {
    const r = await put(inhouse, { ...values(), ifRev: 1 })
    expect(r.status).toBe(409)
    expect((r.body.error as { current: CeilingRow }).current).toMatchObject({ enabled: false, rev: null })
    expect(await dbRow()).toBeNull()
  })

  it('lowering any value raises lowered_rev once per change; raising or keeping one never does (failure 4)', async () => {
    await put(inhouse, { ...values(), ifRev: null })
    const lowered = async () => ((await dbRow()) as { lowered_rev: number }).lowered_rev
    let rev = 1
    const change = async (v: CeilingValues) => {
      const r = await put(inhouse, { ...v, ifRev: rev })
      expect(r.status, JSON.stringify(v)).toBe(200)
      rev += 1
    }
    const steps: [CeilingValues, number][] = [
      [values({ perDayMax: 199 }), 2], [values({ perDayMax: 400 }), 2], [values({ perDayMax: 400, unitsMax: 50 }), 3],
      [values({ perDayMax: 400, unitsMax: 50, bulkThreshold: 3 }), 4], [values({ perDayMax: 400, unitsMax: 50, bulkThreshold: 3, batchMax: 10 }), 5],
      [values({ perDayMax: 400, unitsMax: 50, bulkThreshold: 3, batchMax: 10 }), 5],
      [values({ enabled: false, perDayMax: 400, unitsMax: 50, bulkThreshold: 3, batchMax: 10 }), 6],
      [values({ enabled: true, perDayMax: 500, unitsMax: 60, bulkThreshold: 4, batchMax: 20 }), 6],
    ]
    for (const [v, want] of steps) {
      await change(v)
      expect(await lowered(), JSON.stringify(v)).toBe(want)
    }
  })

  it('a change whose line fails rolls back with it (failure 5)', async () => {
    await expect(put(inhouse, { ...values(), ifRev: null }, ON, brokenAudit)).rejects.toThrow()
    expect(await dbRow()).toBeNull()
  })

  it('refuses a key that names no operation (404) and values outside the bounds (400), writing nothing', async () => {
    const nobody = await json(await call(inhouse, { method: 'PUT', operation: 'shopify.order.delete_all', body: { ...values(), ifRev: null } }))
    expect(nobody.status).toBe(404)
    // The connected-tool write is a write operation with no place on the ceiling (one-door slice 4): 404, no row written.
    expect((await json(await call(inhouse, { method: 'PUT', operation: 'mcp.tool.call', body: { ...values({ unitsMax: 1 }), ifRev: null } }))).status).toBe(404)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM permission_ceiling WHERE operation = 'mcp.tool.call'").first<number>('n')).toBe(0)
    for (const bad of [{ ...values({ bulkThreshold: 6 }), ifRev: null }, { ...values({ batchMax: 501 }), ifRev: null }, { ...values({ perDayMax: 0 }), ifRev: null }, { ...values(), ifRev: null, extra: 1 }, values()]) {
      expect((await put(inhouse, bad)).status, JSON.stringify(bad)).toBe(400)
    }
    expect(await dbRow()).toBeNull()
  })
})

describe('the list (failure 6)', () => {
  it('names every operation in the table, off with its suggested values until it has a row', async () => {
    const r = await json(await call(admin, {}))
    expect(r.status).toBe(200)
    const list = CeilingListSchema.parse(r.body)
    expect(list.items.map(i => i.operation)).toEqual(CEILING_OPERATIONS)
    for (const i of list.items) expect(i, i.operation).toMatchObject({ enabled: false, rev: null, updatedAt: null, updatedBy: null, perDayMax: i.suggested.perDayMax, unitsMax: i.suggested.unitsMax })
    const tag = list.items.find(i => i.operation === TAG)!
    expect(tag).toMatchObject({ title: 'Add tags to orders', tool: 'Shopify', measure: { kind: 'count', label: 'orders' }, applies: { perDay: true, batch: true }, guardrails: [], approverKind: 'person', suggested: { perDayMax: 200, unitsMax: 100 } })
    const post = list.items.find(i => i.operation === 'slack.channel.post')!
    expect(post).toMatchObject({ tool: 'Slack', measure: { kind: 'count', label: 'posts' }, applies: { perDay: true, batch: false } })
  })

  it('reads 200 with every operation in the table, each with its own title, words and measure, as each viewer who may read', async () => {
    for (const who of [admin, inhouse]) {
      const r = await json(await call(who, {}))
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      const list = CeilingListSchema.parse(r.body)
      expect(list.items.map(i => i.operation)).toEqual(CEILING_OPERATIONS)
      for (const i of list.items) {
        const key = i.operation as (typeof CEILING_OPERATIONS)[number]
        const data = operationData(key)
        expect(i.title, key).toBe(data.title)
        expect(i.description.length, key).toBeGreaterThan(10)
        expect(i.measure.kind, key).toBe(data.limits.money ? 'money' : 'count')
        expect(i.applies, key).toEqual({ perDay: data.limits.perDay, batch: data.limits.batch })
      }
    }
    // Every operation in the table has a row on the page, so none can be missing its words (the typecheck holds the map).
    expect(CEILING_OPERATIONS).toEqual(expect.arrayContaining(['shopify.inventory.restock', 'shopify.inventory.reduce', 'shopify.refund.create']))
  })

  it("says a money operation's limits in the connected shop's currency, and in none while no store names one", async () => {
    const refund = async () => CeilingListSchema.parse((await json(await call(admin, {}))).body).items.find(i => i.operation === 'shopify.refund.create')!
    expect(await refund()).toMatchObject({ measure: { kind: 'money', currency: null }, guardrails: ['money', 'customer'], approverKind: 'admins', applies: { perDay: false, batch: false } })
    await account(db, 'shopify:store', 7_000)
    await db.prepare("UPDATE connector_accounts SET currency = 'EUR' WHERE account_id = 'shopify:store'").run()
    expect((await refund()).measure).toEqual({ kind: 'money', currency: 'EUR' })
    // A disconnected store's currency isn't the shop's any more.
    await db.prepare("UPDATE connector_accounts SET disconnected_at_ms = 8_000 WHERE account_id = 'shopify:store'").run()
    expect((await refund()).measure).toEqual({ kind: 'money', currency: null })
  })

  it('shows a row as it is, and offers editing to an admin and the Inhouse team while editing is on', async () => {
    await put(inhouse, { ...values({ perDayMax: 120 }), ifRev: null })
    const forAdmin = CeilingListSchema.parse((await json(await call(admin, {}))).body)
    expect(forAdmin.items.find(i => i.operation === TAG)).toMatchObject({ enabled: true, perDayMax: 120, rev: 1 })
    expect([forAdmin.can.edit, forAdmin.writesOff]).toEqual([true, false])
    const forTeam = CeilingListSchema.parse((await json(await call(inhouse, {}))).body)
    expect([forTeam.can.edit, forTeam.writesOff]).toEqual([true, false])
  })
})

describe("the writer's own rev guard (failure 7, #521)", () => {
  const at = { actorId: IH, nowMs: NOW }
  /** The route's batch for a change at `ifRev`: the line under `ceilingAtRev`, then the row, as the store sends them. */
  const batch = (ifRev: number | null, v: CeilingValues) => {
    const guard = ceilingAtRev(TAG, ifRev)
    const line = stmt(`INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) SELECT ?, ?, 'ceiling.changed', NULL, NULL, '{}', 'r-guard' WHERE ${guard.sql}`, NOW, IH, ...guard.params)
    return db.batch([line, setCeilingStmt({ operation: TAG, ...v, ifRev, ...at })].map(s => db.prepare(s.sql).bind(...s.params)))
  }

  it('a stale rev, or a create while a row exists, changes no row and writes no line in the statements themselves', async () => {
    await db.prepare(setCeilingStmt({ operation: TAG, ...values(), ...at }).sql).bind(...setCeilingStmt({ operation: TAG, ...values(), ...at }).params).run()
    const before = await dbRow()
    const since = await lastLineId(db)
    for (const ifRev of [null, 2, 0]) {
      const [line, row] = await batch(ifRev, values({ enabled: false, perDayMax: 1 }))
      expect([line!.meta.changes, row!.meta.changes], String(ifRev)).toEqual([0, 0])
    }
    expect(await dbRow()).toEqual(before)
    expect(await linesSince(db, since)).toEqual([])
    // The matching rev applies both, raising rev and (a lowering) lowered_rev.
    const [line, row] = await batch(1, values({ perDayMax: 100 }))
    expect([line!.meta.changes, row!.meta.changes]).toEqual([1, 1])
    expect(await dbRow()).toMatchObject({ per_day_max: 100, rev: 2, lowered_rev: 2 })
  })

  it('a rev given for an operation with no row creates nothing', async () => {
    const [line, row] = await batch(1, values())
    expect([line!.meta.changes, row!.meta.changes]).toEqual([0, 0])
    expect(await dbRow()).toBeNull()
  })

  it("two saves racing at one rev: the one that lands second (after the store's read) changes nothing and writes no line", async () => {
    await put(inhouse, { ...values(), ifRev: null })
    const since = await lastLineId(db)
    // A D1 whose batch first lets another save at the same rev land, as a race between the store's read and its batch.
    let raced = false
    const racing = new Proxy(db, {
      get(target, key) {
        if (key !== 'batch') {
          // Forward with the real D1 as the receiver: its methods read private state, so a proxy `this` breaks them.
          const v = Reflect.get(target, key, target) as unknown
          return typeof v === 'function' ? v.bind(target) : v
        }
        return async (stmts: D1PreparedStatement[]) => {
          if (!raced) {
            raced = true
            const other = setCeilingStmt({ operation: TAG, ...values({ perDayMax: 150 }), ifRev: 1, actorId: IH, nowMs: NOW })
            expect((await target.prepare(other.sql).bind(...other.params).run()).meta.changes).toBe(1)
          }
          return target.batch(stmts)
        }
      },
    })
    const store = ceilingStore({ db: racing, env: { INHOUSE_TEST_BUILD: '1' }, build: ON })
    const done = await store.set({ operation: TAG, ifRev: 1, ...values({ perDayMax: 120 }) }, { actorId: IH, requestId: 'r-race', nowMs: NOW })
    expect(raced).toBe(true)
    expect(done).toMatchObject({ conflict: { perDayMax: 150, rev: 2 } })
    expect(await dbRow()).toMatchObject({ per_day_max: 150, rev: 2 })
    expect(await ceilingLines(since)).toEqual([])
  })
})

describe('the writer is still an Admin or the Inhouse team when the change lands (failure 8)', () => {
  const LOSES = [
    ['demoted', "UPDATE members SET role = 'member' WHERE id = ?"],
    ['removed', "UPDATE members SET status = 'removed' WHERE id = ?"],
  ] as const
  for (const [how, sql] of LOSES) {
    it(`an Admin ${how} since the matrix let them through is refused 403 at the matching and a stale rev; no row changes and no line`, async () => {
      expect((await put(inhouse, { ...values(), ifRev: null })).status).toBe(200)
      const before = await dbRow()
      const since = await lastLineId(db)
      await db.prepare(sql).bind(AD).run()
      for (const ifRev of [1, 7, null]) {
        expect(await put(admin, { ...values({ perDayMax: 999 }), ifRev }), String(ifRev)).toEqual({ status: 403, body: { error: { code: 'forbidden' } } })
      }
      expect(await dbRow()).toEqual(before)
      expect(await ceilingLines(since)).toEqual([])
    })

    it(`an Admin ${how} between the store's read and its batch: the statements themselves write neither the row nor the line`, async () => {
      expect((await put(inhouse, { ...values(), ifRev: null })).status).toBe(200)
      const before = await dbRow()
      const since = await lastLineId(db)
      let lost = false
      const losing = new Proxy(db, {
        get(target, key) {
          if (key !== 'batch') {
            const v = Reflect.get(target, key, target) as unknown
            return typeof v === 'function' ? v.bind(target) : v
          }
          return async (stmts: D1PreparedStatement[]) => {
            if (!lost) {
              lost = true
              await target.prepare(sql).bind(AD).run()
            }
            return target.batch(stmts)
          }
        },
      })
      const store = ceilingStore({ db: losing, env: { INHOUSE_TEST_BUILD: '1' }, build: ON })
      const done = await store.set({ operation: TAG, ifRev: 1, ...values({ perDayMax: 999 }) }, { actorId: AD, requestId: `r-${how}`, nowMs: NOW })
      expect(lost).toBe(true)
      expect(done).toEqual({ notWriter: true })
      expect(await dbRow()).toEqual(before)
      expect(await ceilingLines(since)).toEqual([])
    })
  }
})
