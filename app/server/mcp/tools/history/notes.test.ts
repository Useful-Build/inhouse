// The history tools and the server's own notes (the rule is in store.ts). Ways it
// can fail, written first: a job's carry-on note or an action's result (a `user` row the server wrote, `extra_json.source`
// `job` or `action`) comes back as the person's words, in a search hit (whose snippet can drop the note's "[Automatic
// note ...]" prefix) or in a read; or a person's own message is left out with them. A read
// drops what the person sent with a message (the quote, the attached files), or leaves
// part of a long message that no call can reach.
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

describe('the server\'s notes never come back as the person\'s words', () => {
  it('search: the person\'s message and the agent\'s answer only', async () => {
    const hits = await historyStore({ db }).search(ME, 'pelican', { afterMs: null, beforeMs: null, limit: 10 })
    expect(hits.map(h => [h.messageId, h.role]).sort()).toEqual([['t_hn0.u', 'user'], ['t_hn3.0', 'agent']])
  })
  it('read: the same two, and none of the notes\' words', async () => {
    const chat = await historyStore({ db }).read(ME, CHAT, { fromPos: 0, limit: 10 })
    expect(chat!.messages.map(m => [m.pos, m.role])).toEqual([[0, 'user'], [3, 'agent']])
    const scope = { memberId: ME, chatId: 'c_other', runId: 'r_x', turnId: 't_x', nowMs: 2000, requestId: 'req' } as ToolScope
    const r = await handlers.history_read!.call({ chat_id: CHAT, from_position: 0, limit: 10 }, scope, { db })
    const text = r.content[0]!.text
    expect(text).toContain('Person (1970-01-01): Tag the pelican orders as wholesale')
    expect(text).not.toContain('Automatic note')
  })
})

