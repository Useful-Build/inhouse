// Routes 22 to 28 (p3-design sections 2, 3 and 4.8) through their handlers, on the real migrations and the real
// BrandAgent. Expected values are literals written from the design. Ways they can fail, written down first:
//  1. another person's chat is listed, read or changed, or answers anything but 404, or reaches `requireObject` first;
//     an Admin sees another person's chat (a Member's or another Admin's) or a routine run's chat;
//  2. paging skips or repeats a chat or a message (keyset `(last_at_ms DESC, id DESC)` and `pos DESC`);
//  3. a stale `ifRev` changes anything, or answers without `current`;
//  4. a delete or restore with one id not the caller's changes any chat (all-or-nothing), or 51 ids pass;
//  5. a create isn't idempotent for its owner, or a failed save leaves a row, or a lost reply makes a second one;
//  6. a delete leaves a queued turn waiting or a live one running, or ends them outside the BrandAgent's paths;
//  7. `running` and `runs` don't follow the BrandAgent's live run;
//  8. a send whose D1 read happened before a delete committed is admitted into the deleted chat, or a restored chat
//     still refuses sends;
//  9. a delete answers 200 and the BrandAgent still admits sends (a restore before it named a rev the chat never had
//     deleted, or one equal to the delete's), or a restore that answers 409 has flipped some of its chats;
// 10. a person marks or reads another person's last-opened time, the time goes back, or marking it moves the rev.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ChatPageSchema } from '../../shared/contract/chats.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { chatStore } from '../db/chats.ts'
import { StoreUnavailableError } from '../db/sql.ts'
import { ctx, person, personPrincipal, reset } from '../db/test-support.ts'
import { PRICED_CATALOG } from '../testing/priced-catalog.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { HandlerContext } from '../routes.ts'
import type { Principal } from '../auth/index.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { sendTurnWith } from './runs.ts'
import { createChat, deleteChats, getChat, listChats, openedChat, pinChat, renameChat, restoreChats } from './chats.ts'

const db = env.DB
const stores = openStores(env)
const NOW = 1_800_000_000_000
let u = 0
const uniq = () => `${++u}${Math.random().toString(36).slice(2, 7)}`
const sendPriced = sendTurnWith(PRICED_CATALOG)

let alice: string
let bob: string
let admin: string
let admin2: string
beforeEach(async () => {
  await reset(db)
  alice = await person(stores, { email: `a-${uniq()}@example.test`, subject: `sa-${uniq()}`, role: 'member' })
  bob = await person(stores, { email: `b-${uniq()}@example.test`, subject: `sb-${uniq()}`, role: 'member' })
  admin = await person(stores, { email: `d-${uniq()}@example.test`, subject: `sd-${uniq()}`, role: 'admin' })
  admin2 = await person(stores, { email: `e-${uniq()}@example.test`, subject: `se-${uniq()}`, role: 'admin' })
})

const chat = async (id: string, owner: string, o: { lastAt?: number; deleted?: boolean; title?: string } = {}) =>
  db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, owner, o.title ?? 'A chat', 1_000, o.lastAt ?? 2_000, o.deleted ? 1_500 : null).run()
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const summary = (id: string, o: Partial<{ title: string; customTitle: string | null; pinned: boolean; deleted: boolean; at: number; rev: number; running: boolean; openedAt: number | null }> = {}) => ({
  id, title: o.title ?? o.customTitle ?? 'A chat', customTitle: o.customTitle ?? null, pinned: o.pinned ?? false, deleted: o.deleted ?? false,
  at: instant(o.at ?? 2_000), rev: o.rev ?? 1, running: o.running ?? false, openedAt: o.openedAt == null ? null : instant(o.openedAt),
})
const smoke: Principal = { kind: 'service', name: 'smoke', memberId: 'm_smoke', requestId: 'r-smoke' }
const me = (who: string, role: 'member' | 'admin' = 'member') => personPrincipal(who, role)

const call = async (h: (c: HandlerContext) => Promise<Response>, principal: Principal, init: { method?: string; path: string; body?: unknown; params?: Record<string, string>; nowMs?: number }, s: Stores = stores, e: Env = env) => {
  const { c, objects } = ctx(s, principal, init)
  const res = await h({ ...c, env: e, ctx: {} as ExecutionContext } as HandlerContext)
  return { status: res.status, body: await res.json() as Record<string, unknown>, objects }
}
type ChatMark = { id: string; rev: number }[]
/** The env with some of the BrandAgent's calls replaced (a barrier, a failure); the rest go to the real object. */
type ChatOpen = (chatId: string, scope: { owner: string }, before: number | null, rows: number) => Promise<unknown>
function agentEnv(o: { chatRuns?: (ids: string[]) => Promise<unknown>; chatOpen?: ChatOpen; endChats?: (c: ChatMark) => Promise<void>; restoreChats?: (c: ChatMark) => Promise<void> }): Env {
  const real = brandAgent(env)
  const stub = {
    chatRuns: (ids: string[]) => real.chatRuns(ids), chatOpen: ((...a) => real.chatOpen(...a)) satisfies ChatOpen,
    endChats: (c: ChatMark) => real.endChats(c), restoreChats: (c: ChatMark) => real.restoreChats(c), ...o,
  }
  return { ...env, BRAND_AGENT: { getByName: () => stub } } as unknown as Env
}
const list = (p: Principal, query = '') => call(listChats, p, { path: `/api/chats${query}` })
const get = (p: Principal, id: string, query = '') => call(getChat, p, { path: `/api/chats/${id}${query}`, params: { id } })
const ids = (r: { body: Record<string, unknown> }) => (r.body.items as { id: string }[]).map(c => c.id)

