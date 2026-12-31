// What the live brand did after the backup, as the restored database must have it. Ways it can fail, written down first:
//  1. a member removed after the backup keeps their Slack link, so it works again the day they're invited back; or a
//     person who unlinked, or linked another account, has the old link back while still active;
//  2. a file put back from the trash after the backup is deleted for good, by the replay or by the next nightly run; or
//     the replay deletes one the logged run left for any other reason (an upload that finished after the backup, a task used again);
//  3. a Slack message the live brand dealt with is taken up again and its sender told to ask again;
//  4. a routine time the live brand ran is decided again, or a run open at the backup is called missed or lost;
//  5. the step that prevents 4 also skips a time still to come, or lets one run twice;
//  6. a restore that read the live database takes a member review, or a word that the live database is lost.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { memberStore } from '../../../server/db/members.ts'
import { libraryKey } from '../../../server/db/r2-keys.ts'
import { openStores } from '../../../server/db/stores.ts'
import { libraryStore } from '../../../server/files/store.ts'
import { endTaskId } from '../../../server/routines/keys.ts'
import { harness, insertRoutine, insertSlot, MIN, routine, setZone } from '../../../server/routines/test-kit.ts'
import type { FakeTurn } from '../../../server/routines/test-kit.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import { slackStore } from '../../../server/slack/store.ts'
import { addChat } from '../../coverage/chat-watch-connectors/test-support.ts'
import { addPerson } from '../../delete/test-support.ts'
import { planRetention, runRetention } from '../../retention/retention.ts'
import { DEFAULT_DAYS, periodsFor } from '../../retention/rules.ts'
import { tables } from '../../tables/index.ts'
import { backup } from '../backup.ts'
import { restore } from '../restore.ts'
import { checkBeforeSwitch, confirmRestore, reconcile } from './index.ts'
import { ftsStub, migrations } from './test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** The nightly backup's instant, the live nightly retention two hours on, and the reconcile after it. */
const B = Date.parse('2027-02-01T01:30:00Z')
const NIGHT = B + 2 * HOUR
const R = Date.parse('2027-02-01T04:00:00Z')
const at = (nowMs: number, actorId = SYSTEM_MEMBER_ID) => ({ actorId, requestId: `req-after-${actorId}-${nowMs}`, nowMs })
const inTeam = (db: D1Database) => slackStore({ db })
const account = (userId: string) => ({ teamId: 'T0TEST0001', userId, name: 'As Slack shows it' })
// The BrandAgent is left out: no person is deleted and no chat ages here, so it has no part in the replay.
const registry = tables.filter(t => t.name !== 'BrandAgent')

let ids: { admin: string; dana: string; leo: string; ana: string }
let restoreId: string
let daily: string
let once: string
const files: Record<'purged' | 'back' | 'again' | 'chatBack' | 'landed', { id: string; key: string }> = {} as never

const chats: Record<'gone' | 'used' | 'kept', { fileKey: string; sessionKey: string }> = {} as never
const chatId = (name: string) => `c_${name.padEnd(22, '0')}`

/** A saved upload in the trash since just before the night's cutoff. */
async function trashedUpload(name: string): Promise<{ id: string; key: string }> {
  const id = `f_${name.padEnd(22, '0')}`
  const key = libraryKey(id)
  await e.DB.batch([
    e.DB.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, 'a.txt', 'text/plain', 3, 'ab', ?, 'saved', ?, ?)").bind(id, key, ids.admin, B - 40 * DAY),
    e.DB.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by, rev) VALUES (?, 'upload', ?, ?, 2)").bind(id, NIGHT - DEFAULT_DAYS.trash * DAY - MIN, ids.admin),
  ])
  await e.FILES.put(key, 'original')
  return { id, key }
}

