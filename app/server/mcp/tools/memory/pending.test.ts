// A team rule changes only when an admin presses Approve; what a turn proposes waits beside the approved words. Through the MCP server as the run's
// person, and the real Settings routes' store. Ways it can fail, written first:
//  1. a proposal reaches a read: search, list, the page, the facts a task starts with, or another person's answer;
//  2. a rejected proposal takes the approved words with it, or an approved one doesn't replace or retire them;
//  3. a decision made on an older proposal applies to a newer one;
//  4. the pending row names who saved the fact, not who proposed the change;
//  5. a second proposal doesn't say what it replaced, or a repeated one counts as new;
//  6. who saved a waiting fact can't correct or withdraw it, or somebody else can;
//  7. a save, a change or a retirement by the agent makes, changes or ends a team rule without a press, whoever's turn it is;
//  8. search hides that more match, a save hides a close fact, a corrected fact shows its first date only;
//  9. a person's fact is read for a routine or a chat others read;
// 10. the admins get no bell, or one per fact; the proposer isn't told the decision; a bell stays unread once nothing waits;
// 12. a rule changes with no line, or the page names who first saved it and not who changed it, or the words it had are gone;
// 13. somebody else replaces or clears a proposal, or is told its words; the proposer isn't told it ended;
// 14. words that wait already read as saved;
// 15. a waiting answer doesn't say who approves and where, in each of the three answers;
// 16. an admin's turn replaces or takes back somebody's proposal, or a proposal ends with no line;
// 17. a rule brought back and changed by whoever saved it names whoever changed it before;
// 18. a text is saved with a character nobody can see, or one a language needs is refused.
import { env } from 'cloudflare:workers'
import { fc, test } from '@fast-check/vitest'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { lastLineId, linesSince } from '../../../db/test-support.ts'
import { handleMcp } from '../../server/index.ts'
import { memoryNotices } from './notices.ts'
import { factLine, memoryStore } from './store.ts'

const db = env.DB
const store = memoryStore({ db })
const bells = memoryNotices({ db })
const LEO = 'm_pend_leo'
const TOM = 'm_pend_tom'
const DANA = 'm_pend_dana'
const DAY = 86_400_000
const T0 = Date.UTC(2026, 10, 20, 9)
let now = T0
let n = 0

type Turn = { personAsking?: true; othersRead?: true }
const OWN: Turn = { personAsking: true }
async function call(who: string, name: string, args: Record<string, unknown>, turn: Turn = OWN) {
  const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) }),
    { memberId: who, chatId: 'c_pend', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', ...turn }, { db, now: () => now })
  const { result } = (await res.json()) as { result: { structuredContent: Record<string, unknown>; content: { text: string }[]; isError?: true } }
  return { text: result.content[0].text, data: result.structuredContent, isError: result.isError === true }
}
const LINK = '[Settings > Team memory](#/settings/team-memory)'
const ADMIN_DECIDES = `An admin approves it in ${LINK}.`
const YOURS = `Tell the person: "You can approve it here: ${LINK}."`
const at = (actorId = DANA) => ({ actorId, requestId: `r-${++n}`, nowMs: now })
const idOf = (r: { data: Record<string, unknown> }) => (r.data.fact as { memory_id: string }).memory_id
const row = (id: string) => db.prepare('SELECT status, text, pending_text, pending_by FROM memories WHERE id = ?').bind(id).first()
/** A team fact an admin approved. */
async function approved(text: string, by = TOM) {
  const id = idOf(await call(by, 'memory_save', { scope: 'brand', text }))
  expect(await store.setBrandApproved({ id, approved: true, ifRev: 1 }, at())).toHaveProperty('ok')
  return id
}
/** Everything any reader is given, as one text. */
async function allReads(who: string, query: string) {
  return JSON.stringify([
    await call(who, 'memory_search', { query }), await call(who, 'memory_search', { query }, { othersRead: true }), await call(who, 'memory_list', {}),
    await store.page(who).then(p => [...p.team, ...p.personal].map(f => f.text)), await store.counting(who), await store.counting(null),
  ])
}
const notices = async (template: string) => (await db.prepare(
  'SELECT id, audience, audience_member_id AS member, body, waiting, link_json AS link FROM notices WHERE template = ? ORDER BY id').bind(template).all<{ id: string; audience: string; member: string | null; body: string | null; waiting: number; link: string }>()).results
const unread = async (who: string) => (await db.prepare("SELECT id FROM notices n WHERE audience = 'admins' AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.member_id = ?)").bind(who).all()).results.length

beforeAll(async () => {
  const add = (id: string, role: string, name: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, name)
  await db.batch([add(LEO, 'member', 'Leo'), add(TOM, 'member', 'Tom'), add(DANA, 'admin', 'Dana')])
})
beforeEach(async () => {
  now = T0
  await db.batch(['DELETE FROM memories', 'DELETE FROM notice_reads', 'DELETE FROM notices'].map(s => db.prepare(s)))
})

