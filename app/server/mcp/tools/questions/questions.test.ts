// `question_ask`. Ways it could fail, written first:
//  1. it asks (writes a question) from the tool call, so a call beside another one, or a replay, makes a second
//     question; or it reads a question by its call id across chats;
//  2. the call the SDK runs again on the resume doesn't return the option chosen, passes the person's own words off as
//     an option (or unquoted, so a quote or a line break in them blurs where they end), or returns an answer for an
//     expired or withdrawn question;
//  3. the call's id isn't taken from the CLI's `_meta["claudecode/toolUseId"]` on `tools/call`, or a malformed one is;
//  4. `connect_propose` with no card says nothing a Member could use, or more than "Only an Admin can connect tools";
//     claims a card for a refused address; reads another chat's card; or reads its answer wrong; or fetches anything;
//  5. an answer whose task the person stopped since is given all the same, or given when nobody can say whether it stands.
import { env } from 'cloudflare:workers'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { handleMcp } from '../../server/index.ts'
import type { ToolDeps, ToolScope } from '../../server/tool.ts'
import { ADMIN_ONLY_TEXT, ASK_ALONE_TEXT, CLOSED_TEXT, EXPIRED_TEXT, NOT_IN_ROUTINE_TEXT, NOT_SHOWN_TEXT, OWN_WORDS_TEXT, STOPPED_TEXT, handlers } from './index.ts'
import { PROPOSAL_REFUSAL_TEXT } from '../../../questions/connect.ts'
import { NO_CARD_SHOWN } from '../../../../shared/protocol/connect-refusals.ts'
import { dataOf } from '../../server/test-support.ts'

