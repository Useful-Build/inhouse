// A reload shows the same chat a person watched live. The chat a tab shows is built twice: live, from a run's events in
// the browser (src/screens/chat/view.ts), and after a reload, from the rows and the trace the server stored
// (projection.ts, db/chats.ts, runs-read.ts). Nothing but agreement holds the two together, and each time only one of
// them learned something new, a person lost it on reload: a file, a note, a card, a helper's name, a failed step's mark.
//
// One property: a random task on the real engine (chat-script.ts), seen by a tab that watched from the start, by tabs
// that reloaded somewhere in the middle and by one opened after the end, all three on the browser's own functions
// (chat-readers.ts). At the end they show the same messages in the same order, the same files, steps, helpers and cards
// and the same end of the job. `smallPrint` is the one place where they may differ on purpose. The second
// half holds the script complete: a new kind of event or part fails here until someone says what a reload does with it.
import { env } from 'cloudflare:workers'
import { fc } from '@fast-check/vitest'
import { beforeAll, describe, expect, it } from 'vitest'
import { MessagePartSchema } from '../../../shared/contract/chat.ts'
import type { MessagePart } from '../../../shared/contract/chat.ts'
import { ChatEventSchema, TurnFileSchema } from '../../../shared/contract/runs.ts'
import type { ChatEvent, TurnFile } from '../../../shared/contract/runs.ts'
import { runs } from '../../../shared/testing/prop-runs.ts'
import { HISTORY_PAGE } from '../../api/chats.ts'
import { ASKER, world } from '../../outbox/test-support.ts'
import { inAgent } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { Tab, answersWithoutSteps, readStored, storedSeen } from '../../testing/brand-agent/chat-readers.ts'
import type { Seen } from '../../testing/brand-agent/chat-readers.ts'
import { Play, SEND, playOptions, scriptArb } from '../../testing/brand-agent/chat-script.ts'
import type { Move } from '../../testing/brand-agent/chat-script.ts'

// ---------- where a reload may differ, on purpose ----------

/**
 * Two lines keep their words and lose their small print. A question's card that came after its turn was stored is drawn
 * from the question's own row (db/chats.ts), with the time and the model of the message it stands under. A failed
 * turn's line has the time its runner let go, a moment after the failure an open tab was told of.
 */
const smallPrint = (line: string) => (/^t_[^ ]+\.[qf] /.test(line) ? line.replace(/ \| [^|]* at \d+ \| turn /, ' | turn ') : line)

/** What a known fault leaves out of the comparison: messages one side doesn't have, and turns that stand elsewhere. */
interface Allowed { unsaid: string[]; misplaced: string[] }
/** Whether an answer was being written at the event `seq` of the turn's run, as its events told an open tab. */
const answering = (seq: string) => `EXISTS (SELECT 1 FROM events s WHERE s.run_id = turns.run_id AND s.seq < ${seq} AND json_extract(s.json, '$.type') = 'turn.started'
  AND NOT EXISTS (SELECT 1 FROM events f WHERE f.run_id = s.run_id AND f.turn_id = s.turn_id AND f.seq > s.seq AND f.seq < ${seq} AND json_extract(f.json, '$.type') IN ('turn.finished', 'turn.cancelled')))`
/**
 * Where a reload differs and shouldn't: a fault in the product, each held to the turns it happens to and shown by a
 * script that fails without its line. Once one is fixed, its script says so here and its entry goes.
 */
