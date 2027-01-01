// What the agent chose of its pictures, through a backup and a restore. It would fail if a restored brand read a draft as a
// result, a result as never chosen, or an older file as either: each is another value of `chat_files.pick`.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { backup } from '../../ops/backup/backup.ts'
import { restore } from '../../ops/backup/restore.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const T = 1_800_000_000_000

it('a draft, a result and a file nobody chose come back as they were', async () => {
  await applyD1Migrations(e.RESTORE_DB, e.TEST_MIGRATIONS)
  await e.DB.prepare("INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_picks', 'person', 'member', 'active', 'Mia Lund', 'mia.picks@example.com', 1)").run()
  await e.DB.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_picks', 'm_picks', 'Pictures', 1, 1)").run()
  for (const [id, pick] of [['f_draft', 0], ['f_older', null], ['f_result', 2]] as const) {
    await e.DB.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms, pick)
      VALUES (?1, 'c_picks', 'output', 'outputs/' || ?1, ?1, 'image/png', 1, 'x', 'files/c_picks/' || ?1, 'saved', 't_picks', 1, ?2)`).bind(id, pick).run()
  }
  const { backupId } = await backup({ db: e.DB, bucket: e.FILES, nowMs: T })
  await restore({ bucket: e.FILES, target: e.RESTORE_DB, live: e.DB, backupId, at: { actorId: SYSTEM_MEMBER_ID, requestId: 'req-picks', nowMs: T + 1 }, resetAfterRestore: [] })
  expect((await e.RESTORE_DB.prepare('SELECT id, pick FROM chat_files ORDER BY id').all()).results).toEqual([{ id: 'f_draft', pick: 0 }, { id: 'f_older', pick: null }, { id: 'f_result', pick: 2 }])
})
