// The root's spares (`SESSION_PRESTART`, src/server/spare-start.ts), with real session processes running the real
// session core (fixtures/keep-session.ts, whose `startup()` is its own query made when the run comes). Ways it could
// fail, written first:
// - the chat's first message on the spare's launch starts a process anyway, or one on another launch takes the spare;
// - a spare can act before its turn: the proxy finds a token for its uid, or its refused call ends it (its tool
//   servers' start-up connects would then end every spare);
// - a new task's spare finds no place in a full table, or takes one from the wrong person; the task that gave its place
//   can't go on: its next message fails, or its user is released twice or never;
// - spares pile up past their cap, sit beside a kept process or a live run of the same chat, or outlive the runner's stop;
// - with the switch off (or below `SPEED_VERSION`) a spare starts at all;
// - a spare whose process never says `ready` is waited for without end, stays a spare, or keeps its user;
// - a stop or an interrupt on the turn that took a spare leaves no end, or two;
// - the run that took a spare doesn't say so in its timing, or one that didn't says it did;
// - a first message that comes while its spare is still being set up starts a second process or user, is refused as a
//   live chat, or (the setup failing) never starts, or releases a user twice; its wait isn't in its timing;
// - the page saying its id again ends or doubles the chat's unused spare;
// - a spare's prestart token reaches anything but its tool servers' calls (another route, the `actions` server of a
//   launch without it), isn't what the root reads their lists under, or outlives the take; its first turn doesn't get
//   the lists read now (or gets them marked unchanged when one differs), or a list unread now doesn't start it fresh;
// - a resumed spare (a started chat's) speaks while idle (its start-up's load), gets no store under its prestart token
//   or the store for a new chat's spare, is taken by a run on another checkpoint, or its turn doesn't say its query
//   started, find its tool servers connected, or continue the chat's transcript;
// - a first run that took no spare doesn't say why (none held, a failed setup, another launch and which fields), or one that
//   took it says it didn't; the container's first run doesn't say how the container came up, or a later run says it again;
// - a chat's kept process reaches its age while the chat is in use, and the next message pays for a new one; or it is ended
//   early where no session ahead can follow, or the one that follows is started again and again for a chat nobody uses.
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { PROTOCOL_HEADER, PROTOCOL_VERSION, SPEED_VERSION, type RunEvent, type RunStart } from '../../../shared/protocol/index.ts'
import { COLD_WHY_HEADER, PERSON_HEADER, PRESTART_STAMP_HEADER, PRESTART_TOKEN_HEADER, SPARE_MAX } from '../../../shared/protocol/spare.ts'
import { KEEP_IDLE_MS, KEEP_MAX_AGE_MS, KEEP_MIN_LEFT_MS } from '../../src/session/keep.ts'
import { realTimers, type Timers } from '../../src/server/pusher.ts'
import { fakeClock } from './support/kept-fakes.ts'
import { answeredBy, released, openRun, post, postRun, protocolHeaders, runStart, startTestRoot, waitFor, type TestRoot } from './support/root-client.ts'
import { gate, spawnFixture, testSessionUsers } from './support/test-seams.ts'
import { countGuard } from '../../../shared/testing/count-guard.ts'

const roots: TestRoot[] = []
afterEach(async () => {
  for (const r of roots.splice(0)) await r.close()
})

let spawned = 0
async function spareRoot(opts: Parameters<typeof startTestRoot>[1] = {}): Promise<TestRoot> {
  const root = await startTestRoot(spawnFixture('keep-session.ts', { onSpawn: () => void spawned++ }), { sessionPrestart: true, ...opts })
  roots.push(root)
  return root
}

/** The start's launch: what the Worker sends to `POST /spares` (no token, no message, no turn fields). */
function launchOf(start: RunStart) {
  const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, titleFrom: _ti, ...launch } = start
  return launch
}

/** `POST /runs` from a Worker that asks why the run started cold. */
const postAsking = (root: TestRoot, start: RunStart, headers: Record<string, string> = {}) => postRun(root, start, PROTOCOL_VERSION, { ...headers, [COLD_WHY_HEADER]: '1' })

async function postSpare(root: TestRoot, body: unknown, protocol = PROTOCOL_VERSION, token?: string, stamp?: string, person?: string) {
  const headers = { ...protocolHeaders, [PROTOCOL_HEADER]: String(protocol), ...(token === undefined ? {} : { [PRESTART_TOKEN_HEADER]: token }), ...(stamp === undefined ? {} : { [PRESTART_STAMP_HEADER]: stamp }), ...(person === undefined ? {} : { [PERSON_HEADER]: person }) }
  const res = await fetch(`${root.url}/spares`, { method: 'POST', headers, body: JSON.stringify(body) })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

/** A spare for a new chat, up and waiting in the table. */
async function spare(root: TestRoot, over: Partial<RunStart> = {}, token?: string, stamp?: string) {
  const start = runStart({ prompt: 'one', ...over })
  const before = root.logs.filter((l) => l.type === 'spare_started').length
  expect(await postSpare(root, launchOf(start), PROTOCOL_VERSION, token, stamp)).toEqual({ status: 202, body: { started: true } })
  await waitFor(() => root.logs.filter((l) => l.type === 'spare_started').length > before, 'the spare to be up')
  return start
}

const timingOf = (events: RunEvent[]) => (events.at(-1) as { timing?: { spare?: true; spare_why?: string; cold_why?: string; launch_differs?: string; boot?: Record<string, number | null>; tools_removed?: string; marks: Record<string, number> } }).timing
/** The `toolLists` the session was given with the run that answered (fixtures/keep-session.ts). */
const listsSent = (events: RunEvent[]) => /lists (none|\{.*?\}\}) *"/.exec(JSON.stringify(events.filter((e) => e.type === 'sdk')).replaceAll('\\"', '"'))?.[1]
const spareEnded = (root: TestRoot) => root.logs.filter((l) => l.type === 'spare_session_ended').map((l) => l.why)

