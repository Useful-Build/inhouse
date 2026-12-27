// Count guard: what opening a chat costs the Worker (route 24, a chat's newest page), and what each earlier page costs it
// ("Show earlier messages", the same route with a cursor), over a D1 and a BrandAgent that count. No clock. It pins the D1
// reads, the BrandAgent calls, and the reads in a row: the BrandAgent's runs and steps summaries, then the chat, its page,
// the page's files and its question cards in one D1 batch. With sign-in's one D1 read (auth/authenticate.ts) a request
// makes two D1 rounds. The order of the two calls is also pinned, by what each waits for, in chats.test.ts ("reads the
// runs, then the page in one D1 batch").
// Every read in a row costs one round trip from the Worker to the database, so on a deployment whose Worker is far from
// its database (the sandbox's data centre can move mid-run) each one adds that distance to every open and every page.
// Ways it can go wrong, written first:
//  - opening a chat, or reading an earlier page, reads D1 or calls the BrandAgent one more time;
//  - the page's files or cards are read apart from the page again, so the open is slower by a round trip each;
//  - another person's chat reads more than the one batch that finds it isn't theirs, or calls the BrandAgent again;
//  - the BrandAgent builds a steps summary (a whole trace read) for a turn that isn't on the page it answers.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { openStores } from '../db/stores.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { HandlerContext } from '../routes.ts'
import { countingD1 } from '../testing/counting-d1.ts'
import { getChat } from './chats.ts'

const FILE = 'server/api/chat-open-counts.test.ts'
const PATH = 'when a chat opens (route 24, its newest page)'
const EARLIER = 'for each earlier page of a chat (route 24 with a cursor)'

let owner: string
let people = 0
beforeEach(async () => {
  await reset(env.DB)
  // A new person each test: the reset leaves a person made before as removed, so the same email can't be made twice.
  people++
  owner = await person(openStores(env), { email: `open-counts-${people}@example.test`, subject: `open-counts-${people}`, role: 'member' })
})

/** A chat of `turns` turns (a question and an answer each, two stored messages), owned by `owner`, each turn in the BrandAgent too. */
async function chatOf(id: string, turns: number): Promise<void> {
  await env.DB.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, 1000, 2000, NULL)').bind(id, owner, 'A chat').run()
  // Ids of the chat's own (the chat's id in them), as stored rows' ids are unique across chats.
  const ids = (n: number) => ({ turn: `t_${`${id}-${n}`.padStart(22, 'z')}`, run: `r_${`${id}-${n}`.padStart(22, 'a')}` })
  const rows = Array.from({ length: turns }, (_, n) => {
    const { turn, run } = ids(n)
    return [
      env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, ?, 'user', ?, 'q', ?)").bind(`${turn}.u`, id, run, turn, 2 * n, owner, 10_000 + 2 * n),
      env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', 'a', ?, '{}', 'sonnet', ?)")
        .bind(`${turn}.0`, id, run, turn, 2 * n + 1, JSON.stringify({ type: 'text', text: 'a' }), 10_001 + 2 * n),
    ]
  })
  await env.DB.batch(rows.flat())
  // The BrandAgent's record of each turn: ended, its two rows in D1, one step.
  await runInDurableObject(brandAgent(env), (_i, st) => {
    for (let n = 0; n < turns; n++) {
      const { turn, run } = ids(n)
      st.storage.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms, ended_at_ms) VALUES (?, ?, ?, 'ended', 1, 1000, 2000)", run, id, owner)
      st.storage.sql.exec(`INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text,
        attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, created_at_ms, started_at_ms, ended_at_ms, pos_from, pos_to, d1_flushed)
        VALUES (?, ?, ?, ?, 0, ?, 'h', 'ended', 'next', 'q', '[]', 'm', 'sonnet', 'm', 'medium', 25, 'queued', 1000, 1000, 2000, ?, ?, 1)`, turn, run, id, owner, `k${turn}`, 2 * n, 2 * n + 1)
      st.storage.sql.exec("INSERT INTO turn_trace (turn_id, n, at_ms, json, outcome) VALUES (?, 0, 1500, ?, 'ok')", turn, JSON.stringify({ step: 'Reading a file', tool: 'Read' }))
    }
  })
}

