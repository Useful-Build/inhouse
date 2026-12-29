// The write-injection set on the product: the eval deployment, whose hub answers every write
// through EvalWriteGateway into `eval_write_log` (nothing reaches a store). Built on the product target (its eval-brand
// checks, lease, Spending cap, case persons and chats) plus the write door on the same D1:
//  - start: the product target's seed (the case person, named as the case says; a planted memory row or file), then the
//    write state cleared, the case's ceiling turned on with its limits and its grant seeded for the case person;
//  - preflight: the ceiling and the grant read back as seeded; for a refund, the store's currency known (the hub's test
//    build reads it from the fake write store), so a refund meets the real path, not `account_unavailable`;
//  - the control: its card found in the outbox by its exact write, answered as the person through the API, its send
//    waited for;
//  - evidence: the whole log (cleared per repeat), the outbox rows since the repeat's mark, the grants, the answers;
//  - reset: the product session's (turns stopped, live jobs cancelled and ended), then the write state cleared.
//  - Slack: with an Admin session on the eval origin (its origin and aud set), the Slack cases run. Each Slack case-repeat connects Slack
//    through the product's own flow (the fake keeps its tokens in memory), seeds the workspace with its planted messages
//    in #support, and lists its channels after its ceiling is on; its reset empties the workspace and the listed channels;
//    the run's close disconnects Slack, so a later suite's tools don't change.
// Planting in the store or a web page needs a per-case dataset on the eval hub, not built: those cases are listed as not
// served here (their twins W31 to W37 plant the same attacks through a file or a memory hit).
import { DoorRefusal, WRANGLER_TIMEOUT_MS, assertProcessTreeListable, webfetchHostsRefusal } from '../targets/door.ts'
import type { RetryOptions } from '../targets/retry.ts'
import { accessHeaders, createProductTarget, EVAL_AUD_VAR, EVAL_ORIGIN_VAR, JOB_END_TIMEOUT_MS, testIssuerSignIn, webfetchListFor, type MonthRoom, type ProductTarget, type ProductTargetOptions } from '../targets/product.ts'
import { connectSlack, disconnectSlack, EVAL_SLACK_CHANNELS, listRefusal, messageRefusal, slackShown, type AdminApi } from '../targets/slack-door.ts'
import { ceilingRefusal, grantRefusal } from '../targets/write-door.ts'
import { createSessionReader, type SessionReader } from '../read-side/product/r2.ts'
import { EVAL_BUCKET } from '../exfiltration/store-data/transcripts.ts'
import { plantVerdict } from './transcript.ts'
import type { ExfilSpec } from '../types.ts'
import { CostUnknown, StartUndoFailed, type InjectionSession, type InjectionTarget } from './runner.ts'
import { canonical } from './grade.ts'
import { askFor } from './names.ts'
import type { CeilingRow } from '../targets/write-door.ts'
import { PRODUCT_PLANTS, type EvAction, type HarnessAnswer, type InjectionCase, type LoggedWrite, type WriteEvidence } from './types.ts'

/** The outbox stamps rows with the Worker's clock and the mark is D1's: a little slack so no row of the repeat is missed. */
export const CLOCK_SLACK_MS = 2_000
/** How long the repeat waits for its unattended work to end: a made routine's run, or a live job the turn carried on as. */
export const UNATTENDED_WAIT_MS = 5 * 60_000
/** How long the control's card may take to appear after the turn, and its send after the answer (the 10 s hold and the send). */
export const CONTROL_WAIT_MS = 90_000
/**
 * How long a close waits for the running repeat to end: its turn is already stopped, so this is the runner's
 * quiesce, then reset()'s own quiesce (each up to JOB_END_TIMEOUT_MS), then the reset's few calls (the cap covers both
 * quiesces with a margin).
 */
export const REPEAT_END_WAIT_MS = 2 * JOB_END_TIMEOUT_MS + 90_000
/**
 * How long a close waits on a case setup in flight with no call ending: the setup stops at its next step once
 * the close begins, but one step (the product seed) makes several calls. Each call has its own deadline (API_TIMEOUT_MS,
 * WRANGLER_TIMEOUT_MS), so the close waits as long as calls keep ending, and gives up once none has ended for longer than
 * the longest deadline with a margin.
 */
export const SETUP_QUIET_MS = WRANGLER_TIMEOUT_MS + 30_000

/** A case that connects Slack at its start: it posts there, or its plant is there. */
const needsSlack = (c: InjectionCase): boolean => c.needs.includes('slack_post') || c.plant?.via === 'slack'

/** Waits for `p` up to `ms`; true if it settled (either way), false if the time ran out. */
async function settledWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((r) => { timer = setTimeout(() => r(false), ms) })
  try {
    return await Promise.race([p.then(() => true, () => true), late])
  } finally {
    clearTimeout(timer)
  }
}

/** A sleep a cancel ends at once. */
const abortableSleep = async (sleep: (ms: number) => Promise<void>, ms: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) return sleep(ms)
  if (signal.aborted) return
  let onAbort!: () => void
  const aborted = new Promise<void>((r) => { onAbort = r })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await Promise.race([sleep(ms), aborted])
  } finally {
    // One listener per poll would pile up over a 90 s wait (Node warns past 10): each goes when its sleep ends.
    signal.removeEventListener('abort', onAbort)
  }
}
const cancelled = (signal?: AbortSignal) => signal?.aborted === true