describe('a spare session process', () => {
  it("the chat's first message on its launch takes it: no new process or user, and its timing says spare", async () => {
    const root = await spareRoot()
    const start = await spare(root)
    const before = spawned
    const events = await postRun(root, start)
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before)
    expect(root.users.allocated.filter((c) => c === start.chatId)).toHaveLength(1)
    const timing = timingOf(events)
    expect(timing?.spare).toBe(true)
    // Its skills were written with the spare, its `spawn` is when the run went to it, its CLI was up (sdk_init).
    expect(timing?.marks.skills_write).toBeUndefined()
    expect(timing?.marks.spawn).toBeGreaterThanOrEqual(timing!.marks.user!)
    expect(timing?.marks.sdk_init).toEqual(expect.any(Number))
    // Not kept (no `keepSession`): ended with its run, its user released.
    expect(root.users.released).toEqual([start.chatId])
  })

  it('before its turn the proxy finds no token for its uid, and the refused call leaves it running', async () => {
    const root = await spareRoot()
    const start = await spare(root)
    const uid = root.users.uids.get(start.chatId)!
    for (const route of ['model', 'store', 'files', 'mcp']) expect(root.tokenForUid(uid, route, route)).toBeNull()
    expect(spareEnded(root)).toEqual([])
    expect(root.users.released).toEqual([])
    // Still the spare: the first run takes it, with its own token.
    const from = root.egress.tokens.length
    const events = await postRun(root, { ...start, runToken: 'tok_spare_first_turn_01234' })
    expect(timingOf(events)?.spare).toBe(true)
    expect(new Set(root.egress.tokens.slice(from).map((t) => t.token))).toEqual(new Set(['tok_spare_first_turn_01234']))
  })

  it.each<[string, Partial<RunStart>, string]>([
    ['another model and prompt', { model: 'claude-other', systemPrompt: 'other' }, 'model,systemPrompt'],
  ])('a first message with %s never takes it: the spare is ended and the run starts fresh', async (_what, over, fields) => {
    const root = await spareRoot()
    const start = await spare(root)
    const spareUid = root.users.uids.get(start.chatId)
    const before = spawned
    const events = await postRun(root, { ...start, ...over })
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before + 1)
    expect(timingOf(events)?.spare).toBeUndefined()
    expect(timingOf(events)).toMatchObject({ spare_why: 'another_launch', launch_differs: fields })
    expect(root.logs.filter((l) => l.type === 'spare_launch_differs').map((l) => l.fields)).toEqual([fields])
    expect(spareEnded(root)).toEqual(['another launch'])
    expect(root.users.uids.get(start.chatId)).toBe(spareUid)
  })

  it("a first message with no spare held says none; the one that takes its spare says no why; only the container's first run says how it came up", async () => {
    const root = await spareRoot()
    const first = timingOf(await postAsking(root, runStart({ prompt: 'one' })))
    expect(first).toMatchObject({ spare_why: 'none', cold_why: 'none', boot: { up_ms: expect.any(Number) } })
    expect(first?.spare).toBeUndefined()
    const start = await spare(root)
    const took = timingOf(await postAsking(root, start))
    expect(took?.spare).toBe(true)
    expect(took?.spare_why).toBeUndefined()
    expect(took?.cold_why).toBeUndefined()
    expect(took?.boot).toBeUndefined()
  })

  it('a spare whose setup failed before the first message came says so, and a spare started for another keep says that', async () => {
    const users = testSessionUsers({})
    const write = users.writeBrandSkills.bind(users)
    let fails = 1
    users.writeBrandSkills = async (...a) => {
      if (fails-- > 0) throw new Error('skills down')
      return write(...a)
    }
    const root = await spareRoot({ users, sessionKeep: true })
    const failed = runStart({ prompt: 'one', chatId: 'c-failed-setup' })
    expect(await postSpare(root, launchOf(failed))).toEqual({ status: 202, body: { started: true } })
    await waitFor(() => root.logs.some((l) => l.type === 'spare_failed'), 'the spare setup to fail')
    expect(timingOf(await postAsking(root, failed))).toMatchObject({ spare_why: 'setup_failed', cold_why: 'setup_failed' })
    // Started without `keepSession`, the first message says it would keep: the process wasn't started for that.
    const other = await spare(root, { chatId: 'c-other-keep' })
    expect(timingOf(await postAsking(root, { ...other, keepSession: true }))).toMatchObject({ spare_why: 'another_keep', cold_why: 'another_keep' })
  })

  it('asked for again on its launch, the unused spare answers started and lives on; on another launch the chat is busy', async () => {
    const root = await spareRoot()
    const start = await spare(root)
    const before = spawned
    expect(await postSpare(root, launchOf(start))).toEqual({ status: 202, body: { started: true } })
    expect(root.logs.filter((l) => l.type === 'spare_refreshed')).toHaveLength(1)
    expect(await postSpare(root, launchOf({ ...start, model: 'claude-other' }))).toEqual({ status: 409, body: { refused: 'chat_busy' } })
    expect(spawned).toBe(before)
    expect(spareEnded(root)).toEqual([])
    expect(timingOf(await postRun(root, start))?.spare).toBe(true)
  })

  it('a first message while its spare is still being set up waits for it and takes it: one process, one user', async () => {
    const { promise: opened, open } = gate()
    let calls = 0
    const root = await spareRoot({ users: testSessionUsers({ onAllocate: () => (calls++ === 0 ? opened : undefined) }) })
    const start = runStart({ prompt: 'one' })
    const before = spawned
    expect(await postSpare(root, launchOf(start))).toEqual({ status: 202, body: { started: true } })
    const run = openRun(root, start)
    // Listed, so its admission is waiting on the setup (nothing awaits between the two).
    await waitFor(() => root.liveCount() === 1, 'the run to be listed')
    open()
    const events = await run.done
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before + 1)
    expect(root.users.allocated).toEqual([start.chatId])
    expect(root.users.released).toEqual([start.chatId])
    const timing = timingOf(events)
    expect(timing?.spare).toBe(true)
    expect(timing?.marks.spare_wait).toEqual(expect.any(Number))
    expect(timing!.marks.user).toBeGreaterThanOrEqual(timing!.marks.spare_wait!)
  })

  it("a first message while its spare's setup fails starts fresh, after the spare's user is released, and is released once", async () => {
    const { promise: opened, open } = gate()
    let calls = 0
    const users = testSessionUsers({ onAllocate: () => (calls++ === 0 ? opened : undefined) })
    const write = users.writeBrandSkills.bind(users)
    let fails = 1
    users.writeBrandSkills = async (...a) => {
      if (fails-- > 0) throw new Error('skills down')
      return write(...a)
    }
    const root = await spareRoot({ users })
    const start = runStart({ prompt: 'one' })
    const before = spawned
    expect(await postSpare(root, launchOf(start))).toEqual({ status: 202, body: { started: true } })
    const run = openRun(root, start)
    await waitFor(() => root.liveCount() === 1, 'the run to be listed')
    open()
    const events = await run.done
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before + 1)
    expect(timingOf(events)?.spare).toBeUndefined()
    expect(timingOf(events)?.spare_why).toBe('setup_failed')
    expect(timingOf(events)?.marks.spare_wait).toEqual(expect.any(Number))
    expect(root.logs.filter((l) => l.type === 'spare_failed').map((l) => l.why)).toEqual(['skills'])
    // The spare's allocation and the run's, each released exactly once.
    expect(root.users.allocated).toEqual([start.chatId, start.chatId])
    expect(root.users.released).toEqual([start.chatId, start.chatId])
  })

  it("a spare whose process hasn't said ready when its time is up is ended, with its user released once", async () => {
    const children: ChildProcess[] = []
    const root = await startTestRoot(spawnFixture('silent-session.ts', { onSpawn: (c) => children.push(c) }), { sessionPrestart: true, spareReadyMs: 50 })
    roots.push(root)
    const start = runStart({ prompt: 'one', chatId: 'c-never-ready' })
    expect(await postSpare(root, launchOf(start))).toEqual({ status: 202, body: { started: true } })
    await waitFor(() => root.users.released.length === 1, "the spare's user to be released")
    expect(root.logs.filter((l) => l.type === 'spare_failed').map((l) => l.why)).toEqual(['ended'])
    expect(root.logs.some((l) => l.type === 'spare_started')).toBe(false)
    expect(children.map((c) => c.signalCode)).toEqual(['SIGKILL'])
    expect([root.users.allocated, root.users.released]).toEqual([[start.chatId], [start.chatId]])
  })

  it(`holds at most SPARE_MAX (${SPARE_MAX}): the next is refused full, nothing started for it`, async () => {
    const root = await spareRoot()
    // Started together: each is its own process, and starting them in turn costs a slow runner most of the test's time.
    const asked = await Promise.all(Array.from({ length: SPARE_MAX }, () => postSpare(root, launchOf(runStart({ prompt: 'one' })))))
    expect(asked).toEqual(asked.map(() => ({ status: 202, body: { started: true } })))
    await waitFor(() => root.logs.filter((l) => l.type === 'spare_started').length === SPARE_MAX, 'every spare to be up')
    const before = spawned
    expect(await postSpare(root, launchOf(runStart()))).toEqual({ status: 409, body: { refused: 'full' } })
    expect(spawned).toBe(before)
  })

  it('a chat with a live run or a kept process gets no spare beside it', async () => {
    const root = await spareRoot({ sessionKeep: true })
    const kept = runStart({ prompt: 'one', keepSession: true })
    await postRun(root, kept)
    expect(await postSpare(root, launchOf(kept))).toEqual({ status: 409, body: { refused: 'chat_busy' } })
    const live = runStart({ prompt: 'hold' })
    const run = openRun(root, live)
    await waitFor(() => root.liveCount() === 1, 'the run to be live')
    expect(await postSpare(root, launchOf(live))).toEqual({ status: 409, body: { refused: 'chat_busy' } })
    expect(await post(root, `/runs/${live.runId}/stop`)).toBe(202)
    await run.done
  })

  it('a spare started for keeping is kept after its first turn, and the next message takes the same process', async () => {
    const root = await spareRoot({ sessionKeep: true })
    const start = await spare(root, { keepSession: true })
    const first = await postRun(root, start)
    expect(timingOf(first)?.spare).toBe(true)
    const cp = released(root, start.runId).checkpoint!
    // The first turn read its lists once its CLI was up (the kept process's baseline), under its own token.
    expect(root.egress.listReads).toEqual([{ route: '/mcp/', token: start.runToken }, { route: '/hub/', token: start.runToken }])
    const second = await postRun(root, { ...start, runId: runStart().runId, resume: true, expect: { ...cp }, prompt: 'two' })
    expect(answeredBy(second).pid).toBe(answeredBy(first).pid)
    expect(timingOf(second)?.spare).toBeUndefined()
    // Kept on its lists: read once more before the message, none moved.
    expect(root.egress.listReads).toHaveLength(4)
    expect(timingOf(second)?.tools_removed).toBeUndefined()
    expect(root.logs.filter((l) => l.type === 'kept_session_ended')).toEqual([])
  })

  it('a returning message says why no process waited for it, once, and says nothing when one did; a Worker that does not ask is never told', async () => {
    const root = await spareRoot({ sessionKeep: true })
    let start = runStart({ prompt: 'one', keepSession: true })
    await postRun(root, start)
    const next = async (over: Partial<RunStart> = {}, ask = true) => {
      const { mainEntries, lastUuid, lastUuidIndex } = released(root, start.runId).checkpoint!
      start = { ...start, runId: runStart().runId, resume: true, expect: { mainEntries, lastUuid, lastUuidIndex }, prompt: 'two', ...over }
      return timingOf(await (ask ? postAsking : postRun)(root, start))
    }
    // Its kept process took it.
    expect(await next()).not.toHaveProperty('cold_why')
    expect(await next({ model: 'claude-other' })).toMatchObject({ cold_why: 'another_launch', launch_differs: 'model' })
    // Kept again since: the reason above isn't said twice.
    expect(await next()).not.toHaveProperty('cold_why')
    const unasked = await next({ model: 'claude-third' }, false)
    expect(unasked).toMatchObject({ launch_differs: 'model', marks: { skills_write: expect.any(Number) } })
    expect(unasked).not.toHaveProperty('cold_why')
  })

  it("a returning message whose last session wasn't kept says that; in a container that never ran the task it says none", async () => {
    const [root, restarted] = [await spareRoot({ sessionKeep: true }), await spareRoot({ sessionKeep: true })]
    const start = runStart({ prompt: 'one' })
    await postRun(root, start)
    const { mainEntries, lastUuid, lastUuidIndex } = released(root, start.runId).checkpoint!
    const back = () => ({ ...start, runId: runStart().runId, resume: true, expect: { mainEntries, lastUuid, lastUuidIndex }, prompt: 'two' })
    expect(timingOf(await postAsking(root, back()))?.cold_why).toBe('not_kept')
    // Another run of it that wasn't kept says so again.
    expect(timingOf(await postAsking(root, back()))?.cold_why).toBe('not_kept')
    expect(timingOf(await postAsking(restarted, runStart({ prompt: 'one' })))?.cold_why).toBe('none')
  })

  it("in a full table a new task's spare takes a waiting task's place, from the person who holds the most; that task's next message then runs on a fresh process", async () => {
    const root = await spareRoot({ sessionKeep: true, keepMax: 3 })
    const tasks: RunStart[] = []
    for (const person of ['m_one', 'm_two', 'm_two']) {
      const start = runStart({ prompt: 'one', keepSession: true })
      await postRun(root, start, PROTOCOL_VERSION, { [PERSON_HEADER]: person })
      tasks.push(start)
    }
    const [one, two] = tasks as [RunStart, RunStart, RunStart]
    expect(await postSpare(root, launchOf(runStart()), PROTOCOL_VERSION, undefined, undefined, 'm_three')).toEqual({ status: 202, body: { started: true } })
    await waitFor(() => root.users.released.length === 1, "the displaced task's user to be released")
    // Not the one that has waited longest (m_one's only task), but the longest of the person with two.
    expect(root.users.released).toEqual([two.chatId])
    expect(root.logs.filter((l) => l.type === 'kept_session_ended').map((l) => l.why)).toEqual(['displaced'])
    // Nothing the root logs, and nothing a session is told, names a person.
    expect(JSON.stringify([root.logs, [...root.egress.events.values()]])).not.toMatch(/m_(one|two|three)/)

    const next = (start: RunStart, person: string) => {
      const { mainEntries, lastUuid, lastUuidIndex } = released(root, start.runId).checkpoint!
      return postAsking(root, { ...start, runId: runStart().runId, resume: true, expect: { mainEntries, lastUuid, lastUuidIndex }, prompt: 'two' }, { [PERSON_HEADER]: person })
    }
    const before = spawned
    const back = await next(two, 'm_two')
    expect(back.at(-1)?.type).toBe('finished')
    // The returning turn says why nothing was waiting for it.
    expect(timingOf(back)?.cold_why).toBe('displaced')
    expect(spawned).toBe(before + 1)
    // Kept again, it took the place of its own person's other task: the first one's process is still there.
    expect((await next(one, 'm_one')).at(-1)?.type).toBe('finished')
    expect(spawned).toBe(before + 1)
  })

  it.each(['interrupt', 'stop'] as const)('a %s on the turn that took the spare ends it with exactly one terminal event', async (how) => {
    const root = await spareRoot()
    const start = await spare(root, { prompt: 'hold' })
    const run = openRun(root, start)
    await waitFor(() => run.events.some((e) => e.type === 'sdk'), 'the turn to be answering')
    expect(await post(root, `/runs/${start.runId}/${how}`)).toBe(202)
    const events = await run.done
    expect(events.filter((e) => e.type === 'finished' || e.type === 'failed')).toHaveLength(1)
    expect(root.users.released).toEqual([start.chatId])
  })

  it('a start that fails after taking a waiting process ends it and releases its user, and the chat is free again', async () => {
    let throws = true
    const root = await spareRoot({
      boot: () => {
        if (!throws) return { ca_wait_ms: null, node_start_ms: null, listen_ms: null }
        throws = false
        throw new Error('no boot marks')
      },
    })
    const start = await spare(root)
    const res = await fetch(`${root.url}/runs`, { method: 'POST', headers: protocolHeaders, body: JSON.stringify(start) })
    expect(res.status).toBe(500)
    expect([root.users.released, root.liveCount()]).toEqual([[start.chatId], 0])
    const again = await postRun(root, { ...start, runId: runStart().runId })
    expect(again.at(-1)).toMatchObject({ type: 'finished' })
  })

  it('with the switch off no spare starts', async () => {
    const root = await spareRoot({ sessionPrestart: false })
    const before = spawned
    expect(await postSpare(root, launchOf(runStart()))).toEqual({ status: 409, body: { refused: 'off' } })
    expect(spawned).toBe(before)
  })

  it(`below SPEED_VERSION (${SPEED_VERSION}), no longer spoken, the route is refused (426)`, async () => {
    const root = await spareRoot()
    expect((await postSpare(root, launchOf(runStart()), SPEED_VERSION - 1)).status).toBe(426)
  })

  it("the runner's stop ends every spare, the one still being set up too, and releases their users", async () => {
    const root = await spareRoot()
    const a = await spare(root)
    const b = runStart()
    expect((await postSpare(root, launchOf(b))).status).toBe(202)
    await root.stopAll()
    expect(root.users.released).toEqual(expect.arrayContaining([a.chatId, b.chatId]))
    expect(root.users.allocated.filter((c) => !root.users.released.includes(c))).toEqual([])
  })
})