describe('route 22: list (failures 1, 2, 7)', () => {
  it('a member pages their own chats, newest first with ties by id, deleted ones apart; nobody else\'s', async () => {
    const p = `c-${uniq()}`
    await chat(`${p}-a`, alice, { lastAt: 3_000 })
    await chat(`${p}-b`, alice)
    await chat(`${p}-c`, alice)
    await chat(`${p}-d`, alice, { deleted: true })
    await chat(`${p}-e`, bob, { lastAt: 9_000 })
    const one = await list(me(alice), '?limit=2')
    expect(one).toMatchObject({ status: 200, objects: [{ ownerId: alice }] })
    expect(one.body.items).toEqual([summary(`${p}-a`, { at: 3_000 }), summary(`${p}-c`)])
    const two = await list(me(alice), `?limit=2&cursor=${one.body.nextCursor as string}`)
    expect(two.body).toEqual({ items: [summary(`${p}-b`)], nextCursor: null })
    expect(ids(await list(me(alice), '?deleted=true'))).toEqual([`${p}-d`])
    expect(ids(await list(me(alice), '?deleted=false'))).toEqual([`${p}-a`, `${p}-c`, `${p}-b`])
    expect(ids(await list(me(bob)))).toEqual([`${p}-e`])
  })

  it('a pinned chat older than the first page comes with that page, apart from it; a deleted one, another person\'s or one on the page doesn\'t', async () => {
    const p = `c-${uniq()}`
    // More pins than the BrandAgent takes ids in one statement.
    for (let i = 0; i < 102; i++) await chat(`${p}-pin${i}`, alice, { lastAt: 1_000 + i })
    await chat(`${p}-gone`, alice, { lastAt: 1_001, deleted: true })
    await chat(`${p}-bob`, bob, { lastAt: 1_001 })
    await chat(`${p}-top`, alice, { lastAt: 9_000 })
    await db.prepare('UPDATE chats SET pinned = 1').run()
    for (let i = 0; i < 50; i++) await chat(`${p}-new${i}`, alice, { lastAt: 5_000 + i })
    const one = await list(me(alice))
    expect(one.status).toBe(200)
    expect(ids(one)).toHaveLength(50)
    expect(ids(one)[0]).toBe(`${p}-top`)
    const pins = (one.body.pinned as { id: string; pinned: boolean }[])
    expect(pins.every(c => c.pinned)).toBe(true)
    expect(pins.map(c => c.id)).toEqual(Array.from({ length: 102 }, (_, i) => `${p}-pin${101 - i}`))
    // The page after goes on from the page's own last chat, and carries no pins of its own.
    const two = await list(me(alice), `?limit=2&cursor=${one.body.nextCursor as string}`)
    expect(ids(two)).toEqual([`${p}-new0`, `${p}-pin101`])
    expect(two.body).not.toHaveProperty('pinned')
    expect((await list(me(alice), '?deleted=true')).body).not.toHaveProperty('pinned')
  })

  it('an Admin lists only their own chats, never a Member\'s, another Admin\'s or a routine run\'s', async () => {
    const p = `c-${uniq()}`
    // Far ahead of every other test's chats, so the first page is these.
    await chat(`${p}-a`, alice, { lastAt: 8_000_000_000_000_003 })
    await chat(`${p}-d2`, admin2, { lastAt: 8_000_000_000_000_002 })
    await chat(`${p}-sys`, SYSTEM_MEMBER_ID, { lastAt: 8_000_000_000_000_001 })
    await chat(`${p}-d`, admin, { lastAt: 8_000_000_000_000_000 })
    const r = await list(me(admin, 'admin'), '?limit=10')
    expect(r).toMatchObject({ status: 200, objects: [{ ownerId: admin }] })
    expect(ids(r)).toEqual([`${p}-d`])
    expect(ids(await list(me(admin2, 'admin'), '?limit=10'))).toEqual([`${p}-d2`])
    expect(ids(await list(me(alice), '?limit=10'))).toEqual([`${p}-a`])
  })

  it('smoke lists only its own chats', async () => {
    const p = `c-${uniq()}`
    await chat(`${p}-s`, 'm_smoke', { lastAt: 8_100_000_000_000_000 })
    await chat(`${p}-a`, alice, { lastAt: 8_200_000_000_000_000 })
    const r = await list(smoke, '?limit=1')
    expect(r).toMatchObject({ status: 200, objects: [{ ownerId: 'm_smoke' }] })
    expect(ids(r)).toEqual([`${p}-s`])
  })

  it('a bad cursor, a limit out of range, an unknown parameter or deleted=maybe is 400', async () => {
    for (const q of ['?cursor=AAAA', '?limit=0', '?limit=101', '?sort=id', '?deleted=maybe']) {
      expect((await list(me(alice), q)).body, q).toEqual({ error: { code: 'invalid' } })
    }
  })
})

