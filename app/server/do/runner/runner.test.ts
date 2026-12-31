// The Runner object's logic (runner.ts) with the container behind a port (a fake below) and the object's real SQLite.
// Expected values are literal wire fixtures and literal call lists, never read from runner.ts. Ways it can fail,
// written down first:
//  1. a v10 Worker and a v10 runner don't agree on 10; a v10 Worker doesn't fall back to 9 for the previous image; a [6, 5]
//     runner still admits (it must report `protocol`, and send nothing); a v6 runner gets `webFetchTyped`, a v5 runner
//     more skills than its caps or a v4 runner `fileCaps.maxAnswerBytes` (its strict schema refuses the start); a Worker
//     that speaks v3 gives a v3 runner a helper key or loses its brand skills;
//  2. the intercepts go in another order, carry more than `{ runner, containerGen }` (a token, chat or member), or are
//     registered again for a container that's still running; the container starts with Internet on;
//  3. `touch()` doesn't re-arm the inactivity timeout each time, starts a container, or after an object restart doesn't
//     call `monitor()` again;
//  4. two settlements of one generation's monitor report the exit twice;
//  5. an admission with no answer in 15 s is reported as a refusal (it must be `ambiguous`), or the fetch isn't aborted;
//  6. the refusals aren't told apart (503 codes, 409, another answer, a container that never answers /protocol);
//  7. `status` maps the runner's states wrong, or reports `unreachable` for an answer / misses a gone container;
//  9. an exit is reported as a container that came up when it never answered /protocol (a failed start), or as one that
//     never came up when it had (after a refusal, or while its admission was in flight);
//  8. a cold start slower than the boot deadline (over 60 s on the sandbox, 2026-11-21) is a placement error, or a
//     deadline that passed on a still-running container doesn't say it's still booting.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DROP_CALLS_HEADER, RunStart as RunStartSchema, type RunStart } from '../../../shared/protocol/index.ts'
import { COLD_WHY_HEADER, PERSON_HEADER, PRESTART_STAMP_HEADER, PRESTART_TOKEN_HEADER } from '../../../shared/protocol/spare.ts'
import { ADMIT_TIMEOUT_MS, BOOT_TIMEOUT_MS, RunnerCore, reasonOf, sqlRunnerState, type ContainerPort, type EgressProps, type RunnerState } from './runner.ts'
import { STARTING_DEADLINE_MS } from '../brand-agent/core.ts'

type Binding = { kind: 'egress' | 'web' | 'deny'; props: EgressProps }
type Route = (path: string, init: RequestInit | undefined) => Response | Promise<Response>

class FakeContainer implements ContainerPort<Binding> {
  running = false
  log: string[] = []
  intercepts: { method: string; addr: string | null; binding: Binding }[] = []
  starts: { enableInternet: boolean; env: Record<string, string> }[] = []
  timeouts: number[] = []
  monitors: { resolve: () => void; reject: (e: unknown) => void }[] = []
  requests: { path: string; init: RequestInit | undefined }[] = []
  route: Route = () => new Response('no route', { status: 500 })

  start(options: { enableInternet: boolean; env: Record<string, string> }) {
    if (this.running) throw new Error('already running')
    this.log.push('start')
    this.starts.push(options)
    this.running = true
  }
  async setInactivityTimeout(ms: number) {
    this.log.push('timeout')
    this.timeouts.push(ms)
  }
  monitor() {
    this.log.push('monitor')
    return new Promise<void>((resolve, reject) => this.monitors.push({ resolve, reject }))
  }
  async interceptOutboundHttp(addr: string, binding: Binding) {
    this.log.push('intercept')
    this.intercepts.push({ method: 'http', addr, binding })
  }
  async interceptOutboundHttps(addr: string, binding: Binding) {
    this.log.push('intercept')
    this.intercepts.push({ method: 'https', addr, binding })
  }
  async interceptAllOutboundHttp(binding: Binding) {
    this.log.push('intercept')
    this.intercepts.push({ method: 'all-http', addr: null, binding })
  }
  destroys = 0
  async destroy() {
    this.log.push('destroy')
    this.destroys++
    // As the platform does: a destroyed container's monitor rejects, the same way an outside stop's does.
    this.exit(137)
  }
  getTcpPort(port: number) {
    if (port !== 8080) throw new Error(`unexpected port ${port}`)
    return {
      fetch: async (input: string, init?: RequestInit) => {
        const path = new URL(input).pathname
        this.requests.push({ path, init })
        return this.route(path, init)
      },
    }
  }
  /** The container's main process ends: every pending monitor settles (a nonzero code rejects). */
  exit(code: number) {
    this.running = false
    for (const m of this.monitors.splice(0)) {
      if (code === 0) m.resolve()
      else m.reject(Object.assign(new Error('exited'), { exitCode: code }))
    }
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A runner as it answers `/protocol` and `/health` for `accepted` (wire fixtures written out, not built from the schemas). */
function fakeRunner(accepted: number[], runs: Route = () => json(202, { accepted: true })): Route {
  return (path, init) => {
    if (path === '/protocol') return json(200, { version: accepted[0], accepted })
    if (path === '/health') return json(200, { ok: true, protocol: accepted[0], live: 0, memory: { totalBytes: null, availableBytes: null, rssBytes: 1, heapUsedBytes: 1 } })
    return runs(path, init)
  }
}

const RS: RunStart = {
  runId: 't_turnAAAAAAAAAAAAAAAAAAAA',
  chatId: 'chat-1',
  sessionId: '0b9a3f5e-1c2d-4e5f-8a9b-0c1d2e3f4a5b',
  resume: false,
  prompt: 'hello',
  model: 'claude-sonnet-5-6',
  sideModel: 'claude-haiku-5-5',
  systemPrompt: '',
  attachments: [],
  expect: null,
  effort: 'medium',
  maxTurns: 25,
  maxBudgetUsd: 10,
  runToken: 'tok_not_a_real_token_0123456789',
  webFetchDomains: [],
  fileCaps: { maxFileBytes: 1, maxFilesPerTurn: 1, maxRestoreBytes: 1, allowedTypes: ['text/plain'] },
}

let objects = 0
/** Runs a test inside a fresh Runner object, on its real SQLite (storage and fetches belong to that object). */
const t = <A extends unknown[]>(fn: (state: RunnerState, ...args: A) => Promise<void>) => (...args: A) =>
  runInDurableObject(env.RUNNER.getByName(`runner-test-${++objects}`), (_i, s) => fn(sqlRunnerState(s.storage.sql), ...args))

interface Made {
  core: RunnerCore<Binding>
  /** [runner, gen, how many starts the container had seen when the exit was reported] */
  exits: [string, number, number][]
  /** [gen, cameUp] as each exit was reported: whether that generation had answered /protocol */
  ups: [number, boolean][]
  aborts: AbortController[]
  logs: Record<string, unknown>[]
  /** The object's one alarm (`at`: when it is set for, null for none) and whether the pool has a drain on. */
  alarm: { at: number | null; sets: number }
  drain: { on: boolean }
  /** Every up report to the pool. */
  upReports: [string, number, number][]
  /** The Runner's clock, movable. */
  clock: { now: number }
}
const NOW = 1_700_000_000_000
function make(container: FakeContainer, state: RunnerState, accepted?: readonly number[], name = 'runner-0'): Made {
  const clock = { now: NOW }
  const exits: [string, number, number][] = []
  const ups: [number, boolean][] = []
  const aborts: AbortController[] = []
  const logs: Record<string, unknown>[] = []
  const alarm = { at: null as number | null, sets: 0 }
  const drain = { on: false }
  const upReports: [string, number, number][] = []
  const core = new RunnerCore<Binding>({
    name,
    container,
    state,
    alarm: { get: async () => alarm.at, set: async at => { alarm.at = at; alarm.sets++ } },
    draining: async () => drain.on,
    now: () => clock.now,
    bindings: {
      egress: props => ({ kind: 'egress', props }),
      web: props => ({ kind: 'web', props }),
      deny: props => ({ kind: 'deny', props }),
    },
    exited: async (runner, gen, cameUp) => { exits.push([runner, gen, container.starts.length]); ups.push([gen, cameUp]) },
    up: async (runner, gen, protocol) => { upReports.push([runner, gen, protocol]) },
    accepted,
    timeout: () => {
      const c = new AbortController()
      aborts.push(c)
      return c.signal
    },
    wait: async () => {},
    log: e => void logs.push(e),
  })
  return { core, exits, ups, aborts, logs, alarm, drain, upReports, clock }
}

const headerOf = (init: RequestInit | undefined) => new Headers(init?.headers).get('x-inhouse-protocol')
/** Lets the monitor's settlement handlers run. */
const settle = () => new Promise(r => setTimeout(r, 0))

describe('protocol versions (literal wire fixtures)', () => {
  it('a v10 Worker against a runner answering {version: 10, accepted: [10, 9]} admits on 10', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state, [10, 9])
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    const post = c.requests.find(r => r.path === '/runs')!
    expect(headerOf(post.init)).toBe('10')
    expect(post.init?.method).toBe('POST')
  }))

