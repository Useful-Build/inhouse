// A routine run's end. Ways it can fail, written down first: a crash part way
// leaves a half-written end (the slot ended without its result, or the result without the slot); a re-delivery writes
// the result, the Activity line or a notice twice; an older end overwrites the routine's `last`; a failure is lost or
// rings the bell for the quiet `not_connected`; an exhausted end can't be revived (its id isn't one route 51 takes) or
// is poked (losing its payload); a team routine's finished run doesn't tell its maker its report is ready, tells
// anyone else, tells twice, or a failed run or a pack's routine (the store check) says it's ready; a team routine's run
// that did nothing rings the bell anyway, or its summary isn't what it did, or lands in the shared `result_text`; an end
// leaves no duration; a run answered with a card an earlier run left waiting reads as if it found nothing.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TaskIdSchema } from '../../shared/contract/audit.ts'
import { endTaskId, slotKeyOfEndTask } from './keys.ts'
import { RESULT_HANDLERS } from './results.ts'
import type { ResultHandler } from './results.ts'
import { routinesSignal } from './signal.ts'
import { isQuiet, summaryOf } from './summary.ts'
import { outbox, requestCtx, resetOutbox, tagArgs, world } from '../outbox/test-support.ts'
import { routineRun } from '../permissions/test-support.ts'
import { noticeReader } from '../notices/read.ts'
import { renderNotice } from '../notices/render.ts'
import { Crash, MIN, addPerson, at, db, fresh, harness, insertRoutine, linesOf, routine, setZone, slotsOf, wrapD1 } from './test-kit.ts'
import type { FakeTurn, Harness } from './test-kit.ts'

const CREATOR = 'm_w2_end_creator'
const SIX = at('2026-06-01T10:00:00Z')
const handlers = RESULT_HANDLERS as Record<string, ResultHandler>

/** The test result handler: one read, one idempotent row keyed by the slot. `broken` makes its read throw. */
let broken = false
beforeAll(async () => {
  await addPerson(CREATOR)
  await db.prepare('CREATE TABLE IF NOT EXISTS test_routine_results (slot_key TEXT PRIMARY KEY, found INTEGER NOT NULL)').run()
  handlers.test_result = {
    async run(slot, end, ctx) {
      if (broken) throw new Error('the handler is broken')
      await ctx.db.prepare('SELECT COUNT(*) AS n FROM test_routine_results').first()
      const found = (end.structuredOutput as { found?: number } | null)?.found
      if (typeof found !== 'number') return { statements: [], summary: null, failure: 'invalid_result' }
      return {
        statements: [ctx.db.prepare('INSERT INTO test_routine_results (slot_key, found) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(slot.slot_key, found)],
        summary: `Found ${found} things`,
      }
    },
  }
})
beforeEach(async () => {
  await fresh()
  await setZone('America/New_York')
  broken = false
})

async function started(h: Harness, kind = 'test_result'): Promise<{ id: string; turn: FakeTurn; slotKey: string }> {
  const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN, kind }))
  await h.tick(SIX)
  const [turn] = h.runs.turns.values()
  return { id: r.id, turn, slotKey: (await slotsOf(r.id))[0].slot_key }
}

