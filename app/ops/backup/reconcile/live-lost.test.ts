// A restore when the live database is lost: the lines after the last daily copy are gone, and a removal or a demotion
// among them with them. Ways it can fail, written down first:
//  1. it is confirmed with nobody told to look at the members, by a person removed in that time even;
//  2. it can't be confirmed, or can't pass the check before the switch, once the members were reviewed;
//  3. a review gives access: it adds someone, or raises a role;
//  4. a review is applied in part, or undone by a reconcile run again after a failed record write, or nothing records it;
//  5. a database that is still in use is passed off as lost.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { copyAuditLog } from '../../../server/audit-copy.ts'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { memberStore } from '../../../server/db/members.ts'
import { openStores } from '../../../server/db/stores.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import { slackStore } from '../../../server/slack/store.ts'
import { addLine, addPerson } from '../../delete/test-support.ts'
import { tables } from '../../tables/index.ts'
import { backup } from '../backup.ts'
import { RestoreRecordSchema } from '../manifest.ts'
import { restore } from '../restore.ts'
import { checkBeforeSwitch, confirmRestore, reconcile } from './index.ts'
import { readRecord } from './record.ts'
import { ftsStub, migrations } from './test-support.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000
const at = (nowMs: number, actorId = SYSTEM_MEMBER_ID) => ({ actorId, requestId: `req-lost-${nowMs}`, nowMs })
// No deletion is logged here, so the BrandAgent has no part in the replay.
const registry = tables.filter(t => t.name !== 'BrandAgent')
let ids: { admin: string; dana: string; ana: string; kai: string; gone: string }
let restoreId: string
/** Everyone who stays, as the owner says: Ana is not on it, and Kai is a Member. */
let review: string[]

const run = (nowMs: number) => reconcile({ bucket: e.FILES, target: e.RESTORE_DB, restoreId, migrations, rebuildFts: ftsStub().rebuildFts, at: at(nowMs), registry })
const confirm = (nowMs: number, reviewedMembers?: string[], who: { actor?: string; approvedBy?: string; bucket?: R2Bucket } = {}) =>
  confirmRestore({ bucket: who.bucket ?? e.FILES, target: e.RESTORE_DB, restoreId, at: at(nowMs, who.actor ?? ids.admin), approvedBy: who.approvedBy ?? ids.admin, ...(reviewedMembers ? { reviewedMembers } : {}) })
const people = async () => (await e.RESTORE_DB.prepare("SELECT id, role, status FROM members WHERE kind = 'person' ORDER BY id").all<{ id: string; role: string; status: string }>()).results
const row = async (id: string) => (await people()).find(p => p.id === id)
const linked = (id: string) => e.RESTORE_DB.prepare('SELECT 1 AS one FROM slack_links WHERE member_id = ?').bind(id).first<number>('one')
const lines = async () => (await e.RESTORE_DB.prepare("SELECT id, actor_id, action, target_id, args_json FROM audit_log WHERE req_id = ? OR action = 'restore.confirmed' ORDER BY id").bind(`restore:${restoreId}`).all<{ id: number }>()).results

beforeAll(async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  const { members } = await seedBrand(e.DB, openStores(e), T)
  const person = async (role: 'admin' | 'member', status: 'active' | 'removed' = 'active') => (await addPerson(e.DB, { role, status }, members.admin, T)).id
  ids = { admin: members.admin, dana: members.dana, ana: await person('admin'), kai: await person('member'), gone: await person('member', 'removed') }
  for (const [who, userId] of [[ids.ana, 'U0ANA'], [ids.kai, 'U0KAI']] as const) {
    expect(await slackStore({ db: e.DB }).link({ teamId: 'T0TEST0001', userId, name: 'x' }, at(T + 1, who))).toBe(true)
  }
  const manifest = await backup({ db: e.DB, bucket: e.FILES, nowMs: T + 10 })
  // Kai is made an Admin and the daily copy has it. Then, in lines no copy has, Ana is removed and Kai is a Member again.
  const store = memberStore({ db: e.DB })
  expect(await store.changeRole({ id: ids.kai, role: 'admin', ifRev: 1 }, at(T + 20, ids.admin))).toHaveProperty('ok')
  await copyAuditLog({ db: e.DB, files: e.FILES, nowMs: T + 30 })
  expect(await store.remove({ id: ids.ana, ifRev: 1 }, at(T + 40, ids.admin))).toHaveProperty('ok')
  expect(await store.changeRole({ id: ids.kai, role: 'member', ifRev: 2 }, at(T + 41, ids.admin))).toHaveProperty('ok')
  const record = await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: 'unreadable', backupId: manifest.backupId, at: at(T + 50) })
  expect(record.status).toBe('restored_unreconciled')
  restoreId = record.restoreId
  expect(await run(T + 60)).toHaveProperty('ok')
  review = (await people()).filter(p => p.status !== 'removed' && p.id !== ids.ana).map(p => `${p.id}:${p.id === ids.kai ? 'member' : p.role}`)
})

