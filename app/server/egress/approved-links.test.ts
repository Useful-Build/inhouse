// Addresses in the team facts an admin approved, end to end: the memory store's own facts and audit lines, the real address
// check, and an answer through `/events/`. Ways it can fail, written first:
//  1. an address an admin approved is removed from an answer because the fact's words were read as the brand's data;
//  2. one is kept that no admin pressed Approve on: a waiting or rejected fact's, words proposed beside an approved fact,
//     a personal fact's, or a fact's since retired or changed;
//  3. an address that only resembles an approved one is kept (longer, shorter, another query, case or scheme);
//  4. the page a waiting answer sends an admin to is taken out of an answer;
//  5. a failed read of the facts keeps an address, or loses the push for good.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../shared/protocol/index.ts'
import { handleMcp } from '../mcp/server/index.ts'
import { memoryStore } from '../mcp/tools/memory/store.ts'
import { LINK_REMOVED } from './answer-links.ts'
import { handleEgress } from './index.ts'
import { taintStore } from './taint.ts'
import { egressRequest, GRANT, harness } from './testing/harness.ts'

const db = env.DB
const memory = memoryStore({ db })
const taint = taintStore(db, 'approved-links-test-hash-key-01234', () => 1_800_000_000_000)
const ADMIN = 'm_alinks_admin'
const LEO = 'm_alinks_leo'
const LINK = 'https://forms.brand.example/returns/8f14e45f-ceea-467f-a0e6-6b2a4c1d9e11?form=20418833'
let clock = 1_700_000_000_000
let n = 0
const at = () => ({ actorId: ADMIN, requestId: `r-${++n}`, nowMs: ++clock })

async function saved(text: string, over: { memberId?: string; scope?: 'brand' | 'person' } = {}) {
  const r = await memory.save({ memberId: LEO, scope: 'brand', text, chatId: null, nowMs: ++clock, requestId: `r-${++n}`, ...over })
  if (!('saved' in r)) throw new Error(JSON.stringify(r))
  // The agent read the fact, so its words are the brand's data to the address check.
  await taint.capture(JSON.stringify({ text }), { route: 'mcp' })
  return r.saved
}
const press = async (id: string, approved = true) => {
  const rev = (await memory.byId(id))!.rev
  expect(await memory.setBrandApproved({ id, approved, ifRev: rev }, at())).toHaveProperty('ok')
}
async function answered(text: string, over: Parameters<typeof harness>[0] = {}) {
  const h = await harness({ answerUrlLeaks: (url, written) => taint.checkUrl(url, written), approvedFacts: a => memory.approvedTexts(a), ...over })
  h.rpc.ingestAnswer = { ackSeq: 1, stop: false }
  const event = { runId: GRANT.turnId, seq: 1, type: 'sdk', truncated: false, message: { type: 'assistant', session_id: 's1', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text }] } } } as RunEvent
  const res = await handleEgress(egressRequest('/events/', { body: { turnId: GRANT.turnId, events: [event] } }), h.deps, { captureTaint: async () => undefined })
  if (res.status !== 200) return { status: res.status, text: null, logs: h.logs }
  const [, got] = h.rpc.callsOf('ingest').at(-1)!.args as [string, Extract<RunEvent, { type: 'sdk' }>[]]
  return { status: 200, text: (got[0]!.message.message as { content: { text: string }[] }).content[0]!.text, logs: h.logs }
}