  it('an admission names the person in a header alone, never in the start', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state, [10, 9])
    expect(await core.admit(RS, 'm_person')).toEqual({ accepted: true, gen: 1, protocol: 10 })
    const post = c.requests.find(r => r.path === '/runs')!
    expect(new Headers(post.init!.headers).get(PERSON_HEADER)).toBe('m_person')
    expect(String(post.init!.body)).not.toContain('m_person')
  }))

  it("an admission names the session's closed questions in a header, each id encoded; none, no header", t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state, [10, 9])
    await core.admit(RS, 'm_person', ['toolu_a', 'a,b'])
    await core.admit({ ...RS, runId: 'turn-2' }, 'm_person')
    expect(c.requests.filter(r => r.path === '/runs').map(r => new Headers(r.init!.headers).get(DROP_CALLS_HEADER))).toEqual(['toolu_a,a%2Cb', null])
  }))

  it('an admission asks why the run started cold in a header, whatever the version', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    await make(c, state, [10, 9]).core.admit(RS)
    expect(new Headers(c.requests.find(r => r.path === '/runs')!.init!.headers).get(COLD_WHY_HEADER)).toBe('1')
  }))

  it('a v10 Worker against the previous runner image ([9, 8]) runs on 9', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([9, 8])
    const { core } = make(c, state, [10, 9])
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 9 })
    expect(headerOf(c.requests.find(r => r.path === '/runs')!.init)).toBe('9')
  }))

  it('a v11 Worker against a runner answering {version: 11, accepted: [11, 10]} admits on 11', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([11, 10])
    expect(await make(c, state).core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 11 })
    expect(headerOf(c.requests.find(r => r.path === '/runs')!.init)).toBe('11')
  }))

  it('a v11 Worker against a [9, 8] runner reports `protocol` and sends no run (v9 is no longer spoken)', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([9, 8])
    expect(await make(c, state).core.admit(RS)).toEqual({ protocol: 'none', gen: 1 })
    expect(c.requests.map(r => r.path)).toEqual(['/protocol'])
  }))

  // v11: `toolStamp`, the tool lists' stamp. A v10 runner's strict `RunStart` refuses it, so it isn't sent below v11.
  it('an [11, 10] runner gets toolStamp as sent; a [10, 9] runner gets the start without it, and the drop is logged', t(async state => {
    const stamped: RunStart = { ...RS, toolStamp: 'a'.repeat(64) }
    const c = new FakeContainer()
    c.route = fakeRunner([11, 10])
    expect(await make(c, state).core.admit(stamped)).toEqual({ accepted: true, gen: 1, protocol: 11 })
    expect(JSON.parse(String(c.requests.find(r => r.path === '/runs')!.init?.body))).toHaveProperty('toolStamp', 'a'.repeat(64))
    const old = new FakeContainer()
    old.route = fakeRunner([10, 9])
    const m = make(old, state)
    expect(await m.core.admit(stamped)).toEqual({ accepted: true, gen: 2, protocol: 10 })
    expect(JSON.parse(String(old.requests.find(r => r.path === '/runs')!.init?.body))).not.toHaveProperty('toolStamp')
    expect(m.logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 10, keys: ['toolStamp'] }])
  }))

  // v10: the entrypoint's boot marks, on their own route. Asked once per new container, never awaited by the start,
  // and never of a v9 runner (it has no such route; the previous image answers it 404).
  it('a new v10 container is asked GET /boot once, with the version header, after /protocol; a v9 one never', t(async state => {
    const c = new FakeContainer()
    const boot = { ca_wait_ms: 40, node_start_ms: 300, listen_ms: 12 }
    const base = fakeRunner([10, 9])
    c.route = (path, init) => (path === '/boot' ? json(200, boot) : base(path, init))
    const { core, logs } = make(c, state)
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    await settle()
    const asked = c.requests.filter(r => r.path === '/boot')
    expect(asked).toHaveLength(1)
    expect(headerOf(asked[0].init)).toBe('10')
    expect(c.requests[0].path).toBe('/protocol')
    expect(logs.filter(l => l.event === 'boot_marks_failed')).toEqual([])
    // A second admission on the same container asks nothing more.
    await core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })
    await settle()
    expect(c.requests.filter(r => r.path === '/boot')).toHaveLength(1)

    const old = new FakeContainer()
    old.route = fakeRunner([9, 8])
    expect(await make(old, state, [10, 9]).core.admit(RS)).toEqual({ accepted: true, gen: 2, protocol: 9 })
    await settle()
    expect(old.requests.filter(r => r.path === '/boot')).toEqual([])
  }))

  it('a /boot that fails costs the start nothing: admitted, and the miss logged by its error name only', t(async state => {
    const c = new FakeContainer()
    const base = fakeRunner([10, 9])
    c.route = (path, init) => (path === '/boot' ? new Response('no', { status: 500 }) : base(path, init))
    const { core, logs } = make(c, state)
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    await settle()
    expect(logs.filter(l => l.event === 'boot_marks_failed')).toEqual([{ event: 'boot_marks_failed', error: 'RunnerStepError' }])
  }))

  it('a Worker rolled back below the version kept for a running container asks it again, and runs on the one they share', t(async state => {
    const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, ...spare } = RS
    const c = new FakeContainer()
    c.route = fakeRunner([12, 11])
    expect(await make(c, state, [12, 11]).core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 12 })
    c.requests.length = 0
    const back = make(c, state, [11, 10])
    // A spare never negotiates, so it's skipped until something has.
    expect(await back.core.prestart(spare, PRESTART_TOKEN)).toEqual({ skipped: 'protocol' })
    expect(c.requests).toEqual([])
    expect(await back.core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })).toEqual({ accepted: true, gen: 1, protocol: 11 })
    expect(c.requests.map(r => r.path)).toEqual(['/protocol', '/runs'])
    expect(headerOf(c.requests[1]!.init)).toBe('11')
  }))

  it('a Worker upgraded above the version kept for a running container asks it again, and moves up to the shared version', t(async state => {
    const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, ...spare } = RS
    const c = new FakeContainer()
    c.route = fakeRunner([12, 11])
    // An older Worker negotiated v11 with a container that already speaks v12.
    expect(await make(c, state, [11, 10]).core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 11 })
    c.requests.length = 0
    // A newer Worker takes over: spares skip until /protocol runs again, and the next admission moves up to v12.
    const next = make(c, state, [12, 11, 10])
    expect(await next.core.prestart(spare, PRESTART_TOKEN)).toEqual({ skipped: 'protocol' })
    expect(c.requests).toEqual([])
    expect(await next.core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })).toEqual({ accepted: true, gen: 1, protocol: 12 })
    expect(c.requests.map(r => r.path)).toEqual(['/protocol', '/runs'])
    expect(headerOf(c.requests[1]!.init)).toBe('12')
    // Once negotiated at v12, a later restart on the same Worker asks nothing more.
    c.requests.length = 0
    const again = make(c, state, [12, 11, 10])
    expect(await again.core.admit({ ...RS, runId: 't_turnCCCCCCCCCCCCCCCCCCCC' })).toEqual({ accepted: true, gen: 1, protocol: 12 })
    expect(c.requests.map(r => r.path)).toEqual(['/runs'])
  }))

  it('a container on the new image that the old code started after the deploy moves up to v12 once the object runs the new code', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([12, 11, 10])
    // An active object keeps the old code for up to 5 minutes after a deploy: its start on the new image is kept as v11,
    // with no word of which Worker asked (that code kept none).
    expect(await make(c, state, [11, 10]).core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 11 })
    state.setProtocol(1, 11)
    c.requests.length = 0
    const next = make(c, state, [12, 11, 10])
    expect(await next.core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })).toEqual({ accepted: true, gen: 1, protocol: 12 })
    expect(c.starts).toHaveLength(1)
    expect(c.requests.map(r => r.path)).toEqual(['/protocol', '/runs'])
    expect(headerOf(c.requests[1]!.init)).toBe('12')
  }))

  it('a Worker upgraded against an older container asks /protocol once on the upgrade, then keeps the lower version across restarts', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([11, 10])
    expect(await make(c, state, [11, 10]).core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 11 })
    c.requests.length = 0
    const next = make(c, state, [12, 11, 10])
    expect(await next.core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })).toEqual({ accepted: true, gen: 1, protocol: 11 })
    expect(c.requests.map(r => r.path)).toEqual(['/protocol', '/runs'])
    // A second restart on the same v12 Worker does not re-ask /protocol.
    c.requests.length = 0
    const again = make(c, state, [12, 11, 10])
    expect(await again.core.admit({ ...RS, runId: 't_turnCCCCCCCCCCCCCCCCCCCC' })).toEqual({ accepted: true, gen: 1, protocol: 11 })
    expect(c.requests.map(r => r.path)).toEqual(['/runs'])
  }))

  // v3 (brand skills) and v4 (helpers): a start carries only the keys the runner's version knows. Brand
  // skills reach a v3 runner; the helper keys (agents, subagentModel, actions) reach only a v4 runner, all three or none.
  const skills = [{ name: 'weekly-report', description: 'Writes the weekly report.', body: 'Read the orders.' }]
  const agents = { researcher: { description: 'Finds facts.', prompt: 'Research.' }, analyst: { description: 'Works numbers.', prompt: 'Analyse.' } }
  const full: RunStart = { ...RS, brandSkills: skills, agents, subagentModel: 'claude-sonnet-5-6', actions: true }
  const sentBody = (c: FakeContainer) => JSON.parse(String(c.requests.find(r => r.path === '/runs')!.init?.body)) as Record<string, unknown>

  it('a [6, 5] runner gets the helper keys and brand skills as sent', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([6, 5])
    expect(await make(c, state, [7, 6]).core.admit(full)).toEqual({ accepted: true, gen: 1, protocol: 6 })
    const sent = sentBody(c)
    expect(sent.agents).toEqual(agents)
    expect(sent.subagentModel).toBe('claude-sonnet-5-6')
    expect(sent.actions).toBe(true)
    expect(sent.brandSkills).toEqual(skills)
  }))

  // v5: `fileCaps.maxAnswerBytes`. A v4 runner's strict `FileCaps` refuses it, so it isn't sent below v5.
  const withTotal: RunStart = { ...RS, fileCaps: { ...RS.fileCaps, maxAnswerBytes: 200 } }
  it('a [6, 5] runner (v6) still gets fileCaps.maxAnswerBytes as sent', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([6, 5])
    const { core, logs } = make(c, state, [7, 6])
    expect(await core.admit(withTotal)).toEqual({ accepted: true, gen: 1, protocol: 6 })
    expect((sentBody(c).fileCaps as Record<string, unknown>).maxAnswerBytes).toBe(200)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  it('a [7, 6] runner (behind an [8, 7] Worker: v7 is no longer spoken) gets fileCaps.maxAnswerBytes as sent', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([7, 6])
    const { core, logs } = make(c, state, [8, 7])
    expect(await core.admit(withTotal)).toEqual({ accepted: true, gen: 1, protocol: 7 })
    expect((sentBody(c).fileCaps as Record<string, unknown>).maxAnswerBytes).toBe(200)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  // A Worker that still speaks v5 (injected: this one no longer does) strips the total for a v4 runner.
  it('a [4, 3] runner behind a [5, 4] Worker gets the start without fileCaps.maxAnswerBytes (the rest of fileCaps kept), the v4 schema parses it, and the drop is logged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([4, 3])
    const { core, logs } = make(c, state, [5, 4])
    expect(await core.admit(withTotal)).toEqual({ accepted: true, gen: 1, protocol: 4 })
    const caps = sentBody(c).fileCaps as Record<string, unknown>
    expect(caps).toEqual({ maxFileBytes: 1, maxFilesPerTurn: 1, maxRestoreBytes: 1, allowedTypes: ['text/plain'] })
    // A v4 runner's `RunStart`: today's schema with the v4 `FileCaps` (strict, no `maxAnswerBytes`). The key it didn't know
    // made it refuse every start.
    const v4Caps = z.strictObject({ maxFileBytes: z.int().positive(), maxFilesPerTurn: z.int().positive(), maxRestoreBytes: z.int().nonnegative(), allowedTypes: z.array(z.string()) })
    expect(RunStartSchema.safeExtend({ fileCaps: v4Caps }).safeParse(sentBody(c)).success).toBe(true)
    expect(RunStartSchema.safeExtend({ fileCaps: v4Caps }).safeParse(JSON.parse(JSON.stringify(withTotal))).success).toBe(false)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 4, keys: ['fileCaps.maxAnswerBytes'] }])
  }))

  // v6: the skill caps. A v5 runner's strict `RunStart` refuses more than 25 skills, a body over 12,000 characters
  // or 192 KiB of skills, which would refuse every chat of a person over them, so a v5 runner gets the list cut to those.
  // Since v7 no accepted runner is below v6, so the cut is tested behind an injected [6, 5] Worker (one that still speaks v5).
  // Since v8 a v6 runner isn't accepted either: what a v6 runner gets is tested behind an injected [7, 6] Worker.
  const skillOf = (name: string, body = 'Read the orders.') => ({ name, description: `Does ${name}.`, body })
  const many = Array.from({ length: 30 }, (_, i) => skillOf(`s-${String(i).padStart(2, '0')}`))
  const manyStart: RunStart = { ...RS, brandSkills: [...many, skillOf('zz-long', 'x'.repeat(13_000))] }
  it('a [6, 5] runner gets every skill as sent, nothing logged as dropped', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([6, 5])
    const { core, logs } = make(c, state, [7, 6])
    expect(await core.admit(manyStart)).toEqual({ accepted: true, gen: 1, protocol: 6 })
    expect(sentBody(c).brandSkills).toEqual(manyStart.brandSkills)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  it('a [5, 4] runner behind a [6, 5] Worker gets 25 skills in name order, none over 12,000 characters, and the cut is logged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([5, 4])
    const { core, logs } = make(c, state, [6, 5])
    expect(await core.admit(manyStart)).toEqual({ accepted: true, gen: 1, protocol: 5 })
    expect(sentBody(c).brandSkills).toEqual(many.slice(0, 25))
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 5, keys: ['brandSkills (over v5 caps)'] }])
    // The v5 caps in a strict schema: what a v5 runner would have parsed.
    const v5Skills = z.array(z.strictObject({ name: z.string(), description: z.string(), body: z.string().max(12_000) })).max(25)
    expect(RunStartSchema.safeExtend({ brandSkills: v5Skills }).safeParse(sentBody(c)).success).toBe(true)
    expect(RunStartSchema.safeExtend({ brandSkills: v5Skills }).safeParse(JSON.parse(JSON.stringify(manyStart))).success).toBe(false)
  }))

  it('a start within the v5 caps goes to a [5, 4] runner behind a [6, 5] Worker unchanged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([5, 4])
    const { core, logs } = make(c, state, [6, 5])
    await core.admit({ ...RS, brandSkills: skills })
    expect(sentBody(c).brandSkills).toEqual(skills)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  // v7: `webFetchTyped`. A v6 runner's strict `RunStart` refuses it, so it isn't sent below v7.
  const typed: RunStart = { ...full, webFetchDomains: ['docs.example.com'], webFetchTyped: ['https://example.com/a?b=1'] }
  it('a [7, 6] runner (behind an [8, 7] Worker: v7 is no longer spoken) gets the typed links as sent', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([7, 6])
    const { core, logs } = make(c, state, [8, 7])
    expect(await core.admit(typed)).toEqual({ accepted: true, gen: 1, protocol: 7 })
    expect(sentBody(c).webFetchTyped).toEqual(['https://example.com/a?b=1'])
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  it('a [6, 5] runner gets the start without webFetchTyped (its list, helpers and brand skills kept), the v6 schema parses it, and the drop is logged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([6, 5])
    const { core, logs } = make(c, state, [7, 6])
    expect(await core.admit(typed)).toEqual({ accepted: true, gen: 1, protocol: 6 })
    const sent = sentBody(c)
    expect(sent).not.toHaveProperty('webFetchTyped')
    expect(sent.webFetchDomains).toEqual(['docs.example.com'])
    expect(sent.agents).toEqual(agents)
    expect(sent.brandSkills).toEqual(skills)
    // A v6 runner's `RunStart`: today's strict schema with no `webFetchTyped` (the key it didn't know made it refuse the start).
    const v6Start = RunStartSchema.safeExtend({ webFetchTyped: z.never().optional() })
    expect(v6Start.safeParse(sent).success).toBe(true)
    expect(v6Start.safeParse(JSON.parse(JSON.stringify(typed))).success).toBe(false)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 6, keys: ['webFetchTyped'] }])
  }))

  // v9: `titleFrom`, a new chat's first message. A v8 runner's strict `RunStart` refuses it, so it isn't sent below v9.
  const titled: RunStart = { ...RS, titleFrom: 'What sold best last week?' }
  it('a [9, 8] runner gets titleFrom as sent', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([9, 8])
    const { core, logs } = make(c, state, [10, 9])
    expect(await core.admit(titled)).toEqual({ accepted: true, gen: 1, protocol: 9 })
    expect(sentBody(c).titleFrom).toBe('What sold best last week?')
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  it('an [8, 7] runner (behind an injected [9, 8] Worker) gets the start without titleFrom, the v8 schema parses it, and the drop is logged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([8, 7])
    const { core, logs } = make(c, state, [9, 8])
    expect(await core.admit(titled)).toEqual({ accepted: true, gen: 1, protocol: 8 })
    const sent = sentBody(c)
    expect(sent).not.toHaveProperty('titleFrom')
    const v8Start = RunStartSchema.safeExtend({ titleFrom: z.never().optional() })
    expect(v8Start.safeParse(sent).success).toBe(true)
    expect(v8Start.safeParse(JSON.parse(JSON.stringify(titled))).success).toBe(false)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 8, keys: ['titleFrom'] }])
  }))

  it('a start without typed links goes to a v6 runner unchanged, and nothing is logged as dropped', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([6, 5])
    const { core, logs } = make(c, state, [7, 6])
    expect(await core.admit(full)).toEqual({ accepted: true, gen: 1, protocol: 6 })
    expect(sentBody(c)).toEqual(JSON.parse(JSON.stringify(full)))
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  // A Worker that still speaks v3 (injected: this one no longer does) strips the helper keys for a v3 runner.
  it('a [3, 2] runner behind a [4, 3] Worker gets the start without agents, subagentModel and actions (brand skills kept), and admits it', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([3, 2])
    const { core, logs } = make(c, state, [4, 3])
    expect(await core.admit(full)).toEqual({ accepted: true, gen: 1, protocol: 3 })
    const sent = sentBody(c)
    expect(Object.keys(sent).filter(k => ['agents', 'subagentModel', 'actions'].includes(k))).toEqual([])
    expect(sent.brandSkills).toEqual(skills)
    expect(sent.runId).toBe(RS.runId)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 3, keys: ['agents', 'subagentModel', 'actions'] }])
  }))

  it('`actions: false` alone is left out for a v3 runner too (strict schema), with nothing logged as dropped but it', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([3, 2])
    const { core, logs } = make(c, state, [4, 3])
    expect(await core.admit({ ...RS, actions: false })).toEqual({ accepted: true, gen: 1, protocol: 3 })
    expect(sentBody(c)).not.toHaveProperty('actions')
    expect(logs.filter(l => l.event === 'start_keys_dropped').map(l => l.keys)).toEqual([['actions']])
  }))

  it('a start without the helper keys goes to a v3 runner unchanged, and nothing is logged as dropped', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([3, 2])
    const { core, logs } = make(c, state, [4, 3])
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 3 })
    expect(sentBody(c)).toEqual(JSON.parse(JSON.stringify(RS)))
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([])
  }))

  // `noFiles` comes only from NO_FILES_VERSION: a runner below it is never sent it, and its strict `RunStart` would refuse it.
  it('a [10, 9] runner gets the start without noFiles, a schema without it parses it, and the drop is logged', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core, logs } = make(c, state)
    const none: RunStart = { ...RS, noFiles: true }
    expect(await core.admit(none)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    const sent = sentBody(c)
    expect(sent).not.toHaveProperty('noFiles')
    const v10Start = RunStartSchema.safeExtend({ noFiles: z.never().optional() })
    expect(v10Start.safeParse(sent).success).toBe(true)
    expect(v10Start.safeParse(JSON.parse(JSON.stringify(none))).success).toBe(false)
    expect(logs.filter(l => l.event === 'start_keys_dropped')).toEqual([{ event: 'start_keys_dropped', turnId: RS.runId, protocol: 10, keys: ['noFiles'] }])
  }))

  it('a 426 from the runner is `protocol`', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => json(426, { error: 'unsupported protocol version', version: 10 }))
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual({ protocol: 'none', gen: 1 })
  }))
})

