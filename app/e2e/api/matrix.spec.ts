// The access matrix, from outside: every row against every principal (Admin, Member A, Member B, `smoke`, `monitor`,
// and P3's `release`). The expectation is worked out here from the design's classes
// (p2-design section 3), not by the Worker's own `checkAccess`, so the two can disagree and fail. The requests change
// nothing (cases.ts): a caller the matrix lets through gets the handler's expected status, a refused one 403 before it.
// Rows come from access-matrix.ts, so a new row is swept as soon as it has a case, and routes.spec.ts fails until it has.
import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { caseFor } from './cases.ts'
import { actor, appOrigin, call, expectError, isPublicRow, matrixRows, me, rowKey, sampleValue, someKey } from './kit.ts'
import type { CallOptions, Row, Who } from './kit.ts'
import { writeSql } from './db.ts'
import { onlyRoutinesRed } from '../support/routines-red.ts'
import { needsLocalD1, retireRoutines, seedFailedRun, seedRoutine } from './watch-kit.ts'

// The sweep POSTs /api/pause (route 36): resume so later specs don't find the test build's agent paused.
test.afterAll(async ({ request }) => { await call(request, actor('admin'), 'POST', '/api/resume', { json: {} }) })

const PRINCIPALS: Who[] = ['admin', 'memberA', 'memberB', 'smoke', 'monitor', 'release']
const rows = matrixRows()

type Verdict = { allowed: true } | { allowed: false; reason?: string }

/** The design's rule for one route and one principal, from the case's `design` (cases.ts), never from the server's row. */
function verdict(row: Row, who: Who): Verdict {
  const design = caseFor(row).design
  if (who === 'smoke' || who === 'monitor' || who === 'release') {
    // A service token reaches only the rows that name it: monitor and release `open` rows, smoke its own chat rows.
    return { allowed: design.services.includes(who) }
  }
  if (design.class === 'open') return { allowed: false }
  // A person: the design's allow list names the role.
  return { allowed: design.allow.includes(who === 'admin' ? 'admin' : 'member') }
}

async function sweep(request: APIRequestContext, row: Row, who: Who): Promise<void> {
  const c = caseFor(row)
  const options: CallOptions = {
    ...(c.json !== undefined ? { json: c.json } : {}),
    ...(c.bytes ? { bytes: c.bytes.content, contentType: c.bytes.contentType } : {}),
  }
  const r = await call(request, actor(who), row.method, c.path, options)
  // P8a F2: a webhook row takes no sign-in at all; unsigned by Shopify, every caller is 401 (webhooks.spec.ts). M4-O1b's
  // public client ID page (`isPublicRow`) is the one `webhook` row that answers everyone alike, so its case says 200 (connect-signin.spec.ts).
  if (c.design.class === 'webhook') {
    if (isPublicRow(row)) return expect(r.status, `${who} ${rowKey(row)}: ${r.status} ${r.text}`).toBe(c.passes)
    return expectError(r, 401, 'unauthorized')
  }
  const v = verdict(row, who)
  if (!v.allowed) return expectError(r, 403, 'forbidden', v.reason)
  if (c.passesWhen && r.status === c.passesWhen.status) return expect(c.passesWhen.holds(r.json), `${who} ${rowKey(row)}: ${r.status} ${r.text}`).toBeNull()
  expect([c.passes, ...(c.alsoPasses ?? [])], `${who} ${rowKey(row)}: ${r.status} ${r.text}`).toContain(r.status)
}

test.describe.configure({ mode: 'serial' })

// The sweep's POST /api/ops/drain really drains the test build's brand: undrain it after this file (the test build's
// DELETE /api/ops/drain, release only), so later specs and the next run see an undrained pool.
test.afterAll(async ({ request }) => {
  const r = await call(request, actor('release'), 'DELETE', '/api/ops/drain')
  expect(r.status, r.text).toBe(200)
})

test.describe('every row, every principal', () => {
  for (const row of rows) {
    for (const who of PRINCIPALS) {
      test(`${rowKey(row)} as ${who}`, async ({ request }) => { await sweep(request, row, who) })
    }
  }
})