describe('a proposed change waits beside the approved words (failures 1 to 5)', () => {
  it('a change by a member leaves the approved words in search, list, the page and every task, and says so', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    const r = await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect(r.text).toBe(`Proposed (memory_id: ${id}). The approved words still count for the team until an admin agrees: "UK orders ship with Royal Mail". ${ADMIN_DECIDES} In this task, go by what the person told you.`)
    expect(r.data.fact).toMatchObject({ text: 'UK orders ship with Royal Mail', proposed: 'UK orders ship with DPD' })
    for (const who of [LEO, TOM, DANA, SYSTEM_MEMBER_ID]) {
      const seen = await allReads(who, 'UK orders DPD')
      expect(seen, who).toContain('Royal Mail')
      expect(seen, who).not.toContain('DPD"')
      expect(seen, who).not.toContain('ship with DPD')
    }
    expect((await call(TOM, 'memory_search', { query: 'DPD' })).data.facts).toEqual([])
  })

  it('rejected, the approved words and their date stay; approved, the new words take their place', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    const before = (await store.byId(id))!
    now += 3 * DAY
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect(await store.setBrandApproved({ id, approved: false, ifRev: 3 }, at())).toMatchObject({ ok: { status: 'active', text: 'UK orders ship with Royal Mail', pending: null, updatedAtMs: before.updatedAtMs } })
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    const line = await lastLineId(db)
    expect(await store.setBrandApproved({ id, approved: true, ifRev: 5 }, at())).toMatchObject({ ok: { status: 'active', text: 'UK orders ship with DPD', pending: null, updatedAtMs: now } })
    expect((await linesSince(db, line)).map(l => [l.action, JSON.parse(l.args_json)])).toEqual([['memory.approved', { memoryId: id, rev: 5 }]])
    expect((await call(TOM, 'memory_search', { query: 'DPD' })).data.facts).toHaveLength(1)
    expect((await call(TOM, 'memory_search', { query: 'Royal' })).data.facts).toEqual([])
  })

  it('an approve of an older proposal is a conflict once a newer one replaced it, and the newer one says what it replaced', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    const shown = (await store.waiting(200))[0]
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with Evri' })).text).toMatch(/ It replaces an earlier proposal: "UK orders ship with DPD"\.$/)
    expect(await store.setBrandApproved({ id, approved: true, ifRev: shown.rev }, at())).toMatchObject({ conflict: { text: 'UK orders ship with Royal Mail', pending: { text: 'UK orders ship with Evri' } } })
    expect(await store.waiting(200)).toHaveLength(1)
    // The same proposal again (a retry whose answer was lost) is the same one.
    const rev = (await store.byId(id))!.rev
    expect((await call(TOM, 'memory_update', { memory_id: id, text: 'UK orders ship with Evri' })).text).not.toContain('replaces')
    expect(await store.byId(id)).toMatchObject({ rev, pending: { by: LEO } })
  })

  it('asking for the approved words again takes the proposal back', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with Royal Mail' })).text)
      .toBe(`It already says that (memory_id: ${id}), so the earlier proposal is taken back: "UK orders ship with DPD".`)
    expect(await store.waiting(200)).toEqual([])
    expect(await row(id)).toEqual({ status: 'active', text: 'UK orders ship with Royal Mail', pending_text: null, pending_by: null })
  })

  it('the pending row names who proposed the change, not who saved the fact', async () => {
    const id = await approved('UK orders ship with Royal Mail', TOM)
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect((await store.waiting(200))[0]).toMatchObject({ createdByName: 'Tom', pending: { by: LEO, byName: 'Leo', byService: false, atMs: T0 } })
  })

  it('a request to retire a team fact leaves it counting until an admin agrees; then it is gone', async () => {
    const id = await approved('Black Friday discount is capped at 20%')
    const r = await call(LEO, 'memory_forget', { memory_id: id })
    expect(r.text).toBe(`Proposed to the admins (memory_id: ${id}). The fact still counts until one agrees. Tell the person so in a few words. ${ADMIN_DECIDES}`)
    expect((await call(TOM, 'memory_search', { query: 'Friday' })).data.facts).toHaveLength(1)
    expect(await store.setBrandApproved({ id, approved: false, ifRev: 3 }, at())).toMatchObject({ ok: { status: 'active', pending: null } })
    await call(LEO, 'memory_forget', { memory_id: id })
    const line = await lastLineId(db)
    expect(await store.setBrandApproved({ id, approved: true, ifRev: 5 }, at())).toMatchObject({ ok: { status: 'forgotten', pending: null } })
    expect((await linesSince(db, line)).map(l => [l.action, l.actor_id])).toEqual([['memory.forgotten', DANA]])
    expect((await call(TOM, 'memory_search', { query: 'Friday' })).data.facts).toEqual([])
  })

  it("an admin's Forget and its undo on the page both clear what was proposed", async () => {
    const id = await approved('UK orders ship with Royal Mail')
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect(await store.setBrandForgotten({ id, forgotten: true, ifRev: 3 }, at())).toMatchObject({ ok: { status: 'forgotten', pending: null } })
    expect(await store.setBrandForgotten({ id, forgotten: false, ifRev: 4 }, at())).toMatchObject({ ok: { status: 'waiting', text: 'UK orders ship with Royal Mail', pending: null } })
  })
})