describe('container start', () => {
  it('registers the intercepts in order with props { runner, containerGen } only, then starts with no Internet', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state, undefined, 'runner-3')
    await core.admit(RS)
    expect(c.log).toEqual(['intercept', 'intercept', 'intercept', 'start', 'timeout', 'monitor'])
    expect(c.intercepts.map(i => [i.method, i.addr, i.binding.kind])).toEqual([
      ['http', 'egress.internal', 'egress'],
      ['https', '*', 'web'],
      ['all-http', null, 'deny'],
    ])
    for (const i of c.intercepts) {
      expect(Object.keys(i.binding.props).sort()).toEqual(['containerGen', 'runner'])
      expect(i.binding.props).toEqual({ runner: 'runner-3', containerGen: 1 })
    }
    // The speed switches the runner reads, each on (`1`), beside the container's own addresses.
    expect(c.starts).toEqual([{
      enableInternet: false,
      env: {
        EGRESS_URL: 'http://egress.internal', PORT: '8080', PROXY_PORT: '8081',
        INHOUSE_STREAM_LIVE: '1', INHOUSE_AUDIT_BACKGROUND: '1', INHOUSE_SESSION_KEEP: '1', INHOUSE_SESSION_PRESTART: '1', INHOUSE_STORE_DELTA_CHECK: '1',
      },
    }])
    expect(c.timeouts).toEqual([600_000])
  }))

  it('a second admission on the running container starts nothing and registers nothing', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state)
    await core.admit(RS)
    await core.admit({ ...RS, runId: 't_turnBBBBBBBBBBBBBBBBBBBB' })
    expect(c.log).toEqual(['intercept', 'intercept', 'intercept', 'start', 'timeout', 'monitor'])
    expect(c.requests.filter(r => r.path === '/protocol')).toHaveLength(1)
  }))

  it('a new container after an exit is a new generation: intercepts again with the new gen, protocol renegotiated', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.admit(RS)
    c.exit(137)
    await settle()
    expect(await m.core.admit(RS)).toEqual({ accepted: true, gen: 2, protocol: 10 })
    expect(c.intercepts.slice(3).map(i => i.binding.props.containerGen)).toEqual([2, 2, 2])
    expect(c.requests.filter(r => r.path === '/protocol')).toHaveLength(2)
    expect(m.exits).toEqual([['runner-0', 1, 1]])
  }))

  it('a container that stops before answering /protocol is a placement error', t(async state => {
    const c = new FakeContainer()
    c.route = path => {
      if (path === '/protocol') c.running = false
      throw new TypeError('connection refused')
    }
    const { core } = make(c, state)
    const r = await core.admit(RS)
    expect('placementError' in r).toBe(true)
    expect(c.requests.map(x => x.path)).not.toContain('/runs')
  }))
})

