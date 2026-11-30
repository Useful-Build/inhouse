// Stage 1 M5-R (section 6 of the M5 plan) on the test build: routes 180 to 191 through the real Worker, its sign-in and
// its access matrix. Every route answers 503 `not_built` until its package fills it (M5-K, M5-V); matrix.spec.ts
// sweeps the statuses, and this spec pins the reason and the rest. M5-S filled 180 and 181 (proactive-settings.spec.ts
// drives them; here they stay in the Member and Inhouse refusals only). It would fail if:
//  - a caller a row lets through got anything but `not_built` (another handler, or the support.access line refused,
//    which answers 503 with no reason), or a request wrote a line other than the Inhouse team's support.access;
//  - a Member reached a write (181, 184 to 187, 190, 191) or the background channel list (189);
//  - the Inhouse team reached 189 to 191, with or without a live grant;
//  - the Inhouse team reached the watchlist without a live grant, or with one but without its support.access line.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { actor, call, endLiveGrants, expectError, me } from './kit.ts'
import type { Actor } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'

const admin = actor('admin')
const member = actor('memberA')
const inhouse = actor('inhouse')
const NO_CHECK = 'wc_e2eNobodyAAAAAAAAAAAAA'
const NO_ACTION = 'ac_e2eNobodyAAAAAAAAAAAAA'

interface M5Route { n: number; method: 'GET' | 'PUT' | 'POST' | 'DELETE'; pattern: string; path: string; member: boolean; inhouse: 'yes' | 'grant' | 'no' }
const ROUTES: readonly M5Route[] = [
  { n: 180, method: 'GET', pattern: '/api/proactive', path: '/api/proactive', member: true, inhouse: 'yes' },
  { n: 181, method: 'PUT', pattern: '/api/proactive', path: '/api/proactive', member: false, inhouse: 'yes' },
  { n: 183, method: 'GET', pattern: '/api/watchlist', path: '/api/watchlist', member: true, inhouse: 'grant' },
  { n: 184, method: 'POST', pattern: '/api/watchlist/:id/accept', path: `/api/watchlist/${NO_CHECK}/accept`, member: false, inhouse: 'grant' },
  { n: 185, method: 'POST', pattern: '/api/watchlist/:id/decline', path: `/api/watchlist/${NO_CHECK}/decline`, member: false, inhouse: 'grant' },
  { n: 186, method: 'PUT', pattern: '/api/watchlist/:id', path: `/api/watchlist/${NO_CHECK}`, member: false, inhouse: 'grant' },
  { n: 187, method: 'DELETE', pattern: '/api/watchlist/:id', path: `/api/watchlist/${NO_CHECK}`, member: false, inhouse: 'grant' },
  { n: 189, method: 'GET', pattern: '/api/proactive/slack-channels', path: '/api/proactive/slack-channels', member: false, inhouse: 'no' },
  { n: 190, method: 'PUT', pattern: '/api/proactive/slack-channels', path: '/api/proactive/slack-channels', member: false, inhouse: 'no' },
  { n: 191, method: 'POST', pattern: '/api/actions/:id/reverse', path: `/api/actions/${NO_ACTION}/reverse`, member: false, inhouse: 'no' },
]
/** Every table 0840 adds: none may hold a row this spec wrote. */
const M5_TABLES = ['proactive_gate', 'watch_checks', 'findings', 'proactive_briefs', 'proactive_slack_channels', 'proactive_runs', 'usage_calls', 'usage_pool_days']
const counts = () => Object.fromEntries(M5_TABLES.map(t => [t, readSql<{ n: number }>(`SELECT count(*) AS n FROM ${t}`)[0].n]))

/** One route's request: a write carries an empty body, so a filled handler would refuse it, never act on it. */
const send = (request: APIRequestContext, who: Actor, r: M5Route) =>
  call(request, who, r.method, r.path, r.method === 'GET' || r.method === 'DELETE' ? {} : { json: {} })

test.describe.configure({ mode: 'serial' })
test.beforeAll(async ({ request }) => {
  await endLiveGrants(request)
  // Each actor signed in once before any mark, so a first sign-in's own lines never count here.
  for (const who of [admin, member, inhouse]) await me(request, who)
})
test.afterAll(async ({ request }) => { await endLiveGrants(request) })

/** The rows their packages filled: M5-S (180, 181) and M5-W (183 to 187). */
const FILLED: ReadonlySet<number> = new Set([180, 181, 183, 184, 185, 186, 187])

test('every M5 route not yet filled answers not_built to an Admin and a Member on the reads; nothing is written', async ({ request }) => {
  const before = { mark: auditMax(), rows: counts() }
  expect(ROUTES.filter(r => !FILLED.has(r.n) && r.inhouse === 'yes')).toEqual([])
  for (const r of ROUTES.filter(x => !FILLED.has(x.n))) {
    expectError(await send(request, admin, r), 503, 'unavailable', 'not_built')
    if (r.member) expectError(await send(request, member, r), 503, 'unavailable', 'not_built')
  }
  expect(auditAfter(before.mark)).toEqual([])
  expect(counts()).toEqual(before.rows)
})

test('a Member is refused on every write, and on the background channel list', async ({ request }) => {
  const refused = ROUTES.filter(r => !r.member)
  expect(refused.map(r => r.n)).toEqual([181, 184, 185, 186, 187, 189, 190, 191])
  for (const r of refused) expectError(await send(request, member, r), 403, 'forbidden')
})

test('the Inhouse team is refused on 189 to 191 with or without a live grant, and reaches the watchlist only under one, logged', async ({ request }) => {
  const adminOnly = ROUTES.filter(r => r.inhouse === 'no')
  const watchlist = ROUTES.filter(r => r.inhouse === 'grant')
  expect(adminOnly.map(r => r.n)).toEqual([189, 190, 191])
  expect(watchlist.map(r => r.n)).toEqual([183, 184, 185, 186, 187])
  for (const r of adminOnly) expectError(await send(request, inhouse, r), 403, 'forbidden')
  for (const r of watchlist) expectError(await send(request, inhouse, r), 403, 'forbidden', 'grant_required')

  const made = await call(request, admin, 'POST', '/api/grants', { json: { hours: 1 } })
  expect(made.status, made.text).toBe(201)
  const inhouseId = (await me(request, inhouse)).memberId
  const mark = auditMax()
  for (const r of adminOnly) expectError(await send(request, inhouse, r), 403, 'forbidden')
  // M5-W filled 183 to 187: the read answers, and 184 is Admins only (403), and the other writes refuse an empty body (watchlist.spec.ts has the rest).
  for (const r of watchlist) expect((await send(request, inhouse, r)).status, `${r.n}`).toBe(r.n === 183 ? 200 : r.n === 184 ? 403 : 400)
  expect(auditAfter(mark).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual(
    watchlist.map(r => [inhouseId, 'support.access', { grantId: made.json.id, method: r.method, route: r.pattern }]),
  )
})