const KNOWN_FAULTS: { sees: string; turns: string; allows: (turnId: string) => Partial<Allowed>; script: Move[]; says: RegExp }[] = [
  {
    // The waiting messages are stored at once, the answer only when its runner lets go.
    sees: 'after a pause, a message that waited stands above the answer it waited behind',
    turns: "cancel_why = 'paused' AND started_at_ms IS NULL",
    allows: turnId => ({ misplaced: [turnId] }),
    script: [SEND, SEND, { do: 'pause' }],
    says: /the order differs/,
  },
  {
    // The same for a turn that was stopped while it waited: a long job's step, or a message that had been starting.
    sees: "after a long job is cancelled, its waiting step's end line stands above the answer it waited behind",
    turns: `started_at_ms IS NULL AND outcome IN ('stopped', 'interrupted')
      AND EXISTS (SELECT 1 FROM turns a WHERE a.chat_id = turns.chat_id AND a.started_at_ms <= turns.ended_at_ms AND a.pos_from > turns.pos_from)`,
    allows: turnId => ({ misplaced: [turnId] }),
    script: [SEND, { do: 'server turn', source: 'fix' }, { do: 'end', how: 'max_turns' }, { do: 'cancel the job' }],
    says: /the order differs/,
  },
  {
    // Nothing was being answered, so the open tab showed it as starting: it had gone back to wait for money, or the turn before
    // it still held the place. Then a newer one went first, and a message never moves once it is in the thread.
    sees: 'a message about to be answered stands above a newer one that went before it',
    turns: `source IN ('person', 'fix') AND EXISTS (SELECT 1 FROM turns a WHERE a.run_id = turns.run_id AND a.ord > turns.ord AND a.pos_from < turns.pos_from
      AND NOT ${answering('(SELECT MIN(seq) FROM events WHERE run_id = a.run_id AND turn_id = a.turn_id)')})`,
    allows: turnId => ({ misplaced: [turnId] }),
    script: [SEND, { do: 'refuse the next start', why: 'budget_busy' }, { do: 'end', how: 'broken_output' }, { ...SEND, prio: 'later' }, SEND],
    says: /the order differs/,
  },
  {
    // The job began in an earlier run, so a tab opened since doesn't know the answer's turn is the job's: it says a failure the job carries on from, and has no Try again on the others.
    sees: "in a tab reloaded while a long job waited on its question, the answer's failure shows as if there were no job",
    turns: `source = 'question' AND outcome = 'failed'
      AND run_id <> (SELECT r.run_id FROM turns r WHERE r.job_id = turns.job_id AND r.job_n = 0)`,
    allows: turnId => ({ unsaid: [`${turnId}.f`] }),
    script: [SEND, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'in the turn' }, { do: 'reload' }, { do: 'refuse the next start', why: 'rejected' }, { do: 'answer' }],
    says: /a message differs/,
  },
  {
    // The server says a step was stopped by its cut; an open tab looks for the message that cut it.
    sees: 'a message sent to go now cuts a long job\'s step and is taken back: only a reload says "You stopped your Inhouse agent."',
    turns: `job_id IS NOT NULL AND outcome = 'interrupted' AND cut_cause = 'message' AND person_stop = 0
      AND EXISTS (SELECT 1 FROM turns m WHERE m.run_id = turns.run_id AND m.priority = 'now' AND m.outcome = 'stopped' AND m.claimed_at_ms IS NULL)`,
    allows: turnId => ({ unsaid: [`${turnId}.x`] }),
    script: [SEND, { do: 'end', how: 'max_turns' }, { ...SEND, prio: 'now' }, { do: 'take out' }],
    says: /a message differs/,
  },
]
const allowed = (h: Harness, chatId: string): Allowed => {
  const all = KNOWN_FAULTS.flatMap(f => h.sql.exec<{ turn_id: string }>(`SELECT turn_id FROM turns WHERE chat_id = ? AND ${f.turns}`, chatId).toArray().map(t => f.allows(t.turn_id)))
  return { unsaid: all.flatMap(a => a.unsaid ?? []), misplaced: all.flatMap(a => a.misplaced ?? []) }
}

