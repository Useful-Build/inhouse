// Routes 19 and 20 on the real migrations. Ways they can fail, written down first:
//  1. paging skips or repeats a line, or isn't newest first;
//  2. `who` shows a stale name, or a pseudonymised member's old name (it must read "Former member");
//  3. the CSV's rows don't match the lines the page shows (text, order, count), or it misses its header or headers;
//  5. a bad cursor or an extra query parameter reaches the store.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { AuditPageSchema } from '../../shared/contract/audit.ts'
import type { AuditArgs, AuditLine } from '../../shared/contract/audit.ts'
import { auditInsert } from '../db/audit.ts'
import { openStores } from '../db/stores.ts'
import { at, ctx, lastLineId, person, personPrincipal, reset } from '../db/test-support.ts'
import { exportAudit, readAudit } from './audit.ts'
import { csvClock } from './csv-clock.ts'

const db = env.DB
const stores = openStores(env)
let u = 0
let admin: string

beforeEach(async () => {
  await reset(db)
  admin = await person(stores, { email: `a-${++u}@example.test`, subject: `sa-${u}`, role: 'admin', name: 'Ann Example' })
})

/** A line as its writer stored it, whatever its kind. */
const insertLine = (action: string, args: object, atMs = 1_800_000_000_000) =>
  db.prepare("INSERT INTO audit_log (at_ms, actor_id, action, args_json, req_id) VALUES (?, ?, ?, ?, 'r')").bind(atMs, admin, action, JSON.stringify(args)).run()
const read = async (path: string, nowMs?: number) => {
  const res = await readAudit(ctx(stores, personPrincipal(admin, 'member'), { path, nowMs }).c)
  return { status: res.status, body: (await res.json()) as unknown }
}
async function allLines(limit: number): Promise<AuditLine[]> {
  const out: AuditLine[] = []
  let cursor: string | null = null
  for (let i = 0; i < 10_000; i++) {
    const page = AuditPageSchema.parse((await read(`/api/audit?limit=${limit}${cursor ? `&cursor=${cursor}` : ''}`)).body)
    expect(page.items.length).toBeLessThanOrEqual(limit)
    out.push(...page.items)
    cursor = page.nextCursor
    if (!cursor) return out
  }
  throw new Error('no last page')
}

describe('paging (failure 1)', () => {
  test.prop([fc.integer({ min: 0, max: 30 }), fc.integer({ min: 1, max: 7 })], { numRuns: 12 })('every line once, newest first', async (extra, limit) => {
    for (let i = 0; i < extra; i++) await stores.settings.write({ owner: 'brand', scope: 'brand', key: 'm:ask', value: i % 2 === 0, ifRev: i }, at(admin))
    const ids = (await db.prepare('SELECT id FROM audit_log ORDER BY id DESC').all<{ id: number }>()).results.map(r => r.id)
    expect((await allLines(limit)).map(l => l.id)).toEqual(ids)
  })
})

describe('who (failure 2)', () => {
  it("shows the actor's current name, and Former member once pseudonymised", async () => {
    const other = await person(stores, { email: `b-${u}@example.test`, subject: `sb-${u}`, role: 'member', name: 'Bo Example' })
    await stores.settings.write({ owner: other, scope: 'personal', key: 'g:theme', value: 'Dark', ifRev: 0 }, at(other))
    let lines = await allLines(100)
    expect(lines.find(l => l.actorId === other && l.what === 'changed a setting')).toMatchObject({ who: 'Bo Example', detail: 'Theme: Dark' })
    expect(lines.find(l => l.what === 'invited a member' && l.detail.startsWith('Bo'))).toMatchObject({ who: 'Inhouse system', detail: 'Bo Example as Member' })
    await stores.members.pseudonymise(other, at(admin))
    await stores.settings.write({ owner: 'brand', scope: 'brand', key: 's:alert', value: '80%', ifRev: 0 }, at(admin))
    lines = await allLines(100)
    expect(lines.find(l => l.actorId === admin && l.what === 'changed a setting')?.who).toBe('Ann Example')
    expect(lines.filter(l => l.actorId === other).every(l => l.who === 'Former member')).toBe(true)
    expect(lines.find(l => l.what === 'invited a member' && l.actorId === 'm_system' && l.detail.endsWith('as Member'))?.detail).toBe('Former member as Member')
    expect(JSON.stringify(lines)).not.toContain('Bo Example')
  })
})