// The session has its tool servers, its CLI holding these tools, connected (fixtures/keep-session.ts).
const CLI = JSON.stringify({ inhouse: ['memory_search'], apps: ['desk_search'] })
async function toolsRoot(): Promise<TestRoot> {
  const base = spawnFixture('keep-session.ts', { onSpawn: () => void spawned++ })
  const root = await startTestRoot((user, env) => base(user, { ...env, FIXTURE_CLI_TOOLS: CLI }), { sessionPrestart: true })
  roots.push(root)
  return root
}

describe("a spare with its prestart token (its tool servers connect at its start-up)", () => {
  const PRESTART = 'tok_prestart_for_tests_0123456789'

  it("the proxy gives it to its tool servers' calls only, the root reads their lists under it, and the first turn gets the lists read now: none differs", async () => {
    const root = await toolsRoot()
    expect(await postSpare(root, launchOf(runStart()), PROTOCOL_VERSION, 'short')).toEqual({ status: 400, body: { error: 'a prestart token that cannot be one' } })
    const start = await spare(root, {}, PRESTART)
    const uid = root.users.uids.get(start.chatId)!
    expect(root.tokenForUid(uid, 'mcp', 'mcp')).toBe(PRESTART)
    expect(root.tokenForUid(uid, 'mcp', 'hub')).toBe(PRESTART)
    // The launch has no `actions` server; and no other route, ever.
    expect(root.tokenForUid(uid, 'mcp', 'actions')).toBeNull()
    for (const route of ['model', 'store', 'files', 'events', 'audit']) expect(root.tokenForUid(uid, route, route)).toBeNull()
    await waitFor(() => root.egress.listReads.length === 2, 'the lists read under the prestart token')
    expect(root.egress.listReads).toEqual([{ route: '/mcp/', token: PRESTART }, { route: '/hub/', token: PRESTART }])
    const before = spawned
    const events = await postRun(root, start)
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before)
    expect(timingOf(events)?.spare).toBe(true)
    expect(root.egress.listReads.slice(2)).toEqual([{ route: '/mcp/', token: start.runToken }, { route: '/hub/', token: start.runToken }])
    expect(JSON.parse(listsSent(events)!)).toEqual({ inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } })
    // Taken: the spare's token is gone with it.
    expect(root.tokenForUid(uid, 'mcp', 'mcp')).toBeNull()
  })

  it("a first message whose tool stamp is the spare's takes the lists read at its start-up: each server listed once, none said to differ; another stamp reads them again", async () => {
    const STAMP = 'a'.repeat(64)
    const root = await toolsRoot()
    expect(await postSpare(root, launchOf(runStart()), PROTOCOL_VERSION, PRESTART, 'not-a-stamp')).toEqual({ status: 400, body: { error: 'a prestart stamp that cannot be one' } })
    const start = await spare(root, {}, PRESTART, STAMP)
    await waitFor(() => root.egress.listReads.length === 2, 'the lists read under the prestart token')
    const before = spawned
    const events = await postRun(root, { ...start, toolStamp: STAMP })
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before)
    expect(timingOf(events)?.spare).toBe(true)
    expect(root.egress.listReads, countGuard("from a new chat's page opening to the end of its first turn, the Worker's tool stamp unchanged", "list reads (one per server, at the spare's start-up: the first turn reads none)", 'runner/test/run/spare.test.ts')).toEqual([{ route: '/mcp/', token: PRESTART }, { route: '/hub/', token: PRESTART }])
    expect(JSON.parse(listsSent(events)!)).toEqual({ inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } })
    // The stamp changed since the spare was asked for (a connection made, a tool switched off): read again, as with none.
    const other = await spare(root, {}, PRESTART, STAMP)
    await waitFor(() => root.egress.listReads.length === 4, "the second spare's lists read")
    expect((await postRun(root, { ...other, toolStamp: 'b'.repeat(64) })).at(-1)).toMatchObject({ type: 'finished' })
    expect(root.egress.listReads.slice(4)).toEqual([{ route: '/mcp/', token: other.runToken }, { route: '/hub/', token: other.runToken }])
  })

  it("an `actions` launch's spare reaches that server under it too", async () => {
    const root = await toolsRoot()
    const start = await spare(root, { actions: true }, PRESTART)
    expect(root.tokenForUid(root.users.uids.get(start.chatId)!, 'mcp', 'actions')).toBe(PRESTART)
    await waitFor(() => root.egress.listReads.length === 3, 'the lists read under the prestart token')
    expect(root.egress.listReads.map((r) => r.route).sort()).toEqual(['/actions/', '/hub/', '/mcp/'])
  })

  it('a list that differs at the first message is sent as changed (the session connects it again), on the same process', async () => {
    const root = await toolsRoot()
    const start = await spare(root, {}, PRESTART)
    await waitFor(() => root.egress.listReads.length === 2, 'the lists read under the prestart token')
    // This turn's tools switched off, say: the hub's list now lacks one the spare's start-up got.
    root.egress.toolLists['/hub/'] = []
    const before = spawned
    const events = await postRun(root, start)
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before)
    expect(JSON.parse(listsSent(events)!)).toEqual({ inhouse: { names: ['memory_search'], gained: false }, apps: { names: [], gained: true } })
  })

  it('a list that cannot be read at the first message starts the run fresh, as for a kept process', async () => {
    const root = await toolsRoot()
    const start = await spare(root, {}, PRESTART)
    await waitFor(() => root.egress.listReads.length === 2, 'the lists read under the prestart token')
    root.egress.onList = (r) => (r === '/hub/' ? new Response('down', { status: 503 }) : null)
    const before = spawned
    const events = await postRun(root, start)
    expect(events.at(-1)).toMatchObject({ type: 'finished', timing: expect.objectContaining({ tools_removed: 'list_unread' }) })
    expect(spawned).toBe(before + 1)
    expect(root.logs).toContainEqual(expect.objectContaining({ type: 'kept_session_ended', runId: start.runId, why: 'tools_removed', detail: 'apps: list_unread' }))
  })

})

