// The check-back on the engine's real SQLite and scheduler, and the test D1. Ways it can fail, written down first:
//  1. a second check-back is set while one waits for the chat (two turns open for one job), or the first one's time or
//     note is replaced;
//  2. a chain runs past three, or a person's new message can't start a fresh one;
//  3. one is set from a routine's run, a long job's step or a turn that already ended, or while the texts are off;
//  4. the turn it opens reads as the person's own message (its source, its grant), goes in under another key, twice
//     for one check-back, or loses the setting turn's request id and switched-off connections;
//  5. the person's Stop leaves the check-back of the turn they stopped, or takes one another turn set;
//  5b. the person writes again and the check-back still opens later (one answer given twice), a retried send takes the
//     check-back its own turn set, or one is set after their next message was already admitted;
//  5c. a Stop or a new message lands while the due task is already running (awaiting its settings or the submit's
//     own reads), and the task still opens its turn after the await, or puts the cancelled check-back back;
//  6. a pause, a full queue or a question's wait loses it, counts toward quarantine, or is tried for ever;
//  7. it opens in a deleted chat, for a removed member, or beside a long job that already carries the task on;
//  8. a check-back turn cancelled before it started is never sent again, is sent again for ever, or with other text;
//  9. a reload shows the turn's text as something the person typed, or loses a page row to the filter.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { chatStore } from '../../db/chats.ts'
import { SYSTEM_MEMBER_ID } from '../../db/ids.ts'
import { MEMBER, MIN, d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { fakeJobDeps, jobsOf, wireJobs } from '../../testing/brand-agent/job-kit.ts'
import {
  CHECK_BACK_CHAIN_MAX, CHECK_BACK_GIVE_UP_MS, CHECK_BACK_KIND, CHECK_BACK_MAX_TRIES, CHECK_BACK_NOTE_MAX, CHECK_BACK_RETRY_MS, CheckBacks,
  checkBackTaskId,
} from './check-back.ts'
import { checkBackKey, checkBackKeyParts } from './called-off.ts'
import type { CheckBackCore, CheckBackDeps, CheckBackTexts } from './check-back.ts'
import type { SubmitTurn } from './ports.ts'
import { storedProjection } from './projection.ts'
import type { DueTask, TaskHandler } from './scheduler.ts'

const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }
const TEXTS: CheckBackTexts = { turn: p => `check-back ${p.n}, ${p.left} left, after ${p.minutes} min: ${JSON.stringify(p.note)}` }
const NOTE = 'Image job gen_41 in Higgsfield: read it with jobs_wait.'
const deps = (o: Partial<CheckBackDeps> = {}): CheckBackDeps => ({ texts: TEXTS, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS, ...o })

/** The check-backs of a harness, as index.ts builds them, with the texts on. */
const cbs = (h: Harness, o: Partial<CheckBackDeps> = {}) =>
  new CheckBacks({ sql: h.sql, scheduler: h.sched, core: h.core, deps: deps(o), now: () => h.clock.now })
/** The shipped task with these texts (compose.ts wires prompt/check-back.ts's). */
const handlers = (o: Partial<CheckBackDeps> = {}): Record<string, TaskHandler> => ({
  [CHECK_BACK_KIND]: (task, ctx) => new CheckBacks({ sql: ctx.sql, scheduler: ctx.scheduler, core: ctx.agent as unknown as CheckBackCore, deps: deps(o), now: () => ctx.nowMs }).due(task),
})
const on = { handlers: handlers() }

let n = 0
const fresh = (p: string) => `${p}_${++n}_${Math.random().toString(36).slice(2, 8)}`

/** A live turn of `MEMBER`'s own message, in a chat D1 knows. */
async function liveTurn(h: Harness, chat = fresh('c_cb'), o: { requestId?: string; connectionsOff?: string[] } = {}): Promise<{ turnId: string; chat: string }> {
  await d1Chat(chat, MEMBER)
  const a = await h.submit(chat, fresh('key'), o)
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  expect(h.turn(a.turnId).state).toBe('live')
  return { turnId: a.turnId, chat }
}
const finish = async (h: Harness, turnId: string) => {
  h.push(turnId, ev.started(), ev.success(), ev.released(null, false))
  await settle()
  expect(h.turn(turnId)).toMatchObject({ state: 'ended', outcome: 'done' })
}
const waiting = (h: Harness, chat: string) =>
  h.sql.exec<{ due_at_ms: number; payload_json: string; attempts: number; state: string }>('SELECT due_at_ms, payload_json, attempts, state FROM due_tasks WHERE id = ?', checkBackTaskId(chat)).toArray()
    .map(r => ({ dueAtMs: r.due_at_ms, payload: JSON.parse(r.payload_json) as Record<string, unknown>, attempts: r.attempts, state: r.state }))[0] ?? null
