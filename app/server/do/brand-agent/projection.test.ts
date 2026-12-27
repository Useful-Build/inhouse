// The history projection to D1 (p3-design 4.8) and a chat delete's endings (route 27, 4.6), through the engine on a
// real BrandAgent SQLite and the test D1. Expected rows are literals written from the design (ids `<turnId>.u` and
// `<turnId>.<n>`, positions from the chat's `next_pos` at the turn's end), never read from the code. Ways it can fail,
// written down first:
//  1. a final turn's rows aren't fixed in the final-state step, or get new positions on a retry (a doubled or moved
//     message after a reload);
//  2. a failed D1 batch, or one whose reply was lost after it committed, leaves the history short or doubled, or the
//     retry doesn't survive a reset;
//  3. `getChat`'s runs drop an ended run before its turns are in D1 (nothing to replay them from);
//  4. a chat delete ends a turn outside `storeFinal`, starts a queued turn on the way (a reserve, a placement), or
//     touches another chat's turns;
//  5. a failed, stopped or never-run turn's end leaves no row, so after a reload the chat shows the question and silence
//     where the live stream showed a failure, a stopped note or a "busy" / "paused" line (a pause during a cold boot
//     leaves the turn `ended`, not `cancelled`); the row isn't replayed by a flush retry; or it lands in the agent's own
//     history (`user`/`agent` rows);
//     or a result's turn that was stopped while it waited leaves rows that say the agent went on, though it never ran;
//  6. a turn's file notes (a file not saved, earlier files left out) are live only, so a reload drops them, or show twice.
import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { openStores } from '../../db/stores.ts'
import { person } from '../../db/test-support.ts'
import { MIN, SEC, T0, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { TurnRow } from './core.ts'

const stores = openStores(env)
let owner: string
beforeAll(async () => {
  owner = await person(stores, { email: `proj-${Math.random()}@example.test`, subject: `proj-${Math.random()}`, role: 'member' })
})

let n = 0
/** A chat in D1 (route 23 made it), last active long before the turns. */
async function chat(): Promise<string> {
  const id = `c_proj_${++n}_${Math.random().toString(36).slice(2, 8)}`
  await env.DB.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, ?, ?)').bind(id, owner, 'A chat', 1_000, 1_000).run()
  return id
}
const d1Rows = async (chatId: string) => (await env.DB.prepare(
  'SELECT id, run_id, turn_id, pos, role, author_id, text, part_json, extra_json, model, at_ms FROM chat_messages WHERE chat_id = ? ORDER BY pos',
).bind(chatId).all()).results
const lastAt = async (chatId: string) => env.DB.prepare('SELECT last_at_ms FROM chats WHERE id = ?').bind(chatId).first<number>('last_at_ms')

/** A D1 whose batch fails (`fail`), commits and then loses its reply (`lost`), or works (`ok`). */
function flakyDb(): { db: D1Database; mode: { now: 'ok' | 'fail' | 'lost' } } {
  const mode = { now: 'ok' as 'ok' | 'fail' | 'lost' }
  const db = {
    prepare: (q: string) => env.DB.prepare(q),
    batch: async (s: D1PreparedStatement[]) => {
      if (mode.now === 'fail') throw new Error('D1_ERROR: scripted failure')
      const r = await env.DB.batch(s)
      if (mode.now === 'lost') throw new Error('Network connection lost.')
      return r
    },
  } as unknown as D1Database
  return { db, mode }
}

