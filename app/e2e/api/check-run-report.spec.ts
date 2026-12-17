// A run of the built-in check opens with its report, on a deployed build (the per-PR test deployment, where a turn gets
// its container). The check's turn answers with a structured result and no words, so the report is written by the server
// from the cards it stored and returned by the run's own route (175) as one agent message.
// HTTP only: Run now as a Member, the scheduler's alarm (route 67), the routine's history (route 86), then the run. It
// needs no test shop override, so no door into the database: the deployment's hub reads its recorded store, and the test
// build plays the scripted `morning-check` turn for the built-in routine (test/scripted-model/scenarios.ts), which reads
// orders once and answers one card.
import { randomBytes } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { RoutineRunChatSchema, RoutineRunHistorySchema } from '../../shared/contract/routines.ts'
import type { RoutineHistoryRun } from '../../shared/contract/routines.ts'
import { ensureDefaultModel, type ApiCall } from '../../evals/morning-check/remote.ts'
import { ROUTINE_ID } from '../../evals/morning-check/runner.ts'
import { MORNING_CHECK_ANSWER } from '../../test/scripted-model/scenarios.ts'
import { needsContainer } from './chat-kit.ts'
import { actor, call, type Actor } from './kit.ts'
import { alarmControl } from './watch-kit.ts'

const leo = actor('memberB')
/** The turn starts a container, reads once and answers: minutes at most, with room for a cold start. */
const RUN_MS = 420_000

test('a run of the built-in check opens with its report as one message', { tag: '@remote' }, async ({ request }) => {
  needsContainer()
  test.setTimeout(RUN_MS + 120_000)
  // Routine turns run on the brand's Default model, and the scripted model answers only Fast.
  const as = (who: Actor): ApiCall => async (method, path, body) => {
    const r = await call(request, who, method, path, body === undefined ? {} : { json: body })
    return { status: r.status, json: r.json }
  }
  await ensureDefaultModel({ admin: as(actor('admin')) }, 'Fast')

  const history = async (): Promise<RoutineHistoryRun[]> => {
    const r = await call(request, leo, 'GET', `/api/routines/${ROUTINE_ID}/runs`)
    expect(r.status, r.text).toBe(200)
    return RoutineRunHistorySchema.parse(r.json).runs
  }
  // The runs already there, so this run is told apart by its own chat and never by a clock.
  const before = new Set((await history()).flatMap(r => (r.chatId === undefined ? [] : [r.chatId])))

  const run = await call(request, leo, 'POST', `/api/routines/${ROUTINE_ID}/run`, { json: { clientKey: randomBytes(16).toString('hex') } })
  expect(run.status, run.text).toBe(200)
  const poke = await alarmControl(request, { action: 'alarm', pokeTick: true })
  expect(poke.status, poke.text).toBe(200)

  let mine: RoutineHistoryRun | undefined
  await expect.poll(async () => {
    const alarm = await alarmControl(request, { action: 'alarm' })
    expect(alarm.status, alarm.text).toBe(200)
    mine = (await history()).find(r => r.manual && r.chatId !== undefined && !before.has(r.chatId))
    return mine !== undefined && mine.outcome !== 'running'
  }, { timeout: RUN_MS, intervals: [3_000], message: 'the Run now to end' }).toBe(true)
  expect(mine!.outcome, mine!.result).toBe('done')

  const read = await call(request, leo, 'GET', `/api/routines/${ROUTINE_ID}/runs/${mine!.chatId}`)
  expect(read.status, read.text).toBe(200)
  const chat = RoutineRunChatSchema.parse(read.json)
  const words = chat.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))
  expect(words, JSON.stringify(chat.messages)).toHaveLength(1)
  const card = MORNING_CHECK_ANSWER.items[0]!
  expect(words[0]).toContain('found 1 thing')
  expect(words[0]).toContain(`**${card.title}**`)
  expect(words[0]).toContain(`Next: ${card.next}`)
})
