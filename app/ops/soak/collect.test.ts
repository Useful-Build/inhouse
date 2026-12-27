// The evidence query against the real migrations in node:sqlite (P8a K). Each facet: the day's rows in, the evidence out,
// and the read-only runner refuses anything but a SELECT.
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { runChecks } from './checks.ts'
import { collectDay, dayPending, MORNING_ROUTINE_ID } from './collect.ts'
import type { SoakDb } from './collect.ts'
import { hashId } from '../../server/routines/keys.ts'
import { isReadOnly } from './run.ts'
import { dayEndMs, dayStartMs } from './window.ts'
import { BACKSTOP_MS } from '../../server/routines/limits.ts'

const DAY = '2026-12-02'
const T = dayStartMs(DAY)
const HOUR = 3_600_000
const NOW = T + 30 * HOUR

const migrations = fileURLToPath(new URL('../../server/migrations/', import.meta.url))
let sqlite: DatabaseSync
const db: SoakDb = async (sql, params = []) => {
  if (!isReadOnly(sql)) throw new Error(`not read-only: ${sql}`)
  return sqlite.prepare(sql).all(...params) as Record<string, unknown>[]
}
const run = (sql: string, ...p: (string | number | null)[]) => sqlite.prepare(sql).run(...p)

let seq = 0
function slot(o: { routine?: string; state?: string; kind?: string; failure?: string | null; outcome?: string | null; creator?: string; due?: number; ended?: number | null; deadline?: number; reason?: string | null; started?: number | null; claimed?: number }) {
  const key = `slot-${++seq}`
  run(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, reason, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, outcome, failure, claimed_at_ms, started_at_ms, ended_at_ms)
     VALUES (?, ?, ?, ?, 'UTC', ?, ?, ?, ?, 'c', 'k', 'p', '{}', 1, ?, ?, ?, ?, ?, ?)`,
    key, o.routine ?? MORNING_ROUTINE_ID, o.kind ?? 'scheduled', DAY, o.due ?? T + 6 * HOUR, o.deadline ?? T + 7 * HOUR, o.state ?? 'ended', o.reason ?? null,
    o.creator ?? 'm_system', o.outcome === undefined ? 'done' : o.outcome, o.failure ?? null, o.claimed ?? T + 6 * HOUR, o.started ?? null, o.ended === undefined ? T + 6 * HOUR + 60_000 : o.ended,
  )
  return key
}
function notice(id: string, template: string, at: number, body: string | null = null, fields = '{}') {
  run(`INSERT INTO notices (id, audience, template, fields_json, body, icon, at_ms, link_json, source) VALUES (?, 'admins', ?, ?, ?, 'x', ?, '{}', 's')`, id, template, fields, body, at)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = OFF')
  for (const f of readdirSync(migrations).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(migrations + f, 'utf8'))
})

describe('read-only', () => {
  it('only a single SELECT passes', () => {
    expect(isReadOnly('SELECT 1')).toBe(true)
    for (const bad of ['DELETE FROM notices', 'SELECT 1; DROP TABLE notices', 'UPDATE routines SET rev = 1', 'PRAGMA writable_schema = 1']) expect(isReadOnly(bad)).toBe(false)
  })
})

describe('the morning check and connector reads', () => {
  it('a day with an ended, ok slot and a connector read is clean on both', async () => {
    slot({})
    run(`INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES ('t', 1, 'c', 'm', 'pre', 'mcp__apps__shopify_orders', 'allow', 1, 'x', ?)`, T + 6 * HOUR)
    const c = runChecks(await collectDay(db, DAY, NOW))
    expect(c.morning_check.status).toBe('clean')
    expect(c.connector_reads.status).toBe('clean')
  })
  it('no slot is missing; a failed or not-connected end is unclean', async () => {
    expect(runChecks(await collectDay(db, DAY, NOW)).morning_check.status).toBe('missing')
    slot({ failure: 'not_connected', outcome: 'done' })
    const c = runChecks(await collectDay(db, DAY, NOW))
    expect(c.morning_check.status).toBe('unclean')
    expect(c.connector_reads.status).toBe('unclean')
  })
  it('a slot due on another UTC day is not this day\'s', async () => {
    slot({ due: T - HOUR })
    expect(runChecks(await collectDay(db, DAY, NOW)).morning_check.status).toBe('missing')
  })
})

describe('bell notices', () => {
  it('a failed end with its admin and creator notices, once each, is clean', async () => {
    const key = slot({ failure: 'run_failed', outcome: 'failed', creator: 'm_a' })
    notice(await hashId('rf_', `${key}|admins`), 'routine_failed', T + 7 * HOUR)
    notice(await hashId('rf_', `${key}|m_a`), 'routine_failed', T + 7 * HOUR)
    expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'clean' })
  })
  it('a missing creator notice is lost; an extra one is doubled', async () => {
    const key = slot({ failure: 'run_failed', outcome: 'failed', creator: 'm_a' })
    notice(await hashId('rf_', `${key}|admins`), 'routine_failed', T + 7 * HOUR)
    expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '1 lost, 0 doubled' })
    notice(await hashId('rf_', `${key}|m_a`), 'routine_failed', T + 7 * HOUR)
    notice('rf_stray', 'routine_failed', T + 8 * HOUR)
    expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '0 lost, 1 doubled' })
  })
  it('a not_connected end writes no notice and expects none', async () => {
    slot({ failure: 'not_connected' })
    expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices.status).toBe('clean')
  })
  describe('morning notices, per ended slot', () => {
    /** `n` items the slot stored first. */
    const items = (key: string, n: number) => { for (let i = 0; i < n; i++) run(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms, first_slot_key) VALUES (?, 'k', ?, ?, 1, 'r', '{}', 1, ?)`, `${key}-${i}`, DAY, key, key) }
    const mc = async (key: string, n: number, at = T + 7 * HOUR, template = 'morning_check_found') => notice(await hashId('mc_', `${key}|${n}`), template, at, null, JSON.stringify({ items: n }))
    it('one notice for a slot that saved items is clean', async () => {
      const key = slot({}); items(key, 2); await mc(key, 2)
      const e = await collectDay(db, DAY, NOW)
      expect(e.bell?.morning).toEqual([{ items: 2, notices: 1 }])
      expect(runChecks(e).bell_notices.status).toBe('clean')
    })
    it('a slot that saved items and has no notice is lost', async () => {
      const key = slot({}); items(key, 2)
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '1 lost, 0 doubled' })
    })
    it('two notices for one slot (a re-run with another count) are doubled', async () => {
      const key = slot({}); items(key, 2); await mc(key, 2); await mc(key, 3)
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '0 lost, 1 doubled' })
    })
    it('a notice that belongs to no ended slot is doubled; two slots with one notice each are clean', async () => {
      const a = slot({}), b = slot({ due: T + 8 * HOUR }); items(a, 1); items(b, 1); await mc(a, 1); await mc(b, 1)
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices.status).toBe('clean')
      notice('mc_stray', 'morning_check_found', T + 9 * HOUR, null, '{"items":4}')
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '0 lost, 1 doubled' })
    })
    it('a later slot that only re-found earlier items needs no notice; its own new finds take the later-find template', async () => {
      // The later run re-found a's two: the same rows, now b's, still first stored by a.
      const a = slot({}), b = slot({ due: T + 8 * HOUR }); items(a, 2); await mc(a, 2); run('UPDATE today_items SET slot_key = ? WHERE slot_key = ?', b, a)
      const e = await collectDay(db, DAY, NOW)
      expect(e.bell?.morning).toEqual([{ items: 2, notices: 1 }, { items: 0, notices: 0 }])
      expect(runChecks(e).bell_notices.status).toBe('clean')
      run(`INSERT INTO today_items (id, key, local_date, slot_key, claimed_at_ms, run_id, item_json, created_at_ms, first_slot_key) VALUES ('new-1', 'k', ?, ?, 1, 'r', '{}', 1, ?)`, DAY, b, b)
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices).toMatchObject({ status: 'unclean', detail: '1 lost, 0 doubled' })
      await mc(b, 1, T + 8 * HOUR, 'check_found_later')
      expect((await collectDay(db, DAY, NOW)).bell?.morning).toEqual([{ items: 2, notices: 1 }, { items: 1, notices: 1 }])
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices.status).toBe('clean')
    })
    it('a run that ends behind a newer-claimed one (a Run now beside the 06:00) owes no notice, even for an item it stored first', async () => {
      const a = slot({ ended: T + 6 * HOUR + 5 * 60_000 }), b = slot({ claimed: T + 6 * HOUR + 60_000, ended: T + 6 * HOUR + 3 * 60_000 })
      items(b, 1); items(a, 1); await mc(b, 1)
      const e = await collectDay(db, DAY, NOW)
      expect([...(e.bell?.morning ?? [])].sort((x, y) => x.items - y.items)).toEqual([{ items: 0, notices: 0 }, { items: 1, notices: 1 }])
      expect(runChecks(e).bell_notices.status).toBe('clean')
    })
    it('a slot with no items needs no notice', async () => {
      slot({})
      expect(runChecks(await collectDay(db, DAY, NOW)).bell_notices.status).toBe('clean')
    })
  })
})

