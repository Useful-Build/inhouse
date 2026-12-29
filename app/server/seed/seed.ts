// Writes the invented brand (brand.ts) through the data layer, so every row comes with its audit line, as a request
// would write it: the first Admin's invite (by the system row), sign-ins that bind, the Admin's invites and
// settings. Refuses a database that already has people (it never seeds twice).
import { settingSpec } from '../../shared/contract/settings.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { newInviteStmts } from '../db/members.ts'
import type { At } from '../db/members.ts'
import { BRAND_OWNER } from '../db/settings.ts'
import { runBatch } from '../db/sql.ts'
import type { Stores } from '../db/stores.ts'
import { intlZone } from '../routines/slots.ts'
import { MORNING_CHECK_ROUTINE } from '../today/ids.ts'
import { SEED_CHECK_SLOT, SEED_INVITE, SEED_PEOPLE, SEED_SETTINGS, SEED_TZ } from './brand.ts'

export interface Seeded {
  members: Record<keyof typeof SEED_PEOPLE | 'invite' | 'smoke', string>
}

export async function seedBrand(db: D1Database, stores: Stores, nowMs: number): Promise<Seeded> {
  const people = await db.prepare("SELECT COUNT(*) AS n FROM members WHERE kind = 'person'").first<number>('n')
  if (people !== 0) throw new Error('seed: this database already has people (seeded before, or a seed that failed part way)')
  let tick = 0
  const at = (actorId: string): At => ({ actorId, requestId: `seed-${crypto.randomUUID()}`, nowMs: nowMs + tick++ * 60_000 })
  const signIn = async (p: { subject: string; email: string }) => {
    const r = await stores.members.resolvePerson({ subject: p.subject, email: p.email, requestId: `seed-${crypto.randomUUID()}`, nowMs: nowMs + tick++ * 60_000 })
    if (!('ok' in r)) throw new Error(`seed: sign-in refused (${r.refused})`)
    return r.ok.memberId
  }
  const invite = async (by: string, p: { email: string; name: string; title: string; role: 'member' | 'admin' }) => {
    const r = await stores.members.invite({ name: p.name, email: p.email, title: p.title, role: p.role }, at(by))
    if (!('ok' in r)) throw new Error(`seed: invite refused (${r.refused})`)
    return r.ok.id
  }

  // The first Admin as the release step invites them (first-admin.ts): the store's invite needs a live Admin as caller.
  const first = SEED_PEOPLE.admin
  const [firstInvite] = await runBatch(db, newInviteStmts({ name: first.name, email: first.email, title: first.title, role: first.role }, at(SYSTEM_MEMBER_ID), 'system').stmts)
  if (firstInvite.meta.changes !== 1) throw new Error('seed: the first Admin\'s invite was not written')
  const admin = await signIn(SEED_PEOPLE.admin)
  await invite(admin, SEED_PEOPLE.dana)
  await invite(admin, SEED_PEOPLE.leo)
  const invited = await invite(admin, SEED_INVITE)
  const dana = await signIn(SEED_PEOPLE.dana)
  const leo = await signIn(SEED_PEOPLE.leo)
  const ids = { admin, dana }

  for (const [scope, key, value, who] of SEED_SETTINGS) {
    const spec = settingSpec(key)
    if (!spec || spec.scope !== scope) throw new Error(`seed: ${key} is not a ${scope} setting`)
    const actor = ids[who]
    const r = await stores.settings.write({ owner: scope === 'personal' ? actor : BRAND_OWNER, scope, key, value: spec.value.parse(value), ifRev: 0 }, at(actor))
    if (!('ok' in r)) throw new Error(`seed: ${key} not written`)
  }
  // An established brand: its store was checked before, so the server doesn't start a first check by itself under every
  // spec and eval run (routines/first-check.ts). Three days back, so Today shows nothing of it.
  const checkedAt = nowMs - 3 * 86_400_000
  await db.prepare(
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key,
       prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, started_at_ms, ended_at_ms, outcome, result_text)
     VALUES (?, ?, 'manual', ?, NULL, ?, ?, ?, 'ended', 'rc_seed', 'rs_seed', 'x', '{}', 1, ?, ?, ?, ?, 'done', 'found nothing')`,
  ).bind(SEED_CHECK_SLOT, MORNING_CHECK_ROUTINE, new Date(checkedAt).toISOString().slice(0, 10), SEED_TZ, checkedAt, checkedAt, SYSTEM_MEMBER_ID, checkedAt, checkedAt, checkedAt + 60_000).run()
  // Nor does a scheduled check start under them: its one time a day is half a day from the seeding, whatever the clock
  // says. Held here and not in a spec's setup, because a check takes minutes: one that started before a spec could still
  // end inside it, putting Today in its Checking scene or posting its failure to the fake Slack.
  const [hour, minute] = intlZone(SEED_TZ)(nowMs + 12 * 3_600_000).time.split(':').map(Number)
  const moved = await db.prepare('UPDATE routines SET hour = ?, minute = ?, more_times = NULL, more_days_mask = NULL WHERE id = ?').bind(hour, minute, MORNING_CHECK_ROUTINE).run()
  if (moved.meta.changes !== 1) throw new Error('seed: the store check\'s schedule was not moved')
  return { members: { admin, dana, leo, invite: invited, smoke: await stores.members.serviceMember('smoke') } }
}