it('is not confirmed without a review, by anyone: the person removed in the lost lines is an Admin here', async () => {
  expect([await row(ids.ana), await row(ids.kai)]).toMatchObject([{ status: 'active', role: 'admin' }, { status: 'active', role: 'admin' }])
  for (const who of [ids.ana, ids.admin]) {
    expect(await confirm(T + 70, undefined, { actor: who, approvedBy: who })).toMatchObject({ refused: expect.stringMatching(/^members_unreviewed: /), record: { status: 'restored_unreconciled' } })
  }
  expect(await checkBeforeSwitch({ bucket: e.FILES, restoreId, live: 'unreadable' })).toEqual({ refused: 'not_restored: restored_unreconciled' })
})

it('refuses a review that gives access, that can\'t be read, or whose operator or approver isn\'t an Admin on it, and changes nothing', async () => {
  const before = await people()
  const without = (id: string) => review.filter(m => !m.startsWith(`${id}:`))
  const cases: [string, string[], { actor?: string; approvedBy?: string }?][] = [
    [`member_review_adds: ${ids.gone}`, [...review, `${ids.gone}:member`]],
    ['member_review_adds: m_nobody', [...review, 'm_nobody:member']],
    [`member_review_raises: ${ids.dana}`, [...without(ids.dana), `${ids.dana}:admin`]],
    ['member_review_invalid: the list is empty', []],
    [`member_review_invalid: ${ids.dana} is listed twice`, [...review, `${ids.dana}:member`]],
    [`member_review_invalid: "${ids.ana}:owner"`, [...review, `${ids.ana}:owner`]],
    ['not_admin', review, { actor: ids.ana }],
    ['not_admin', review, { approvedBy: ids.kai }],
  ]
  for (const [refused, list, who] of cases) expect(await confirm(T + 71, list, who), refused).toMatchObject({ refused, record: { status: 'restored_unreconciled' } })
  expect(await people()).toEqual(before)
  expect((await lines()).filter(l => (l as { action?: string }).action !== 'permission.revoked')).toEqual([])
})

it('applies the review with the confirm and records it, once, through a failed record write and a second reconcile', async () => {
  const failingPut = { get: e.FILES.get.bind(e.FILES), list: e.FILES.list.bind(e.FILES), put: () => Promise.reject(new Error('R2 down (test)')) } as unknown as R2Bucket
  await expect(confirm(T + 80, review, { bucket: failingPut })).rejects.toThrow('R2 down')
  const applied = async () => {
    expect([await row(ids.ana), await row(ids.kai)]).toMatchObject([{ status: 'removed', role: 'admin' }, { status: 'active', role: 'member' }])
    expect([await linked(ids.ana), await linked(ids.kai)]).toEqual([null, 1])
  }
  await applied()
  // The copied line that made Kai an Admin is applied again here, and the review's own after it.
  expect(await run(T + 90)).toHaveProperty('ok')
  await applied()
  expect(await confirm(T + 95, review.filter(m => !m.startsWith(`${ids.dana}:`)))).toMatchObject({ refused: expect.stringMatching(/^member_review_changed: /) })
  const done = await confirm(T + 100, review)
  if (!('ok' in done)) throw new Error(done.refused)
  await applied()
  expect(done.ok).toMatchObject({ status: 'restored', reconcile: { confirm: { actorId: ids.admin, approvedBy: ids.admin, review: { members: review, removed: [ids.ana], demoted: [ids.kai] } } } })
  const written = await lines()
  expect(written).toMatchObject([
    { actor_id: ids.admin, action: 'member.removed', target_id: ids.ana },
    { actor_id: ids.admin, action: 'member.role_changed', target_id: ids.kai, args_json: JSON.stringify({ memberId: ids.kai, from: 'admin', to: 'member' }) },
    { id: done.ok.reconcile?.confirm?.auditId, actor_id: ids.admin, action: 'restore.confirmed' },
  ])
  expect(JSON.parse((written[2] as unknown as { args_json: string }).args_json)).toMatchObject({ approvedBy: ids.admin, membersReviewed: true })
})

it('passes the check before the switch as lost, and not while anything shows the live database is still in use', async () => {
  const check = (live: D1Database | 'unreadable') => checkBeforeSwitch({ bucket: e.FILES, restoreId, live })
  expect(await check('unreadable')).toEqual({ ok: true })
  // It can be read after all, and holds the lines the restore never saw.
  expect(await check(e.DB)).toEqual({ refused: expect.stringMatching(/^audit_after_snapshot: /) })
  await addLine(e.DB, ids.admin, null, { n: 1 }, T + 110)
  await copyAuditLog({ db: e.DB, files: e.FILES, nowMs: T + 120 })
  expect(await check('unreadable')).toEqual({ refused: expect.stringMatching(/^audit_copied_after_reconcile: /) })
})

it('a restored record with lost lines and no review is never stored', async () => {
  const { record } = await readRecord(e.FILES, restoreId)
  const { review: _, ...bare } = record.reconcile!.confirm!
  expect(RestoreRecordSchema.safeParse(record).success).toBe(true)
  expect(RestoreRecordSchema.safeParse({ ...record, reconcile: { ...record.reconcile, confirm: bare } }).success).toBe(false)
})
