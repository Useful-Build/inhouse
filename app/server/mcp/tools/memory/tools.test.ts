// The memory tools' rules (p3-design section 10), through the MCP server as the run's person. Ways they can fail,
// written down first:
//  1. a person fact doesn't count at once, or a brand fact does before an admin's OK;
//  2. `memory_update` of a brand fact keeps it active (a change skipping approval), or changes another's person fact;
//  3. `memory_forget` forgets a team fact or another member's fact;
//  4. a write applies over a change made between its read and its write (a barrier at that await), or a save whose
//     answer was lost, sent again, saves twice;
//  5. `memory_list` pages skip or repeat a fact;
//  6. a team proposal reaches the chat without its card, with other words or another revision than an admin would decide,
//     or a person's own fact gets one; a card that can't be sent fails the save.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import type { ProposedRule } from '../../../../shared/contract/chat.ts'
import { handleMcp } from '../../server/index.ts'
import { withBarrier } from '../../../db/test-support.ts'
import { memoryStore } from './store.ts'
import { dataOf } from '../../server/test-support.ts'

const db = env.DB
const A = 'm_tools_a'
const B = 'm_tools_b'
const ADMIN = 'm_tools_admin'
let id = 0
async function call(who: string, name: string, args: Record<string, unknown>, database: D1Database = db) {
  const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) }),
    { memberId: who, chatId: 'c_tools', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' }, { db: database, now: () => 1_800_000_000_000 })
  const body = (await res.json()) as { result: { structuredContent: Record<string, unknown>; content: { text: string }[]; isError?: true } }
  return body.result
}
const status = (memoryId: string) => db.prepare('SELECT status, text, rev FROM memories WHERE id = ?').bind(memoryId).first<{ status: string; text: string; rev: number }>()
const saved = async (who: string, scope: string, text: string) => ((await call(who, 'memory_save', { scope, text })).structuredContent.fact as { memory_id: string }).memory_id
const search = async (who: string, query: string) => ((await call(who, 'memory_search', { query })).structuredContent.facts as { text: string }[]).map(f => f.text)


beforeAll(async () => {
  await db.batch([
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Ann', 1)").bind(A),
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Ben', 1)").bind(B),
    db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Ada', 1)").bind(ADMIN),
  ])
})

describe('saving (failure 1)', () => {
  it('a person fact counts at once for its owner only; a brand fact waits and nobody finds it', async () => {
    const mine = await saved(A, 'person', 'Ann likes order tables sorted by date')
    expect(await status(mine)).toMatchObject({ status: 'active' })
    expect(await search(A, 'sorted')).toEqual(['Ann likes order tables sorted by date'])
    expect(await search(B, 'sorted')).toEqual([])
    const team = await saved(A, 'brand', 'We restock on Fridays')
    expect(await status(team)).toMatchObject({ status: 'waiting' })
    expect(await search(A, 'restock')).toEqual([])
  })
  it('the same save sent again (its answer lost) finds the first and saves nothing new', async () => {
    const first = await call(A, 'memory_save', { scope: 'person', text: 'Ann wants totals in bold' })
    const again = await call(A, 'memory_save', { scope: 'person', text: 'Ann wants totals in bold' })
    expect(again.structuredContent).toMatchObject({ already_saved: true, fact: { memory_id: (first.structuredContent.fact as { memory_id: string }).memory_id } })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM memories WHERE text = 'Ann wants totals in bold'").first<number>('n')).toBe(1)
  })
})

describe('updating and forgetting (failures 2 and 3)', () => {
  it('a person fact changes in place; another member\'s is not found', async () => {
    const mine = await saved(A, 'person', 'Ann prefers short replies')
    expect((await call(A, 'memory_update', { memory_id: mine, text: 'Ann prefers very short replies' })).isError).toBeUndefined()
    expect(await status(mine)).toEqual({ status: 'active', text: 'Ann prefers very short replies', rev: 2 })
    expect(dataOf((await call(B, 'memory_update', { memory_id: mine, text: 'Changed by Ben' })))).toEqual({ error: 'not_found' })
    expect(await status(mine)).toMatchObject({ text: 'Ann prefers very short replies' })
  })
  it('forget takes only the member\'s own person fact; refusal wording depends on role', async () => {
    const team = await saved(A, 'brand', 'Returns within thirty days')
    await db.prepare("UPDATE memories SET status = 'active' WHERE id = ?").bind(team).run()
    const memberRef = await call(A, 'memory_forget', { memory_id: team })
    expect(memberRef.isError).toBeUndefined()
    expect(memberRef.content[0].text).toBe(`Proposed to the admins (memory_id: ${team}). The fact still counts until one agrees. Tell the person so in a few words. An admin approves it in [Plugins > Memory](#/memory).`)
    expect(await status(team)).toMatchObject({ status: 'active', rev: 2 })
    // An admin's turn leaves the member's request as it is.
    const adminRef = await call(ADMIN, 'memory_forget', { memory_id: team })
    expect(dataOf(adminRef)).toEqual({ error: 'waiting_for_admin' })
    expect(await status(team)).toMatchObject({ status: 'active', rev: 2 })
    const bens = await saved(B, 'person', 'Ben likes dark mode')
    expect(dataOf((await call(A, 'memory_forget', { memory_id: bens })))).toEqual({ error: 'not_found' })
    expect(await status(bens)).toMatchObject({ status: 'active' })
    expect(dataOf((await call(B, 'memory_forget', { memory_id: bens })))).toEqual({ memory_id: bens, forgotten: true })
    expect(await status(bens)).toMatchObject({ status: 'forgotten', rev: 2 })
    expect(dataOf((await call(B, 'memory_forget', { memory_id: bens })))).toEqual({ error: 'not_found' })
  })
})

