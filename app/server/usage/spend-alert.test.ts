// The spending alert on real D1, through the hourly sweep (the retry) and by itself. Ways it can fail:
//  1. nobody is told when the month's spend reaches the alert level, or a member who isn't an active admin is;
//  2. it repeats: on each later settle or pass, or for a level already told this month;
//  3. a new month, or a level raised and reached, stays silent;
//  4. the alerts channel gets nothing, more than one post, or any of the bell's words;
//  5. it goes out below the level, or with no cap set;
//  6. a failure is lost instead of tried again by the next pass.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostNoticeRequest } from '../../hub/index/contract.ts'
import type { TaskContext, DueTask, Scheduler } from '../do/brand-agent/scheduler.ts'
import type { DeliveryBinding } from '../notify-slack/send.ts'
import { createUsageLedger } from './ledger.ts'
import { createUsageSweep, SWEEP_TASK_ID } from './sweep.ts'
import { NOV, db, resetUsage, setSetting, turnIn } from './test-fixtures.ts'

const ledger = createUsageLedger({ db })
const DEC = Date.UTC(2026, 11, 3, 12)

function fakeDelivery() {
  const posts: PostNoticeRequest[] = []
  const delivery: DeliveryBinding = {
    async postNotice(_scope, req) { posts.push(req); return { ok: true, value: { ts: '1.1' } } },
    async listChannels() { throw new Error('not used') },
    async checkChannel() { throw new Error('not used') },
  }
  return { delivery, posts }
}

let n = 0
const spend = async (micro: number, nowMs = NOV) => {
  const t = `t_alert_${++n}`
  await ledger.reserve(turnIn(t, { nowMs }))
  await ledger.settle(t, micro, nowMs)
}
/** One hourly pass (no turn is stranded, so it settles none); answers the lists it said changed. */
async function pass(nowMs = NOV, e: { DB: D1Database; HUB_DELIVERY?: unknown } = { DB: db }): Promise<string[]> {
  const lists: string[] = []
  const scheduler: Scheduler = { schedule: () => undefined, ensure: () => undefined, cancel: () => undefined }
  const task: DueTask = { id: SWEEP_TASK_ID, kind: 'usage-sweep', gen: 1, dueAtMs: nowMs, payload: null, attempts: 0 }
  const agent = { changed: (l: readonly string[]) => void lists.push(...l) }
  expect(await createUsageSweep(null)(task, { nowMs, env: e, sql: null, scheduler, agent } as unknown as TaskContext)).toEqual({ done: true })
  return lists
}
const bells = async () => (await db.prepare("SELECT audience_member_id AS who, body FROM notices WHERE template = 'spend_alert' ORDER BY at_ms, who").all<{ who: string; body: string }>()).results
const channel = async () => db.prepare("INSERT INTO notify_channels (channel_id, name, alerts, added_by, added_at_ms) VALUES ('C0ALERT001', 'ops-alerts', 1, 'm_system', 1)").run()

