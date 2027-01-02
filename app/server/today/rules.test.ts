// The team's rules in the store check, over the migrated test D1: the real routes, tick, `routineEnd` and Today store.
// Ways it can fail, written first:
//  1. a kind the turn found leaves Today without a word: a rule left it out and no line, card or unread kind says so;
//  2. an entry for a rule the slot wasn't made with, or used on another kind, takes a card away, or an earlier card with it;
//  3. a kind left out whole reads as clear on the receipt, or as fixed;
//  4. a rule added or removed after a slot was made changes that slot's text (the BrandAgent refuses a changed re-submit),
//     or a removed rule is still in the next slot;
//  5. a product rule leaves out a SKU it doesn't name, or a card with one more SKU on it, listed or only counted;
//  6. a member's words reach the turn as more than one quoted line, or the door takes a line break or a hidden character;
//  7. a route answers a service token, a second press makes a second rule, the cap doesn't hold, a change writes no audit
//     or Activity line or two, or a removed rule is still listed;
//  8. why a card isn't a problem isn't kept, is kept for another set-aside, or outlives its Undo;
//  9. an Undo leaves the rule saved with the dismissal in place, or takes one that wasn't saved with it.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { AddCheckRuleSchema } from '../../shared/contract/check-rules.ts'
import { KIND_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { CHECK_RULES_MAX, leftOutLine } from '../../shared/contract/today-reasons.ts'
import { TodayAnswerSchema } from '../../shared/contract/today.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { routes } from '../routes.ts'
import { FakeScheduler, MIN, at, db, fresh, harness, insertRoutine, routine, setZone, slotsOf } from '../routines/test-kit.ts'
import { RETRY_MS } from '../routines/tick.ts'
import { runNow } from '../routines/store.ts'
import { checkRuleStore } from './rules-store.ts'
import { cardLeftOut, rulesBlock, skusLeftOut } from './rules.ts'
import type { PinnedRule } from './rules.ts'
import { todayStore } from './store.ts'
import { DAY, ROUTINE, SHOPIFY, addSlot } from './test-kit.ts'

const MEMBER = 'm_rules_member'
const ADMIN = 'm_rules_admin'
const NOW = at('2026-06-01T15:00:00Z')
const RED = '#b23c22'
/** What the turn can find with the store alone connected. Low stock is the server's own, held in server/stock/check.test.ts. */
const STORE_KINDS = KIND_KEYS.filter(k => k !== 'low-stock' && PROBLEM_KINDS[k].tools.length === 1 && PROBLEM_KINDS[k].tools[0] === 'shopify')

const rule = (n: number, kind: ProblemKey, words = 'preorders', skus: string[] = []): PinnedRule => ({ id: `cr_${String(n).padStart(22, 'A')}`, kind, words, skus })
const item = (key: ProblemKey, over: Record<string, unknown> = {}) => ({
  key, sev: PROBLEM_KINDS[key].sevs[0], area: PROBLEM_KINDS[key].area, title: `Title of ${key}`, sub: 'sub', cost: null, costNote: '', next: 'Do the next thing',
  found: [['Count', '4']], sources: [{ n: '#1042', text: 'x' }], since: null, ...over,
})
const result = (keys: readonly ProblemKey[], over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items: keys.map(k => item(k)), leads: [], more: [], ignored: [], ...over })
const today = async () => TodayAnswerSchema.parse(await todayStore({ db }).read(NOW))

const scheduler = new FakeScheduler()
/** A check of today made with `rules`, ended with what its turn handed back. */
async function check(rules: readonly PinnedRule[], structured: unknown, claimed = '2026-06-01T10:00:00Z'): Promise<string> {
  // The day's own check first; any later one is a Run now, as many as a test makes.
  const s = await addSlot({ claimed: at(claimed), kind: (await db.prepare('SELECT 1 FROM routine_slots').first()) === null ? 'scheduled' : 'manual' })
  await db.prepare('UPDATE routine_slots SET submit_json = ? WHERE slot_key = ?').bind(JSON.stringify(rules.length > 0 ? { rules } : {}), s.key).run()
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: 'c', outcome: 'done', failure: null, structuredOutput: structured }
  const none = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
  await routineEnd({ id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: 0, payload, attempts: 0 }, {
    nowMs: at(claimed) + 3 * MIN, env: { DB: db, HUB: SHOPIFY, HUB_CONNECT: none } as unknown as Env, scheduler, agent: { changed: () => {}, flushTurn: async () => true },
  })
  return s.key
}