test.describe('what the rows alone do not say', () => {
  test('GET /api/health as monitor still passes with a failed routine run another spec left in this build', async ({ request }) => {
    needsLocalD1()
    const id = seedRoutine({ creatorId: (await me(request, actor('memberA'))).memberId, hour: 6, minute: 0, instruction: 'scenario:hello E2E matrix health', need: 0 })
    try {
      // Switched off so the tick never claims it; the signal reads the failed slot all the same.
      writeSql('UPDATE routines SET enabled = 0 WHERE id = ?', id)
      seedFailedRun(id)
      const health = await call(request, actor('monitor'), 'GET', '/api/health')
      expect(health.status, `the planted failure turns health red: ${health.text}`).toBe(503)
      const row = rows.find(r => rowKey(r) === 'GET /api/health')
      expect(row, 'the matrix has a GET /api/health row').toBeDefined()
      await sweep(request, row!, 'monitor')
    } finally {
      // The failed run would otherwise keep health red for a day.
      writeSql('DELETE FROM routine_slots WHERE routine_id = ?', id)
      retireRoutines()
    }
  })

  test('two Members with the same role are strangers to each other\'s personal settings', async ({ request }) => {
    const a = actor('memberA')
    const b = actor('memberB')
    const aMe = await me(request, a)
    const bMe = await me(request, b)
    expect(aMe.role).toBe('member')
    expect(bMe.role).toBe('member')
    expect(aMe.memberId).not.toBe(bMe.memberId)
    const read = async (who: typeof a) => {
      const r = await call(request, who, 'GET', '/api/settings/personal')
      expect(r.status, r.text).toBe(200)
      return Object.fromEntries(r.json.items.map((i: { key: string; value: unknown; rev: number }) => [i.key, i])) as Record<string, { value: unknown; rev: number }>
    }
    const before = await read(a)
    // B writes a personal key: A's copy of it doesn't move. B's own list shows B's value, A's shows A's.
    const bBefore = await read(b)
    // A choice, set to the one of its first two values B doesn't hold now, so the write is a real change.
    const key = someKey('personal', 'enum')
    const onlyB = sampleValue(key, bBefore[key]?.value === sampleValue(key, 0) ? 1 : 0)
    const set = await call(request, b, 'PUT', `/api/settings/personal/${encodeURIComponent(key)}`, { json: { value: onlyB, ifRev: bBefore[key]?.rev ?? 0 } })
    expect(set.status, set.text).toBe(200)
    const after = await read(a)
    expect(after[key]?.value ?? null, 'B\'s write must not show in A\'s settings').toBe(before[key]?.value ?? null)
    // The rev too: when A already holds the value B wrote, only the rev can show a leak.
    expect(after[key]?.rev ?? 0, 'B\'s write must not move A\'s rev').toBe(before[key]?.rev ?? 0)
    expect((await read(b))[key].value).toBe(onlyB)
    // There is no path that names another member's personal settings: a member id in the key is not a key.
    const aimed = await call(request, b, 'PUT', `/api/settings/personal/${aMe.memberId}`, { json: { value: 'x', ifRev: 0 } })
    expect(aimed.status).toBe(404)
  })

  // `stage` and `tm:fable:on` are literals on purpose: a technical key, and a model's switch. Each is put back after.
  test('an Admin writes any technical key; a Member writes none', async ({ request }) => {
    const admin = actor('admin')
    const tech = async () => Object.fromEntries((await call(request, admin, 'GET', '/api/settings/technical')).json.items.map((i: { key: string; value: unknown; rev: number }) => [i.key, i])) as Record<string, { value: unknown; rev: number }>
    const before = await tech()
    const stage = await call(request, admin, 'PUT', '/api/settings/technical/stage', { json: { value: 'Act', ifRev: before.stage?.rev ?? 0 } })
    expect(stage.status, stage.text).toBe(200)
    expect(stage.json.value).toBe('Act')
    const restored = await call(request, admin, 'PUT', '/api/settings/technical/stage', { json: { value: before.stage?.value ?? null, ifRev: stage.json.rev } })
    expect(restored.status, restored.text).toBe(200)
    const off = await call(request, admin, 'PUT', '/api/settings/technical/tm:fable:on', { json: { value: 'off', ifRev: before['tm:fable:on']?.rev ?? 0 } })
    expect(off.status, off.text).toBe(200)
    const back = await call(request, admin, 'PUT', '/api/settings/technical/tm:fable:on', { json: { value: 'on', ifRev: off.json.rev } })
    expect(back.status, back.text).toBe(200)
    expect(back.json.value).toBe('on')
    // A member can't write a technical key at all, and the refusal changes nothing.
    expectError(await call(request, actor('memberA'), 'PUT', '/api/settings/technical/stage', { json: { value: 'Run', ifRev: restored.json.rev } }), 403, 'forbidden')
    expectError(await call(request, actor('memberA'), 'PUT', '/api/settings/technical/tm:fable:on', { json: { value: 'off', ifRev: back.json.rev } }), 403, 'forbidden')
    expect((await tech()).stage?.value ?? null, 'a refused write changes nothing').toBe(before.stage?.value ?? null)
  })

  test('`monitor` reaches only health, and health refuses everyone else', async ({ request }) => {
    const monitor = actor('monitor')
    const health = await call(request, monitor, 'GET', '/api/health')
    // Reached, and green: every signal is ok but the one another spec turns red on purpose, a failed routine run
    // (routines.spec.ts seeds one in this shared database). That one may be either, and the status follows it.
    const red = (health.json.signals as { name: string; ok: boolean }[]).filter(s => !s.ok).map(s => s.name)
    if (red.length > 0) expect(onlyRoutinesRed(health.json), 'every signal but a failed routine run is green').toBeNull()
    expect(health.status, `red: ${red.join(', ') || 'none'}`).toBe(red.length > 0 ? 503 : 200)
    expect(health.json.ok).toBe(red.length === 0)
    expect(health.json.signals.map((s: { name: string }) => s.name)).toEqual(expect.arrayContaining(['d1', 'migrations']))
    for (const who of ['admin', 'memberA', 'memberB', 'smoke', 'release'] as const) {
      expectError(await call(request, actor(who), 'GET', '/api/health'), 403, 'forbidden')
    }
    // P8a F2's webhook rows answer 401 to anyone without Shopify's signature (the sweep checks them).
    for (const row of rows.filter(r => r.pattern !== '/api/health' && r.class !== 'webhook')) {
      const c = caseFor(row)
      const r = await call(request, monitor, row.method, c.path, { origin: appOrigin(), ...(c.json !== undefined ? { json: c.json } : {}) })
      expect(r.status, `monitor ${rowKey(row)}`).toBe(403)
    }
  })
})