interface ReadMessage { position: number; text: string; quote?: string; attachments?: string[]; read_on_from?: number }
const read = async (args: { chat_id: string; from_position: number; limit: number }) => {
  const scope = { memberId: ME, chatId: 'c_other', runId: 'r_x', turnId: 't_x', nowMs: 2000, requestId: 'req' } as ToolScope
  const r = await handlers.history_read!.call(args, scope, { db })
  expect(r.isError).toBeUndefined()
  return { text: r.content[0]!.text, data: r.structuredContent as { messages: ReadMessage[]; next_position: number | null } }
}
const chatOf = (id: string) => db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Prices', 1, 1)").bind(id, ME).run()
const messageIn = (chatId: string, pos: number, role: string, text: string, extra: string | null = null) =>
  db.prepare('INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, extra_json, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(`${chatId}.${pos}`, chatId, 'r_hn', `${chatId}_t${pos}`, pos, role, text, extra, 1000 + pos).run()

describe('what the person sent with a message comes back with it', () => {
  it('the quote and the attached files\' names, marked apart from the person\'s own words', async () => {
    await chatOf('c_hquote')
    const quote = 'Said earlier in this Slack thread:\nBen: the heron price is 14'
    await messageIn('c_hquote', 0, 'user', 'Is Ben right?', JSON.stringify({ quote, attachments: [{ fileId: 'f_1', name: 'price-list.csv' }, { fileId: 'f_2', name: 'heron.png' }] }))
    await messageIn('c_hquote', 1, 'agent', 'Yes.', JSON.stringify({ trace: 't' }))
    const { text, data } = await read({ chat_id: 'c_hquote', from_position: 0, limit: 10 })
    expect(text).toContain(`Person (1970-01-01): Is Ben right?\n[Quoted with this message: ${JSON.stringify(quote)}]\n[Files attached: "price-list.csv", "heron.png"]`)
    expect(data.messages[0]).toMatchObject({ text: 'Is Ben right?', quote, attachments: ['price-list.csv', 'heron.png'] })
    expect(data.messages[1]).not.toHaveProperty('quote')
    expect(data.messages[1]).not.toHaveProperty('attachments')
  })
})

/** Half of a character: a surrogate without its pair. */
const HALF = /\p{Surrogate}/u

describe('a message longer than one answer holds can be read to its end', () => {
  it('following each place it names gives the whole message once, whole characters only, then the messages after it', async () => {
    await chatOf('c_hlong')
    // An emoji across the first cut: half of one would be lost on the wire.
    const long = `${'a'.repeat(3999)}\u{1F986}${'b'.repeat(5000)} the last word is kingfisher`
    await messageIn('c_hlong', 0, 'user', 'Write the report', JSON.stringify({ quote: 'the brief' }))
    await messageIn('c_hlong', 1, 'agent', long, JSON.stringify({ trace: 't' }))
    await messageIn('c_hlong', 2, 'user', 'Thanks')
    let page = await read({ chat_id: 'c_hlong', from_position: 0, limit: 10 })
    expect(page.data.messages.map(m => m.position)).toEqual([0, 1, 2])
    let part = page.data.messages[1]!
    let whole = part.text
    let calls = 1
    let split = HALF.test(part.text)
    while (part.read_on_from !== undefined) {
      expect(page.text).toContain(`from_position ${part.read_on_from}`)
      page = await read({ chat_id: 'c_hlong', from_position: part.read_on_from, limit: 10 })
      expect(page.data.messages.map(m => m.position)).toEqual([1, 2])
      part = page.data.messages[0]!
      expect(part.text.length).toBeLessThanOrEqual(4000)
      split ||= HALF.test(part.text)
      whole += part.text
      calls++
    }
    expect(whole.endsWith('kingfisher')).toBe(true)
    // Compared as a boolean: half an emoji in a failure's diff breaks the test runner's own report.
    expect(whole === long).toBe(true)
    expect(split).toBe(false)
    expect(calls).toBe(3)
    expect(page.data.messages[1]).not.toHaveProperty('read_on_from')
  })
})

describe('a question the agent asked and its answer are part of the past chat', () => {
  const OTHER = 'm_hnotes_other'
  const QUESTIONS = 'c_hasked'
  const ask = (n: number, turn: string, question: string, answer: string | null, more: { state?: string; steps?: string; answers?: string } = {}) =>
    db.prepare(
      `INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by,
         answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms, steps_json, answers_json) VALUES (?, ?, ?, ?, ?, 'owner', ?, '["Blue","Green"]', ?, ?, ?, ?, 1, 9, ?, ?, ?)`,
    ).bind(`q_${String(n).padStart(22, '0')}`, QUESTIONS, turn, `tu_${n}`, ME, question, more.state ?? 'answered', answer, answer === null ? null : ME,
      answer === null ? null : 2000, more.state === 'open' ? null : 2000, more.steps ?? null, more.answers ?? null).run()
  const found = (member: string, words: string) => historyStore({ db }).search(member, words, { afterMs: null, beforeMs: null, limit: 10 })

  beforeAll(async () => {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Ola', 1)").bind(OTHER).run()
    await chatOf(QUESTIONS)
    await messageIn(QUESTIONS, 0, 'user', 'Order the boxes')
    // The card's own row holds no text, and nor does a table beside it.
    await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, at_ms) VALUES (?, ?, 'r_hn', ?, 1, 'agent', '', ?, 1001)")
      .bind('c_hasked.table', QUESTIONS, `${QUESTIONS}_t0`, JSON.stringify({ type: 'table' })).run()
    await ask(1, `${QUESTIONS}_t0`, 'Which colour for the boxes?', 'Vermilion, like last spring')
    // A later turn that ended before its card was stored: only the question's row says it was asked.
    await messageIn(QUESTIONS, 2, 'user', '[Automatic note] carry on', JSON.stringify({ source: 'job' }))
    await ask(2, `${QUESTIONS}_t2`, 'Which courier?', null, { state: 'expired' })
    await ask(3, `${QUESTIONS}_t2`, 'Which size?', 'Large', {
      steps: JSON.stringify([{ question: 'Which size?', options: ['Large', 'Small'] }, { question: 'How many crates?', options: ['Two', 'Three'] }]),
      answers: JSON.stringify(['Large', 'Seventeen']),
    })
  })

  it('search finds the chat by a word of the question or of any answer on the card', async () => {
    for (const word of ['vermilion', 'colours', 'seventeen', 'crates']) {
      expect((await found(ME, word)).map(h => h.chatId), word).toEqual([QUESTIONS])
    }
    expect((await found(ME, 'vermilion'))[0]!.snippet).toBe('Question card: "Which colour for the boxes?" The person answered: "**Vermilion**, like last spring"')
    expect((await found(ME, 'courier'))[0]!.snippet).toContain('Never answered.')
  })

  it('read shows each question with its answer, and no line is blank', async () => {
    const { text, data } = await read({ chat_id: QUESTIONS, from_position: 0, limit: 10 })
    expect(text).toContain('Agent asked (1970-01-01): "Which colour for the boxes?"\nThe person answered: "Vermilion, like last spring"')
    expect(text).toContain('Agent asked (1970-01-01): "Which courier?"\nNever answered.')
    expect(text).toContain('"How many crates?"\nThe person answered: "Seventeen"')
    expect(text).not.toContain('Automatic note')
    expect(text).not.toMatch(/\): *(\n|$)/)
    expect(data.messages.map(m => m.position)).toEqual([0, 1, 2])
  })

  it('another person, an Admin too, finds and reads none of it', async () => {
    for (const word of ['vermilion', 'colour', 'courier', 'seventeen']) expect(await found(OTHER, word), word).toEqual([])
    expect(await historyStore({ db }).read(OTHER, QUESTIONS, { fromPos: 0, limit: 10 })).toBeNull()
  })

  it('search shows a match on a later question of a card beside that question\'s own answer', async () => {
    expect((await found(ME, 'seventeen'))[0]!.snippet).toBe('Question card: "How many crates?" The person answered: "**Seventeen**"')
  })

  it('search shows two of a card\'s matching questions and counts the rest', async () => {
    const steps = ['Which awning?', 'Which awning rail?', 'Which awning cloth?', 'Which awning crank?']
    await ask(5, `${QUESTIONS}_t0`, steps[0]!, 'Teal', {
      steps: JSON.stringify(steps.map(question => ({ question, options: ['Teal', 'Rust'] }))),
      answers: JSON.stringify(['Teal', 'Rust', 'Teal', 'Rust']),
    })
    const [hit] = await found(ME, 'awning')
    await db.prepare("DELETE FROM questions WHERE tool_use_id = 'tu_5'").run()
    expect(hit!.snippet).toBe('Question card: "Which **awning**?" The person answered: "Teal"; "Which **awning** rail?" The person answered: "Rust"; and 2 more')
  })

  it('a card that matches does not take the only place from a message', async () => {
    const hits = await historyStore({ db }).search(ME, 'boxes', { afterMs: null, beforeMs: null, limit: 1 })
    expect(hits.map(h => h.messageId)).toEqual([`${QUESTIONS}.0`])
  })

  it('a replaced or deleted answer leaves no words in the index', async () => {
    const rows = async (word: string) => (await db.prepare('SELECT rowid FROM questions_fts WHERE questions_fts MATCH ?').bind(word).all()).results.length
    await ask(4, `${QUESTIONS}_t0`, 'Which ribbon?', 'Turquoise')
    expect(await rows('turquoise')).toBe(1)
    await db.prepare("UPDATE questions SET answer = 'Answer removed' WHERE tool_use_id = 'tu_4'").run()
    expect(await rows('turquoise')).toBe(0)
    await db.prepare("DELETE FROM questions WHERE tool_use_id = 'tu_4'").run()
    expect(await rows('ribbon')).toBe(0)
    await db.prepare("INSERT INTO questions_fts(questions_fts, rank) VALUES ('integrity-check', 1)").run()
  })
})