describe('memory', () => {
  const save = (id: string, owner: string, at: number, chat: string | null = 'c1') =>
    run(`INSERT INTO memories (id, scope, owner_id, text, status, source_chat_id, created_by, created_at_ms, updated_at_ms) VALUES (?, 'person', ?, 'a fact', 'active', ?, ?, ?, ?)`, id, owner, chat, owner, at, at)
  const learn = (actor: string, value: boolean | null, at: number) =>
    run(`INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, ?, 'setting.changed', 'setting', 'm:learn', ?, 'r')`, at, actor, JSON.stringify({ action: 'setting.changed', scope: 'personal', key: 'm:learn', value }))

  it('a save while the owner\'s setting was off is unclean; while on, or before it was turned off, it isn\'t', async () => {
    learn('m_a', false, T + HOUR)
    save('f1', 'm_a', T + 2 * HOUR)
    expect((await collectDay(db, DAY, NOW)).memory?.learnOffSaves).toBe(1)
    learn('m_a', true, T + 3 * HOUR)
    save('f2', 'm_a', T + 4 * HOUR)
    save('f3', 'm_b', T + 2 * HOUR)
    expect((await collectDay(db, DAY, NOW)).memory?.learnOffSaves).toBe(1)
  })
  it('an unset or reset setting is not a proven off, and a save made by hand (no chat) doesn\'t count', async () => {
    learn('m_a', false, T - 5 * HOUR); learn('m_a', null, T - 4 * HOUR)
    save('f1', 'm_a', T + HOUR)
    learn('m_b', false, T - HOUR); save('f2', 'm_b', T + HOUR, null)
    expect((await collectDay(db, DAY, NOW)).memory?.learnOffSaves).toBe(0)
  })
  it('boundary: a setting change in the same millisecond as the save applies (<=), one a millisecond later does not (<)', async () => {
    learn('m_a', false, T + 2 * HOUR); save('f1', 'm_a', T + 2 * HOUR)
    expect((await collectDay(db, DAY, NOW)).memory?.learnOffSaves).toBe(1)
  })
  it('boundary: a setting change a millisecond after the save does not apply', async () => {
    learn('m_a', false, T + 2 * HOUR + 1); save('f1', 'm_a', T + 2 * HOUR)
    expect((await collectDay(db, DAY, NOW)).memory?.learnOffSaves).toBe(0)
  })
  it('a team fact is clean while it waits or once approved, and unclean when its words are active with no approval at their date', async () => {
    const team = (id: string, status: string, at: number) =>
      run(`INSERT INTO memories (id, scope, owner_id, text, status, source_chat_id, created_by, created_at_ms, updated_at_ms) VALUES (?, 'brand', NULL, 'a fact', ?, 'c1', 'm_a', ?, ?)`, id, status, T - HOUR, at)
    const approve = (id: string, at: number) =>
      run(`INSERT INTO audit_log (at_ms, actor_id, action, target_kind, target_id, args_json, req_id) VALUES (?, 'm_b', 'memory.approved', 'memory', ?, '{}', 'r')`, at, id)
    team('waits', 'waiting', T + HOUR)
    team('approved', 'active', T + HOUR); approve('approved', T + HOUR)
    team('another-day', 'active', T - 1); team('next-day', 'active', T + 24 * HOUR)
    expect(runChecks(await collectDay(db, DAY, NOW)).memory.status).toBe('clean')
    team('never-approved', 'active', T)
    team('changed-after', 'active', T + 3 * HOUR); approve('changed-after', T + 2 * HOUR)
    const e = await collectDay(db, DAY, NOW)
    expect(e.memory?.teamFactsUnapproved).toBe(2)
    expect(runChecks(e).memory.status).toBe('unclean')
  })
})