/** One night's retention on `db`: tasks, uploads, then chat files. */
async function night(db: D1Database, nowMs: number): Promise<void> {
  let tick = nowMs
  for (const store of ['chats', 'library_uploads', 'chat_files']) {
    const only = tables.filter(t => t.name === store)
    const deps = { db, bucket: e.FILES as R2Bucket, at: at(nowMs), clock: () => ++tick, registry: only }
    await runRetention(deps, await planRetention(deps, { periods: periodsFor(only) }))
  }
}

const run = (nowMs: number) => reconcile({ bucket: e.FILES, target: e.RESTORE_DB, restoreId, migrations, rebuildFts: ftsStub().rebuildFts, at: at(nowMs), registry })
const linkOf = (memberId: string) => e.RESTORE_DB.prepare('SELECT user_id FROM slack_links WHERE member_id = ?').bind(memberId).first<string>('user_id')
const slots = async () => (await e.RESTORE_DB.prepare('SELECT slot_key, state, reason FROM routine_slots WHERE routine_id IN (?, ?) ORDER BY due_at_ms').bind(daily, once).all()).results
/** What people would hear about routines: bell notices and Activity lines. */
const heard = async () => (await e.RESTORE_DB.prepare("SELECT template FROM notices WHERE template LIKE 'routine%' UNION ALL SELECT template FROM activity_lines WHERE source = 'routine-slot'").all()).results