describe('in a routine run, a question card is read only for the person it was asked of', () => {
  const A = 'm_hrun_a'
  const B = 'm_hrun_b'
  const ADMIN = 'm_hrun_admin'
  const SHARED = 'c_hrun_shared'
  // Each run's own chat names whom it acts for. No one here holds a personal connection, so the team reads every run.
  const run = async (chatId: string, creator: string) => {
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', 'Stock run', 1, 1)").bind(chatId).run()
    await db.prepare(`INSERT INTO routines (id, origin, name, instruction, days_mask, hour, minute, missed, need, creator_id, instruction_by, checked_until_ms, created_at_ms, updated_at_ms)
      VALUES (?, 'team', 'Stock', 'Check stock', 127, 6, 0, 'skip', 0, ?, ?, 1, 1, 1)`).bind(`rt_${chatId}`, creator, creator).run()
    await db.prepare(`INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, tz, due_at_ms, deadline_ms, state, chat_id, client_key,
      prompt_text, submit_json, routine_rev, creator_id, turn_id, claimed_at_ms) VALUES (?, ?, 'scheduled', '2026-01-01', 'UTC', 1, 9, 'ended', ?, ?, 'p', '{}', 1, ?, ?, 1)`)
      .bind(`slot_${chatId}`, `rt_${chatId}`, chatId, `key_${chatId}`, creator, `turn_${chatId}`).run()
  }
  const card = (n: number, askedOf: string, answer: string) =>
    db.prepare(
      `INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by,
         answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms) VALUES (?, ?, 't_shared', ?, ?, ?, 'Which pallet?', '["a","b"]', 'answered', ?, ?, 2, ?, 9, 2)`,
    ).bind(`q_run${String(n).padStart(19, '0')}`, SHARED, `tu_run${n}`, askedOf, askedOf === 'admins' ? 'admins' : 'creator', answer, A, n).run()
  const reads = async (acting: string | null) => {
    const store = historyStore({ db, chatId: acting === null ? 'c_hrun_nobody' : `c_hrun_${acting}` })
    const chat = await store.read('m_system', SHARED, { fromPos: 0, limit: 10 })
    const hits = await store.search('m_system', 'pallet', { afterMs: null, beforeMs: null, limit: 10 })
    return {
      read: chat!.messages.flatMap(m => m.questions.map(q => [m.pos, q.answer])),
      search: hits.map(h => /answered: "(.*)"/.exec(h.snippet)![1]).sort(),
    }
  }

  beforeAll(async () => {
    for (const [id, role] of [[A, 'member'], [B, 'member'], [ADMIN, 'admin']]) {
      await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, id).run()
    }
    await run(SHARED, A)
    for (const who of [A, B, ADMIN]) await run(`c_hrun_${who}`, who)
    await messageIn(SHARED, 0, 'agent', 'Asking about stock.')
    // The first card has its own row, before the turn's last message; the others have none and sit after it.
    await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, at_ms) VALUES ('c_hrun.card', ?, 'r_hn', 't_shared', 1, 'agent', '', ?, 1001)")
      .bind(SHARED, JSON.stringify({ type: 'question', questionId: `q_run${'1'.padStart(19, '0')}` })).run()
    await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, at_ms) VALUES ('c_hrun.end', ?, 'r_hn', 't_shared', 2, 'agent', 'Waiting.', 1002)").bind(SHARED).run()
    await card(1, A, 'Oak')
    await card(2, B, 'Pine')
    await card(3, 'admins', 'Steel')
  })

  it('a run acting for one person gets their card and no one else\'s', async () => {
    expect(await reads(A)).toEqual({ read: [[1, 'Oak']], search: ['Oak'] })
    expect(await reads(B)).toEqual({ read: [[2, 'Pine']], search: ['Pine'] })
  })

  it('a run acting for no one gets no cards', async () => {
    expect(await reads(null)).toEqual({ read: [], search: [] })
  })

  it('a card asked of the Admins is read by a run acting for an Admin, not for a Member', async () => {
    expect(await reads(ADMIN)).toEqual({ read: [[2, 'Steel']], search: ['Steel'] })
    expect((await reads(B)).search).not.toContain('Steel')
  })
})