describe('the export (failure 3)', () => {
  it('is the same lines as the pages, as CSV with its header and headers', async () => {
    for (let i = 0; i < 201; i++) await db.prepare("INSERT INTO audit_log (at_ms, actor_id, action, args_json, req_id) VALUES (?, ?, 'member.removed', ?, 'r')").bind(1_800_000_000_000 + i, admin, JSON.stringify({ memberId: admin })).run()
    const lines = await allLines(100)
    const res = await exportAudit(ctx(stores, personPrincipal(admin, 'member'), { path: '/api/audit/export.csv' }).c)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="inhouse-audit-log.csv"')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    const text = await res.text()
    const rows = text.split('\r\n').filter(Boolean)
    expect(rows[0]).toBe('"When (America/New_York)","Who","What","Detail"')
    const when = csvClock('America/New_York')
    expect(rows.slice(1)).toEqual(lines.map(l => [when(l.at.ms), l.who, l.what, l.detail].map(c => `"${c.replaceAll('"', '""')}"`).join(',')))
  })
})

describe('the export\'s times', () => {
  const csvAt = async (zone: string) => {
    await stores.settings.write({ owner: 'brand', scope: 'brand', key: 'g:tz', value: zone, ifRev: 0 }, at(admin))
    await insertLine('member.removed', { memberId: admin }, Date.parse('2026-12-04T23:30:05Z'))
    return (await (await exportAudit(ctx(stores, personPrincipal(admin, 'member'), { path: '/api/audit/export.csv' }).c)).text()).split('\r\n')
  }

  it("are in the brand's zone, which the header names", async () => {
    const rows = await csvAt('Asia/Tokyo')
    expect(rows[0]).toBe('"When (Asia/Tokyo)","Who","What","Detail"')
    expect(rows.some(r => r.startsWith('"2026-12-05 08:30:05",'))).toBe(true)
  })
})

describe('input (failure 5)', () => {
  it('refuses a bad cursor, a bad limit and an unknown parameter with 400', async () => {
    const before = await lastLineId(db)
    for (const q of ['cursor=***', 'cursor=YWJj', 'cursor=MA', 'limit=0', 'x=1']) expect((await read(`/api/audit?${q}`)).status, q).toBe(400)
    expect(await lastLineId(db)).toBe(before)
  })
})

