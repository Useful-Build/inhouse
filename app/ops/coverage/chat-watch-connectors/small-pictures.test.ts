// The small copies of Library pictures (R2 `small/`) in the data jobs. Ways they can fail, written down first:
//  1. a copy outlives its original: purged from the trash (an upload or a chat's output), or gone with its chat or person;
//  2. a copy whose file isn't live any more (replaced, or written as its file was going) stays for good;
//  3. the nightly job removes a live picture's copy, so it's made (and paid for) again;
//  4. an export carries copies beside the originals.
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../server/db/ids.ts'
import { libraryKey, smallPictureKey } from '../../../server/db/r2-keys.ts'
import { openStores } from '../../../server/db/stores.ts'
import { seedBrand } from '../../../server/seed/seed.ts'
import type { Seeded } from '../../../server/seed/seed.ts'
import { planPersonDeletion, runPersonDeletion } from '../../delete/person.ts'
import { deleteKeys, listAll } from '../../delete/r2.ts'
import { addPerson, token } from '../../delete/test-support.ts'
import { planExport, runExport } from '../../export/export.ts'
import { planRetention, runRetention } from '../../retention/retention.ts'
import { DEFAULT_DAYS, periodsFor } from '../../retention/rules.ts'
import { tables } from '../../tables/index.ts'
import { addChat, agentDouble } from './test-support.ts'

const db = env.DB
const bucket = env.FILES as R2Bucket
const DAY = 86_400_000
const NOW = 2_000_000_000_000
let wall = NOW
let seeded: Seeded
const at = () => ({ actorId: SYSTEM_MEMBER_ID, requestId: `req-${token()}`, nowMs: NOW })
async function retain(stores: string[], limit?: number) {
  const registry = tables.filter(t => stores.includes(t.name))
  const d = { db, bucket, at: at(), clock: () => ++wall, registry }
  const plan = await planRetention(d, { periods: periodsFor(registry), limit })
  return runRetention(d, plan)
}
const copyOf = async (key: string) => {
  await bucket.put(smallPictureKey(key), 'small')
  return smallPictureKey(key)
}
const copies = async () => (await listAll(bucket, 'small/')).map(o => o.key).sort()
const chat = (o: { lastAtMs?: number; fileMarkedAtMs?: number; owner?: string } = {}) =>
  addChat(db, bucket, { id: `c_${token()}`, owner: o.owner ?? seeded.members.dana, lastAtMs: o.lastAtMs ?? NOW, marker: 'x', fileMarkedAtMs: o.fileMarkedAtMs })
async function upload(markedAtMs?: number) {
  const id = `f_${token()}`
  const key = libraryKey(id)
  await db.prepare("INSERT INTO library_uploads (id, name, content_type, bytes, sha256, r2_key, state, created_by, created_at_ms) VALUES (?, 'p.png', 'image/png', 1, 'ab', ?, 'saved', ?, ?)").bind(id, key, seeded.members.dana, NOW - 90 * DAY).run()
  if (markedAtMs !== undefined) await db.prepare("INSERT INTO library_marks (file_id, source, deleted_at_ms, deleted_by) VALUES (?, 'upload', ?, ?)").bind(id, markedAtMs, seeded.members.dana).run()
  await bucket.put(key, 'original')
  return key
}

beforeAll(async () => { seeded = await seedBrand(db, openStores(env), NOW) })

it('a copy goes with its original: an old chat, the trash of a chat output and of an upload, and a person\'s chats; live ones stay', async () => {
  const trashed = NOW - DEFAULT_DAYS.trash * DAY - 1
  const p = (await addPerson(db, { role: 'member', status: 'active' }, seeded.members.admin, NOW)).id
  const old = await copyOf((await chat({ lastAtMs: NOW - DEFAULT_DAYS.chats * DAY - 1 })).fileKey)
  const output = await copyOf((await chat({ fileMarkedAtMs: trashed })).fileKey)
  const up = await copyOf(await upload(trashed))
  const theirs = await copyOf((await chat({ owner: p })).fileKey)
  const live = [await copyOf((await chat()).fileKey), await copyOf(await upload())]
  const left = async (gone: string) => { expect(await copies()).not.toContain(gone) }
  await retain(['chats'])
  await left(old)
  await retain(['chat_files'])
  await left(output)
  const d = { db, bucket, at: at(), clock: () => ++wall, brandAgent: agentDouble({}) }
  const plan = await planPersonDeletion(d, { memberId: p })
  if (!('ok' in plan)) throw new Error(plan.refused)
  await runPersonDeletion(d, plan.ok)
  await left(theirs)
  // A limit of 1 leaves the stray sweep no room, so the purge itself takes the copy with its original.
  const { removed } = await retain(['library_uploads'], 1)
  await left(up)
  expect(removed).toMatchObject({ library_uploads: 1, 'library/': 1 })
  expect(removed['small/']).toBeUndefined()
  expect(await copies()).toEqual(live.sort())
  for (const key of live) await bucket.delete(key)
})

it('the nightly Library job removes a copy whose file was replaced, deleted or is gone, a limit at a time, and keeps a live one', async () => {
  const replaced = await chat()
  await db.prepare('UPDATE chat_files SET replaced_at_ms = 5 WHERE id = ?').bind(replaced.fileId).run()
  await copyOf(replaced.fileKey)
  await copyOf((await chat({ fileMarkedAtMs: NOW - DAY })).fileKey)
  await copyOf(libraryKey('f_neverthere'))
  const live = await copyOf((await chat()).fileKey)
  const first = await retain(['library_uploads'], 2)
  expect(first).toMatchObject({ removed: { 'small/': 2 }, more: true })
  const second = await retain(['library_uploads'], 2)
  expect(second).toMatchObject({ removed: { 'small/': 1 }, more: false })
  expect(await copies()).toEqual([live])
  // The originals of a replaced and a just-deleted file keep their own periods.
  expect(await bucket.head(replaced.fileKey)).not.toBeNull()
})

it('a delete takes the copy before its original across calls, and touches no copy for other prefixes', async () => {
  const calls: string[][] = []
  const fake = { delete: async (keys: string[]) => { calls.push(keys) } } as unknown as R2Bucket
  await deleteKeys(fake, Array.from({ length: 501 }, (_, i) => `files/c/${i}`))
  expect(calls.map(c => c.length)).toEqual([1000, 2])
  expect(calls[1]).toEqual(['small/files/c/500', 'files/c/500'])
  await deleteKeys(fake, ['sessions/c/1', 'library/f_1'])
  expect(calls[2]).toEqual(['sessions/c/1', 'small/library/f_1', 'library/f_1'])
})

it('an export has the original and never its small copy', async () => {
  const key = await upload()
  await copyOf(key)
  const d = { db, bucket, at: at(), registry: tables.filter(t => ['library/', 'small/'].includes(t.name)) }
  const plan = await planExport(d, { kind: 'brand' })
  if (!('ok' in plan)) throw new Error(plan.refused)
  const text = await new Response(runExport(d, plan.ok)).text()
  expect(text).toContain(`"${key}"`)
  expect(text).not.toContain(smallPictureKey(key))
})