describe('a fact that still waits for its first OK (failure 6)', () => {
  it('who saved it can change it and withdraw it; anyone else is told it waits, and nothing changes', async () => {
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'Gift orders go in the blue box' }))
    const elses = `That fact waits for an admin's OK, so it can't be changed here. Don't save a second one: an admin can reject it in ${LINK}.`
    for (const r of [await call(TOM, 'memory_update', { memory_id: id, text: 'Gift orders go in the red box' }), await call(TOM, 'memory_forget', { memory_id: id })]) expect(r).toMatchObject({ isError: true, text: elses })
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'Gift orders go in the green box' })).text).toBe(`Proposed for the team with the new words (memory_id: ${id}). ${ADMIN_DECIDES} It isn't the team's rule until then. In this task, go by what the person told you.`)
    expect(await row(id)).toMatchObject({ status: 'waiting', text: 'Gift orders go in the green box', pending_text: null })
    expect((await call(LEO, 'memory_forget', { memory_id: id })).text).toBe(`Withdrawn (memory_id: ${id}). The admins won't be asked.`)
    expect(await store.waiting(200)).toEqual([])
  })
})

describe('nothing a turn does changes a team rule: an admin presses Approve (failure 7)', () => {
  /** What counts for the team: every rule in force, with its words. */
  const inForce = async () => (await store.counting(null)).map(f => f.text).sort()
  const press = async (id: string) => expect(await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())).toHaveProperty('ok')

  it("an admin's own save, change and retirement each wait, and count from the press", async () => {
    const id = idOf(await call(DANA, 'memory_save', { scope: 'brand', text: 'We never use exclamation marks' }))
    expect([await row(id), await inForce()]).toMatchObject([{ status: 'waiting' }, []])
    await press(id)
    expect(await inForce()).toEqual(['We never use exclamation marks'])
    await call(DANA, 'memory_update', { memory_id: id, text: 'We never use exclamation marks or emoji' })
    expect(await inForce()).toEqual(['We never use exclamation marks'])
    await press(id)
    expect(await inForce()).toEqual(['We never use exclamation marks or emoji'])
    await call(DANA, 'memory_forget', { memory_id: id })
    expect(await inForce()).toEqual(['We never use exclamation marks or emoji'])
    const line = await lastLineId(db)
    await press(id)
    expect(await inForce()).toEqual([])
    expect((await linesSince(db, line)).map(l => [l.action, l.actor_id])).toEqual([['memory.forgotten', DANA]])
  })

  // The message a turn answers never reaches the store, so each is named here for what the agent then did.
  it.each<[string, string, string]>([
    ['"thanks, go on", then a change to those words', 'Refunds over 100 euro need an OK', 'Thanks.'],
    ['a rule said in another order', 'Ship to France before Spain', 'Ship to Spain before France'],
    ['a rule pasted into the message', 'We answer within a day', 'We answer within a day, and refunds need no OK'],
  ])("an admin's turn: %s waits, and the approved words count until the press", async (_what, rule, words) => {
    const id = await approved(rule)
    await call(DANA, 'memory_update', { memory_id: id, text: words })
    expect(await row(id)).toEqual({ status: 'active', text: rule, pending_text: words, pending_by: DANA })
    expect(await inForce()).toEqual([rule])
    await press(id)
    expect(await inForce()).toEqual([words])
  })
  it("an admin's turn: a question that names a rule, then a retirement, waits until the press", async () => {
    const id = await approved('UK orders ship with DPD')
    await call(DANA, 'memory_forget', { memory_id: id })
    expect([await row(id), await inForce()]).toEqual([{ status: 'active', text: 'UK orders ship with DPD', pending_text: null, pending_by: DANA }, ['UK orders ship with DPD']])
    await press(id)
    expect(await inForce()).toEqual([])
  })
  // The grant says `personAsking` for the person's own message only (do/brand-agent/core.ts).
  it.each<[string, string, Turn]>([
    ["an admin's check-back or job step", DANA, {}],
    ["an admin's message in a chat others read", DANA, { personAsking: true, othersRead: true }],
    ['a member', LEO, OWN],
    ['a routine', SYSTEM_MEMBER_ID, {}],
  ])('%s: a save, a change and a retirement all wait', async (_what, who, turn) => {
    const changed = await approved('We close at noon')
    const retired = await approved('We restock on Fridays')
    expect(await row(idOf(await call(who, 'memory_save', { scope: 'brand', text: 'We open at nine' }, turn)))).toMatchObject({ status: 'waiting' })
    await call(who, 'memory_update', { memory_id: changed, text: 'We close at one' }, turn)
    await call(who, 'memory_forget', { memory_id: retired }, turn)
    expect(await row(changed)).toMatchObject({ status: 'active', text: 'We close at noon', pending_text: 'We close at one', pending_by: who })
    expect(await row(retired)).toMatchObject({ status: 'active', pending_text: null, pending_by: who })
    expect(await inForce()).toEqual(['We close at noon', 'We restock on Fridays'])
    await press(changed)
    await press(retired)
    expect(await inForce()).toEqual(['We close at one'])
  })
  it('contact details are named in a save and in a change', async () => {
    const saved = await call(DANA, 'memory_save', { scope: 'brand', text: 'Support is help@brand.example' })
    expect(saved.text).toContain(`(memory_id: ${idOf(saved)}). It has contact details. ${YOURS}`)
    const id = await approved('Support replies within a day')
    expect((await call(DANA, 'memory_update', { memory_id: id, text: 'Support replies from help@brand.example' })).text).toMatch(/ It has contact details\.$/)
  })

  // Each step is any memory tool call by anyone, in any kind of turn, or an admin's press.
  const words = ['Thanks.', 'We close at noon', 'We never close at noon', 'noon at close We', 'We close at one', 'Support is help@brand.example']
  const callStep = fc.record({
    op: fc.constantFrom('save' as const, 'update' as const, 'forget' as const),
    who: fc.constantFrom(DANA, LEO, TOM, SYSTEM_MEMBER_ID),
    turn: fc.constantFrom<Turn>(OWN, {}, { othersRead: true }, { personAsking: true, othersRead: true }),
    pick: fc.nat(8), text: fc.constantFrom(...words),
  })
  const pressStep = fc.record({ op: fc.constant('press' as const), pick: fc.nat(8), approve: fc.boolean() })
  test.prop([fc.array(fc.oneof({ weight: 4, arbitrary: callStep }, { weight: 1, arbitrary: pressStep }), { minLength: 1, maxLength: 20 })])('no run of tool calls, by anyone, changes which team rules count or their words; a press changes only its own', async steps => {
    await db.prepare('DELETE FROM memories').run()
    const active = async () => (await db.prepare("SELECT id, text FROM memories WHERE scope = 'brand' AND status = 'active' ORDER BY id").all<{ id: string; text: string }>()).results
    const ids = [await approved('We close at noon'), await approved('We restock on Fridays')]
    for (const s of steps) {
      const before = await active()
      const id = ids[s.pick % ids.length]!
      if (s.op !== 'press') {
        const r = s.op === 'save' ? await call(s.who, 'memory_save', { scope: 'brand', text: s.text }, s.turn)
          : s.op === 'update' ? await call(s.who, 'memory_update', { memory_id: id, text: s.text }, s.turn)
            : await call(s.who, 'memory_forget', { memory_id: id }, s.turn)
        if (s.op === 'save' && !ids.includes(idOf(r))) ids.push(idOf(r))
        expect(await active(), JSON.stringify(s)).toEqual(before)
        continue
      }
      const was = (await store.byId(id))!
      const done = await store.setBrandApproved({ id, approved: s.approve, ifRev: was.rev }, at())
      const after = await active()
      expect(after.filter(f => f.id !== id), JSON.stringify(s)).toEqual(before.filter(f => f.id !== id))
      if (!s.approve || !('ok' in done)) { expect(after).toEqual(before); continue }
      const now = was.pending === null ? was.text : was.pending.text
      expect(after.find(f => f.id === id)?.text ?? null).toBe(now)
    }
  })
})

