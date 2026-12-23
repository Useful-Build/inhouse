// A store check's run on the Routines page, through the real end (`routineEnd`) and the real request path (routes 86
// and 175, as a Member). The check's turn answers with a structured result, so its chat holds the prompt and, at most,
// the turn's working notes. Ways it can fail, written first:
//  1. the run opens with no report ("This run didn't write a report"), or with a working note as if it were the report;
//  2. the report names a card the run didn't store, misses one it did, or leaves out what it couldn't read;
//  3. a run that failed, gave no valid result, is still going, or ended before reports were kept opens with nothing;
//  4. the report is written into the chat (a `chat_messages` row, which search would find) or shows on an older page;
//  5. a team routine's run, whose report is its own words, loses them.
import { env } from 'cloudflare:workers'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { accessMatrix } from '../access-matrix.ts'
import { api } from '../api.ts'
import type { ApiParts } from '../api.ts'
import { checkAccess } from '../auth/matrix.ts'
import type { Principal } from '../auth/principal.ts'
import { openStores } from '../db/stores.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import type { TurnEndPayload } from '../do/brand-agent/ports.ts'
import { routes } from '../routes.ts'
import { routineEnd } from '../routines/end.ts'
import { endTaskId } from '../routines/keys.ts'
import { FakeScheduler, MIN, addPerson, fresh, insertRoutine, insertSlot, routine, setStage, setZone } from '../routines/test-kit.ts'
import { quietStock } from '../stock/testing/support.ts'
import { HISTORY_PAGE } from './chats.ts'

const db = env.DB
const NOW = Date.parse('2026-06-01T15:00:00Z')
const SAM = 'm_rr_sam'
const CHECK = 'routine-morning-check'
const member: Principal = { kind: 'person', memberId: SAM, role: 'member', subject: `s-${SAM}`, requestId: 'req-rr', expMs: NOW + 600_000 }

const testEnv = { ...env, BRAND_AGENT: { getByName: () => ({ chatOpen: async () => ({ runs: [], steps: {} }) }) } } as unknown as Env
const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext
async function get(path: string) {
  const parts: ApiParts = { authenticate: async () => ({ principal: member }), checkOrigin: () => null, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => {} }
  const res = await api(parts, new Request(`http://brand.localhost:8787${path}`), testEnv, ctx, `req-${Math.random()}`)
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}

const ids = (tag: string) => ({ chatId: `rc_${tag.padEnd(22, 'A')}`, turnId: `t_${tag.padEnd(22, 'A')}`, runId: `r_${tag.padEnd(22, 'A')}` })
const chat = (id: string) => db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, 'm_system', ?, 0, 0)").bind(id, id)
const prompt = (c: ReturnType<typeof ids>) => db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, at_ms) VALUES (?, ?, ?, ?, 0, 'user', 'm_system', 'Check the store', ?)")
  .bind(`${c.turnId}.u`, c.chatId, c.runId, c.turnId, NOW)
const note = (c: ReturnType<typeof ids>, pos: number, text: string) => db.prepare("INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, 'agent', ?, ?, '{}', 'sonnet', ?)")
  .bind(`${c.turnId}.${pos}`, c.chatId, c.runId, c.turnId, pos, text, JSON.stringify({ type: 'text', text }), NOW + pos)

/** A check's run that started, with its prompt in its chat and one allowed store read. */
async function startedCheck(tag: string, over: Parameters<typeof insertSlot>[0] | Record<string, never> = {}) {
  const c = ids(tag)
  const slot = await insertSlot({
    routine_id: CHECK, local_date: '2026-06-01', claimed_at_ms: NOW - 5 * MIN, chat_id: c.chatId, turn_id: c.turnId, run_id: c.runId,
    state: 'started', outcome: null, ended_at_ms: null, ...over,
  })
  await quietStock(slot.claimed_at_ms)
  await db.batch([
    chat(c.chatId), prompt(c),
    db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, 0, ?, 'm_system', 'PreToolUse', 'mcp__apps__orders_search', 'allow', 1, 'x', ?)").bind(c.turnId, c.chatId, NOW),
  ])
  return { ...c, key: slot.slot_key }
}

