// Stage 1 M5-W (N56) on the test build: the watchlist (routes 183 to 187) through the real Worker, its sign-in and access
// matrix, and `watchlist_suggest` through the real `inhouse` MCP server (the test-fakes hook's `watchlist` op runs it as a
// person, with the dry run scripted). Reads the local D1 for what a route can't show (the bell, Activity, grants, findings),
// so a deployed test build skips it (`needsLocalD1`). It would fail if:
//  - the tool were listed or served with the switch off, or ran its dry run anywhere but in the chat's own run scope with
//    the unattended options;
//  - a suggestion were active, or a Member could accept, decline, edit or remove, or see a script;
//  - an accept went through without the script's hash, or an edit could name the script or its tools;
//  - the planned-poll cap (150 a day) weren't refused in its own reason through the route;
//  - removing a check left its open findings open or its background grants live, or another check's.
import { expect, test } from '@playwright/test'
import { actor, call, expectError, me } from './kit.ts'
import type { Actor } from './kit.ts'
import { auditAfter, auditMax, readSql, writeSql } from './db.ts'
import { hook } from './fakes-kit.ts'
import { needsLocalD1 } from './watch-kit.ts'

const admin = actor('admin')
const member = actor('memberA')
/** In the script only: the name is shown to a Member (it is the team's own list), the script never is. */
const SCRIPT_CANARY = 'ZEBRA-SCRIPT-CANARY-e2e-4d2b'

let adminId: string
let memberId: string
/** The whole watchlist is this spec's while it runs (the API project is one worker, one spec at a time): cleared before and after, so each count below is exact. */
const clear = () => {
  writeSql("DELETE FROM findings WHERE check_id LIKE 'wc_%'")
  writeSql("DELETE FROM permission_grants WHERE runs_in = 'background'")
  writeSql('DELETE FROM watch_checks')
  writeSql("DELETE FROM notices WHERE id LIKE 'ws_%'")
}