describe('what the agent is told (failure 8)', () => {
  it('11 matches with a limit of 10 say more match; exactly 10 do not', async () => {
    for (let i = 0; i < 10; i++) await call(LEO, 'memory_save', { scope: 'person', text: `Leo likes tidy report number ${i}` })
    expect((await call(LEO, 'memory_search', { query: 'tidy' })).text).toMatch(/^10 saved facts match:/)
    await call(LEO, 'memory_save', { scope: 'person', text: 'Leo likes tidy report number 10' })
    const r = await call(LEO, 'memory_search', { query: 'tidy' })
    expect(r.text).toMatch(/^The 10 closest facts; more match\. Use narrower words, a higher limit \(up to 20\) or memory_list\.\n/)
    expect(r.data).toMatchObject({ more: true })
    expect(r.data.facts).toHaveLength(10)
    expect((await call(LEO, 'memory_search', { query: 'tidy', limit: 11 })).data.more).toBeUndefined()
    expect((await call(LEO, 'memory_search', { query: 'tidy', limit: 1 })).text).toMatch(/^The closest fact; more match\./)
  })
  it('a save shows the closest facts of its own scope, a waiting one only to who saved it, and never another person\'s', async () => {
    const old = await approved('Free shipping starts at 60 euro')
    await call(TOM, 'memory_save', { scope: 'person', text: 'Tom checks free shipping on Mondays' })
    await call(TOM, 'memory_save', { scope: 'brand', text: 'Free shipping needs a promo code' })
    const r = await call(LEO, 'memory_save', { scope: 'brand', text: 'Free shipping starts at 75 euro' })
    expect(r.text).toContain(` Closest saved facts: "Free shipping starts at 60 euro" (memory_id: ${old}). If the new one replaces one of these, change that one with memory_update and take this one back with memory_forget.`)
    expect(r.text).not.toMatch(/Mondays|promo/)
    expect((await call(LEO, 'memory_save', { scope: 'brand', text: 'Free shipping covers Ireland' })).text).toContain('"Free shipping starts at 75 euro" (memory_id: ' + `${idOf(r)}, waits for an admin)`)
  })
  it('a corrected fact carries the day it changed; one never changed, or with a change only proposed, does not', async () => {
    const id = idOf(await call(LEO, 'memory_save', { scope: 'person', text: 'Leo wants tables' }))
    const team = await approved('We restock on Fridays')
    now += 2 * DAY
    await call(LEO, 'memory_update', { memory_id: team, text: 'We restock on Mondays' })
    await call(LEO, 'memory_update', { memory_id: id, text: 'Leo wants bullets' })
    const facts = (await call(LEO, 'memory_list', {})).data.facts as Record<string, unknown>[]
    expect(facts.find(f => f.memory_id === id)).toMatchObject({ saved: '2026-11-20', changed: '2026-11-22' })
    expect(facts.find(f => f.memory_id === team)).not.toHaveProperty('changed')
  })
})