describe('boot deadline', () => {
  it('one deadline bounds the whole start: when it passes, no more /protocol tries and a placement error', t(async state => {
    const c = new FakeContainer()
    // /protocol never answers: each call hangs until its signal aborts.
    c.route = (_p, init) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason)))
    const m = make(c, state)
    const pending = m.core.admit(RS)
    await settle()
    // The first signal handed out is the boot deadline; the second the first try's own 10 s.
    m.aborts[0].abort(new DOMException('timed out', 'TimeoutError'))
    const r = await pending
    expect(r).toEqual({ placementError: expect.stringContaining('within 150000 ms'), booting: true })
    expect(c.requests.map(x => x.path)).toEqual(['/protocol'])
  }))
})

describe('a slow cold start (failure 8)', () => {
  it('a whole admission (the boot deadline, then the 15 s admit) fits in the starting turn\'s deadline', () => {
    expect(BOOT_TIMEOUT_MS + ADMIT_TIMEOUT_MS).toBeLessThan(STARTING_DEADLINE_MS)
  })

  it('/protocol first answering 90 s into the start: admitted on that container, no second start', t(async state => {
    const c = new FakeContainer()
    // A clock the deps' timeouts and waits share: each signal aborts once the clock passes its own deadline.
    let clock = 0
    const timers: { at: number; c: AbortController }[] = []
    const routes = fakeRunner([10, 9])
    c.route = (path, init) => {
      if (path === '/protocol' && clock < 90_000) throw new TypeError('connection refused')
      return routes(path, init)
    }
    const core = new RunnerCore<Binding>({
      name: 'runner-0', container: c, state,
      alarm: { get: async () => null, set: async () => {} }, draining: async () => false,
      bindings: { egress: props => ({ kind: 'egress', props }), web: props => ({ kind: 'web', props }), deny: props => ({ kind: 'deny', props }) },
      exited: async () => {},
      up: async () => {},
      timeout: ms => { const a = new AbortController(); timers.push({ at: clock + ms, c: a }); return a.signal },
      wait: async ms => {
        clock += ms
        for (const x of timers) if (x.at <= clock && !x.c.signal.aborted) x.c.abort(new DOMException('timed out', 'TimeoutError'))
      },
      log: () => {},
    })
    expect(await core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    expect(clock).toBeGreaterThanOrEqual(90_000)
    expect(c.starts.length).toBe(1)
  }))

  it('a deadline that passes on a stopped container says it is not booting', t(async state => {
    const c = new FakeContainer()
    c.route = path => {
      if (path === '/protocol') c.running = false
      throw new TypeError('connection refused')
    }
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual({ placementError: 'the container stopped before it answered /protocol', booting: false })
  }))
})

describe('an exit says whether its container came up (failure 9)', () => {
  it('a container that stops before answering /protocol: reported as never up', t(async state => {
    const c = new FakeContainer()
    c.route = () => { c.exit(1); throw new TypeError('connection refused') }
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ placementError: 'the container stopped before it answered /protocol', booting: false })
    await settle()
    expect(m.ups).toEqual([[1, false]])
  }))

  // The platform's monitor() rejects with a plain Error whose message carries the code (cloudflare/containers'
  // getExitCodeFromError reads the same two shapes): https://github.com/cloudflare/containers/blob/main/src/lib/container.ts
  it.each([
    ['an unexpected exit', () => new Error('Container exited with unexpected exit code: 3'), 'exit code 3'],
    ['a runtime signal', () => new Error('Runtime signalled the container to exit: 15'), 'signalled 15'],
    ['any other platform text', () => new Error('CANARY-chat-text broke: 9'), 'Error'],
    ['an exit shape whose code is not digits', () => new Error('Container exited with unexpected exit code: CANARY-chat-text'), 'Error'],
  ])("container_exited on %s logs the platform's code only (P8a P-auth)", (_what, error, how) => t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    c.monitors.splice(0).forEach(x => x.reject(error()))
    await settle()
    expect(m.logs.filter(l => l.event === 'container_exited')).toEqual([{ event: 'container_exited', gen: 1, cameUp: true, how }])
    expect(JSON.stringify(m.logs)).not.toContain('CANARY')
  })())

  it('container_exited on a clean exit logs exit 0', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ accepted: true, gen: 1, protocol: 10 })
    c.monitors.splice(0).forEach(x => x.resolve())
    await settle()
    expect(m.logs.filter(l => l.event === 'container_exited')).toEqual([{ event: 'container_exited', gen: 1, cameUp: true, how: 'exit 0' }])
  }))

  it("reasonOf passes our own literal reasons through unchanged, and nothing else's text", () => {
    expect(reasonOf('exited while the object was away')).toBe('exited while the object was away')
    expect(reasonOf('replaced at warm-up')).toBe('replaced at warm-up')
    expect(reasonOf(new TypeError('CANARY-chat-text'))).toBe('TypeError')
  })

  it("a warm-up whose container stops keeps our own reason as the detail, not the platform's", t(async state => {
    const c = new FakeContainer()
    c.route = () => { c.exit(1); throw new TypeError('connection refused: CANARY-chat-text') }
    const { core } = make(c, state)
    expect(await core.warm(null)).toEqual({ ok: false, why: 'start', detail: 'the container stopped before it answered /protocol' })
  }))

  it('a container that answered, refused the run (typed 503) and then died: reported as up', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => json(503, { error: 'the runner is stopping' }))
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ unavailable: 'the runner is stopping', gen: 1 })
    c.exit(1)
    await settle()
    expect(m.ups).toEqual([[1, true]])
  }))

  it('a container that answered /protocol with no shared version (stored null) and then exited: reported as up', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([2])
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ protocol: 'none', gen: 1 })
    expect(state.protocol(1)).toBeNull()
    c.exit(1)
    await settle()
    expect(m.ups).toEqual([[1, true]])
  }))

  it('a container that dies while its admission is in flight (after /protocol): reported as up', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([9, 8], (_p, init) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason))))
    const m = make(c, state, [10, 9])
    const pending = m.core.admit(RS)
    await settle()
    expect(c.requests.map(x => x.path)).toEqual(['/protocol', '/runs'])
    c.exit(1)
    await settle()
    expect(m.ups).toEqual([[1, true]])
    m.aborts.at(-1)!.abort(new DOMException('timed out', 'TimeoutError'))
    expect(await pending).toEqual({ ambiguous: true, gen: 1 })
  }))
})