const opened = (h: Harness, chat: string) => h.turns().filter(t => t.chat_id === chat && t.source === 'check_back')
const taskOf = (h: Harness, chat: string): DueTask => {
  const r = h.sql.exec<{ id: string; kind: string; gen: number; due_at_ms: number; payload_json: string; attempts: number }>('SELECT * FROM due_tasks WHERE id = ?', checkBackTaskId(chat)).one()
  return { id: r.id, kind: r.kind, gen: r.gen, dueAtMs: r.due_at_ms, payload: JSON.parse(r.payload_json), attempts: r.attempts }
}

describe('setting one (failures 1 and 3)', () => {
  it("a person's live turn sets the chat's one check-back; a second call is told when the first is due and changes nothing", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    expect(cbs(h).set(turnId, { minutes: 4, note: NOTE })).toEqual({ set: true, dueAtMs: h.clock.now + 4 * MIN, n: 1, left: 2 })
    const first = waiting(h, chat)!
    expect(first).toMatchObject({ dueAtMs: h.clock.now + 4 * MIN, state: 'ready', payload: { chatId: chat, rootTurnId: turnId, n: 1, note: NOTE, setByTurnId: turnId } })
    h.clock.now += MIN
    expect(cbs(h).set(turnId, { minutes: 9, note: 'another job' })).toEqual({ set: false, why: 'pending', dueAtMs: first.dueAtMs })
    expect(waiting(h, chat)).toEqual(first)
    // Another chat's check-back is its own.
    const other = await liveTurn(h)
    expect(cbs(h).set(other.turnId, { minutes: 1, note: NOTE })).toMatchObject({ set: true, n: 1 })
  }, on))

  it("a fix's first turn may set one, and the chat waits for it until it's gone", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.sql.exec("UPDATE turns SET source = 'fix' WHERE turn_id = ?", turnId)
    expect(cbs(h).waits(chat)).toBe(false)
    expect(cbs(h).set(turnId, { minutes: 4, note: NOTE })).toMatchObject({ set: true, n: 1 })
    expect(cbs(h).waits(chat)).toBe(true)
    cbs(h).onPersonMessage(chat)
    expect(cbs(h).waits(chat)).toBe(false)
  }, on))

  it("the waiting check-back is one of its person's rows: counted with them, so deleted with them", () => inAgent(async h => {
    const { turnId } = await liveTurn(h)
    const before = h.core.personData(MEMBER, 'count')
    cbs(h).set(turnId, { minutes: 4, note: NOTE })
    const after = h.core.personData(MEMBER, 'count')
    if (!('counts' in before) || !('counts' in after)) throw new Error('personData refused')
    expect(after.counts.due_tasks).toBe(before.counts.due_tasks + 1)
  }, on))

  it("refuses a routine's run, a long job's step, a turn that ended and an unknown turn, and sets nothing", () => inAgent(async h => {
    // A routine's run: the system member's chat, submitted from inside the object.
    const routine: SubmitTurn = {
      chatId: fresh('c_routine'), by: { kind: 'service', memberId: SYSTEM_MEMBER_ID }, model: SETTINGS.model, pickerId: 'sonnet', effort: 'medium',
      sideModel: SETTINGS.sideModel, maxTurns: 25, webFetchDomains: [], input: { clientTurnKey: fresh('key'), text: 'Check stock.', priority: 'next', model: 'sonnet', attachments: [] },
    }
    const run = await h.core.submitTurn(routine, {})
    if ('refused' in run) throw new Error('routine submit refused')
    await settle()
    expect(h.turn(run.turnId)).toMatchObject({ state: 'live', source: 'task' })
    expect(cbs(h).set(run.turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'routine' })

    // A long job's step: a person's turn that carries a job id.
    const step = await liveTurn(h)
    h.sql.exec("UPDATE turns SET job_id = 'j_1', job_n = 1, source = 'job' WHERE turn_id = ?", step.turnId)
    expect(cbs(h).set(step.turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'job' })

    const done = await liveTurn(h)
    await finish(h, done.turnId)
    expect(cbs(h).set(done.turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'turn_not_live' })
    expect(cbs(h).set('t_unknown', { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'turn_not_live' })
    expect(h.dueTasks().filter(t => t.id.startsWith(`${CHECK_BACK_KIND}:`))).toEqual([])
  }, on))

  it('the texts off: the tool is told so and nothing is scheduled; a time or note outside the bounds throws', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    expect(cbs(h, { texts: null }).set(turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'off' })
    expect(waiting(h, chat)).toBeNull()
    for (const minutes of [0, 11, 1.5, Number.NaN]) expect(() => cbs(h).set(turnId, { minutes, note: NOTE }), String(minutes)).toThrow(RangeError)
    for (const note of ['', 'x'.repeat(CHECK_BACK_NOTE_MAX + 1)]) expect(() => cbs(h).set(turnId, { minutes: 2, note })).toThrow(RangeError)
    expect(waiting(h, chat)).toBeNull()
  }, on))
})