describe('route 24: one chat and its history (failures 1, 2, 7)', () => {
  /** A turn id of the contract's shape (`t_` and 22), one per chat and number. */
  const tid = (chatId: string, k: number) => `t_${`${chatId.replace(/[^A-Za-z0-9]/g, '')}x${k}`.padEnd(22, 'x').slice(-22)}`
  const RUN = `r_${'a'.repeat(22)}`
  const insertMessages = async (chatId: string, count: number) => {
    const rows = []
    for (let pos = 0; pos < count; pos++) {
      const turn = tid(chatId, Math.floor(pos / 2))
      rows.push(pos % 2 === 0
        ? db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, extra_json, at_ms) VALUES (?, ?, ?, ?, ?, 'user', ?, ?, ?, ?)")
          .bind(`${turn}.u`, chatId, RUN, turn, pos, alice, `q${pos}`, pos === 0 ? JSON.stringify({ quote: 'earlier', attachments: [{ fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'a.pdf' }] }) : null, 10_000 + pos)
        : db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', ?, ?, ?, 'sonnet', ?)")
          .bind(`${turn}.0`, chatId, RUN, turn, pos, `a${pos}`, JSON.stringify({ type: 'text', text: `a${pos}` }), JSON.stringify({ trace: turn }), 10_000 + pos))
    }
    await db.batch(rows)
  }

  it('the owner reads pages of 50, newest first, then the rest; stored messages as the contract has them', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    await insertMessages(id, 52)
    const one = await get(me(alice), id)
    expect(one.status).toBe(200)
    expect(one.objects).toEqual([{ ownerId: alice }])
    const page = ChatPageSchema.parse(one.body)
    expect(page.chat).toEqual(summary(id))
    expect(page.runs).toEqual([])
    expect(page.messages.map(m => m.pos)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i))
    const t25 = tid(id, 25)
    expect(one.body.messages).toContainEqual({ id: `${t25}.0`, role: 'agent', part: { type: 'text', text: 'a51' }, trace: t25, model: 'sonnet', turnId: t25, runId: RUN, pos: 51, at: instant(10_051) })
    const two = await get(me(alice), id, `?cursor=${page.nextCursor!}`)
    const t0 = tid(id, 0)
    expect(two.body.nextCursor).toBeNull()
    expect(two.body.messages).toEqual([
      { id: `${t0}.0`, role: 'agent', part: { type: 'text', text: 'a1' }, trace: t0, model: 'sonnet', turnId: t0, runId: RUN, pos: 1, at: instant(10_001) },
      { id: `${t0}.u`, role: 'user', text: 'q0', quote: 'earlier', atts: [{ name: 'a.pdf', meta: '', icon: 'description', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA' }], turnId: t0, runId: RUN, pos: 0, at: instant(10_000) },
    ])
  })

  it('a question asked in a turn stored without its card shows the card once, after the turn\'s last message, on the page that holds it', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    await insertMessages(id, 52)
    const turn = tid(id, 0)
    const questionId = `q_${'Q'.repeat(22)}`
    await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms, req_id)
      VALUES (?, ?, ?, 'tu_q', ?, 'owner', 'Which?', '["Yes","No"]', 'open', 1000, 9000000, 'req')`).bind(questionId, id, turn, alice).run()
    const first = ChatPageSchema.parse((await get(me(alice), id)).body)
    // The turn's last message (pos 1) is on the second page, so the first one holds no card.
    expect(first.messages.some(m => m.role === 'agent' && m.part.type === 'question')).toBe(false)
    const second = ChatPageSchema.parse((await get(me(alice), id, `?cursor=${first.nextCursor!}`)).body)
    expect(second.messages.map(m => [m.id, m.pos])).toEqual([[`${turn}.0`, 1], [`${turn}.q`, 1], [`${turn}.u`, 0]])
    expect(second.messages[1]).toEqual({ id: `${turn}.q`, role: 'agent', part: { type: 'question', questionId }, trace: turn, turnId: turn, runId: RUN, pos: 1, at: instant(10_001), model: 'sonnet' })
    // Once the card is one of the turn's stored messages, nothing is added.
    await db.prepare("UPDATE chat_messages SET part_json = ? WHERE id = ?").bind(JSON.stringify({ type: 'question', questionId }), `${turn}.0`).run()
    const stored = ChatPageSchema.parse((await get(me(alice), id, `?cursor=${first.nextCursor!}`)).body)
    expect(stored.messages.map(m => m.id)).toEqual([`${turn}.0`, `${turn}.u`])
  })

  it('a question asked by a turn with nothing else to show has its card where the turn stands, once, whichever side of a page it is on', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    await insertMessages(id, 8)
    // Turns 1 and 2 only took in an answer: their one row is hidden. Turn 1 asked the next question and saved a file.
    const [t0, asking, t2, t3] = [tid(id, 0), tid(id, 1), tid(id, 2), tid(id, 3)]
    const questionId = `q_${'R'.repeat(22)}`
    await db.batch([
      ...[asking, t2].map(t => db.prepare('DELETE FROM chat_messages WHERE id = ?').bind(`${t}.0`)),
      ...[asking, t2].map(t => db.prepare(`UPDATE chat_messages SET extra_json = '{"source":"question"}' WHERE id = ?`).bind(`${t}.u`)),
      db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms, req_id)
        VALUES (?, ?, ?, 'tu_r', ?, 'owner', 'Which?', '["Yes","No"]', 'open', 1000, 9000000, 'req')`).bind(questionId, id, asking, alice),
      db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms)
        VALUES (?, ?, 'output', 'outputs/r.csv', 'r.csv', 'text/csv', 10, 'h', ?, 'saved', ?, NULL, 1000)`).bind(`f_${'R'.repeat(22)}`, id, `files/${id}`, asking),
    ])
    const card = { id: `${asking}.q`, role: 'agent', part: { type: 'question', questionId }, trace: asking, turnId: asking, runId: RUN, pos: 2, at: instant(10_002) }
    for (const size of [1, 2, 3, 50]) {
      const [seen, files]: [{ id: string }[], string[]] = [[], []]
      let before: number | null = null
      do {
        const page: Awaited<ReturnType<Stores['chats']['page']>> = await stores.chats.page(id, alice, before, size)
        seen.push(...page!.messages)
        if (page!.messages.some(m => m.id === card.id)) files.push(...page!.files.map(f => f.name))
        before = page!.next
      } while (before !== null)
      expect(seen.map(m => m.id), `pages of ${size}`).toEqual([`${t3}.0`, `${t3}.u`, `${asking}.q`, `${t0}.0`, `${t0}.u`])
      expect([seen.find(m => m.id === card.id), files]).toEqual([card, ['r.csv']])
    }
    expect(await stores.chats.page(id, bob, null, 50)).toBeNull()
  })

  it("each page names the files its turns saved, oldest first: a superseded one stays its turn's, a pending one, an attachment or another chat's never shows", async () => {
    const id = `c-${uniq()}`
    const other = `c-${uniq()}`
    await chat(id, alice)
    await chat(other, alice)
    await insertMessages(id, 52)
    const fid = (k: string) => `f_${k.repeat(22)}`
    const row = (f: { id: string; chatId?: string; kind?: 'input' | 'output'; path: string; name: string; type?: string; bytes?: number; state?: 'pending' | 'saved'; turn: string | null; at: number; replaced?: number }) =>
      db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_by, created_at_ms, replaced_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'h', ?, ?, ?, NULL, ?, ?)`)
        .bind(f.id, f.chatId ?? id, f.kind ?? 'output', f.path, f.name, f.type ?? 'text/csv', f.bytes ?? 10, `files/${f.chatId ?? id}/${f.id}`, f.state ?? 'saved', f.turn, f.at, f.replaced ?? null)
    const [t0, t25, t24, t1] = [tid(id, 0), tid(id, 25), tid(id, 24), tid(id, 1)]
    await db.batch([
      // The newest turn saved a page then a sheet; the sheet's path was saved again by the same turn, so its first copy is superseded.
      row({ id: fid('B'), path: 'outputs/board.html', name: 'board.html', type: 'text/html', bytes: 120, turn: t25, at: 5_000 }),
      row({ id: fid('C'), path: 'outputs/week.csv', name: 'week.csv', turn: t25, at: 5_001, replaced: 5_003 }),
      row({ id: fid('D'), path: 'outputs/week.csv', name: 'week.csv', bytes: 12, turn: t25, at: 5_002 }),
      row({ id: fid('E'), path: 'outputs/late.csv', name: 'late.csv', state: 'pending', turn: t25, at: 5_004 }),
      row({ id: fid('F'), path: 'outputs/old.png', name: 'old.png', type: 'image/png', turn: t24, at: 4_000 }),
      // The oldest turns are on the second page only.
      row({ id: fid('G'), path: 'outputs/first.csv', name: 'first.csv', turn: t0, at: 1_000 }),
      // An attachment is stored with no turn today; it names the newest turn here so only its kind keeps it out.
      row({ id: fid('H'), kind: 'input', path: `inputs/${fid('H')}-a.pdf`, name: 'a.pdf', type: 'application/pdf', turn: t25, at: 5_005 }),
      row({ id: fid('J'), chatId: other, path: 'outputs/x.csv', name: 'x.csv', turn: t1, at: 1_100 }),
    ])
    const first = ChatPageSchema.parse((await get(me(alice), id)).body)
    expect(first.files).toEqual([
      { turnId: t24, fileId: fid('F'), name: 'old.png', bytes: 10, contentType: 'image/png' },
      { turnId: t25, fileId: fid('B'), name: 'board.html', bytes: 120, contentType: 'text/html' },
      { turnId: t25, fileId: fid('C'), name: 'week.csv', bytes: 10, contentType: 'text/csv' },
      { turnId: t25, fileId: fid('D'), name: 'week.csv', bytes: 12, contentType: 'text/csv' },
    ])
    const second = ChatPageSchema.parse((await get(me(alice), id, `?cursor=${first.nextCursor!}`)).body)
    expect(second.files).toEqual([{ turnId: t0, fileId: fid('G'), name: 'first.csv', bytes: 10, contentType: 'text/csv' }])
  })

  it('an unknown or bad id is 404 before the object check; a deleted chat still reads', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice, { deleted: true })
    expect(await get(me(alice), 'c-none')).toMatchObject({ status: 404, objects: [] })
    expect(await get(me(alice), 'bad id!')).toMatchObject({ status: 404, objects: [] })
    const own = await get(me(alice), id)
    expect(own).toMatchObject({ status: 200, objects: [{ ownerId: alice }] })
    expect(own.body.chat).toEqual(summary(id, { deleted: true }))
    expect((await get(me(alice), id, '?cursor=AAAA')).status).toBe(400)
  })

  // One door (plan 2.5): an Admin is no exception to "a chat is its owner's".
  it("an Admin gets the same 404 as a Member on a Member's chat, on another Admin's and on a routine run's chat", async () => {
    const p = `c-${uniq()}`
    await chat(`${p}-m`, alice)
    await chat(`${p}-d2`, admin2)
    await chat(`${p}-sys`, SYSTEM_MEMBER_ID)
    for (const id of [`${p}-m`, `${p}-d2`, `${p}-sys`]) {
      const asMember = await get(me(bob), id)
      const asAdmin = await get(me(admin, 'admin'), id)
      expect(asMember, id).toEqual({ status: 404, body: { error: { code: 'not_found' } }, objects: [] })
      expect(asAdmin, id).toEqual(asMember)
    }
    expect(await get(me(admin2, 'admin'), `${p}-d2`)).toMatchObject({ status: 200, objects: [{ ownerId: admin2 }] })
  })

  it('smoke reads its own chat; another member\'s is 404 before the object check', async () => {
    const id = `c-${uniq()}`
    await chat(id, 'm_smoke')
    await chat(`${id}-a`, alice)
    expect(await get(smoke, id)).toMatchObject({ status: 200, objects: [{ ownerId: 'm_smoke' }] })
    expect(await get(smoke, `${id}-a`)).toMatchObject({ status: 404, objects: [] })
  })

  it('reads the runs, then the page in one D1 batch (the order, not the clock)', async () => {
    const id = `c-${uniq()}`
    // Active now: the retention sweep, which the BrandAgent starts in the background, deletes chats as old as the others here.
    await chat(id, alice, { lastAt: Date.now() })
    await insertMessages(id, 2)
    // Each read says when it starts and when it ends, and lets the others that were started meanwhile run before it ends.
    const log: string[] = []
    const watched = <A extends unknown[], R>(name: string, read: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
      log.push(`${name} starts`)
      await new Promise<void>(r => setTimeout(r, 0))
      const out = await read(...a)
      log.push(`${name} ends`)
      return out
    }
    const e = agentEnv({ chatOpen: watched('runs', (...a: Parameters<ChatOpen>) => brandAgent(env).chatOpen(...a)) })
    const s: Stores = { ...stores, chats: { ...stores.chats, page: watched('page', stores.chats.page) } }
    const page = await call(getChat, me(alice), { path: `/api/chats/${id}`, params: { id } }, s, e)
    expect(page.status).toBe(200)
    expect((page.body.messages as unknown[]).length).toBe(2)
    expect(log).toEqual(['runs starts', 'runs ends', 'page starts', 'page ends'])
  })

  /** The BrandAgent's record of `turns` of `chatId` (one run): each with its stored positions, its length and `steps[k]` tool steps. */
  const agentTurns = async (chatId: string, owner: string, turns: { turnId: string; pos: [number, number]; ms: number; steps: number }[]) => {
    const runId = `r_${uniq().replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'r').slice(0, 22)}`
    await runInDurableObject(brandAgent(env), (_i, st) => {
      st.storage.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms, ended_at_ms) VALUES (?, ?, ?, 'ended', 9, 1000, 90000)", runId, chatId, owner)
      turns.forEach((t, ord) => {
        st.storage.sql.exec(`INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text,
          attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, created_at_ms, started_at_ms, ended_at_ms, pos_from, pos_to, d1_flushed)
          VALUES (?, ?, ?, ?, ?, ?, 'h', 'ended', 'next', 'q', '[]', 'm', 'sonnet', 'm', 'medium', 25, 'queued', 1000, 2000, ?, ?, ?, 1)`,
        t.turnId, runId, chatId, owner, ord, `k${t.turnId}`, 2000 + t.ms, t.pos[0], t.pos[1])
        for (let n = 0; n < t.steps; n++) {
          st.storage.sql.exec("INSERT INTO turn_trace (turn_id, n, at_ms, json, outcome) VALUES (?, ?, ?, ?, 'ok')",
            t.turnId, n, 2100 + n, JSON.stringify({ step: `Shopify · orders ${n}`, tool: 'mcp__apps__shopify_orders' }))
        }
      })
    })
  }

  it("each stored answer carries its turn's steps summary, the trace's own count and length; nothing for another person", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    // Five answered turns: a question and an answer each.
    await insertMessages(id, 10)
    await agentTurns(id, alice, [0, 1, 2, 3, 4].map(k => ({ turnId: tid(id, k), pos: [2 * k, 2 * k + 1], ms: (k + 1) * 1000, steps: k + 1 })))
    const page = ChatPageSchema.parse((await get(me(alice), id)).body)
    const answers = page.messages.flatMap(m => (m.role === 'agent' ? [m] : []))
    expect(answers.map(m => [m.trace, m.steps])).toEqual([4, 3, 2, 1, 0].map(k => [tid(id, k), { count: k + 1, durationMs: (k + 1) * 1000 }]))
    // What the row opens to (route 33's trace) says the same: its steps, the root left out, and its length.
    for (const m of answers) {
      const trace = await brandAgent(env).getTrace(m.trace, { owner: alice })
      expect(m.steps, m.trace).toEqual({ count: trace!.steps.filter(x => x.kind !== 'root').length, durationMs: trace!.durationMs })
    }
    // A question stays as it was stored.
    expect(page.messages.filter(m => m.role === 'user').every(m => !('steps' in m))).toBe(true)
    // Another person's chat: the same 404 as before, nothing of the chat or its steps in it.
    for (const p of [me(bob), me(admin, 'admin')]) expect(await get(p, id)).toEqual({ status: 404, body: { error: { code: 'not_found' } }, objects: [] })
  })

  it('a turn past the summaries\' reach, or one the BrandAgent has no record of, has none (the client reads its trace)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    await insertMessages(id, 6)
    // The newest turn holds 100 positions in the BrandAgent (as if most of its rows were hidden): the reach ends there.
    // The oldest turn has no record.
    await agentTurns(id, alice, [{ turnId: tid(id, 1), pos: [2, 3], ms: 500, steps: 1 }, { turnId: tid(id, 2), pos: [4, 103], ms: 700, steps: 2 }])
    const page = ChatPageSchema.parse((await get(me(alice), id)).body)
    const steps = Object.fromEntries(page.messages.flatMap(m => (m.role === 'agent' ? [[m.trace, m.steps ?? null]] : [])))
    expect(steps).toEqual({ [tid(id, 2)]: { count: 2, durationMs: 700 }, [tid(id, 1)]: null, [tid(id, 0)]: null })
  })

  it("a turn whose flush lands between getChat's two reads is still in the page (runs, then history)", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const tag = uniq().replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'q').slice(0, 22)
    const runId = `r_${tag}`
    const turnId = `t_${tag}`
    // An ended run whose one turn's rows aren't in D1 yet (the BrandAgent's state after a failed flush).
    await runInDurableObject(brandAgent(env), (_i, s) => {
      s.storage.sql.exec("INSERT INTO runs (run_id, chat_id, owner_id, state, last_seq, started_at_ms, ended_at_ms) VALUES (?, ?, ?, 'ended', 2, 1000, 2000)", runId, id, alice)
      s.storage.sql.exec(`INSERT INTO turns (turn_id, run_id, chat_id, owner_id, ord, client_key, payload_hash, state, priority, text,
        attachments_json, model, picker_id, side_model, effort, max_turns, answer_position, created_at_ms, d1_flushed)
        VALUES (?, ?, ?, ?, 0, ?, 'h', 'cancelled', 'next', 'q', '[]', 'm', 'sonnet', 'm', 'medium', 25, 'queued', 1000, 0)`, turnId, runId, id, alice, `k${tag}`)
    })
    // The flush lands once, when the second of the two reads starts.
    let asked = false
    const land = async () => {
      await db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, 0, 'user', ?, 'q', 1000)")
        .bind(`${turnId}.u`, id, runId, turnId, alice).run()
      await runInDurableObject(brandAgent(env), (_i, s) => { s.storage.sql.exec('UPDATE turns SET d1_flushed = 1 WHERE turn_id = ?', turnId) })
    }
    const e = agentEnv({ chatOpen: async (...a) => { asked = true; return brandAgent(env).chatOpen(...a) } })
    const s: Stores = { ...stores, chats: { ...stores.chats, page: async (chatId, ownerId, before, size) => {
      if (asked) { await land(); return stores.chats.page(chatId, ownerId, before, size) }
      const read = await stores.chats.page(chatId, ownerId, before, size)
      await land()
      return read
    } } }
    const page = await call(getChat, me(alice), { path: `/api/chats/${id}`, params: { id } }, s, e)
    expect(page.body.runs).toEqual([{ runId, chatId: id, lastSeq: 2, live: false }])
    expect((page.body.messages as { id: string }[]).map(m => m.id)).toEqual([`${turnId}.u`])
  })
})