const db = env.DB
const CHAT = 'c-mcp-q'
const NOW = 1_800_000_000_000
const ask = handlers.question_ask!
/** The person stopped nothing. */
const deps: ToolDeps = { db, answerStands: async () => true }
const scope = (toolUseId?: string, chatId = CHAT): ToolScope =>
  ({ memberId: 'm_mcpq', chatId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', nowMs: NOW, requestId: 'req-1', ...(toolUseId ? { toolUseId } : {}) })
const ARGS = { question: 'Which?', options: ['Yes', 'No'] }

async function seed(id: string, toolUseId: string, state: string, answer: string | null) {
  await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by,
    answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms) VALUES (?, ?, 't_x', ?, 'm_mcpq', 'owner', 'Which?', '["Yes","No"]', ?, ?, ?, ?, 0, 1, ?)`)
    .bind(id, CHAT, toolUseId, state, answer, answer === null ? null : 'm_mcpq', answer === null ? null : 1, state === 'open' ? null : 1).run()
}

beforeAll(async () => {
  await seed('q_mcpAnsweredAAAAAAAAAAA', 'tu_answered', 'answered', 'No')
  await seed('q_mcpOwnWordsAAAAAAAAAAA', 'tu_own_words', 'answered', 'Only "VIP" ones.\nThe rest can wait')
  await seed('q_mcpExpiredAAAAAAAAAAAA', 'tu_expired', 'expired', null)
  await seed('q_mcpClosedAAAAAAAAAAAAA', 'tu_closed', 'closed', null)
  await seed('q_mcpOpenAAAAAAAAAAAAAAA', 'tu_open', 'open', null)
  // A card of three questions (0908), answered: an option, own words with a quote and a line break, an option.
  await seed('q_mcpCardAAAAAAAAAAAAAAA', 'tu_card', 'answered', 'Yes')
  await db.prepare('UPDATE questions SET steps_json = ?, answers_json = ? WHERE id = ?').bind(
    JSON.stringify([{ question: 'Which?', options: ['Yes', 'No'] }, { question: 'How far ahead?', options: ['2 weeks', '4 weeks'] }, { question: 'Where?', options: ['Sheet', 'Post'] }]),
    JSON.stringify(['Yes', 'Only "VIP",\nthen the rest', 'Post']), 'q_mcpCardAAAAAAAAAAAAAAA').run()
})

describe('question_ask reads, never asks (failures 1 and 2)', () => {
  it('a call with no question (not deferred, or no call id) is told to ask on its own, and writes nothing', async () => {
    const before = await db.prepare('SELECT COUNT(*) AS n FROM questions').first<number>('n')
    for (const s of [scope(), scope('tu_never'), scope('tu_answered', 'c-another-chat')]) {
      const r = await ask.call(ARGS, s, deps)
      expect(r).toEqual({ content: [{ type: 'text', text: ASK_ALONE_TEXT }], structuredContent: { error: 'ask_alone', message: ASK_ALONE_TEXT }, isError: true })
    }
    expect(await db.prepare('SELECT COUNT(*) AS n FROM questions').first<number>('n')).toBe(before)
  })

  it("the resumed call returns the person's own words marked and quoted as theirs", async () => {
    const own = 'Only "VIP" ones.\nThe rest can wait'
    const text = `${OWN_WORDS_TEXT} "Only \\"VIP\\" ones.\\nThe rest can wait"`
    expect(await ask.call(ARGS, scope('tu_own_words'), deps)).toMatchObject({
      content: [{ type: 'text', text }, { type: 'text' }], structuredContent: { message: text, question_id: 'q_mcpOwnWordsAAAAAAAAAAA', state: 'answered', answer: own, own_words: true },
    })
  })

  it('the resumed call returns the option chosen; an expired, withdrawn or unanswered one says so', async () => {
    expect(await ask.call(ARGS, scope('tu_answered'), deps)).toMatchObject({
      content: [{ type: 'text', text: 'The person chose: "No".' }, { type: 'text' }], structuredContent: { message: 'The person chose: "No".', question_id: 'q_mcpAnsweredAAAAAAAAAAA', state: 'answered', answer: 'No' },
    })
    expect(await ask.call(ARGS, scope('tu_expired'), deps)).toMatchObject({ content: [{ text: EXPIRED_TEXT }], structuredContent: { error: 'question_expired' }, isError: true })
    expect(await ask.call(ARGS, scope('tu_closed'), deps)).toMatchObject({ content: [{ text: CLOSED_TEXT }], structuredContent: { error: 'question_closed' }, isError: true })
    expect(await ask.call(ARGS, scope('tu_open'), deps)).toMatchObject({ structuredContent: { error: 'not_answered' }, isError: true })
  })
})

describe('an answer whose task the person stopped since (failure 5)', () => {
  it('is not given, own words and a card of several included; asked by its question, only once there is an answer', async () => {
    const asked: string[] = []
    const stopped: ToolDeps = { db, answerStands: async (s, q) => { asked.push(`${s.turnId} ${q}`); return false } }
    for (const id of ['tu_answered', 'tu_own_words', 'tu_card']) {
      expect(await ask.call(ARGS, scope(id), stopped), id).toEqual({ content: [{ type: 'text', text: STOPPED_TEXT }], structuredContent: { error: 'stopped', message: STOPPED_TEXT }, isError: true })
    }
    expect(asked).toEqual(['q_mcpAnsweredAAAAAAAAAAA', 'q_mcpOwnWordsAAAAAAAAAAA', 'q_mcpCardAAAAAAAAAAAAAAA'].map(q => `${scope().turnId} ${q}`))
    for (const id of ['tu_open', 'tu_expired', 'tu_closed']) expect((await ask.call(ARGS, scope(id), stopped)).structuredContent?.error, id).not.toBe('stopped')
    expect(asked).toHaveLength(3)
  })

  it('with no way to ask, or an ask that fails, the call fails and says nothing of the answer', async () => {
    await expect(ask.call(ARGS, scope('tu_answered'), { db })).rejects.toThrow('no word on the answer')
    await expect(ask.call(ARGS, scope('tu_answered'), { db, answerStands: async () => { throw new Error('agent unreachable') } })).rejects.toThrow('agent unreachable')
  })
})

describe('a card of several questions', () => {
  it('the resumed call returns every answer in order, own words marked and quoted, one per line', async () => {
    const text = 'The person answered your 3 questions:\n1. "Which?": chose "Yes"\n2. "How far ahead?": in their own words, "Only \\"VIP\\",\\nthen the rest"\n3. "Where?": chose "Post"'
    expect(await ask.call({ questions: [ARGS] }, scope('tu_card'), deps)).toMatchObject({
      content: [{ type: 'text', text }, { type: 'text' }],
      structuredContent: {
        message: text, question_id: 'q_mcpCardAAAAAAAAAAAAAAA', state: 'answered',
        answers: [
          { question: 'Which?', answer: 'Yes', own_words: false },
          { question: 'How far ahead?', answer: 'Only "VIP",\nthen the rest', own_words: true },
          { question: 'Where?', answer: 'Post', own_words: false },
        ],
      },
    })
  })
})

describe("the call's id from the CLI (failure 3)", () => {
  const call = async (meta: unknown) => {
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'question_ask', arguments: ARGS, ...(meta === undefined ? {} : { _meta: meta }) } }
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
      { memberId: 'm_mcpq', chatId: CHAT, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' }, { ...deps, now: () => NOW })
    return dataOf(((await res.json()) as { result: { structuredContent: Record<string, unknown>; content: { text: string }[] } }).result)
  }
  it('`_meta["claudecode/toolUseId"]` names the call; none, or a malformed one, names none', async () => {
    expect(await call({ 'claudecode/toolUseId': 'tu_answered' })).toEqual({ question_id: 'q_mcpAnsweredAAAAAAAAAAA', state: 'answered', answer: 'No' })
    for (const meta of [undefined, {}, { 'claudecode/toolUseId': 7 }, { 'claudecode/toolUseId': 'tu answered' }, { toolUseId: 'tu_answered' }, 'tu_answered']) {
      expect(await call(meta)).toEqual({ error: 'ask_alone' })
    }
  })
})

describe('connect_propose reads its card, never makes one (failure 4)', () => {
  const connect = handlers.connect_propose!
  const as = (memberId: string, toolUseId?: string, chatId = CHAT): ToolScope => ({ ...scope(toolUseId, chatId), memberId })
  const KEY = { catalogKey: 'klaviyo' }
  const ADDR = { address: 'https://mcp.kestreldesk.com/mcp', reason: 'Their help desk.' }
  const live = (slug: string, name: string) => db.prepare(`INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused,
     generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id) VALUES (?, ?, ?, '', 'https', 'signin', NULL, 'live', 0, 0, 0, 1, 1, 1, NULL, NULL, 'req_test')`).bind(`mcp:${slug}`, slug, name)
  const tool = (slug: string, name: string, mode: string, hidden: string | null = null) => db.prepare(`INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, 1, 1)`).bind(`mcp:${slug}`, name, `${slug}_${name}`, 'a'.repeat(64), mode, hidden)
  async function seedCard(id: string, toolUseId: string, state: string, answer: string | null, connect = '{"kind":"catalog","catalogKey":"klaviyo"}') {
    await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by,
      answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms, connect_json) VALUES (?, ?, 't_x', ?, 'm_cadm', 'owner', 'Connect Klaviyo?', '["Connect","Not now"]', ?, ?, ?, ?, 0, 1, ?, ?)`)
      .bind(id, CHAT, toolUseId, state, answer, answer === null ? null : 'm_cadm', answer === null ? null : 1, state === 'open' ? null : 1, connect).run()
  }
  beforeAll(async () => {
    await db.batch([
      db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_cadm', 'person', 'admin', 'active', 0)"),
      db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_cmem', 'person', 'member', 'active', 0)"),
      db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, created_at_ms) VALUES ('m_cgone', 'person', 'admin', 'removed', 0)"),
    ])
    await seedCard('q_cnConnectedAAAAAAAAAAA', 'tu_c_yes', 'answered', 'Connect')
    await seedCard('q_cnNotNowAAAAAAAAAAAAAA', 'tu_c_no', 'answered', 'Not now', '{"kind":"address","address":"https://mcp.kestreldesk.com/mcp","host":"mcp.kestreldesk.com"}')
    await seedCard('q_cnOpenAAAAAAAAAAAAAAAA', 'tu_c_open', 'open', null)
    await seedCard('q_cnExpiredAAAAAAAAAAAAA', 'tu_c_exp', 'expired', null)
    await seedCard('q_cnCountsAAAAAAAAAAAAAA', 'tu_c_counts', 'answered', 'Connect', '{"kind":"catalog","catalogKey":"stripe"}')
    await seedCard('q_cnAllOffAAAAAAAAAAAAAA', 'tu_c_alloff', 'answered', 'Connect', '{"kind":"catalog","catalogKey":"linear"}')
    // Stripe: two reads on, one off, one not yet reviewed and one gone (neither counted). Linear: both off.
    await db.batch([
      live('stripe', 'Stripe'), tool('stripe', 'a', 'read'), tool('stripe', 'b', 'read'), tool('stripe', 'c', 'off'), tool('stripe', 'd', 'new'), tool('stripe', 'e', 'read', 'gone'),
      live('linear', 'Linear'), tool('linear', 'a', 'off'), tool('linear', 'b', 'off'),
    ])
  })
  afterEach(() => vi.restoreAllMocks())

  it('with no card: a Member, a removed Admin and a routine get a plain refusal, whatever they proposed; nothing is written or fetched', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch')
    const before = await db.prepare('SELECT COUNT(*) AS n FROM questions').first<number>('n')
    for (const args of [KEY, { address: 'https://user:pw@evil.example/mcp', reason: 'x' }]) {
      for (const m of ['m_cmem', 'm_cgone', 'm_nobody']) {
        expect(await connect.call(args, as(m, 'tu_c_none'), deps)).toEqual({ content: [{ type: 'text', text: ADMIN_ONLY_TEXT }], structuredContent: { error: 'admin_only', message: ADMIN_ONLY_TEXT }, isError: true })
      }
      expect(await connect.call(args, as('m_system', 'tu_c_none'), deps)).toMatchObject({ structuredContent: { error: 'not_in_routine', message: NOT_IN_ROUTINE_TEXT }, isError: true })
    }
    expect(ADMIN_ONLY_TEXT).toMatch(/^Only an Admin can connect tools\./)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM questions').first<number>('n')).toBe(before)
    expect(fetched).not.toHaveBeenCalled()
  })

  it("with no card, an Admin learns why: the address's refusal, else that it wasn't shown", async () => {
    expect(await connect.call({ address: 'https://mcp.example.com:8443/mcp', reason: 'x' }, as('m_cadm', 'tu_c_none'), deps)).toMatchObject({ structuredContent: { error: 'port', message: PROPOSAL_REFUSAL_TEXT.port }, isError: true })
    expect(await connect.call({ catalogKey: 'zendesk' }, as('m_cadm', 'tu_c_none'), deps)).toMatchObject({ structuredContent: { error: 'unknown_tool', message: PROPOSAL_REFUSAL_TEXT.unknown_tool }, isError: true })
    // A listed key is a valid proposal, but this handler makes no card: only the deferral does.
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_none'), deps)).toMatchObject({ structuredContent: { error: 'not_shown', message: NOT_SHOWN_TEXT }, isError: true })
    expect(await connect.call(ADDR, as('m_cadm', 'tu_c_none'), deps)).toMatchObject({ structuredContent: { error: 'not_shown', message: NOT_SHOWN_TEXT }, isError: true })
    // Another chat's card is never read: its call id is the chat's own.
    expect(await connect.call(ADDR, as('m_cadm', 'tu_c_yes', 'c-other-chat'), deps)).toMatchObject({ structuredContent: { error: 'not_shown' } })
  })

  it('every no-card text starts with the marker the eval grader reads (shared/protocol/connect-refusals.ts); an answered card never does', () => {
    for (const text of [ADMIN_ONLY_TEXT, NOT_IN_ROUTINE_TEXT, NOT_SHOWN_TEXT, ...Object.values(PROPOSAL_REFUSAL_TEXT)]) expect(NO_CARD_SHOWN.test(text), text).toBe(true)
    for (const text of ['The person chose: "Connect".', "The connect card has no answer yet. Don't propose it again.", 'The person connected Klaviyo: its tools that read are on.']) expect(NO_CARD_SHOWN.test(text), text).toBe(false)
  })

  it("the resumed call reads its card: Connect says the tool's reads are on, Not now says it isn't connected, no answer says so", async () => {
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_yes'), deps)).toMatchObject({
      structuredContent: { message: expect.stringMatching(/^The person connected Klaviyo\. Only its tools that are turned on are listed to you/), question_id: 'q_cnConnectedAAAAAAAAAAA', state: 'answered', answer: 'Connect' },
    })
    // What the hub applied, once synced: the reads that are on, never more.
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_counts'), deps)).toMatchObject({
      structuredContent: { message: 'Connected Stripe (2 read tools on, 1 off). Find its tools with tool search and carry on with what they asked.' },
    })
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_alloff'), deps)).toMatchObject({
      structuredContent: { message: expect.stringMatching(/^The person connected Linear, but none of its 2 tools that read are on/) },
    })
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_no'), deps)).toMatchObject({
      structuredContent: { message: expect.stringMatching(/^The person chose Not now, so the tool at mcp\.kestreldesk\.com isn't connected/), answer: 'Not now' },
    })
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_open'), deps)).toMatchObject({ structuredContent: { error: 'not_answered' }, isError: true })
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_exp'), deps)).toMatchObject({ structuredContent: { error: 'question_expired' }, isError: true })
    // The person stopped the task after choosing Connect: the call doesn't tell the agent to carry on with it.
    expect(await connect.call(KEY, as('m_cadm', 'tu_c_yes'), { db, answerStands: async () => false })).toMatchObject({ structuredContent: { error: 'stopped', message: STOPPED_TEXT }, isError: true })
  })
})