beforeAll(async () => {
  const m = (id: string, role: string) => db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 1)").bind(id, role, `Name of ${id}`)
  await db.batch([m(MEMBER, 'member'), m(ADMIN, 'admin')])
})
const clear = () => db.batch(['today_aside', 'today_items', 'tool_calls', 'routine_slots', 'check_rules', 'notice_reads', 'notices'].map(t => db.prepare(`DELETE FROM ${t}`)))
beforeEach(clear)

describe('what a check left out for a rule', () => {
  it('is counted on Today, is never clear on the receipt, and is in the run\'s report (failures 1 and 3)', async () => {
    const key = await check([rule(1, 'late-orders')], result(['oversold'], { ignored: [{ rule: 1, kind: 'late-orders', count: 2, sev: RED }] }))
    const t = await today()
    expect(t.items.map(p => p.title)).toEqual(['Title of oversold'])
    expect(t.leftOut).toEqual([{ rule: rule(1, 'late-orders').id, kind: 'late-orders', count: 2, sev: RED }])
    expect(t.receipt!.find(r => r.key === 'late-orders')!.state).toBe('notRead')
    expect(t.receipt!.find(r => r.key === 'unpaid-orders')!.state).toBe('clear')
    const row = await db.prepare('SELECT failure, report_text FROM routine_slots WHERE slot_key = ?').bind(key).first<{ failure: string | null; report_text: string }>()
    expect(row!.failure).toBeNull()
    expect(row!.report_text).toContain('Left out by your rule: 2 urgent late orders')
  })

  it('a kind it still found keeps its card, beside the line for the rest', async () => {
    await check([rule(1, 'late-orders')], result(['late-orders'], { ignored: [{ rule: 1, kind: 'late-orders', count: 1, sev: '#b97a14' }] }))
    const t = await today()
    expect(t.items.map(p => p.title)).toEqual(['Title of late-orders'])
    expect([t.leftOut!.length, t.receipt!.find(r => r.key === 'late-orders')!.state]).toEqual([1, 'found'])
  })

  it('an entry for a rule it wasn\'t given makes the kind unread: the earlier card stays and Today says so (failure 2)', async () => {
    await check([], result(['late-orders']))
    for (const [rules, ignored] of [
      [[], [{ rule: 1, kind: 'late-orders', count: 4, sev: RED }]],
      [[rule(1, 'unpaid-orders')], [{ rule: 1, kind: 'late-orders', count: 4, sev: RED }]],
      [[rule(1, 'late-orders')], [{ rule: 2, kind: 'late-orders', count: 4, sev: RED }]],
    ] as const) {
      await check(rules, result([], { ignored }), '2026-06-01T12:00:00Z')
      const t = await today()
      expect(t.items.map(p => p.title)).toEqual(['Title of late-orders', expect.stringContaining("couldn't read everything: orders")])
      expect(t.leftOut).toEqual([])
    }
  })

  it('a card a product rule covers whole leaves with its line even when the turn hands it back; one more SKU keeps it (failure 5)', async () => {
    const mugs = rule(1, 'oversold', 'seasonal products', ['MUG-01', 'MUG-02'])
    const low = (skus: string[]) => ({ ...result([]), items: [item('oversold', { found: [['SKUs', String(skus.length)]], sources: skus.map(n => ({ n, text: 'x' })) })] })
    await check([mugs], low(['MUG-01', 'MUG-02']))
    const gone = await today()
    expect([gone.items, gone.leftOut]).toEqual([[], [{ rule: mugs.id, kind: 'oversold', count: 2, sev: PROBLEM_KINDS['oversold'].sevs[0] }]])
    await check([mugs], low(['MUG-01', 'CAP-09']), '2026-06-01T12:00:00Z')
    const kept = await today()
    expect([kept.items.map(p => p.title), kept.leftOut]).toEqual([['Title of oversold'], []])
  })

  it('a red card that covers more than it lists stays, though a rule names all it lists (failure 5)', async () => {
    const tee = rule(1, 'out-of-stock', 'seasonal products', ['TEE-S'])
    const sold = { ...result([]), items: [item('out-of-stock', { title: '4 products sold out', number: 4, sources: [{ n: 'TEE-S', text: 'x' }] })] }
    await check([tee], sold)
    const t = await today()
    expect([t.items.map(p => p.title), t.leftOut]).toEqual([['4 products sold out'], []])
  })

  // What a turn may hand back for each kind: a card, an entry for one of the rules (its own, another's, or none it was
  // given), both, or nothing. Whatever it named is on Today: as a card, in the line, or as a kind the check couldn't read.
  const Says = fc.constantFrom('nothing', 'card', 'left out', 'both', 'left out, wrong rule', 'left out, no such rule')
  test.prop([fc.record(Object.fromEntries(STORE_KINDS.map(k => [k, Says])) as Record<ProblemKey, typeof Says>), fc.uniqueArray(fc.constantFrom(...STORE_KINDS), { maxLength: 6 })], { numRuns: runs('default') })(
    'no kind a turn named leaves Today without its line (failure 1)', async (says, ruled) => {
      await clear()
      const rules = ruled.map((k, i) => rule(i + 1, k, 'x', PROBLEM_KINDS[k].area === 'Stock' ? ['NOT-ON-A-CARD'] : []))
      const ignored: { rule: number; kind: ProblemKey; count: number; sev: string }[] = []
      for (const kind of STORE_KINDS) {
        const own = ruled.indexOf(kind) + 1
        const other = rules.findIndex(r => r.kind !== kind) + 1
        const n = says[kind] === 'left out, no such rule' ? rules.length + 1 : says[kind] === 'left out, wrong rule' ? other || rules.length + 1 : own || rules.length + 1
        if (says[kind] !== 'nothing' && says[kind] !== 'card') ignored.push({ rule: n, kind, count: 2, sev: PROBLEM_KINDS[kind].sevs[0] })
      }
      await check(rules, result(STORE_KINDS.filter(k => says[k] === 'card' || says[k] === 'both'), { ignored }))
      const t = await today()
      const line = leftOutLine(t.leftOut!)
      for (const kind of STORE_KINDS.filter(k => says[k] !== 'nothing')) {
        const card = t.items.some(p => p.leaveOut?.kind === kind || p.title === `Title of ${kind}`)
        const said = t.leftOut!.some(l => l.kind === kind)
        const state = t.receipt!.find(r => r.key === kind)!.state
        expect(card || said || state === 'notRead', kind).toBe(true)
        if (!card) expect(state, kind).toBe('notRead')
        if (said) expect(rules.some(r => r.kind === kind)).toBe(true)
        if (said && PROBLEM_KINDS[kind].sevs[0] === RED) expect(line!.urgent).toBe(true)
      }
      // A kind it couldn't tell apart leaves the run incomplete, and Today says so.
      const refused = ignored.some(e => rules[e.rule - 1]?.kind !== e.kind)
      expect(t.items.some(p => p.title.includes("couldn't read everything"))).toBe(refused)
    })
})