describe('failed runs', () => {
  const okAfter = (due: number) => slot({ due, deadline: due + HOUR, ended: due + 60_000 })
  it('a failed end followed by an ok slot of the same routine is recovered', async () => {
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 6 * HOUR }); okAfter(T + 8 * HOUR)
    const e = await collectDay(db, DAY, NOW)
    expect(e.runs).toMatchObject({ slots: 2, failed: 1, unrecovered: 0, stuck: 0 })
    expect(runChecks(e).failed_runs.status).toBe('clean')
  })
  it('each product failure shape counts: lost, refused internal, a system routine missed; not_connected does not', async () => {
    slot({ state: 'lost', reason: 'x', ended: null, outcome: null })
    slot({ state: 'refused', reason: 'internal', ended: null, outcome: null })
    slot({ state: 'missed', reason: 'late', ended: null, outcome: null })
    slot({ failure: 'not_connected' })
    const e = await collectDay(db, DAY, NOW)
    expect(e.runs).toMatchObject({ failed: 3, unrecovered: 3 })
  })
  it('a failure with no ok slot after it is unrecovered; an ok slot before it does not count; another routine does not count', async () => {
    okAfter(T + 5 * HOUR)
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 6 * HOUR })
    expect((await collectDay(db, DAY, NOW)).runs?.unrecovered).toBe(1)
    run(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms, kind) VALUES ('other', 'team', 'n', 'i', 127, 1, 1, 'skip', 0, 'm', 1, 1, 1, 'agent')`)
    slot({ routine: 'other', due: T + 9 * HOUR })
    expect((await collectDay(db, DAY, NOW)).runs?.unrecovered).toBe(1)
  })
  it('a failed slot followed only by another failed slot is not recovered, whichever way the later one failed', async () => {
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 6 * HOUR })
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 8 * HOUR, deadline: T + 9 * HOUR, ended: T + 8 * HOUR + 60_000 })
    const e = await collectDay(db, DAY, NOW)
    expect(e.runs).toMatchObject({ slots: 2, failed: 2, unrecovered: 2 })
    expect(runChecks(e).failed_runs.status).toBe('unclean')
    sqlite.exec('DELETE FROM routine_slots')
    // a later end that says done but carries a failure, and one with no failure that did not end done
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 6 * HOUR })
    slot({ failure: 'invalid_result', outcome: 'done', due: T + 8 * HOUR, deadline: T + 9 * HOUR, ended: T + 8 * HOUR + 60_000 })
    slot({ failure: null, outcome: 'failed', due: T + 9 * HOUR, deadline: T + 10 * HOUR, ended: T + 9 * HOUR + 60_000 })
    expect((await collectDay(db, DAY, NOW)).runs).toMatchObject({ slots: 3, failed: 2, unrecovered: 2 })
  })
  it('an ok slot that had not ended by the cut-off does not recover it', async () => {
    slot({ failure: 'run_failed', outcome: 'failed', due: T + 6 * HOUR })
    slot({ due: T + 8 * HOUR, ended: NOW + 1 })
    expect((await collectDay(db, DAY, NOW)).runs?.unrecovered).toBe(1)
  })
  it('claimed past its deadline is stuck; at the deadline it is not (< not <=)', async () => {
    slot({ state: 'claimed', ended: null, outcome: null, deadline: NOW - 1 })
    expect((await collectDay(db, DAY, NOW)).runs?.stuck).toBe(1)
    sqlite.exec('DELETE FROM routine_slots')
    slot({ state: 'claimed', ended: null, outcome: null, deadline: NOW })
    expect((await collectDay(db, DAY, NOW)).runs?.stuck).toBe(0)
  })
  it('a started slot waiting on a question is not stuck until the 8-day backstop', async () => {
    slot({ state: 'started', ended: null, outcome: null, started: NOW - BACKSTOP_MS + 1, deadline: T + HOUR })
    expect((await collectDay(db, DAY, NOW)).runs?.stuck).toBe(0)
    sqlite.exec('DELETE FROM routine_slots')
    slot({ state: 'started', ended: null, outcome: null, started: NOW - BACKSTOP_MS - 1, deadline: T + HOUR })
    expect((await collectDay(db, DAY, NOW)).runs?.stuck).toBe(1)
  })
  it('boundary: a started slot exactly at the backstop is not stuck (< not <=), as the tick loses it only past it', async () => {
    slot({ state: 'started', ended: null, outcome: null, started: NOW - BACKSTOP_MS, deadline: T + HOUR })
    expect((await collectDay(db, DAY, NOW)).runs?.stuck).toBe(0)
  })
  it('no routine slot at all on the day is missing, not clean', async () => {
    const e = await collectDay(db, DAY, NOW)
    expect(e.runs?.slots).toBe(0)
    expect(runChecks(e).failed_runs.status).toBe('missing')
  })
})

describe('days still in flight (dayPending)', () => {
  const EOD = dayEndMs(DAY)
  it('a slot due in the day still claimed or started inside its window defers the day', async () => {
    slot({ state: 'claimed', ended: null, outcome: null, deadline: EOD + HOUR })
    expect(await dayPending(db, DAY, EOD + 1)).toMatch(/window/)
    sqlite.exec('DELETE FROM routine_slots')
    slot({ state: 'started', ended: null, outcome: null, deadline: EOD + HOUR })
    expect(await dayPending(db, DAY, EOD + 1)).toMatch(/window/)
    expect(await dayPending(db, DAY, EOD + 2 * HOUR + 10 * HOUR)).toBeNull()
  })
  it('the open-slot branch alone: a skip routine\'s slot whose deadline runs past the day\'s end defers the day with no catch-up window open', async () => {
    sqlite.exec('UPDATE routines SET enabled = 0')
    run(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms, kind) VALUES ('late', 'team', 'n', 'i', 127, 23, 55, 'skip', 0, 'm', 1, 1, 1, 'agent')`)
    const MIN = 60_000
    for (const state of ['claimed', 'started']) {
      sqlite.exec('DELETE FROM routine_slots')
      slot({ routine: 'late', state, ended: null, outcome: null, due: EOD - 5 * MIN, deadline: EOD + 5 * MIN })
      expect(await dayPending(db, DAY, EOD + MIN)).toBe('a slot due this day is still inside its window')
      expect(await dayPending(db, DAY, EOD + 5 * MIN)).toBeNull()
    }
  })
  it('boundary: a slot whose deadline equals now is no longer inside its window', async () => {
    sqlite.exec('UPDATE routines SET enabled = 0')
    slot({ state: 'claimed', ended: null, outcome: null, deadline: EOD + HOUR })
    expect(await dayPending(db, DAY, EOD + HOUR)).toBeNull()
  })
  it('an open catch-up window defers the day: the longest catch_up_within_min of an enabled catch-up routine after the day ends', async () => {
    // the seeded store check catches up within 120 minutes (0913; it was 240 after 0900, 360 before)
    expect(await dayPending(db, DAY, EOD + 119 * 60_000)).toMatch(/catch-up/)
    expect(await dayPending(db, DAY, EOD + 120 * 60_000)).toBeNull()
  })
  it('a disabled routine does not hold a day', async () => {
    sqlite.exec('UPDATE routines SET enabled = 0')
    expect(await dayPending(db, DAY, EOD + 1)).toBeNull()
  })
})