describe("the turn it opens (failure 4)", () => {
  it("at its time one turn opens in the chat: the server's, keyed by the chain, on the setting turn's request and connections", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h, undefined, { requestId: 'req-gen', connectionsOff: ['mcp:notes'] })
    cbs(h).set(turnId, { minutes: 3, note: NOTE })
    await finish(h, turnId)
    await h.tick(3 * MIN - 1)
    expect(opened(h, chat)).toEqual([])
    await h.tick(1)
    const [turn, ...more] = opened(h, chat)
    expect(more).toEqual([])
    expect(turn).toMatchObject({
      client_key: checkBackKey(turnId, 1), owner_id: MEMBER, priority: 'next', picker_id: 'sonnet', request_id: 'req-gen', connections_off_json: '["mcp:notes"]',
      text: `check-back 1, 2 left, after 3 min: ${JSON.stringify(NOTE)}`,
    })
    expect(waiting(h, chat)).toBeNull()
    // The chat is told whose words these are, so the screen never draws them as the person's message.
    expect(h.events(turn!.run_id).filter(e => e.type === 'turn.queued' && e.turnId === turn!.turn_id)).toEqual([expect.objectContaining({ source: 'check_back', by: MEMBER })])
    // Nor is it the person asking: what only their own message may do stays off.
    const hash = h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', turn!.turn_id).one().token_hash
    const grant = h.core.checkRunToken(hash, 'mcp')
    expect(grant).toMatchObject({ turnId: turn!.turn_id, connectionsOff: ['mcp:notes'] })
    expect(grant).not.toHaveProperty('personAsking')
  }, on))

  it('carries the job its setting turn picked up, so a spent job\'s tail stays its tail; a person\'s own turn carries none', () => inAgent(async h => {
    const tail = await liveTurn(h)
    // A late resume of a job that ran out (jobs/rules.ts decides by it).
    h.sql.exec("UPDATE turns SET asked_job_id = 'j_spent' WHERE turn_id = ?", tail.turnId)
    cbs(h).set(tail.turnId, { minutes: 3, note: NOTE })
    await finish(h, tail.turnId)
    const own = await liveTurn(h)
    cbs(h).set(own.turnId, { minutes: 3, note: NOTE })
    await finish(h, own.turnId)
    await h.tick(3 * MIN)
    expect(opened(h, tail.chat)).toEqual([expect.objectContaining({ asked_job_id: 'j_spent' })])
    expect(opened(h, own.chat)).toEqual([expect.objectContaining({ asked_job_id: null })])
  }, on))

  it('a pass that runs twice for one check-back opens one turn', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    h.clock.now += MIN
    const task = taskOf(h, chat)
    expect(await cbs(h).due(task)).toEqual({ done: true })
    expect(await cbs(h).due(task)).toEqual({ done: true })
    expect(opened(h, chat).map(t => t.client_key)).toEqual([checkBackKey(turnId, 1)])
  }, on))

  it('set by a turn on Fable 5.2 at High while Max runs Opus 5.6 now: it opens on Fable at High; off now: on the default', () => inAgent(async h => {
    for (const [off, want] of [[false, ['claude-fable-5-2', 'fable', 'high']], [true, ['claude-sonnet-5-6', 'sonnet', 'medium']]] as const) {
      const { turnId, chat } = await liveTurn(h)
      h.sql.exec("UPDATE turns SET model = 'claude-fable-5-2', picker_id = 'fable', effort = 'high' WHERE turn_id = ?", turnId)
      cbs(h).set(turnId, { minutes: 1, note: NOTE })
      await finish(h, turnId)
      h.clock.now += MIN
      const now = { ...SETTINGS, model: 'claude-opus-5-6', pickerId: 'fable', effort: 'xhigh' as const }
      expect(await cbs(h, { settings: async () => (off ? { refused: 'model_off' } : now) }).due(taskOf(h, chat))).toEqual({ done: true })
      expect(opened(h, chat).map(t => [t.model, t.picker_id, t.effort])).toEqual([want])
    }
  }, on))

  it("the setting turn's row gone: the chat's owner gets it on the default model", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    h.clock.now += MIN
    const task = taskOf(h, chat)
    h.sql.exec('DELETE FROM turns WHERE turn_id = ?', turnId)
    const settings = vi.fn(async () => SETTINGS)
    expect(await cbs(h, { settings, defaultSettings: async () => ({ ...SETTINGS, pickerId: 'opus', model: 'claude-opus-5-6' }) }).due(task)).toEqual({ done: true })
    expect(settings).not.toHaveBeenCalled()
    expect(opened(h, chat)).toEqual([expect.objectContaining({ owner_id: MEMBER, picker_id: 'opus', client_key: checkBackKey(turnId, 1) })])
  }, on))
})