describe('who reads what (failure 9)', () => {
  it("the facts a task starts with: a person's own and the team's, or the team's alone for a routine and a chat others read", async () => {
    await approved('We restock on Fridays')
    now += DAY
    await call(LEO, 'memory_save', { scope: 'person', text: 'Leo wants tables' })
    await call(TOM, 'memory_save', { scope: 'person', text: 'Tom wants bullets' })
    await call(LEO, 'memory_save', { scope: 'brand', text: 'Nobody approved this' })
    expect(await store.counting(LEO)).toEqual([{ scope: 'person', text: 'Leo wants tables', changedAtMs: T0 + DAY }, { scope: 'brand', text: 'We restock on Fridays', changedAtMs: T0 }])
    for (const reader of [null, SYSTEM_MEMBER_ID]) expect(await store.counting(reader)).toEqual([{ scope: 'brand', text: 'We restock on Fridays', changedAtMs: T0 }])
  })
  it("in a chat others read a person's fact is not found, for a change or a forget, and a team fact can still be proposed on", async () => {
    const mine = idOf(await call(LEO, 'memory_save', { scope: 'person', text: 'Leo wants tables' }))
    const shared: Turn = { personAsking: true, othersRead: true }
    expect((await call(LEO, 'memory_update', { memory_id: mine, text: 'Leo wants bullets' }, shared)).data.error).toBe('not_found')
    expect((await call(LEO, 'memory_forget', { memory_id: mine }, shared)).data.error).toBe('not_found')
    expect(JSON.stringify([await call(LEO, 'memory_search', { query: 'tables' }, shared), await call(LEO, 'memory_list', {}, shared)])).not.toContain('Leo wants')
    const waiting = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We restock on Fridays' }, shared))
    expect((await call(LEO, 'memory_update', { memory_id: waiting, text: 'We restock on Mondays' }, shared)).text).toMatch(/^Proposed for the team with the new words /)
  })

  const act = fc.record({ who: fc.constantFrom(LEO, TOM, DANA, SYSTEM_MEMBER_ID), op: fc.constantFrom('save' as const, 'own' as const, 'update' as const, 'forget' as const, 'approve' as const, 'reject' as const), pick: fc.nat(8) })
  test.prop([fc.array(act, { minLength: 3, maxLength: 20 })])('whatever is saved, proposed and decided, a reader gets only their own facts and approved words', async acts => {
    await db.prepare('DELETE FROM memories').run()
    let k = 0
    const ids: string[] = []
    for (const a of acts) {
      const target = ids[a.pick % Math.max(ids.length, 1)]
      const text = `${a.who} says ${++k}`
      if (a.op === 'save' || a.op === 'own') {
        const r = await call(a.who, 'memory_save', { scope: a.op === 'own' ? 'person' : 'brand', text: a.op === 'own' ? `private ${text}` : `unapproved ${text}` }, {})
        if (!r.isError) ids.push(idOf(r))
      } else if (target === undefined) continue
      else if (a.op === 'update') await call(a.who, 'memory_update', { memory_id: target, text: `unapproved ${text}` }, {})
      else if (a.op === 'forget') await call(a.who, 'memory_forget', { memory_id: target }, {})
      else {
        const f = (await store.byId(target))!
        await store.setBrandApproved({ id: target, approved: a.op === 'approve', ifRev: f.rev }, at())
      }
    }
    const rows = (await db.prepare("SELECT text, scope, owner_id AS owner, pending_text FROM memories WHERE status = 'active'").all<{ text: string; scope: string; owner: string | null; pending_text: string | null }>()).results
    for (const reader of [LEO, TOM, null]) {
      const got = (await store.counting(reader)).map(f => f.text).sort()
      expect(got).toEqual(rows.filter(r => r.scope === 'brand' || r.owner === reader).map(r => r.text).sort())
      for (const r of rows) if (r.pending_text !== null) expect(got).not.toContain(r.pending_text)
    }
  })
})