describe('liveness', () => {
  it('a touch every 30 s re-arms the timeout each time and starts nothing', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const { core } = make(c, state)
    await core.admit(RS)
    // The core reads no clock: each push is one touch.
    await core.touch()
    await core.touch()
    expect(c.timeouts).toEqual([600_000, 600_000, 600_000])
    expect(c.starts).toHaveLength(1)
    expect(c.log.filter(x => x === 'monitor')).toHaveLength(1)
  }))

  it('a touch with no container does nothing', t(async state => {
    const c = new FakeContainer()
    const { core } = make(c, state)
    await core.touch()
    expect(c.log).toEqual([])
  }))

  it('an object restart with the container running: monitor() called again on touch, intercepts not duplicated', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
        await make(c, state).core.admit(RS)
    // The object restarts: a new core over the same storage, the container still running.
    const after = make(c, state)
    await after.core.touch()
    expect(c.log).toEqual(['intercept', 'intercept', 'intercept', 'start', 'timeout', 'monitor', 'timeout', 'monitor'])
    expect(c.intercepts).toHaveLength(3)
    // The negotiated version survived the restart: no new /protocol before the next run.
    expect(await after.core.admit({ ...RS, runId: 't_turnCCCCCCCCCCCCCCCCCCCC' })).toEqual({ accepted: true, gen: 1, protocol: 10 })
    expect(c.requests.filter(r => r.path === '/protocol')).toHaveLength(1)
  }))

  it('an object restart: the first admission (no touch before it) re-arms the timeout and the monitor', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    await make(c, state).core.admit(RS)
    const after = make(c, state)
    expect(await after.core.admit({ ...RS, runId: 't_turnDDDDDDDDDDDDDDDDDDDD' })).toEqual({ accepted: true, gen: 1, protocol: 10 })
    expect(c.timeouts).toEqual([600_000, 600_000])
    expect(c.log.filter(x => x === 'monitor')).toHaveLength(2)
    expect(c.starts).toHaveLength(1)
  }))

  it('a container that exited while the object was away is reported before the next one starts', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    await make(c, state).core.admit(RS)
    // The object is evicted; its monitor is gone with it, and the container then stops unseen.
    c.monitors.splice(0)
    c.running = false
    const after = make(c, state)
    expect(await after.core.admit(RS)).toEqual({ accepted: true, gen: 2, protocol: 10 })
    // Reported while only the first container had started: before the new one.
    expect(after.exits).toEqual([['runner-0', 1, 1]])
    expect(c.starts).toHaveLength(2)
  }))

  it('two settlements of one generation report the exit once', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
        const first = make(c, state)
    await first.core.admit(RS)
    const second = make(c, state)
    await second.core.touch()
    expect(c.monitors).toHaveLength(2)
    c.exit(1)
    await settle()
    expect([...first.exits, ...second.exits]).toEqual([['runner-0', 1, 1]])
  }))
})

describe('admission answers', () => {
  it('no answer in 15 s: the fetch is aborted and the answer is ambiguous, never a refusal', t(async state => {
    const c = new FakeContainer()
    let seen: AbortSignal | undefined
    c.route = fakeRunner([10, 9], (_p, init) => new Promise<Response>((_res, rej) => {
      seen = init!.signal!
      seen.addEventListener('abort', () => rej(seen!.reason))
    }))
    const m = make(c, state)
    const pending = m.core.admit(RS)
    await settle()
    expect(seen).toBeDefined()
    // The admission's own timeout fires (the last signal handed out is the /runs one).
    m.aborts.at(-1)!.abort(new DOMException('timed out', 'TimeoutError'))
    expect(await pending).toEqual({ ambiguous: true, gen: 1 })
    expect(seen!.aborted).toBe(true)
  }))

  it.each([
    [503, { error: 'session_pool_exhausted' }, { refused: 'session_pool_exhausted', gen: 1 }],
    [503, { error: 'session_folder_parked' }, { refused: 'session_folder_parked', gen: 1 }],
    [409, { error: 'chat_live' }, { refused: 'chat_live', gen: 1 }],
    [409, { error: 'run_live' }, { refused: 'run_live', gen: 1 }],
  ])('%i %j is a definite refusal', t(async (state, status: number, body: unknown, want: unknown) => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => json(status, body))
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual(want)
  }))

  it.each([
    [400, { error: 'bad body' }, { rejected: 400, gen: 1 }],
    [413, { error: 'body too large' }, { rejected: 413, gen: 1 }],
    [503, { error: 'the runner is stopping' }, { unavailable: 'the runner is stopping', gen: 1 }],
    [500, { error: 'could not set up the session user' }, { unavailable: 'could not set up the session user', gen: 1 }],
  ])('a typed %i %j is definite: %j', t(async (state, status: number, body: unknown, want: unknown) => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => json(status, body))
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual(want)
  }))

  it('a typed 400 rejection logs its status, error text and protocol versions, capped at 300 characters', t(async state => {
    const c = new FakeContainer()
    const text = `✖ Invalid input: expected string, received number\n  → at runToken\n${'x'.repeat(400)}`
    c.route = fakeRunner([11, 10], () => json(400, { error: text }))
    const m = make(c, state)
    expect(await m.core.admit(RS)).toEqual({ rejected: 400, gen: 1 })
    expect(m.logs.filter(l => l.event === 'admit_rejected')).toEqual([
      { event: 'admit_rejected', turnId: RS.runId, status: 400, error: text.slice(0, 300), protocol: 11, accepted: [11, 10] },
    ])
  }))

  it.each([
    [500, 'oops'],
    [502, '<html>bad gateway</html>'],
    [504, ''],
    [503, 'Service Unavailable'],
    [200, JSON.stringify({ accepted: true })],
    [404, 'not found'],
  ])('%i %s is untyped: ambiguous (the runner may have admitted)', t(async (state, status: number, body: string) => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => new Response(body, { status }))
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual({ ambiguous: true, gen: 1 })
  }))

  it('a bare 409 (no readable body) is the chat being live: chat_live', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], () => new Response('conflict', { status: 409 }))
    const { core } = make(c, state)
    expect(await core.admit(RS)).toEqual({ refused: 'chat_live', gen: 1 })
  }))
})