describe('the rules a slot is made with (failure 4)', () => {
  const SIX = at(`${DAY}T10:00:00Z`)
  const who = { actorId: MEMBER, requestId: 'r-rules', nowMs: 1 }
  const store = checkRuleStore({ db })
  beforeEach(async () => {
    await fresh()
    await setZone('America/New_York')
    await insertRoutine(routine({ id: ROUTINE, origin: 'system', kind: 'morning_check', prompt_ref: 'morning-check', need: 0, creator_id: 'm_system', checked_until_ms: SIX - MIN }))
  })
  const add = async (kind: ProblemKey, words: string) => {
    const r = await store.add({ kind, words, skus: [] }, who)
    if (!('ok' in r)) throw new Error('not added')
    return r.ok.rule
  }

  it('stay as they were for a re-submit, and a removed rule stops at the next check', async () => {
    const h = harness()
    const pre = await add('late-orders', 'preorders')
    h.runs.refuse = () => ({ refused: { code: 'unavailable', reason: 'pool_full' } })
    await h.tick(SIX)
    const [waiting] = await slotsOf(ROUTINE)
    expect(waiting.prompt_text).toContain('\nRule 1, late-orders only: leave out "preorders"\n')
    // The instructions a rule sits under, then the clock: nothing a member wrote comes last.
    expect(waiting.prompt_text.split('\n\n').at(-1)).toBe(`Now: ${new Date(SIX).toISOString()}`)
    await store.remove(pre.id, who)
    await add('unpaid-orders', 'test orders')
    h.runs.refuse = undefined
    await h.tick(SIX + RETRY_MS)
    const [started] = await slotsOf(ROUTINE)
    expect([started.state, started.prompt_text, started.submit_json]).toEqual(['started', waiting.prompt_text, waiting.submit_json])
    expect(h.runs.byChat(started.chat_id)!.submit.input.text).toBe(waiting.prompt_text)

    await db.prepare("UPDATE routine_slots SET state = 'ended' WHERE slot_key = ?").bind(started.slot_key).run()
    await h.tick(SIX + 24 * 60 * MIN)
    const next = (await slotsOf(ROUTINE)).at(-1)!
    expect(next.prompt_text).toContain('Rule 1, unpaid-orders only: leave out "test orders"')
    expect(next.prompt_text).not.toContain('preorders')
  })

  it("a Run now follows them too, and with no rule the turn's text says nothing of rules", async () => {
    const slot = async (n: number) => {
      const r = await runNow(db, ROUTINE, `rules-now-${n}`, { ...who, nowMs: SIX + n * MIN })
      if (!('ok' in r)) throw new Error('no slot')
      await db.prepare("UPDATE routine_slots SET state = 'ended' WHERE slot_key = ?").bind(r.ok.slot_key).run()
      return r.ok
    }
    const plain = await slot(1)
    expect([plain.prompt_text.includes("The team's rules"), 'rules' in JSON.parse(plain.submit_json)]).toEqual([false, false])
    const pre = await add('late-orders', 'preorders')
    const ruled = await slot(2)
    expect(ruled.prompt_text).toContain('leave out "preorders"')
    expect(JSON.parse(ruled.submit_json).rules).toEqual([{ id: pre.id, kind: 'late-orders', words: 'preorders', skus: [] }])
  })
})