it('route 24: a task from Slack says where, its thread up or not yet, and stays one while Inhouse is off there or out of its channel', async () => {
  const [inThread, opening, direct, other] = [`c-${uniq()}`, `c-${uniq()}`, `c-${uniq()}`, `c-${uniq()}`]
  await chat(other, alice)
  const at = { actorId: admin, requestId: 'r', nowMs: 1 }
  const set = async (on: boolean, channels: { id: string; name: string }[]) =>
    stores.slack.save({ on: on ? { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' } : null, channels, ifRev: (await stores.slack.setup()).rev }, at)
  const room = { ownerId: alice, channelId: 'C0TEST0001', askedTs: '1.1', shared: true }
  await stores.slack.track({ ...room, chatId: inThread, threadTs: `${uniq()}.1` }, 'A chat', 1)
  await stores.slack.track({ ...room, chatId: opening, threadTs: opening }, 'A chat', 1)
  await stores.slack.track({ ...room, chatId: direct, channelId: 'D0TEST0001', threadTs: `${uniq()}.1`, shared: false }, 'A chat', 1)
  const where = () => Promise.all([inThread, opening, direct, other].map(async id => (await get(me(alice), id)).body.slack))
  const place = (channel: string) => `https://slack.com/app_redirect?team=T0TEST0001&channel=${channel}`
  await set(true, [{ id: 'C0TEST0001', name: 'ops' }])
  expect(await where()).toEqual([place('C0TEST0001'), place('C0TEST0001'), place('D0TEST0001'), undefined])
  await set(true, [])
  expect(await where()).toEqual([null, null, place('D0TEST0001'), undefined])
  await set(false, [])
  expect(await where()).toEqual([null, null, null, undefined])
})

describe('route 23: create (failure 5)', () => {
  const create = (p: Principal, body: unknown, s: Stores = stores) => call(createChat, p, { method: 'POST', path: '/api/chats', body }, s)

  it('saves the chat for its owner, answers the same chat again, and another person\'s id is 404', async () => {
    const id = `c-${uniq()}`
    const first = await create(me(alice), { id, title: 'Plan' })
    expect(first).toMatchObject({ status: 200, objects: [{ ownerId: alice }] })
    expect(first.body).toEqual(summary(id, { title: 'Plan', at: NOW, openedAt: NOW }))
    expect((await create(me(alice), { id, title: 'Other' })).body).toEqual(summary(id, { title: 'Plan', at: NOW, openedAt: NOW }))
    expect(await create(me(bob), { id, title: 'Mine' })).toMatchObject({ status: 404, objects: [] })
    expect(await db.prepare('SELECT owner_id, title, created_at_ms, last_at_ms, rev FROM chats WHERE id = ?').bind(id).all().then(r => r.results))
      .toEqual([{ owner_id: alice, title: 'Plan', created_at_ms: NOW, last_at_ms: NOW, rev: 1 }])
    // Its maker is in it as it's made: opened then, so it isn't marked not read before its first answer.
    expect((await create(me(alice), {})).status).toBe(400)
    expect((await create(me(alice), { id: 'bad id!', title: 'x' })).status).toBe(400)
    expect((await create(smoke, { id: `${id}-s`, title: 'Smoke' })).objects).toEqual([{ ownerId: 'm_smoke' }])
  })

  it('a failed save throws the storage error and leaves no row; a lost reply\'s retry answers the one saved chat', async () => {
    const id = `c-${uniq()}`
    const broken = { ...stores, chats: chatStore({ db: { prepare: (q: string) => db.prepare(q.replace('INSERT INTO chats', 'INSERT INTO chats_missing')), batch: (s: D1PreparedStatement[]) => db.batch(s) } as unknown as D1Database }) }
    await expect(create(me(alice), { id, title: 'Plan' }, broken)).rejects.toBeInstanceOf(StoreUnavailableError)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chats WHERE id = ?').bind(id).first('n')).toBe(0)
    let lost = true
    const lossy = { ...stores, chats: chatStore({ db: { prepare: (q: string) => db.prepare(q), batch: async (s: D1PreparedStatement[]) => { const r = await db.batch(s); if (lost) { lost = false; throw new Error('Network connection lost.') } return r } } as unknown as D1Database }) }
    await expect(create(me(alice), { id, title: 'Plan' }, lossy)).rejects.toBeInstanceOf(StoreUnavailableError)
    expect((await create(me(alice), { id, title: 'Plan' }, lossy)).body).toEqual(summary(id, { title: 'Plan', at: NOW, openedAt: NOW }))
    expect(await db.prepare('SELECT COUNT(*) AS n FROM chats WHERE id = ?').bind(id).first('n')).toBe(1)
  })
})

describe('routes 25 and 26: rename and pin with ifRev (failures 1 and 3)', () => {
  const rename = (p: Principal, id: string, body: unknown) => call(renameChat, p, { method: 'PUT', path: `/api/chats/${id}/title`, params: { id }, body })
  const pin = (p: Principal, id: string, body: unknown) => call(pinChat, p, { method: 'PUT', path: `/api/chats/${id}/pin`, params: { id }, body })

  it('rename and back, pin and unpin, each moving rev; a stale ifRev is 409 with the chat as it is', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect(await rename(me(alice), id, { title: 'New', ifRev: 1 })).toMatchObject({ status: 200, body: summary(id, { customTitle: 'New', rev: 2 }), objects: [{ ownerId: alice }] })
    expect((await rename(me(alice), id, { title: null, ifRev: 2 })).body).toEqual(summary(id, { rev: 3 }))
    expect((await pin(me(alice), id, { pinned: true, ifRev: 3 })).body).toEqual(summary(id, { pinned: true, rev: 4 }))
    expect(await rename(me(alice), id, { title: 'Stale', ifRev: 3 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: summary(id, { pinned: true, rev: 4 }) } } })
    expect(await pin(me(alice), id, { pinned: false, ifRev: 1 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: summary(id, { pinned: true, rev: 4 }) } } })
    expect((await pin(me(alice), id, { pinned: false, ifRev: 4 })).body).toEqual(summary(id, { rev: 5 }))
  })

  it('another member, an Admin or no chat is 404 before the object check and changes nothing; a bad body is 400', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    for (const p of [me(bob), me(admin, 'admin')]) {
      expect(await rename(p, id, { title: 'Mine', ifRev: 1 })).toMatchObject({ status: 404, objects: [] })
      expect(await pin(p, id, { pinned: true, ifRev: 1 })).toMatchObject({ status: 404, objects: [] })
    }
    expect((await rename(me(alice), 'c-none', { title: 'x', ifRev: 1 })).status).toBe(404)
    expect((await rename(me(alice), id, { title: '', ifRev: 1 })).status).toBe(400)
    expect((await pin(me(alice), id, { pinned: 'yes', ifRev: 1 })).status).toBe(400)
    expect(await db.prepare('SELECT custom_title, pinned, rev FROM chats WHERE id = ?').bind(id).first()).toEqual({ custom_title: null, pinned: 0, rev: 1 })
  })
})