describe('status', () => {
  it.each([
    [{ state: 'admitted', lastSeq: null, ackedSeq: null }, 'live'],
    [{ state: 'running', lastSeq: 4, ackedSeq: 3 }, 'live'],
    [{ state: 'released', lastSeq: 10, ackedSeq: 10 }, 'ended'],
    [{ state: 'unknown', lastSeq: null, ackedSeq: null }, 'unknown'],
  ])('%j → %s', t(async (state, body: unknown, want: string) => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], path => (path === '/runs/t_1' ? json(200, body) : json(202, { accepted: true })))
    const { core } = make(c, state)
    await core.admit(RS)
    expect(await core.status('t_1')).toEqual({ state: want, containerGone: false })
  }))

  it('a call that fails because the container just stopped is unreachable and gone', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], path => {
      if (path === '/runs/t_1') {
        c.running = false
        throw new TypeError('connection reset')
      }
      return json(202, { accepted: true })
    })
    const { core } = make(c, state)
    await core.admit(RS)
    expect(await core.status('t_1')).toEqual({ state: 'unreachable', containerGone: true })
  }))

  it('a failed call is unreachable with the container still there; no container is unreachable and gone', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9], path => {
      if (path === '/runs/t_1') throw new TypeError('network')
      return json(202, { accepted: true })
    })
    const { core } = make(c, state)
    await core.admit(RS)
    expect(await core.status('t_1')).toEqual({ state: 'unreachable', containerGone: false })
    c.exit(137)
    expect(await core.status('t_1')).toEqual({ state: 'unreachable', containerGone: true })
    expect(c.starts).toHaveLength(1)
  }))
})

describe('warm', () => {
  it('needs /protocol afresh and /health ok', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([9, 8])
    const { core } = make(c, state, [10, 9])
    expect(await core.warm()).toEqual({ ok: true, gen: 1, protocol: 9 })
    expect(c.requests.map(r => r.path)).toEqual(['/protocol', '/protocol', '/health'])
  }))

  it('a container no newer than the drain\'s, running nothing: replaced by a new generation, its exit reported once', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.admit(RS)
    expect(await m.core.warm(1)).toEqual({ ok: true, gen: 2, protocol: 10 })
    expect(c.destroys).toBe(1)
    expect(c.starts).toHaveLength(2)
    await settle()
    expect(m.exits).toEqual([['runner-0', 1, 1]])
  }))

  it('a container no newer than the drain\'s still running turns: busy, nothing destroyed', t(async state => {
    const c = new FakeContainer()
    const base = fakeRunner([10, 9])
    c.route = (path, init) => (path === '/health' ? json(200, { ok: true, protocol: 6, live: 1, memory: { totalBytes: null, availableBytes: null, rssBytes: 1, heapUsedBytes: 1 } }) : base(path, init))
    const m = make(c, state)
    await m.core.admit(RS)
    expect(await m.core.warm(1)).toMatchObject({ ok: false, why: 'busy' })
    expect(c.destroys).toBe(0)
  }))

  it('a container newer than the drain\'s is kept', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.admit(RS)
    expect(await m.core.warm(0)).toEqual({ ok: true, gen: 1, protocol: 10 })
    expect(c.destroys).toBe(0)
  }))

  it('a failing /health refuses', t(async state => {
    const c = new FakeContainer()
    const base = fakeRunner([10, 9])
    c.route = (path, init) => (path === '/health' ? json(503, { error: 'not ready' }) : base(path, init))
    const { core } = make(c, state)
    expect(await core.warm()).toMatchObject({ ok: false, why: 'health' })
  }))
})

