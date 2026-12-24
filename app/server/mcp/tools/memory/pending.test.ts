// A proposed change waits beside the approved words, and whose words count at once. Through the MCP server as the run's
// person, and the real Settings routes' store. Ways it can fail, written first:
//  1. a proposal reaches a read: search, list, the page, the facts a task starts with, or another person's answer;
//  2. a rejected proposal takes the approved words with it, or an approved one doesn't replace or retire them;
//  3. a decision made on an older proposal applies to a newer one;
//  4. the pending row names who saved the fact, not who proposed the change;
//  5. a second proposal doesn't say what it replaced, or a repeated one counts as new;
//  6. who saved a waiting fact can't correct or withdraw it, or somebody else can;
//  7. a turn that isn't an admin's own message in a chat only they read makes a team fact count at once;
//  8. search hides that more match, a save hides a close fact, a corrected fact shows its first date only;
//  9. a person's fact is read for a routine or a chat others read;
// 10. the admins get no bell, or one per fact; the proposer isn't told the decision; a bell stays unread once nothing waits;
// 11. an admin's message counts at once though the turn read a file, a page or a tool first;
// 12. a rule changes at once with no line, or the page names who first saved it and not who changed it, or the words it had are gone;
// 13. somebody else replaces or clears a proposal, or is told its words; the proposer isn't told it ended;
// 14. words that wait already read as saved, or an admin's own don't make them count;
// 15. a rule the admin didn't type in this message counts at once, or one they typed waits;
// 16. an admin's turn that isn't their own words replaces or takes back somebody's proposal, or a proposal ends with no line;
// 17. a rule brought back and changed by whoever saved it names the admin who changed it before.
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

/** `readFirst`: the turn read something from outside before the call (do/brand-agent/said.ts says so). `typed`: the message; the rule itself when left out. */
type Turn = { personAsking?: true; othersRead?: true; readFirst?: true; typed?: string }
const OWN: Turn = { personAsking: true }
async function call(who: string, name: string, args: Record<string, unknown>, { readFirst, typed, ...turn }: Turn = OWN) {
  const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } }) }),
    { memberId: who, chatId: 'c_pend', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', ...turn }, { db, now: () => now, saidAlone: async () => (readFirst ? null : typed ?? String(args.text ?? (await store.byId(String(args.memory_id)))?.text)) })
  const { result } = (await res.json()) as { result: { structuredContent: Record<string, unknown>; content: { text: string }[]; isError?: true } }
  return { text: result.content[0].text, data: result.structuredContent, isError: result.isError === true }
}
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
const ask = (value: 'true' | 'false' | 'null') => db.prepare(
  "INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'm:ask', ?, 1, 1, ?, 'r') ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json",
).bind(value, DANA).run()
const notices = async (template: string) => (await db.prepare(
  'SELECT id, audience, audience_member_id AS member, body, waiting, link_json AS link FROM notices WHERE template = ? ORDER BY id').bind(template).all<{ id: string; audience: string; member: string | null; body: string | null; waiting: number; link: string }>()).results
const unread = async (who: string) => (await db.prepare("SELECT id FROM notices n WHERE audience = 'admins' AND NOT EXISTS (SELECT 1 FROM notice_reads r WHERE r.notice_id = n.id AND r.member_id = ?)").bind(who).all()).results.length

beforeAll(async () => {
  const add = (id: string, role: string, name: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, name)
  await db.batch([add(LEO, 'member', 'Leo'), add(TOM, 'member', 'Tom'), add(DANA, 'admin', 'Dana')])
})
beforeEach(async () => {
  now = T0
  await db.batch(['DELETE FROM memories', 'DELETE FROM notice_reads', 'DELETE FROM notices', "DELETE FROM settings WHERE key = 'm:ask'"].map(s => db.prepare(s)))
})