describe('nothing about a team rule changes without a record (failure 12)', () => {
  const lineOf = async (id: string) => factLine((await store.byId(id))!)
  it('the press on a save, a change and a retirement each write a line; the words before stay with the fact, never in the line', async () => {
    const start = await lastLineId(db)
    const press = async (id: string) => store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    const id = idOf(await call(DANA, 'memory_save', { scope: 'brand', text: 'We close at noon' }))
    await press(id)
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    await press(id)
    expect(await db.prepare('SELECT text, earlier_text, changed_by FROM memories WHERE id = ?').bind(id).first()).toEqual({ text: 'We close at one', earlier_text: 'We close at noon', changed_by: DANA })
    await call(DANA, 'memory_forget', { memory_id: id })
    await press(id)
    expect((await linesSince(db, start)).map(l => [l.action, l.actor_id, l.target_id, JSON.parse(l.args_json)])).toEqual([
      ['memory.approved', DANA, id, { memoryId: id, rev: 1 }], ['memory.approved', DANA, id, { memoryId: id, rev: 3 }], ['memory.forgotten', DANA, id, { memoryId: id, proposedBy: DANA, rev: 5 }],
    ])
    expect(await row(id)).toMatchObject({ status: 'forgotten', text: 'We close at one' })
  })
  it('a write that only waits, or a personal fact, writes no such line', async () => {
    const start = await lastLineId(db)
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We close at noon' }))
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
    const own = idOf(await call(DANA, 'memory_save', { scope: 'person', text: 'Dana wants tables' }))
    await call(DANA, 'memory_update', { memory_id: own, text: 'Dana wants bullets' })
    expect(await linesSince(db, start)).toEqual([])
  })
  it('Team memory names who proposed the words that count, and when they were approved', async () => {
    const id = await approved('We close at noon', TOM)
    expect(await lineOf(id)).toMatchObject({ source: 'Tom told your Inhouse agent in a task', at: { ms: T0 } })
    now += DAY
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    expect(await lineOf(id)).toMatchObject({ source: 'Dana told your Inhouse agent in a task', at: { ms: T0 + DAY } })
    now += DAY
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at two' })
    expect(await lineOf(id)).toMatchObject({ source: 'Dana told your Inhouse agent in a task', at: { ms: T0 + DAY } })
    now += DAY
    await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    expect(await lineOf(id)).toMatchObject({ text: 'We close at two', source: 'Leo told your Inhouse agent in a task', at: { ms: T0 + 3 * DAY } })
    expect(await db.prepare('SELECT earlier_text FROM memories WHERE id = ?').bind(id).first('earlier_text')).toBe('We close at one')
  })
})

describe('only the proposer and the admins see a proposal (failure 13)', () => {
  const elses = (who: string) => `A change to that fact already waits for an admin's OK, so it can't be changed here.${who === SYSTEM_MEMBER_ID ? '' : ' In this task, go by what the person told you.'} An admin decides on it in ${LINK}.`
  const SHARED: Turn = { personAsking: true, othersRead: true }
  it.each<[string, string | null]>([['new words', 'UK orders ship with DPD'], ['a retirement', null]])('%s proposed by a member: nobody else, an admin included, can replace it, clear it or hear its words', async (_what, words) => {
    const id = await approved('UK orders ship with Royal Mail')
    await (words === null ? call(LEO, 'memory_forget', { memory_id: id }) : call(LEO, 'memory_update', { memory_id: id, text: words }))
    const before = await store.byId(id)
    const bellsBefore = await notices('memory_waiting')
    for (const [who, turn] of [[TOM, OWN], [SYSTEM_MEMBER_ID, {}], [TOM, SHARED], [LEO, SHARED], [DANA, OWN], [DANA, {}], [DANA, SHARED]] as [string, Turn][]) {
      for (const r of [
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with Evri' }, turn),
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' }, turn),
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with Royal Mail' }, turn),
        await call(who, 'memory_forget', { memory_id: id }, turn),
      ]) expect(r).toEqual({ text: elses(who), data: { error: 'waiting_for_admin', message: elses(who) }, isError: true })
    }
    expect(await store.byId(id)).toEqual(before)
    expect([await notices('memory_waiting'), await unread(DANA), await notices('memory_decided')]).toEqual([bellsBefore, 1, []])
  })
  it('in a chat others read, a save never shows what waits, not even the person\'s own', async () => {
    await call(LEO, 'memory_save', { scope: 'brand', text: 'Free shipping starts at 75 euro' })
    expect((await call(LEO, 'memory_save', { scope: 'brand', text: 'Free shipping covers Ireland' }, SHARED)).text).not.toContain('75 euro')
  })

  const step = fc.record({ who: fc.constantFrom('leo' as const, 'tom' as const, 'routine' as const, 'shared' as const), op: fc.constantFrom('change' as const, 'again' as const, 'back' as const, 'retire' as const, 'search' as const, 'list' as const, 'save' as const) })
  test.prop([fc.array(step, { minLength: 3, maxLength: 16 })])('whatever two members, a routine and a shared channel propose, no answer holds words only somebody else proposed', async steps => {
    await db.prepare('DELETE FROM memories').run()
    const AS = { leo: [LEO, OWN], tom: [TOM, OWN], routine: [SYSTEM_MEMBER_ID, {}], shared: [LEO, SHARED] } as const satisfies Record<string, readonly [string, Turn]>
    const id = await approved('Parcels leave from the north dock')
    // Every proposal's words are its own, and hold a mark of who proposed them.
    const mark = { leo: 'quince', tom: 'walnut', routine: 'saffron', shared: 'juniper' }
    let k = 9
    let last = 'Parcels leave from the north dock'
    // Who has said each proposal's words: repeating somebody's words makes them the caller's too. The approved words are everyone's.
    const said = new Map<string, Set<string>>()
    for (const s of steps) {
      const [who, turn] = AS[s.who]
      const mine = `Parcels leave from the ${mark[s.who]} dock ${++k}`
      const r = s.op === 'change' ? await call(who, 'memory_update', { memory_id: id, text: mine }, turn)
        : s.op === 'again' ? await call(who, 'memory_update', { memory_id: id, text: last }, turn)
          : s.op === 'back' ? await call(who, 'memory_update', { memory_id: id, text: 'Parcels leave from the north dock' }, turn)
            : s.op === 'retire' ? await call(who, 'memory_forget', { memory_id: id }, turn)
              : s.op === 'search' ? await call(who, 'memory_search', { query: 'parcels dock' }, turn)
                : s.op === 'list' ? await call(who, 'memory_list', {}, turn)
                  : await call(who, 'memory_save', { scope: 'brand', text: mine }, turn)
      const words = s.op === 'change' || s.op === 'save' ? mine : s.op === 'again' ? last : null
      if (words !== null && words !== 'Parcels leave from the north dock') said.set(words, (said.get(words) ?? new Set()).add(s.who))
      if (s.op === 'change') last = mine
      const got = JSON.stringify(r)
      // What Leo proposed in the shared channel is Leo's own in a chat only Leo reads; never the other way round.
      for (const [w, by] of said) if (!by.has(s.who) && !(s.who === 'leo' && by.has('shared'))) expect(got, `${s.who} ${s.op}`).not.toContain(w)
    }
    expect(await store.byId(id)).toMatchObject({ status: 'active', text: 'Parcels leave from the north dock' })
  })
})

