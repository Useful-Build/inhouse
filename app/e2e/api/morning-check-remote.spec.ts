// The morning-check set's remote run on the scripted model (P4 acceptance 2's plumbing): the same remote logic run.mjs
// --target drives (evals/morning-check/remote.ts, door.ts, runner.ts) and the same grader (grade.ts), on the per-PR test
// deployment, where each turn gets its container. The proof is the pair:
//  - outage-all: the door sets the test shop override to that case's shop, whose recorded upstream answers every read
//    503 (its token endpoint still grants). The build's egress passes it to the hub (server/egress/test-shop.ts), the hub reads that shop
//    (hub/index/test-shop.ts), the read comes back `upstream_unavailable`, and only then does the scenario's `read-failed`
//    branch answer the outage result (test/scripted-model/scenarios.ts; any other error misses). Graded unchanged: it must
//    pass.
//  - late-orders: the override set to a shop whose reads go through: the read succeeds and the scripted one-item result
//    comes back (the answer is fixed, so this case is checked by what it observed, not by its verdict).
// Together they show the case's shop decides the read: the same scenario fails one read and not the other.
// The override is cleared before, between and after the cases (runAll, read back each time by door.ts), again in a finally
// and once more after all; one runner per deployment.
// Needs a container (E2E_TEST_BUILD_REMOTE) and the door's settings: INHOUSE_EVAL_D1_NAME (this deployment's
// inhouse-sbx-pr<N>-db), INHOUSE_EVAL_WRANGLER_CONFIG (the sandbox config that binds it), CF_SANDBOX_ACCOUNT_ID and the
// token wrangler reads itself. Without them it skips, saying which are missing. The door takes the morning-check rule
// (evals/targets/door.ts assertMorningCheckDatabase, `rule: 'morning-check'`), and this spec refuses the eval deployment's
// EVAL_DB on top (args.ts refuseSharedEvalDb): the scripted proof runs on a PR's test database only; the eval deployment
// runs run.mjs's graded run on the real model.
import { expect, test } from '@playwright/test'
import { wranglerRunner } from '../../evals/targets/door.ts'
import { refuseSharedEvalDb } from '../../evals/morning-check/args.ts'
import { createMorningDoor, type MorningDoor } from '../../evals/morning-check/door.ts'
import { RoutineRunChatSchema, RoutineRunHistorySchema } from '../../shared/contract/routines.ts'
import { AMBER, META } from '../../evals/morning-check/expected.ts'
import { ensureDefaultModel, remoteEnv, type ApiCall } from '../../evals/morning-check/remote.ts'
import { ROUTINE_ID, runAll } from '../../evals/morning-check/runner.ts'
import { actor, call, type Actor } from './kit.ts'
import { alarmControl, skipLoudly } from './watch-kit.ts'

const leo = actor('memberB')
const DOOR_ENV = ['INHOUSE_EVAL_D1_NAME', 'INHOUSE_EVAL_WRANGLER_CONFIG', 'CF_SANDBOX_ACCOUNT_ID'] as const
/** Two cases at most CASE_MS + SETTLE_MS each (runner.ts), well inside the test's timeout with the door's wrangler calls. */
const CASE_MS = 300_000
const SETTLE_MS = 60_000
const TIMEOUT_MS = 1_500_000

let door: MorningDoor | null = null
// Routine turns run on the brand's Default model (Opus when unset) and the scripted model answers only Fast: set it before any
// Run now, as the Admin (evals/morning-check/remote.ts ensureDefaultModel; run.mjs --model-setting).
/** Why this spec can't run here, or null when it can: the one condition beforeAll and the test both use. */
function cannotRun(): string | null {
  if (!process.env.E2E_TEST_BUILD_REMOTE) return 'runs a turn, which needs a container: it runs on the per-PR test deployment (E2E_TEST_BUILD_REMOTE)'
  const missing = DOOR_ENV.filter(k => !process.env[k])
  return missing.length > 0 ? `the door needs ${missing.join(', ')} (the deployment's D1, read with wrangler)` : null
}

