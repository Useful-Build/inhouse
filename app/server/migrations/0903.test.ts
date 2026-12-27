// 0903's insert trigger pins `outbox_actions.mark_rev` as the outbox reads "Members can use changes"
// (permissions/members-approve.ts `membersApproveStored`): the setting's revision while the stored set holds the row's
// tool, else 0; null for any other operation. The two are written by hand in two languages (the migration's SQL and our
// TypeScript), so this checks they agree on any stored text: one id inside another (`mcp:notes` in `mcp:notesdesk`), and
// a forged value (not JSON, not a string), which must pin 0 and never fail the insert.
import { applyD1Migrations } from 'cloudflare:test'
import type { D1Migration } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { MEMBERS_APPROVE_KEY, membersApproveStored } from '../permissions/members-approve.ts'

const e = env as Env & { RESTORE_DB: D1Database; TEST_MIGRATIONS: D1Migration[] }
const migrations = e.TEST_MIGRATIONS
const db = e.RESTORE_DB

const ACTION = (id: string, operation: string, accountId: string) => db.prepare(
  `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, chat_id, account_id, account_gen, operation,
     policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, expires_at_ms, created_at_ms, updated_at_ms)
   VALUES (?, 1, 'waiting', 'exact', 'chat', 'tool', 'm_0903', 'm_0903', 'c_0903', ?, 1000, ?, 3,
     '{}', ?, '{}', ?, 1, 1, '{"title":"T","lines":[],"label":"Tool","nudge":false}', 9, 1, 1)`,
).bind(id, accountId, operation, `k_${id}`, `h_${id}`)
const MARK = (valueJson: string) => db.prepare(
  `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 1, 'm_0903', 'r')
   ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
).bind(MEMBERS_APPROVE_KEY, valueJson)
const pinOf = (id: string) => db.prepare('SELECT mark_rev FROM outbox_actions WHERE id = ?').bind(id).first<number | null>('mark_rev')
const markRev = () => db.prepare(`SELECT rev FROM settings WHERE owner = 'brand' AND key = ?`).bind(MEMBERS_APPROVE_KEY).first<number>('rev')

beforeAll(async () => {
  await applyD1Migrations(db, migrations.filter(m => m.name < '0904_'))
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_0903', 'person', 'member', 'active', 'Invented Person', 0)").run()
})

describe('0903_members_mark_set', () => {
  it('pins each new row as the outbox reads the set, for any stored text (failures 2 and 3)', async () => {
    const texts = [
      '"mcp:notes"', '"mcp:desk\\nmcp:notes"', '"mcp:notes\\nmcp:desk"', '"mcp:notesdesk"', '"mcp:note"', '"mcp:desk\\n"',
      '"\\nmcp:notes\\n"', '"mcp:notes "', ' "mcp:notes" ', '"mcp:notes', '["mcp:notes"]', '{"t":"mcp:notes"}', 'null', '""', '7',
      '"mcp:desk\\r\\nmcp:notes"', '"mcp:desk\\u000amcp:notes"', 'not json',
    ]
    let n = 0
    for (const text of texts) {
      await MARK(text).run()
      const rev = await markRev()
      for (const accountId of ['mcp:notes', 'mcp:desk', 'mcp:notesdesk']) {
        const id = `ac_0903_${n++}`
        await ACTION(id, 'mcp.tool.call', accountId).run()
        const want = membersApproveStored(text).includes(accountId) ? rev : 0
        expect(await pinOf(id), `${text} / ${accountId}`).toBe(want)
      }
      const other = `ac_0903_${n++}`
      await ACTION(other, 'shopify.order.tag_add', 'mcp:notes').run()
      expect(await pinOf(other)).toBeNull()
    }
    // A set naming two tools covers both at once.
    expect(membersApproveStored('"mcp:desk\\nmcp:notes"')).toEqual(['mcp:desk', 'mcp:notes'])
  })
})
