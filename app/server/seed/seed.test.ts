// The seed and the first Admin's SQL, on the real migrations. Ways they can fail, written down first:
//  1. the seed writes rows without their audit lines, or skips a part the test build needs (an Admin, two Members, a
//     pending invite, settings, the smoke row), or writes a row of a kind no one signs in as;
//  2. the seed runs twice over one database;
//  3. the first-admin SQL breaks on a value with quotes or other characters, or stores it altered;
//  4. it runs a value the schema refuses, or invites twice when run twice;
//  5. the store check falls due by itself while the specs run on the seeded brand.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { resolveTurnSettings } from '../api/runs.ts'
import { openStores } from '../db/stores.ts'
import { linesSince, reset } from '../db/test-support.ts'
import { slotsDue } from '../routines/slots.ts'
import type { Schedule } from '../routines/slots.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { SEED_INVITE, SEED_PEOPLE, SEED_TZ } from './brand.ts'
import { firstAdminSql } from './first-admin.ts'
import { seedBrand } from './seed.ts'

const db = env.DB
const stores = openStores(env)

describe('the seed (failures 1, 2)', () => {
  it('writes the invented brand through the data layer, each change with its line, and refuses a second run', async () => {
    const seeded = await seedBrand(db, stores, 1_800_000_000_000)
    const people = (await db.prepare("SELECT id, role, status, subject, email_norm FROM members WHERE kind = 'person' ORDER BY created_at_ms, id").all()).results
    expect(people).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: seeded.members.admin, role: 'admin', status: 'active', subject: SEED_PEOPLE.admin.subject }),
      expect.objectContaining({ id: seeded.members.dana, role: 'member', status: 'active', subject: SEED_PEOPLE.dana.subject }),
      expect.objectContaining({ id: seeded.members.leo, role: 'member', status: 'active' }),
      expect.objectContaining({ id: seeded.members.invite, status: 'invited', subject: null, email_norm: SEED_INVITE.email }),
    ]))
    expect(await db.prepare("SELECT DISTINCT kind FROM members ORDER BY kind").all()).toMatchObject({ results: [{ kind: 'person' }, { kind: 'service' }] })
    expect(seeded.members.smoke).toBe('m_smoke')
    const actions = (await linesSince(db, 0)).map(l => l.action)
    expect(actions.filter(a => a === 'member.invited')).toHaveLength(4)
    expect(actions.filter(a => a === 'member.bound')).toHaveLength(3)
    expect(actions.filter(a => a === 'setting.changed')).toHaveLength(10)
    expect((await stores.settings.list(seeded.members.dana, 'personal')).map(s => s.key)).toEqual(['g:name', 'g:theme', 'm:learn'])
    // The test build's brand has a spending cap, or every E2E turn is refused cap_reached.
    expect(await db.prepare("SELECT value_json FROM settings WHERE key = 's:cap'").first('value_json')).toBe('"$320"')
    // A newly seeded brand seeds t:websearch = true and uses 100 default steps; an explicit false turns search off.
    expect(await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 't:websearch'").first('value_json')).toBe('true')
    expect(await resolveTurnSettings(stores.settings, 'sonnet')).toMatchObject({ webSearch: true, maxTurns: 100 })
    await stores.settings.write({ owner: 'brand', scope: 'brand', key: 't:websearch', value: false, ifRev: 1 }, { actorId: seeded.members.admin, requestId: 'req-ws-off', nowMs: 1_800_000_999_000 })
    expect(await resolveTurnSettings(stores.settings, 'sonnet')).toMatchObject({ webSearch: false })
    await expect(seedBrand(db, stores, 1_800_000_000_000)).rejects.toThrow(/already has people/)
  })

  it('the store check is still on, and never due within ten hours of the seeding (failure 5)', async () => {
    const check = (await db.prepare('SELECT * FROM routines WHERE id = ?').bind(MORNING_CHECK_ROUTINE).first<Schedule & { id: string; enabled: number }>())!
    expect(check.enabled).toBe(1)
    // The first test's seeding: 3:00 AM in the brand's zone, with the migrations' 7:30 AM check ahead of it.
    const due = (hours: number) => slotsDue(check, SEED_TZ, 1_800_000_000_000, 1_800_000_000_000 + hours * 3_600_000).length
    expect([due(10), due(24)]).toEqual([0, 1])
  })

  it('an existing brand with no t:websearch row keeps web search off', async () => {
    await reset(db)
    expect(await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 't:websearch'").first()).toBeNull()
    expect(await resolveTurnSettings(stores.settings, 'sonnet')).toMatchObject({ webSearch: false })
  })
})

describe('the first Admin SQL (failures 3, 4)', () => {
  const nameArb = fc.string({ minLength: 1, maxLength: 80 }).filter(s => s.trim().length > 0 && !s.includes('\0'))
  test.prop([nameArb, fc.option(nameArb, { nil: undefined })], { numRuns: 50 })('runs as written and stores each value exactly', async (name, title) => {
    await reset(db)
    const email = `first-${Math.random().toString(36).slice(2, 8)}@example.test`
    const sql = firstAdminSql({ name, email, ...(title === undefined ? {} : { title }) }, 1_800_000_000_000)
    for (const s of sql) await db.prepare(s).run()
    for (const s of sql) await db.prepare(s).run()
    const rows = (await db.prepare('SELECT * FROM members WHERE email_norm = ?').bind(email).all<{ id: string; name: string; title: string | null; role: string; status: string }>()).results
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: name.trim(), title: title === undefined ? null : title.trim(), role: 'admin', status: 'invited' })
    const lines = (await linesSince(db, 0)).filter(l => l.target_id === rows[0].id)
    expect(lines.map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([['member.invited', 'm_system', { memberId: rows[0].id, role: 'admin' }]])
  })
  it('refuses a value the schema refuses', () => {
    expect(() => firstAdminSql({ name: 'Ok Name', email: 'not an email' }, 1)).toThrow()
    expect(() => firstAdminSql({ name: ' ', email: 'ok@example.test' }, 1)).toThrow()
  })
})