describe('fix round 1', () => {
  const csvOf = async () => (await exportAudit(ctx(stores, personPrincipal(admin, 'member'), { path: '/api/audit/export.csv' }).c)).text()

  it('reads and exports an old setting line whose key left the registry or is no longer audit-safe, showing no value', async () => {
    await insertLine('setting.changed', { scope: 'brand', key: 'x:retired', value: 'Old Secret' })
    await insertLine('setting.changed', { scope: 'personal', key: 'n:gone', value: 'Another Secret' })
    const lines = await allLines(100)
    expect(lines.slice(0, 2).map(l => l.detail)).toEqual(['n:gone: changed (not shown)', 'x:retired: changed (not shown)'])
    const csv = await csvOf()
    expect(csv).toContain('x:retired: changed (not shown)')
    expect(csv + JSON.stringify(lines)).not.toMatch(/Secret/)
  })

  // Lines stored while proactive mode existed, the support grant's (one door), and any other line no shape reads, stay
  // readable.
  it('reads and exports retired and unreadable lines fail-soft: each kept, the pages past them reached, no argument shown', async () => {
    const grantId = 'g_retiredGrantAAAAAAAAAAAA'
    await insertLine('member.removed', { memberId: admin })
    const oldest = await lastLineId(db)
    // Route 181's line, route 187's and route 183's support lines, an unknown kind, a known kind whose
    // arguments don't fit, and a line whose arguments aren't an object.
    await insertLine('proactive.settings_changed', { changed: ['budget'], budgetMicro: 100_000_000, marker: 'Secret1' })
    await insertLine('support.access', { grantId, method: 'DELETE', route: '/api/watchlist/:id' })
    await insertLine('support.access', { grantId, method: 'GET', route: '/api/watchlist' })
    await insertLine('Odd Kind!', { marker: 'Secret2' })
    await insertLine('member.removed', { memberId: 42, marker: 'Secret3' })
    await db.prepare("INSERT INTO audit_log (at_ms, actor_id, action, args_json, req_id) VALUES (?, ?, 'grant.ended', '\"Secret4\"', 'r')").bind(1_800_000_000_000, admin).run()
    const logged: unknown[] = []
    const error = console.error
    console.error = (...a: unknown[]) => void logged.push(...a)
    let lines: AuditLine[]
    let csv: string
    try {
      lines = await allLines(2)
      csv = await csvOf()
    } finally {
      console.error = error
    }
    const newest = lines.slice(0, 6).map(l => [l.what, l.detail])
    expect(newest).toEqual([
      ['made a change this version no longer describes', 'grant.ended'],
      ['made a change this version can’t show', 'member.removed'],
      ['made a change this version no longer describes', 'unknown'],
      ['made a change this version no longer describes', 'support.access'],
      ['made a change this version no longer describes', 'support.access'],
      ['made a change this version no longer describes', 'proactive.settings_changed'],
    ])
    // Never dropped: the older line past them is still reached through the cursor.
    expect(lines.map(l => l.id)).toContain(oldest)
    for (const [what, detail] of newest) expect(csv).toContain(`"${what}","${detail}"`)
    expect(csv + JSON.stringify(lines)).not.toMatch(/Secret|budgetMicro|100000000/)
    // Logged by id and kind only, never the arguments; one log per read of each unreadable line.
    const events = logged.filter((l): l is { event: string; id: number; action: string } => (l as { event?: string }).event === 'audit_line_unreadable')
    expect(new Set(events.map(e => e.action))).toEqual(new Set(['proactive.settings_changed', 'support.access', 'unknown', 'member.removed', 'grant.ended']))
    expect(events.every(e => Object.keys(e).sort().join() === 'action,event,id')).toBe(true)
    expect(JSON.stringify(logged)).not.toMatch(/Secret/)
  })

  it('a write of a retired kind, the support grant\'s lines included, is still refused (writes stay strict)', async () => {
    const grantId = 'g_retiredGrantAAAAAAAAAAAA'
    const write = (args: unknown) => () => auditInsert({ atMs: 1, actorId: admin, requestId: 'r', target: null, args: args as AuditArgs }, null)
    expect(write({ action: 'proactive.settings_changed', changed: ['budget'], budgetMicro: 1 })).toThrow()
    expect(write({ action: 'support.access', grantId, method: 'DELETE', route: '/api/watchlist/:id' })).toThrow()
    expect(write({ action: 'unreadable', storedAction: 'x', known: false })).toThrow()
    expect(write({ action: 'support.attach', grantId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA' })).toThrow()
    expect(write({ action: 'grant.created', grantId, hours: 4 })).toThrow()
    expect(write({ action: 'member.removed', memberId: admin })).not.toThrow()
  })

  it('page 2 continues exactly after page 1 when lines are written in between (no repeat, no gap)', async () => {
    for (let i = 0; i < 6; i++) await insertLine('member.removed', { memberId: admin })
    const old = (await db.prepare('SELECT id FROM audit_log ORDER BY id DESC').all<{ id: number }>()).results.map(r => r.id)
    const p1 = AuditPageSchema.parse((await read('/api/audit?limit=3')).body)
    for (let i = 0; i < 4; i++) await insertLine('member.removed', { memberId: admin })
    const rest: number[] = []
    let cursor = p1.nextCursor
    while (cursor) {
      const p = AuditPageSchema.parse((await read(`/api/audit?limit=3&cursor=${cursor}`)).body)
      rest.push(...p.items.map(l => l.id))
      cursor = p.nextCursor
    }
    expect([...p1.items.map(l => l.id), ...rest]).toEqual(old)
  })

  it('the export defuses names that start like a formula (the route goes through csvCell)', async () => {
    const formula = await person(stores, { email: `f-${u}@example.test`, subject: `sf-${u}`, role: 'member', name: '=HYPERLINK("x")' })
    const at2 = await person(stores, { email: `g-${u}@example.test`, subject: `sg-${u}`, role: 'member', name: '@SUM(A1)' })
    await stores.settings.write({ owner: formula, scope: 'personal', key: 'g:theme', value: 'Dark', ifRev: 0 }, at(formula))
    await stores.settings.write({ owner: at2, scope: 'personal', key: 'g:theme', value: 'Light', ifRev: 0 }, at(at2))
    const rows = (await csvOf()).split('\r\n')
    expect(rows.some(r => r.includes(`,"'=HYPERLINK(""x"")","changed a setting","Theme: Dark"`))).toBe(true)
    expect(rows.some(r => r.includes(`,"'@SUM(A1)","changed a setting","Theme: Light"`))).toBe(true)
    expect(rows.some(r => /,"=|,"@/.test(r))).toBe(false)
  })
})

describe('the page reads as plain lines; the CSV keeps every change', () => {
  const toolChanged = (accountId: string, tool: string, change: string, atMs?: number) =>
    insertLine('connection.tool_changed', { accountId, tool, defHash: 'a'.repeat(64), change }, atMs)
  const csvRows = async () => (await (await exportAudit(ctx(stores, personPrincipal(admin, 'member'), { path: '/api/audit/export.csv' }).c)).text()).split('\r\n').filter(Boolean).slice(1)

  it("one refresh's tool changes on one connection are one line naming the tools; another connection or refresh is its own", async () => {
    await toolChanged('mcp:linear', 'linear_create_issue', 'new', 1_800_000_000_100)
    for (const [tool, change] of [['linear_list_issues', 'new'], ['linear_get_issue', 'new'], ['linear_whoami', 'changed']]) await toolChanged('mcp:linear', tool, change)
    await toolChanged('mcp:stripe', 'stripe_list_customers', 'new')
    const lines = (await allLines(100)).filter(l => l.what.startsWith('a connected tool'))
    expect(lines.map(l => [l.what, l.detail])).toEqual([
      ['a connected tool offered a new tool', 'Connected tool stripe: stripe_list_customers'],
      ['a connected tool offered 2 new tools and changed 1 tool', 'Connected tool linear: linear_whoami, linear_get_issue, linear_list_issues'],
      ['a connected tool offered a new tool', 'Connected tool linear: linear_create_issue'],
    ])
    expect((await csvRows()).filter(r => r.includes('a connected tool'))).toHaveLength(5)
  })

  it('a line about a routine names it as it is called now, and says nothing for one since purged', async () => {
    const rid = `rt_${'R'.repeat(22)}`
    await db.prepare(`INSERT INTO routines (id, origin, name, instruction, prompt_ref, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms)
      VALUES (?, 'team', 'Weekly sales report', 'Report the week.', NULL, 127, 9, 0, 'skip', 0, ?, 0, 0, 0)`).bind(rid, admin).run()
    await insertLine('routine.run_now', { routineId: rid, slotKey: `now|${rid}|key00001` })
    await insertLine('routine.run_now', { routineId: `rt_${'G'.repeat(22)}`, slotKey: `now|rt_${'G'.repeat(22)}|key00002` })
    const runs = (await allLines(100)).filter(l => l.what === 'ran a routine now').map(l => l.detail)
    expect(runs).toEqual(['', 'Weekly sales report'])
    expect((await csvRows()).filter(r => r.includes('ran a routine now'))).toEqual([expect.stringContaining('""'), expect.stringContaining('Weekly sales report')])
  })
})