/** Route 24 for `owner`'s chat `id` at `path`, read by `as`, over a D1 and a BrandAgent that count. */
async function readPage(id: string, path: string, as = owner) {
  const d1 = countingD1(env.DB)
  const real = brandAgent(env)
  const agentCalls: string[] = []
  // The turns the BrandAgent summarised (a trace built for each).
  const summarised: string[] = []
  const e = { ...env, BRAND_AGENT: { getByName: () => ({
    chatOpen: async (...a: Parameters<typeof real.chatOpen>) => {
      agentCalls.push('chatOpen')
      const open = await real.chatOpen(...a)
      summarised.push(...Object.keys(open.steps))
      return open
    },
  }) } } as unknown as Env
  const { c } = ctx(openStores({ DB: d1.db, FILES: env.FILES, AUDIT_HASH_KEY: env.AUDIT_HASH_KEY }), personPrincipal(as, 'member'), { path, params: { id } })
  const res = await getChat({ ...c, env: e, ctx: {} as ExecutionContext } as HandlerContext)
  const body = await res.json() as { messages: { role: string; trace?: string; steps?: unknown }[]; nextCursor: string | null }
  return { d1, agentCalls, summarised, status: res.status, body }
}

/** The page's answered turns, each with the summary it carries: every one summarised, and nothing else was. */
function expectOnlyPageTurns(path: string, summarised: string[], messages: { role: string; trace?: string; steps?: unknown }[]) {
  const answers = messages.flatMap(m => (m.role === 'agent' && m.trace !== undefined ? [m] : []))
  expect(answers.every(m => m.steps !== undefined), `${path}: every answer on the page has its summary`).toBe(true)
  expect([...summarised].sort(), countGuard(path, 'steps summaries built (one trace read each), the page\'s turns only', FILE)).toEqual(answers.map(m => m.trace).sort())
}

describe('opening a chat', () => {
  it('reads D1 once (one batch) after one BrandAgent call', async () => {
    const id = 'c-open-counts'
    await chatOf(id, 1)
    const { d1, agentCalls, summarised, status, body } = await readPage(id, `/api/chats/${id}`)

    expect(status).toBe(200)
    expectOnlyPageTurns(PATH, summarised, body.messages)
    expect(d1.n.reads, countGuard(PATH, 'D1 reads', FILE)).toBe(1)
    expect(d1.n.inARow, countGuard(PATH, 'D1 reads that wait on another', FILE)).toBe(1)
    expect(agentCalls, countGuard(PATH, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
  })

  it('reads each earlier page with the same one D1 batch and one BrandAgent call, however long the chat', async () => {
    const id = 'c-earlier-counts'
    // 75 turns: 150 stored messages, so there is a newest, a middle and a last page, and a read that grew with the chat would show here.
    await chatOf(id, 75)
    const newest = await readPage(id, `/api/chats/${id}`)
    expect(newest.summarised, 'the newest page: its 25 turns').toHaveLength(25)
    expectOnlyPageTurns(PATH, newest.summarised, newest.body.messages)
    let cursor = newest.body.nextCursor
    let pages = 0
    while (cursor !== null) {
      const { d1, agentCalls, summarised, body } = await readPage(id, `/api/chats/${id}?cursor=${encodeURIComponent(cursor)}`)
      expect(body.messages.length).toBeGreaterThan(0)
      expectOnlyPageTurns(EARLIER, summarised, body.messages)
      expect(d1.n.reads, countGuard(EARLIER, 'D1 reads', FILE)).toBe(1)
      expect(d1.n.inARow, countGuard(EARLIER, 'D1 reads that wait on another', FILE)).toBe(1)
      expect(agentCalls, countGuard(EARLIER, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
      cursor = body.nextCursor
      pages++
    }
    expect(pages, 'every earlier page of a 150-message chat was read').toBe(2)
  })

  it("answers another person's chat 404 from the same one batch, with nothing of it in the answer", async () => {
    const id = 'c-not-yours-counts'
    await chatOf(id, 3)
    people++
    const other = await person(openStores(env), { email: `open-counts-${people}@example.test`, subject: `open-counts-${people}`, role: 'member' })
    const { d1, agentCalls, summarised, status, body } = await readPage(id, `/api/chats/${id}`, other)

    expect(status).toBe(404)
    expect(body).toEqual({ error: { code: 'not_found' } })
    expect(d1.n.reads, countGuard(PATH, 'D1 reads', FILE)).toBe(1)
    expect(agentCalls, countGuard(PATH, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
    expect(summarised, 'nothing of the chat summarised for another person').toEqual([])
  })
})