const HUB = { listTools: async () => ({ ok: true as const, value: [{ name: 'orders_search', connector: 'shopify', description: 'x', inputSchema: {} }] }) }
const CONNECTIONS = { listConnections: async () => ({ ok: true, value: [] }), listAccounts: async () => ({ ok: true, value: [] }) }
const scheduler = new FakeScheduler()
const end = (s: { key: string; turnId: string; runId: string; chatId: string }, e: Partial<TurnEndPayload>) => {
  const payload: TurnEndPayload = { turnId: s.turnId, runId: s.runId, chatId: s.chatId, outcome: 'done', failure: null, structuredOutput: null, ...e }
  const task: DueTask = { id: endTaskId(s.key), kind: 'routine-end', gen: 1, dueAtMs: NOW, payload, attempts: 0 }
  return routineEnd(task, { nowMs: NOW, env: { DB: db, HUB, HUB_CONNECT: CONNECTIONS } as unknown as Env, scheduler, agent: { changed: () => {} } })
}

const item = (key: string, area: string, title: string, sub: string, next: string) => ({
  key, sev: '#b97a14', area, title, sub, cost: null, costNote: '', next, found: [['Count', '4']], sources: [{ n: '#1042', text: 'x' }], since: null,
})
const LATE = item('late-orders', 'Orders', '8 paid orders have waited over 3 days', 'The oldest is #1001, paid on May 20.', 'Ship the oldest orders first')
const OVERSOLD = item('oversold', 'Stock', 'Trail Rain Jacket is oversold by 4', '', 'Count the real stock and correct it')
const result = (items: unknown[], over: Record<string, unknown> = {}) => ({ coverage: 'complete', gaps: [], items, leads: [], ...over })