describe('the block the turn reads (failure 6)', () => {
  test.prop([fc.string({ unit: 'binary', minLength: 1, maxLength: 80 })], { numRuns: runs('default') })('keeps a member\'s words inside one quoted line of ours', words => {
    const body = AddCheckRuleSchema.safeParse({ kind: 'late-orders', words, skus: [] })
    fc.pre(body.success)
    const lines = rulesBlock([rule(1, 'late-orders', body.data!.words)]).split(/\r\n|[\n\r\u2028\u2029]/)
    expect(lines).toHaveLength(4)
    expect(lines[1]).toBe(`Rule 1, late-orders only: leave out ${JSON.stringify(body.data!.words)}`)
  })
  it.each(['one\ntwo', 'one\rtwo', 'a\u2028b', 'a\u0000b', 'a\u200bb', 'a\u202eb', '   ', '', 'x'.repeat(81)])('the door refuses %j', words => {
    expect(AddCheckRuleSchema.safeParse({ kind: 'late-orders', words, skus: [] }).success).toBe(false)
  })
})

describe('the SKUs a rule leaves out (failure 5)', () => {
  const Sku = fc.constantFrom('A', 'B', 'C', 'D', 'E')
  const Rules = fc.array(fc.record({ kind: fc.constantFrom('low-stock' as const, 'oversold' as const), skus: fc.uniqueArray(Sku, { minLength: 1 }) }), { maxLength: 4 })
    .map(rs => rs.map((r, i) => rule(i + 1, r.kind, 'x', r.skus)))
  test.prop([Rules, fc.array(Sku, { maxLength: 8 })], { numRuns: runs('default') })('are those a rule of the kind names, each counted once', (rules, skus) => {
    const out = skusLeftOut(rules, 'low-stock', skus)
    const named = new Set(rules.filter(r => r.kind === 'low-stock').flatMap(r => r.skus))
    expect(out.flatMap(o => o.skus).sort()).toEqual([...new Set(skus)].filter(s => named.has(s)).sort())
    for (const o of out) for (const s of o.skus) expect(rules.find(r => r.id === o.rule)!.skus).toContain(s)
  })
  it.each(['low-stock', 'out-of-stock', 'oversold'] as const)('a %s card goes only when it says how many SKUs it covers and lists them all', kind => {
    const all = [rule(1, kind, 'x', ['A', 'B'])]
    const sev = PROBLEM_KINDS[kind].sevs[0]
    const card = (over: { found?: string[][]; number?: number | null } = {}) => ({ key: kind, sev, sources: [{ n: 'A' }, { n: 'B' }], found: [['SKUs', '2']], number: 2, ...over })
    expect(cardLeftOut(all, card())).toEqual([{ rule: all[0].id, kind, count: 2, sev }])
    for (const found of [[], [['Count', '2']], [['SKUs', '3']], [['SKUs', 'about 2']], [['SKUs', '2'], ['SKUs', '5']]]) expect(cardLeftOut(all, card({ found })), JSON.stringify(found)).toBeNull()
    // Only sold out counts products: units short and days left say nothing of how many SKUs there are.
    for (const number of [3, null]) expect(cardLeftOut(all, card({ number })) === null, String(number)).toBe(kind === 'out-of-stock')
  })
  it('the turn is told to say so only when a rule names SKUs', () => {
    expect(rulesBlock([rule(1, 'late-orders')])).not.toContain('SKUs"')
    expect(rulesBlock([rule(1, 'oversold', 'x', ['A'])])).toContain('its first `found` row is ["SKUs", how many different SKUs it covers in all, as a plain number]')
  })
})