/** The first thing `tab` shows that the stored thread doesn't, or the other way round, in words; null when they agree. */
function firstDifference(tab: Seen, stored: Seen, { unsaid, misplaced }: Allowed): string | null {
  const [live, after] = [tab.messages, stored.messages].map(ms => new Map(ms.map(m => [m.split(' | ')[0]!, smallPrint(m)])))
  const differ = (what: string, a: unknown, b: unknown) => `${what}\n    in the tab:     ${typeof a === 'string' ? a : JSON.stringify(a) ?? 'nothing'}\n    after a reload: ${typeof b === 'string' ? b : JSON.stringify(b) ?? 'nothing'}`
  for (const id of new Set([...after!.keys(), ...live!.keys()])) {
    if (unsaid.includes(id)) continue
    if (live!.get(id) !== after!.get(id)) return differ('a message differs', live!.get(id), after!.get(id))
  }
  const [a, b] = [tab.ids, stored.ids].map(all => all.filter(id => !unsaid.includes(id) && !misplaced.includes(id.split('.')[0]!)))
  const at = (a!.length > b!.length ? a! : b!).findIndex((_, i) => a![i] !== b![i])
  if (at >= 0) return differ(`the order differs at message ${at + 1}`, a!.slice(at), b!.slice(at))
  for (const [id, was] of Object.entries(stored.turns)) {
    const now = tab.turns[id]!
    for (const what of ['files', 'steps', 'helpers', 'row'] as const) {
      if (JSON.stringify(now[what]) !== JSON.stringify(was[what])) return differ(`the ${what === 'row' ? 'steps row\'s words' : what} of ${id} differ`, now[what], was[what])
    }
  }
  // Both ways, so a card the history stopped sending is noticed too. A message one side may lack takes its card with it.
  const lacking = unsaid.map(id => live!.get(id) ?? after!.get(id) ?? '')
  for (const id of new Set([...Object.keys(stored.cards), ...Object.keys(tab.cards)])) {
    if (tab.cards[id] !== stored.cards[id] && !lacking.some(m => m.includes(id))) return differ(`the card of ${id} differs`, tab.cards[id], stored.cards[id])
  }
  return tab.job === stored.job ? null : differ('the job\'s card differs', tab.job, stored.job)
}

// ---------- the comparison over one script ----------

/** Runs the script, then compares every tab with a reload. `faults`: with the known faults let through. Answers the kinds of event and part it made, and the fields its files had. */
async function check(moves: readonly Move[], faults = true): Promise<{ events: Set<string>; parts: Set<string>; fileFields: Set<string> }> {
  const made = { events: new Set<string>(), parts: new Set<string>(), fileFields: new Set<string>() }
  await inAgent(async h => {
    const play = await new Play(h).open()
    const chat = { h, id: play.chat, owner: ASKER }
    const tabs = [new Tab(chat, 'the tab that watched from the start')]
    for (const m of moves) {
      await play.play(m)
      for (const t of tabs) await t.read()
      if (m.do === 'reload') tabs.push(await new Tab(chat, `the tab that reloaded after move ${play.log.length}`).reload())
    }
    await play.rest()
    for (const t of tabs) await t.read()
    for (const { json } of h.sql.exec<{ json: string }>('SELECT json FROM events').toArray()) {
      const e = JSON.parse(json) as ChatEvent
      made.events.add(e.type)
      if (e.type === 'part') made.parts.add(e.part.type)
    }
    const stored = await readStored(chat)
    for (const f of stored.files) for (const field of Object.keys(f)) made.fileFields.add(field)
    const after = storedSeen(chat, stored)
    const wrong = (why: string) => new Error(`${why}\n  the script:\n${play.log.map((l, i) => `    ${i + 1}. ${l}`).join('\n')}`)
    for (const size of [HISTORY_PAGE, 5]) {
      const [without] = await answersWithoutSteps(chat, size)
      if (without !== undefined) throw wrong(`after a reload the steps row of ${without} doesn't know its steps (pages of ${size})`)
    }
    for (const t of tabs) {
      if (t.unread.length > 0) throw wrong(`${t.name} couldn't read an event: ${t.unread[0]}`)
      const difference = firstDifference(t.seen(), after, faults ? allowed(h, chat.id) : { unsaid: [], misplaced: [] })
      if (difference !== null) throw wrong(`${t.name}: ${difference}`)
    }
  }, playOptions)
  return made
}

// ---------- every kind of event and part ----------