describe('a change between the read and the write (failure 4)', () => {
  it('update and forget refuse with conflict and leave the other change standing', async () => {
    const mine = await saved(A, 'person', 'Ann orders on Mondays')
    const meddle = () => db.prepare("UPDATE memories SET text = 'Ann orders on Tuesdays', rev = rev + 1 WHERE id = ?").bind(mine).run()
    const up = await call(A, 'memory_update', { memory_id: mine, text: 'Ann orders on Wednesdays' }, withBarrier(db, /^\s*UPDATE memories SET text/, meddle))
    expect(dataOf(up)).toEqual({ error: 'conflict' })
    expect(await status(mine)).toEqual({ status: 'active', text: 'Ann orders on Tuesdays', rev: 2 })
    const forget = await call(A, 'memory_forget', { memory_id: mine }, withBarrier(db, /^\s*UPDATE memories SET status = 'forgotten'/, () => db.prepare('UPDATE memories SET rev = rev + 1 WHERE id = ?').bind(mine).run()))
    expect(dataOf(forget)).toEqual({ error: 'conflict' })
    expect(await status(mine)).toMatchObject({ status: 'active', rev: 3 })
  })
  it('a route forget racing an agent update: whichever lands second sees the other (store level)', async () => {
    const store = memoryStore({ db })
    const mine = await saved(A, 'person', 'Ann reads reports at nine')
    const r = await memoryStore({ db: withBarrier(db, /^\s*UPDATE memories SET text/, () => store.setPersonForgotten({ id: mine, ownerId: A, forgotten: true, ifRev: 1 }, { actorId: A, requestId: 'r', nowMs: 1 })) })
      .update({ memberId: A, id: mine, text: 'Ann reads reports at ten', nowMs: 2, requestId: 'r2' })
    expect(r).toEqual({ conflict: true })
    expect(await status(mine)).toEqual({ status: 'forgotten', text: 'Ann reads reports at nine', rev: 2 })
  })
})

describe('listing (failure 5)', () => {
  it('pages through every visible fact once, newest first', async () => {
    const C = 'm_tools_c'
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Cal', 1)").bind(C).run()
    const texts = ['Cal one', 'Cal two', 'Cal three', 'Cal four', 'Cal five']
    for (const t of texts) await saved(C, 'person', t)
    const seen: string[] = []
    let cursor: string | null = null
    do {
      const page = (await call(C, 'memory_list', cursor ? { scope: 'person', limit: 2, cursor } : { scope: 'person', limit: 2 })).structuredContent
      seen.push(...(page.facts as { text: string }[]).map(f => f.text))
      cursor = page.next_cursor as string | null
    } while (cursor)
    expect(seen).toEqual([...texts].reverse())
    expect(dataOf((await call(C, 'memory_list', { cursor: 'not-ours!' })))).toEqual({ error: 'invalid_cursor' })
    expect(dataOf((await call(C, 'memory_list', { cursor: 'Zm9v' })))).toEqual({ error: 'invalid_cursor' })
  })
})