beforeEach(async () => {
  await resetUsage('$10')
  await setSetting('s:alert', '80%')
  await db.batch(['notice_reads', 'notices', 'notify_sends', 'notify_channels'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("DELETE FROM members WHERE id LIKE 'm_sa_%'").run()
  for (const [id, role, status] of [['m_sa_ada', 'admin', 'active'], ['m_sa_ben', 'admin', 'active'], ['m_sa_cam', 'member', 'active'], ['m_sa_dee', 'admin', 'removed']] as const) {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', ?, ?, ?, ?, 1)").bind(id, role, status, id, `${id}@example.com`).run()
  }
})

describe('the spending alert', () => {
  it('rings each active admin once when spend goes from 70% to 85%, whatever is settled after (failures 1, 2, 5)', async () => {
    await spend(7_000_000)
    expect(await pass()).toEqual([])
    expect(await bells()).toEqual([])
    await spend(1_500_000)
    expect(await pass()).toEqual(['notifications'])
    const told = await bells()
    expect(told.map(b => b.who)).toEqual(['m_sa_ada', 'm_sa_ben'])
    expect(told[0]!.body).toContain('80%')
    await spend(500_000)
    expect(await pass()).toEqual([])
    expect(await bells()).toEqual(told)
  })

  it('a level raised and reached, and a new month, are told again; a level already told is not (failures 2, 3)', async () => {
    await spend(8_500_000)
    await pass()
    await setSetting('s:alert', '90%')
    await pass()
    expect(await bells()).toHaveLength(2)
    await spend(500_000)
    await pass()
    expect(await bells()).toHaveLength(4)
    await setSetting('s:alert', '80%')
    await pass()
    expect(await bells()).toHaveLength(4)
    await spend(8_000_000, DEC)
    await pass(DEC)
    expect(await bells()).toHaveLength(6)
  })

  it('posts once to the alerts channel, in fixed words, and again only once per level (failure 4)', async () => {
    await channel()
    const { delivery, posts } = fakeDelivery()
    await spend(8_500_000)
    await pass(NOV, { DB: db, HUB_DELIVERY: delivery })
    await pass(NOV + 1, { DB: db, HUB_DELIVERY: delivery })
    expect(posts.map(p => [p.channelId, p.title, p.text])).toEqual([['C0ALERT001', 'Monthly spending reached your alert level', 'Open Inhouse for the details.']])
    expect(await bells()).toHaveLength(2)
  })

  it('with an alerts channel but no delivery, it is tried once, not on every pass (failure 2)', async () => {
    await channel()
    await spend(8_500_000)
    const lines = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'notify.send' AND args_json LIKE '%spend_alert%'").first<number>('n')
    const before = (await lines())!
    await pass()
    const after = (await lines())!
    expect(after - before).toBe(3)
    await pass()
    expect(await lines()).toBe(after)
  })

  it('at the 100% level it goes out once work pauses, a start hold short of the limit, and not before (failure 1)', async () => {
    await setSetting('s:alert', '100%')
    await spend(9_750_000)
    await pass()
    expect(await bells()).toEqual([])
    await spend(1)
    await pass()
    const told = await bells()
    expect(told.map(b => b.who)).toEqual(['m_sa_ada', 'm_sa_ben'])
    expect(told[0]!.body).toContain('paused')
    await pass()
    expect(await bells()).toHaveLength(2)
  })

  it('a changed limit is told on its own, once: raised and reached, or lowered below the spend (failures 2, 3)', async () => {
    await channel()
    const { delivery, posts } = fakeDelivery()
    const e = { DB: db, HUB_DELIVERY: delivery }
    await setSetting('s:cap', '$100')
    await spend(80_000_000)
    await pass(NOV, e)
    expect([(await bells()).length, posts.length]).toEqual([2, 1])
    await setSetting('s:cap', '$500')
    await pass(NOV, e)
    expect([(await bells()).length, posts.length]).toEqual([2, 1])
    await spend(320_000_000)
    await pass(NOV, e)
    await pass(NOV, e)
    expect([(await bells()).length, posts.length]).toEqual([4, 2])
    await setSetting('s:cap', '$300')
    await pass(NOV, e)
    await pass(NOV, e)
    expect([(await bells()).length, posts.length]).toEqual([6, 3])
  })

  it('a bell cut between its reservation and its notice is finished by the next pass, once (failure 6)', async () => {
    await spend(8_500_000)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let cut = false
    const down = new Proxy(db, { get(t, p) {
      if (p === 'prepare') return (sql: string) => { if (!cut && sql.startsWith('INSERT INTO notices')) { cut = true; throw new Error('fixture: down') } return t.prepare(sql) }
      const v = Reflect.get(t, p, t) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
    } })
    await pass(NOV, { DB: down })
    err.mockRestore()
    expect(cut).toBe(true)
    expect(await db.prepare("SELECT outcome FROM notify_sends WHERE notice_kind = 'spend_alert'").first('outcome')).toBe('reserved')
    await pass()
    expect((await bells()).map(b => b.who)).toEqual(['m_sa_ada', 'm_sa_ben'])
    await pass()
    expect(await bells()).toHaveLength(2)
  })

  it('says nothing with no cap set (failure 5)', async () => {
    await spend(8_500_000)
    await setSetting('s:cap', null)
    await pass()
    expect(await bells()).toEqual([])
  })

  it('a pass whose alert fails is logged and done, and the next pass tells them (failure 6)', async () => {
    await spend(8_500_000)
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const down = new Proxy(db, { get(t, p) {
      if (p === 'prepare') return (sql: string) => { if (sql.includes('notify_sends')) throw new Error('fixture: down'); return t.prepare(sql) }
      const v = Reflect.get(t, p, t) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
    } })
    await pass(NOV, { DB: down })
    expect(err).toHaveBeenCalledWith(expect.objectContaining({ event: 'spend_alert_failed' }))
    err.mockRestore()
    expect(await bells()).toEqual([])
    await pass()
    expect(await bells()).toHaveLength(2)
  })
})