describe('the chain (failure 2)', () => {
  it(`each check-back turn may set the next, up to ${CHECK_BACK_CHAIN_MAX}; the last is refused; a person's new message starts again`, () => inAgent(async h => {
    const { turnId: root, chat } = await liveTurn(h)
    let setter = root
    for (let k = 1; k <= CHECK_BACK_CHAIN_MAX; k++) {
      expect(cbs(h).set(setter, { minutes: 2, note: NOTE }), `check-back ${k}`).toMatchObject({ set: true, n: k, left: CHECK_BACK_CHAIN_MAX - k })
      await finish(h, setter)
      await h.tick(2 * MIN)
      const turn = opened(h, chat).at(-1)!
      expect(turn).toMatchObject({ client_key: checkBackKey(root, k), state: 'live' })
      setter = turn.turn_id
    }
    expect(opened(h, chat)).toHaveLength(CHECK_BACK_CHAIN_MAX)
    expect(cbs(h).set(setter, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'cap' })
    expect(waiting(h, chat)).toBeNull()
    await finish(h, setter)
    const again = await liveTurn(h, chat)
    expect(cbs(h).set(again.turnId, { minutes: 2, note: NOTE })).toMatchObject({ set: true, n: 1, left: 2 })
    expect(waiting(h, chat)!.payload).toMatchObject({ rootTurnId: again.turnId, n: 1 })
  }, on))

  it('a key names its chain, its place and its try, and nothing else is one', () => {
    const t = 't_Aaaaaaaaaaaaaaaaaaaaaa'
    expect(checkBackKey(t, 2)).toBe(`cb_${t}.2`)
    expect(checkBackKeyParts(checkBackKey(t, 2))).toEqual({ rootTurnId: t, n: 2, attempt: 0 })
    expect(checkBackKeyParts(checkBackKey(t, 3, 4))).toEqual({ rootTurnId: t, n: 3, attempt: 4 })
    for (const key of [`cb_${t}`, `cb_${t}.0`, `cb_${t}.2.0`, `cb_${t}.2.3.1`, `cb_t_short.1`, `act_${t}.1`, `${checkBackKey(t, 1)} `]) expect(checkBackKeyParts(key), key).toBeNull()
  })

  it('a check-back turn whose key cannot be read is taken for the last of its chain', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    h.sql.exec("UPDATE turns SET source = 'check_back' WHERE turn_id = ?", turnId)
    expect(cbs(h).set(turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'cap' })
    expect(waiting(h, chat)).toBeNull()
  }, on))
})