describe('a proposed change waits beside the approved words (failures 1 to 5)', () => {
  it('a change by a member leaves the approved words in search, list, the page and every task, and says so', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    const r = await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    expect(r.text).toBe(`Proposed (memory_id: ${id}). The approved words still count for the team until an admin agrees: "UK orders ship with Royal Mail". In this task, go by what the person told you.`)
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
    expect(r.text).toBe(`Proposed to the admins (memory_id: ${id}). The fact still counts until one agrees. Tell the person so in a few words.`)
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
    const elses = "That fact waits for an admin's OK, so it can't be changed here. Don't save a second one: an admin can reject it in Settings > Team memory."
    for (const r of [await call(TOM, 'memory_update', { memory_id: id, text: 'Gift orders go in the red box' }), await call(TOM, 'memory_forget', { memory_id: id })]) expect(r).toMatchObject({ isError: true, text: elses })
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'Gift orders go in the green box' })).text).toBe(`Proposed for the team with the new words (memory_id: ${id}). It still waits for an admin's OK in Settings > Team memory.`)
    expect(await row(id)).toMatchObject({ status: 'waiting', text: 'Gift orders go in the green box', pending_text: null })
    expect((await call(LEO, 'memory_forget', { memory_id: id })).text).toBe(`Withdrawn (memory_id: ${id}). The admins won't be asked.`)
    expect(await store.waiting(200)).toEqual([])
  })
})

