// Stage 1 M5-S (N54, N55, Q12) on the test build: routes 180 and 181 through the real Worker, its sign-in and its access
// matrix, with the build switch on (the test build turns `PROACTIVE_ON` on by its `INHOUSE_TEST_BUILD`). It would fail if:
//  - route 180 didn't show the state to a Member, an Admin and the Inhouse team, or wrote anything;
//  - on were taken without an Admin-set budget, with the brief in quiet hours, or with a budget under $10, or a refusal
//    came without its reason (`budget_required`, `brief_in_quiet`, `admin_budget_required`, `admin_only_budget`);
//  - the Inhouse team set the first budget, raised one, or the Admin's name came off a budget it lowered;
//  - a switch didn't take the epoch past the last one (after a restore included), or went unaudited;
//  - a Member reached route 181.
// The withdrawal of background rows on an off, and every failure between writes, are proven in workerd
// (server/proactive/store.test.ts): no route makes a background row before M5-G1b. The spec leaves the switch off.
import { expect, test } from '@playwright/test'
import { actor, call, expectError, me } from './kit.ts'
import { auditAfter, auditMax, readSql, writeSql } from './db.ts'

const admin = actor('admin')
const member = actor('memberA')
const inhouse = actor('inhouse')
const USD = 1_000_000

test.describe.configure({ mode: 'serial' })

let ids: { admin: string; inhouse: string }
test.beforeAll(async ({ request }) => {
  ids = { admin: (await me(request, admin)).memberId, inhouse: (await me(request, inhouse)).memberId }
  // A fresh switch: no row is off (N54).
  writeSql('DELETE FROM proactive_gate')
})
test.afterAll(() => { writeSql('DELETE FROM proactive_gate') })

const state = async (request: Parameters<typeof call>[0], who = admin) => {
  const r = await call(request, who, 'GET', '/api/proactive')
  expect(r.status, r.text).toBe(200)
  return r.json
}
const put = (request: Parameters<typeof call>[0], who: typeof admin, json: Record<string, unknown>) => call(request, who, 'PUT', '/api/proactive', { json })

test('route 180 shows the state to every role and writes nothing; it is available on the test build', async ({ request }) => {
  const mark = auditMax()
  for (const who of [member, admin, inhouse]) {
    expect(await state(request, who)).toEqual({
      available: true, enabled: false, budgetMicro: null, budgetSetBy: null, adminBudgetSet: false, quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30',
      epoch: 0, rev: 0, updatedBy: null, updatedAt: null, pool: { capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' }, unreadable: false,
    })
  }
  expect(auditAfter(mark)).toEqual([])
  expect(readSql('SELECT * FROM proactive_gate')).toEqual([])
})

test('on needs an Admin-set budget of at least $10 and the brief outside quiet hours; the Inhouse team acts only within it', async ({ request }) => {
  const mark = auditMax()
  expectError(await put(request, admin, { ifRev: 0, enabled: true }), 400, 'invalid', 'budget_required')
  expectError(await put(request, admin, { ifRev: 0, enabled: true, budgetMicro: 9 * USD }), 400, 'invalid')
  expectError(await put(request, inhouse, { ifRev: 0, enabled: true, budgetMicro: 50 * USD }), 403, 'forbidden', 'admin_only_budget')
  expectError(await put(request, inhouse, { ifRev: 0, enabled: true }), 403, 'forbidden', 'admin_budget_required')
  expectError(await put(request, member, { ifRev: 0, enabled: true, budgetMicro: 50 * USD }), 403, 'forbidden')
  expectError(await put(request, admin, { ifRev: 0, enabled: true, budgetMicro: 100 * USD, briefAt: '06:00' }), 400, 'invalid', 'brief_in_quiet')
  expect(auditAfter(mark)).toEqual([])

  const on = await put(request, admin, { ifRev: 0, enabled: true, budgetMicro: 100 * USD })
  expect(on.status, on.text).toBe(200)
  // Nothing spent yet: the pool is open.
  expect(on.json).toMatchObject({ enabled: true, epoch: 1, rev: 1, budgetMicro: 100 * USD, budgetSetBy: ids.admin, adminBudgetSet: true, pool: { capMicro: 100 * USD, state: 'ok' } })

  expectError(await put(request, inhouse, { ifRev: 1, budgetMicro: 100 * USD + 1 }), 403, 'forbidden', 'admin_only_budget')
  const lowered = await put(request, inhouse, { ifRev: 1, budgetMicro: 40 * USD, quietFrom: '21:00' })
  expect(lowered.status, lowered.text).toBe(200)
  expect(lowered.json).toMatchObject({ budgetMicro: 40 * USD, budgetSetBy: ids.admin, quietFrom: '21:00', rev: 2 })
  expectError(await put(request, inhouse, { ifRev: 2, quietTo: '08:00' }), 400, 'invalid', 'brief_in_quiet')
  // A stale revision: 409 with the state as it is.
  const stale = await put(request, admin, { ifRev: 1, briefAt: '08:00' })
  expect(stale.status).toBe(409)
  expect(stale.json.error.current).toMatchObject({ rev: 2, briefAt: '07:30' })

  const off = await put(request, inhouse, { ifRev: 2, enabled: false })
  expect(off.status, off.text).toBe(200)
  expect(off.json).toMatchObject({ enabled: false, epoch: 2, rev: 3, pool: { capMicro: 0, state: 'off' } })
  expect(auditAfter(mark).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual([
    [ids.admin, 'proactive.switched', { enabled: true, epoch: 1 }],
    [ids.admin, 'proactive.settings_changed', { changed: ['budget'], budgetMicro: 100 * USD }],
    [ids.inhouse, 'proactive.settings_changed', { changed: ['budget', 'quiet_hours'], budgetMicro: 40 * USD }],
    [ids.inhouse, 'proactive.switched', { enabled: false, epoch: 2 }],
  ])
  const lines = readSql<{ template: string; fields_json: string; actor_id: string }>(
    "SELECT template, fields_json, actor_id FROM activity_lines WHERE source = 'proactive' ORDER BY n DESC LIMIT 2",
  ).reverse()
  expect(lines.map(l => [l.template, JSON.parse(l.fields_json), l.actor_id])).toEqual([
    ['proactive_switched', { state: 'on' }, ids.admin],
    ['proactive_switched', { state: 'off' }, ids.inhouse],
  ])
})

test('after a restore raises the epoch with the switch off, the next on passes it', async ({ request }) => {
  const before = await state(request)
  expect(before.enabled).toBe(false)
  // The reconcile's own step (ops/backup/reconcile/proactive.ts): off, the epoch raised, the revision moved.
  writeSql('UPDATE proactive_gate SET enabled = 0, epoch = epoch + 5, rev = rev + 1 WHERE id = 1')
  const restored = await state(request)
  expect(restored.epoch).toBe(before.epoch + 5)
  const on = await put(request, inhouse, { ifRev: restored.rev, enabled: true })
  expect(on.status, on.text).toBe(200)
  expect(on.json.epoch).toBe(restored.epoch + 1)
  const off = await put(request, admin, { ifRev: on.json.rev, enabled: false })
  expect(off.json).toMatchObject({ enabled: false, epoch: restored.epoch + 2 })
})