describe("the person's Stop (failure 5)", () => {
  it('takes the check-back of the turn they stopped, and leaves one another turn set', () => inAgent(async h => {
    h.core.addFinalHook(t => cbs(h).onTurnFinal(t))
    const stopped = await liveTurn(h)
    cbs(h).set(stopped.turnId, { minutes: 5, note: NOTE })
    h.core.stop(stopped.turnId, { kind: 'person', memberId: MEMBER })
    // It goes when the turn is final: once the runner has let the stopped turn go.
    h.push(stopped.turnId, ev.released(null, false))
    await settle()
    expect(h.turn(stopped.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped', person_stop: 1 })
    expect(waiting(h, stopped.chat)).toBeNull()

    const kept = await liveTurn(h)
    cbs(h).set(kept.turnId, { minutes: 5, note: NOTE })
    await finish(h, kept.turnId)
    const later = await liveTurn(h, kept.chat)
    h.core.stop(later.turnId, { kind: 'person', memberId: MEMBER })
    h.push(later.turnId, ev.released(null, false))
    await settle()
    expect(h.turn(later.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
    expect(waiting(h, kept.chat)).toMatchObject({ payload: { setByTurnId: kept.turnId } })
  }, on))

  it("a Stop on the turn that carried the task on, or a Cancel of its job, drops it at its time", () => inAgent(async h => {
    for (const end of ['stop', 'cancel'] as const) {
      const { turnId, chat } = await liveTurn(h)
      expect(cbs(h).set(turnId, { minutes: 4, note: NOTE })).toMatchObject({ set: true })
      await finish(h, turnId)
      // As the engine leaves the setting turn, which had ended: marked by the Stop, or in the job that was cancelled.
      if (end === 'stop') h.sql.exec('UPDATE turns SET person_stop = 1 WHERE turn_id = ?', turnId)
      else {
        h.sql.exec(`INSERT INTO jobs (job_id, chat_id, owner_id, root_turn_id, last_turn_id, state, outcome, pending_n, started_at_ms, deadline_ms, ended_at_ms)
          VALUES ('j_off', ?, ?, ?, ?, 'ended', 'cancelled', 1, 1, 2, 2)`, chat, MEMBER, turnId, turnId)
        h.sql.exec("UPDATE turns SET job_id = 'j_off', job_n = 0 WHERE turn_id = ?", turnId)
      }
      await h.tick(4 * MIN)
      expect(opened(h, chat), end).toEqual([])
      expect(waiting(h, chat), end).toBeNull()
    }
  }, on))

  it('a turn that fails keeps its check-back: the job it started is still running', () => inAgent(async h => {
    h.core.addFinalHook(t => cbs(h).onTurnFinal(t))
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 5, note: NOTE })
    h.push(turnId, ev.started(), ev.finished('error_during_execution'), ev.released(null, false))
    await settle()
    expect(h.turn(turnId)).toMatchObject({ state: 'ended', outcome: 'failed' })
    expect(waiting(h, chat)).not.toBeNull()
  }, on))
})

describe("the person's new message (failure 5b)", () => {
  it('takes the waiting check-back, so nothing opens at its time, and its own reply can set the next from the start', () => inAgent(async h => {
    h.core.addPersonMessageHook(chatId => cbs(h).onPersonMessage(chatId))
    const first = await liveTurn(h)
    cbs(h).set(first.turnId, { minutes: 5, note: NOTE })
    await finish(h, first.turnId)
    // Another chat's message is not this chat's.
    await liveTurn(h)
    expect(waiting(h, first.chat)).not.toBeNull()

    const asked = await liveTurn(h, first.chat)
    expect(waiting(h, first.chat)).toBeNull()
    expect(cbs(h).set(asked.turnId, { minutes: 2, note: NOTE })).toMatchObject({ set: true, n: 1, left: 2 })
    expect(waiting(h, first.chat)!.payload).toMatchObject({ setByTurnId: asked.turnId, rootTurnId: asked.turnId })
    await finish(h, asked.turnId)
    await h.tick(5 * MIN)
    // One turn opened: the one the later message's reply set, never the first.
    expect(opened(h, first.chat).map(t => t.client_key)).toEqual([checkBackKey(asked.turnId, 1)])
  }, on))

  it('a retried send of the message whose turn set it changes nothing, and a refused message takes nothing', () => inAgent(async h => {
    h.core.addPersonMessageHook(chatId => cbs(h).onPersonMessage(chatId))
    const chat = fresh('c_cb')
    await d1Chat(chat, MEMBER)
    const key = fresh('key')
    const sent = await h.submit(chat, key)
    if ('refused' in sent) throw new Error('submit refused')
    await settle()
    cbs(h).set(sent.turnId, { minutes: 5, note: NOTE })
    const before = waiting(h, chat)
    expect(await h.submit(chat, key)).toMatchObject({ turnId: sent.turnId })
    expect(waiting(h, chat)).toEqual(before)
    // A message the paused brand refuses never reached the chat.
    await finish(h, sent.turnId)
    await h.core.pause({ kind: 'person', memberId: MEMBER })
    expect(await h.submit(chat, fresh('key'))).toMatchObject({ refused: { code: 'forbidden', reason: 'paused' } })
    expect(waiting(h, chat)).toEqual(before)
  }, on))

  it('already waiting behind the turn: no check-back is set, so the reply to that message sets it', () => inAgent(async h => {
    h.core.addPersonMessageHook(chatId => cbs(h).onPersonMessage(chatId))
    const { turnId, chat } = await liveTurn(h)
    const next = await h.submit(chat, fresh('key'))
    if ('refused' in next) throw new Error('submit refused')
    await settle()
    expect(h.turn(next.turnId)).toMatchObject({ state: 'queued', source: 'person' })
    expect(cbs(h).set(turnId, { minutes: 2, note: NOTE })).toEqual({ set: false, why: 'message' })
    expect(waiting(h, chat)).toBeNull()
    await finish(h, turnId)
    await settle()
    expect(h.turn(next.turnId).state).toBe('live')
    expect(cbs(h).set(next.turnId, { minutes: 2, note: NOTE })).toMatchObject({ set: true, n: 1 })
  }, on))
})

/** A settings read that answers only when the test says so: what a cancel lands during. */
function gate<T>(answer: () => T) {
  let open!: () => void
  const opened = new Promise<void>(r => { open = r })
  return { open, settings: async () => { await opened; return answer() } }
}

describe('a cancel while the due task runs (failure 5c)', () => {
  it("the person's Stop during the settings read: no turn opens, and nothing comes back", () => inAgent(async h => {
    h.core.addFinalHook(t => cbs(h).onTurnFinal(t))
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    h.clock.now += MIN
    const g = gate(() => SETTINGS)
    const running = cbs(h, { settings: g.settings }).due(taskOf(h, chat))
    h.core.stop(turnId, { kind: 'person', memberId: MEMBER })
    h.push(turnId, ev.released(null, false))
    await settle()
    expect(waiting(h, chat)).toBeNull()
    g.open()
    expect(await running).toEqual({ done: true })
    expect(opened(h, chat)).toEqual([])
    expect(waiting(h, chat)).toBeNull()
  }, on))

  it('a new message during a settings read that then fails: the check-back is not put back to wait again', () => inAgent(async h => {
    h.core.addPersonMessageHook(chatId => cbs(h).onPersonMessage(chatId))
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    h.clock.now += MIN
    const g = gate((): never => { throw new Error('D1 is away') })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const running = cbs(h, { settings: g.settings }).due(taskOf(h, chat))
      await liveTurn(h, chat)
      expect(waiting(h, chat)).toBeNull()
      g.open()
      expect(await running).toEqual({ done: true })
    } finally {
      errors.mockRestore()
    }
    expect(waiting(h, chat)).toBeNull()
    expect(opened(h, chat)).toEqual([])
  }, on))

  it("a cancel inside the submit's own reads: the admission refuses it, and nothing comes back", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    h.clock.now += MIN
    // The submit's D1 read and payload hash are awaits of its own: the cancel lands after `due` has looked.
    const core: CheckBackCore = {
      turn: id => h.core.turn(id),
      chatJob: id => h.core.chatJob(id),
      submitTurn: async (t, extra) => {
        cbs(h).onPersonMessage(chat)
        return h.core.submitTurn(t, extra)
      },
    }
    const running = new CheckBacks({ sql: h.sql, scheduler: h.sched, core, deps: deps(), now: () => h.clock.now }).due(taskOf(h, chat))
    expect(await running).toEqual({ done: true })
    expect(opened(h, chat)).toEqual([])
    expect(waiting(h, chat)).toBeNull()
  }, on))
})