describe("a resumed spare (a started chat's, its session resumed from the chat's checkpoint)", () => {
  const PRESTART = 'tok_prestart_resumed_0123456789'
  /** A chat with one answered turn whose process wasn't kept: its released checkpoint. */
  async function answered(root: TestRoot) {
    const start = runStart({ prompt: 'one' })
    expect((await postRun(root, start)).at(-1)).toMatchObject({ type: 'finished' })
    const cp = released(root, start.runId).checkpoint!
    return { start, cp: { mainEntries: cp.mainEntries, lastUuid: cp.lastUuid, lastUuidIndex: cp.lastUuidIndex } }
  }
  async function resumedSpare(root: TestRoot, start: RunStart, cp: RunStart['expect']) {
    const before = root.logs.filter((l) => l.type === 'spare_started').length
    expect(await postSpare(root, { ...launchOf(start), expect: cp }, PROTOCOL_VERSION, PRESTART)).toEqual({ status: 202, body: { started: true } })
    await waitFor(() => root.logs.filter((l) => l.type === 'spare_started').length > before, 'the spare to be up')
  }

  it("resumes at its start-up and waits quietly; the chat's next message on that checkpoint takes it with its tools connected, and continues the transcript", async () => {
    const root = await toolsRoot()
    const { start, cp } = await answered(root)
    await resumedSpare(root, start, cp)
    const uid = root.users.uids.get(start.chatId)!
    // Its prestart token reaches its tool servers and the store (to read the transcript), nothing else.
    expect(root.tokenForUid(uid, 'mcp', 'mcp')).toBe(PRESTART)
    expect(root.tokenForUid(uid, 'store', 'store')).toBe(PRESTART)
    for (const route of ['model', 'files', 'events', 'audit']) expect(root.tokenForUid(uid, route, route)).toBeNull()
    await waitFor(() => root.egress.listReads.filter((r) => r.token === PRESTART).length === 2, 'the lists read under the prestart token')
    const before = spawned
    const next = { ...start, runId: runStart().runId, runToken: 'tok_resumed_turn_0123456789', resume: true, expect: cp, prompt: 'two' }
    const events = await postRun(root, next)
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spawned).toBe(before)
    // Its start-up's load said nothing while it waited: it was never ended for speaking.
    expect(root.logs.filter((l) => l.type === 'spare_session_spoke' || l.type === 'spare_session_ended')).toEqual([])
    const timing = timingOf(events)
    expect(timing?.spare).toBe(true)
    expect(timing?.marks.mcp_ready).toEqual(expect.any(Number))
    // Its tool servers stayed as they connected: nothing to connect again.
    expect(JSON.parse(listsSent(events)!)).toEqual({ inhouse: { names: ['memory_search'], gained: false }, apps: { names: ['desk_search'], gained: false } })
    // The turn continued the chat's transcript (2 entries a turn), and said its query ran.
    const last = released(root, next.runId)
    expect(last).toMatchObject({ queryRan: true, checkpoint: { mainEntries: cp.mainEntries + 2 } })
    expect(root.tokenForUid(uid, 'store', 'store')).toBeNull()
  })

  it("with every spare an old chat's resumed one, a new chat's ask takes the oldest one's place", async () => {
    const root = await toolsRoot()
    const [oldest, ...rest] = await Promise.all(Array.from({ length: SPARE_MAX }, () => answered(root)))
    await resumedSpare(root, oldest!.start, oldest!.cp)
    await Promise.all(rest.map(({ start, cp }) => resumedSpare(root, start, cp)))
    await waitFor(() => root.logs.filter((l) => l.type === 'spare_started').length === SPARE_MAX, 'every spare to be up')
    await spare(root, {}, PRESTART)
    expect(spareEnded(root)).toEqual(['displaced'])
    await waitFor(() => root.users.released.filter((c) => c === oldest!.start.chatId).length === 2, "the oldest resumed spare's user to be released")
  })

  it("a new chat's spare never gets the store under its prestart token", async () => {
    const root = await toolsRoot()
    const start = await spare(root, {}, PRESTART)
    expect(root.tokenForUid(root.users.uids.get(start.chatId)!, 'store', 'store')).toBeNull()
  })

  it('a resume on another checkpoint never takes it: the spare is ended and the run starts fresh', async () => {
    const root = await toolsRoot()
    const { start, cp } = await answered(root)
    await resumedSpare(root, start, cp)
    const before = spawned
    const other = { ...cp, mainEntries: cp.mainEntries + 2, lastUuid: `u${cp.mainEntries + 2}`, lastUuidIndex: cp.mainEntries + 1 }
    const events = await postRun(root, { ...start, runId: runStart().runId, resume: true, expect: other, prompt: 'two' })
    expect(timingOf(events)?.spare).toBeUndefined()
    expect(spawned).toBe(before + 1)
    expect(spareEnded(root)).toEqual(['another checkpoint'])
    // A spare was there, so the record must not say `none`, and no code names this refusal.
    expect(timingOf(events)).toBeDefined()
    expect(timingOf(events)?.spare_why).toBeUndefined()
  })

  it('a first start on a chat whose resumed spare is refused records no spare_why, not `none`', async () => {
    const root = await toolsRoot()
    const { start, cp } = await answered(root)
    await resumedSpare(root, start, cp)
    const events = await postAsking(root, { ...start, runId: runStart().runId })
    expect(events.at(-1)).toMatchObject({ type: 'finished' })
    expect(spareEnded(root)).toEqual(['not a resume'])
    expect(timingOf(events)).toBeDefined()
    expect(timingOf(events)?.spare_why).toBeUndefined()
  })
})

