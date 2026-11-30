// Retention over Stage 1 M5-R's stores (N71, migration 0840), with a pinned clock. Ways it can fail, written down first:
//  1. an open finding goes by its age, or a resolved one stays past the steps cutoff from its last change (or the row
//     exactly at the cutoff goes);
//  2. a brief, an ended background run or a settled triage call stays past the steps cutoff, or an open run or a held
//     call goes while it runs;
//  3. a removed watchlist check stays past 30 days, goes early, goes while an open finding still names it, or a
//     suggested, active or declined check goes at all.
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { openStores } from '../../../server/db/stores.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import { token } from '../../delete/test-support.ts'
import { planRetention, runRetention } from '../../retention/retention.ts'
import { DEFAULT_DAYS, periodsFor } from '../../retention/rules.ts'
import { tables } from '../../tables/index.ts'

const db = env.DB
const bucket = env.FILES as R2Bucket
const DAY = 86_400_000
const NOW = 2_400_000_000_000
const STEPS = NOW - DEFAULT_DAYS.steps * DAY
const TRASH = NOW - DEFAULT_DAYS.trash * DAY
let wall = 3_000_000_000_000

const entry = (name: string) => {
  const e = tables.find(t => t.name === name)
  if (!e) throw new Error(`no entry ${name}`)
  return e
}
async function retain(stores: string[]) {
  const registry = stores.map(entry)
  const d = { db, bucket, at: { actorId: SYSTEM_MEMBER_ID, requestId: `req-${token()}`, nowMs: NOW }, clock: () => ++wall, registry }
  const plan = await planRetention(d, { periods: periodsFor(registry) })
  return runRetention(d, plan)
}
const ids = async (table: string, key: string) => (await db.prepare(`SELECT ${key} AS id FROM ${table} ORDER BY ${key}`).all<{ id: string }>()).results.map(r => r.id)
/** A 22-character tail, so ids fit their CHECK (`wc_` or `fd_` + 22). */
const tail = (label: string) => label.padEnd(22, 'A')

const finding = (label: string, state: 'open' | 'resolved', changedMs: number, check = tail('kept')) => db.prepare(
  `INSERT INTO findings (id, dedupe_key, check_id, entity_key, episode, state, urgent, fields_json, fingerprint, verdict, status, first_seen_ms, last_seen_ms, last_changed_ms)
   VALUES (?, ?, ?, ?, 1, ?, 0, '{}', ?, 'tell', 'none', ?, ?, ?)`,
).bind(`fd_${tail(label)}`, label.padEnd(64, '0'), `wc_${check}`, label, state, 'f'.repeat(64), changedMs, changedMs, changedMs)
const check = (label: string, state: 'suggested' | 'active' | 'declined' | 'removed', removedMs: number | null) => db.prepare(
  `INSERT INTO watch_checks (id, state, name, mode, script, script_hash, tools_json, rule_json, entity, watch_json, every_min, urgent, may_act, enabled, created_at_ms, removed_at_ms)
   VALUES (?, ?, 'A check', 'threshold', 'return 1', ?, '[]', '{}', 'sku', '[]', 120, 0, 0, 1, 1, ?)`,
).bind(`wc_${tail(label)}`, state, 'a'.repeat(64), removedMs)

beforeAll(async () => {
  await seedBrand(db, openStores(env), NOW - 4000 * DAY)
  await db.batch([
    finding('openOld', 'open', STEPS - 10 * DAY),
    finding('resolvedOld', 'resolved', STEPS - 1),
    finding('resolvedAt', 'resolved', STEPS),
    finding('resolvedNew', 'resolved', NOW - DAY),
    // Names the removed check below, so that check is kept.
    finding('openNamesRemoved', 'open', NOW - DAY, tail('removedNamed')),
    db.prepare("INSERT INTO proactive_briefs (local_date, body_json, built_at_ms) VALUES ('2040-01-01', '{}', ?), ('2045-01-01', '{}', ?)").bind(STEPS - 1, STEPS),
    db.prepare(`INSERT INTO proactive_runs (id, finding_id, episode, epoch, check_rev, state, claimed_at_ms, ended_at_ms) VALUES
      ('run_open', 'fd_x', 1, 1, 1, 'claimed', 1, NULL), ('run_old', 'fd_x', 1, 1, 1, 'ended', 1, ?), ('run_at', 'fd_x', 1, 1, 1, 'refused', 1, ?)`).bind(STEPS - 1, STEPS),
    db.prepare("INSERT INTO usage_months (month, cap_micro) VALUES ('2040-01:proactive', 0)"),
    db.prepare(`INSERT INTO usage_calls (call_id, month, pool_day, reserved_micro, state, created_at_ms, settled_at_ms) VALUES
      ('call_held', '2040-01:proactive', '2040-01-01', 1, 'held', 1, NULL), ('call_old', '2040-01:proactive', '2040-01-01', 1, 'settled', 1, ?),
      ('call_at', '2040-01:proactive', '2040-01-01', 1, 'released', 1, ?)`).bind(STEPS - 1, STEPS),
    check('removedOld', 'removed', TRASH - 1),
    check('removedAt', 'removed', TRASH),
    check('removedNamed', 'removed', TRASH - 10 * DAY),
    check('suggested', 'suggested', null),
    check('active', 'active', null),
    check('declined', 'declined', null),
  ])
})

it('a resolved finding goes strictly past the steps cutoff from its last change; an open one never (failure 1)', async () => {
  await retain(['findings'])
  expect(await ids('findings', 'id')).toEqual([`fd_${tail('openNamesRemoved')}`, `fd_${tail('openOld')}`, `fd_${tail('resolvedAt')}`, `fd_${tail('resolvedNew')}`])
})

it('briefs, ended runs and settled calls go past the steps cutoff; an open run and a held call stay (failure 2)', async () => {
  await retain(['proactive_briefs', 'proactive_runs', 'usage_calls'])
  expect(await ids('proactive_briefs', 'local_date')).toEqual(['2045-01-01'])
  expect(await ids('proactive_runs', 'id')).toEqual(['run_at', 'run_open'])
  expect(await ids('usage_calls', 'call_id')).toEqual(['call_at', 'call_held'])
})

it('a removed check goes 30 days after its removal unless an open finding names it; no other check goes (failure 3)', async () => {
  await retain(['watch_checks'])
  expect(await ids('watch_checks', 'id')).toEqual(['active', 'declined', 'removedAt', 'removedNamed', 'suggested'].map(l => `wc_${tail(l)}`))
})
