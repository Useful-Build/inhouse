// What a task that read a customer's details may still do with the agent's own words, through the MCP server on the
// real tables. Ways it can fail, written down first:
//  1. such a task saves or changes a memory, makes or changes a routine, saves a skill or sends a notice (words that
//     could name the customer, kept for the team or for later tasks), or is refused only after the tool wrote something;
//  2. a task that read none is refused, or one task's read stops the same person's other tasks;
//  3. the question can't be answered and the tool runs anyway;
//  4. a tool that only reads, or asks the person in this chat, is refused: the task becomes useless after one lookup;
//  5. a tool is added with no decision here;
//  6. another task of the same person reads that task through the history tools, and carries the name on to where
//     nothing marks it (its own traces, a memory, a Slack post).
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { recordCustomerRead } from '../../db/customer-reads.ts'
import { handleMcp } from './index.ts'
import { AFTER_CUSTOMER_DETAILS, CUSTOMER_DETAILS_STAY_TEXT, INHOUSE_TOOL_NAMES } from './tool.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const PERSON = 'm_cdm_person'
const READ_CHAT = 'c_cdm_read'
const OTHER_CHAT = 'c_cdm_other'
let id = 0
async function call(chatId: string, name: string, args: Record<string, unknown>, database: D1Database = db) {
  const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) }),
    { memberId: PERSON, chatId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' }, { db: database, now: () => NOW })
  return (await res.json()) as { result?: { structuredContent?: Record<string, unknown>; content: { text: string }[]; isError?: true }; error?: { code: number; message: string } }
}
const memories = async () => (await db.prepare('SELECT text FROM memories WHERE owner_id = ? ORDER BY text').bind(PERSON).all<{ text: string }>()).results.map(r => r.text)

beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM customer_data_reads'),
    db.prepare('DELETE FROM memories WHERE owner_id = ?').bind(PERSON),
    db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Test person', 1)").bind(PERSON),
  ])
  await recordCustomerRead(db, { atMs: NOW, memberId: PERSON, chatId: READ_CHAT, turnId: 't_cdm_turn', tool: 'customer_lookup', customerId: '7001' })
})

const REFUSED = ['memory_save', 'memory_update', 'notification_send', 'routine_create', 'routine_update', 'skill_save', 'supply_save']

