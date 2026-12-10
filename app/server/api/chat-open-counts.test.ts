// Count guard: what opening a chat costs the Worker (route 24, a chat's newest page), over a D1 and a BrandAgent that
// count. No clock. It pins the D1 reads, the BrandAgent calls, and the reads in a row (the chat and the runs together,
// then the history, then the files beside the question cards). The order of those reads is also pinned, by what each
// waits for, in chats.test.ts ("reads the chat beside the runs, ...").
// Ways it can go wrong, written first:
//  - opening a chat reads D1 or calls the BrandAgent one more time;
//  - two reads that ran together (the chat and the runs; the files and the cards) now wait on each other, or the history
//    is read before the runs again, so the open is slower by a round trip each.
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

let owner: string
beforeEach(async () => {
  await reset(env.DB)
  owner = await person(openStores(env), { email: 'open-counts@example.test', subject: 'open-counts', role: 'member' })
})

describe('opening a chat', () => {
  it('reads D1 4 times in 3 steps in a row and calls the BrandAgent once', async () => {
    const id = 'c-open-counts'
    await env.DB.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, 1000, 2000, NULL)').bind(id, owner, 'A chat').run()
    const turn = `t_${'z'.repeat(22)}`
    await env.DB.batch([0, 1].map(pos => pos === 0
      ? env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, 0, 'user', ?, 'q', 10000)").bind(`${turn}.u`, id, `r_${'a'.repeat(22)}`, turn, owner)
      : env.DB.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, 1, 'agent', 'a', ?, '{}', 'sonnet', 10001)")
        .bind(`${turn}.0`, id, `r_${'a'.repeat(22)}`, turn, JSON.stringify({ type: 'text', text: 'a' }))))

    const d1 = countingD1(env.DB)
    const real = brandAgent(env)
    const agentCalls: string[] = []
    const e = { ...env, BRAND_AGENT: { getByName: () => ({ chatRuns: (ids: string[]) => (agentCalls.push('chatRuns'), real.chatRuns(ids)) }) } } as unknown as Env
    const { c } = ctx(openStores({ DB: d1.db, FILES: env.FILES, AUDIT_HASH_KEY: env.AUDIT_HASH_KEY }), personPrincipal(owner, 'member'), { path: `/api/chats/${id}`, params: { id } })
    const res = await getChat({ ...c, env: e, ctx: {} as ExecutionContext } as HandlerContext)
    expect(res.status).toBe(200)

    expect(d1.n.reads, countGuard(PATH, 'D1 reads', FILE)).toBe(4)
    expect(d1.n.inARow, countGuard(PATH, 'D1 reads that wait on another', FILE)).toBe(3)
    expect(agentCalls, countGuard(PATH, 'BrandAgent calls', FILE)).toEqual(['chatRuns'])
  })
})