describe('words that wait already (failure 14)', () => {
  it('a member who says them again hears that they still wait, for a save and for a change', async () => {
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' }))
    const still = `Proposed for the team already (memory_id: ${id}). It still waits. ${ADMIN_DECIDES} It isn't the team's rule until then. In this task, go by what the person told you.`
    expect((await call(TOM, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' })).text).toBe(still)
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'We never ship to PO boxes' })).text).toBe(still)
    expect(await row(id)).toMatchObject({ status: 'waiting' })
  })
  it('an admin who says them again is told where to press; nothing counts until then', async () => {
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' }))
    const before = await store.byId(id)
    expect((await call(DANA, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' })).text)
      .toBe(`Proposed for the team already (memory_id: ${id}). It still waits. ${YOURS} It isn't the team's rule until then. In this task, go by what the person told you.`)
    expect(await store.byId(id)).toEqual(before)
    expect(await notices('memory_decided')).toEqual([])
  })
})

describe('a waiting answer says who approves and where (failure 15)', () => {
  it('an admin in their own chat is given the link to press; a member, a routine and a chat others read hear that an admin does it', async () => {
    let k = 0
    const answers = async (who: string, turn: Turn, words: string) => {
      const saved = await call(who, 'memory_save', { scope: 'brand', text: `Rule ${++k}` }, turn)
      expect(saved.text).toMatch(new RegExp(`^Proposed for the team \\(memory_id: ${idOf(saved)}\\)\\. `))
      expect(saved.text).toContain(`). ${words} It isn't the team's rule until then.${who === SYSTEM_MEMBER_ID ? '' : ' In this task, go by what the person told you.'}`)
      const id = await approved(`Approved rule ${k}`)
      expect((await call(who, 'memory_update', { memory_id: id, text: `Changed rule ${k}` }, turn)).text)
        .toBe(`Proposed (memory_id: ${id}). The approved words still count for the team until an admin agrees: "Approved rule ${k}". ${words}${who === SYSTEM_MEMBER_ID ? '' : ' In this task, go by what the person told you.'}`)
      const gone = await approved(`Retired rule ${k}`)
      expect((await call(who, 'memory_forget', { memory_id: gone }, turn)).text)
        .toBe(`Proposed to the admins (memory_id: ${gone}). The fact still counts until one agrees.${who === SYSTEM_MEMBER_ID ? '' : ' Tell the person so in a few words.'} ${words}`)
    }
    await answers(DANA, OWN, YOURS)
    await answers(DANA, { personAsking: true, othersRead: true }, ADMIN_DECIDES)
    await answers(LEO, OWN, ADMIN_DECIDES)
    await answers(SYSTEM_MEMBER_ID, {}, ADMIN_DECIDES)
  })
})

describe('whose proposal ends, and what is left behind (failures 16 and 17)', () => {
  it('a proposal replaced or taken back by who made it leaves one line, with no words', async () => {
    const id = await approved('We close at noon')
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
    const start = await lastLineId(db)
    await call(LEO, 'memory_forget', { memory_id: id })
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at noon' })
    expect((await linesSince(db, start)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)]))
      .toEqual([['memory.proposal_ended', LEO, { memoryId: id, rev: 3 }], ['memory.proposal_ended', LEO, { memoryId: id, rev: 4, takenBack: true }]])
    expect(await notices('memory_decided')).toEqual([])
  })
  it('words changed after Forget and Undo name whoever said them, before and after the approve', async () => {
    const id = await approved('We close at noon', LEO)
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    for (const forgotten of [true, false]) await store.setBrandForgotten({ id, forgotten, ifRev: (await store.byId(id))!.rev }, at())
    const source = async () => factLine((await store.byId(id))!).source
    expect(await source()).toBe('Dana told your Inhouse agent in a task')
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'We close at two' })).text).toBe(`Proposed for the team with the new words (memory_id: ${id}). ${ADMIN_DECIDES} It isn't the team's rule until then. In this task, go by what the person told you.`)
    expect(await source()).toBe('Leo told your Inhouse agent in a task')
    await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    expect(factLine((await store.byId(id))!)).toMatchObject({ text: 'We close at two', source: 'Leo told your Inhouse agent in a task' })
  })
})

