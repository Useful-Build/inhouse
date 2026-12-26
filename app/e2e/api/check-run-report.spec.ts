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
/** How long an earlier Run now may take to end first: inside the test's slack over RUN_MS, so this run keeps its own time. */
const CLEAR_MS = 90_000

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
  // The runs already there, so this run is told apart as the one that wasn't, never by a clock. A run that hasn't
  // started has no chat yet, so it goes by its time, which changes when it starts; wait until no manual run is waiting
  // or running before taking the set, or an earlier Run now that starts during this one looks new.
  const idOf = (r: RoutineHistoryRun): string => r.chatId ?? `at ${r.at.ms}`
  let prior: RoutineHistoryRun[] = []
  await expect(async () => {
    const alarm = await alarmControl(request, { action: 'alarm' })
    expect(alarm.status, alarm.text).toBe(200)
    prior = await history()
    const active = prior.filter(r => r.manual && r.outcome === 'running')
    expect(active, `no manual run may be waiting or running; the history: ${JSON.stringify(prior)}`).toEqual([])
  }).toPass({ timeout: CLEAR_MS, intervals: [3_000] })
  const before = new Set(prior.map(idOf))

  const run = await call(request, leo, 'POST', `/api/routines/${ROUTINE_ID}/run`, { json: { clientKey: randomBytes(16).toString('hex') } })
  expect(run.status, run.text).toBe(200)
  const poke = await alarmControl(request, { action: 'alarm', pokeTick: true })
  expect(poke.status, poke.text).toBe(200)

  // Waits only while the run is still to come or under way: any end stops the wait, so a run that was refused, missed
  // or failed says so at once below instead of timing out. A timeout names the last history read.
  let mine: RoutineHistoryRun | undefined
  let last: RoutineHistoryRun[] = []
  await expect(async () => {
    const alarm = await alarmControl(request, { action: 'alarm' })
    expect(alarm.status, alarm.text).toBe(200)
    last = await history()
    mine = last.find(r => r.manual && !before.has(idOf(r)))
    expect(mine?.outcome ?? 'no new run', `the Run now to end; the history: ${JSON.stringify(last)}`).not.toMatch(/^(no new run|running)$/)
  }).toPass({ timeout: RUN_MS, intervals: [3_000] })
  const how = `the run ended ${mine!.outcome} (${mine!.result}); the history: ${JSON.stringify(last)}`
  expect(mine!.outcome, how).toBe('done')
  expect(mine!.chatId, how).toBeDefined()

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