describe('what it waits out, and for how long (failure 6)', () => {
  it('a paused brand: tried again each minute with nothing counted, then opened once when the pause ends', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 2, note: NOTE })
    await finish(h, turnId)
    await h.core.pause({ kind: 'person', memberId: MEMBER })
    const due = h.clock.now + 2 * MIN
    await h.tick(2 * MIN)
    expect(opened(h, chat)).toEqual([])
    expect(waiting(h, chat)).toMatchObject({ dueAtMs: due + CHECK_BACK_RETRY_MS, attempts: 0, state: 'ready', payload: { note: NOTE, n: 1 } })
    await h.tick(CHECK_BACK_RETRY_MS)
    expect(waiting(h, chat)).toMatchObject({ dueAtMs: due + 2 * CHECK_BACK_RETRY_MS, attempts: 0 })
    await h.core.resume({ kind: 'person', memberId: MEMBER })
    await h.tick(CHECK_BACK_RETRY_MS)
    expect(opened(h, chat).map(t => t.client_key)).toEqual([checkBackKey(turnId, 1)])
    expect(waiting(h, chat)).toBeNull()
  }, on))

  it('still not opened an hour past its time: dropped, and the chat is free for the next one', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 2, note: NOTE })
    await finish(h, turnId)
    await h.core.pause({ kind: 'person', memberId: MEMBER })
    await h.tick(2 * MIN)
    expect(waiting(h, chat)).not.toBeNull()
    await h.tick(CHECK_BACK_GIVE_UP_MS)
    expect(waiting(h, chat)).toBeNull()
    expect(opened(h, chat)).toEqual([])
    await h.core.resume({ kind: 'person', memberId: MEMBER })
    const next = await liveTurn(h, chat)
    expect(cbs(h).set(next.turnId, { minutes: 2, note: NOTE })).toMatchObject({ set: true, n: 1 })
  }, on))

  it('a settings read that fails is waited out the same way, never a failed task', () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    h.clock.now += MIN
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await cbs(h, { settings: async () => { throw new Error('D1 is away') } }).due(taskOf(h, chat))).toEqual({ done: true })
      expect(errors).toHaveBeenCalledWith(expect.objectContaining({ event: 'check_back_settings_failed', chatId: chat }))
    } finally {
      errors.mockRestore()
    }
    expect(waiting(h, chat)).toMatchObject({ dueAtMs: h.clock.now + CHECK_BACK_RETRY_MS, attempts: 0 })
    expect(opened(h, chat)).toEqual([])
  }, on))
})

