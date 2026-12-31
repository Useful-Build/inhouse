// A turn's first start on a container that isn't running, through the API with no page: what the server's own timing
// record says of it, run by run. It prints one JSON line per group (`firstStart`): numbers and fixed codes only, never a
// message, a name or an id.
//  - `rewarm`: three times, the kept-warm runner's container is stopped from outside (the test control, as a release's
//    rollout or a crash stops it) with no send after it, and the time until that runner starts a container again is
//    taken. Each follows a turn (the container came up) and an app open (the keep-warm alarm is pending). It runs first:
//    the runner moves its alarm for such a stop at most 3 times in 10 minutes, and the groups below stop it too.
//  - `cold`: five turns, each after every container was stopped. Run 1 is the first start after the deploy's warm-up.
//  - `connected-cold`: the same on a brand with house's count of connections (the speed bench's seed, e2e/api/speed-kit.ts).
//  - `connected-warm`: five turns on that brand with the container left running, each in a new chat, so each starts a
//    session process of its own: what a start costs there without the container's start.
//
// It runs ONLY when named, as the speed bench does (real/speed-bench.spec.ts says why it has no deployment gate):
//   gh workflow run sandbox-test-deploy -R Useful-Build/inhouse --ref main -f pr=<N> -f sha=<head> -f full=true -f only="real/first-start.spec.ts"
// It acts on the whole brand (it stops every runner), so nothing else may run against the deployment meanwhile. No sleeps
// and no retries: every wait is on a state the API reports.
// It would fail if: a turn doesn't end `done`, or its timing record isn't `TurnTimingSchema`.
import type { APIRequestContext } from '@playwright/test'
import { TurnTimingSchema } from '../../shared/contract/runs.ts'
import { Tab, createChat, send } from '../api/chat-kit.ts'
import { runnerGens } from '../api/job-proof.ts'
import { actor, call } from '../api/kit.ts'
import { expectColdStart, removeBenchConnections, seedConnections, stopRunners } from '../api/speed-kit.ts'
import { expect, test } from '../support/test-build/index.js'

const SELF = 'real/first-start.spec.ts'
const asked = (process.env.ONLY ?? '').split(/\s+/).includes(SELF)
const dana = actor('memberA')
const RUNS = 5
const MINUTE = 60_000

const NOT_ASKED = `the first-start runs happen only when named: sandbox-test-deploy -f full=true -f only="${SELF}"`

/** `RUNS` turns, each in a new chat (`cold`: after every container was stopped), printed as one line. */
async function group(request: APIRequestContext, name: string, cold: boolean): Promise<void> {
  const ids: string[] = []
  const runs: unknown[] = []
  try {
    for (let i = 0; i < RUNS; i++) {
      const chatId = await createChat(request, dana, undefined, 'First start')
      ids.push(chatId)
      if (cold) await stopRunners(request)
      const before = await runnerGens(request)
      const tab = await Tab.open(dana)
      try {
        const sent = await send(request, dana, chatId, `scenario:hello first start ${i}`)
        tab.attach(sent.runId, 0)
        const end = () => tab.frames().map(f => f.event).find(e => e.type === 'turn.finished' && e.turnId === sent.turnId)
        await tab.until(() => end() !== undefined, 'the turn to end', 8 * MINUTE)
        const timing = TurnTimingSchema.parse(end()!.timing)
        expect(end()!.outcome, JSON.stringify({ reason: end()!.reason, timing })).toBe('done')
        if (cold) expectColdStart(timing)
        const after = await runnerGens(request)
        const m = timing.container?.marks
        runs.push({
          start_ms: timing.start_ms, unaccounted_ms: timing.unaccounted_ms, turn_ms: timing.turn_ms, start: timing.start, placements: timing.placements ?? [],
          // How many containers each runner started for this turn.
          starts: Object.fromEntries(Object.entries(after).map(([r, gen]) => [r, gen - (before[r] ?? 0)])),
          boot: timing.container?.boot, marks: m,
          // The session process from its spawn to the CLI up with its tool servers connected.
          cli_ms: m?.spawn === undefined || m.sdk_init === undefined ? undefined : m.sdk_init - m.spawn,
          ready: timing.ready,
        })
      } finally { tab.close() }
    }
    console.log(JSON.stringify({ firstStart: 1, group: name, runs }))
  } finally {
    for (let i = 0; i < ids.length; i += 50) expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: ids.slice(i, i + 50) } })).status).toBe(200)
  }
}

/** One turn in a chat of its own, ended `done`: the container is up and its version known when it returns. */
async function oneTurn(request: APIRequestContext, text: string): Promise<void> {
  const chatId = await createChat(request, dana, undefined, 'First start')
  const tab = await Tab.open(dana)
  try {
    const sent = await send(request, dana, chatId, text)
    tab.attach(sent.runId, 0)
    const end = () => tab.frames().map(f => f.event).find(e => e.type === 'turn.finished' && e.turnId === sent.turnId)
    await tab.until(() => end() !== undefined, 'the turn to end', 8 * MINUTE)
    expect(end()!.outcome, JSON.stringify({ reason: end()!.reason })).toBe('done')
  } finally {
    tab.close()
    expect((await call(request, dana, 'POST', '/api/chats/delete', { json: { ids: [chatId] } })).status).toBe(200)
  }
}

test('a kept-warm container stopped from outside: how long until its runner starts one again, with no send', async ({ request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  const runs: { back_ms: number }[] = []
  for (let i = 0; i < 3; i++) {
    // App open arms the keep-warm alarm without waiting for it; the turn after it gives that time and brings the container up.
    expect((await call(request, dana, 'GET', '/api/me')).status).toBe(200)
    await oneTurn(request, `scenario:hello rewarm ${i}`)
    const before = (await runnerGens(request))['runner-0']!
    const killed = await call(request, actor('release'), 'POST', '/api/ops/alarm', { json: { action: 'killRunner', runner: 'runner-0' } })
    expect(killed.json, killed.text).toEqual({ killed: true })
    const from = Date.now()
    await expect.poll(async () => (await runnerGens(request))['runner-0']!, { timeout: 7 * MINUTE, intervals: [1000], message: 'runner-0 starts a container again' }).toBeGreaterThan(before)
    runs.push({ back_ms: Date.now() - from })
  }
  console.log(JSON.stringify({ firstStart: 1, group: 'rewarm', runs }))
})

test('first starts: five turns, each on a container that was stopped', async ({ request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(30 * MINUTE)
  await group(request, 'cold', true)
})

test('first starts on a brand with house\'s count of connections: five on a stopped container, five on a running one', async ({ request }) => {
  test.skip(!asked, NOT_ASKED)
  test.setTimeout(45 * MINUTE)
  try {
    console.log(JSON.stringify({ firstStart: 1, group: 'seed', connections: await seedConnections(request) }))
    await group(request, 'connected-cold', true)
    await group(request, 'connected-warm', false)
  } finally { await removeBenchConnections(request) }
})
