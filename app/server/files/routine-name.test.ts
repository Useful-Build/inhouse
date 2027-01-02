// A file a routine's run made names the routine. Ways it could go wrong: a person's own chat is told as a routine's; a
// renamed routine keeps its old name; a system chat with no run left fails the whole list.
import { env } from 'cloudflare:workers'
import { beforeAll, expect, it } from 'vitest'
import { libraryStore } from './store.ts'
import { libraryFile } from './view.ts'

const store = libraryStore({ db: env.DB, bucket: env.FILES })
const named = async () => Object.fromEntries((await store.page({ deleted: false, limit: 20, before: null })).rows.map(r => [r.name, libraryFile(r, null, undefined).routineName]))

beforeAll(async () => {
  await env.DB.batch([
    "INSERT INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES ('m_rn', 'person', 'member', 'active', 'Ann Lee', 'rn@example.com', 1)",
    "INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_run', 'm_system', 'A run', 1, 1), ('c_bare', 'm_system', 'No run', 1, 1), ('c_own', 'm_rn', 'Mine', 1, 1)",
    `INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, checked_until_ms, created_at_ms, updated_at_ms)
      VALUES ('r_rn', 'team', 'Stock count', 'Count the stock.', 127, 9, 0, 'skip', 0, 'm_rn', 1, 1, 1)`,
    // The person's own chat has a slot of the same routine too: only a chat the system owns is a routine's.
    `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key, prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms)
      SELECT 'slot-' || column1, 'r_rn', 'scheduled', '2026-11-03', 'UTC', 1, 2, 'ended', column1, 'k-' || column1, 'p', '{}', 1, 'm_rn', 1 FROM (VALUES ('c_run'), ('c_own'))`,
    `INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, created_at_ms)
      SELECT 'f_' || column1, column1, 'output', 'p', column1, 'text/csv', 1, 'x', 'rn/' || column1, 'saved', 1 FROM (VALUES ('c_run'), ('c_bare'), ('c_own'))`,
  ].map(s => env.DB.prepare(s)))
})

it('by its name now, and no other file names one', async () => {
  expect(await named()).toEqual({ c_run: 'Stock count', c_bare: undefined, c_own: undefined })
  await env.DB.prepare("UPDATE routines SET name = 'Morning stock count' WHERE id = 'r_rn'").run()
  expect((await named()).c_run).toBe('Morning stock count')
})