type Message = { id: string; role: string; pos: number; text?: string; part?: { type: string; text?: string } }
const runChat = async (chatId: string, query = '') => (await get(`/api/routines/${CHECK}/runs/${chatId}${query}`))
const agentTexts = (messages: Message[]) => messages.filter(m => m.role === 'agent' && m.part?.type === 'text').map(m => m.part!.text!)
/** The run's report as the page reads it: its one agent text, the newest message. */
async function reportOf(chatId: string): Promise<string> {
  const got = await runChat(chatId)
  expect(got.status).toBe(200)
  const messages = got.body.messages as Message[]
  const texts = agentTexts(messages)
  expect(texts).toHaveLength(1)
  expect(messages[0]).toMatchObject({ id: `${chatId}.report`, role: 'agent', part: { type: 'text' } })
  expect(messages[0]!.pos).toBeGreaterThan(Math.max(...messages.slice(1).map(m => m.pos)))
  return texts[0]!
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  await addPerson(SAM)
})
afterAll(() => { vi.useRealTimers() })
beforeEach(async () => {
  scheduler.scheduled.length = 0
  // Today's rows name their slot, so they go before the slots do.
  await db.batch(['today_picks', 'today_aside', 'today_items', 'tool_calls', 'activity_lines', 'notice_reads', 'notices', 'today_summaries', 'today_figure_days'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await fresh()
  await setZone('America/New_York')
  await setStage('Act')
  await insertRoutine(routine({ id: CHECK, origin: 'system', kind: 'morning_check', name: 'Store check', prompt_ref: 'morning-check', creator_id: 'm_system', checked_until_ms: NOW }))
})

describe("a store check's run opens with its report (failures 1, 2 and 4)", () => {
  it('names each card the run stored, its detail and next step, in place of the turn\'s working note; nothing is written to the chat', async () => {
    const s = await startedCheck('found')
    await note(s, 1, 'Probably `after: undefined` is the issue; omit it.').run()
    await end(s, { structuredOutput: result([LATE, OVERSOLD]) })

    const line = ((await get(`/api/routines/${CHECK}/runs`)).body.runs as Record<string, any>[])[0]!
    expect(line).toMatchObject({ outcome: 'done', result: 'found 2 things', chatId: s.chatId })
    const report = await reportOf(s.chatId)
    expect(report).toBe([
      'I checked Shopify and found 2 things for Today.',
      '',
      '- **8 paid orders have waited over 3 days**',
      '  The oldest is #1001, paid on May 20.',
      '  Next: Ship the oldest orders first',
      '- **Trail Rain Jacket is oversold by 4**',
      '  Next: Count the real stock and correct it',
    ].join('\n'))
    expect(report).not.toContain('undefined')
    // The cards Today stored are the cards the report names.
    const stored = (await db.prepare('SELECT item_json FROM today_items').all<{ item_json: string }>()).results.map(r => (JSON.parse(r.item_json) as { title: string }).title)
    expect(stored.sort()).toEqual([LATE.title, OVERSOLD.title].sort())
    for (const title of stored) expect(report).toContain(title)
    // Kept on the run, never in the chat: the chat's rows are the prompt and the note, as before the end.
    expect((await db.prepare('SELECT id FROM chat_messages WHERE chat_id = ? ORDER BY pos').bind(s.chatId).all<{ id: string }>()).results.map(r => r.id)).toEqual([`${s.turnId}.u`, `${s.turnId}.1`])
    expect(await db.prepare('SELECT report_text FROM routine_slots WHERE slot_key = ?').bind(s.key).first<string>('report_text')).toBe(report)
  })

  it('a clear run says so; a run that could not read everything says what it missed', async () => {
    const clear = await startedCheck('clear')
    await end(clear, { structuredOutput: result([]) })
    expect(await reportOf(clear.chatId)).toBe('I checked Shopify. Nothing needs you today.')

    const partial = await startedCheck('partial', { routine_id: CHECK, local_date: '2026-06-01', claimed_at_ms: NOW - 4 * MIN })
    await end(partial, { structuredOutput: result([LATE], { coverage: 'incomplete', gaps: ['refunds', 'returns'] }) })
    expect(await reportOf(partial.chatId)).toBe([
      'I checked Shopify and found 1 thing for Today.',
      '',
      '- **8 paid orders have waited over 3 days**',
      '  The oldest is #1001, paid on May 20.',
      '  Next: Ship the oldest orders first',
      '',
      "I couldn't read:",
      '- Refunds',
      '- Returns',
      '',
      'Cards an earlier check found there stay on Today.',
    ].join('\n'))
  })

  it('the report stands on the newest page only, and a note on an older page stays out too', async () => {
    const s = await startedCheck('paged')
    await db.batch(Array.from({ length: HISTORY_PAGE + 4 }, (_, i) => note(s, i + 1, `Working note ${i + 1}`)))
    await end(s, { structuredOutput: result([LATE]) })
    const first = await runChat(s.chatId)
    expect(agentTexts(first.body.messages)).toEqual([expect.stringContaining(LATE.title)])
    expect(first.body.nextCursor).not.toBeNull()
    const older = await runChat(s.chatId, `?cursor=${encodeURIComponent(first.body.nextCursor)}`)
    expect(older.status).toBe(200)
    expect(agentTexts(older.body.messages)).toEqual([])
    expect((older.body.messages as Message[]).map(m => m.role)).toEqual(['user'])
  })
})

describe('a run with no cards of its own still opens with what happened (failure 3)', () => {
  it('a turn that failed, and one whose result could not be used, say nothing was saved', async () => {
    const failed = await startedCheck('failed')
    await note(failed, 1, "I can't complete the store check this run.").run()
    await end(failed, { outcome: 'failed', failure: 'session_crashed' })
    expect(await reportOf(failed.chatId)).toBe('This check stopped before it finished, so nothing from it was saved.\n\nIt stopped while reading orders.\n\nCards from earlier checks stay on Today.')

    const invalid = await startedCheck('invalid', { routine_id: CHECK, local_date: '2026-06-01', claimed_at_ms: NOW - 4 * MIN })
    await end(invalid, { structuredOutput: { coverage: 'complete' } })
    expect(await reportOf(invalid.chatId)).toBe("This check finished, but its result couldn't be used, so nothing from it was saved.\n\nCards from earlier checks stay on Today.")
  })

  it('a run still going says so, and a lost one that it stopped', async () => {
    const running = await startedCheck('running')
    expect(await reportOf(running.chatId)).toBe('This check is still running. Its report shows here when it finishes.')
    const lost = await startedCheck('lost', { routine_id: CHECK, local_date: '2026-06-01', claimed_at_ms: NOW - 4 * MIN, state: 'lost' })
    expect(await reportOf(lost.chatId)).toBe('This check stopped before it finished, so nothing from it was saved.\n\nCards from earlier checks stay on Today.')
  })

  it('a run that ended before reports were kept gets the same words from its summary, failure and step', async () => {
    const older = async (tag: string, at: number, over: Partial<Parameters<typeof insertSlot>[0]>) => {
      const s = await startedCheck(tag, { routine_id: CHECK, local_date: '2026-05-31', claimed_at_ms: at, state: 'ended', outcome: 'done', ended_at_ms: at + MIN, ...over })
      return reportOf(s.chatId)
    }
    expect(await older('old1', NOW - 90 * MIN, { result_text: "found 3 things; couldn't read Klaviyo flows, Slack messages; checked Shopify, Stripe, Klaviyo, Slack (fixed: 1 cut)", failure: 'incomplete' })).toBe([
      'I checked Shopify, Stripe, Klaviyo and Slack and found 3 things for Today.',
      '',
      "This check ran before reports listed each card, so they aren't listed here.",
      '',
      "I couldn't read:",
      '- Klaviyo flows',
      '- Slack messages',
      '',
      'Cards an earlier check found there stay on Today.',
    ].join('\n'))
    expect(await older('old2', NOW - 80 * MIN, { result_text: 'found 0 things' })).toBe('I checked Shopify. Nothing needs you today.')
    expect(await older('old3', NOW - 70 * MIN, { result_text: "didn't finish", failure: 'run_failed', failed_step: 'stripe' }))
      .toBe('This check stopped before it finished, so nothing from it was saved.\n\nIt stopped while reading Stripe.\n\nCards from earlier checks stay on Today.')
    expect(await older('old4', NOW - 60 * MIN, { result_text: "Shopify isn't connected", failure: 'not_connected' })).toBe("Shopify isn't connected, so there was nothing to check.")
    expect(await older('old5', NOW - 50 * MIN, { result_text: "didn't give a valid result", failure: 'invalid_result' })).toContain("its result couldn't be used")
    expect(await older('old6', NOW - 40 * MIN, { result_text: "didn't finish", failure: 'model_unavailable' }))
      .toBe("The model service wasn't available. This check stopped before it finished, so nothing from it was saved.\n\nRun the check again.\n\nCards from earlier checks stay on Today.")
    expect(await older('old7', NOW - 30 * MIN, { result_text: "didn't finish", failure: 'budget_wait' }))
      .toBe('The check waited too long for its budget. This check stopped before it finished, so nothing from it was saved.\n\nRun the check again.\n\nCards from earlier checks stay on Today.')
  })
})

describe("a team routine's run keeps its own words (failure 5)", () => {
  it('serves what the turn wrote, with no report added', async () => {
    const r = await insertRoutine(routine({ creator_id: SAM, checked_until_ms: NOW }))
    const c = ids('team')
    await insertSlot({ routine_id: r.id, local_date: '2026-06-01', claimed_at_ms: NOW - MIN, creator_id: SAM, chat_id: c.chatId, turn_id: c.turnId, run_id: c.runId })
    await db.batch([chat(c.chatId), prompt(c), note(c, 1, 'Two items are low.')])
    const got = await get(`/api/routines/${r.id}/runs/${c.chatId}`)
    expect((got.body.messages as Message[]).map(m => m.id)).toEqual([`${c.turnId}.1`, `${c.turnId}.u`])
    expect(agentTexts(got.body.messages)).toEqual(['Two items are low.'])
  })
})