describe('the card of what is proposed for the team (failure 6)', () => {
  async function cardsOf(name: string, args: Record<string, unknown>, fail = false, as = { memberId: A, chatId: 'c_tools' }) {
    const cards: { turnId: string; rule: ProposedRule }[] = []
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) }),
      { ...as, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA' },
      { db, now: () => 1_800_000_000_000, ruleCard: async (scope, rule) => { if (fail) throw new Error('unreachable'); cards.push({ turnId: scope.turnId, rule }) } })
    return { cards, result: ((await res.json()) as { result: { content: { text: string }[]; structuredContent: { fact: { memory_id: string } }; isError?: true } }).result }
  }
  const turnId = 't_AAAAAAAAAAAAAAAAAAAAAA'

  it('a new rule, its rewording, a change and a retirement each send the words and the revision an admin decides', async () => {
    const { cards, result } = await cardsOf('memory_save', { scope: 'brand', text: 'Cards go on proposals' })
    const key = result.structuredContent.fact.memory_id
    expect(cards).toEqual([{ turnId, rule: { key, rev: 1, text: 'Cards go on proposals' } }])
    expect((await cardsOf('memory_update', { memory_id: key, text: 'Cards go on every proposal' })).cards).toEqual([{ turnId, rule: { key, rev: 2, text: 'Cards go on every proposal' } }])
    await memoryStore({ db }).setBrandApproved({ id: key, approved: true, ifRev: 2 }, { actorId: ADMIN, requestId: 'r-card', nowMs: 1_800_000_000_000 })
    expect((await cardsOf('memory_update', { memory_id: key, text: 'Cards go on team proposals' })).cards)
      .toEqual([{ turnId, rule: { key, rev: 4, text: 'Cards go on team proposals', was: 'Cards go on every proposal' } }])
    expect((await cardsOf('memory_forget', { memory_id: key })).cards).toEqual([{ turnId, rule: { key, rev: 5, text: 'Cards go on every proposal', retiring: true } }])
  })
  it('asked again while it waits (the answer regenerated, a save retried after a lost answer), each sends one card for the proposal that waits, in its stored words', async () => {
    const { result } = await cardsOf('memory_save', { scope: 'brand', text: 'Labels go on the left' }, true)
    const key = result.structuredContent.fact.memory_id
    const card = [{ turnId, rule: { key, rev: 1, text: 'Labels go on the left' } }]
    expect((await cardsOf('memory_save', { scope: 'brand', text: '  Labels go on the left ' })).cards).toEqual(card)
    expect((await cardsOf('memory_update', { memory_id: key, text: 'Labels go on the left' })).cards).toEqual(card)
    await memoryStore({ db }).setBrandApproved({ id: key, approved: true, ifRev: 1 }, { actorId: ADMIN, requestId: 'r-again', nowMs: 1_800_000_000_000 })
    // Approved: nothing waits, so asking for it again shows no card. A change asked twice shows its one proposal each time.
    expect((await cardsOf('memory_save', { scope: 'brand', text: 'Labels go on the left' })).cards).toEqual([])
    const change = [{ turnId, rule: { key, rev: 3, text: 'Labels go on top', was: 'Labels go on the left' } }]
    for (let n = 0; n < 2; n++) expect((await cardsOf('memory_update', { memory_id: key, text: 'Labels go on top' })).cards).toEqual(change)
  })
  it("a person's own fact, saved, changed or forgotten, sends none", async () => {
    const { cards, result } = await cardsOf('memory_save', { scope: 'person', text: 'Ann likes no cards' })
    const memory_id = result.structuredContent.fact.memory_id
    expect([cards, (await cardsOf('memory_update', { memory_id, text: 'Ann likes few cards' })).cards, (await cardsOf('memory_forget', { memory_id })).cards]).toEqual([[], [], []])
  })
  it('an admin is pointed at the card in front of them, and at the page where no card shows: it failed, or the task is in Slack', async () => {
    const CARD = 'Its card with the Approve button is in this task. Tell the person: "You can approve it on the card here."'
    const PAGE = 'Tell the person: "You can approve it here: [Plugins > Memory](#/memory)."'
    const said = async (name: string, args: Record<string, unknown>, fail = false, chatId = 'c_tools') => (await cardsOf(name, args, fail, { memberId: ADMIN, chatId })).result.content[0]!.text
    const { result } = await cardsOf('memory_save', { scope: 'brand', text: 'Gift notes are handwritten' }, false, { memberId: ADMIN, chatId: 'c_tools' })
    const memory_id = result.structuredContent.fact.memory_id
    expect(result.content[0]!.text).toContain(CARD)
    expect(await said('memory_save', { scope: 'brand', text: 'Gift notes are handwritten' })).toContain(CARD)
    expect(await said('memory_update', { memory_id, text: 'Gift notes are typed' })).toContain(CARD)
    await memoryStore({ db }).setBrandApproved({ id: memory_id, approved: true, ifRev: 2 }, { actorId: ADMIN, requestId: 'r-page', nowMs: 1_800_000_000_000 })
    expect(await said('memory_forget', { memory_id })).toContain(CARD)
    expect(await said('memory_save', { scope: 'brand', text: 'Gift wrap is free' }, true)).toContain(PAGE)
    await db.batch([
      db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_dm', ?, 'A direct message', 1, 1)").bind(ADMIN),
      db.prepare("INSERT INTO slack_threads (chat_id, channel_id, thread_ts, asked_ts, shared, started_at_ms) VALUES ('c_dm', 'D0MEMORY01', '1.1', '1.1', 0, 1)"),
    ])
    expect(await said('memory_save', { scope: 'brand', text: 'Gift bags are blue' }, false, 'c_dm')).toContain(PAGE)
    expect((await cardsOf('memory_save', { scope: 'brand', text: 'Gift tags are red' })).result.content[0]!.text).toContain('An admin approves it in [Plugins > Memory](#/memory).')
  })
  it("a card that can't be sent leaves the proposal made", async () => {
    const { result } = await cardsOf('memory_save', { scope: 'brand', text: 'The hop may fail' }, true)
    expect(result.isError).toBeUndefined()
    expect(await status(result.structuredContent.fact.memory_id)).toMatchObject({ status: 'waiting' })
  })
})
