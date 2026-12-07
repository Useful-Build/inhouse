// The route list: access-matrix.ts and routes.ts agree, and every row has a case in the matrix spec (cases.ts). A new
// route, row or case that doesn't line up fails here, before the matrix spec can quietly skip it.
import { expect, test } from '@playwright/test'
import { CASES } from './cases.ts'
import { matrixRows, rowKey, routeList } from './kit.ts'

test('every route has exactly one matrix row, and every row a route', () => {
  const routes = routeList().map(([method, pattern]) => rowKey({ method, pattern }))
  const rows = matrixRows().map(rowKey)
  expect(new Set(routes).size, 'a route is listed twice').toBe(routes.length)
  expect(new Set(rows).size, 'a row is listed twice').toBe(rows.length)
  expect(routes.filter(r => !rows.includes(r)), 'routes with no row').toEqual([])
  expect(rows.filter(r => !routes.includes(r)), 'rows with no route').toEqual([])
})

test('every row has a case in the matrix spec, and every case a row', () => {
  const rows = matrixRows().map(rowKey)
  const cases = Object.keys(CASES)
  expect(rows.filter(r => !cases.includes(r)), 'rows with no case in cases.ts').toEqual([])
  expect(cases.filter(c => !rows.includes(c)), 'cases with no row').toEqual([])
})

test('each server row says what the design says: class, allow and services', () => {
  const sorted = (v: readonly string[]) => [...v].sort()
  for (const row of matrixRows()) {
    const design = CASES[rowKey(row)]?.design
    expect(design, `${rowKey(row)} has a case`).toBeTruthy()
    if (!design) continue
    expect(row.class, `${rowKey(row)}: class`).toBe(design.class)
    expect(sorted(row.allow), `${rowKey(row)}: allow`).toEqual(sorted(design.allow))
    expect(sorted(row.services), `${rowKey(row)}: services`).toEqual(sorted(design.services))
  }
})

test('the matrix keeps the design\'s invariants over every row', () => {
  for (const row of matrixRows()) {
    const where = rowKey(row)
    // One door: a person is a Member or an Admin, and no row names any other role.
    for (const role of row.allow) expect(['member', 'admin'], `${where}: allow names only people's roles`).toContain(role)
    // Decision 19b: every role change makes or unmakes an Admin, so it is Admin-only.
    if (row.method === 'PUT' && row.pattern === '/api/members/:id/role') expect(row.allow, `${where}: only an Admin changes a role`).toEqual(['admin'])
    // The audit log is every person's to read, as the team list is.
    if (row.pattern.startsWith('/api/audit')) expect(row.allow, `${where}: every person reads the audit log`).toEqual(['member', 'admin'])
    if (row.services.includes('monitor')) expect(row.class, `${where}: monitor is for open rows`).toBe('open')
    // Changed in P3 (p3-design section 3): smoke is no longer GET-only; it's never on open or report rows.
    if (row.services.includes('smoke')) expect(['open', 'report'], `${where}: smoke never on open or report rows`).not.toContain(row.class)
    if (row.services.includes('release')) expect(row.class, `${where}: release is for open rows`).toBe('open')
    if (row.class === 'open') expect(row.allow, `${where}: no person reaches an open row`).toEqual([])
  }
})