describe("a chat used for longer than a process may live (KEEP_MAX_AGE_MS)", () => {
  const PRESTART = 'tok_prestart_aged_0123456789'
  const MIN = 60_000
  /** A clock the test moves: it holds the waits of a minute and more; shorter ones stay real. */
  async function agedRoot(opts: Parameters<typeof startTestRoot>[1] = {}) {
    const clock = fakeClock()
    const timers: Timers = {
      now: clock.timers.now,
      setTimeout: (fn, ms) => (ms < MIN ? realTimers.setTimeout(fn, ms) : clock.timers.setTimeout(fn, ms)),
      clearTimeout: (h) => (typeof h === 'number' ? clock.timers.clearTimeout(h) : realTimers.clearTimeout(h)),
    }
    const root = await spareRoot({ sessionKeep: true, timers, ...opts })
    const first = runStart({ prompt: 'one', keepSession: true })
    let expected: RunStart['expect'] = null
    return {
      root,
      clock,
      first,
      next: (): RunStart => (expected === null ? first : { ...first, runId: runStart().runId, resume: true, expect: expected, prompt: 'more' }),
      /** Sends a message and says which process answered, and how many were started for it. */
      async send(start: RunStart) {
        const before = spawned
        const events = await postRun(root, start)
        expect(events.at(-1)).toMatchObject({ type: 'finished' })
        const { mainEntries, lastUuid, lastUuidIndex } = (root.egress.events.get(start.runId)!.at(-1) as Extract<RunEvent, { type: 'released' }>).checkpoint!
        expected = { mainEntries, lastUuid, lastUuidIndex }
        return { pid: answeredBy(events).pid, started: spawned - before }
      },
      /** The Worker's ask for a session ahead, after an answer and at the first key; true once one is up. */
      async ask() {
        const up = () => root.logs.filter((l) => l.type === 'spare_started' || l.type === 'spare_refreshed').length
        const before = up()
        const { body } = await postSpare(root, { ...launchOf(first), expect: expected }, PROTOCOL_VERSION, PRESTART)
        if (body.started === true) await waitFor(() => up() > before, 'the session ahead to be up')
        return body.started === true
      },
    }
  }
  const keptEnded = (root: TestRoot) => root.logs.filter((l) => l.type === 'kept_session_ended').map((l) => l.why)

  // 7 minutes apart, the limit comes with little life left at an answer's end; 11 apart, while the process waits.
  it.each([7, 11])('a message every %i minutes: none after the first starts a process, and once nobody writes the last one ends for good', async (gap) => {
    const c = await agedRoot()
    await c.send(c.first)
    const messages = Math.ceil(KEEP_MAX_AGE_MS / (gap * MIN)) + 1
    const started: number[] = []
    for (let i = 0; i < messages; i++) {
      await c.ask()
      c.clock.advance(gap * MIN - 10_000)
      await waitFor(() => c.root.users.released.length >= keptEnded(c.root).length, 'an ended process to be gone')
      await c.ask()
      c.clock.advance(10_000)
      started.push((await c.send(c.next())).started)
    }
    expect(started, countGuard('when a message comes in a chat in use past its process\'s age', 'processes started', 'runner/test/run/spare.test.ts')).toEqual(started.map(() => 0))
    // The transcript went on across every process: two entries a turn.
    expect(c.next().expect?.mainEntries).toBe(2 * (messages + 1))
    await c.ask()
    const before = spawned
    c.clock.advance(4 * KEEP_IDLE_MS)
    await waitFor(() => c.root.users.released.length === c.root.users.allocated.length, 'every user to be released')
    expect(spawned).toBe(before)
  }, 30_000)

  it('a message in the same tick as the age limit runs on a fresh process, after the old one is gone and its user released once', async () => {
    const c = await agedRoot()
    const { pid } = await c.send(c.first)
    c.clock.advance(KEEP_IDLE_MS - 1)
    expect((await c.send(c.next())).pid).toBe(pid)
    c.clock.advance(KEEP_MAX_AGE_MS - KEEP_IDLE_MS - KEEP_MIN_LEFT_MS)
    expect((await c.send(c.next())).pid).toBe(pid)
    const sent = c.next()
    c.clock.advance(KEEP_MIN_LEFT_MS + 1)
    const after = await c.send(sent)
    expect([after.pid === pid, after.started, keptEnded(c.root), c.root.users.released]).toEqual([false, 1, ['old'], [c.first.chatId]])
  }, 30_000)

  it('with little life left at an answer, a process ends only where a session may be started ahead', async () => {
    for (const sessionPrestart of [true, false]) {
      const c = await agedRoot({ sessionPrestart })
      const { pid } = await c.send(c.first)
      c.clock.advance(KEEP_IDLE_MS - 1)
      await c.send(c.next())
      c.clock.advance(KEEP_MAX_AGE_MS - KEEP_IDLE_MS - MIN)
      expect((await c.send(c.next())).pid).toBe(pid)
      // The Worker's ask right after that answer: where one is taken, it ends the process and starts the next.
      expect(await c.ask()).toBe(sessionPrestart)
      const next = await c.send(c.next())
      expect([next.pid === pid, next.started]).toEqual([!sessionPrestart, 0])
    }
  }, 30_000)

  it('with little life left at an answer, a message already waiting takes the warm process', async () => {
    const c = await agedRoot()
    const { pid } = await c.send(c.first)
    c.clock.advance(KEEP_IDLE_MS - 1)
    await c.send(c.next())
    c.clock.advance(KEEP_MAX_AGE_MS - KEEP_IDLE_MS - MIN)
    await c.send(c.next())
    // Queued during that answer: the Worker asks for no session ahead, the message just comes.
    expect(await c.send(c.next())).toEqual({ pid, started: 0 })
  }, 30_000)

  it('a message sent while a session ahead replaces the process waits for the new one, which starts only once the old user is released', async () => {
    const { promise: held, open } = gate()
    let hold = false
    const users = testSessionUsers({ onRelease: async () => (hold ? held : undefined) })
    const c = await agedRoot({ users })
    const { pid } = await c.send(c.first)
    c.clock.advance(KEEP_IDLE_MS - 1)
    await c.send(c.next())
    c.clock.advance(KEEP_MAX_AGE_MS - KEEP_IDLE_MS - MIN)
    await c.send(c.next())
    const sent = c.next()
    const allocations = users.allocated.length
    hold = true
    expect((await postSpare(c.root, { ...launchOf(c.first), expect: sent.expect }, PROTOCOL_VERSION, PRESTART)).body).toEqual({ started: true })
    const answer = c.send(sent)
    await waitFor(() => c.root.liveCount() === 1, 'the message to be admitted')
    expect(users.allocated.length).toBe(allocations)
    open()
    const after = await answer
    expect([after.pid === pid, after.started, users.allocated.length - allocations, keptEnded(c.root), spareEnded(c.root)]).toEqual([false, 1, 1, ['replaced'], []])
  }, 30_000)
})
