// A new chat's session started ahead (`SESSION_PRESTART`, prestart.ts) from the socket's `prepare`, on the turn
// engine's harness (real SQLite, the test D1, the fake pool). Ways it could fail, written first:
// - a v1 socket, the smoke member's, or a message with a bad id starts something;
// - a chat with a turn, another person's chat, a deleted one, or an id another person holds gets a spare;
// - a chat's signal counts twice within 30 s, or spends one of the person's again; three chats opened in a row don't each
//   get theirs, or a person gets more than their burst;
// - the spare's launch isn't what the chat's first turn then sends (another session id, model, prompt or flag), so
//   the runner would never take it; or the launch carries anything of a turn (a token, a message, an attachment);
// - an id held by one person can be taken by another's first send, or the hold makes a chat row anywhere;
// - a signal the runner skipped, refused or failed holds the id (or moves an earlier hold's end), or a repeat ends one;
// - with the switch off anything is read, held or sent;
// - the chat's first turn doesn't say what became of its signal (none reached the object, one dropped by the limit, one
//   refused because the send came first, one the runner took), or a dropped signal hides an earlier one's outcome.
// - a later turn (a returning one, a start after a reset) says nothing, or says an earlier turn's signal again; or any turn
//   says it with the switch off.
// - the spare goes without its prestart token, or with one that isn't list-only, this person's, this chat's and short;
//   or one is minted for a signal that is refused (another person's chat, a deleted one, one with a turn).
// - a started chat's page or released turn gets no resumed spare, or one on another session or checkpoint than the chat's
//   next turn resumes, so the runner would never take it; or one goes for another person's chat, a deleted one, one with
//   a turn in flight or one with no checkpoint; or its token reads anything but that chat's own session, or opens more
//   than the list methods and the store; or a turn that isn't a person's own message, or ran with the session not kept,
//   starts one.
import { describe, expect, it } from 'vitest'
import { env } from 'cloudflare:workers'
import { RunStart, type RunEventBody } from '../../../shared/protocol/index.ts'
import { SpareStart } from '../../../shared/protocol/spare.ts'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { MEMBER, MIN, OTHER, T0, d1Chat, ev, inAgent, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
import type { SocketPrincipal } from './sockets.ts'
import type { Refusal } from './ports.ts'
import { PREPARE_BURST, PREPARE_EVERY_MS, PRESTART_HOLD_MS } from './prestart-hold.ts'
import { hashRunToken, PRESTART_TOKEN_TTL_MS } from './tokens.ts'

const HOUR = 60 * MIN
const person = (memberId: string): SocketPrincipal => ({ kind: 'person', memberId, role: 'member', expMs: T0 + 2 * HOUR })
const smoke: SocketPrincipal = { kind: 'smoke', memberId: 'm_smoke', role: null, expMs: null }

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}

/** The browser's `prepare` on a socket at this version; the outcome, or null when the hub passed nothing on. */
async function prepare(h: Harness, chatId: unknown, o: { p?: SocketPrincipal; v?: string } = {}) {
  const { ws } = h.connect(o.p ?? person(MEMBER), o.v ?? '2')
  const before = h.prepared.length
  await h.say(ws!, { type: 'prepare', chatId, model: 'sonnet' })
  if (h.prepared.length === before) return null
  return h.prepared.at(-1)!
}
const spares = (h: Harness) => h.pool.calls.filter(c => c.method === 'prestart').map(c => c.args[0] as SpareStart)
/** The prestart token each `prestart` was sent with. */
const prestartTokens = (h: Harness) => h.pool.calls.filter(c => c.method === 'prestart').map(c => c.args[1] as string)
/** The tool stamp each `prestart` was sent with (none: undefined). */
const prestartStamps = (h: Harness) => h.pool.calls.filter(c => c.method === 'prestart').map(c => c.args[2] as string | undefined)
/** Whose each `prestart` said it is. */
const prestartPeople = (h: Harness) => h.pool.calls.filter(c => c.method === 'prestart').map(c => c.args[3] as string)
const listOnlyRows = (h: Harness) => h.sql.exec<{ token_hash: string; chat_id: string; member_id: string; session_id: string; routes_open: string; issued_at_ms: number; expires_at_ms: number }>(
  'SELECT token_hash, chat_id, member_id, session_id, routes_open, issued_at_ms, expires_at_ms FROM run_tokens WHERE list_only = 1').toArray().map(r => ({ ...r }))