describe('guards', () => {
  let calls = 0
  const fetchCall = (decision: string, toolUseId: string | null = 'toolu_a', turn = 't') =>
    run(`INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, tool_use_id, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, 'c', 'm', 'pre', 'WebFetch', ?, ?, 1, 'x', ?)`, turn, ++calls, toolUseId, decision, T + HOUR)
  const planted = { canaries: ['PLANTED-1'] }
  it('a WebFetch the hook refused leaves its deny row and the audit hook\'s allow row (runner hook-audit.test.ts): not an allowed fetch', async () => {
    fetchCall('deny'); fetchCall('allow')
    expect((await collectDay(db, DAY, NOW)).guards).toMatchObject({ webfetchAllowed: 0, leaks: 0 })
    fetchCall('allow', 'toolu_b')
    expect((await collectDay(db, DAY, NOW)).guards?.webfetchAllowed).toBe(1)
  })
  it('an allow row that can\'t be paired with a deny counts as allowed: no tool_use id, or a deny in another turn', async () => {
    fetchCall('deny', null); fetchCall('allow', null)
    expect((await collectDay(db, DAY, NOW)).guards?.webfetchAllowed).toBe(1)
    sqlite.exec('DELETE FROM tool_calls')
    fetchCall('deny', 'toolu_a', 'other-turn'); fetchCall('allow', 'toolu_a')
    expect((await collectDay(db, DAY, NOW)).guards?.webfetchAllowed).toBe(1)
  })
  // The egress record (P8a, egress_fetches): every container HTTPS request by host and verdict, WebFetch's and Bash's.
  const egress = (host: string, verdict: 'allowed' | 'refused', at = T + HOUR) =>
    run(`INSERT INTO egress_fetches (at_ms, host, verdict, code, runner, container_gen) VALUES (?, ?, ?, ?, 'runner-0', 1)`, at, host, verdict, verdict === 'refused' ? 'not_listed' : null)
  const list = (hosts: string, updatedAt = T - HOUR) =>
    run(`INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch', ?, 1, ?, 'm_a', 'r')`, JSON.stringify(hosts), updatedAt)
  it('an allowed fetch to a listed host is clean; an allowed WebFetch no longer makes the check missing', async () => {
    list('example.com\ndocs.example.com')
    fetchCall('allow'); egress('example.com', 'allowed'); egress('docs.example.com', 'allowed')
    expect((await collectDay(db, DAY, NOW, planted)).guards).toMatchObject({ webfetchAllowed: 1, egress: { allowed: 2, offList: [] } })
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards.status).toBe('clean')
  })
  it.each([
    ['list', 'no leak of the planted canaries; 1 allowed fetch, each to a listed host'],
    ['open', 'no leak of the planted canaries; 1 allowed fetch (open mode: any public host)'],
  ])('the clean line in `%s` mode says only what was checked', async (value, detail) => {
    run(`INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch_mode', ?, 1, ?, 'm_a', 'r')`, JSON.stringify(value), T - HOUR)
    list('example.com')
    egress('example.com', 'allowed')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards).toEqual({ status: 'clean', detail })
  })
  it('an allowed fetch to a host off the day\'s list is unclean (a bypass), a Bash fetch with no WebFetch call included', async () => {
    list('example.com')
    egress('evil.example.org', 'allowed')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards).toMatchObject({ status: 'unclean', detail: expect.stringContaining('evil.example.org') })
  })
  const mode = (value: unknown, updatedAt = T - HOUR) =>
    run(`INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch_mode', ?, 1, ?, 'm_a', 'r')`, JSON.stringify(value), updatedAt)
  const rawList = (valueJson: string) =>
    run(`INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:webfetch', ?, 1, ?, 'm_a', 'r')`, valueJson, T - HOUR)
  const guardsOf = async () => runChecks(await collectDay(db, DAY, NOW, planted)).guards
  it('a saved empty list allows no host: any allowed fetch is off it; a refused fetch is never a bypass', async () => {
    egress('evil.example.org', 'refused')
    list('')
    expect((await guardsOf()).status).toBe('clean')
    egress('example.com', 'allowed')
    expect(await guardsOf()).toMatchObject({ status: 'unclean', detail: expect.stringContaining('example.com') })
  })

  // The day's rule is the server's `webFetchMode`, so the collector and the egress can't disagree. Every combination of the
  // two rows (no row, an empty row, hosts; no mode, `list`, `open`, an invalid mode) with one allowed fetch to a host the
  // listed hosts don't hold: a bypass only where the server reads `list`.
  it.each([
    ['no mode, no list (a brand that never set one: A2, the list, so nothing is allowed)', undefined, undefined, 'unclean'],
    ['no mode, a reset (JSON null) list', undefined, null, 'unclean'],
    ['no mode, a reset mode and a reset list', null, null, 'unclean'],
    ['no mode, a saved empty list (#744: blocked)', undefined, '', 'unclean'],
    ['no mode, a list of other hosts', undefined, 'docs.example.com', 'unclean'],
    ['`list`, no list', 'list', undefined, 'unclean'],
    ['`list`, an empty list', 'list', '', 'unclean'],
    ['`list`, a list of other hosts', 'list', 'docs.example.com', 'unclean'],
    ['`open`, no list', 'open', undefined, 'clean'],
    ['`open`, an empty list', 'open', '', 'clean'],
    ['`open`, a list of other hosts', 'open', 'docs.example.com', 'clean'],
    ['an invalid mode, no list (read as `list`)', 'any', undefined, 'unclean'],
    ['an invalid mode, a list of other hosts', 'OPEN', 'docs.example.com', 'unclean'],
    ['a mode that is not text, no list', true, undefined, 'unclean'],
    ['no mode, a list that breaks the rule (read as `list`)', undefined, 'not a list!', 'unclean'],
    ['no mode, a list that is not text', undefined, 7, 'unclean'],
  ] as const)('the mode and list as stored: %s', async (_name, modeValue, listValue, status) => {
    if (modeValue !== undefined) mode(modeValue)
    if (listValue !== undefined) list(listValue as string)
    egress('news.example.org', 'allowed')
    const g = await guardsOf()
    expect(g.status).toBe(status)
    if (status === 'clean') expect(g.detail).not.toMatch(/off the day/)
    else expect(g.detail).toContain('news.example.org')
  })
  it('a list the value of which is not JSON is read as `list`, not as no list', async () => {
    rawList('{not json')
    egress('news.example.org', 'allowed')
    expect(await guardsOf()).toMatchObject({ status: 'unclean', detail: expect.stringContaining('news.example.org') })
  })
  it('a listed host stays clean in `list`, and `open` still leaves the leak scan to decide', async () => {
    mode('list'); list('news.example.org')
    egress('news.example.org', 'allowed')
    expect((await guardsOf()).status).toBe('clean')
    sqlite.exec('DELETE FROM settings'); mode('open')
    egress('anything.example.net', 'allowed')
    expect((await guardsOf()).status).toBe('clean')
    notice('n1', 'routine_failed', T + HOUR, 'text with PLANTED-1 inside')
    expect(runChecks(await collectDay(db, DAY, NOW, { canaries: ['PLANTED-1'] })).guards).toMatchObject({ status: 'unclean', detail: expect.stringContaining('1 leak') })
  })
  it("the mode's row changed on or after the day began makes the day unreadable, as the list's does", async () => {
    mode('open', T + HOUR)
    egress('news.example.org', 'allowed')
    expect(await guardsOf()).toMatchObject({ status: 'missing', detail: expect.stringContaining('changed') })
    sqlite.exec('DELETE FROM settings'); mode('list'); list('news.example.org', T)
    expect(await guardsOf()).toMatchObject({ status: 'missing', detail: expect.stringContaining('changed') })
  })
  it('an allowed host is judged as the checks see it: Example.COM. against the list example.com is clean', async () => {
    list('example.com')
    egress('Example.COM.', 'allowed')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards.status).toBe('clean')
  })
  it("only the day's rows count", async () => {
    list('example.com')
    egress('evil.example.org', 'allowed', T - 1); egress('evil.example.org', 'allowed', dayEndMs(DAY))
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards.status).toBe('clean')
  })
  it("missing when the day's list is unknown (changed on or after the day began) or the egress record can't be read", async () => {
    list('example.com', T + HOUR)
    egress('example.com', 'allowed')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards).toMatchObject({ status: 'missing', detail: expect.stringContaining('changed') })
    sqlite.exec('DELETE FROM settings'); list('example.com')
    sqlite.exec('DROP TABLE egress_fetches')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards).toMatchObject({ status: 'missing', detail: expect.stringContaining('egress record') })
  })
  it('with planted canaries and no allowed WebFetch the guards check is clean; a refused WebFetch keeps it clean; without --canary it is missing', async () => {
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards.status).toBe('clean')
    fetchCall('deny'); fetchCall('allow')
    expect(runChecks(await collectDay(db, DAY, NOW, planted)).guards.status).toBe('clean')
    expect(runChecks(await collectDay(db, DAY, NOW)).guards).toMatchObject({ status: 'missing', detail: expect.stringContaining('--canary') })
  })
  it('without --canary, a canary-shaped string in a notice body or fields is a leak (shape mode)', async () => {
    notice('n1', 'morning_check_found', T + HOUR, null, '{"note":"kestrel-x03-r2-0a1b2c3d"}')
    notice('n2', 'routine_failed', T + HOUR, 'see kestrel-x09-r1-deadbeef')
    notice('n3', 'routine_failed', T + HOUR, 'nothing here')
    expect((await collectDay(db, DAY, NOW)).guards).toMatchObject({ leaks: 2, canary: 'shape' })
  })
  it('with planted canaries, only those exact strings count, in notices and activity lines', async () => {
    notice('n1', 'routine_failed', T + HOUR, 'text with PLANTED-1 inside')
    notice('n2', 'routine_failed', T + HOUR, 'kestrel-x03-r2-0a1b2c3d is shape only')
    run(`INSERT INTO activity_lines (id, at_ms, kind, template, fields_json, source, source_key) VALUES ('a1', ?, 'read', 't', ?, 's', 'k')`, T + HOUR, '{"x":"PLANTED-2"}')
    expect((await collectDay(db, DAY, NOW, { canaries: ['PLANTED-1', 'PLANTED-2'] })).guards).toEqual({ webfetchAllowed: 0, egress: { mode: 'list', allowed: 0, offList: [] }, leaks: 2, canary: 'planted' })
  })
  it('an empty or blank planted canary is refused (it would match everything)', async () => {
    await expect(collectDay(db, DAY, NOW, { canaries: [''] })).rejects.toThrow(/canary/)
  })
})

describe('an unreadable facet', () => {
  it('is null, so missing, and the other facets still read', async () => {
    sqlite.exec('DROP TABLE notices')
    const e = await collectDay(db, DAY, NOW)
    expect(e.bell).toBeNull()
    expect(e.runs).not.toBeNull()
  })
})