const id = (r: unknown) => (r as { turnId: string; runId: string })
const send = async (h: Harness, chatId: string, key: string, o: { quote?: string } = {}) => id(await h.submit(chatId, key, { member: owner, ...o }))
/** A whole answer, `text` as its one part, at the clock's time. */
const answer = (h: Harness, turnId: string, text: string) => h.push(turnId, ev.started(), ev.text(text), ev.checkpoint(2, null, null), ev.success(),
  ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
const user = (t: { turnId: string; runId: string }, pos: number, text: string, atMs: number, extra: string | null = null) =>
  ({ id: `${t.turnId}.u`, run_id: t.runId, turn_id: t.turnId, pos, role: 'user', author_id: owner, text, part_json: null, extra_json: extra, model: null, at_ms: atMs })
const part = (t: { turnId: string; runId: string }, n: number, pos: number, text: string, atMs: number) =>
  ({ id: `${t.turnId}.${n}`, run_id: t.runId, turn_id: t.turnId, pos, role: 'agent', author_id: null, text, part_json: JSON.stringify({ type: 'text', text }), extra_json: JSON.stringify({ trace: t.turnId }), model: 'sonnet', at_ms: atMs })

describe('the projection (failure 1)', () => {
  it('a finished turn: its rows fixed at the end, written to D1, the chat moved to the end time', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj01'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, t.turnId, 'Hello there'); await settle()
      expect(await d1Rows(c)).toEqual([user(t, 0, 'question key-proj01', T0), part(t, 0, 1, 'Hello there', T0 + 5 * SEC)])
      expect(await lastAt(c)).toBe(T0 + 5 * SEC)
      expect(h.turn(t.turnId)).toMatchObject({ pos_from: 0, pos_to: 1, d1_flushed: 1 })
      expect(h.sql.exec('SELECT next_pos FROM chat_state WHERE chat_id = ?', c).one()).toEqual({ next_pos: 2 })
      expect(h.dueTasks().filter(d => d.id.startsWith('flush-turn:'))).toEqual([])
      expect(h.core.chatRuns([c])).toEqual([])
    })
  })

  it('the chat moves to when the end was shown, not to when it was stored: a person watching has read it', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj30'); await settle()
      h.clock.now = T0 + 5 * SEC
      h.push(t.turnId, ev.started(), ev.text('Watched'), ev.checkpoint(2, null, null), ev.success()); await settle()
      expect(h.events(t.runId).filter(e => e.type === 'turn.finished')).toHaveLength(1)
      // The open tab saves "opened" about now; the turn's last step comes after it.
      h.clock.now = T0 + 5 * SEC + 30
      h.push(t.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null })); await settle()
      expect(h.turn(t.turnId)).toMatchObject({ state: 'ended', ended_at_ms: T0 + 5 * SEC + 30, d1_flushed: 1 })
      expect(await lastAt(c)).toBe(T0 + 5 * SEC)
    })
  })

  it('an end held back until the release moves the chat to when it was shown at last', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj31'); await settle()
      h.clock.now = T0 + 5 * SEC
      h.push(t.turnId, ev.started(), ev.failed('stopped')); await settle()
      expect(h.events(t.runId).filter(e => e.type === 'turn.finished')).toHaveLength(0)
      h.clock.now = T0 + 8 * SEC
      h.push(t.turnId, ev.released(null)); await settle()
      expect(h.events(t.runId).filter(e => e.type === 'turn.finished')).toHaveLength(1)
      expect(await lastAt(c)).toBe(T0 + 8 * SEC)
    })
  })

  it('a held end the person stops moves the chat to when their stop was shown', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj32'); await settle()
      h.clock.now = T0 + 5 * SEC
      h.push(t.turnId, ev.started(), ev.failed('stopped')); await settle()
      h.clock.now = T0 + 7 * SEC
      expect(h.core.stop(t.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
      expect(h.events(t.runId).filter(e => e.type === 'turn.finished')).toHaveLength(1)
      h.clock.now = T0 + 9 * SEC
      h.push(t.turnId, ev.released(null)); await settle()
      expect(h.turn(t.turnId)).toMatchObject({ state: 'ended', held_json: null })
      expect(await lastAt(c)).toBe(T0 + 7 * SEC)
    })
  })

  it('positions follow the order turns end in; a cancelled question keeps its row; a quote rides in extra_json', async () => {
    const c = await chat()
    await inAgent(async h => {
      // The one being answered (claimed), so the person's Stop of it is said in the chat.
      const x = await send(h, c, 'key-proj04'); await settle()
      const a = await send(h, c, 'key-proj02')
      const b = await send(h, c, 'key-proj03', { quote: 'an earlier line' })
      h.push(x.turnId, ev.started(), ev.checkpoint(2, null, null)); await settle()
      h.clock.now = T0 + 1 * SEC
      expect(h.core.stop(x.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
      h.push(x.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null })); await settle()
      h.clock.now = T0 + 2 * SEC
      answer(h, a.turnId, 'first'); await settle()
      h.clock.now = T0 + 3 * SEC
      answer(h, b.turnId, 'second'); await settle()
      // The stopped question keeps its stopped note, so the rows after it move down one.
      expect(await d1Rows(c)).toEqual([
        user(x, 0, 'question key-proj04', T0),
        { id: `${x.turnId}.x`, run_id: x.runId, turn_id: x.turnId, pos: 1, role: 'event', author_id: null, text: '', part_json: null, extra_json: JSON.stringify({ outcome: 'stopped' }), model: null, at_ms: T0 + 1 * SEC },
        user(a, 2, 'question key-proj02', T0), part(a, 0, 3, 'first', T0 + 2 * SEC),
        user(b, 4, 'question key-proj03', T0, JSON.stringify({ quote: 'an earlier line' })), part(b, 0, 5, 'second', T0 + 3 * SEC),
      ])
      expect(await lastAt(c)).toBe(T0 + 3 * SEC)
    })
  })

  it('a waiting message taken out of the queue takes no position and leaves no rows', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj40'); await settle()
      const w = await send(h, c, 'key-proj41'); await settle()
      expect(h.core.stop(w.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true }); await settle()
      expect(h.turn(w.turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
      h.clock.now = T0 + 2 * SEC
      answer(h, t.turnId, 'first'); await settle()
      expect(await d1Rows(c)).toEqual([user(t, 0, 'question key-proj40', T0), part(t, 0, 1, 'first', T0 + 2 * SEC)])
    })
  })

  it('a message stopped after the answer before it ended, its runner not gone yet, keeps its rows, under that answer; one waiting behind it leaves none', async () => {
    const c = await chat()
    const by = { kind: 'person', memberId: owner } as const
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj42'); await settle()
      h.push(t.turnId, ev.started(), ev.text('first'), ev.checkpoint(2, null, null), ev.success()); await settle()
      expect(h.turn(t.turnId)).toMatchObject({ state: 'ending', outcome: 'done' })
      // An open tab shows the first as starting, the second as a chip.
      const shown = await send(h, c, 'key-proj43')
      const chip = await send(h, c, 'key-proj44')
      h.clock.now = T0 + 1 * SEC
      expect(h.core.stop(chip.turnId, by)).toEqual({ ok: true })
      expect(h.core.stop(shown.turnId, by)).toEqual({ ok: true }); await settle()
      // Not stored yet, and the run is still open: a reload now follows it and shows the message from its events.
      expect(await d1Rows(c)).toEqual([])
      expect(h.core.chatRuns([c]).map(r => r.runId)).toEqual([t.runId])
      h.clock.now = T0 + 2 * SEC
      h.push(t.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null })); await settle()
      expect(await d1Rows(c)).toEqual([
        user(t, 0, 'question key-proj42', T0), part(t, 0, 1, 'first', T0), user(shown, 2, 'question key-proj43', T0),
        { id: `${shown.turnId}.x`, run_id: shown.runId, turn_id: shown.turnId, pos: 3, role: 'event', author_id: null, text: '', part_json: null, extra_json: JSON.stringify({ outcome: 'stopped' }), model: null, at_ms: T0 + 1 * SEC },
      ])
      expect(h.turns().every(x => x.d1_flushed === 1)).toBe(true)
      expect(h.core.chatRuns([c])).toEqual([])
    })
  })

  it('a message already in the thread keeps its rows when a newer one sent to go now went ahead of it', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj45'); await settle()
      h.push(t.turnId, ev.started(), ev.text('first'), ev.checkpoint(2, null, null), ev.success()); await settle()
      const shown = await send(h, c, 'key-proj46')
      const now = id(await h.submit(c, 'key-proj47', { member: owner, priority: 'now' }))
      expect(h.core.stop(shown.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
      h.push(t.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null })); await settle()
      answer(h, now.turnId, 'second'); await settle()
      expect((await d1Rows(c)).map(r => r.id)).toEqual([`${t.turnId}.u`, `${t.turnId}.0`, `${shown.turnId}.u`, `${shown.turnId}.x`, `${now.turnId}.u`, `${now.turnId}.0`])
    })
  })
})