describe('where it never opens (failure 7)', () => {
  it('a chat in the trash, and a member who was removed', () => inAgent(async h => {
    const gone = await liveTurn(h)
    cbs(h).set(gone.turnId, { minutes: 1, note: NOTE })
    await finish(h, gone.turnId)
    await d1Chat(gone.chat, MEMBER, 1)
    await h.tick(MIN)
    expect(opened(h, gone.chat)).toEqual([])
    expect(waiting(h, gone.chat)).toBeNull()
    const removed = await liveTurn(h)
    cbs(h).set(removed.turnId, { minutes: 1, note: NOTE })
    await finish(h, removed.turnId)
    // The authority sweep isn't due yet, so the row is still there when the check-back comes due.
    h.sql.exec("INSERT INTO authority (kind, id, at_ms) VALUES ('member', ?, 0)", MEMBER)
    await h.tick(MIN)
    expect(opened(h, removed.chat)).toEqual([])
    expect(waiting(h, removed.chat)).toBeNull()
  }, on))

  it('a long job took the chat over: the job carries the task on, so no second turn reads the same result', () => inAgent(async h => {
    wireJobs(h, fakeJobDeps())
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 2, note: NOTE })
    h.push(turnId, ev.started(), ev.tool('Bash'), ev.text('working'), ev.checkpoint(3, 'u3', 2), ev.finished('error_max_turns'), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
    await settle()
    await h.tick(0)
    expect(jobsOf(h)).toEqual([expect.objectContaining({ chat_id: chat, root_turn_id: turnId, state: 'running' })])
    await h.tick(2 * MIN)
    expect(opened(h, chat)).toEqual([])
    expect(waiting(h, chat)).toBeNull()
  }, on))

  it('a payload that is not a check-back is dropped loud, never run', () => inAgent(async h => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const payload of [null, {}, { chatId: 'c_1' }, { chatId: 'c_1', again: 't_1' }, { chatId: 'c_1', rootTurnId: 't_1', n: '1', note: NOTE, setByTurnId: 't_1', setAtMs: 0, dueAtMs: 0 }]) {
        expect(await cbs(h).due({ id: checkBackTaskId('c_1'), kind: CHECK_BACK_KIND, gen: 1, dueAtMs: 0, payload, attempts: 0 })).toEqual({ done: true })
      }
      expect(errors).toHaveBeenCalledTimes(5)
    } finally {
      errors.mockRestore()
    }
    expect(h.turns()).toEqual([])
  }, on))
})