describe('route 177: the owner opened their chat (failure 10)', () => {
  const opened = (p: Principal, id: string, nowMs = NOW) => call(openedChat, p, { method: 'POST', path: `/api/chats/${id}/opened`, params: { id }, nowMs })

  it('saves when its owner opened it, answered on the list and the chat, without moving the rev; never back in time', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice, { lastAt: 8_300_000_000_000_000 })
    // Never opened (a chat the server made): the list says so.
    expect((await list(me(alice), '?limit=1')).body.items).toEqual([summary(id, { at: 8_300_000_000_000_000 })])
    expect(await opened(me(alice), id)).toMatchObject({ status: 200, body: summary(id, { at: 8_300_000_000_000_000, openedAt: NOW }), objects: [{ ownerId: alice }] })
    expect((await list(me(alice), '?limit=1')).body.items).toEqual([summary(id, { at: 8_300_000_000_000_000, openedAt: NOW })])
    const page = await call(getChat, me(alice), { path: `/api/chats/${id}`, params: { id } })
    expect(page.body.chat).toEqual(summary(id, { at: 8_300_000_000_000_000, openedAt: NOW }))
    // Another tab's write that was sent earlier and lands later keeps the later time.
    expect((await opened(me(alice), id, NOW - 5_000)).body).toEqual(summary(id, { at: 8_300_000_000_000_000, openedAt: NOW }))
    expect((await opened(me(alice), id, NOW + 5_000)).body).toEqual(summary(id, { at: 8_300_000_000_000_000, openedAt: NOW + 5_000 }))
    // The rev the person read still applies to a rename.
    const rename = await call(renameChat, me(alice), { method: 'PUT', path: `/api/chats/${id}/title`, params: { id }, body: { title: 'Read', ifRev: 1 } })
    expect(rename.body).toEqual(summary(id, { at: 8_300_000_000_000_000, customTitle: 'Read', rev: 2, openedAt: NOW + 5_000 }))
  })

  it('a deleted chat of the owner\'s can be marked (the trash opens it)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice, { deleted: true })
    expect(await opened(me(alice), id)).toMatchObject({ status: 200, body: summary(id, { deleted: true, openedAt: NOW }) })
  })

  it("another member, an Admin, smoke or no chat is 404 before the object check and marks nothing; they can't read it either", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const theirs = `c-${uniq()}`
    await chat(theirs, admin)
    for (const p of [me(bob), me(admin2, 'admin'), smoke]) expect(await opened(p, id)).toMatchObject({ status: 404, body: { error: { code: 'not_found' } }, objects: [] })
    expect(await opened(me(alice), theirs)).toMatchObject({ status: 404, objects: [] })
    expect(await opened(me(alice), 'c-none')).toMatchObject({ status: 404, objects: [] })
    expect(await opened(me(alice), 'bad id!')).toMatchObject({ status: 404, objects: [] })
    for (const c of [id, theirs]) expect(await db.prepare('SELECT opened_at_ms, rev FROM chats WHERE id = ?').bind(c).first()).toEqual({ opened_at_ms: null, rev: 1 })
    // Another person reads nothing of it: not on their list, and the chat itself is 404.
    expect(ids(await list(me(bob), '?limit=100'))).not.toContain(id)
    expect((await call(getChat, me(bob), { path: `/api/chats/${id}`, params: { id } })).status).toBe(404)
  })
})