beforeAll(async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  const { members } = await seedBrand(e.DB, openStores(e), B - 50 * DAY)
  await setZone('UTC')
  ids = { ...members, ana: (await addPerson(e.DB, { role: 'member', status: 'active' }, members.admin, B - DAY)).id }

  // At the backup: everyone's Slack linked, four files that are past 30 days in the trash by the night's run, a Slack message being
  // dealt with, two runs open, and a routine with times at 02:00 and 05:00.
  for (const [who, user] of [[ids.admin, 'U0ADMIN'], [ids.dana, 'U0DANA'], [ids.leo, 'U0LEO'], [ids.ana, 'U0ANA']] as const) {
    expect(await inTeam(e.DB).link(account(user), at(B - HOUR, who))).toBe(true)
  }
  for (const name of ['purged', 'back', 'again'] as const) files[name] = await trashedUpload(name)
  const chat = await addChat(e.DB, e.FILES, { id: 'c_back'.padEnd(22, '0'), owner: ids.dana, lastAtMs: B - DAY, marker: 'back', fileMarkedAtMs: NIGHT - DEFAULT_DAYS.trash * DAY - MIN })
  // The product's own marks start at revision 2.
  await e.DB.prepare('UPDATE library_marks SET rev = 2 WHERE file_id = ?').bind(chat.fileId).run()
  files.chatBack = { id: chat.fileId, key: chat.fileKey }
  // An upload whose bytes were still coming, old enough for the night's run had they not arrived.
  const landed = 'f_landed'.padEnd(24, '0')
  files.landed = { id: landed, key: libraryKey(landed) }
  await e.DB.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, 'b.txt', 'text/plain', 3, 'ab', ?, 'pending', ?, ?)").bind(landed, files.landed.key, ids.dana, B - 23 * HOUR).run()
  // Three tasks past their limits by the night's run: one goes, one is used again and one is put back from the trash.
  const idle = NIGHT - DEFAULT_DAYS.chats * DAY - MIN
  for (const [name, spec] of [['gone', { lastAtMs: idle }], ['used', { lastAtMs: idle }], ['kept', { lastAtMs: B - 35 * DAY, deletedAtMs: NIGHT - DEFAULT_DAYS.trash * DAY - MIN }]] as const) {
    chats[name] = await addChat(e.DB, e.FILES, { id: chatId(name), owner: ids.dana, marker: name, ...spec })
  }
  await inTeam(e.DB).receive('message:C1:1', { text: 'how are sales?' }, B - MIN)
  daily = (await insertRoutine(routine({ creator_id: ids.dana, checked_until_ms: B, hour: 2, more_times: '05:00', missed: 'catch_up' }))).id
  once = (await insertRoutine(routine({ creator_id: ids.dana, checked_until_ms: B, hour: 1, minute: 20 }))).id
  await insertSlot({ routine_id: once, slot_key: `${once}|started`, local_date: '2027-02-01', claimed_at_ms: B - 10 * MIN, state: 'started', outcome: null, ended_at_ms: null })
  await insertSlot({ routine_id: once, slot_key: `${once}|claimed`, local_date: '2027-02-01', claimed_at_ms: B - MIN, state: 'claimed', outcome: null, started_at_ms: null, ended_at_ms: null })
  const manifest = await backup({ db: e.DB, bucket: e.FILES, nowMs: B })

  // After it: Ana is removed, Dana unlinks, Leo links another account. Three files are put back, one of them deleted again.
  const rev = await e.DB.prepare('SELECT rev FROM members WHERE id = ?').bind(ids.ana).first<number>('rev') as number
  expect(await memberStore({ db: e.DB }).remove({ id: ids.ana, ifRev: rev }, at(B + MIN, ids.admin))).toHaveProperty('ok')
  await inTeam(e.DB).unlink(at(B + 2 * MIN, ids.dana))
  expect(await inTeam(e.DB).link(account('U0LEONEW'), at(B + 3 * MIN, ids.leo))).toBe(true)
  const library = libraryStore({ db: e.DB, bucket: e.FILES })
  const revOf = async (id: string) => (await library.byId(id))!.rev
  for (const f of [files.back, files.again, files.chatBack]) expect(await library.restore([{ id: f.id, ifRev: await revOf(f.id) }], at(B + 4 * MIN, ids.dana))).toHaveProperty('ok')
  expect(await library.delete([{ id: files.again.id, ifRev: await revOf(files.again.id) }], at(B + 5 * MIN, ids.leo))).toHaveProperty('ok')
  await e.DB.prepare('UPDATE chats SET last_at_ms = ? WHERE id = ?').bind(B + 6 * MIN, chatId('used')).run()
  await e.DB.prepare('UPDATE chats SET deleted_at_ms = NULL WHERE id = ?').bind(chatId('kept')).run()
  await e.FILES.put(files.landed.key, 'original')
  await e.DB.prepare("UPDATE library_uploads SET state = 'saved' WHERE id = ?").bind(files.landed.id).run()
  await night(e.DB, NIGHT)
  for (const key of [files.purged.key, chats.gone.fileKey]) expect(await e.FILES.head(key), key).toBeNull()

  const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId: manifest.backupId, at: at(R - MIN) })
  expect(record.status).toBe('restored_unreconciled')
  restoreId = record.restoreId
  // Twice: a refused or stopped reconcile is run again, so every step must end the same.
  for (const nowMs of [R - 1000, R]) expect(await run(nowMs)).toHaveProperty('ok')
})

it('takes no member review and no lost live database when the live one was read, and is confirmed as before', async () => {
  const confirm = { bucket: e.FILES, target: e.RESTORE_DB, restoreId, at: at(R + 1000, ids.admin), approvedBy: ids.admin }
  expect(await confirmRestore({ ...confirm, reviewedMembers: [`${ids.admin}:admin`] })).toMatchObject({ refused: expect.stringMatching(/^member_review_unexpected: /), record: { status: 'restored_unreconciled' } })
  const done = await confirmRestore(confirm)
  if (!('ok' in done)) throw new Error(done.refused)
  expect(done.ok.reconcile?.confirm).not.toHaveProperty('review')
  expect(await checkBeforeSwitch({ bucket: e.FILES, restoreId, live: 'unreadable' })).toEqual({ refused: expect.stringMatching(/^live_not_lost: /) })
  expect(await checkBeforeSwitch({ bucket: e.FILES, restoreId, live: e.DB })).toEqual({ ok: true })
})

