// Route 24 carries the cards its page asks for (`ChatPageSchema.cards`), so the chat draws each in its first frame.
// Ways it could break, written first:
//  - an action the caller may not see (another member's, named in their chat) is carried;
//  - an open question is carried as settled, or a settled one isn't;
//  - a card the page doesn't ask for is carried;
//  - a page that asks for no card reads one anyway, or has no `cards` at all.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ChatPageSchema } from '../../shared/contract/chats.ts'
import { openStores } from '../db/stores.ts'
import { ctx, personPrincipal } from '../db/test-support.ts'
import type { HandlerContext } from '../routes.ts'
import { ASKER, OTHER, outbox, requestCtx, tagArgs, world } from '../outbox/test-support.ts'
import { getChat } from './chats.ts'

const db = env.DB
const stores = openStores(env)
const NOW = 1_800_000_000_000
const CHAT = 'c_ob_chat'
const RUN = `r_${'a'.repeat(22)}`
const TURN = `t_${'c'.repeat(22)}`

beforeEach(async () => {
  await world(db)
  await db.batch([
    db.prepare('DELETE FROM chat_messages WHERE chat_id = ?').bind(CHAT),
    db.prepare('DELETE FROM questions WHERE chat_id = ?').bind(CHAT),
    db.prepare('DELETE FROM chats WHERE id = ?').bind(CHAT),
  ])
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, 1000, 2000, NULL)').bind(CHAT, ASKER, 'Tags').run()
})

const ask = async (asker: { memberId: string; role: 'member' | 'admin' }, order: number) => {
  const r = await outbox(db, () => NOW).request(requestCtx({ nowMs: NOW, asker }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(`expected a card, got ${r.outcome}`)
  return r.action.id
}
const parts = (list: object[]) => db.batch(list.map((part, i) =>
  db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', '', ?, ?, 'sonnet', ?)")
    .bind(`${TURN}.${i}`, CHAT, RUN, TURN, i, JSON.stringify(part), JSON.stringify({ trace: TURN }), 10_000 + i)))
const question = (id: string, state: 'open' | 'answered') =>
  db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by, answered_at_ms, ended_at_ms, created_at_ms, expires_at_ms, req_id)
    VALUES (?, ?, ?, ?, ?, 'owner', 'Which?', '["Yes","No"]', ?, ?, ?, ?, ?, 1000, 9000000, 'req')`)
    .bind(id, CHAT, TURN, `tu_${id}`, ASKER, state, ...(state === 'answered' ? ['Yes', ASKER, 5000, 5000] : [null, null, null, null])).run()
const read = async () => {
  const { c } = ctx(stores, personPrincipal(ASKER, 'member'), { path: `/api/chats/${CHAT}`, params: { id: CHAT }, nowMs: NOW })
  const res = await getChat({ ...c, env, ctx: {} as ExecutionContext } as HandlerContext)
  expect(res.status).toBe(200)
  return ChatPageSchema.parse(await res.json())
}

describe('route 24: the cards a page asks for', () => {
  it('carries each card the caller may see, and each question once it settled; nothing else', async () => {
    const mine = await ask({ memberId: ASKER, role: 'member' }, 1)
    const theirs = await ask({ memberId: OTHER, role: 'member' }, 2)
    const notOnPage = await ask({ memberId: ASKER, role: 'member' }, 3)
    const open = `q_${'O'.repeat(22)}`
    const answered = `q_${'A'.repeat(22)}`
    await question(open, 'open')
    await question(answered, 'answered')
    await parts([
      { type: 'ask', actionId: mine }, { type: 'ask', actionId: theirs }, { type: 'ask', actionId: mine },
      { type: 'question', questionId: open }, { type: 'question', questionId: answered }, { type: 'text', text: 'Done.' },
    ])
    const page = await read()
    expect(page.cards!.actions.map(a => [a.id, a.state])).toEqual([[mine, 'waiting']])
    expect(page.cards!.actions.map(a => a.id)).not.toContain(notOnPage)
    expect(page.cards!.settledQuestions.map(q => [q.id, q.state, q.answer])).toEqual([[answered, 'answered', 'Yes']])
    expect(page.cards!.openQuestions?.map(q => [q.id, q.state])).toEqual([[open, 'open']])
  })

  it('a page that asks for no card carries none', async () => {
    await parts([{ type: 'text', text: 'Hello.' }])
    expect((await read()).cards).toEqual({ actions: [], settledQuestions: [] })
  })
})