test.beforeAll(async ({ request }) => {
  // Never writes the setting on a run whose test skips.
  if (cannotRun() !== null) return
  // Never on the eval deployment's shared database (the real model runs there, through run.mjs's graded run): refused
  // before any write, loud (evals/morning-check/args.ts).
  refuseSharedEvalDb(process.env.INHOUSE_EVAL_D1_NAME!)
  const as = (who: Actor): ApiCall => async (method, path, body) => {
    const r = await call(request, who, method, path, body === undefined ? {} : { json: body })
    return { status: r.status, json: r.json }
  }
  await ensureDefaultModel({ admin: as(actor('admin')) }, 'Fast')
})
test.afterAll(async () => {
  await door?.clearShop()
})

test('the morning-check set runs remotely: the outage shop passes graded, a working shop reads through, no override is left', async ({ request }) => {
  const reason = cannotRun()
  skipLoudly(reason !== null, reason ?? '')
  test.setTimeout(TIMEOUT_MS)
  expect(2 * (CASE_MS + SETTLE_MS), 'the budget leaves at least 10 minutes for the door\'s calls').toBeLessThanOrEqual(TIMEOUT_MS - 600_000)
  refuseSharedEvalDb(process.env.INHOUSE_EVAL_D1_NAME!)
  const d = createMorningDoor(wranglerRunner({ database: process.env.INHOUSE_EVAL_D1_NAME!, config: process.env.INHOUSE_EVAL_WRANGLER_CONFIG!, env: process.env, rule: 'morning-check' }))
  door = d
  const env = remoteEnv({
    door: d,
    async runNow(clientKey) {
      const r = await call(request, leo, 'POST', `/api/routines/${ROUTINE_ID}/run`, { json: { clientKey } })
      if (r.status !== 200) throw new Error(`POST run answered ${r.status}: ${r.text}`)
    },
    async alarm(body) {
      const r = await alarmControl(request, body)
      if (r.status !== 200) throw new Error(`POST /api/ops/alarm answered ${r.status}: ${r.text}`)
    },
    // No wait between polls: each poll is a wrangler d1 execute (seconds), which paces the loop on its own.
    pause: async () => {},
    nowMs: () => Date.now(),
    caseTimeoutMs: CASE_MS,
    settleMs: SETTLE_MS,
  })
  const cases = ['outage-all', 'late-orders'].map(id => META.find(c => c.id === id)!)
  let file
  let leftover: string | null = null
  try {
    file = await runAll(env, cases, { date: new Date().toISOString().slice(0, 10), sha: 'e2e0000', model: 'scripted' })
  } catch (runError) {
    // The run failed: clear anyway, and if that fails too, report both (the clear's error never hides the run's).
    try {
      await d.clearShop()
    } catch (clearError) {
      throw new Error(`the run failed: ${String(runError)}; and the test shop override could not be cleared: ${String(clearError)}`, { cause: runError })
    }
    throw runError
  }
  leftover = await d.clearShop()
  expect(leftover, 'runAll left no override').toBeNull()

  expect(file.stopped).toBeUndefined()
  const [outage, working] = file.cases
  expect(outage!.verdict, JSON.stringify(outage!.observed)).toMatchObject({ pass: true })
  expect(outage!.observed).toMatchObject({ ok: true, coverage: 'incomplete', items: [] })
  expect(outage!.observed.calls).toContain('mcp__apps__orders_search')
  expect(working!.observed, JSON.stringify(working!.observed)).toMatchObject({ ok: true, coverage: 'complete', gaps: [], items: [{ key: 'late-orders', sev: AMBER, sources: ['#1001'] }] })

  // The working shop's run was the last: its chat opens with the report written from the card it stored, as one
  // message, though the turn itself answered with cards and no words.
  const runs = RoutineRunHistorySchema.parse((await call(request, leo, 'GET', `/api/routines/${ROUTINE_ID}/runs`)).json).runs
  const newest = runs.find(r => r.chatId !== undefined)
  expect(newest, JSON.stringify(runs)).toBeDefined()
  const chat = RoutineRunChatSchema.parse((await call(request, leo, 'GET', `/api/routines/${ROUTINE_ID}/runs/${newest!.chatId}`)).json)
  const words = chat.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))
  expect(words, JSON.stringify(chat.messages)).toHaveLength(1)
  expect(words[0]).toContain('found 1 thing for Today')
  expect(words[0]).toContain('**Orders waiting to ship**')
})