describe('a failed or never-run turn keeps its end (failure 5)', () => {
  const endRow = (t: { turnId: string; runId: string }, kind: 'f' | 'x', pos: number, extra: object, atMs: number) =>
    ({ id: `${t.turnId}.${kind}`, run_id: t.runId, turn_id: t.turnId, pos, role: 'event', author_id: null, text: '', part_json: null, extra_json: JSON.stringify(extra), model: null, at_ms: atMs })

  it('a failed turn (`protocol`) and a cancelled one (`pool_full`): an end row each, read back by getChat with its code', async () => {
    const c = await chat()
    await inAgent(async h => {
      h.pool.placeAnswer = { refused: 'rejected', status: 413 }
      h.clock.now = T0 + 1 * SEC
      const f = await send(h, c, 'key-proj20'); await settle()
      h.pool.placeAnswer = { refused: 'pool_full' }
      h.clock.now = T0 + 2 * SEC
      const x = await send(h, c, 'key-proj21'); await settle()
      expect(await d1Rows(c)).toEqual([
        user(f, 0, 'question key-proj20', T0 + 1 * SEC), endRow(f, 'f', 1, { failure: 'protocol', retryQuestion: 'question key-proj20' }, T0 + 1 * SEC),
        user(x, 2, 'question key-proj21', T0 + 2 * SEC), endRow(x, 'x', 3, { why: 'pool_full' }, T0 + 2 * SEC),
      ])
      const page = await stores.chats.messages(c, null, 50)
      expect(page.filter(m => m.role === 'event')).toEqual([
        { id: `${x.turnId}.x`, role: 'event', text: '', end: { why: 'pool_full' }, turnId: x.turnId, runId: x.runId, pos: 3, at: { iso: new Date(T0 + 2 * SEC).toISOString(), ms: T0 + 2 * SEC } },
        { id: `${f.turnId}.f`, role: 'event', text: '', end: { failure: 'protocol', retryQuestion: 'question key-proj20' }, turnId: f.turnId, runId: f.runId, pos: 1, at: { iso: new Date(T0 + 1 * SEC).toISOString(), ms: T0 + 1 * SEC } },
      ])
      // The agent's own history and search read `user` and `agent` rows only: an end row is in neither.
      const agentRead = await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ? AND role IN ('user', 'agent')").bind(c).first<number>('n')
      expect(agentRead).toBe(2)
    })
  })

  it('a cap_reached end row keeps the cheaper mode it named, and getChat reads it back', async () => {
    const c = await chat()
    const t = { turnId: 't_CapCapCapCapCapCapCapCap', runId: 'r_CapCapCapCapCapCapCapCap' }
    const row = endRow(t, 'f', 0, { failure: 'cap_reached', retryQuestion: 'q', cheaper: 'Instant' }, T0)
    await env.DB.prepare('INSERT INTO chat_messages (id, chat_id, run_id, turn_id, pos, role, author_id, text, part_json, extra_json, model, at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(row.id, c, row.run_id, row.turn_id, row.pos, row.role, row.author_id, row.text, row.part_json, row.extra_json, row.model, row.at_ms).run()
    const page = await stores.chats.messages(c, null, 50)
    expect(page.map(m => (m.role === 'event' ? m.end : undefined))).toEqual([{ failure: 'cap_reached', retryQuestion: 'q', cheaper: 'Instant' }])
  })

  it('a stopped turn keeps its stopped note; a finished one has no end row (a delete: failure 4 keeps its rows as they were)', async () => {
    const c = await chat()
    await inAgent(async h => {
      const a = await send(h, c, 'key-proj22'); await settle()
      answer(h, a.turnId, 'done'); await settle()
      // The one being answered, not yet started on the runner: the person's Stop is said at it.
      const s = await send(h, c, 'key-proj23'); await settle()
      expect(h.core.stop(s.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
      h.push(s.turnId, ev.released(null)); await settle()
      const rows = await d1Rows(c)
      expect(rows.map(r => r.id)).toEqual([`${a.turnId}.u`, `${a.turnId}.0`, `${s.turnId}.u`, `${s.turnId}.x`])
      expect(rows[3]).toEqual(endRow(s, 'x', 3, { outcome: 'stopped' }, T0))
      const page = await stores.chats.messages(c, null, 50)
      expect(page.find(m => m.id === `${s.turnId}.x`)).toMatchObject({ role: 'event', end: { outcome: 'stopped' } })
    })
  })

  it("a result's turn stopped while it waited keeps nothing of itself, and the next turn's rows follow on", async () => {
    const c = await chat()
    await inAgent(async h => {
      const a = await send(h, c, 'key-proj24'); await settle()
      const result = await h.core.submitTurn({
        chatId: c, by: { kind: 'person', memberId: owner }, model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: null,
        input: { clientTurnKey: 'act_ac_0123456789012345678901', text: 'An automatic note', priority: 'next', model: 'sonnet', attachments: [] },
      }, { source: 'action' })
      if ('refused' in result) throw new Error('refused')
      expect(h.core.stop(result.turnId, { kind: 'person', memberId: owner })).toEqual({ ok: true })
      answer(h, a.turnId, 'done'); await settle()
      expect((await d1Rows(c)).map(r => [r.id, r.pos])).toEqual([[`${a.turnId}.u`, 0], [`${a.turnId}.0`, 1]])
      expect(h.turn(result.turnId)).toMatchObject({ outcome: 'stopped', d1_flushed: 1 })
    })
  })

  it('a pause while the placement is still waiting on a cold boot: the paused note is kept, though the fence left it ended', async () => {
    const c = await chat()
    await inAgent(async h => {
      h.pool.placeAnswer = () => new Promise(() => {})
      const p = await send(h, c, 'key-proj24'); await settle()
      expect(h.turn(p.turnId)).toMatchObject({ state: 'starting', placed: 1 })
      void h.core.pause({ kind: 'person', memberId: 'm_admin' })
      await h.tick(MIN); await h.tick(MIN)
      expect(h.turn(p.turnId)).toMatchObject({ state: 'ended', outcome: 'cancelled', cancel_why: 'paused', started_at_ms: null })
      const rows = await d1Rows(c)
      expect(rows.map(r => r.id)).toEqual([`${p.turnId}.u`, `${p.turnId}.x`])
      expect(JSON.parse(rows[1].extra_json as string)).toEqual({ why: 'paused' })
    })
  })

  it('a turn that went live and was then paused keeps the paused note as `.x` { why } (the live view words it too, so a reload agrees)', async () => {
    const c = await chat()
    await inAgent(async h => {
      const l = await send(h, c, 'key-proj26'); await settle()
      h.push(l.turnId, ev.started(), ev.text('partial'))
      void h.core.pause({ kind: 'person', memberId: 'm_admin' })
      await h.tick(MIN); await h.tick(MIN)
      expect(h.turn(l.turnId)).toMatchObject({ state: 'ended', cancel_why: 'paused' })
      expect(h.turn(l.turnId).started_at_ms).not.toBeNull()
      const rows = await d1Rows(c)
      expect(rows.map(r => r.id)).toEqual([`${l.turnId}.u`, `${l.turnId}.0`, `${l.turnId}.x`])
      expect(JSON.parse(rows[2].extra_json as string)).toEqual({ why: 'paused' })
    })
  })

  it('a turn that finished and was then paused in the grace window keeps no paused note (it was answered)', async () => {
    const c = await chat()
    await inAgent(async h => {
      const d = await send(h, c, 'key-proj27'); await settle()
      h.push(d.turnId, ev.started(), ev.text('answered'), ev.checkpoint(2, null, null), ev.success())
      void h.core.pause({ kind: 'person', memberId: 'm_admin' })
      h.push(d.turnId, ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
      await h.tick(MIN); await h.tick(MIN)
      // The fence keeps the outcome and still writes its own reason on the row; that reason is not this turn's end.
      expect(h.turn(d.turnId)).toMatchObject({ state: 'ended', outcome: 'done', cancel_why: 'paused' })
      expect((await d1Rows(c)).map(r => r.id)).toEqual([`${d.turnId}.u`, `${d.turnId}.0`])
    })
  })

  it('an interrupted turn (asked to stop, then success) keeps its stopped note as `.x` { outcome: interrupted }', async () => {
    const c = await chat()
    await inAgent(async h => {
      const i = await send(h, c, 'key-proj27'); await settle()
      h.push(i.turnId, ev.started(), ev.text('so far'))
      h.core.interrupt(i.turnId, { kind: 'person', memberId: owner })
      h.clock.now = T0 + 4 * SEC
      h.push(i.turnId, ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
      await settle()
      expect(h.turn(i.turnId)).toMatchObject({ state: 'ended', outcome: 'interrupted' })
      const rows = await d1Rows(c)
      expect(rows.map(r => r.id)).toEqual([`${i.turnId}.u`, `${i.turnId}.0`, `${i.turnId}.x`])
      expect(rows[2]).toEqual(endRow(i, 'x', 2, { outcome: 'interrupted' }, T0 + 4 * SEC))
    })
  })

  it('an end row is replayed with its turn after a failed flush and a reset', async () => {
    const c = await chat()
    const { db, mode } = flakyDb()
    await inAgent(async h => {
      mode.now = 'fail'
      h.pool.placeAnswer = { refused: 'rejected', status: 413 }
      const f = await send(h, c, 'key-proj25'); await settle()
      expect(await d1Rows(c)).toEqual([])
      const after = h.restart()
      mode.now = 'ok'
      await after.tick(30 * SEC)
      expect(await d1Rows(c)).toEqual([
        user(f, 0, 'question key-proj25', T0), endRow(f, 'f', 1, { failure: 'protocol', retryQuestion: 'question key-proj25' }, T0),
      ])
    }, { db })
  })
})

describe("a turn's file notes are kept (failure 6)", () => {
  it('a refused file and the files left out get a note row each, among the parts where they came; getChat reads back which note', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj60'); await settle()
      h.push(t.turnId, ev.started(),
        { type: 'files_restored', restored: 1, bytes: 10, leftOut: ['outputs/big.csv', 'inputs/huge.pdf'] },
        ev.text('Here it is'),
        { type: 'file_refused', path: 'outputs/report.exe', reason: 'type_not_allowed' },
        // The same file refused again is one note, live and stored.
        { type: 'file_refused', path: 'outputs/report.exe', reason: 'type_not_allowed' },
        ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
      await settle()
      const note = (suffix: string, pos: number, extra: object) =>
        ({ id: `${t.turnId}.${suffix}`, run_id: t.runId, turn_id: t.turnId, pos, role: 'event', author_id: null, text: '', part_json: null, extra_json: JSON.stringify(extra), model: null, at_ms: T0 })
      expect(await d1Rows(c)).toEqual([
        user(t, 0, 'question key-proj60', T0),
        note('l', 1, { leftOut: ['outputs/big.csv', 'inputs/huge.pdf'] }),
        part(t, 0, 2, 'Here it is', T0),
        note('r.report.exe', 3, { refused: { name: 'report.exe', reason: 'type_not_allowed' } }),
      ])
      const page = await stores.chats.messages(c, null, 50)
      expect(page.filter(m => m.role === 'event').map(m => [m.id, m.role === 'event' ? m.note : null])).toEqual([
        [`${t.turnId}.r.report.exe`, { refused: { name: 'report.exe', reason: 'type_not_allowed' } }],
        [`${t.turnId}.l`, { leftOut: ['outputs/big.csv', 'inputs/huge.pdf'] }],
      ])
      // Not in the agent's own history or search.
      expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE chat_id = ? AND role IN ('user', 'agent')").bind(c).first<number>('n')).toBe(2)
    })
  })

  it('files restored with nothing left out keep no row (the live view shows nothing either)', async () => {
    const c = await chat()
    await inAgent(async h => {
      const t = await send(h, c, 'key-proj61'); await settle()
      h.push(t.turnId, ev.started(), ev.filesRestored(), ev.text('ok'), ev.checkpoint(2, null, null), ev.success(), ev.released({ mainEntries: 2, lastUuid: null, lastUuidIndex: null }))
      await settle()
      expect((await d1Rows(c)).map(r => r.id)).toEqual([`${t.turnId}.u`, `${t.turnId}.0`])
    })
  })
})

describe('a failed flush replays the same rows (failures 2 and 3)', () => {
  it('the batch failed: getChat keeps the run; the retry, after a reset, writes the same ids and positions', async () => {
    const c = await chat()
    const { db, mode } = flakyDb()
    await inAgent(async h => {
      mode.now = 'fail'
      const a = await send(h, c, 'key-proj05'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, a.turnId, 'one'); await settle()
      expect(await d1Rows(c)).toEqual([])
      expect(h.turn(a.turnId)).toMatchObject({ pos_from: 0, pos_to: 1, d1_flushed: 0 })
      expect(h.dueTasks().filter(d => d.id.startsWith('flush-turn:'))).toEqual([{ id: `flush-turn:${a.turnId}`, due_at_ms: T0 + 35 * SEC }])
      // run.started, turn.queued, turn.started, part, turn.finished, run.finished.
      expect(h.core.chatRuns([c])).toEqual([{ runId: a.runId, chatId: c, lastSeq: 6, live: false }])
      // The next turn takes the next positions while the first is still unflushed.
      const b = await send(h, c, 'key-proj06'); await settle()
      h.clock.now = T0 + 6 * SEC
      answer(h, b.turnId, 'two'); await settle()
      expect(h.turn(b.turnId)).toMatchObject({ pos_from: 2, pos_to: 3, d1_flushed: 0 })
      const after = h.restart()
      mode.now = 'ok'
      await after.tick(30 * SEC)
      expect(await d1Rows(c)).toEqual([
        user(a, 0, 'question key-proj05', T0), part(a, 0, 1, 'one', T0 + 5 * SEC),
        user(b, 2, 'question key-proj06', T0 + 5 * SEC), part(b, 0, 3, 'two', T0 + 6 * SEC),
      ])
      expect(after.turn(a.turnId).d1_flushed).toBe(1)
      expect(after.turn(b.turnId).d1_flushed).toBe(1)
      expect(after.core.chatRuns([c])).toEqual([])
      expect(await lastAt(c)).toBe(T0 + 6 * SEC)
    }, { db })
  })

  it('the batch committed but its reply was lost: the retry changes nothing, and the turn is then flushed', async () => {
    const c = await chat()
    const { db, mode } = flakyDb()
    await inAgent(async h => {
      mode.now = 'lost'
      const a = await send(h, c, 'key-proj07'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, a.turnId, 'kept once'); await settle()
      const expected = [user(a, 0, 'question key-proj07', T0), part(a, 0, 1, 'kept once', T0 + 5 * SEC)]
      expect(await d1Rows(c)).toEqual(expected)
      expect(h.turn(a.turnId).d1_flushed).toBe(0)
      expect(h.core.chatRuns([c])).toEqual([{ runId: a.runId, chatId: c, lastSeq: 6, live: false }])
      mode.now = 'ok'
      await h.tick(30 * SEC)
      expect(await d1Rows(c)).toEqual(expected)
      expect(h.turn(a.turnId).d1_flushed).toBe(1)
      expect(h.core.chatRuns([c])).toEqual([])
    }, { db })
  })

  it('a live run is in getChat\'s runs, and only for its own chat', async () => {
    const c = await chat()
    const other = await chat()
    await inAgent(async h => {
      const a = await send(h, c, 'key-proj08'); await settle()
      h.push(a.turnId, ev.started())
      // run.started, turn.queued, turn.started.
      expect(h.core.chatRuns([c, other])).toEqual([{ runId: a.runId, chatId: c, lastSeq: 3, live: true }])
      expect(h.core.chatRuns([other])).toEqual([])
    })
  })
})

describe('the chat moves to its newest turn, and rows are fixed once (failures 1 and 2)', () => {
  it("an older turn's retry landing after a newer turn's flush leaves last_at_ms at the newer", async () => {
    const c = await chat()
    const { db, mode } = flakyDb()
    await inAgent(async h => {
      mode.now = 'fail'
      const a = await send(h, c, 'key-proj15'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, a.turnId, 'older'); await settle()
      mode.now = 'ok'
      const b = await send(h, c, 'key-proj16'); await settle()
      h.clock.now = T0 + 9 * SEC
      answer(h, b.turnId, 'newer'); await settle()
      expect(await lastAt(c)).toBe(T0 + 9 * SEC)
      // a's retry is due at T0 + 35 s.
      await h.tick(26 * SEC)
      expect(h.turn(a.turnId).d1_flushed).toBe(1)
      expect(await lastAt(c)).toBe(T0 + 9 * SEC)
    }, { db })
  })

  it("a stored row that won't read fails the flush like a batch that won't land: retried by the task, never thrown", async () => {
    const c = await chat()
    const { db, mode } = flakyDb()
    await inAgent(async h => {
      mode.now = 'fail'
      const a = await send(h, c, 'key-proj21'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, a.turnId, 'kept'); await settle()
      mode.now = 'ok'
      h.sql.exec("UPDATE turn_rows SET json = 'not json' WHERE turn_id = ?", a.turnId)
      await expect(h.core.flushTurn(a.turnId)).resolves.toBe(false)
      await h.tick(30 * SEC)
      expect(h.sql.exec('SELECT attempts, state FROM due_tasks WHERE id = ?', `flush-turn:${a.turnId}`).one()).toEqual({ attempts: 1, state: 'ready' })
      expect(h.turn(a.turnId).d1_flushed).toBe(0)
    }, { db })
  })

  it('a second final-state step for a turn keeps its positions and rows (never new ones)', async () => {
    const c = await chat()
    await inAgent(async h => {
      const a = await send(h, c, 'key-proj17'); await settle()
      h.clock.now = T0 + 5 * SEC
      answer(h, a.turnId, 'once'); await settle()
      const rows = h.sql.exec('SELECT json FROM turn_rows WHERE turn_id = ?', a.turnId).one().json
      // The private step, called again as a path that ended the turn twice would.
      ;(h.core as unknown as { storeFinal(id: string, s: string, o: object, now: number): void })
        .storeFinal(a.turnId, 'ended', { outcome: null, failure: null, why: null }, T0 + 6 * SEC)
      await settle()
      expect(h.turn(a.turnId)).toMatchObject({ pos_from: 0, pos_to: 1 })
      expect(h.sql.exec('SELECT next_pos FROM chat_state WHERE chat_id = ?', c).one()).toEqual({ next_pos: 2 })
      expect(h.sql.exec('SELECT json FROM turn_rows WHERE turn_id = ?', a.turnId).one().json).toBe(rows)
      expect((await d1Rows(c)).map(r => `${r.id} ${r.pos}`)).toEqual([`${a.turnId}.u 0`, `${a.turnId}.0 1`])
    })
  })
})

describe('a chat delete ends its turns through storeFinal (failure 4)', () => {
  it('cancels the queued turns at once without starting any, fences the live one; another chat runs on', async () => {
    const c = await chat()
    const other = await chat()
    await inAgent(async h => {
      const seen: string[] = []
      h.core.onFinal = (t: TurnRow) => { seen.push(`${t.turn_id} ${t.state} ${t.outcome ?? '-'} ${t.cancel_why ?? '-'}`) }
      const live = await send(h, c, 'key-proj09'); await settle()
      h.push(live.turnId, ev.started(), ev.text('partial'))
      const q1 = await send(h, c, 'key-proj10')
      const q2 = await send(h, c, 'key-proj11')
      const elsewhere = await send(h, other, 'key-proj12'); await settle()
      h.push(elsewhere.turnId, ev.started())
      const placedBefore = h.placed()
      const reservesBefore = h.usage.calls.filter(x => x.method === 'reserve').length
      h.core.endChats([{ id: c, rev: 2 }])
      await settle()
      expect(seen).toEqual([`${q1.turnId} cancelled - deleted`, `${q2.turnId} cancelled - deleted`])
      expect(h.placed()).toEqual(placedBefore)
      expect(h.usage.calls.filter(x => x.method === 'reserve').length).toBe(reservesBefore)
      expect(h.turn(live.turnId)).toMatchObject({ state: 'ending', fenced: 1, outcome: 'cancelled', cancel_why: 'deleted' })
      expect(h.pool.calls.filter(x => x.method === 'stop').map(x => x.args[1])).toEqual([live.turnId])
      expect(h.turn(elsewhere.turnId).state).toBe('live')
      h.push(live.turnId, ev.released({ mainEntries: 3, lastUuid: null, lastUuidIndex: null }))
      await settle()
      expect(seen.at(-1)).toBe(`${live.turnId} ended cancelled deleted`)
      // Each one projected: the queued questions, then the live turn with the part it wrote.
      expect((await d1Rows(c)).map(r => `${r.id} ${r.pos}`)).toEqual([`${q1.turnId}.u 0`, `${q2.turnId}.u 1`, `${live.turnId}.u 2`, `${live.turnId}.0 3`])
      // The run ended with its last turn.
      expect(h.core.chatRuns([c])).toEqual([])
      expect(h.turn(elsewhere.turnId).state).toBe('live')
    })
  })

  it("a delete's late call after the restore that undid it changes nothing; a newer delete applies, and an older restore after it changes nothing (the D1 rev orders them)", async () => {
    const c = await chat()
    await inAgent(async h => {
      h.core.endChats([{ id: c, rev: 2 }])
      expect(await h.submit(c, 'key-proj18', { member: owner })).toEqual({ refused: { code: 'not_found' } })
      // The restore that read the deletion at rev 2 undoes it, at the equal rev.
      h.core.restoreChats([{ id: c, rev: 2 }])
      // Delete rev 2's call arriving again, late: the restore read that deletion, so it stays undone.
      h.core.endChats([{ id: c, rev: 2 }])
      const ok = await send(h, c, 'key-proj19')
      expect(ok.turnId).toMatch(/^t_/)
      expect(h.sql.exec('SELECT deleted, rev FROM chat_deletion WHERE chat_id = ?', c).one()).toEqual({ deleted: 0, rev: 2 })
      // A newer delete wins.
      h.core.endChats([{ id: c, rev: 4 }])
      expect(await h.submit(c, 'key-proj20', { member: owner })).toEqual({ refused: { code: 'not_found' } })
      // A restore that read an older deletion (rev 3), arriving late: overtaken by delete rev 4.
      h.core.restoreChats([{ id: c, rev: 3 }])
      expect(h.sql.exec('SELECT deleted, rev FROM chat_deletion WHERE chat_id = ?', c).one()).toEqual({ deleted: 1, rev: 4 })
      expect(await h.submit(c, 'key-proj21', { member: owner })).toEqual({ refused: { code: 'not_found' } })
    })
  })

  it('a chat whose queued turns wait with nothing live (a budget wait): every one cancelled, none claimed', async () => {
    const c = await chat()
    await inAgent(async h => {
      const seen: string[] = []
      h.core.onFinal = (t: TurnRow) => { seen.push(`${t.turn_id} ${t.state} ${t.cancel_why ?? '-'}`) }
      // `budget_busy` sends the first turn back to the queue (4.4 step 2): two queued turns, none in starting|live|ending.
      h.usage.reserveAnswer = { refused: 'budget_busy' }
      const a = await send(h, c, 'key-proj13'); await settle()
      const b = await send(h, c, 'key-proj14')
      // The send's advance claims the waiting turn again; its reserve is still busy, so it goes back to the queue.
      await settle()
      expect(h.turn(a.turnId).state).toBe('queued')
      expect(h.turn(b.turnId).state).toBe('queued')
      h.usage.reserveAnswer = { reservedMicro: 250_000 }
      const reserves = h.usage.calls.filter(x => x.method === 'reserve').length
      h.core.endChats([{ id: c, rev: 2 }])
      await settle()
      expect(seen).toEqual([`${a.turnId} cancelled deleted`, `${b.turnId} cancelled deleted`])
      // Never claimed: no claim time on the second turn (a claim half-way would set it before its cancel).
      expect(h.turn(b.turnId).claimed_at_ms).toBeNull()
      expect(h.usage.calls.filter(x => x.method === 'reserve').length).toBe(reserves)
      await h.tick(MIN)
      expect(h.usage.calls.filter(x => x.method === 'reserve').length).toBe(reserves)
    })
  })
})
