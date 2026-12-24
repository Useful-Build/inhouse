// The history tools and the server's own notes (the rule is in store.ts). Ways it
// can fail, written first: a job's carry-on note or an action's result (a `user` row the server wrote, `extra_json.source`
// `job` or `action`) comes back as the person's words, in a search hit (whose snippet can drop the note's "[Automatic
// note ...]" prefix) or in a read; or a person's own message is left out with them.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { historyStore } from './store.ts'
import { handlers } from './index.ts'
import type { ToolScope } from '../../server/tool.ts'

const db = env.DB
const ME = 'm_hnotes'
const CHAT = 'c_hnotes'
const row = (id: string, pos: number, role: string, text: string, extra: string | null) =>
  db.prepare('INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, extra_json, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, CHAT, 'r_hn', `t_hn${pos}`, pos, role, text, extra, 1000 + pos).run()

beforeAll(async () => {
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Noa', 1)").bind(ME).run()
  await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Pelican restock', 1, 1)").bind(CHAT, ME).run()
  await row('t_hn0.u', 0, 'user', 'Tag the pelican orders as wholesale', JSON.stringify({ quote: 'x' }))
  await row('t_hn1.u', 1, 'user', '[Automatic note from Inhouse, not a message from the person] Continue the pelican task from where you stopped.', JSON.stringify({ source: 'job' }))
  await row('t_hn2.u', 2, 'user', '[Automatic note from Inhouse, not a message from the person] An action you asked for earlier has a result: "Add a tag to order 7" went out (pelican).', JSON.stringify({ source: 'action' }))
  await row('t_hn3.0', 3, 'agent', 'Tagged the pelican order.', JSON.stringify({ trace: 't_hn3' }))
})

describe('a long message', () => {
  it('is cut with where to read on, and the parts joined are the whole message', async () => {
    const long = Array.from({ length: 1200 }, (_, i) => `word${i}`).join(' ') + ' \u{1F9E6}'.repeat(200)
    const chat = 'c_hlong'
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Long', 1, 1)").bind(chat, ME).run()
    for (const [pos, text] of [[0, 'Short.'], [1, long]] as const) {
      await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, extra_json, at_ms) VALUES (?, ?, 'r_hl', ?, ?, 'user', ?, NULL, 1)").bind(`t_hl${pos}.u`, chat, `t_hl${pos}`, pos, text).run()
    }
    const scope = { memberId: ME, chatId: 'c_other', runId: 'r_x', turnId: 't_x', nowMs: 2000, requestId: 'req' } as ToolScope
    const read = (from_position: number, text_offset: number) => handlers.history_read!.call({ chat_id: chat, from_position, text_offset, limit: 10 }, scope, { db })
    const MARK = /… \(cut: call history_read with from_position (\d+) and text_offset (\d+) to read on\)$/
    let whole = '', at: [number, number] | null = [0, 0]
    for (let i = 0; at !== null; i++) {
      expect(i).toBeLessThan(10)
      const messages = (((await read(...at)).structuredContent) as { messages: { position: number; text: string }[] }).messages
      const text = messages.at(-1)!.text
      if (i === 0) expect(messages[0]!.text).toBe('Short.')
      const more: RegExpExecArray | null = MARK.exec(text)
      const part = text.replace(MARK, '')
      expect(part).toBe(part.toWellFormed())
      whole += part
      at = more === null ? null : [Number(more[1]), Number(more[2])]
    }
    expect(whole).toBe(long)
    expect((await read(1, long.length)).isError).toBe(true)
  })
})

describe('the server\'s notes never come back as the person\'s words', () => {
  it('search: the person\'s message and the agent\'s answer only', async () => {
    const hits = await historyStore({ db }).search(ME, 'pelican', { afterMs: null, beforeMs: null, limit: 10 })
    expect(hits.map(h => [h.messageId, h.role]).sort()).toEqual([['t_hn0.u', 'user'], ['t_hn3.0', 'agent']])
  })
  it('read: the same two, and none of the notes\' words', async () => {
    const chat = await historyStore({ db }).read(ME, CHAT, { fromPos: 0, limit: 10 })
    expect(chat!.messages.map(m => [m.pos, m.role])).toEqual([[0, 'user'], [3, 'agent']])
    const scope = { memberId: ME, chatId: 'c_other', runId: 'r_x', turnId: 't_x', nowMs: 2000, requestId: 'req' } as ToolScope
    const r = await handlers.history_read!.call({ chat_id: CHAT, from_position: 0, text_offset: 0, limit: 10 }, scope, { db })
    const text = r.content[0]!.text
    expect(text).toContain('Person (1970-01-01): Tag the pelican orders as wholesale')
    expect(text).not.toContain('Automatic note')
  })
})