// Kept warm (`RUNNER_KEEP_WARM`). Ways it can fail, written down first:
//  a. the alarm or app open calls `warm()` (it asks /protocol again and doesn't re-arm the limit) or starts a second
//     container, instead of re-arming the limit of the one that runs;
//  b. a drain on still starts or re-arms the container, or ends the alarm's loop;
//  c. a failed start throws out of the alarm (the platform retries it) or leaves no next alarm;
//  d. `off`, `on-open` or a runner but the first keeps an alarm, or `off` starts a container;
//  e. the pool isn't told the container is up (so it still reads as asleep and nothing starts ahead on it), is told only
//     once so a lost report is never made good, or is told of one still starting, sharing no version, or under a drain;
//  f. a container that answers nothing, or shares no version, is kept alive for good (the alarm itself is activity, so its
//     limit never comes), or its end goes unreported;
//  g. a start that is only slow, one another caller began, or a container with turns still on it is ended for it.
describe('kept warm', () => {
  const FIVE_MIN = 5 * 60_000
  const askedPaths = (c: FakeContainer) => c.requests.map(r => r.path)
  /** A server that never answers: the ask goes to its deadline. */
  const silent = (m: Made) => () => {
    for (const a of m.aborts) a.abort()
    throw new Error('no answer')
  }

  it('app open on always starts the first runner and arms the 5-minute alarm; the next one only re-arms the limit', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.keepWarm('always')
    expect(c.starts).toHaveLength(1)
    expect(m.alarm).toEqual({ at: NOW + FIVE_MIN, sets: 1 })
    const before = c.requests.length
    await m.core.keepWarm('always')
    expect(c.starts).toHaveLength(1)
    expect(c.timeouts).toEqual([600_000, 600_000])
    expect(c.requests.slice(before)).toEqual([])
    expect(m.alarm.sets).toBe(1)
  }))

  it('the alarm re-arms itself, keeps a running container with no /protocol or /health, and starts a new one after an exit', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.admit(RS)
    const before = c.requests.length
    await m.core.alarm('always')
    expect(m.alarm).toEqual({ at: NOW + FIVE_MIN, sets: 1 })
    expect(c.timeouts).toEqual([600_000, 600_000])
    expect(c.requests.slice(before)).toEqual([])
    c.exit(1)
    await settle()
    m.alarm.at = null
    await m.core.alarm('always')
    expect(c.starts).toHaveLength(2)
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
  }))

  it('a kept-warm container stopped from outside is started again by an alarm 10 s later, not up to 5 minutes later', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.keepWarm('always')
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
    // A rollout's stop, as the platform reports it: a rejection that carries no exit code.
    c.running = false
    c.monitors.splice(0).forEach(x => x.reject(new Error('the container was stopped')))
    await settle()
    expect(m.alarm.at).toBe(NOW + 10_000)
    expect(m.logs.filter(l => l.event === 'rewarm_soon')).toEqual([{ event: 'rewarm_soon', gen: 1 }])
    m.alarm.at = null
    await m.core.alarm('always')
    expect(c.starts).toHaveLength(2)
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
  }))

  // house's release of 2026-12-31, as its logs have it: warm-up replaced the old container and started a new one, the
  // 5-minute alarm found it running 16 s later, and 22 s after that the rollout stopped it. That object was still on the Worker version from before the release, so
  // nothing came back until a send 102 s later. On this code the same sequence moves the alarm.
  it("a release's sequence: replaced at warm-up, found running by the alarm, then stopped by the rollout", t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const before = make(c, state)
    await before.core.keepWarm('always')
    // A new object over the same storage (its watch of the old container is gone); warm-up replaces that container.
    c.monitors.splice(0)
    const m = make(c, state)
    m.alarm.at = NOW + 18_000
    expect(await m.core.warm(1)).toMatchObject({ ok: true, gen: 2 })
    await settle()
    expect(m.logs.filter(l => String(l.event).startsWith('rewarm'))).toEqual([{ event: 'rewarm_skipped', gen: 1, why: 'own_end' }])
    m.clock.now = NOW + 18_000
    m.alarm.at = null
    await m.core.alarm('always')
    expect(m.alarm.at).toBe(NOW + 18_000 + FIVE_MIN)
    m.clock.now = NOW + 40_000
    c.running = false
    c.monitors.splice(0).forEach(x => x.reject(new Error('the container was stopped')))
    await settle()
    expect(m.logs.filter(l => l.event === 'container_exited').at(-1)).toEqual({ event: 'container_exited', gen: 2, cameUp: true, how: 'Error' })
    expect(m.logs.filter(l => l.event === 'rewarm_soon')).toEqual([{ event: 'rewarm_soon', gen: 2 }])
    expect(m.alarm.at).toBe(NOW + 50_000)
    m.clock.now = NOW + 50_000
    m.alarm.at = null
    await m.core.alarm('always')
    expect(c.starts).toHaveLength(3)
  }))

  it('a stop the object missed is logged as away, not as an end of its own', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    await make(c, state).core.keepWarm('always')
    // The object is reset (new code after a deploy); its monitor is gone with it, and the rollout then stops the container.
    c.monitors.splice(0)
    c.running = false
    const m = make(c, state)
    await m.core.alarm('always')
    expect(m.logs.filter(l => l.event === 'container_exited')).toEqual([{ event: 'container_exited', gen: 1, cameUp: true, how: 'exited while the object was away' }])
    expect(m.logs.filter(l => String(l.event).startsWith('rewarm'))).toEqual([{ event: 'rewarm_skipped', gen: 1, why: 'away' }])
    expect(c.starts).toHaveLength(2)
  }))

  it.each<[string, (c: FakeContainer, m: Made) => void | Promise<void>, string | undefined, string | null]>([
    ['a clean exit (its idle limit)', c => c.exit(0), undefined, 'clean_exit'],
    ['an exit with no alarm pending (the setting is not always)', (c, m) => { m.alarm.at = null; c.exit(1) }, undefined, 'no_alarm'],
    ['an alarm already due sooner', (c, m) => { m.alarm.at = NOW + 5_000; c.exit(1) }, undefined, 'alarm_due'],
    ['any runner but the first', c => c.exit(1), 'runner-1', null],
  ])('%s moves no alarm', (_what, end, name, why) => t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state, undefined, name)
    await m.core.admit(RS)
    m.alarm.at ??= NOW + FIVE_MIN
    await end(c, m)
    const at = m.alarm.at
    await settle()
    expect(m.alarm.at).toBe(at)
    expect(m.alarm.sets).toBe(0)
    expect(m.logs.filter(l => l.event === 'rewarm_skipped')).toEqual(why === null ? [] : [{ event: 'rewarm_skipped', gen: 1, why }])
  })())

  it('a container that never came up moves no alarm, and one stopped again and again moves it 3 times, then waits for the 5-minute one', t(async state => {
    const c = new FakeContainer()
    c.route = () => { c.exit(1); throw new TypeError('connection refused') }
    const m = make(c, state)
    m.alarm.at = NOW + FIVE_MIN
    await m.core.admit(RS)
    await settle()
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
    expect(m.logs.filter(l => l.event === 'rewarm_skipped')).toEqual([{ event: 'rewarm_skipped', gen: 1, why: 'never_up' }])
    c.route = fakeRunner([10, 9])
    const stopped = async (on: Made) => {
      await on.core.admit(RS)
      on.alarm.at = on.clock.now + FIVE_MIN
      c.exit(1)
      await settle()
      return on.alarm.at - on.clock.now
    }
    for (const wait of [10_000, 10_000, 10_000, FIVE_MIN]) expect(await stopped(m)).toBe(wait)
    expect(m.logs.filter(l => l.event === 'rewarm_skipped').at(-1)).toEqual({ event: 'rewarm_skipped', gen: 5, why: 'cap' })
    // The count is the object's stored state: one built again over it (a restart) is still at the cap.
    const again = make(c, state)
    expect(await stopped(again)).toBe(FIVE_MIN)
    // Ten minutes after the first early alarm, the three are old and one more is allowed.
    again.clock.now = NOW + 10 * 60_000 - 1
    expect(await stopped(again)).toBe(FIVE_MIN)
    again.clock.now = NOW + 10 * 60_000
    expect(await stopped(again)).toBe(10_000)
  }))

  it("the Runner's own ends are no outside stop: a container replaced at warm-up, or ended because no turn can use it, moves no alarm", t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.keepWarm('always')
    expect(m.alarm).toEqual({ at: NOW + FIVE_MIN, sets: 1 })
    expect(await m.core.warm(1)).toMatchObject({ ok: true, gen: 2 })
    await settle()
    expect(c.destroys).toBe(1)
    expect(m.alarm).toEqual({ at: NOW + FIVE_MIN, sets: 1 })
    // One this Worker shares no version with, with no turn left on it: the alarm ends it.
    c.route = fakeRunner([3, 2])
    c.exit(1)
    await settle()
    m.alarm.at = null
    await m.core.alarm('always')
    await m.core.alarm('always')
    await settle()
    expect(m.logs.filter(l => l.event === 'container_ended')).toHaveLength(1)
    expect(m.logs.filter(l => l.event === 'rewarm_soon')).toEqual([{ event: 'rewarm_soon', gen: 2 }])
    expect(m.logs.filter(l => l.event === 'rewarm_skipped')).toEqual([{ event: 'rewarm_skipped', gen: 1, why: 'own_end' }, { event: 'rewarm_skipped', gen: 3, why: 'own_end' }])
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
  }))

  it('tells the pool the container is up: after a start, and again each time it is found running, also under its new generation', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.keepWarm('always')
    await m.core.alarm('always')
    expect(m.upReports).toEqual([['runner-0', 1, 10], ['runner-0', 1, 10]])
    c.exit(1)
    await settle()
    await m.core.alarm('always')
    expect(m.upReports.at(-1)).toEqual(['runner-0', 2, 10])
    m.drain.on = true
    await m.core.alarm('always')
    expect(m.upReports).toHaveLength(3)
  }))

  it('says nothing of a container that shares no version, and never asks it again', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([3, 2])
    const m = make(c, state)
    await m.core.keepWarm('always')
    await m.core.keepWarm('always')
    expect(c.starts).toHaveLength(1)
    expect(askedPaths(c).filter(p => p === '/protocol')).toHaveLength(1)
    expect(m.upReports).toEqual([])
  }))

  it('a container left running with its version never learned is asked by the next alarm, and the pool is told; a failed ask is logged and tried again', t(async state => {
    const c = new FakeContainer()
    const m = make(c, state)
    c.route = silent(m)
    // A slow start: past its own deadline, still running, nothing stored.
    await m.core.alarm('always')
    expect(m.logs.map(l => l.event)).toEqual(['container_started', 'keep_warm_failed'])
    expect(m.upReports).toEqual([])
    c.route = fakeRunner([10, 9])
    await m.core.alarm('always')
    expect(m.upReports).toEqual([['runner-0', 1, 10]])
    expect([c.starts.length, c.destroys]).toEqual([1, 0])
  }))

  it('a container that never answers is not re-armed: the alarm after its start ends it and says so, and the next one starts a new one, as long as it takes', t(async state => {
    const c = new FakeContainer()
    const m = make(c, state)
    c.route = silent(m)
    for (let i = 1; i <= 3; i++) {
      m.alarm.at = null
      await m.core.alarm('always')
      await settle()
      // Started by the odd ones, ended by the even ones; the loop goes on through both.
      expect([c.starts.length, c.destroys, c.running]).toEqual([Math.ceil(i / 2), Math.floor(i / 2), i % 2 === 1])
      expect(m.alarm.at).toBe(NOW + FIVE_MIN)
    }
    // Each start's own arming, and nothing since.
    expect(c.timeouts).toEqual([600_000, 600_000])
    // Never up, so the ended one is a failed start to the pool, told once.
    expect(m.ups).toEqual([[1, false]])
    expect(m.logs).toContainEqual({ event: 'container_ended', gen: 1, why: 'never answered /protocol' })
    c.route = fakeRunner([10, 9])
    await m.core.alarm('always')
    expect(m.upReports).toEqual([['runner-0', 2, 10]])
  }))

  it('a container that shares no version is ended by the next alarm once no turn is left on it, never before, and is not re-armed', t(async state => {
    const c = new FakeContainer()
    let live = 2
    const other = fakeRunner([3, 2])
    // Another version's `/health` may say fields this Worker doesn't know.
    c.route = (path, init) => (path === '/health' ? json(200, { ok: true, protocol: 3, live, later: 'field' }) : other(path, init))
    await make(c, state).core.keepWarm('always')
    // A new object finds it, its mismatch already stored and nothing watched (a pending `monitor()` ends with its object).
    c.monitors.length = 0
    const m = make(c, state)
    await m.core.alarm('always')
    await m.core.alarm('always')
    expect([c.destroys, c.running]).toEqual([0, true])
    live = 0
    await m.core.alarm('always')
    expect([c.destroys, c.running]).toEqual([1, false])
    expect(m.exits).toEqual([['runner-0', 1, 1]])
    expect(c.timeouts).toEqual([600_000])
    c.route = fakeRunner([10, 9])
    await m.core.alarm('always')
    expect(c.starts).toHaveLength(2)
    expect(m.upReports).toEqual([['runner-0', 2, 10]])
  }))

  it("a mismatched container whose turns can't be read is left alone, and the failure is logged", t(async state => {
    const c = new FakeContainer()
    const other = fakeRunner([3, 2])
    c.route = (path, init) => (path === '/health' ? json(503, { error: 'not ready' }) : other(path, init))
    const m = make(c, state)
    await m.core.alarm('always')
    await m.core.alarm('always')
    expect(c.destroys).toBe(0)
    expect(m.logs.at(-1)).toMatchObject({ event: 'keep_warm_failed' })
  }))

  it("an alarm that comes during a send's start does not end the container when that start's deadline passes: it asks once more", t(async state => {
    const c = new FakeContainer()
    const m = make(c, state)
    let fail!: () => void
    const waiting = new Promise<void>(r => (fail = r))
    const up = fakeRunner([10, 9])
    let first = true
    c.route = async (path, init) => {
      if (!first) return up(path, init)
      await waiting
      first = false
      return silent(m)()
    }
    const sent = m.core.admit(RS)
    await settle()
    const alarm = m.core.alarm('always')
    await settle()
    fail()
    expect(await sent).toMatchObject({ booting: true })
    await alarm
    expect([c.starts.length, c.destroys]).toEqual([1, 0])
    expect(m.upReports).toEqual([['runner-0', 1, 10]])
  }))

  it('two callers that find the same dead container end it once, and never the one started after it', t(async state => {
    const c = new FakeContainer()
    const m = make(c, state)
    c.route = silent(m)
    await m.core.alarm('always')
    await Promise.allSettled([m.core.keepWarm('always'), m.core.alarm('always')])
    await settle()
    expect(m.exits).toEqual([['runner-0', 1, 1]])
    c.route = fakeRunner([10, 9])
    await m.core.alarm('always')
    expect([c.starts.length, c.destroys, c.running]).toEqual([2, 1, true])
  }))

  it("a late /health answer from a mismatched container never ends the one started after it", t(async state => {
    const c = new FakeContainer()
    const idle = () => json(200, { ok: true, protocol: 3, live: 0 })
    const other = fakeRunner([3, 2])
    let answerLate!: (r: Response) => void
    const late = new Promise<Response>(r => (answerLate = r))
    let asks = 0
    c.route = (path, init) => (path !== '/health' ? other(path, init) : ++asks === 1 ? late : idle())
    const m = make(c, state)
    await m.core.keepWarm('always')
    const slow = m.core.keepWarm('always')
    await settle()
    await m.core.alarm('always')
    expect(c.destroys).toBe(1)
    c.route = fakeRunner([10, 9])
    await m.core.alarm('always')
    answerLate(idle())
    await slow
    expect([c.starts.length, c.destroys, c.running]).toEqual([2, 1, true])
  }))

  it('a healthy container is re-armed by every alarm and never ended', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    for (let i = 0; i < 2; i++) await m.core.alarm('always')
    expect(c.timeouts).toEqual([600_000, 600_000])
    expect([c.starts.length, c.destroys]).toEqual([1, 0])
  }))

  it('an alarm during a start shares it: the version is asked once, and both tell the pool', t(async state => {
    const c = new FakeContainer()
    let answer!: () => void
    const ready = new Promise<void>(r => (answer = r))
    const up = fakeRunner([10, 9])
    c.route = async (path, init) => { await ready; return up(path, init) }
    const m = make(c, state)
    const both = [m.core.keepWarm('always'), settle().then(() => m.core.alarm('always'))]
    await settle()
    await settle()
    answer()
    await Promise.all(both)
    expect(c.starts).toHaveLength(1)
    expect(c.requests.filter(r => r.path === '/protocol')).toHaveLength(1)
    expect(m.upReports).toEqual([['runner-0', 1, 10], ['runner-0', 1, 10]])
  }))

  it('a drain on: the alarm starts nothing and re-arms nothing in the container, but the loop goes on', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    m.drain.on = true
    await m.core.alarm('always')
    await m.core.keepWarm('always')
    expect(c.log).toEqual([])
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
    m.drain.on = false
    await m.core.alarm('always')
    expect(c.starts).toHaveLength(1)
  }))

  it('a start that fails is logged by the alarm, never thrown, and the next alarm is already set', t(async state => {
    const c = new FakeContainer()
    const m = make(c, state)
    c.start = () => { throw new Error('no capacity') }
    await expect(m.core.alarm('always')).resolves.toBeUndefined()
    expect(m.logs).toEqual([{ event: 'keep_warm_failed', error: 'Error' }])
    expect(m.alarm.at).toBe(NOW + FIVE_MIN)
    // App open's own call lets the failure through to the caller (which logs it).
    await expect(m.core.keepWarm('on-open')).rejects.toThrow('no capacity')
  }))

  it('off does nothing; on-open starts on open but keeps no alarm and ends a pending loop; another runner does nothing', t(async state => {
    const c = new FakeContainer()
    c.route = fakeRunner([10, 9])
    const m = make(c, state)
    await m.core.keepWarm('off')
    await m.core.alarm('off')
    await m.core.alarm('on-open')
    expect(c.log).toEqual([])
    expect(m.alarm.sets).toBe(0)
    await m.core.keepWarm('on-open')
    expect(c.starts).toHaveLength(1)
    expect(m.alarm.sets).toBe(0)

    const other = new FakeContainer()
    other.route = fakeRunner([10, 9])
    const o = make(other, state, undefined, 'runner-1')
    await o.core.keepWarm('always')
    await o.core.alarm('always')
    expect(other.log).toEqual([])
    expect(o.alarm.sets).toBe(0)
    expect(askedPaths(other)).toEqual([])
  }))
})