describe('after a task read customer details', () => {
  it('the tools that keep or send the agent\'s own words are exactly these six, and every tool has a decision (failures 4, 5)', () => {
    expect(INHOUSE_TOOL_NAMES.filter(n => AFTER_CUSTOMER_DETAILS[n] === 'refused').sort()).toEqual(REFUSED)
    expect(Object.keys(AFTER_CUSTOMER_DETAILS).sort()).toEqual([...INHOUSE_TOOL_NAMES].sort())
  })

  it.each(REFUSED)('%s is refused there with the same words, before its arguments are read (failure 1)', async (name) => {
    const r = await call(READ_CHAT, name, { anything: 'Ada Example <ada.example@example.com>' })
    expect(r.result).toEqual({ content: [{ type: 'text', text: CUSTOMER_DETAILS_STAY_TEXT }], structuredContent: { error: 'customer_details', message: CUSTOMER_DETAILS_STAY_TEXT }, isError: true })
  })

  it('a memory is saved from a task that read none, and not from the one that did (failures 1, 2)', async () => {
    const kept = await call(OTHER_CHAT, 'memory_save', { scope: 'person', text: 'Prefers totals in bold' })
    expect(kept.result!.isError).toBeUndefined()
    const refused = await call(READ_CHAT, 'memory_save', { scope: 'person', text: 'Ada Example is a repeat buyer' })
    expect(refused.result!.structuredContent).toMatchObject({ error: 'customer_details' })
    expect(await memories()).toEqual(['Prefers totals in bold'])
    // A fact saved elsewhere can't be reworded from that task either.
    const factId = (kept.result!.structuredContent!.fact as { memory_id: string }).memory_id
    expect((await call(READ_CHAT, 'memory_update', { memory_id: factId, text: 'Ada Example is a repeat buyer' })).result!.structuredContent).toMatchObject({ error: 'customer_details' })
    expect(await memories()).toEqual(['Prefers totals in bold'])
  })

  it('what only reads, or asks the person in this chat, still answers there (failure 4)', async () => {
    await call(OTHER_CHAT, 'memory_save', { scope: 'person', text: 'Prefers totals in bold' })
    const found = await call(READ_CHAT, 'memory_search', { query: 'totals' })
    expect(found.result!.isError).toBeUndefined()
    expect((found.result!.structuredContent!.facts as { text: string }[]).map(f => f.text)).toEqual(['Prefers totals in bold'])
    for (const open of ['memory_forget', 'memory_list', 'question_ask', 'approval_request', 'history_search', 'check_back', 'routine_list']) {
      const r = await call(READ_CHAT, open, {})
      expect(r.result?.structuredContent?.error, open).not.toBe('customer_details')
    }
  })

  it('a picture can still be made there: it stays in its own chat', async () => {
    for (const image of ['make_image', 'remove_background']) {
      const r = await call(READ_CHAT, image, {})
      expect(r.result?.structuredContent?.error, image).not.toBe('customer_details')
    }
  })

  it('when the question can not be answered the tool does not run (failure 3)', async () => {
    const broken = new Proxy(db, {
      get(t, key) {
        if (key === 'prepare') return (sql: string) => { if (sql.includes('customer_data_reads')) throw new Error('D1 down'); return t.prepare(sql) }
        const v = Reflect.get(t, key) as unknown
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(t) : v
      },
    })
    const r = await call(OTHER_CHAT, 'memory_save', { scope: 'person', text: 'Prefers totals in bold' }, broken)
    expect(r.error).toEqual({ code: -32603, message: 'Internal error' })
    expect(await memories()).toEqual([])
  })
})

describe("the history tools and a task that read customer details (failure 6)", () => {
  const found = async (fromChat: string, query: string) => ((await call(fromChat, 'history_search', { query })).result!.structuredContent!.matches as { chat_id: string }[]).map(m => m.chat_id)
  beforeEach(async () => {
    await db.batch([
      db.prepare('DELETE FROM chat_messages WHERE chat_id IN (?, ?)').bind(READ_CHAT, OTHER_CHAT),
      ...[[READ_CHAT, 'Ada Example placed order nine thousand and one'], [OTHER_CHAT, 'The mug restock arrives on Friday']].flatMap(([id, text]) => [
        db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'A task', 1, 1)").bind(id, PERSON),
        db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, at_ms) VALUES (?, ?, 'r_1', ?, 0, 'agent', ?, 1)").bind(`${id}.a`, id, `t_${id}`, text),
      ]),
    ])
  })

  it('another task neither finds it nor reads it; the task itself does both', async () => {
    expect(await found(OTHER_CHAT, 'Ada')).toEqual([])
    expect((await call(OTHER_CHAT, 'history_read', { chat_id: READ_CHAT })).result!.isError).toBe(true)
    expect(await found(READ_CHAT, 'Ada')).toEqual([READ_CHAT])
    const own = await call(READ_CHAT, 'history_read', { chat_id: READ_CHAT })
    expect(own.result!.isError).toBeUndefined()
    expect(own.result!.content[0]!.text).toContain('Ada Example placed order')
  })
  it('a task that read none is found and read from anywhere, as before', async () => {
    expect(await found(READ_CHAT, 'restock')).toEqual([OTHER_CHAT])
    expect(await found('c_cdm_third', 'restock')).toEqual([OTHER_CHAT])
    expect((await call(READ_CHAT, 'history_read', { chat_id: OTHER_CHAT })).result!.content[0]!.text).toContain('mug restock')
  })
})