/** A task with one of everything in it. */
const EVERYTHING: Move[] = [
  { ...SEND, quote: true, file: true }, { do: 'files left out' }, { do: 'say', parts: 30 }, { do: 'say', parts: 30 },
  { do: 'step', end: 'ok', helper: false }, { do: 'step', end: 'error', helper: false }, { do: 'step', end: 'refused', helper: false }, { do: 'step', end: 'sent', helper: false }, { do: 'step', end: 'not sent', helper: false },
  { do: 'helper starts' }, { do: 'step', end: 'error', helper: true }, { do: 'helper ends', well: true }, { do: 'helper starts' }, { do: 'helper ends', well: false }, { do: 'helper starts' },
  { do: 'reload' },
  { do: 'file', deck: false, pages: 4 }, { do: 'file', deck: true, pages: 3 }, { do: 'file', deck: true, pages: null }, { do: 'file', deck: true, pages: 'unsaid' }, { do: 'images', missed: true, forFile: false }, { do: 'images', missed: false, forFile: true }, { do: 'choose', changed: true }, { do: 'file refused', reason: 'too_large' },
  { do: 'card', card: 'routine' }, { do: 'card', card: 'memory' }, { do: 'propose' }, { do: 'propose' },
  { do: 'end', how: 'max_turns' }, { do: 'job progress' }, { do: 'say', parts: 1 }, { do: 'settle', as: 'sent' }, { do: 'end', how: 'session_crashed' }, { do: 'end', how: 'done' }, { do: 'settle', as: 'denied' }, { do: 'say', parts: 1 }, { do: 'reload' }, { do: 'end', how: 'done' },
  SEND, { do: 'say', parts: 1 }, { do: 'ask', card: 'in the turn' }, { do: 'reload' }, { do: 'answer' }, { do: 'say', parts: 1 }, { do: 'ask', card: 'after it' }, { do: 'answer' }, { do: 'end', how: 'sdk_error' },
  { do: 'refuse the next start', why: 'cap_reached' }, SEND, SEND, SEND, { do: 'take out' }, { do: 'stop', late: true }, { do: 'server turn', source: 'fix' }, { do: 'say', parts: 1 }, { do: 'interrupt' }, SEND, { do: 'pause' },
]
/** Kinds of part no run of the product makes, so no stored chat has one, with why. */
const NEVER_STORED: Partial<Record<MessagePart['type'], string>> = {
  table: 'only the demo\'s sample answers have one: the agent writes its tables as text',
  approval: 'only the demo\'s sample answers: a real change waits on an `ask` card',
  skill: 'only the demo\'s sample answers: the agent makes no skills in a chat',
  workRow: 'only the demo\'s sample answers: real work shows as steps',
  notInThisStage: 'only the demo\'s sample answers',
  suggestions: 'only the demo\'s sample answers',
  error: 'the browser makes it from a failed turn\'s end, live and after a reload alike, and the property compares it',
}
/** Fields of a saved file no event of a run has, with what shows them alike live and after a reload. */
const NEVER_IN_AN_EVENT: Partial<Record<keyof TurnFile, string>> = {
  deleted: 'a person deletes a file after it was saved: the Library\'s notice marks it in an open tab (src/state/file-marks.test.ts), and the history marks it after a reload (server/api/library.test.ts)',
}

beforeAll(() => world(env.DB))

