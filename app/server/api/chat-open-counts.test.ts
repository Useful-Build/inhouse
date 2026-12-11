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
//  - another person's chat reads more than the one batch that finds it isn't theirs, or calls the BrandAgent again.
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

/** A chat of `turns` turns (a question and an answer each, two stored messages), owned by `owner`. */
async function chatOf(id: string, turns: number): Promise<void> {
  await env.DB.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, 1000, 2000, NULL)').bind(id, owner, 'A chat').run()
  const rows = Array.from({ length: turns }, (_, n) => {
    // Ids of the chat's own (the chat's id in them), as stored rows' ids are unique across chats.
    const turn = `t_${`${id}-${n}`.padStart(22, 'z')}`
    const run = `r_${`${id}-${n}`.padStart(22, 'a')}`
    return [
      env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, ?, 'user', ?, 'q', ?)").bind(`${turn}.u`, id, run, turn, 2 * n, owner, 10_000 + 2 * n),
      env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', 'a', ?, '{}', 'sonnet', ?)")
        .bind(`${turn}.0`, id, run, turn, 2 * n + 1, JSON.stringify({ type: 'text', text: 'a' }), 10_001 + 2 * n),
    ]
  })
  await env.DB.batch(rows.flat())
}

/** Route 24 for `owner`'s chat `id` at `path`, read by `as`, over a D1 and a BrandAgent that count. */
async function readPage(id: string, path: string, as = owner) {
  const d1 = countingD1(env.DB)
  const real = brandAgent(env)
  const agentCalls: string[] = []
  const e = { ...env, BRAND_AGENT: { getByName: () => ({
    chatOpen: (...a: Parameters<typeof real.chatOpen>) => (agentCalls.push('chatOpen'), real.chatOpen(...a)),
  }) } } as unknown as Env
  const { c } = ctx(openStores({ DB: d1.db, FILES: env.FILES, AUDIT_HASH_KEY: env.AUDIT_HASH_KEY }), personPrincipal(as, 'member'), { path, params: { id } })
  const res = await getChat({ ...c, env: e, ctx: {} as ExecutionContext } as HandlerContext)
  return { d1, agentCalls, status: res.status, body: await res.json() as { messages: unknown[]; nextCursor: string | null } }
}

describe('opening a chat', () => {
  it('reads D1 once (one batch) after one BrandAgent call', async () => {
    const id = 'c-open-counts'
    await chatOf(id, 1)
    const { d1, agentCalls, status } = await readPage(id, `/api/chats/${id}`)

    expect(status).toBe(200)
    expect(d1.n.reads, countGuard(PATH, 'D1 reads', FILE)).toBe(1)
    expect(d1.n.inARow, countGuard(PATH, 'D1 reads that wait on another', FILE)).toBe(1)
    expect(agentCalls, countGuard(PATH, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
  })

  it('reads each earlier page with the same one D1 batch and one BrandAgent call, however long the chat', async () => {
    const id = 'c-earlier-counts'
    // 250 turns: 500 stored messages, the speed bench's long chat, so a read that grew with the chat would show here.
    await chatOf(id, 250)
    let cursor = (await readPage(id, `/api/chats/${id}`)).body.nextCursor
    let pages = 0
    while (cursor !== null) {
      const { d1, agentCalls, body } = await readPage(id, `/api/chats/${id}?cursor=${encodeURIComponent(cursor)}`)
      expect(body.messages.length).toBeGreaterThan(0)
      expect(d1.n.reads, countGuard(EARLIER, 'D1 reads', FILE)).toBe(1)
      expect(d1.n.inARow, countGuard(EARLIER, 'D1 reads that wait on another', FILE)).toBe(1)
      expect(agentCalls, countGuard(EARLIER, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
      cursor = body.nextCursor
      pages++
    }
    expect(pages, 'every earlier page of a 500-message chat was read').toBe(9)
  })

  it("answers another person's chat 404 from the same one batch, with nothing of it in the answer", async () => {
    const id = 'c-not-yours-counts'
    await chatOf(id, 3)
    people++
    const other = await person(openStores(env), { email: `open-counts-${people}@example.test`, subject: `open-counts-${people}`, role: 'member' })
    const { d1, agentCalls, status, body } = await readPage(id, `/api/chats/${id}`, other)

    expect(status).toBe(404)
    expect(body).toEqual({ error: { code: 'not_found' } })
    expect(d1.n.reads, countGuard(PATH, 'D1 reads', FILE)).toBe(1)
    expect(agentCalls, countGuard(PATH, 'BrandAgent calls', FILE)).toEqual(['chatOpen'])
  })
})