const held = (h: Harness) => h.sql.exec<{ chat_id: string; owner_id: string }>('SELECT chat_id, owner_id FROM prestart_chats').toArray().map(r => ({ ...r }))

describe("a new chat's page asks for its session ahead", () => {
  it("sends the chat's first launch to a running runner, and the first turn's start is that launch, under the same session id", () => inAgent(async h => {
    expect(await prepare(h, 'c-new')).toBe('started')
    const [spare] = spares(h)
    expect(SpareStart.strict().safeParse(spare).success).toBe(true)
    for (const k of ['runToken', 'runId', 'prompt', 'attachments', 'resume', 'expect', 'titleFrom', 'live', 'noFiles']) expect(spare).not.toHaveProperty(k)
    const a = ok(await h.submit('c-new', 'key-first1'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _ti, live: _l, noFiles: _n, ...launch } = start
    expect(launch).toEqual(spare)
    // The hold is used up by the start.
    expect(held(h)).toEqual([])
  }))

  it("sends the spare a prestart token: list-only, this person's, this chat's, under the spare's session id, for a spare's life", () => inAgent(async h => {
    const t0 = h.clock.now
    expect(await prepare(h, 'c-token')).toBe('started')
    const [spare] = spares(h)
    const [token] = prestartTokens(h)
    expect(listOnlyRows(h)).toEqual([{
      token_hash: await hashRunToken(token!), chat_id: 'c-token', member_id: MEMBER, session_id: spare!.sessionId, routes_open: ',mcp,',
      issued_at_ms: t0, expires_at_ms: t0 + PRESTART_TOKEN_TTL_MS,
    }])
    expect(h.core.checkRunToken(await hashRunToken(token!), 'mcp')).toMatchObject({ chatId: 'c-token', memberId: MEMBER, listOnly: true })
    expect(h.core.checkRunToken(await hashRunToken(token!), 'model')).toEqual({ refused: 'closed' })
    // The chat's first turn runs on its own token, a run's.
    const a = ok(await h.submit('c-token', 'key-token1'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(s => s.runId === a.turnId)!
    expect(start.runToken).not.toBe(token)
    expect(h.core.checkRunToken(await hashRunToken(start.runToken), 'mcp')).not.toHaveProperty('listOnly')
  }))

  it('a v1 socket and the smoke member pass nothing on; a bad id is dropped as a bad message', () => inAgent(async h => {
    expect(await prepare(h, 'c-v1', { v: '1' })).toBeNull()
    expect(await prepare(h, 'c-smoke', { p: smoke, v: '2' })).toBeNull()
    expect(await prepare(h, 'bad id!')).toBeNull()
    expect(spares(h)).toEqual([])
    expect(held(h)).toEqual([])
  }))

  it('tasks opened in a row each count, up to a burst of 4 per person, then one per 30 s: the rest are dropped unread', () => inAgent(async h => {
    expect([PREPARE_BURST, PREPARE_EVERY_MS]).toEqual([4, 30_000])
    for (const id of ['c-a', 'c-b', 'c-c', 'c-d']) expect(await prepare(h, id)).toBe('started')
    expect(await prepare(h, 'c-e')).toBe('rate_limited')
    // Another person has their own count.
    expect(await prepare(h, 'c-f', { p: person(OTHER) })).toBe('started')
    expect(prestartPeople(h)).toEqual([MEMBER, MEMBER, MEMBER, MEMBER, OTHER])
    h.clock.now += PREPARE_EVERY_MS - 1
    expect(await prepare(h, 'c-g')).toBe('rate_limited')
    h.clock.now += 1
    expect(await prepare(h, 'c-g')).toBe('started')
    expect(spares(h).map(s => s.chatId)).toEqual(['c-a', 'c-b', 'c-c', 'c-d', 'c-f', 'c-g'])
  }))

  it("a chat's own signal counts once per 30 s, and its repeats spend none of the person's", () => inAgent(async h => {
    expect(await prepare(h, 'c-a')).toBe('started')
    for (let i = 0; i < 10; i++) expect(await prepare(h, 'c-a')).toBe('rate_limited')
    for (const id of ['c-b', 'c-c', 'c-d']) expect(await prepare(h, id)).toBe('started')
    h.clock.now += PREPARE_EVERY_MS
    expect(await prepare(h, 'c-a')).toBe('started')
    // A clock that steps back an hour doesn't hold the chat, or the person, until it catches up.
    h.clock.now -= HOUR
    expect(await prepare(h, 'c-a')).toBe('started')
  }))

  it.each([
    ['a chat with a turn', 'c-turned', async (h: Harness, id: string) => { ok(await h.submit(id, 'key-before')) }],
    ["another person's chat", 'c-theirs', async (_h: Harness, id: string) => { await d1Chat(id, OTHER) }],
    ['a deleted chat of its own', 'c-binned', async (_h: Harness, id: string) => { await d1Chat(id, MEMBER, 1) }],
    ['an id another person holds', 'c-held-by', async (h: Harness, id: string) => { expect(await prepare(h, id, { p: person(OTHER) })).toBe('started') }],
  ])('refuses %s: nothing sent, nothing held for this person', (_what, id, given) => inAgent(async h => {
    await given(h, id)
    const before = spares(h).length
    expect(await prepare(h, id)).toBe('refused')
    expect(spares(h)).toHaveLength(before)
    expect(held(h).filter(r => r.owner_id === MEMBER)).toEqual([])
    expect(listOnlyRows(h).filter(r => r.member_id === MEMBER)).toEqual([])
  }))

  it("takes its own chat with no turn yet (route 23's row made, no message sent)", () => inAgent(async h => {
    await d1Chat('c-mine', MEMBER)
    expect(await prepare(h, 'c-mine')).toBe('started')
  }))

  it("an id held by one person is not found to another's first send, until the hold ends; the hold makes no chat row", () => inAgent(async h => {
    expect(await prepare(h, 'c-held')).toBe('started')
    expect(h.sql.exec("SELECT 1 FROM chat_state WHERE chat_id = 'c-held'").toArray()).toEqual([])
    expect(await d1Row('c-held')).toBeNull()
    expect(await h.submit('c-held', 'key-other1', { member: OTHER })).toEqual({ refused: { code: 'not_found' } })
    h.clock.now += PRESTART_HOLD_MS
    // Its hold over, the id is the first sender's (route 29 has D1's word on whose chat it is).
    const b = ok(await h.submit('c-held', 'key-other2', { member: OTHER }))
    await settle()
    // Never under the other person's held session id.
    expect(h.turn(b.turnId).session_id).not.toBe(spares(h)[0]!.sessionId)
  }))

  it('an unused hold leaves nothing behind: gone with the next signal after it ends', () => inAgent(async h => {
    expect(await prepare(h, 'c-unused')).toBe('started')
    h.clock.now += 2 * PRESTART_HOLD_MS
    expect(await prepare(h, 'c-next')).toBe('started')
    expect(held(h).map(r => r.chat_id)).toEqual(['c-next'])
    expect(h.sql.exec("SELECT 1 FROM chat_state WHERE chat_id = 'c-unused'").toArray()).toEqual([])
    expect(await d1Row('c-unused')).toBeNull()
  }))

  it("a runner not up, or a container not running, starts nothing: the pool's answer is only logged", () => inAgent(async h => {
    h.pool.prestartAnswer = { skipped: 'not_running' }
    expect(await prepare(h, 'c-cold')).toBe('not_running')
  }))

  it.each<[string, Harness['pool']['prestartAnswer'], string]>([
    ['skipped', { skipped: 'no_route' }, 'no_route'],
    ['refused', { refused: 'full' }, 'full'],
    ['failed', new Error('down'), 'failed'],
  ])('a signal the runner %s holds nothing, and leaves an earlier hold as it was', (_what, answer, outcome) => inAgent(async h => {
    h.pool.prestartAnswer = answer
    expect(await prepare(h, 'c-none')).toBe(outcome)
    expect(held(h)).toEqual([])
    // Another person may still start the chat.
    ok(await h.submit('c-none', 'key-other3', { member: OTHER }))
    // An earlier hold keeps its end: the signal after it, answered so, moves nothing.
    h.pool.prestartAnswer = { started: true }
    h.clock.now += PREPARE_EVERY_MS
    expect(await prepare(h, 'c-kept')).toBe('started')
    const until = () => h.sql.exec<{ until_ms: number }>("SELECT until_ms FROM prestart_chats WHERE chat_id = 'c-kept'").one().until_ms
    const first = until()
    h.clock.now += PREPARE_EVERY_MS
    h.pool.prestartAnswer = answer
    expect(await prepare(h, 'c-kept')).toBe(outcome)
    expect(until()).toBe(first)
  }))

  it("a repeat signal the runner started again (its spare refreshed) keeps the session id and moves the hold's end", () => inAgent(async h => {
    expect(await prepare(h, 'c-again')).toBe('started')
    h.clock.now += PREPARE_EVERY_MS
    expect(await prepare(h, 'c-again')).toBe('started')
    const [a, b] = spares(h)
    expect(b).toEqual(a)
    const row = h.sql.exec<{ until_ms: number }>("SELECT until_ms FROM prestart_chats WHERE chat_id = 'c-again'").one()
    expect(row.until_ms).toBe(h.clock.now + PRESTART_HOLD_MS)
  }))

  it('with the switch off nothing is read, held or sent', () => inAgent(async h => {
    h.core.prestartOn = false
    expect(await prepare(h, 'c-off')).toBe('off')
    expect(spares(h)).toEqual([])
    expect(held(h)).toEqual([])
    expect(h.sql.exec('SELECT 1 FROM prestart_people').toArray()).toEqual([])
  }))
})

describe("a chat's first turn says what became of its prepare", () => {
  const recordOf = (h: Harness, runId: string, turnId: string) =>
    (h.events(runId).find(e => e.type === 'turn.finished' && e.turnId === turnId) as { timing?: { prestart?: string } }).timing
  /** Sends the chat's first message, lets its turn end, and reads the record's word. */
  async function firstTurn(h: Harness, chatId: string, key: string): Promise<string | undefined> {
    const a = ok(await h.submit(chatId, key))
    await settle()
    h.push(a.turnId, ev.started(), { ...ev.success(), timing: { marks: { user: 1, end: 2 }, sdk: {}, tools: [] } } as RunEventBody)
    await settle()
    return recordOf(h, a.runId, a.turnId)?.prestart
  }

  it.each<[string, (h: Harness) => Promise<unknown>, string | undefined]>([
    ['no signal reached the object', async () => undefined, 'none'],
    ['the runner took the spare', async h => { await prepare(h, 'c-rec') }, 'started'],
    ['the runner skipped it', async h => { h.pool.prestartAnswer = { skipped: 'no_route' }; await prepare(h, 'c-rec') }, 'no_route'],
    ['the switch was off', async h => { h.core.prestartOn = false; await prepare(h, 'c-rec') }, undefined],
    ['the person already spent their signals', async h => { for (let i = 0; i < PREPARE_BURST; i++) await prepare(h, `c-other-${i}`); await prepare(h, 'c-rec') }, 'rate_limited'],
  ])('%s: %s', (_what, given, note) => inAgent(async h => {
    await given(h)
    expect(await firstTurn(h, 'c-rec', 'key-rec001')).toBe(note)
  }))

  it('a dropped signal for a chat leaves what an earlier signal for it noted', () => inAgent(async h => {
    expect(await prepare(h, 'c-rec')).toBe('started')
    expect(await prepare(h, 'c-rec')).toBe('rate_limited')
    expect(await firstTurn(h, 'c-rec', 'key-rec002')).toBe('started')
  }))

  it('a signal dropped later than 30 s after the noted one replaces its word, and so does one after the clock stepped back', () => inAgent(async h => {
    for (const [i, step] of [PREPARE_EVERY_MS, -HOUR].entries()) {
      const id = `c-stale-${i}`
      h.sql.exec('DELETE FROM prestart_people')
      expect(await prepare(h, id)).toBe('started')
      h.clock.now += step
      // The person's own are spent on other tasks.
      for (let n = 0; n < PREPARE_BURST; n++) await prepare(h, `c-spend-${i}-${n}`)
      expect(await prepare(h, id)).toBe('rate_limited')
      expect(await firstTurn(h, id, `key-stale-00${i}`)).toBe('rate_limited')
    }
  }))

  it("a signal still at the runner when the task's turn starts is that turn's word alone: its outcome is not left for the next turn", () => inAgent(async h => {
    const send = h.pool.prestart!.bind(h.pool)
    let release!: () => void
    const gate = new Promise<void>(r => (release = r))
    h.pool.prestart = async (...a) => { await gate; return send(...a) }
    const { ws } = h.connect(person(MEMBER), '2')
    await h.say(ws!, { type: 'prepare', chatId: 'c-slow', model: 'sonnet' })
    await settle()
    const TIMING = { marks: { user: 1, end: 2 }, sdk: {}, tools: [] }
    const first = ok(await h.submit('c-slow', 'key-slow00001'))
    await settle()
    release()
    expect(await h.prepared.at(-1)).toBe('started')
    h.push(first.turnId, ev.started(), ev.checkpoint(1, 'u1', 0), { ...ev.success(), timing: TIMING } as RunEventBody, ev.released({ mainEntries: 1, lastUuid: 'u1', lastUuidIndex: 0 }))
    await settle()
    expect(recordOf(h, first.runId, first.turnId)?.prestart).toBe('in_flight')
    expect(await firstTurn(h, 'c-slow', 'key-slow00002')).toBe('none')
  }))

  it('a signal that comes after the send was admitted is refused, and the first turn says so', () => inAgent(async h => {
    const a = ok(await h.submit('c-late', 'key-late001'))
    expect(await prepare(h, 'c-late')).toBe('refused')
    await settle()
    h.push(a.turnId, ev.started(), { ...ev.success(), timing: { marks: { user: 1, end: 2 }, sdk: {}, tools: [] } } as RunEventBody)
    await settle()
    expect(recordOf(h, a.runId, a.turnId)?.prestart).toBe('refused')
  }))

  it("a returning turn says its own: what became of the signal since the last turn, never that turn's again", () => inAgent(async h => {
    const TIMING = { marks: { user: 1, end: 2 }, sdk: {}, tools: [] }
    const answer = (turnId: string, entries: number) => h.push(turnId, ev.started(), ev.checkpoint(entries, `u${entries}`, entries - 1), { ...ev.success(), timing: TIMING } as RunEventBody, ev.released({ mainEntries: entries, lastUuid: `u${entries}`, lastUuidIndex: entries - 1 }))
    expect(await prepare(h, 'c-two')).toBe('started')
    const first = ok(await h.submit('c-two', 'key-two00001'))
    await settle()
    answer(first.turnId, 1)
    await settle()
    // The page is open still and says nothing more; then the person comes back and it does.
    const next = ok(await h.submit('c-two', 'key-two00002'))
    await settle()
    answer(next.turnId, 2)
    await settle()
    h.clock.now += PREPARE_EVERY_MS
    h.pool.prestartAnswer = { refused: 'chat_busy' }
    expect(await prepare(h, 'c-two')).toBe('chat_busy')
    const back = ok(await h.submit('c-two', 'key-two00003'))
    await settle()
    answer(back.turnId, 3)
    await settle()
    expect([first, next, back].map(t => recordOf(h, t.runId, t.turnId)?.prestart)).toEqual(['started', 'none', 'chat_busy'])
  }))

  it("a start in a fresh session after the chat's session was reset says its own too", () => inAgent(async h => {
    const TIMING = { marks: { user: 1, end: 2 }, sdk: {}, tools: [] }
    const answer = (turnId: string) => h.push(turnId, ev.started(), ev.checkpoint(1, 'u1', 0), { ...ev.success(), timing: TIMING } as RunEventBody, ev.released({ mainEntries: 1, lastUuid: 'u1', lastUuidIndex: 0 }))
    expect(await prepare(h, 'c-reset')).toBe('started')
    const first = ok(await h.submit('c-reset', 'key-reset0001'))
    await settle()
    answer(first.turnId)
    await settle()
    expect(h.core.resetSession('c-reset', { kind: 'person', memberId: MEMBER })).toEqual({ ok: true })
    const next = ok(await h.submit('c-reset', 'key-reset0002'))
    await settle()
    answer(next.turnId)
    await settle()
    expect(recordOf(h, first.runId, first.turnId)?.prestart).toBe('started')
    expect(recordOf(h, next.runId, next.turnId)?.prestart).toBe('none')
  }))
})


describe("a started chat's session, resumed ahead", () => {
  const TIMING = { marks: { user: 1, end: 2 }, sdk: {}, tools: [] }
  const checkpointOf = (n: number) => ({ mainEntries: n, lastUuid: `u${n}`, lastUuidIndex: n - 1 })
  const answer = (h: Harness, turnId: string, n: number) =>
    h.push(turnId, ev.started(), ev.checkpoint(n, `u${n}`, n - 1), { ...ev.success(), timing: TIMING } as RunEventBody, ev.released(checkpointOf(n)))
  /** A chat of `member` with one answered turn: its session resumable from checkpoint 1. */
  const answered = async (h: Harness, chatId: string, member = MEMBER) => {
    const a = ok(await h.submit(chatId, `key-${chatId}-1`, { member }))
    await settle()
    answer(h, a.turnId, 1)
    await settle()
    await h.core.rolling
    return a
  }
  const transcriptRows = (h: Harness) => listOnlyRows(h).filter(r => r.routes_open === ',mcp,store,')

  it("a released turn asks for the chat's next turn's process, resumed from the checkpoint it left, and that turn's start is the same launch", () => inAgent(async h => {
    const t0 = h.clock.now
    const a = await answered(h, 'c-roll')
    const spare = spares(h).at(-1)!
    expect(spare).toMatchObject({ chatId: 'c-roll', sessionId: h.turn(a.turnId).session_id, expect: checkpointOf(1) })
    expect(SpareStart.strict().safeParse(spare).success).toBe(true)
    // Its token: this person, this chat, this session; the list methods and the store's reads, for a spare's life.
    const token = prestartTokens(h).at(-1)!
    expect(transcriptRows(h)).toEqual([{ token_hash: await hashRunToken(token), chat_id: 'c-roll', member_id: MEMBER, session_id: spare.sessionId, routes_open: ',mcp,store,', issued_at_ms: t0, expires_at_ms: t0 + PRESTART_TOKEN_TTL_MS }])
    for (const route of ['model', 'files', 'events', 'audit'] as const) expect(h.core.checkRunToken(await hashRunToken(token), route)).toEqual({ refused: 'closed' })
    // The chat's next turn resumes on that checkpoint, on the spare's launch.
    const b = ok(await h.submit('c-roll', 'key-c-roll-2'))
    await settle()
    const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(r => r.runId === b.turnId)!
    expect(start).toMatchObject({ resume: true, expect: checkpointOf(1), sessionId: spare.sessionId })
    const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _ti, live: _l, toolStamp: _s, noFiles: _n, ...launch } = start
    const { expect: _se, ...spareLaunch } = spare
    expect(launch).toEqual(spareLaunch)
  }))

  const STAMP = 'a'.repeat(64)
  it("the page's ask sends what the spare's tool servers list under its token (the builder's stamp for this person, no connection off), the first turn's own; a released turn's ask sends none", () => inAgent(async h => {
    expect(await prepare(h, 'c-stamp')).toBe('started')
    expect(prestartStamps(h)).toEqual([STAMP])
    const a = await answered(h, 'c-stamp')
    expect(h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as RunStart).find(r => r.runId === a.turnId)!.toolStamp).toBe(STAMP)
    // The released turn's spare: its turn's stamp may hold connections that turn switched off, which a prestart token never does.
    expect(prestartStamps(h)).toEqual([STAMP, undefined])
    h.clock.now += PREPARE_EVERY_MS
    expect(await prepare(h, 'c-stamp')).toBe('started')
    expect(prestartStamps(h)).toEqual([STAMP, undefined, STAMP])
    // Whichever asks, the runner is told whose it is.
    expect(prestartPeople(h)).toEqual([MEMBER, MEMBER, MEMBER])
  }, { systemPrompt: async (_turnId, _web, run) => ({ text: 'built', version: 3, ...(run === undefined ? {} : { toolStamp: (run.connectionsOff ?? []).length === 0 ? STAMP : 'b'.repeat(64) }) }) }))

  it('a prompt with no stamp (the copy has no lists yet) sends none: the first turn reads its lists', () => inAgent(async h => {
    expect(await prepare(h, 'c-nostamp')).toBe('started')
    expect(prestartStamps(h)).toEqual([undefined])
  }))

  it("a started chat's page asks for it too, as a resume on the chat's checkpoint", () => inAgent(async h => {
    await answered(h, 'c-open')
    h.clock.now += PREPARE_EVERY_MS
    const before = spares(h).length
    expect(await prepare(h, 'c-open')).toBe('started')
    expect(spares(h)).toHaveLength(before + 1)
    expect(spares(h).at(-1)).toMatchObject({ chatId: 'c-open', expect: checkpointOf(1) })
    expect(held(h)).toEqual([])
  }))

  it.each([
    ["another person's started chat", async (h: Harness) => { await answered(h, 'c-x', OTHER) }],
    ['a deleted one', async (h: Harness) => { await answered(h, 'c-x'); await d1Chat('c-x', MEMBER, 1) }],
    ['one with a turn in flight', async (h: Harness) => { await answered(h, 'c-x'); ok(await h.submit('c-x', 'key-c-x-2')); await settle() }],
    ['one whose session has no checkpoint', async (h: Harness) => {
      const a = ok(await h.submit('c-x', 'key-c-x-1'))
      await settle()
      h.push(a.turnId, ev.started(), { ...ev.success(), timing: TIMING } as RunEventBody, ev.released(null, false))
      await settle()
      await h.core.rolling
    }],
  ])("refuses %s on the page's ask: nothing sent, no token minted", (_what, given) => inAgent(async h => {
    await given(h)
    h.clock.now += PREPARE_EVERY_MS
    const [sent, minted] = [spares(h).length, transcriptRows(h).length]
    expect(await prepare(h, 'c-x')).toBe('refused')
    expect(spares(h)).toHaveLength(sent)
    expect(transcriptRows(h)).toHaveLength(minted)
  }))

  it("only a person's own message, with the session kept, asks at its release", () => inAgent(async h => {
    const a = ok(await h.submit('c-kinds', 'key-c-kinds-1'))
    await settle()
    // As a turn whose start said the session isn't kept.
    const start = JSON.parse(h.turn(a.turnId).start_json!) as Record<string, unknown>
    h.sql.exec('UPDATE turns SET start_json = ? WHERE turn_id = ?', JSON.stringify({ ...start, keepSession: false }), a.turnId)
    answer(h, a.turnId, 1)
    await settle()
    await h.core.rolling
    expect(spares(h)).toEqual([])
    const b = ok(await h.submit('c-kinds', 'key-c-kinds-2'))
    await settle()
    h.sql.exec("UPDATE turns SET source = 'job' WHERE turn_id = ?", b.turnId)
    answer(h, b.turnId, 2)
    await settle()
    await h.core.rolling
    expect(spares(h)).toEqual([])
  }))

  it("a turn's own typed links never go with the next turn's process: its launch is the next turn's", () => inAgent(async h => {
    const a = ok(await h.submit('c-typed', 'key-c-typed-1'))
    await settle()
    const start = JSON.parse(h.turn(a.turnId).start_json!) as Record<string, unknown>
    h.sql.exec('UPDATE turns SET start_json = ? WHERE turn_id = ?', JSON.stringify({ ...start, webFetchTyped: ['https://example.com/a'] }), a.turnId)
    answer(h, a.turnId, 1)
    await settle()
    await h.core.rolling
    expect(spares(h).at(-1)).toMatchObject({ chatId: 'c-typed', expect: checkpointOf(1) })
    expect(spares(h).at(-1)).not.toHaveProperty('webFetchTyped')
  }))

  it('with the switch off a released turn asks nothing', () => inAgent(async h => {
    h.core.prestartOn = false
    await answered(h, 'c-off')
    expect(spares(h)).toEqual([])
    expect(listOnlyRows(h)).toEqual([])
  }))
})

/** The chat's row in D1, if any. */
const d1Row = (chatId: string) => env.DB.prepare('SELECT id FROM chats WHERE id = ?').bind(chatId).first()