test.describe('the watchlist: routes 183 to 187 and watchlist_suggest', () => {
  needsLocalD1()
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(async ({ request }) => {
    clear()
    adminId = (await me(request, admin)).memberId
    memberId = (await me(request, member)).memberId
  })
  test.afterAll(() => { clear() })

  const DEF = {
    name: 'Stock check', script: `// ${SCRIPT_CANARY}\nreturn { complete: true, items: [] }`, mode: 'threshold',
    rule: { field: 'daysOfStock', op: '<', value: 7 }, entity: 'variantId', watch: ['title'], every: 120, urgent: false,
  }
  const OK = { kind: 'ok', result: { complete: true, items: [{ variantId: 'gid://shopify/ProductVariant/1', daysOfStock: 3, title: 'Blue' }] }, tools: ['orders_search', 'inventory_levels_get'] }

  interface Suggested { result: { isError?: boolean; structuredContent: Record<string, any> }; requests: { scope: Record<string, unknown>; options: Record<string, any> }[]; chatId: string }
  async function suggest(request: Parameters<typeof hook>[0], over: Record<string, unknown> = {}, who = memberId): Promise<Suggested> {
    const r = await hook(request, { op: 'watchlist', action: 'suggest', as: { memberId: who }, args: { ...DEF, ...over }, dryRun: OK })
    expect(r.status, r.text).toBe(200)
    const s = r.json as Suggested
    return s
  }
  const read = async (request: Parameters<typeof hook>[0], who: Actor) => {
    const r = await call(request, who, 'GET', '/api/watchlist')
    expect(r.status, r.text).toBe(200)
    return r.json as { checks: Record<string, any>[]; plannedPollsPerDay: number }
  }
  const row = (id: string) => readSql<Record<string, any>>('SELECT * FROM watch_checks WHERE id = ?', id)[0]

  test('the tool is absent with the switch off and listed with it on; a call with it off is refused and writes nothing', async ({ request }) => {
    const off = await hook(request, { op: 'watchlist', action: 'list', as: { memberId }, switch: 'off' })
    const on = await hook(request, { op: 'watchlist', action: 'list', as: { memberId }, switch: 'on' })
    expect(off.status, off.text).toBe(200)
    expect(off.json.tools).not.toContain('watchlist_suggest')
    expect(off.json.tools).toContain('skill_save')
    expect(on.json.tools).toContain('watchlist_suggest')
    const before = readSql<{ n: number }>('SELECT count(*) AS n FROM watch_checks')[0].n
    const mark = auditMax()
    const r = await hook(request, { op: 'watchlist', action: 'suggest', as: { memberId }, switch: 'off', args: DEF, dryRun: OK })
    expect(r.json.result.structuredContent).toMatchObject({ error: 'not_available_yet' })
    expect(r.json.requests).toEqual([])
    expect(readSql<{ n: number }>('SELECT count(*) AS n FROM watch_checks')[0].n).toBe(before)
    expect(auditAfter(mark)).toEqual([])
  })

  let checkId: string
  let rev: number
  let hash: string

  test('a Member suggests through the tool: the dry run is the chat\'s own run with the unattended options, and the suggestion is waiting, never active', async ({ request }) => {
    const mark = auditMax()
    const s = await suggest(request)
    expect(s.result.isError).toBeUndefined()
    expect(s.result.structuredContent).toMatchObject({ state: 'suggested', tools: ['inventory_levels_get', 'orders_search'] })
    checkId = s.result.structuredContent.check_id
    // The scope the dry run was made in: a run, the person as principal; never a server scope.
    expect(s.requests).toHaveLength(1)
    expect(s.requests[0]!.scope).toMatchObject({ kind: 'run', principalId: memberId })
    expect(s.requests[0]!.options).toMatchObject({ unattended: { slackChannels: expect.any(Array) } })
    const r = row(checkId)!
    expect(r).toMatchObject({ state: 'suggested', enabled: 0, accepted_by: null, suggested_by: memberId, next_due_ms: null })
    rev = r.rev
    hash = r.script_hash
    // One audit line (ids and the closed mode only) and one Admins notice in fixed words, none of it the model's text.
    const lines = auditAfter(mark)
    expect(lines.map(l => [l.actor_id, l.action])).toEqual([[memberId, 'watch.suggested']])
    const notice = readSql<Record<string, any>>('SELECT audience, template, fields_json, body FROM notices WHERE id = ?', `ws_${checkId}`)
    expect(notice).toEqual([{ audience: 'admins', template: 'watch_suggested', fields_json: '{}', body: null }])
    for (const text of [SCRIPT_CANARY, DEF.name]) expect(JSON.stringify([lines, notice])).not.toContain(text)
  })

  test('the Admin reads the script and the tools; a Member reads the check without its script; nothing is running', async ({ request }) => {
    const forAdmin = (await read(request, admin)).checks.find(c => c.id === checkId)!
    expect(forAdmin).toMatchObject({ state: 'suggested', enabled: false, script: DEF.script, scriptHash: hash, tools: ['inventory_levels_get', 'orders_search'], suggestedBy: memberId })
    const forMember = (await read(request, member)).checks.find(c => c.id === checkId)!
    expect(forMember).toMatchObject({ state: 'suggested', scriptHash: hash, tools: ['inventory_levels_get', 'orders_search'] })
    expect('script' in forMember).toBe(false)
    expect(JSON.stringify(await read(request, member))).not.toContain(SCRIPT_CANARY)
  })

  test('a Member can\'t accept, decline, edit or remove; the answers say 403 and nothing changes', async ({ request }) => {
    const mark = auditMax()
    expectError(await call(request, member, 'POST', `/api/watchlist/${checkId}/accept`, { json: { scriptHash: hash, ifRev: rev } }), 403, 'forbidden')
    expectError(await call(request, member, 'POST', `/api/watchlist/${checkId}/decline`, { json: { ifRev: rev } }), 403, 'forbidden')
    expectError(await call(request, member, 'PUT', `/api/watchlist/${checkId}`, { json: { ifRev: rev, name: 'x' } }), 403, 'forbidden')
    expectError(await call(request, member, 'DELETE', `/api/watchlist/${checkId}`, { json: { ifRev: rev } }), 403, 'forbidden')
    expect(row(checkId)).toMatchObject({ state: 'suggested', rev })
    expect(auditAfter(mark)).toEqual([])
  })

  test('an accept pins the script: a wrong hash is refused with the check as it is, the right one makes it active, with its lines', async ({ request }) => {
    const wrong = await call(request, admin, 'POST', `/api/watchlist/${checkId}/accept`, { json: { scriptHash: 'a'.repeat(64), ifRev: rev } })
    expect(wrong.status).toBe(409)
    expect(wrong.json.error).toMatchObject({ code: 'conflict', reason: 'script_changed', current: { id: checkId, state: 'suggested' } })
    expect(row(checkId)!.state).toBe('suggested')
    const before = row(checkId)!
    const mark = auditMax()
    const ok = await call(request, admin, 'POST', `/api/watchlist/${checkId}/accept`, { json: { scriptHash: hash, ifRev: rev } })
    expect(ok.status, ok.text).toBe(200)
    expect(ok.json).toMatchObject({ id: checkId, state: 'active', enabled: true, mayAct: false, acceptedBy: adminId, scriptHash: hash, tools: ['inventory_levels_get', 'orders_search'], script: DEF.script, rev: rev + 1 })
    const after = row(checkId)!
    for (const k of ['script', 'script_hash', 'tools_json', 'rule_json', 'entity', 'watch_json', 'mode']) expect(after[k], k).toEqual(before[k])
    expect(auditAfter(mark).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual([[adminId, 'watch.accepted', { checkId, scriptHash: hash }]])
    expect(readSql('SELECT 1 AS n FROM activity_lines WHERE source = ? AND source_key = ?', 'watchlist', `${checkId}:watch_accepted`)).toHaveLength(1)
    rev += 1
  })

  test('the Admin edits the name, how often, urgent, may act and on or off, and never the script or its tools', async ({ request }) => {
    for (const extra of [{ script: 'return 1' }, { scriptHash: 'b'.repeat(64) }, { tools: [] }, { rule: { field: 'x', op: '<', value: 1 } }]) {
      expect((await call(request, admin, 'PUT', `/api/watchlist/${checkId}`, { json: { ifRev: rev, name: 'N', ...extra } })).status, JSON.stringify(extra)).toBe(400)
    }
    const before = row(checkId)!
    const mark = auditMax()
    const r = await call(request, admin, 'PUT', `/api/watchlist/${checkId}`, { json: { ifRev: rev, name: 'Renamed', urgent: true, mayAct: true, every: 240 } })
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ name: 'Renamed', urgent: true, mayAct: true, every: 240, rev: rev + 1, scriptHash: hash })
    const after = row(checkId)!
    for (const k of ['script', 'script_hash', 'tools_json', 'rule_json', 'entity', 'watch_json', 'mode']) expect(after[k], k).toEqual(before[k])
    expect(auditAfter(mark).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['watch.changed', { checkId, changed: ['name', 'every', 'urgent', 'may_act'] }]])
    // A stale `ifRev` answers with the check as it is.
    const stale = await call(request, admin, 'PUT', `/api/watchlist/${checkId}`, { json: { ifRev: rev, name: 'Again' } })
    expect(stale.status).toBe(409)
    expect(stale.json.error.current).toMatchObject({ id: checkId, name: 'Renamed', rev: rev + 1 })
    rev += 1
  })

  test('the planned-poll cap is refused through the route in its own reason, and the check stays waiting', async ({ request }) => {
    // The active one plans 6 a day (every 240). Three more every 30 minutes plan 144: 150 in all, the most there is room for.
    const made: { id: string; rev: number; hash: string }[] = []
    for (let i = 0; i < 4; i++) {
      const id = (await suggest(request, { name: `fast ${i}`, every: 30 })).result.structuredContent.check_id as string
      made.push({ id, rev: row(id)!.rev, hash: row(id)!.script_hash })
    }
    expect((await read(request, admin)).plannedPollsPerDay).toBe(6)
    for (const m of made.slice(0, 3)) expect((await call(request, admin, 'POST', `/api/watchlist/${m.id}/accept`, { json: { scriptHash: m.hash, ifRev: m.rev } })).status).toBe(200)
    expect((await read(request, admin)).plannedPollsPerDay).toBe(150)
    const fourth = made[3]!
    const refused = await call(request, admin, 'POST', `/api/watchlist/${fourth.id}/accept`, { json: { scriptHash: fourth.hash, ifRev: fourth.rev } })
    expect(refused.status).toBe(409)
    expect(refused.json.error).toMatchObject({ code: 'conflict', reason: 'too_many_polls', current: { id: fourth.id, state: 'suggested' } })
    expect(row(fourth.id)).toMatchObject({ state: 'suggested', rev: fourth.rev })
    // Control: the same check, accepted turned off, plans nothing and goes in, so the cap was the reason it didn't.
    const off = await call(request, admin, 'POST', `/api/watchlist/${fourth.id}/accept`, { json: { scriptHash: fourth.hash, ifRev: fourth.rev, enabled: false } })
    expect(off.status, off.text).toBe(200)
    expect((await read(request, admin)).plannedPollsPerDay).toBe(150)
  })

  test('removing a check resolves its open findings and revokes its background grants in the same batch, and only its own', async ({ request }) => {
    const a = await suggest(request, { name: 'to remove' })
    const b = await suggest(request, { name: 'to keep' })
    const ids = [a, b].map(s => s.result.structuredContent.check_id as string)
    const grant = (check: string, n: number) => {
      const id = `pg_${`e2e${n}${Date.now()}`.padEnd(22, 'A').slice(0, 22)}`
      const scope = JSON.stringify({ shop: 'x', tags: ['t'], check })
      writeSql(
        `INSERT INTO permission_grants (id, holder, holder_member, account_id, account_gen, operation, scope_json, scope_key, per_day, policy_rev, granted_by, granted_role, ceiling_rev, granted_at_ms, runs_in, expires_at_ms)
         VALUES (?, 'brand', NULL, 'shopify', 1, 'shopify.order.tag_add', ?, ?, 5, 2, ?, 'admin', 1, ?, 'background', ?)`,
        id, scope, `${scope}#${id}`, adminId, Date.now(), Date.now() + 86_400_000,
      )
      return id
    }
    const finding = (check: string, n: number) => {
      const id = `fd_e2e_${n}_${Date.now()}`
      writeSql(
        `INSERT INTO findings (id, dedupe_key, check_id, entity_key, episode, state, urgent, fields_json, fingerprint, verdict, status, first_seen_ms, last_seen_ms, last_changed_ms)
         VALUES (?, ?, ?, 'gid://shopify/ProductVariant/1', 1, 'open', 0, '{}', ?, 'tell', 'none', ?, ?, ?)`,
        id, `${n}`.padStart(64, 'c'), check, 'd'.repeat(64), Date.now(), Date.now(), Date.now(),
      )
      return id
    }
    const g = [grant(ids[0]!, 1), grant(ids[1]!, 2)]
    const f = [finding(ids[0]!, 1), finding(ids[1]!, 2)]
    const mark = auditMax()
    const r = await call(request, admin, 'DELETE', `/api/watchlist/${ids[0]}`, { json: { ifRev: row(ids[0]!)!.rev } })
    expect(r.status, r.text).toBe(200)
    expect(r.json).toMatchObject({ id: ids[0], state: 'removed', enabled: false })
    expect(row(ids[0]!)).toMatchObject({ state: 'removed' })
    expect(readSql<{ state: string }>('SELECT state FROM findings WHERE id = ?', f[0]!)[0]!.state).toBe('resolved')
    expect(readSql<{ state: string }>('SELECT state FROM findings WHERE id = ?', f[1]!)[0]!.state).toBe('open')
    expect(readSql<{ revoked_at_ms: number | null; revoke_reason: string | null }>('SELECT revoked_at_ms, revoke_reason FROM permission_grants WHERE id = ?', g[0]!)[0]).toMatchObject({ revoke_reason: 'check_removed' })
    expect(readSql<{ revoked_at_ms: number | null }>('SELECT revoked_at_ms FROM permission_grants WHERE id = ?', g[1]!)[0]!.revoked_at_ms).toBeNull()
    const lines = auditAfter(mark).map(l => [l.action, JSON.parse(l.args_json)] as const)
    expect(lines.map(l => l[0]).sort()).toEqual(['permission.revoked', 'watch.removed'])
    expect(lines.find(l => l[0] === 'watch.removed')![1]).toEqual({ checkId: ids[0], grantsRevoked: 1 })
    expect(readSql('SELECT 1 AS n FROM activity_lines WHERE source_key = ?', `${ids[0]}:watch_removed`)).toHaveLength(1)
    // It is gone from the active list but kept, removed, for 30 days.
    expect((await read(request, admin)).checks.find(c => c.id === ids[0])).toMatchObject({ state: 'removed' })
    writeSql('DELETE FROM findings WHERE id IN (?, ?)', f[0]!, f[1]!)
    writeSql('DELETE FROM permission_grants WHERE id IN (?, ?)', g[0]!, g[1]!)
  })
})