/** Faults this found in the product, fixed since: always run, before the random tasks. */
const FIXED: Move[][] = [
  // A message behind one of the server's own turns stood in the thread before its turn came, above that turn's answer.
  [SEND, { do: 'server turn', source: 'check_back' }, SEND],
  // So did a fix from Today, behind a long job's step that waited for money.
  [SEND, { do: 'refuse the next start', why: 'budget_busy' }, { do: 'end', how: 'max_turns' }, { do: 'server turn', source: 'fix' }],
  // A question's card that came after its turn's end stood under the end line of the job's step behind it.
  [SEND, { do: 'server turn', source: 'fix' }, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'after it' }, { do: 'answer' }],
  // So did a note about a file that couldn't be saved, which put the next question above the stopped answer's end line in a reloaded tab.
  [SEND, SEND, { do: 'stop', late: true }, { do: 'reload' }, { do: 'ask', card: 'after it' }],
  // A stopped answer's end line, held while the answer could still become a job, came under the next turn's failure.
  [SEND, { do: 'server turn', source: 'fix' }, { do: 'refuse the next start', why: 'model_off' }, { do: 'interrupt' }],
  // So it did when the next turn went back to waiting for money.
  [SEND, { do: 'refuse the next start', why: 'budget_busy' }, { do: 'server turn', source: 'fix' }, { do: 'interrupt' }, { do: 'stop', late: false }],
  // An answer to a question of another turn, while a long job ran, was taken for the job's: its failure offered the job's question again.
  [SEND, { do: 'server turn', source: 'fix' }, { do: 'end', how: 'max_turns' }, { do: 'refuse the next start', why: 'files' }, { do: 'ask', card: 'in the turn' }, { do: 'answer' }],
  // A job that ended while it waited on its question went on as running in an open tab.
  [SEND, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'in the turn' }, { do: 'pause' }],
  // A question asked by a turn with nothing else to show (it took in an answer) lost its card, and so did the files it saved.
  [SEND, { do: 'ask', card: 'after it' }, { do: 'answer' }, { do: 'ask', card: 'after it' }],
  [SEND, { do: 'ask', card: 'after it' }, { do: 'answer' }, { do: 'file', deck: false, pages: 4 }, { do: 'ask', card: 'after it' }],
  // So it did in a long job, for a tab that reloaded while the question was open.
  [SEND, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'in the turn' }, { do: 'answer' }, { do: 'ask', card: 'after it' }, { do: 'reload' }, { do: 'answer' }],
  // A message stopped right after the turn before it ended, while that turn's runner still held the place, left the thread.
  [SEND, { do: 'wait', ms: 120_000 }, { do: 'wait', ms: 120_000 }, SEND, { do: 'stop', late: false }],
  // A question's card from a turn that said nothing stood under the lines said after its turn ended.
  [SEND, { do: 'server turn', source: 'check_back' }, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'after it' }, { do: 'propose' }],
  // So it did once the question was answered.
  [SEND, { do: 'server turn', source: 'check_back' }, { do: 'end', how: 'max_turns' }, { do: 'ask', card: 'after it' }, { do: 'answer' }],
  // A card that came after its turn's end, in a turn with only a note and the end line, stood under the note in an open tab.
  [SEND, { do: 'ask', card: 'in the turn' }, { do: 'answer' }, { do: 'files left out' }, { ...SEND, prio: 'now' }, { do: 'ask', card: 'after it' }],
]

describe('a reload shows the same chat a person watched live', () => {
  it('over random tasks, for a tab that watched, one that reloaded in the middle and one opened after the end', () =>
    fc.assert(fc.asyncProperty(scriptArb, async moves => { await check(moves) }), { numRuns: runs('default'), examples: FIXED.map(moves => [moves]) }),
  // A test's usual 25 s holds for the usual 100 tasks; a deeper run gets as much more as it has tasks.
  runs('default') * 250)

  it('in a task with every kind of event and part, so a new kind waits for someone to say what a reload does with it', async () => {
    const made = await check(EVERYTHING)
    const kinds = (options: readonly { shape: { type: { value: string } } }[]) => options.map(o => o.shape.type.value).sort()
    expect([...made.events].sort(), 'a kind of event no script makes: add a move for it (chat-script.ts)').toEqual(kinds(ChatEventSchema.options))
    expect([...made.parts, ...Object.keys(NEVER_STORED)].sort(), 'a kind of part no script makes: add a move for it, or say in NEVER_STORED why no stored chat has one').toEqual(kinds(MessagePartSchema.options))
    expect([...made.fileFields, ...Object.keys(NEVER_IN_AN_EVENT)].sort(), 'a field of a saved file no script sends: send it from the `file` move (chat-script.ts), or say in NEVER_IN_AN_EVENT what shows it').toEqual(Object.keys(TurnFileSchema.shape).sort())
  })

  it.each(KNOWN_FAULTS)('still to fix: $sees', async ({ script, says }) => {
    await expect(check(script, false)).rejects.toThrow(says)
    await check(script)
  })
})