describe('a check-back turn cancelled before it started (failure 8)', () => {
  /** A check-back turn queued behind a person's live turn, then cancelled by a pause. */
  async function cancelled(h: Harness) {
    h.core.addFinalHook(t => cbs(h).onTurnFinal(t))
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 2, note: NOTE })
    await finish(h, turnId)
    h.clock.now += 2 * MIN
    const busy = await liveTurn(h, chat)
    await h.tick(0)
    const [first] = opened(h, chat)
    expect(first).toMatchObject({ state: 'queued', client_key: checkBackKey(turnId, 1) })
    await h.core.pause({ kind: 'person', memberId: MEMBER })
    // The pause stops the live turn too: once its runner lets it go, the chat's run is free again.
    h.push(busy.turnId, ev.released(null, false))
    await settle()
    expect(h.turn(busy.turnId).state).toBe('ended')
    expect(h.turn(first!.turn_id)).toMatchObject({ state: 'cancelled', cancel_why: 'paused' })
    return { root: turnId, chat, first: first! }
  }

  it('is sent again a minute later with the same text, as the next try of the same place in the chain', () => inAgent(async h => {
    const { root, chat, first } = await cancelled(h)
    expect(waiting(h, chat)).toMatchObject({ dueAtMs: h.clock.now + CHECK_BACK_RETRY_MS, payload: { chatId: chat, again: first.turn_id } })
    await h.core.resume({ kind: 'person', memberId: MEMBER })
    await h.tick(CHECK_BACK_RETRY_MS)
    const tries = opened(h, chat)
    expect(tries.map(t => [t.client_key, t.text])).toEqual([[checkBackKey(root, 1), first.text], [checkBackKey(root, 1, 1), first.text]])
    expect(waiting(h, chat)).toBeNull()
    // The second try still stands at place 1: the turn it opens may set check-back 2.
    const second = tries[1]!
    expect(h.turn(second.turn_id).state).toBe('live')
    expect(cbs(h).set(second.turn_id, { minutes: 1, note: NOTE })).toMatchObject({ set: true, n: 2 })
  }, on))

  it(`gives up after ${CHECK_BACK_MAX_TRIES} tries, and never replaces a check-back set meanwhile`, () => inAgent(async h => {
    const { root, chat, first } = await cancelled(h)
    h.sql.exec('UPDATE turns SET client_key = ? WHERE turn_id = ?', checkBackKey(root, 1, CHECK_BACK_MAX_TRIES - 1), first.turn_id)
    await h.core.resume({ kind: 'person', memberId: MEMBER })
    await h.tick(CHECK_BACK_RETRY_MS)
    expect(opened(h, chat)).toHaveLength(1)
    expect(waiting(h, chat)).toBeNull()

    // Another turn's check-back holds the chat when a cancelled one would come back: the new one stays as it is.
    const other = await cancelled(h)
    await h.core.resume({ kind: 'person', memberId: MEMBER })
    h.sched.cancel(checkBackTaskId(other.chat))
    const newer = await liveTurn(h, other.chat)
    expect(cbs(h).set(newer.turnId, { minutes: 7, note: 'the newer job' })).toMatchObject({ set: true, n: 1 })
    const held = waiting(h, other.chat)
    cbs(h).onTurnFinal(h.turn(other.first.turn_id))
    expect(waiting(h, other.chat)).toEqual(held)
  }, on))
})

describe('a reload (failure 9)', () => {
  it("the turn's own row says it is the server's, and a stored page leaves it out without losing a row or a quoted message", () => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    cbs(h).set(turnId, { minutes: 1, note: NOTE })
    await finish(h, turnId)
    await h.tick(MIN)
    const [turn] = opened(h, chat)
    h.push(turn!.turn_id, ev.started(), ev.text('Your image is ready.'), ev.success(), ev.released(null, false))
    await settle()
    const rows = storedProjection(h.sql, turn!.turn_id)!.rows
    expect(rows[0]).toMatchObject({ id: `${turn!.turn_id}.u`, role: 'user', extra_json: JSON.stringify({ source: 'check_back' }) })

    const page = fresh('c_page')
    await d1Chat(page, MEMBER)
    const insert = (id: string, pos: number, role: string, text: string, extra: object | null) =>
      env.DB.prepare(`INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, part_json, extra_json, model, at_ms)
        VALUES (?, ?, 'r_1', ?, ?, ?, ?, ?, ?, ?, NULL, ?)`)
        .bind(`${page}${id}`, page, id.split('.')[0], pos, role, role === 'user' ? MEMBER : null, text, role === 'agent' ? JSON.stringify({ type: 'text', text }) : null,
          extra === null ? null : JSON.stringify(extra), 1_000 + pos).run()
    await insert('t_a.u', 0, 'user', 'Make the banner.', null)
    await insert('t_a.0', 1, 'agent', "It's rendering. I'll look again in 2 minutes.", { trace: 't_a' })
    await insert('t_b.u', 2, 'user', 'check-back 1, 2 left', { source: 'check_back' })
    await insert('t_b.0', 3, 'agent', 'Your banner is ready.', { trace: 't_b' })
    await insert('t_c.u', 4, 'user', 'Make it wider.', { quote: 'Your banner is ready.' })
    const got = await chatStore({ db: env.DB }).messages(page, null, 4)
    expect(got.map(m => [m.id.slice(page.length), m.role])).toEqual([['t_c.u', 'user'], ['t_b.0', 'agent'], ['t_a.0', 'agent'], ['t_a.u', 'user']])
  }, on))
})