/** A file the run saved at `path` (a later save at the same path supersedes an earlier one, as the egress does). */
const savedFile = async (turn: FakeTurn, path: string, replacedAtMs: number | null = null, pick: number | null = null) => {
  await db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms, replaced_at_ms, pick)
    VALUES (?, ?, 'output', ?, ?, 'text/csv', 1, 'x', 'k', 'saved', ?, 1, ?, ?)`).bind(`f_${crypto.randomUUID()}`, turn.chatId, path, path.split('/').pop()!, turn.turnId, replacedAtMs, pick).run()
}
/** One send log row of the run's `notification_send` (one per recipient). */
const sent = async (turn: FakeTurn, sha: string, outcome: 'posted' | 'refused', target = 'm_a') => {
  await db.prepare(`INSERT INTO notify_sends (id, source, run_id, system_key, turn_id, actor_id, kind, target, day, notice_sha256, outcome, at_ms, notice_kind)
    VALUES (?, 'agent', ?, NULL, ?, 'm_system', 'bell', ?, '2026-06-01', ?, ?, 1, NULL)`).bind(`n_${crypto.randomUUID()}`, turn.runId, turn.turnId, target, sha, outcome).run()
}
const meta = async (routineId: string) => db.prepare('SELECT result_text, summary_text, quiet, duration_ms FROM routine_slots WHERE routine_id = ?').bind(routineId).first()

const slotOf = async (turn: FakeTurn) => db.prepare('SELECT summary_text, quiet FROM routine_slots WHERE chat_id = ?').bind(turn.chatId).first()

const results = async (slotKey: string) => (await db.prepare('SELECT found FROM test_routine_results WHERE slot_key = ?').bind(slotKey).all()).results
const notices = async () => (await db.prepare("SELECT audience, audience_member_id, template FROM notices WHERE source = 'routine-slot' ORDER BY audience").all()).results

describe('the end task id', () => {
  it('is one route 51 can name (TaskIdSchema), and gives the slot key back', () => {
    for (const key of ['rt_AAAAAAAAAAAAAAAAAAAAAA|2026-06-01|06:00', 'now|rt_AAAAAAAAAAAAAAAAAAAAAA|clientkey-1', 'routine-morning-check|2026-06-01|06:30']) {
      expect(TaskIdSchema.safeParse(endTaskId(key)).success, key).toBe(true)
      expect(slotKeyOfEndTask(endTaskId(key))).toBe(key)
    }
  })

  it('refuses a slot key holding a "." (it would not round-trip)', () => {
    expect(() => endTaskId('now|rt_AAAAAAAAAAAAAAAAAAAAAA|key.dots')).toThrow('never holds')
  })
})

describe('one batch, idempotent (test 11)', () => {
  it('a crash before each statement group leaves nothing; the re-delivery lands it once', async () => {
    // Calls of one delivery: the slot read (0), the handler's read (1), the batch (2).
    for (let crashAt = 0; crashAt <= 2; crashAt++) {
      await fresh()
      const h = harness()
      const { id, turn, slotKey } = await started(h)
      const w = wrapD1(db, async (_k, n) => {
        if (n === crashAt) throw new Crash()
      })
      await expect(h.end(turn, SIX + 5 * MIN, { structuredOutput: { found: 2 } }, w.db)).rejects.toThrow(Crash)
      expect((await slotsOf(id))[0].state, `crash at ${crashAt}`).toBe('started')
      expect(await results(slotKey)).toEqual([])
      expect(await linesOf(id)).toEqual([])
      // Open pages hear of an end only once it committed.
      expect(h.changed, `crash at ${crashAt}`).toEqual([])
      await h.end(turn, SIX + 6 * MIN, { structuredOutput: { found: 2 } })
      expect(h.changed).toEqual([['routines', 'activity', 'notifications', 'problems']])
      await h.end(turn, SIX + 7 * MIN, { structuredOutput: { found: 2 } })
      const [s] = await slotsOf(id)
      expect([s.state, s.outcome, s.result_text, s.turn_id, s.ended_at_ms]).toEqual(['ended', 'done', 'Found 2 things', turn.turnId, SIX + 6 * MIN])
      expect(await results(slotKey)).toEqual([{ found: 2 }])
      expect((await linesOf(id)).map(l => [l.template, l.source_key, l.trace])).toEqual([['routine_ran', slotKey, turn.runId]])
      expect(await db.prepare('SELECT last_slot_key FROM routines WHERE id = ?').bind(id).first('last_slot_key')).toBe(slotKey)
    }
  })

  it('an end that arrives while the slot is still claimed (before the started update) still lands', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN, kind: 'test_result' }))
    const w = wrapD1(db)
    h.runs.afterSubmit = () => w.kill()
    await h.tick(SIX, undefined, w.db)
    expect((await slotsOf(r.id))[0].state).toBe('claimed')
    const [turn] = h.runs.turns.values()
    await h.end(turn, SIX + MIN, { structuredOutput: { found: 1 } })
    await h.tick(SIX + 2 * MIN)
    const [s] = await slotsOf(r.id)
    expect([s.state, s.turn_id, s.run_id]).toEqual(['ended', turn.turnId, turn.runId])
    expect(h.runs.turns.size).toBe(1)
  })

  it('an older end never takes `last` from a newer one', async () => {
    const h = harness()
    const r = await insertRoutine(routine({ creator_id: CREATOR, checked_until_ms: SIX - MIN, kind: 'test_result' }))
    await h.tick(SIX)
    await h.tick(at('2026-06-02T10:00:00Z'))
    const [older, newer] = [...h.runs.turns.values()]
    const keys = (await slotsOf(r.id)).map(s => s.slot_key)
    await h.end(newer, at('2026-06-02T10:05:00Z'), { structuredOutput: { found: 3 } })
    await h.end(older, at('2026-06-02T10:06:00Z'), { structuredOutput: { found: 1 } })
    expect(await db.prepare('SELECT last_slot_key FROM routines WHERE id = ?').bind(r.id).first('last_slot_key')).toBe(keys[1])
  })

  it('a run refused for no spending limit keeps that reason on its slot and its line', async () => {
    const h = harness()
    const { id, turn } = await started(h)
    await h.end(turn, SIX + 5 * MIN, { outcome: 'cancelled', failure: 'no_limit' })
    expect((await slotsOf(id)).map(s => [s.state, s.failure])).toEqual([['ended', 'no_limit']])
    expect((await linesOf(id)).map(l => [l.template, l.fields_json])).toEqual([['routine_failed', '{"code":"no_limit"}']])
  })

  it('a failure keeps P3’s code over the handler’s, writes a failed line and rings admins and the creator once', async () => {
    const h = harness()
    const { id, turn } = await started(h)
    await db.prepare("DELETE FROM notices WHERE source = 'routine-slot'").run()
    await h.end(turn, SIX + 5 * MIN, { outcome: 'failed', failure: 'structured_output' })
    await h.end(turn, SIX + 6 * MIN, { outcome: 'failed', failure: 'structured_output' })
    expect((await slotsOf(id)).map(s => [s.state, s.outcome, s.failure])).toEqual([['ended', 'failed', 'structured_output']])
    expect((await linesOf(id)).map(l => [l.template, l.fields_json])).toEqual([['routine_failed', '{"code":"structured_output"}']])
    expect((await notices()).map(n => [n.audience, n.audience_member_id, n.template])).toEqual([['admins', null, 'routine_failed'], ['member', CREATOR, 'routine_failed']])
  })

  it('a done end the handler finds invalid keeps the handler’s failure; not_connected rings no bell', async () => {
    const h = harness()
    const { id, turn } = await started(h)
    await db.prepare("DELETE FROM notices WHERE source = 'routine-slot'").run()
    await h.end(turn, SIX + 5 * MIN, { outcome: 'done', structuredOutput: null })
    expect((await slotsOf(id)).map(s => s.failure)).toEqual(['invalid_result'])
    expect((await notices()).length).toBe(2)

    await fresh()
    await db.prepare("DELETE FROM notices WHERE source = 'routine-slot'").run()
    const h2 = harness()
    const b = await started(h2)
    await h2.end(b.turn, SIX + 5 * MIN, { outcome: 'cancelled', failure: 'not_connected' })
    expect((await slotsOf(b.id)).map(s => s.failure)).toEqual(['not_connected'])
    expect(await notices()).toEqual([])
  })
})

describe("a team routine's report is ready", () => {
  const ready = async () => (await db.prepare("SELECT audience, audience_member_id, fields_json FROM notices WHERE template = 'routine_ready'").all()).results
  beforeEach(async () => { await db.prepare("DELETE FROM notices WHERE template = 'routine_ready'").run() })

  it("rings its maker once, named by the routine's name; a failed run rings no ready bell", async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    await db.prepare("DELETE FROM notices WHERE source = 'routine-slot'").run()
    await savedFile(turn, 'outputs/stock.csv')
    await h.end(turn, SIX + 5 * MIN, { outcome: 'done' })
    await h.end(turn, SIX + 6 * MIN, { outcome: 'done' })
    expect(await ready()).toEqual([{ audience: 'member', audience_member_id: CREATOR, fields_json: JSON.stringify({ routine: id }) }])
    const { rows, names } = await noticeReader({ db }).list({ id: CREATOR, admin: false })
    expect(rows.map(r => renderNotice(r, names)).filter(n => n.icon === 'event_repeat').map(n => [n.text, n.link]))
      .toEqual([['Check stock is ready', { to: 'page', page: 'routines', run: { routineId: id, chatId: turn.chatId } }]])
    // Not to an Admin, who isn't the routine's maker.
    expect((await noticeReader({ db }).list({ id: 'm_w2_end_admin', admin: true })).rows.filter(r => r.template === 'routine_ready')).toEqual([])

    await fresh()
    await db.prepare("DELETE FROM notices WHERE template = 'routine_ready'").run()
    const h2 = harness()
    const b = await started(h2, 'agent')
    await h2.end(b.turn, SIX + 5 * MIN, { outcome: 'failed', failure: 'run_failed' })
    expect(await ready()).toEqual([])
  })

  it("a pack's routine with its own result (the store check's kind) rings no ready bell", async () => {
    const h = harness()
    const { id, turn } = await started(h)
    await savedFile(turn, 'outputs/stock.csv')
    await h.end(turn, SIX + 5 * MIN, { outcome: 'done', structuredOutput: { found: 2 } })
    expect(await ready()).toEqual([])
    expect(await meta(id)).toEqual({ result_text: 'Found 2 things', summary_text: null, quiet: 0, duration_ms: 5 * MIN })
  })

  it('its words count the results, not the drafts, and the drafts when it has nothing else', async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    for (const [path, pick] of [['outputs/try-1.png', 0], ['outputs/one.png', 1], ['outputs/two.png', 2], ['outputs/notes.csv', null]] as const) await savedFile(turn, path, null, pick)
    await h.end(turn, SIX + 3 * MIN, { outcome: 'done' })
    expect(await meta(id)).toMatchObject({ summary_text: 'Saved 3 files', quiet: 0 })
    await fresh()
    const only = harness()
    const second = await started(only, 'agent')
    for (const path of ['outputs/own-1.png', 'outputs/own-2.png']) await savedFile(second.turn, path, null, 0)
    await only.end(second.turn, SIX + 3 * MIN, { outcome: 'done' })
    expect(await meta(second.id)).toMatchObject({ summary_text: 'Saved 2 files', quiet: 0 })
  })

  it('a run that sent, asked or saved nothing is quiet: its words say so, and it rings no bell', async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    // A notice the send log refused, and a file still pending: neither is something the run did.
    await sent(turn, 'sha-refused', 'refused')
    await db.prepare(`INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms)
      VALUES (?, ?, 'output', 'outputs/draft.txt', 'draft.txt', 'text/plain', 1, 'x', 'k', 'pending', ?, 1)`).bind(`f_${crypto.randomUUID()}`, turn.chatId, turn.turnId).run()
    await h.end(turn, SIX + 3 * MIN, { outcome: 'done' })
    expect(await ready()).toEqual([])
    expect(await meta(id)).toEqual({ result_text: null, summary_text: 'Nothing to report', quiet: 1, duration_ms: 3 * MIN })
  })

  it("a run that did nothing because it couldn't read its tools isn't quiet: its words say so and its maker is told once", async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    await db.prepare("DELETE FROM notices WHERE source = 'routine-slot'").run()
    await h.end(turn, SIX + 3 * MIN, { outcome: 'done', failedReads: 1 })
    await h.end(turn, SIX + 4 * MIN, { outcome: 'done', failedReads: 1 })
    expect(await meta(id)).toEqual({ result_text: null, summary_text: "Couldn't read everything it needed", quiet: 0, duration_ms: 3 * MIN })
    const { rows, names } = await noticeReader({ db }).list({ id: CREATOR, admin: false })
    expect(rows.filter(r => r.template.startsWith('routine_')).map(r => renderNotice(r, names)).map(n => [n.text, n.link]))
      .toEqual([["Check stock couldn't read everything it needed", { to: 'page', page: 'routines', run: { routineId: id, chatId: turn.chatId } }]])
  })

  it('a run that told someone something keeps its own words when one of its reads failed', async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    await sent(turn, 'sha-a', 'posted')
    await h.end(turn, SIX + 3 * MIN, { outcome: 'done', failedReads: 1 })
    expect(await meta(id)).toMatchObject({ summary_text: 'Sent 1 notice', quiet: 0 })
    expect(await ready()).toHaveLength(1)
  })

  it('a run that did several things: each counted once, in fixed words, never in the shared result_text', async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    // One notice to two people is one notice (two send rows); a file saved twice at one path is one file.
    await sent(turn, 'sha-a', 'posted', 'm_a')
    await sent(turn, 'sha-a', 'posted', 'm_b')
    await sent(turn, 'sha-b', 'posted', 'm_a')
    await savedFile(turn, 'outputs/a.csv', 5)
    await savedFile(turn, 'outputs/a.csv')
    await savedFile(turn, 'outputs/b.csv')
    await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, answer, answered_by, answered_at_ms, created_at_ms, expires_at_ms, ended_at_ms)
      VALUES (?, ?, ?, 'toolu_q', ?, 'creator', 'Which one?', '[]', 'answered', 'This one', ?, 2, 1, 9, 2)`).bind(`q_${'a'.repeat(22)}`, turn.chatId, turn.turnId, CREATOR, CREATOR).run()
    await h.end(turn, SIX + 5 * MIN, { outcome: 'done' })
    expect(await meta(id)).toEqual({ result_text: null, summary_text: 'Sent 2 notices, asked 1 question and saved 2 files', quiet: 0, duration_ms: 5 * MIN })
    expect(await ready()).toHaveLength(1)
  })

  it('a change that went out without a card is a change, never a drafted approval, and the run is not quiet', async () => {
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    const action = (n: number, verdict: string, state: string, approvedBy: string | null, result: string | null = null) => db.prepare(
      `INSERT INTO outbox_actions (id, rev, state, verdict, origin, via, asked_by, approver, approved_by, chat_id, account_id, account_gen, operation,
         policy_rev, scope_json, scope_key, args_json, payload_hash, records, units, card_json, result_json, expires_at_ms, created_at_ms, updated_at_ms)
       VALUES (?, 1, ?, ?, 'routine', 'tool', ?, ?, ?, ?, 'shopify:store', 1, 'shopify.order.tag_add', 1, '{}', 'k', '{}', ?, 1, 1, '{}', ?, 9, 1, 1)`,
    ).bind(`ac_RunFacts${String(n).padStart(14, 'A')}`, state, verdict, CREATOR, CREATOR, approvedBy, turn.chatId, `h_facts_${n}`, result)
    try {
      await db.batch([
        action(1, 'run', 'sent', 'grant:pg_1'), action(2, 'run', 'approved', 'switch'),
        action(3, 'run', 'failed', 'grant:pg_1'), action(4, 'run', 'sent', 'switch', '{"ref":"x","toolError":true}'),
        // One a pause sent back to wait for the person is a drafted approval again, as is one that always asked.
        action(5, 'run', 'waiting', null), action(6, 'ask', 'sent', CREATOR),
      ])
      await h.end(turn, SIX + 3 * MIN, { outcome: 'done' })
      expect(await meta(id)).toMatchObject({ summary_text: "Drafted 2 approvals, made 2 changes and couldn't finish 2 changes", quiet: 0 })
      expect(await ready()).toHaveLength(1)
    } finally {
      await db.prepare("DELETE FROM outbox_actions WHERE id LIKE 'ac_RunFacts%'").run()
    }
  })

  it("a run that asks again for what an earlier run's card still waits for needs someone: its words say so and its maker is told once", async () => {
    await world(db)
    const h = harness()
    const { id, turn } = await started(h, 'agent')
    try {
      await routineRun(db, { routineId: id, chatId: 'rc_earlier_run', creatorId: CREATOR })
      const ask = (chatId: string) => outbox(db, () => SIX).request(
        requestCtx({ nowMs: SIX, origin: 'routine', chatId }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
      const first = await ask('rc_earlier_run')
      if (first.outcome !== 'waiting') throw new Error(`expected a card, got ${first.outcome}`)
      expect(await ask(turn.chatId)).toMatchObject({ outcome: 'waiting', existing: true, action: { id: first.action.id } })
      const ended = { outcome: 'done' as const, askedActions: [first.action.id] }
      await h.end(turn, SIX + 3 * MIN, ended)
      await h.end(turn, SIX + 4 * MIN, ended)
      expect(await slotOf(turn)).toEqual({ summary_text: 'Found 1 approval still waiting', quiet: 0 })
      expect(await ready()).toHaveLength(1)
    } finally {
      await resetOutbox(db)
    }
  })

  it("an earlier run's card that was answered, or has expired, by the run's end waits for no one", async () => {
    for (const change of ["state = 'denied'", 'expires_at_ms = created_at_ms + 1']) {
      await fresh()
      await world(db)
      const h = harness()
      const { id, turn } = await started(h, 'agent')
      try {
        await routineRun(db, { routineId: id, chatId: 'rc_earlier_run', creatorId: CREATOR })
        const r = await outbox(db, () => SIX).request(
          requestCtx({ nowMs: SIX, origin: 'routine', chatId: 'rc_earlier_run' }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
        if (r.outcome !== 'waiting') throw new Error(`expected a card, got ${r.outcome}`)
        await db.prepare(`UPDATE outbox_actions SET ${change} WHERE id = ?`).bind(r.action.id).run()
        await h.end(turn, SIX + 3 * MIN, { outcome: 'done', askedActions: [r.action.id] })
        expect(await slotOf(turn), change).toEqual({ summary_text: 'Nothing to report', quiet: 1 })
      } finally {
        await resetOutbox(db)
      }
    }
  })

  it('a failed or stopped team run keeps its fixed words: no summary, never quiet, its duration still kept', async () => {
    for (const end of [{ outcome: 'failed' as const, failure: 'run_failed' }, { outcome: 'stopped' as const }]) {
      await fresh()
      const h = harness()
      const { id, turn } = await started(h, 'agent')
      await h.end(turn, SIX + 2 * MIN, end)
      expect(await meta(id), end.outcome).toEqual({ result_text: null, summary_text: null, quiet: 0, duration_ms: 2 * MIN })
    }
  })
})

describe("a team routine's run in words", () => {
  it.each([
    [{ notices: 0, approvals: 0, questions: 0, files: 0 }, 'Nothing to report', true],
    [{ notices: 1, approvals: 0, questions: 0, files: 0 }, 'Sent 1 notice', false],
    [{ notices: 0, approvals: 2, questions: 0, files: 0 }, 'Drafted 2 approvals', false],
    [{ notices: 0, approvals: 0, questions: 1, files: 0 }, 'Asked 1 question', false],
    [{ notices: 0, approvals: 0, questions: 0, files: 1 }, 'Saved 1 file', false],
    [{ notices: 1, approvals: 0, questions: 0, files: 3 }, 'Sent 1 notice and saved 3 files', false],
    [{ notices: 2, approvals: 1, questions: 2, files: 1 }, 'Sent 2 notices, drafted 1 approval, asked 2 questions and saved 1 file', false],
    [{ notices: 0, approvals: 0, changes: 1, unfinished: 0, questions: 0, files: 0 }, 'Made 1 change', false],
    [{ notices: 0, approvals: 1, changes: 3, unfinished: 1, questions: 0, files: 0 }, "Drafted 1 approval, made 3 changes and couldn't finish 1 change", false],
    [{ notices: 0, approvals: 0, waiting: 1, questions: 0, files: 0 }, 'Found 1 approval still waiting', false],
    [{ notices: 1, approvals: 0, waiting: 2, questions: 0, files: 0 }, 'Sent 1 notice and found 2 approvals still waiting', false],
  ] as const)('%j reads "%s"', (facts, words, quiet) => {
    // A row names no changes, and no card still waiting, when there were none.
    const f = { waiting: 0, changes: 0, unfinished: 0, ...facts }
    expect(summaryOf(f)).toBe(words)
    expect(isQuiet(f)).toBe(quiet)
  })
})

describe('the line links the slot\'s own run (#262 L7)', () => {
  it('an end that names another run (a resumed turn\'s) still links the run the slot started', async () => {
    const h = harness()
    const { id, turn, slotKey } = await started(h)
    const resumed = { ...turn, runId: 'r_ResumedRunAAAAAAAAAAAA', turnId: 't_ResumedTurnAAAAAAAAAAA' }
    await h.end(resumed, SIX + 5 * MIN, { structuredOutput: { found: 1 } })
    expect((await linesOf(id)).map(l => [l.source_key, l.trace])).toEqual([[slotKey, turn.runId]])
    expect((await slotsOf(id)).map(s => [s.run_id, s.turn_id])).toEqual([[turn.runId, turn.turnId]])
  })
})

describe('an exhausted end (test 14)', () => {
  it('a handler that always throws writes nothing; the slot closes lost and the signal is red; the revived task lands once', async () => {
    const h = harness()
    const { id, turn, slotKey } = await started(h)
    broken = true
    // Every delivery throws: the scheduler retries it until it is quarantined (10 attempts).
    for (let i = 0; i < 10; i++) await expect(h.end(turn, SIX + (i + 1) * MIN, { structuredOutput: { found: 4 } })).rejects.toThrow('broken')
    expect(await results(slotKey)).toEqual([])
    await h.tick(SIX + 46 * MIN)
    expect((await slotsOf(id)).map(s => [s.state, s.reason])).toEqual([['lost', 'no_end']])
    expect((await routinesSignal(db, SIX + 46 * MIN)).ok).toBe(false)
    // Deploy the fix, then revive: the same task with its payload kept byte for byte runs the same batch.
    broken = false
    await h.end(turn, SIX + 60 * MIN, { structuredOutput: { found: 4 } })
    await h.end(turn, SIX + 61 * MIN, { structuredOutput: { found: 4 } })
    expect((await slotsOf(id)).map(s => [s.state, s.result_text])).toEqual([['ended', 'Found 4 things']])
    expect(await results(slotKey)).toEqual([{ found: 4 }])
    expect((await linesOf(id)).map(l => l.template)).toEqual(['routine_lost', 'routine_ran'])
  })

  it('no W2 code pokes a routine-end id (poke drops the payload)', () => {
    const sources = import.meta.glob<string>(['../routines/**/*.ts', '../mcp/tools/routines/**/*.ts', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true })
    expect(Object.keys(sources).length).toBeGreaterThan(5)
    for (const [file, text] of Object.entries(sources)) {
      for (const m of text.matchAll(/poke\s*\(([^)]*)\)/g)) expect(m[1], file).not.toMatch(/routine-end|END_KIND|endTaskId/)
    }
  })
})