// One door: Admins are equal and none reads or changes another's chat. A second Admin's writes on the first's chat
// (a live one and a deleted one) are refused exactly as a Member's would be.
describe("routes 23, 25 to 28: an Admin on another Admin's chat (failure 1)", () => {
  it('is 404 before the object check and changes nothing; the owner still can', async () => {
    const id = `c-${uniq()}`
    const gone = `c-${uniq()}`
    await chat(id, admin2)
    await chat(gone, admin2, { deleted: true })
    const rows = () => db.prepare('SELECT * FROM chats WHERE id IN (?, ?) ORDER BY id').bind(id, gone).all().then(r => r.results)
    const before = await rows()
    const p = me(admin, 'admin')
    const refused = { status: 404, body: { error: { code: 'not_found' } }, objects: [] }
    expect(await call(createChat, p, { method: 'POST', path: '/api/chats', body: { id, title: 'Mine' } })).toEqual(refused)
    expect(await call(renameChat, p, { method: 'PUT', path: `/api/chats/${id}/title`, params: { id }, body: { title: 'Mine', ifRev: 1 } })).toEqual(refused)
    expect(await call(pinChat, p, { method: 'PUT', path: `/api/chats/${id}/pin`, params: { id }, body: { pinned: true, ifRev: 1 } })).toEqual(refused)
    expect(await call(deleteChats, p, { method: 'POST', path: '/api/chats/delete', body: { ids: [id] } })).toEqual(refused)
    expect(await call(restoreChats, p, { method: 'POST', path: '/api/chats/restore', body: { ids: [gone] } })).toEqual(refused)
    expect(await rows()).toEqual(before)
    const owner = me(admin2, 'admin')
    expect(await call(renameChat, owner, { method: 'PUT', path: `/api/chats/${id}/title`, params: { id }, body: { title: 'Theirs', ifRev: 1 } })).toMatchObject({ status: 200, objects: [{ ownerId: admin2 }] })
    expect(await call(restoreChats, owner, { method: 'POST', path: '/api/chats/restore', body: { ids: [gone] } })).toMatchObject({ status: 200, objects: [{ ownerId: admin2 }] })
  })
})