it('removes again only the tasks the live run removed: one used again or put back since keeps its files', async () => {
  const left = await e.RESTORE_DB.prepare('SELECT id FROM chats WHERE id IN (?, ?, ?) ORDER BY id').bind(chatId('gone'), chatId('used'), chatId('kept')).all<{ id: string }>()
  expect(left.results.map(r => r.id)).toEqual([chatId('kept'), chatId('used')])
  for (const c of [chats.used, chats.kept]) for (const key of [c.fileKey, c.sessionKey]) expect(await e.FILES.head(key), key).not.toBeNull()
})

it('ends the Slack link of a member removed, unlinked or linked anew after the backup, and keeps the others', async () => {
  expect([await linkOf(ids.ana), await linkOf(ids.dana), await linkOf(ids.leo), await linkOf(ids.admin)]).toEqual([null, null, null, 'U0ADMIN'])
})

it('keeps a file put back from the trash after the backup, through the replay and the next night, and removes the purged one', async () => {
  const mark = (id: string) => e.RESTORE_DB.prepare('SELECT deleted_at_ms, deleted_by FROM library_marks WHERE file_id = ?').bind(id).first()
  expect(await mark(files.purged.id)).toBeNull()
  expect(await mark(files.back.id)).toEqual({ deleted_at_ms: null, deleted_by: null })
  expect(await mark(files.chatBack.id)).toEqual({ deleted_at_ms: null, deleted_by: null })
  // Deleted again after it was put back: its 30 days run from then.
  expect(await mark(files.again.id)).toEqual({ deleted_at_ms: B + 5 * MIN, deleted_by: ids.leo })
  expect(await e.FILES.head(files.landed.key)).not.toBeNull()
  await night(e.RESTORE_DB, NIGHT + DAY)
  for (const f of [files.back, files.again, files.chatBack]) expect(await e.FILES.head(f.key), f.id).not.toBeNull()
})

it('leaves no Slack message to take up again', async () => {
  expect(await inTeam(e.RESTORE_DB).left(R + DAY)).toEqual([])
  expect(await e.RESTORE_DB.prepare('SELECT payload_json FROM slack_inbox').first()).toEqual({ payload_json: null })
})

it('decides no routine time from before the reconcile, tells no one about one, and runs the next time once', async () => {
  const h = harness()
  const closed = [{ slot_key: `${once}|started`, state: 'skipped', reason: 'restored' }, { slot_key: `${once}|claimed`, state: 'skipped', reason: 'restored' }]
  await h.tick(R + MIN, undefined, e.RESTORE_DB)
  expect(await slots()).toEqual(closed)
  expect(h.runs.calls).toBe(0)
  expect(await heard()).toEqual([])
  // 05:00 comes after the reconcile: it runs, and later passes don't run it again.
  const five = Date.parse('2027-02-01T05:00:00Z')
  for (const now of [five + 1000, five + 2000, five + 5 * MIN]) await h.tick(now, undefined, e.RESTORE_DB)
  expect(await slots()).toEqual([...closed, { slot_key: `${daily}|2027-02-01|05:00`, state: 'started', reason: null }])
  expect(h.runs.turns.size).toBe(1)
})

it('takes the late end of a run it closed, so a run that waited on an answer still finishes', async () => {
  const slotKey = `${once}|started`
  const { chat_id: chatId } = (await e.RESTORE_DB.prepare('SELECT chat_id FROM routine_slots WHERE slot_key = ?').bind(slotKey).first<{ chat_id: string }>())!
  const turn = { turnId: 't_late', runId: 'r_late', chatId, clientTurnKey: 'k', hash: '', ended: false, submit: { onEnd: { id: endTaskId(slotKey), kind: 'routine-end' } } } as unknown as FakeTurn
  await harness().end(turn, R + 2 * HOUR, {}, e.RESTORE_DB)
  expect(await e.RESTORE_DB.prepare('SELECT state, outcome FROM routine_slots WHERE slot_key = ?').bind(slotKey).first()).toEqual({ state: 'ended', outcome: 'done' })
})