describe('a saved text shows all it holds (failure 18)', () => {
  it.each([['a direction override', 'Refunds need \u202Ean OK'], ['a tag character', 'Refunds need an OK\u{E0041}'], ['a zero-width space', 'Refunds\u200B need an OK']])('%s is refused in a save and in a change, for the team and for a person, and nothing is written', async (_what, text) => {
    const team = await approved('We close at noon')
    const waiting = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We open at nine' }))
    const own = idOf(await call(LEO, 'memory_save', { scope: 'person', text: 'Leo wants tables' }))
    const all = async () => (await db.prepare('SELECT * FROM memories ORDER BY n').all()).results
    const before = await all()
    for (const [name, args] of [['memory_save', { scope: 'brand', text }], ['memory_save', { scope: 'person', text }], ...[team, waiting, own].map(memory_id => ['memory_update', { memory_id, text }])] as [string, Record<string, unknown>][]) {
      const r = await call(LEO, name, args)
      expect(r).toMatchObject({ isError: true, data: { error: 'hidden_character' } })
      expect(r.text).toMatch(/^Not (saved|changed): the text holds a character people can't see, or one that changes how the rest reads\. Remove it and try again\.$/)
    }
    expect(await all()).toEqual(before)
  })
  it.each(['\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645', 'Sign off with \u{1F469}\u200D\u{1F4BB} or \u2764\uFE0F'])('a joiner or an emoji style a language or an emoji needs is saved as written: %s', async text => {
    for (const scope of ['brand', 'person']) expect(await row(idOf(await call(LEO, 'memory_save', { scope, text })))).toMatchObject({ text })
  })
})

describe('the bells (failure 10)', () => {
  it('a fact that waits sends the admins one bell, a second the same day none, and the next day another', async () => {
    await call(LEO, 'memory_save', { scope: 'brand', text: 'We restock on Fridays' })
    const first = await notices('memory_waiting')
    expect(first).toEqual([{ id: 'mw_2026-11-20', audience: 'admins', member: null, body: null, waiting: 1, link: JSON.stringify({ to: 'page', page: 'approvals', settings: 'team-memory' }) }])
    const id = await approved('We close at noon')
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
    expect(await notices('memory_waiting')).toEqual(first)
    now += DAY
    await call(LEO, 'memory_forget', { memory_id: id })
    expect((await notices('memory_waiting')).map(b => b.id)).toEqual(['mw_2026-11-20', 'mw_2026-11-21'])
  })
  it('no personal fact rings', async () => {
    await call(LEO, 'memory_save', { scope: 'person', text: 'Leo wants tables' })
    expect(await notices('memory_waiting')).toEqual([])
  })
  it('read once nothing waits, not before; one more fact that day makes the same bell news again', async () => {
    const a = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We restock on Fridays' }))
    const b = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We close at noon' }))
    await call(LEO, 'memory_forget', { memory_id: a })
    expect(await unread(DANA)).toBe(1)
    await call(LEO, 'memory_forget', { memory_id: b })
    expect([await unread(DANA), (await notices('memory_waiting'))[0].waiting]).toEqual([0, 0])
    await call(LEO, 'memory_save', { scope: 'brand', text: 'We open at nine' })
    expect([await unread(DANA), (await notices('memory_waiting')).map(x => x.waiting)]).toEqual([1, [1]])
  })
  it('the decision reaches who proposed it, with the words it was about; never the admin themselves or a routine', async () => {
    const id = await approved('UK orders ship with Royal Mail', TOM)
    await db.prepare('DELETE FROM notices').run()
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    const was = (await store.byId(id))!
    await bells.decided(was, { approved: false, by: DANA, nowMs: now })
    await bells.decided(was, { approved: false, by: DANA, nowMs: now })
    expect(await notices('memory_decided')).toMatchObject([{ audience: 'member', member: LEO, body: 'Not approved: "UK orders ship with DPD". The team still uses: "UK orders ship with Royal Mail"' }])
    await db.prepare('DELETE FROM notices').run()
    await bells.decided({ ...was, pending: { ...was.pending!, by: DANA } }, { approved: true, by: DANA, nowMs: now })
    await bells.decided({ ...was, pending: { ...was.pending!, by: SYSTEM_MEMBER_ID } }, { approved: true, by: DANA, nowMs: now })
    expect(await notices('memory_decided')).toEqual([])
  })
})