describe("an admin's own words count at once, and nothing else does (failure 7)", () => {
  const save = (who: string, text: string, turn: Turn) => call(who, 'memory_save', { scope: 'brand', text }, turn)
  it("an admin's own message in their own chat: a save, a change and a retirement all count at once", async () => {
    const id = idOf(await save(DANA, 'We never use exclamation marks', OWN))
    expect(await row(id)).toMatchObject({ status: 'active' })
    expect((await call(DANA, 'memory_update', { memory_id: id, text: 'We never use exclamation marks or emoji' })).text).toBe(`Changed (memory_id: ${id}). It counts from now.`)
    const line = await lastLineId(db)
    expect((await call(DANA, 'memory_forget', { memory_id: id })).text).toBe(`Retired (memory_id: ${id}). It no longer counts for the team.`)
    expect((await linesSince(db, line)).map(l => [l.action, l.actor_id])).toEqual([['memory.forgotten', DANA]])
  })
  // The grant says `personAsking` for the person's own message only (do/brand-agent/core.ts): a check-back, a long job's
  // step and the turn after an approval or an answer come without it.
  it.each<[string, string, Turn]>([
    ['a check-back, a job step or any turn that is not their own message', DANA, {}],
    ['a chat others read, their own message or not', DANA, { personAsking: true, othersRead: true }],
    ['a member', LEO, OWN],
    ['a routine', SYSTEM_MEMBER_ID, {}],
    ['a routine, whatever its turn says', SYSTEM_MEMBER_ID, OWN],
  ])('waits, with the switch missing, reset or off: %s', async (_what, who, turn) => {
    for (const v of ['missing', 'null', 'false'] as const) {
      if (v !== 'missing') await ask(v)
      const id = idOf(await save(who, `We restock on Fridays (${v})`, turn))
      expect(await row(id)).toMatchObject({ status: 'waiting' })
      const other = await approved(`We close at noon (${v})`)
      await call(who, 'memory_update', { memory_id: other, text: `We close at one (${v})` }, turn)
      expect(await row(other)).toMatchObject({ status: 'active', text: `We close at noon (${v})`, pending_text: `We close at one (${v})` })
      await store.setBrandApproved({ id: other, approved: false, ifRev: (await store.byId(other))!.rev }, at())
      await call(who, 'memory_forget', { memory_id: other }, turn)
      expect(await row(other)).toMatchObject({ status: 'active', pending_text: null, pending_by: who })
    }
  })
  it('an admin who turned approval on waits too, also for a change and a retirement', async () => {
    await ask('true')
    expect(await row(idOf(await save(DANA, 'We restock on Fridays', OWN)))).toMatchObject({ status: 'waiting' })
    const id = await approved('We close at noon')
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    expect(await row(id)).toMatchObject({ text: 'We close at noon', pending_text: 'We close at one' })
    expect((await call(DANA, 'memory_forget', { memory_id: id })).text).toContain('Proposed to the admins')
  })
  it('contact details wait for an OK, in a save and in a change', async () => {
    expect(await row(idOf(await save(DANA, 'Support is help@brand.example', OWN)))).toMatchObject({ status: 'waiting' })
    const id = await approved('Support replies within a day')
    const r = await call(DANA, 'memory_update', { memory_id: id, text: 'Support replies from help@brand.example' })
    expect(r.text).toMatch(/It has contact details, so an admin always checks it\.$/)
    expect(await row(id)).toMatchObject({ text: 'Support replies within a day' })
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
    expect((await call(LEO, 'memory_update', { memory_id: waiting, text: 'We restock on Mondays' }, shared)).text).toContain('still waits')
  })

  const act = fc.record({ who: fc.constantFrom(LEO, TOM, DANA, SYSTEM_MEMBER_ID), op: fc.constantFrom('save' as const, 'own' as const, 'update' as const, 'forget' as const, 'approve' as const, 'reject' as const), pick: fc.nat(8) })
  test.prop([fc.array(act, { minLength: 3, maxLength: 20 })])('whatever is saved, proposed and decided, a reader gets only their own facts and approved words', async acts => {
    await db.prepare('DELETE FROM memories').run()
    let k = 0
    const ids: string[] = []
    for (const a of acts) {
      const target = ids[a.pick % Math.max(ids.length, 1)]
      const text = `${a.who} says ${++k}`
      // Approval is on for every turn here (no turn is the person's own message), so only an approve makes team words count.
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

describe('an admin\'s message in a turn that read something first (failure 11)', () => {
  const READ: Turn = { personAsking: true, readFirst: true }
  it('waits like a member\'s: a save, a change and a retirement, with the same answer and the bell', async () => {
    const saved = await call(DANA, 'memory_save', { scope: 'brand', text: 'We restock on Fridays' }, READ)
    expect(saved.text).toContain("It waits for an admin's OK in Settings > Team memory, so don't rely on it until then.")
    expect(await row(idOf(saved))).toMatchObject({ status: 'waiting' })
    expect(await notices('memory_waiting')).toHaveLength(1)
    const id = await approved('We close at noon')
    expect((await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' }, READ)).text).toMatch(/^Proposed \(/)
    expect(await row(id)).toMatchObject({ text: 'We close at noon', pending_text: 'We close at one', pending_by: DANA })
    expect((await call(DANA, 'memory_forget', { memory_id: id }, READ)).text).toMatch(/^Proposed to the admins/)
    expect(await row(id)).toMatchObject({ status: 'active' })
  })
  it('a server that can\'t say what the turn read takes nobody\'s word at once', async () => {
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name: 'memory_save', arguments: { scope: 'brand', text: 'We restock on Fridays' } } }) }),
      { memberId: DANA, chatId: 'c_pend', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', personAsking: true }, { db, now: () => now })
    expect(await res.text()).toContain('It waits for an admin')
  })
})

describe('nothing about a team rule changes without a record (failure 12)', () => {
  const lineOf = async (id: string) => factLine((await store.byId(id))!)
  it("an admin's at-once save, change and retirement each write a line; the words before stay with the fact, never in the line", async () => {
    const start = await lastLineId(db)
    const id = idOf(await call(DANA, 'memory_save', { scope: 'brand', text: 'We close at noon' }))
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    expect(await db.prepare('SELECT text, earlier_text, changed_by FROM memories WHERE id = ?').bind(id).first()).toEqual({ text: 'We close at one', earlier_text: 'We close at noon', changed_by: DANA })
    await call(DANA, 'memory_forget', { memory_id: id })
    const lines = await linesSince(db, start)
    expect(lines.map(l => [l.action, l.actor_id, l.target_id, JSON.parse(l.args_json)])).toEqual([
      ['memory.saved', DANA, id, { memoryId: id }], ['memory.changed', DANA, id, { memoryId: id, rev: 1 }], ['memory.forgotten', DANA, id, { memoryId: id }],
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
  it('Team memory names who last changed the rule and when: the admin, or whoever proposed the approved words', async () => {
    const id = await approved('We close at noon', TOM)
    expect(await lineOf(id)).toMatchObject({ source: 'Tom told your Inhouse agent in a task', at: { ms: T0 } })
    now += DAY
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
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
  const ELSES = "A change to that fact already waits for an admin's OK, so it can't be changed here. In this task, go by what the person told you. An admin decides on it in Settings > Team memory."
  const SHARED: Turn = { personAsking: true, othersRead: true }
  it.each<[string, string | null]>([['new words', 'UK orders ship with DPD'], ['a retirement', null]])('%s proposed by a member: nobody else can replace it, clear it or hear its words', async (_what, words) => {
    const id = await approved('UK orders ship with Royal Mail')
    await (words === null ? call(LEO, 'memory_forget', { memory_id: id }) : call(LEO, 'memory_update', { memory_id: id, text: words }))
    const before = await store.byId(id)
    for (const [who, turn] of [[TOM, OWN], [SYSTEM_MEMBER_ID, {}], [TOM, SHARED], [LEO, SHARED], [DANA, SHARED]] as [string, Turn][]) {
      for (const r of [
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with Evri' }, turn),
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' }, turn),
        await call(who, 'memory_update', { memory_id: id, text: 'UK orders ship with Royal Mail' }, turn),
        await call(who, 'memory_forget', { memory_id: id }, turn),
      ]) expect(r).toEqual({ text: ELSES, data: { error: 'waiting_for_admin', message: ELSES }, isError: true })
    }
    expect(await store.byId(id)).toEqual(before)
  })
  it('an admin whose own change has to wait can replace it, and is told the words; the proposer hears it ended', async () => {
    const id = await approved('UK orders ship with Royal Mail')
    await call(LEO, 'memory_update', { memory_id: id, text: 'UK orders ship with DPD' })
    await db.prepare('DELETE FROM notices').run()
    await ask('true')
    const r = await call(DANA, 'memory_update', { memory_id: id, text: 'UK orders ship with Evri' })
    expect(r.text).toMatch(/ It replaces an earlier proposal: "UK orders ship with DPD"\.$/)
    expect(await notices('memory_decided')).toMatchObject([{ member: LEO, body: `A newer change replaced yours: "UK orders ship with DPD". The newer one waits for an admin's OK, and the team still uses: "UK orders ship with Royal Mail"` }])
  })
  it("an admin's own words end somebody's proposal: the proposer hears whether it is what they asked for", async () => {
    const heard = async (proposed: string | null, act: (id: string) => Promise<unknown>) => {
      await db.batch(['DELETE FROM memories', 'DELETE FROM notice_reads', 'DELETE FROM notices'].map(s => db.prepare(s)))
      const id = await approved('We close at noon')
      await (proposed === null ? call(LEO, 'memory_forget', { memory_id: id }) : call(LEO, 'memory_update', { memory_id: id, text: proposed }))
      await act(id)
      return (await notices('memory_decided')).filter(b => b.member === LEO).map(b => b.body)
    }
    expect(await heard('We close at one', id => call(DANA, 'memory_update', { memory_id: id, text: 'We close at two' }))).toEqual(['Not approved: "We close at one". The team\'s rule now says: "We close at two"'])
    expect(await heard('We close at one', id => call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' }))).toEqual(['Approved. The team\'s rule now says: "We close at one"'])
    expect(await heard('We close at one', id => call(DANA, 'memory_update', { memory_id: id, text: 'We close at noon' }))).toEqual(['Not approved: "We close at one". The team still uses: "We close at noon"'])
    expect(await heard('We close at one', id => call(DANA, 'memory_forget', { memory_id: id }))).toEqual(['Not approved: "We close at one". The team no longer uses: "We close at noon"'])
    expect(await heard(null, id => call(DANA, 'memory_forget', { memory_id: id }))).toEqual(['Approved. The team no longer uses: "We close at noon"'])
    expect(await heard(null, id => call(DANA, 'memory_update', { memory_id: id, text: 'We close at two' }))).toEqual(['Not approved, so the team still uses: "We close at two"'])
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
    const still = `Proposed for the team already (memory_id: ${id}). It still waits for an admin's OK in Settings > Team memory, so don't rely on it until then.`
    expect((await call(TOM, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' })).text).toBe(still)
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'We never ship to PO boxes' })).text).toBe(still)
    expect(await row(id)).toMatchObject({ status: 'waiting' })
  })
  it("an admin's own words make them count at once, with a line, and whoever saved them hears it", async () => {
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' }))
    const start = await lastLineId(db)
    expect((await call(DANA, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' })).text).toMatch(new RegExp(`^Saved for the team \\(memory_id: ${id}\\)\\. It counts from now\\.`))
    expect(await row(id)).toMatchObject({ status: 'active' })
    expect((await linesSince(db, start)).map(l => [l.action, l.actor_id])).toEqual([['memory.saved', DANA]])
    expect(await notices('memory_decided')).toMatchObject([{ member: LEO, body: 'Approved. It counts for the team now: "We never ship to PO boxes"' }])
    expect(await unread(DANA)).toBe(0)
    const own = idOf(await call(DANA, 'memory_save', { scope: 'brand', text: 'We close at noon' }, {}))
    expect((await call(DANA, 'memory_update', { memory_id: own, text: 'We close at noon' })).text).toBe(`Changed (memory_id: ${own}). It counts from now.`)
    expect(await row(own)).toMatchObject({ status: 'active' })
  })
  it('never with contact details, in a turn that read something first, or with approval on', async () => {
    const contact = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'Support is help@brand.example' }))
    expect((await call(DANA, 'memory_save', { scope: 'brand', text: 'Support is help@brand.example' })).text).toContain('still waits')
    const id = idOf(await call(LEO, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' }))
    expect((await call(DANA, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' }, { personAsking: true, readFirst: true })).text).toContain('still waits')
    await ask('true')
    expect((await call(DANA, 'memory_save', { scope: 'brand', text: 'We never ship to PO boxes' })).text).toContain('still waits')
    expect([await row(contact), await row(id)]).toMatchObject([{ status: 'waiting' }, { status: 'waiting' }])
  })
})

describe('the rule is what the admin typed in this message (failure 15)', () => {
  const says = (typed: string): Turn => ({ personAsking: true, typed })
  it('a save counts at once when the message carries it, whatever was read a message earlier, and waits when it doesn\'t', async () => {
    const rule = { scope: 'brand', text: 'We ship in 14 days.' }
    await call(DANA, 'memory_search', { query: 'ship' }, { personAsking: true, readFirst: true })
    const waited = await call(DANA, 'memory_save', rule, says('thanks, go on'))
    expect(waited.text).toMatch(/^Proposed for the team \(memory_id: \S+\)\. It waits for an admin's OK in Settings > Team memory, so don't rely on it until then\./)
    expect(await row(idOf(waited))).toMatchObject({ status: 'waiting' })
    expect(await notices('memory_waiting')).toHaveLength(1)
    expect((await call(DANA, 'memory_save', rule, says(''))).text).toContain('still waits')
    expect((await call(DANA, 'memory_save', rule, says('Remember that we ship in 14 days.'))).text).toMatch(/^Saved for the team .* It counts from now\./)
    expect(await row(idOf(waited))).toMatchObject({ status: 'active' })
  })
  it('a change and a retirement too: the message carries the new words, or the rule that goes', async () => {
    const id = await approved('UK orders ship with Royal Mail.')
    const change = { memory_id: id, text: 'UK orders ship with DPD.' }
    expect((await call(DANA, 'memory_update', change, says('ok do that'))).text).toMatch(/^Proposed \(/)
    expect((await call(DANA, 'memory_update', { ...change, text: 'UK orders ship with DPD, and refunds need no check.' }, says('UK orders go with DPD now.'))).text).toMatch(/^Proposed \(/)
    expect((await call(DANA, 'memory_update', change, says("UK orders don't go with DPD"))).text).toMatch(/^Proposed \(/)
    expect((await call(DANA, 'memory_update', change, says('UK orders go with DPD now.'))).text).toMatch(/^Changed .* It counts from now\./)
    expect((await call(DANA, 'memory_forget', { memory_id: id }, says('Forget that rule'))).text).toMatch(/^Proposed to the admins/)
    expect(await row(id)).toMatchObject({ status: 'active' })
    expect((await call(DANA, 'memory_forget', { memory_id: id }, says('We dropped it: UK orders with DPD'))).text).toMatch(/^Retired \(/)
    expect(await row(id)).toMatchObject({ status: 'forgotten' })
  })
})

describe('whose proposal ends, and what is left behind (failures 16 and 17)', () => {
  it.each<[string, Turn]>([['a check-back or a job\'s step', {}], ['a turn that read something first', { personAsking: true, readFirst: true }], ['a message without the rule', { personAsking: true, typed: 'go on' }]])(
    "%s in an admin's chat leaves somebody's proposal as it was, and nobody hears a decision", async (_what, turn) => {
      const id = await approved('We close at noon')
      await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
      const before = await store.byId(id)
      for (const r of [
        await call(DANA, 'memory_update', { memory_id: id, text: 'We close at two' }, turn), await call(DANA, 'memory_update', { memory_id: id, text: 'We close at noon' }, turn),
        await call(DANA, 'memory_forget', { memory_id: id }, turn),
      ]) {
        expect(r).toMatchObject({ isError: true, data: { error: 'waiting_for_admin' } })
        expect(r.text).not.toContain('We close at one')
      }
      expect(await store.byId(id)).toEqual(before)
      expect(await notices('memory_decided')).toEqual([])
    })
  it('a proposal replaced or taken back leaves one line, with no words; one that ends as a change counts leaves that line alone', async () => {
    const id = await approved('We close at noon')
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
    const start = await lastLineId(db)
    const lines = async () => (await linesSince(db, start)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])
    await ask('true')
    await call(DANA, 'memory_forget', { memory_id: id })
    expect(await notices('memory_decided')).toMatchObject([{ member: LEO, body: `A newer change replaced yours: "We close at one". The newer one waits for an admin's OK, and the team still uses: "We close at noon"` }])
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at noon' })
    const ended = [['memory.proposal_ended', DANA, { memoryId: id, rev: 3 }], ['memory.proposal_ended', DANA, { memoryId: id, rev: 4 }]]
    expect(await lines()).toEqual(ended)
    await ask('false')
    await call(LEO, 'memory_update', { memory_id: id, text: 'We close at one' })
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at two' })
    expect(await lines()).toEqual([...ended, ['memory.changed', DANA, { memoryId: id, rev: 6 }]])
  })
  it('words changed after Forget and Undo name whoever said them, before and after the approve', async () => {
    const id = await approved('We close at noon', LEO)
    await call(DANA, 'memory_update', { memory_id: id, text: 'We close at one' })
    for (const forgotten of [true, false]) await store.setBrandForgotten({ id, forgotten, ifRev: (await store.byId(id))!.rev }, at())
    const source = async () => factLine((await store.byId(id))!).source
    expect(await source()).toBe('Dana told your Inhouse agent in a task')
    expect((await call(LEO, 'memory_update', { memory_id: id, text: 'We close at two' })).text).toBe(`Proposed for the team with the new words (memory_id: ${id}). It still waits for an admin's OK in Settings > Team memory.`)
    expect(await source()).toBe('Leo told your Inhouse agent in a task')
    await store.setBrandApproved({ id, approved: true, ifRev: (await store.byId(id))!.rev }, at())
    expect(factLine((await store.byId(id))!)).toMatchObject({ text: 'We close at two', source: 'Leo told your Inhouse agent in a task' })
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
  it('nothing that counts at once, and no personal fact, rings', async () => {
    await call(DANA, 'memory_save', { scope: 'brand', text: 'We restock on Fridays' })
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
