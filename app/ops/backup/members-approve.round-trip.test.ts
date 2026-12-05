// A backup holding connected tools' cards pinned to the mark "members can approve" (0898, PR #938 review), restored into
// a fresh database: one per file, as round-trip.test.ts (the audit log can't be emptied). The source holds a card made
// before the mark (pinned 0), one made under a revision since written again, and one made under a mark since removed;
// the mark then names their tool again, at a newer revision. Ways it can fail, written down first:
//  1. the restore re-pins a row to the mark as it stands on the target (0898's insert trigger): its `mark_rev` differs
//     from the source's, the proof isn't verified for `outbox_actions` (`failed_verification`), or the restore refuses;
//  2. a row or a value of `outbox_actions` differs between source and target in any other way.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../server/db/ids.ts'
import { membersApproveSetting } from '../../server/permissions/test-support.ts'
import { ASKER, world } from '../../server/outbox/test-support.ts'
import { backup } from './backup.ts'
import { restore } from './restore.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T0 = 1_800_000_000_000

/** A waiting card for a connected tool's write, made now (so pinned by the trigger as the mark stands). */
const card = (db: D1Database, id: string) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, guardrail, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES (?, 1, 'waiting', 'exact', 'unreviewed', 'chat', 'tool', ?, ?, 'c_rt_mark', 'mcp:notes', 7, 'mcp.tool.call', 3,
     '{}', ?, '{}', ?, 1, 1, '{"title":"Notes desk","lines":[],"label":"Notes desk","nudge":false}', ?, ?, ?)`,
).bind(id, ASKER, ASKER, `k_${id}`, `h_${id}`, T0 + 86_400_000, T0, T0).run()

it('restores each connected tool\'s card with the pin it was made under, never re-pinned to the target\'s mark', async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  const db = e.DB
  await world(db)
  await card(db, 'ac_rt_before')
  await membersApproveSetting(db, '"mcp:notes"')
  await card(db, 'ac_rt_older')
  await membersApproveSetting(db, '"mcp:notes"')
  await card(db, 'ac_rt_removed')
  await membersApproveSetting(db, null)
  await membersApproveSetting(db, '"mcp:notes"')
  const pins = async (d: D1Database) => (await d.prepare("SELECT id, mark_rev FROM outbox_actions WHERE id LIKE 'ac_rt_%' ORDER BY id").all()).results
  expect(await pins(db)).toEqual([{ id: 'ac_rt_before', mark_rev: 0 }, { id: 'ac_rt_older', mark_rev: 1 }, { id: 'ac_rt_removed', mark_rev: 2 }])
  expect(await db.prepare("SELECT rev FROM settings WHERE owner = 'brand' AND key = 't:mcp_member_approve'").first('rev')).toBe(4)

  const manifest = await backup({ db, bucket: e.FILES, nowMs: T0 + 1_000 })
  const record = await restore({
    bucket: e.FILES, target: e.RESTORE_DB, live: db, backupId: manifest.backupId, at: { actorId: SYSTEM_MEMBER_ID, requestId: 'req-rt-mark', nowMs: T0 + 1_001 },
    resetAfterRestore: [],
  })
  // Failure 1.
  expect(record.status, record.reason).toBe('restored_unreconciled')
  expect(record.d1.tables.find(t => t.name === 'outbox_actions')).toMatchObject({ verified: true })
  expect(await pins(e.RESTORE_DB)).toEqual(await pins(db))
  // Failure 2.
  const dump = async (d: D1Database) => (await d.prepare('SELECT * FROM outbox_actions ORDER BY id').all()).results
  expect(await dump(e.RESTORE_DB)).toEqual(await dump(db))
})