beforeAll(async () => {
  const add = (id: string, role: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', 'X', 1)").bind(id, role)
  await db.batch([add(ADMIN, 'admin'), add(LEO, 'member')])
})
beforeEach(async () => { await db.batch(['DELETE FROM memories', 'DELETE FROM egress_taint'].map(s => db.prepare(s))) })

describe('an address in an approved team fact', () => {
  it('is kept in an answer, bare or as a link, exactly as it is spelled in the fact (failure 1)', async () => {
    const f = await saved(`Returns start at ${LINK}.`)
    expect((await answered(`Start here: ${LINK}`)).text, 'before the approve').toBe(`Start here: ${LINK_REMOVED}`)
    await press(f.id)
    expect((await answered(`Start here: ${LINK} or [the form](${LINK}).`)).text).toBe(`Start here: ${LINK} or [the form](${LINK}).`)
  })

  it('is removed when it only resembles the approved one (failure 3)', async () => {
    await press((await saved(`Returns start at ${LINK}.`)).id)
    for (const other of [`${LINK}1`, LINK.slice(0, -1), `${LINK}&to=20418833`, `${LINK}#20418833`, LINK.replace('https:', 'http:'), LINK.replace('forms.', 'Forms.'), LINK.replace('brand.example', 'brand.example.other.example')]) {
      expect((await answered(`See ${other} now`)).text, other).toBe(`See ${LINK_REMOVED} now`)
    }
  })

  it('counts only while an admin\'s press stands behind the words that count now (failure 2)', async () => {
    const removed = async (why: string) => expect((await answered(`See ${LINK} now`)).text, why).toBe(`See ${LINK_REMOVED} now`)
    const kept = async (why: string) => expect((await answered(`See ${LINK} now`)).text, why).toBe(`See ${LINK} now`)
    const own = await saved(`The form is ${LINK}`, { memberId: ADMIN })
    await removed("an admin's own words, not approved yet")
    await saved(`Leo uses ${LINK}`, { scope: 'person' })
    await removed('a personal fact')
    await memory.setBrandForgotten({ id: own.id, forgotten: true, ifRev: 1 }, at())

    const f = await saved('Returns start at the front desk')
    await press(f.id)
    const change = (text: string) => memory.update({ memberId: LEO, id: f.id, text, nowMs: ++clock, requestId: `r-${++n}` })
    expect(await change(`Returns start at ${LINK}`)).toHaveProperty('proposed')
    await removed('words only proposed')
    await press(f.id, false)
    await removed('a rejected change')
    await change(`Returns start at ${LINK}`)
    await press(f.id)
    await kept('the change approved')
    // A later proposal, waiting or rejected, leaves the approved words and the press behind them.
    await change('Returns start by phone')
    await kept('another change waits')
    await press(f.id, false)
    await kept('and was rejected')
    await memory.setBrandForgotten({ id: f.id, forgotten: true, ifRev: (await memory.byId(f.id))!.rev }, at())
    await removed('retired')
  })

  it('the link a waiting answer gives an admin is kept: a page of the app, with no web address to check (failure 4)', async () => {
    const res = await handleMcp(new Request('http://egress.internal/mcp/', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_save', arguments: { scope: 'brand', text: 'We restock on Fridays' } } }) }),
      { memberId: ADMIN, chatId: 'c_alinks', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', personAsking: true }, { db, now: () => ++clock })
    const told = /Tell the person: "([^"]+)"/.exec(((await res.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text)![1]!
    expect(told).toBe('You can approve it here: [Settings > Team memory](#/settings/team-memory).')
    let checked = 0
    expect((await answered(told, { answerUrlLeaks: async () => (checked++, true) })).text).toBe(told)
    expect(checked).toBe(0)
  })

  it('a failed read of the facts is logged and the address checked like any other; a transient one fails the push (failure 5)', async () => {
    await press((await saved(`Returns start at ${LINK}`)).id)
    const down = await answered(`See ${LINK} now`, { approvedFacts: async () => { throw new Error('D1_ERROR: unavailable') } })
    expect(down.text).toBe(`See ${LINK_REMOVED} now`)
    expect(down.logs).toContainEqual({ event: 'answer_link_check_failed', error: 'Error', count: 1, runner: 'runner-0' })
    expect((await answered(`See ${LINK} now`, { approvedFacts: async () => { throw new Error('D1_ERROR: Network connection lost.') } })).status).toBe(500)
  })
})