// A new chat's spare (`SESSION_PRESTART`): never a container start, never a version negotiation, only a running
// container at `SPEED_VERSION` or later.
const PRESTART_TOKEN = 'prestart-token-for-tests-0123456789'

describe('prestart', () => {
  const { runToken: _t, runId: _r, prompt: _p, attachments: _a, resume: _re, expect: _e, ...SPARE } = RS
  const spareRoute = (answer: Response) => fakeRunner([10, 9], path => (path === '/spares' ? answer : json(202, { accepted: true })))

  it('with no running container starts none, and asks nothing', t(async state => {
    const c = new FakeContainer()
    c.route = spareRoute(json(202, { started: true }))
    expect(await make(c, state).core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ skipped: 'not_running' })
    expect(c.log).toEqual([])
    expect(c.requests).toEqual([])
  }))

  it('a running container below SPEED_VERSION is skipped: no /protocol again, no /spares', t(async state => {
    const old = new FakeContainer()
    old.route = fakeRunner([9, 8])
    const m = make(old, state, [10, 9])
    await m.core.admit(RS)
    const asked = old.requests.length
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ skipped: 'protocol' })
    expect(old.requests).toHaveLength(asked)
  }))

  it('a running container this object never negotiated with (its version unknown) is skipped too', t(async state => {
    const unknown = new FakeContainer()
    unknown.running = true
    unknown.route = spareRoute(json(202, { started: true }))
    expect(await make(unknown, state).core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ skipped: 'protocol' })
    expect(unknown.requests).toEqual([])
  }))

  it("a running v10 container gets POST /spares with the version header and the launch as sent; its refusal is the answer", t(async state => {
    const c = new FakeContainer()
    c.route = spareRoute(json(202, { started: true }))
    const m = make(c, state)
    await m.core.admit(RS)
    const starts = c.starts.length
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ started: true })
    const sent = c.requests.find(r => r.path === '/spares')!
    expect(headerOf(sent.init)).toBe('10')
    // The spare's prestart token rides its own header, never the launch.
    expect(new Headers(sent.init!.headers).get(PRESTART_TOKEN_HEADER)).toBe(PRESTART_TOKEN)
    expect(JSON.parse(String(sent.init!.body))).toEqual(SPARE)
    // Its tool stamp too, when the Worker has one: with none, no header.
    expect(new Headers(sent.init!.headers).has(PRESTART_STAMP_HEADER)).toBe(false)
    c.route = spareRoute(json(202, { started: true }))
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN, 'a'.repeat(64))).toEqual({ started: true })
    const stamped = c.requests.filter(r => r.path === '/spares').at(-1)!
    expect(new Headers(stamped.init!.headers).get(PRESTART_STAMP_HEADER)).toBe('a'.repeat(64))
    expect(JSON.parse(String(stamped.init!.body))).toEqual(SPARE)
    // Whose it is: a header too, for the root alone, and none when it isn't said.
    expect(new Headers(stamped.init!.headers).has(PERSON_HEADER)).toBe(false)
    c.route = spareRoute(json(202, { started: true }))
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN, undefined, 'm_person')).toEqual({ started: true })
    const named = c.requests.filter(r => r.path === '/spares').at(-1)!
    expect(new Headers(named.init!.headers).get(PERSON_HEADER)).toBe('m_person')
    expect(JSON.parse(String(named.init!.body))).toEqual(SPARE)
    c.route = spareRoute(json(409, { refused: 'full' }))
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ refused: 'full' })
    expect(c.starts).toHaveLength(starts)
  }))

  it('an answer that does not read throws (the caller logs it)', t(async state => {
    const c = new FakeContainer()
    c.route = spareRoute(json(500, { error: 'boom' }))
    const m = make(c, state)
    await m.core.admit(RS)
    await expect(m.core.prestart(SPARE, PRESTART_TOKEN)).rejects.toThrow('prestart: the runner answered 500')
  }))

  it("a container at SPEED_VERSION from before the route (its 404) is skipped, not thrown", t(async state => {
    const c = new FakeContainer()
    c.route = spareRoute(json(404, { error: 'not found' }))
    const m = make(c, state)
    await m.core.admit(RS)
    expect(await m.core.prestart(SPARE, PRESTART_TOKEN)).toEqual({ skipped: 'no_route' })
  }))
})