describe('the routes (rows 191 to 193, and 58 for the reason)', () => {
  let calls = 0
  const person = (memberId: string, role: 'member' | 'admin'): Principal => ({ kind: 'person', memberId, role, subject: `s-${memberId}`, requestId: `req-${++calls}`, expMs: Number.MAX_SAFE_INTEGER })
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
  async function send(principal: Principal, method: string, path: string, body?: unknown) {
    const parts: ApiParts = { authenticate: async () => ({ principal }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
    const res = await api(parts, new Request(`http://brand.localhost:8787${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), Origin: 'http://brand.localhost:8787' },
    }), env, ctx, 'req-test')
    return { status: res.status, body: (res.status === 204 ? null : await res.json()) as Record<string, unknown> | null }
  }
  const PRE = { kind: 'late-orders', words: 'preorders', skus: [] }
  const activity = async () => (await db.prepare("SELECT template, actor_id FROM activity_lines WHERE source = 'check-rule' ORDER BY rowid").all<{ template: string; actor_id: string }>()).results.map(r => [r.template, r.actor_id])
  const list = async () => ((await send(person(MEMBER, 'member'), 'GET', '/api/today/rules')).body as { rules: { id: string; words: string }[] }).rules

  it('a Member adds one and an Admin removes it, each with one audit and one Activity line, pressed twice or not', async () => {
    await db.prepare("DELETE FROM activity_lines WHERE source = 'check-rule'").run()
    const before = await lastLineId(db)
    const made = await send(person(MEMBER, 'member'), 'POST', '/api/today/rules', PRE)
    const again = await send(person(ADMIN, 'admin'), 'POST', '/api/today/rules', PRE)
    expect([made.status, made.body]).toEqual([200, { rule: expect.objectContaining({ ...PRE, by: MEMBER }), added: true }])
    const { rule: first } = made.body as { rule: { id: string } }
    expect(again.body).toEqual({ rule: first, added: false })
    expect((await list()).map(r => r.words)).toEqual(['preorders'])
    const { id } = first
    expect((await send(person(ADMIN, 'admin'), 'DELETE', `/api/today/rules/${id}`)).status).toBe(204)
    expect((await send(person(MEMBER, 'member'), 'DELETE', `/api/today/rules/${id}`)).status).toBe(204)
    expect(await list()).toEqual([])
    expect((await linesSince(db, before)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([
      ['today.rule_added', MEMBER, { ruleId: id, kind: 'late-orders' }], ['today.rule_removed', ADMIN, { ruleId: id, kind: 'late-orders' }],
    ])
    expect(await activity()).toEqual([['check_rule_added', MEMBER], ['check_rule_removed', ADMIN]])
    // Undo makes it again, as a rule of its own.
    const back = await send(person(ADMIN, 'admin'), 'POST', '/api/today/rules', PRE)
    expect([back.status, back.body!.added, (back.body as { rule: { id: string } }).rule.id === id]).toEqual([200, true, false])
  })

  it('refuses a service token, a bad body, an unknown rule, and one past the cap', async () => {
    const monitor: Principal = { kind: 'service', name: 'monitor', requestId: 'req-monitor' }
    for (const [method, path, body] of [['GET', '/api/today/rules', undefined], ['POST', '/api/today/rules', PRE], ['DELETE', `/api/today/rules/${rule(1, 'late-orders').id}`, undefined]] as const) {
      expect((await send(monitor, method, path, body)).status).toBe(403)
    }
    const p = person(MEMBER, 'member')
    for (const body of [{ ...PRE, kind: 'nope' }, { ...PRE, words: 'a\nb' }, { ...PRE, skus: ['MUG-01'] }, { kind: 'low-stock', words: 'x', skus: [] }, { ...PRE, extra: 1 }]) {
      expect((await send(p, 'POST', '/api/today/rules', body)).status, JSON.stringify(body)).toBe(400)
    }
    expect((await send(p, 'DELETE', `/api/today/rules/${rule(1, 'late-orders').id}`)).status).toBe(404)
    expect((await send(p, 'DELETE', '/api/today/rules/nope')).status).toBe(404)
    for (let i = 0; i < CHECK_RULES_MAX; i++) await checkRuleStore({ db }).add({ kind: 'late-orders', words: `rule ${i}`, skus: [] }, { actorId: MEMBER, requestId: `r${i}`, nowMs: i })
    expect(await send(p, 'POST', '/api/today/rules', PRE)).toEqual({ status: 400, body: { error: { code: 'invalid', reason: 'check_rules_full' } } })
    // The same rule again is no new one, cap or not.
    expect((await send(p, 'POST', '/api/today/rules', { ...PRE, words: 'rule 3' })).status).toBe(200)
  })

  it('keeps why a card isn\'t a problem, on a dismissal alone and until its Undo (failure 8)', async () => {
    await check([], result(['late-orders']))
    const id = (await today()).items[0]!.id
    const p = person(MEMBER, 'member')
    const put = (body: unknown) => send(p, 'PUT', `/api/today/${id}/aside`, body)
    expect((await put({ reason: 'snoozed', why: 'later', ifRev: 0 })).status).toBe(400)
    expect((await put({ reason: 'dismissed', why: 'a\nb', ifRev: 0 })).status).toBe(400)
    expect((await put({ reason: 'dismissed', why: "They're preorders", ifRev: 0 })).body).toMatchObject({ reason: 'dismissed', why: "They're preorders", rev: 1 })
    expect((await today()).aside[id]).toMatchObject({ why: "They're preorders" })
    expect((await put({ reason: null, ifRev: 1 })).body).not.toHaveProperty('why')
  })

  describe('a rule saved with a dismissal (failure 9)', () => {
    /** A card dismissed by the Member with the rule that press made, as a client that then forgets both. */
    async function dismissed() {
      await check([], result(['late-orders']))
      const id = (await today()).items[0]!.id
      const { rule: made } = (await send(person(MEMBER, 'member'), 'POST', '/api/today/rules', PRE)).body as { rule: { id: string } }
      const put = (body: unknown) => send(person(ADMIN, 'admin'), 'PUT', `/api/today/${id}/aside`, body)
      expect((await send(person(MEMBER, 'member'), 'PUT', `/api/today/${id}/aside`, { reason: 'dismissed', why: "They're preorders", rule: made.id, ifRev: 0 })).status).toBe(200)
      return { id, ruleId: made.id, put }
    }
    const stored = (id: string) => db.prepare('SELECT removed_by, removed_at_ms IS NOT NULL AS removed FROM check_rules WHERE id = ?').bind(id).first()

    it('goes with its Undo, whoever presses it, with one audit and one Activity line', async () => {
      await db.prepare("DELETE FROM activity_lines WHERE source = 'check-rule'").run()
      const { id, ruleId, put } = await dismissed()
      expect(await stored(ruleId)).toEqual({ removed_by: null, removed: 0 })
      const before = await lastLineId(db)
      expect((await put({ reason: null, ifRev: 1 })).status).toBe(200)
      expect(await stored(ruleId)).toEqual({ removed_by: ADMIN, removed: 1 })
      expect((await today()).items.map(p => p.id)).toEqual([id])
      expect((await linesSince(db, before)).map(l => [l.action, l.actor_id])).toEqual([['today.set_aside', ADMIN], ['today.rule_removed', ADMIN]])
      expect(await activity()).toEqual([['check_rule_added', MEMBER], ['check_rule_removed', ADMIN]])
    })

    it('stays when the Undo is refused as stale, and when the dismissal it came with was replaced', async () => {
      const { ruleId, put } = await dismissed()
      expect((await put({ reason: null, ifRev: 7 })).status).toBe(409)
      expect(await stored(ruleId)).toMatchObject({ removed: 0 })
      expect((await put({ reason: 'done', ifRev: 1 })).status).toBe(200)
      expect((await put({ reason: null, ifRev: 2 })).status).toBe(200)
      expect(await stored(ruleId)).toMatchObject({ removed: 0 })
    })

    it('is not tied to a dismissal that was refused, and one saved without a card stays through any Undo', async () => {
      const { id, ruleId, put } = await dismissed()
      const { rule: other } = (await send(person(MEMBER, 'member'), 'POST', '/api/today/rules', { ...PRE, words: 'gift orders' })).body as { rule: { id: string } }
      expect((await put({ reason: 'dismissed', rule: other.id, ifRev: 0 })).status).toBe(409)
      expect((await put({ reason: null, ifRev: 1 })).status).toBe(200)
      expect([await stored(ruleId), await stored(other.id)]).toMatchObject([{ removed: 1 }, { removed: 0 }])
      expect((await today()).items.map(p => p.id)).toEqual([id])
    })

    it.each(["a teammate's", 'an old', "another card's"] as const)("%s rule is never tied: the dismissal stands and its Undo leaves the rule", async whose => {
      await check([], result(['late-orders', 'oversold']))
      const [first, second] = (await today()).items.map(p => p.id) as [string, string]
      const put = (id: string, body: unknown) => send(person(MEMBER, 'member'), 'PUT', `/api/today/${id}/aside`, body)
      const maker = whose === "a teammate's" ? person(ADMIN, 'admin') : person(MEMBER, 'member')
      const { rule: made } = (await send(maker, 'POST', '/api/today/rules', PRE)).body as { rule: { id: string } }
      if (whose === 'an old') await db.prepare('UPDATE check_rules SET made_at_ms = made_at_ms - ? WHERE id = ?').bind(11 * MIN, made.id).run()
      if (whose === "another card's") expect((await put(second, { reason: 'dismissed', rule: made.id, ifRev: 0 })).status).toBe(200)
      expect((await put(first, { reason: 'dismissed', rule: made.id, ifRev: 0 })).status).toBe(200)
      expect((await put(first, { reason: null, ifRev: 1 })).status).toBe(200)
      expect(await stored(made.id)).toMatchObject({ removed: 0 })
      // The card it was saved with still has it.
      if (whose === "another card's") {
        expect((await put(second, { reason: null, ifRev: 1 })).status).toBe(200)
        expect(await stored(made.id)).toMatchObject({ removed: 1 })
      }
    })

    it('goes only with a dismissal', async () => {
      const { ruleId, put } = await dismissed()
      expect((await put({ reason: 'snoozed', rule: ruleId, ifRev: 1 })).status).toBe(400)
      expect((await put({ reason: 'dismissed', rule: 'nope', ifRev: 1 })).status).toBe(400)
    })
  })
})