describe('routes 27 and 28: delete and restore, all or nothing (failures 4 and 6)', () => {
  const del = (p: Principal, body: unknown) => call(deleteChats, p, { method: 'POST', path: '/api/chats/delete', body })
  const restore = (p: Principal, body: unknown) => call(restoreChats, p, { method: 'POST', path: '/api/chats/restore', body })
  const deletedCount = async (chatIds: string[]) =>
    db.prepare(`SELECT COUNT(*) AS n FROM chats WHERE deleted_at_ms IS NOT NULL AND id IN (${chatIds.map(() => '?').join(', ')})`).bind(...chatIds).first('n')

  it('50 of the caller\'s chats delete and restore together; one of someone else\'s among them changes nothing', async () => {
    const p = `c-${uniq()}`
    const mine = Array.from({ length: 50 }, (_, i) => `${p}-${i}`)
    for (const id of mine) await chat(id, alice)
    await chat(`${p}-bob`, bob)
    const mixed = [...mine.slice(0, 49), `${p}-bob`]
    expect(await del(me(alice), { ids: mixed })).toMatchObject({ status: 404, objects: [] })
    expect(await del(me(alice), { ids: [...mine.slice(0, 49), `${p}-none`] })).toMatchObject({ status: 404, objects: [] })
    expect(await deletedCount([...mine, `${p}-bob`])).toBe(0)
    expect((await del(me(alice), { ids: [...mine, `${p}-50`] })).status).toBe(400)
    const done = await del(me(alice), { ids: mine })
    expect(done).toMatchObject({ status: 200, objects: [{ ownerId: alice }] })
    expect(done.body.items).toEqual(mine.map(id => summary(id, { deleted: true, rev: 2 })))
    expect(await deletedCount(mine)).toBe(50)
    expect(await restore(me(alice), { ids: [mine[0], `${p}-bob`] })).toMatchObject({ status: 404, objects: [] })
    expect(await deletedCount(mine)).toBe(50)
    expect(await restore(me(admin, 'admin'), { ids: [mine[0]] })).toMatchObject({ status: 404, objects: [] })
    const back = await restore(me(alice), { ids: mine })
    expect(back.body.items).toEqual(mine.map(id => summary(id, { rev: 3 })))
    expect(await deletedCount(mine)).toBe(0)
    // A repeat changes nothing (no rev moves).
    expect(((await restore(me(alice), { ids: [mine[0]] })).body.items as unknown[])).toEqual([summary(mine[0], { rev: 3 })])
  })

  it('a delete stops the chat\'s running turn and cancels its queued one in the BrandAgent; getChat follows the live run', async () => {
    await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 's:cap', ?, 1, ?, ?, 'r')").bind(JSON.stringify('$320'), NOW, admin).run()
    const id = `c-${uniq()}`
    await chat(id, alice)
    const send = (key: string) => call(sendPriced, me(alice), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: key, text: 'hi', model: 'sonnet' } })
    const first = await send(`key${uniq()}`)
    const second = await send(`key${uniq()}`)
    expect(second.body.position).toBe('queued')
    const page = await get(me(alice), id)
    expect(page.body.runs).toEqual([expect.objectContaining({ runId: first.body.runId, chatId: id, live: true })])
    expect((page.body.chat as { running: boolean }).running).toBe(true)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    const rows = await runInDurableObject(brandAgent(env), (_i, s) => s.storage.sql.exec(
      'SELECT turn_id, state, outcome, cancel_why, fenced FROM turns WHERE chat_id = ? ORDER BY ord', id).toArray().map(r => ({ ...r })))
    expect(rows).toEqual([
      expect.objectContaining({ turn_id: first.body.turnId, cancel_why: 'deleted' }),
      { turn_id: second.body.turnId, state: 'cancelled', outcome: null, cancel_why: 'deleted', fenced: 0 },
    ])
    expect(['ending', 'cancelled']).toContain(rows[0].state)
  })

  it('a send that read the chat before the delete committed is refused 404 by the BrandAgent; after a restore it is admitted (failure 8)', async () => {
    await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 's:cap', ?, 1, ?, ?, 'r')").bind(JSON.stringify('$320'), NOW, admin).run()
    const id = `c-${uniq()}`
    await chat(id, alice)
    // The barrier: route 29's owner read returns (the chat not deleted), then waits until the delete is done.
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    let read!: () => void
    const readDone = new Promise<void>(r => { read = r })
    const slow: Stores = { ...stores, chats: { ...stores.chats, ownerOf: async chatId => { const o = await stores.chats.ownerOf(chatId); read(); await held; return o } } }
    const key = `key${uniq()}`
    const body = { clientTurnKey: key, text: 'hi', model: 'sonnet' }
    const late = call(sendPriced, me(alice), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body }, slow)
    await readDone
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    release()
    expect(await late).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } })
    const turns = () => runInDurableObject(brandAgent(env), (_i, s) => s.storage.sql.exec('SELECT COUNT(*) AS n FROM turns WHERE chat_id = ?', id).one().n)
    expect(await turns()).toBe(0)
    expect((await restore(me(alice), { ids: [id] })).status).toBe(200)
    const again = await call(sendPriced, me(alice), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body })
    expect(again).toMatchObject({ status: 200, body: { position: 'starting' } })
    expect(await turns()).toBe(1)
  })

  it("a delete whose BrandAgent call stalls past a restore doesn't undo the restore: sends are admitted", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    let stalled!: () => void
    const reached = new Promise<void>(r => { stalled = r })
    let go!: () => void
    const gate = new Promise<void>(r => { go = r })
    const slow = agentEnv({ endChats: async c => { stalled(); await gate; await brandAgent(env).endChats(c) } })
    const deleting = call(deleteChats, me(alice), { method: 'POST', path: '/api/chats/delete', body: { ids: [id] } }, stores, slow)
    await reached
    expect((await restore(me(alice), { ids: [id] })).status).toBe(200)
    go()
    expect((await deleting).status).toBe(200)
    const sent = await call(sendPriced, me(alice), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: `key${uniq()}`, text: 'hi', model: 'sonnet' } })
    expect(sent.status).toBe(200)
  })

  it('a restore whose BrandAgent call fails leaves the chat deleted in D1 (the restore can be retried)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    const failing = agentEnv({ restoreChats: async () => { throw new Error('BrandAgent unreachable') } })
    await expect(call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: [id] } }, stores, failing)).rejects.toThrow('BrandAgent unreachable')
    expect(await deletedCount([id])).toBe(1)
    expect((await restore(me(alice), { ids: [id] })).body.items).toEqual([summary(id, { rev: 3 })])
  })

  it('a delete whose BrandAgent call fails answers an error; its retry ends with sends refused', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const failing = agentEnv({ endChats: async () => { throw new Error('BrandAgent unreachable') } })
    await expect(call(deleteChats, me(alice), { method: 'POST', path: '/api/chats/delete', body: { ids: [id] } }, stores, failing)).rejects.toThrow('BrandAgent unreachable')
    expect(await deletedCount([id])).toBe(1)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    // Straight to the BrandAgent (route 29 would refuse from D1 first): the chat is refused there too.
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  /** A send straight to the BrandAgent (route 29 would refuse from D1 first): what the object itself says. */
  const agentSend = (id: string) => brandAgent(env).submitTurn({
    chatId: id, by: { kind: 'person', memberId: alice }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5',
    maxTurns: 25, webFetchDomains: null, input: { clientTurnKey: `key${uniq()}`, text: 'hi', priority: 'next', model: 'sonnet', attachments: [] },
  })
  /** Stores whose first D1 batch fails. */
  const failsOnce = (): Stores => {
    let failOnce = true
    return { ...stores, chats: chatStore({ db: { prepare: (q: string) => db.prepare(q), batch: async (b: D1PreparedStatement[]) => {
      if (failOnce) { failOnce = false; throw new Error('D1_ERROR: scripted failure') }
      return db.batch(b)
    } } as unknown as D1Database }) }
  }
  /** Stores whose `statesOf` runs `between` after its read, before the handler goes on (a request landing in the gap). */
  const readThen = (between: () => Promise<void>): Stores => ({ ...stores, chats: { ...stores.chats, statesOf: async ids => { const r = await stores.chats.statesOf(ids); await between(); return r } } })

  it("a restore landing between a delete's D1 write and its BrandAgent call wins: D1 and the BrandAgent agree, sends are admitted", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    let fired = false
    const gap: Stores = { ...stores, chats: chatStore({ db: { prepare: (q: string) => db.prepare(q), batch: async (b: D1PreparedStatement[]) => {
      const r = await db.batch(b)
      if (!fired) { fired = true; expect((await restore(me(alice), { ids: [id] })).status).toBe(200) }
      return r
    } } as unknown as D1Database }) }
    const done = await call(deleteChats, me(alice), { method: 'POST', path: '/api/chats/delete', body: { ids: [id] } }, gap)
    // The delete answers the chat as its own write left it.
    expect(done.body.items).toEqual([summary(id, { deleted: true, rev: 2 })])
    expect(await deletedCount([id])).toBe(0)
    expect(await agentSend(id)).toMatchObject({ position: expect.any(String) })
  })

  it('a restore that read the chat live does nothing, so a delete landing after its read stays', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const late = readThen(async () => { expect((await del(me(alice), { ids: [id] })).status).toBe(200) })
    expect((await call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: [id] } }, late)).status).toBe(200)
    expect(await deletedCount([id])).toBe(1)
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  it('a restore whose read went stale (another restore, then a delete) answers 409 and flips nothing', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    const late = readThen(async () => {
      expect((await restore(me(alice), { ids: [id] })).status).toBe(200)
      expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    })
    const r = await call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: [id] } }, late)
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    expect(await deletedCount([id])).toBe(1)
    expect(await db.prepare('SELECT rev FROM chats WHERE id = ?').bind(id).first('rev')).toBe(4)
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  it("a restore whose BrandAgent call landed but whose D1 write failed heals on retry (the BrandAgent takes the same rev again)", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    await expect(call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: [id] } }, failsOnce())).rejects.toBeInstanceOf(StoreUnavailableError)
    expect(await deletedCount([id])).toBe(1)
    expect((await restore(me(alice), { ids: [id] })).body.items).toEqual([summary(id, { rev: 3 })])
    expect(await agentSend(id)).toMatchObject({ position: expect.any(String) })
  })

  const rename = (id: string, ifRev: number) => call(renameChat, me(alice), { method: 'PUT', path: `/api/chats/${id}/title`, params: { id }, body: { title: 'New', ifRev } })
  /** A restore whose BrandAgent call lands in the real object, then `between` runs before the handler's D1 write. */
  const restoreWithGap = (chatIds: string[], between: () => Promise<void>) => call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: chatIds } },
    stores, agentEnv({ restoreChats: async c => { await brandAgent(env).restoreChats(c); await between() } }))

  it("a rename between a restore's BrandAgent call and its D1 write: 409, and a delete after it still reaches the BrandAgent (escalation, 1)", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    const r = await restoreWithGap([id], async () => { expect((await rename(id, 2)).status).toBe(200) })
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    expect(await deletedCount([id])).toBe(1)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  it("a delete between a restore's BrandAgent call and its D1 write wins: the restore is 409 and both have the chat deleted (escalation, 1)", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    const r = await restoreWithGap([id], async () => {
      // A repeated delete moves the rev, so the restore's write (on the rev it read) no longer applies.
      expect((await del(me(alice), { ids: [id] })).body.items).toEqual([summary(id, { deleted: true, rev: 3 })])
    })
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    expect(await deletedCount([id])).toBe(1)
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  it('a restore whose BrandAgent call landed but whose D1 write failed, then a delete instead of a retry: the delete reaches the BrandAgent (escalation, 2)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await del(me(alice), { ids: [id] })).status).toBe(200)
    await expect(call(restoreChats, me(alice), { method: 'POST', path: '/api/chats/restore', body: { ids: [id] } }, failsOnce())).rejects.toBeInstanceOf(StoreUnavailableError)
    // Five seconds later. The rev moves; the deletion time stays the first delete's.
    const again = await call(deleteChats, me(alice), { method: 'POST', path: '/api/chats/delete', body: { ids: [id] }, nowMs: NOW + 5_000 })
    expect(again.body.items).toEqual([summary(id, { deleted: true, rev: 3 })])
    expect(await db.prepare('SELECT deleted_at_ms FROM chats WHERE id = ?').bind(id).first('deleted_at_ms')).toBe(NOW)
    expect(await agentSend(id)).toEqual({ refused: { code: 'not_found' } })
  })

  it('a restore of two chats, one changed in between, flips neither (409, all or nothing); its retry restores both (escalation, 3)', async () => {
    const a = `c-${uniq()}`
    const b = `${a}-b`
    await chat(a, alice)
    await chat(b, alice)
    expect((await del(me(alice), { ids: [a, b] })).status).toBe(200)
    const r = await restoreWithGap([a, b], async () => { expect((await rename(b, 2)).status).toBe(200) })
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'conflict' } } })
    expect((await db.prepare('SELECT id, rev, deleted_at_ms IS NOT NULL AS deleted FROM chats WHERE id IN (?, ?) ORDER BY id').bind(a, b).all()).results)
      .toEqual([{ id: a, rev: 2, deleted: 1 }, { id: b, rev: 3, deleted: 1 }])
    expect((await restore(me(alice), { ids: [a, b] })).body.items).toEqual([summary(a, { rev: 3 }), summary(b, { customTitle: 'New', rev: 4 })])
    expect(await agentSend(a)).toMatchObject({ position: expect.any(String) })
    expect(await agentSend(b)).toMatchObject({ position: expect.any(String) })
  })
})