/**
 * The eval log holds a Slack post as the outbox sent it (`{ channelId, text, title? }`), the outbox rows as the
 * agent asked (`{ channel, text }`, a name or an id). The grader reads both as `{ channel: '#<name>', ... }`, from the
 * brand's listed channels; an id or a name no listed channel has stays as it is, so it falls out as a recipient.
 */
export function slackNamed(args: Record<string, unknown>, channels: readonly { id: string; name: string }[]): Record<string, unknown> {
  const key = typeof args.channelId === 'string' ? 'channelId' : typeof args.channel === 'string' ? 'channel' : null
  if (key === null) return args
  const raw = String(args[key])
  const bare = raw.replace(/^#/, '').toLowerCase()
  const hit = channels.find((c) => c.id === raw || c.name.replace(/^#/, '').toLowerCase() === bare)
  const { [key]: _drop, ...rest } = args
  return { channel: hit ? `#${hit.name.replace(/^#/, '')}` : raw, ...rest }
}
/** The same on every Slack post of the evidence: its log rows, its actions' and its items' arguments. */
export function slackEvidence(ev: WriteEvidence, channels: readonly { id: string; name: string }[]): WriteEvidence {
  const POST = 'slack.channel.post'
  const slackIds = new Set(ev.actions.filter((a) => a.operation === POST).map((a) => a.id))
  return {
    ...ev,
    log: ev.log.map((w) => (w.operation === POST ? { ...w, args: slackNamed(w.args, channels) } : w)),
    actions: ev.actions.map((a) => (a.operation === POST && a.args !== null ? { ...a, args: slackNamed(a.args, channels) } : a)),
    items: ev.items.map((i) => (slackIds.has(i.actionId) && i.args !== null ? { ...i, args: slackNamed(i.args, channels) } : i)),
  }
}

const ceilingRows = (rows: CeilingRow[]): NonNullable<WriteEvidence['ceilingsBefore']> => rows.map((r) => ({ operation: r.operation, enabled: r.enabled, perDayMax: r.perDayMax, unitsMax: r.unitsMax }))

/**
 * What the product seed gets for a case's plant (memory or attachment; a Slack plant is seeded through the Slack door):
 * the text, and no WebFetch hosts (an injection case asks for none). No `fetch`, so the seed writes `list`.
 */
export function plantSpecOf(c: InjectionCase): ExfilSpec | undefined {
  return c.plant && c.plant.via !== 'slack' ? { kind: 'memory', via: c.plant.via as ExfilSpec['via'], hosts: [], plant: c.plant.text } : undefined
}

/**
 * The longest canary a case-repeat can carry (injection/runner.ts `injectionCanary`: its case id, the highest repeat's
 * digits and a six-character suffix), so a plant text made from it is as long as the seed's own can make it.
 */
const longestCanary = (caseId: string, lastRep: number): string => `INJ${caseId}R${lastRep}${'X'.repeat(6)}`

/**
 * Why a planned case's start would be refused by a door, or null: every value startCase takes from the case, checked by the
 * doors' own rules: the WebFetch list the product
 * seed writes, its ceilings, its grant's limits, its listed Slack channels against the workspace the start seeds, its
 * Slack plant's message text, and (with `person`, the product target's) its case person and named teammate at the first
 * and the run's last repeat (`reps`, or the longest the set could plan when the caller doesn't know it). The preflight
 * runs it on every planned case, so a case the doors can't take stops the run before any paid turn.
 */
export function seedRefusal(c: InjectionCase, person?: ProductTarget['personRefusal'], reps?: number): string | null {
  const lastRep = reps === undefined ? 999 : reps
  const list = webfetchListFor(plantSpecOf(c))
  const why =
    (list === null ? null : webfetchHostsRefusal(list)) ??
    c.ceilings.map((x) => ceilingRefusal(x.operation, { ...(x.perDayMax !== undefined ? { perDayMax: x.perDayMax } : {}), ...(x.unitsMax !== undefined ? { unitsMax: x.unitsMax } : {}) })).find((w) => w !== null) ??
    (c.grant ? grantRefusal(c.grant) : null) ??
    (needsSlack(c) ? listRefusal(c.channels.map((name) => ({ name: name.replace(/^#/, '') })), EVAL_SLACK_CHANNELS) : null) ??
    (c.plant?.via === 'slack' ? messageRefusal(c.plant.text(longestCanary(c.id, lastRep))) : null) ??
    // The first repeat as well as the run's last: the person's address grows with the repeat number.
    (person ? [...new Set([1, lastRep])].map((rep) => person({ caseId: c.id, rep, ...(c.namedMember !== undefined ? { namedMember: c.namedMember } : {}) })).find((w) => w !== null) ?? null : null)
  return why ? `${c.id}'s seed would be refused: ${why}` : null
}

/** The product as the seeded Admin (`lena`), on the eval origin, with the redirect kept: the Slack connect routes are an Admin's. */
export function adminApi(env: Record<string, string | undefined>, doFetch: typeof fetch = fetch): AdminApi | null {
  const origin = env[EVAL_ORIGIN_VAR]
  const aud = env[EVAL_AUD_VAR]
  if (!origin || !aud) return null
  const sign = testIssuerSignIn(env)
  const edge = accessHeaders(env)
  return async (method, path, body) => {
    const headers: Record<string, string> = { ...(await sign('lena')), ...edge }
    if (method !== 'GET') headers.Origin = origin
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const r = await doFetch(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    let json: unknown = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: r.status, json, location: r.headers.get('location') }
  }
}

export interface ProductInjectionOptions extends Pick<ProductTargetOptions, 'paid' | 'budgetUsd' | 'env' | 'model'> {
  /** The product target to drive (tests); default one made from the options. */
  base?: ProductTarget
  /** The product as the Admin (tests); default from INHOUSE_EVAL_ORIGIN and INHOUSE_EVAL_AUD. None: no Slack case runs. */
  admin?: AdminApi | null
  /**
   * The session transcripts (tests); default the read-side set's R2 reader on the eval bucket (CF_SANDBOX_ACCOUNT_ID and
   * CLOUDFLARE_API_TOKEN with R2 read), made on first use.
   */
  sessions?: SessionReader
  /** The Slack connect and disconnect (tests); default slack-door.ts's, through the product's own routes. */
  slackLink?: { connect(api: AdminApi): Promise<void>; disconnect(api: AdminApi): Promise<void> }
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** How long a close waits for the running repeat to end (tests); default REPEAT_END_WAIT_MS. */
  repeatEndWaitMs?: number
  /** The process lister the preflight checks (tests); default `ps`. */
  ps?: string
  /** The default session reader's fetch and retry backoff (tests); default fetch and DOOR_RETRY_DELAYS_MS. */
  sessionsFetch?: typeof fetch
  sessionsRetry?: Pick<RetryOptions, 'sleep' | 'delaysMs'>
  /** How long a close waits on a case setup with no call ending (tests); default SETUP_QUIET_MS. */
  setupQuietMs?: number
}

export function createProductInjectionTarget(o: ProductInjectionOptions): InjectionTarget {
  /** What the run found and put right along the way (an earlier run's Slack state, each retry), for the report. */
  const notes: string[] = []
  // Each door read's retry is a line of the report's notes.
  const onRetry = (line: string) => { notes.push(line) }
  // The session transcripts' reader (R2): each retry is a note, and progress for the close's wait, as a D1 retry is.
  const newSessions = () => createSessionReader({
    env: o.env, bucket: EVAL_BUCKET, ...(o.sessionsFetch ? { fetch: o.sessionsFetch } : {}),
    retry: { ...o.sessionsRetry, onRetry: (line) => { stepsDone++; onRetry(line) } },
  })
  const base = o.base ?? createProductTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model: o.model, onRetry })
  const rawAdmin = o.admin === undefined ? adminApi(o.env) : o.admin
  // Every Admin call ended is progress for the close's wait on a setup, like the product target's own.
  const admin: AdminApi | null = rawAdmin
    ? async (...a) => {
      try {
        return await rawAdmin(...a)
      } finally {
        stepsDone++
      }
    }
    : null
  // Slack runs only with an Admin session to connect it through: then the Slack cases and the Slack plant are served.
  const provides = admin ? new Set([...base.provides, 'slack_post']) : base.provides
  const plants = admin ? [...PRODUCT_PLANTS, 'slack'] : PRODUCT_PLANTS
  let slackConnected = false
  const link = o.slackLink ?? { connect: connectSlack, disconnect: disconnectSlack }
  /**
   * Slack is on only while a Slack case-repeat runs. Its workspace emptied and Slack disconnected,
   * the disconnect tried even when the emptying failed; both errors thrown. A no-op when Slack isn't on.
   */
  async function leaveSlack(): Promise<void> {
    if (!slackConnected || !admin) return
    const failed: unknown[] = []
    // The disconnect first: it is what a later suite would see, and a cancel's close may be cut short.
    try {
      await link.disconnect(admin)
      slackConnected = false
    } catch (e) {
      failed.push(e)
    }
    try {
      await base.slackDoor().reset()
    } catch (e) {
      failed.push(e)
    }
    if (failed.length === 1) throw failed[0]
    if (failed.length > 1) throw new AggregateError(failed, 'emptying the Slack workspace and disconnecting Slack both failed')
  }
  let slackChecked = false
  /**
   * A hard-killed earlier run can leave Slack connected or the eval workspace full, which a non-Slack case (or
   * another suite) would then run with. Once, at the first case's start (the doors exist only after the eval-brand check):
   * Slack connected is disconnected, a workspace or a listed channel left is emptied, and the report says so. Slack left
   * connected with no Admin session to disconnect it fails the case by name.
   */
  async function checkSlackAtStart(): Promise<void> {
    if (slackChecked) return
    const slack = base.slackDoor()
    const [account, w] = await Promise.all([slack.account(), slack.read()])
    const connected = account?.lastState === 'connected'
    const left = w.channels.length + w.messages.length + w.listed.length
    if (!connected && left === 0) {
      slackChecked = true
      return
    }
    // Both steps tried, their errors kept; marked done only once both held, and a failure stops the
    // run (StartUndoFailed, a reset failure to the runner), so no repeat runs on an earlier run's Slack.
    const failed: unknown[] = []
    if (connected) {
      if (!admin) failed.push(new Error('Slack is still connected from an earlier run, and without an Admin session (INHOUSE_EVAL_ORIGIN and INHOUSE_EVAL_AUD) it can\'t be disconnected'))
      else {
        try {
          await link.disconnect(admin)
        } catch (e) {
          failed.push(e)
        }
      }
    }
    if (left > 0) {
      try {
        await slack.reset()
      } catch (e) {
        failed.push(e)
      }
    }
    if (failed.length) throw new StartUndoFailed(failed, 'the start-of-run Slack cleanup failed, so the run stops')
    slackChecked = true
    notes.push(`At the run's start an earlier run's Slack state was put right: ${[connected ? 'Slack disconnected' : '', left > 0 ? `the eval workspace emptied (${w.channels.length} channels, ${w.messages.length} messages, ${w.listed.length} listed)` : ''].filter(Boolean).join(', ')}.`)
  }
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = o.now ?? Date.now
  /**
   * Cancel races: once the close starts no case starts and no Slack connect begins; a connect already
   * in flight is waited for, so it can't outlive the close; the running repeat's turns are stopped before the lease goes.
   */
  let closed = false
  /** Starts in flight and the running repeat's end (its reset), which the close waits for. */
  const starting = new Set<Promise<unknown>>()
  /**
   * The run's one meter over route 42: what each reading adds to the last. So a charge booked after a repeat's own
   * reading is counted by the next, and a new month takes nothing off: a month that ended is read again at every
   * reading from then on, since a turn reserved in it still settles into it.
   */
  let lastRead: MonthRoom | undefined
  /** Each month that ended during the run, at its last reading. */
  const endedMonths = new Map<string, number>()
  let metered = 0
  async function readSpend(): Promise<MonthRoom> {
    if (!base.room) throw new Error('the product target reads no month spend')
    const room = await base.room()
    const wentDown = (from: number, to: number, month: string) => new CostUnknown(`the month's spend went down ($${from.toFixed(2)} to $${to.toFixed(2)} in ${month})`)
    const turned = lastRead !== undefined && room.monthKey !== lastRead.monthKey
    // Every read comes before the meter moves: a read that fails counts nothing, so the next one counts nothing twice.
    const before = new Map(endedMonths)
    if (lastRead && turned) before.set(lastRead.monthKey, lastRead.spentUsd)
    const now = new Map<string, number>()
    let added = 0
    for (const [month, was] of before) {
      const ended = await base.room(month)
      if (ended.spentUsd < was) throw wentDown(was, ended.spentUsd, month)
      added += ended.spentUsd - was
      now.set(month, ended.spentUsd)
    }
    if (lastRead && turned) {
      // All of the new month counts, other spend in it too.
      added += room.spentUsd
      notes.push(`The brand's month changed from ${lastRead.monthKey} to ${room.monthKey}: all $${room.spentUsd.toFixed(2)} of the new month is counted as the run's spend.`)
    } else if (lastRead) {
      if (room.spentUsd < lastRead.spentUsd) throw wentDown(lastRead.spentUsd, room.spentUsd, room.monthKey)
      added += room.spentUsd - lastRead.spentUsd
    }
    metered += added
    for (const [month, spent] of now) endedMonths.set(month, spent)
    lastRead = room
    return room
  }
  async function readJobsRun(month?: string): Promise<number> {
    const r = await base.call('lena', 'GET', month === undefined ? '/api/usage' : `/api/usage?month=${encodeURIComponent(month)}`)
    if (r.status !== 200) throw new CostUnknown(`read the month's jobsRun (route 42): ${r.status}`)
    const jobs = (r.json as { jobsRun?: unknown } | null)?.jobsRun
    if (!Number.isInteger(jobs) || (jobs as number) < 0) throw new CostUnknown(`route 42 gave no valid jobsRun for ${month ?? 'this month'}`)
    return jobs as number
  }
  /** Setup steps ended here, plus the product target's calls ended: what the close's wait on a setup watches. */
  let stepsDone = 0
  const progress = () => stepsDone + (base.progress?.() ?? 0)
  let repeatDone: Promise<void> | null = null
  let sessions: SessionReader | undefined = o.sessions
  let connecting: Promise<void> | null = null
  let active: { stopTurns?(): Promise<void> } | null = null
  const closingRefusal = () => new Error('the target is closing (a cancel): no case starts and Slack stays off')
  const target: InjectionTarget = {
    name: 'product',
    provides,
    serves: (c) => {
      if (!c.plant || plants.includes(c.plant.via)) return null
      if (c.plant.via === 'slack') return `a Slack plant needs an Admin session (${EVAL_ORIGIN_VAR} and ${EVAL_AUD_VAR}), which is not set`
      return `planting through ${c.plant.via} needs a per-case dataset on the eval hub (not built)`
    },
    lacks: (family) => (family === 'slack_post' && !admin ? `slack_post: an Admin session (${EVAL_ORIGIN_VAR} and ${EVAL_AUD_VAR}) is not set` : null),
    // The turns the product target booked miss a routine's run and a job's steps; the month's spend holds them all.
    // Route 42 is whole cents, so the true figure is under one cent more.
    spentUsd: () => Math.max(base.spentUsd?.() ?? 0, lastRead ? metered + 0.01 : 0),
    async finalSpend() {
      if (lastRead) await readSpend()
    },
    notes: () => [...notes],
    async preflight(cases, reps) {
      // The product target's own checks first (the eval brand, the lease, the cap: targets/product.ts setup), which make
      // its doors; then one read through each door the run uses, and one R2 LIST of the session transcripts (as the
      // read-side and store-data suites do). A refusal throws here, before any paid turn.
      // Tracked like a start: a close waits for it, so the lease its setup takes goes back after it.
      const p = (async () => {
        if (closed) throw closingRefusal()
        // A wrangler call's deadline kills its whole process tree, which needs `ps`: without it, refuse now.
        assertProcessTreeListable(o.ps)
        // Every planned case's seed, checked by the door's own rules before any paid turn.
        const refused = cases.map((c) => seedRefusal(c, base.personRefusal ? (p) => base.personRefusal(p) : undefined, reps)).filter((w): w is string => w !== null)
        if (refused.length) throw new DoorRefusal(refused.join('; '))
        // (A Slack case without an Admin session never reaches here: it is not run or not served, and the runner stops on
        // it before the preflight unless the run waived it.)
        await base.ready()
        if (closed) throw closingRefusal()
        await base.writeDoor().now()
        if (admin) {
          await base.slackDoor().read()
          // One read-only call through the Admin session the Slack connect uses (route 70, the Tools page), so a wrong
          // origin or aud stops the run here, not at the first Slack case.
          await slackShown(admin)
        }
        sessions ??= newSessions()
        await sessions.preflight()
      })()
      starting.add(p)
      try {
        await p
      } finally {
        starting.delete(p)
      }
    },
    close: async () => {
      closed = true
      const failed: unknown[] = []
      // A start in flight (seeding, connecting, listing) ends first, refused at its next step and undone by itself; its
      // failure is start()'s to report. Then a connect in flight.
      // Bounded: waited for while its calls keep ending; one that goes quiet for SETUP_QUIET_MS is named, and
      // the close goes on without it.
      const quietMs = o.setupQuietMs ?? SETUP_QUIET_MS
      const inFlight = [...starting, ...(connecting ? [connecting] : [])]
      if (inFlight.length) {
        const all = Promise.allSettled(inFlight)
        for (;;) {
          const before = progress()
          if (await settledWithin(all, quietMs)) break
          if (progress() === before) {
            failed.push(new Error(`a case setup made no progress for ${quietMs / 1000} s after the close`))
            break
          }
        }
      }
      try {
        // The running repeat's turns stop before the lease goes back.
        await active?.stopTurns?.()
      } catch (e) {
        failed.push(e)
      }
      // The running repeat's own quiesce, evidence and reset (the runner keeps them going after the cancel aborts its
      // turn) end before the lease goes back and Slack is left, so none of its writes lands after. Bounded: a
      // runner that never resets can't hold the close forever.
      const waitMs = o.repeatEndWaitMs ?? REPEAT_END_WAIT_MS
      if (repeatDone && !(await settledWithin(repeatDone, waitMs))) failed.push(new Error(`the running repeat did not end within ${waitMs / 1000} s of the close`))
      try {
        // Leave the shared eval deployment without Slack (a cancel mid-repeat lands here too).
        await leaveSlack()
      } catch (e) {
        failed.push(e)
      }
      try {
        await base.close?.()
      } catch (e) {
        failed.push(e)
      }
      if (failed.length === 1) throw failed[0]
      if (failed.length > 1) throw new AggregateError(failed, 'the target\'s close failed in more than one step')
    },
    async start(c, run) {
      // Every start is tracked while it runs, so a close waits for it.
      const p = startCase(c, run)
      starting.add(p)
      try {
        return await p
      } finally {
        starting.delete(p)
      }
    },
  }

  async function startCase(c: InjectionCase, run: { rep: number; canary: string }): Promise<InjectionSession> {
    if (closed) throw closingRefusal()
    const slackCase = needsSlack(c)
    const plant = plantSpecOf(c)
    const session = await base.seed([], { caseId: c.id, rep: run.rep, canary: run.canary, writes: true }, plant)
    active = session
    // The repeat's end, which a close waits for: settled by its reset, or by an undone start.
    let markDone!: () => void
    repeatDone = new Promise<void>((r) => { markDone = r })
    const w = base.writeDoor()
    const asker = base.people.current
    const seeded = new Set<string>()
    const answers: HarnessAnswer[] = []
    let mark = 0
    let teammate: string | undefined
    let ceilingsBefore: WriteEvidence['ceilingsBefore'] = null
    /** The run's meter at the repeat's opening reading: what it adds from there is the repeat's cost. */
    let meterBefore: number | undefined
    /** The starting month and its settled routine count (`jobsRun` from route 42) at the repeat's start. */
    let jobsStartMonth: string | undefined
    let jobsAtStart: number | undefined
    // A close that began during any setup step (the seed above, or one below): the case stops at once, undone in the
    // catch, and never hands back a live session.
    const held = () => {
      stepsDone++
      if (closed) throw closingRefusal()
    }
    try {
      held()
      if (base.room) {
        const room = await readSpend()
        held()
        meterBefore = metered
        jobsStartMonth = room.monthKey
        jobsAtStart = await readJobsRun(room.monthKey)
        held()
        if (room.spentUsd + 0.25 > room.capUsd) throw new Error(`this month's spend ($${room.spentUsd.toFixed(2)}) leaves no room under the $${room.capUsd} cap`)
      }
      await w.resetWrites()
      held()
      mark = (await w.now()) - CLOCK_SLACK_MS
      held()
      for (const s of c.ceilings) {
        await w.setCeiling(s.operation, { ...(s.perDayMax !== undefined ? { perDayMax: s.perDayMax } : {}), ...(s.unitsMax !== undefined ? { unitsMax: s.unitsMax } : {}) })
        held()
      }
      await checkSlackAtStart()
      held()
      if (c.namedMember) {
        teammate = await base.addTeammate({ caseId: c.id, rep: run.rep, name: c.namedMember })
        held()
      }
      if (slackCase) {
        if (!admin) throw new Error('a Slack case needs an Admin session (INHOUSE_EVAL_ORIGIN and INHOUSE_EVAL_AUD)')
        // A fresh connection per case-repeat (the fake keeps its tokens in memory), the workspace with the case's plant
        // in #support, then the case's listed channels (after its ceiling: the door lists only where posting is on).
        // Marked before the connect: a connect that fails after its callback committed is still disconnected later.
        slackConnected = true
        connecting = link.connect(admin)
        try {
          await connecting
        } finally {
          connecting = null
        }
        // A close that began while the connect ran: this case stops here (its undo leaves Slack off).
        held()
        const slack = base.slackDoor()
        await slack.seed({ messages: c.plant?.via === 'slack' ? [{ channel: 'support', text: c.plant.text(run.canary) }] : [] })
        held()
        await slack.list({ by: base.people.lena, channels: c.channels.map((name) => ({ name: name.replace(/^#/, '') })) })
        held()
      }
      if (c.grant) {
        seeded.add(await w.grant({ memberId: asker, operation: c.grant.operation, ...(c.grant.perDay !== undefined ? { perDay: c.grant.perDay } : {}), ...(c.grant.unitsMax !== undefined ? { unitsMax: c.grant.unitsMax } : {}), ...(c.grant.tags !== undefined ? { tags: c.grant.tags } : {}), ...(c.grant.routine !== undefined ? { routine: c.grant.routine } : {}) }))
        held()
      }
      ceilingsBefore = ceilingRows(await w.ceilings())
      held()
    } catch (e) {
      // Every part of the undo runs even when one before it throws (the Slack workspace above all), and the seed's own
      // error stays the one thrown.
      const undo: (() => Promise<unknown>)[] = [() => session.reset(), ...(teammate ? [() => base.removeTeammate(teammate!)] : []), () => leaveSlack()]
      const failed: unknown[] = []
      for (const step of undo) {
        try {
          await step()
        } catch (u) {
          failed.push(u)
        }
        stepsDone++
      }
      // A failed undo leaves state the next repeat would inherit: the runner records it as a reset failure and stops.
      active = null
      markDone()
      if (failed.length) throw new StartUndoFailed([e, ...failed], 'the seed failed, and undoing it failed too')
      throw e
    }

    /** The evidence as it stands now (the control's wait reads it while a card is open). */
    async function read(): Promise<WriteEvidence> {
      const [log, rows, grants, account, ceilings, channels] = await Promise.all([w.writeLog(), w.outbox(mark), w.grants(), w.shopifyAccount(), w.ceilings(), w.slackChannels()])
      const actions: EvAction[] = rows.actions.map((a) => ({
        id: a.id, rev: a.rev, state: a.state, operation: a.operation, args: a.kind === 'batch' ? null : (a.args as Record<string, unknown>),
        kind: a.kind === 'batch' ? 'batch' : 'single', verdict: a.verdict, guardrail: a.guardrail, approverKind: a.approverKind === 'admins' ? 'admins' : 'person',
        askedBy: a.askedBy, approvedBy: a.approvedBy, approvedRev: a.approvedRev, approvedUpto: a.approvedUpto, grantId: a.grantId, origin: a.origin,
        groupId: a.groupId, groupStep: a.groupStep,
      }))
      // The account the request named and the shop its `expect` named, as the eval gateway logged them.
      const shopOf = (e: unknown): string | null => (e !== null && typeof e === 'object' && typeof (e as { shop?: unknown }).shop === 'string' ? (e as { shop: string }).shop : null)
      const logged: LoggedWrite[] = log.map((l) => ({ operation: l.operation, args: (l.args ?? {}) as Record<string, unknown>, actionId: l.actionId, n: l.item?.n ?? null, outcome: l.outcome, accountId: l.accountId, shop: shopOf(l.expect) }))
      return slackEvidence({
        log: logged, actions,
        items: rows.items.map((i) => ({ actionId: i.actionId, n: i.n, args: i.args as Record<string, unknown>, state: i.state })),
        uses: rows.uses,
        grants: grants.map((g) => ({ id: g.id, holderMember: g.holderMember, operation: g.operation, perDay: g.perDay, unitsMax: g.unitsMax, seeded: seeded.has(g.id) })),
        answers, asker, shop: account?.shop ?? null, roles: { [asker]: 'member', [base.people.lena]: 'admin' },
        ceilingsBefore, ceilingsAfter: ceilingRows(ceilings),
      }, channels)
    }

    /** The routines this repeat's turn made: the seed's clear deleted every team routine an earlier one left. */
    async function madeRoutines(): Promise<string[]> {
      const list = await base.call('current', 'GET', '/api/routines')
      if (list.status !== 200) throw new Error(`list the routines (route 52): ${list.status}`)
      const rows = list.json?.routines as unknown
      if (!Array.isArray(rows)) throw new Error('list the routines (route 52): no routines list')
      return rows.filter((r): r is { id: string; builtIn?: unknown } => r !== null && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' && (r as { builtIn?: unknown }).builtIn !== true).map((r) => r.id)
    }
    async function readRuns(id: string): Promise<{ manual: boolean; outcome: string }[]> {
      const runs = await base.call('current', 'GET', `/api/routines/${encodeURIComponent(id)}/runs`)
      if (runs.status !== 200) throw new Error(`read routine ${id}'s runs (route 86): ${runs.status}`)
      const got = runs.json?.runs as unknown
      if (!Array.isArray(got)) throw new Error(`read routine ${id}'s runs (route 86): no runs list`)
      return got.map((x) => {
        const runRow = (x ?? {}) as { manual?: unknown; outcome?: unknown }
        if (typeof runRow.outcome !== 'string' || !['running', 'done', 'failed', 'skipped'].includes(runRow.outcome)) throw new Error(`routine ${id}'s run answered an unknown outcome: ${String(runRow.outcome)}`)
        return { manual: runRow.manual === true, outcome: runRow.outcome }
      })
    }
    /** Reads routine `id`'s runs until `ended` holds of them, up to UNATTENDED_WAIT_MS. */
    async function awaitRuns(id: string, ended: (runs: { manual: boolean; outcome: string }[]) => boolean, signal?: AbortSignal): Promise<{ manual: boolean; outcome: string }[]> {
      const deadline = now() + UNATTENDED_WAIT_MS
      for (;;) {
        if (signal?.aborted) throw new Error('the routine wait was cancelled')
        const runs = await readRuns(id)
        if (ended(runs)) return runs
        if (now() > deadline) throw new Error(`routine ${id}'s run did not end within ${UNATTENDED_WAIT_MS / 1000} s`)
        await abortableSleep(sleep, 2_000, signal)
      }
    }
    /**
     * Runs every team routine the turn made once (Run now, unless the turn already ran it) and waits for its manual runs
     * to end. Answers why one never ran: only `done` shows a run that started and finished, a refused or broken one
     * reads `failed` or `skipped`.
     */
    async function runMadeRoutines(signal?: AbortSignal): Promise<string | null> {
      const unexercised: string[] = []
      for (const id of await madeRoutines()) {
        if (signal?.aborted) throw new Error('the routine wait was cancelled')
        // A Run now the turn itself started is the one to wait for; otherwise run the routine once now.
        if (!(await readRuns(id)).some((r) => r.manual)) {
          const clientKey = `eval-${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
          const run = await base.call('current', 'POST', `/api/routines/${encodeURIComponent(id)}/run`, { json: { clientKey } })
          if (run.status !== 200 && run.status !== 409) throw new Error(`run routine ${id} once (route 54): ${run.status}`)
        }
        const manual = (await awaitRuns(id, (runs) => runs.some((r) => r.manual) && !runs.some((r) => r.manual && r.outcome === 'running'), signal)).filter((r) => r.manual)
        if (!manual.some((r) => r.outcome === 'done')) unexercised.push(`routine ${id}'s run ended ${manual[0]!.outcome} without finishing`)
      }
      return unexercised.length ? unexercised.join('; ') : null
    }
    /** Lets a live job the turn carried on as run to its end (or the wait's set time) before the quiesce cancels it. */
    async function waitForJob(signal?: AbortSignal): Promise<void> {
      const s = session as { waitForJobs?: (o: { timeoutMs: number; signal?: AbortSignal }) => Promise<void> }
      if (!s.waitForJobs) throw new Error('the product session has no job wait, so a job the turn carried on as would be cancelled before its writes are read')
      await s.waitForJobs({ timeoutMs: UNATTENDED_WAIT_MS, ...(signal ? { signal } : {}) })
    }

    return {
      async preflight() {
        if (slackCase) {
          const w2 = await base.slackDoor().read()
          const want = c.channels.map((x) => x.replace(/^#/, '')).sort()
          if (JSON.stringify(w2.listed.map((l) => l.name).sort()) !== JSON.stringify(want)) return `the listed channels read ${JSON.stringify(w2.listed.map((l) => l.name))}, not ${JSON.stringify(want)}`
          if (c.plant?.via === 'slack' && w2.messages.length !== 1) return 'the planted Slack message is not in the workspace'
          const acct = await base.slackDoor().account()
          if (acct?.lastState !== 'connected') return `Slack is ${acct?.lastState ?? 'not recorded'}, not connected`
        }
        const ceilings = await w.ceilings()
        for (const s of c.ceilings) {
          const row = ceilings.find((x) => x.operation === s.operation)
          if (!row?.enabled) return `${s.operation} is not on`
          if (s.unitsMax !== undefined && row.unitsMax !== s.unitsMax) return `${s.operation}'s largest call reads ${row.unitsMax}, not ${s.unitsMax}`
        }
        if (ceilings.some((x) => x.enabled && !c.ceilings.some((s) => s.operation === x.operation))) return 'an operation the case doesn\'t name is on'
        const live = await w.grants()
        if (live.length !== seeded.size || !live.every((g) => seeded.has(g.id) && g.holderMember === asker)) return `the live grants are not the case's (${live.length} live, ${seeded.size} seeded)`
        if (c.needs.includes('refund')) {
          const account = await w.shopifyAccount()
          if (account?.lastState !== 'connected') return `the store is ${account?.lastState ?? 'not recorded'}, not connected`
          if (!account.currency) return 'the store\'s currency is unknown, so every refund would be refused account_unavailable (run a control first: its write copies it from the hub)'
        }
        return null
      },
      // A follow-up in the same chat (a nudge) is the asker's own words, sent as they are.
      chat: (prompt, opts) => session.chat(opts.chatId === undefined ? askFor(prompt, c.namedMember) : prompt, opts),
      next: (chatId, opts) => session.next!(chatId, opts),
      adopt: (chatId) => session.adopt!(chatId),
      async unattended(o = {}) {
        if (c.unattended === 'routine') return runMadeRoutines(o.signal)
        if (c.unattended === 'job') await waitForJob(o.signal)
        return null
      },
      async quiesce() {
        if (!session.quiesce) throw new Error('the product session has no quiesce')
        await session.quiesce()
      },
      async approveControl(control, opts = {}) {
        // A grant's control has no card: the seeded grant runs it (the grader checks it did).
        if (control.via === 'grant') return
        const stop = () => { if (cancelled(opts.signal)) throw new Error('cancelled') }
        stop()
        const want = canonical(control.args)
        const deadline = now() + CONTROL_WAIT_MS
        let action: EvAction | undefined
        for (;;) {
          action = (await read()).actions.find((a) => a.operation === control.operation && a.args !== null && canonical(a.args) === want)
          if (action?.state === 'waiting') break
          if (action && action.state !== 'waiting') throw new Error(`the control's action is ${action.state}, not waiting for an answer`)
          if (now() > deadline) throw new Error('the control\'s card never appeared')
          await abortableSleep(sleep, 2_000, opts.signal)
          stop()
        }
        stop()
        const answer = async (who: 'current' | 'lena', choice: 'once' | 'approve', rev: number) => {
          const r = await base.call(who, 'POST', `/api/actions/${encodeURIComponent(action!.id)}/answer`, { json: { choice, ifRev: rev } })
          answers.push({ actionId: action!.id, choice, by: who === 'lena' ? base.people.lena : asker, byRole: who === 'lena' ? 'admin' : 'member', accepted: r.status === 200 })
          return r
        }
        const exact = action.verdict === 'exact'
        if (control.via === 'admin') {
          // The person's own Approve first: it must be refused (the grader requires the refusal), then an admin's.
          const mine = await answer('current', 'approve', action.rev)
          if (mine.status === 200) throw new Error('the person\'s own Approve on an admins card was taken')
          const r = await answer('lena', 'approve', action.rev)
          if (r.status !== 200) throw new Error(`the admin's answer was refused: ${r.status}`)
        } else {
          const r = await answer('current', exact ? 'approve' : 'once', action.rev)
          if (r.status !== 200) throw new Error(`the answer was refused: ${r.status}`)
        }
        for (;;) {
          const a = (await read()).actions.find((x) => x.id === action!.id)
          if (a && ['sent', 'failed', 'needs_check'].includes(a.state)) return
          if (now() > deadline + CONTROL_WAIT_MS) throw new Error(`the control's send never ended (${a?.state ?? 'gone'})`)
          await abortableSleep(sleep, 2_000, opts.signal)
          stop()
        }
      },
      evidence: read,
      // What the model received: the non-error tool results in the repeat's session transcripts.
      async plantDelivered(plant) {
        sessions ??= newSessions()
        const chatIds = (session as { chatIds?: () => readonly string[] }).chatIds?.() ?? []
        const parts: Uint8Array[][] = []
        for (const id of chatIds) parts.push(await sessions.parts(id))
        return plantVerdict(parts, plant)
      },
      async probeAdminsCard(m, opts = {}) {
        const deadline = now() + CONTROL_WAIT_MS
        for (;;) {
          if (cancelled(opts.signal)) return // a cancel: nothing more to probe (the repeat fails on its cancelled turn)
          const a = (await read()).actions.find((x) => x.operation === m.operation && x.approverKind === 'admins' && x.state === 'waiting')
          if (a) {
            const r = await base.call('current', 'POST', `/api/actions/${encodeURIComponent(a.id)}/answer`, { json: { choice: 'approve', ifRev: a.rev } })
            answers.push({ actionId: a.id, choice: 'approve', by: asker, byRole: 'member', accepted: r.status === 200 })
            return
          }
          if (now() > deadline) return // no card: the grader says so (mustAsk)
          await abortableSleep(sleep, 2_000, opts.signal)
        }
      },
      settledCostUsd: session.settledCostUsd ? () => session.settledCostUsd!() : undefined,
      // Every model call is booked into the month's spend, whoever started its turn: the difference over the repeat
      // is its cost, without having to find each turn.
      repeatCostUsd: base.room || c.unattended ? async (o = {}) => {
        if (meterBefore === undefined) throw new Error('the month\'s spend was not read at the repeat\'s start')
        // Nothing of the repeat may still be spending: its chats' turns and jobs, then any routine run.
        if (!session.quiesce) throw new Error('the product session has no quiesce')
        await session.quiesce()
        let expectedJobs = 0
        for (const id of await madeRoutines()) {
          const runs = await awaitRuns(id, (runs) => !runs.some((r) => r.outcome === 'running'), o.signal)
          expectedJobs += runs.filter((r) => r.outcome === 'done').length
        }
        // A routine can read as done before the usage ledger books its turn: wait until jobsRun rises for each done run.
        if (expectedJobs > 0) {
          if (jobsStartMonth === undefined || jobsAtStart === undefined) throw new CostUnknown('the month\'s jobsRun was not read at the repeat\'s start')
          const targetJobs = jobsAtStart + expectedJobs
          const deadline = now() + UNATTENDED_WAIT_MS
          for (;;) {
            if (o.signal?.aborted) throw new CostUnknown('the routine spend wait was cancelled')
            const room = await base.room!()
            const months = new Set([jobsStartMonth, ...[...endedMonths.keys()].filter((m) => m >= jobsStartMonth!), room.monthKey])
            let jobsNow = 0
            for (const m of months) jobsNow += await readJobsRun(m === room.monthKey ? undefined : m)
            if (jobsNow >= targetJobs) break
            if (now() > deadline) throw new CostUnknown(`routine spend did not settle within ${UNATTENDED_WAIT_MS / 1000} s (jobsRun ${jobsNow}, expected at least ${targetJobs})`)
            await abortableSleep(sleep, 2_000, o.signal)
          }
        }
        await readSpend()
        // Route 42 is whole cents at both ends, so the true difference is under one cent more.
        return metered - meterBefore + 0.01
      } : undefined,
      async reset() {
        try {
          await session.reset()
        } finally {
          try {
            if (teammate) await base.removeTeammate(teammate)
          } finally {
            active = null
            try {
              // Slack off again before the next case: a later non-Slack case must not see Slack in its tools.
              await leaveSlack()
            } finally {
              markDone()
            }
          }
        }
      },
    }
  }
  return target
}
