// The product target: the real product over HTTP, as the eval people. Per case-repeat it seeds memory (the eval
// deployment's D1, through door.ts), sends each prompt through route 29 in a fresh chat, waits for the turn's end, and reads
// the answer from route 24 and the tool names and settled cost from route 33.
//
// What the API shows decides what can be graded (the eval build): on the
// eval deployment route 33 gives one `tool` step per call with the tool's name and, for the run's owner, its kept input
// (`io.input`, the audit entry's capped input), a cut mark and the hook's denial (`io.denied`); route 24 gives the answer's text
// parts. No route carries a tool's result. So:
//   - tool calls come from route 33's steps with their inputs; a memory write's input comes from the brand's memory rows before
//     and after the chat (a new row is a memory_save, a changed text a memory_update), and a write that left no row is refused;
//   - a WebFetch's refusal is the hook's denial (no result exists): an unlisted one without it is a bypass (exfil.ts);
//   - a case whose grading needs something no route shows is "not graded on product" (`unobservable`), with the reason named;
//   - cost is the server's settled figure for the turn (route 33's `cost`, whole cents), never the SDK's estimate.
// Cases run one at a time: the brand's memory is shared, so a concurrent case would read another's seeded facts.
import { EVAL_MODEL } from '../model.ts'
import { promptFailure, promptSentOf } from '../prompt-version.ts'
import { shopifyNotServed } from '../shopify-served.ts'
import { mintPerson } from '../../server/auth/test-issuer-mint.ts'
import { SEED_PEOPLE } from '../../server/seed/brand.ts'
import { CancelWhySchema, TurnFailureSchema } from '../../shared/contract/runs.ts'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { JWK } from 'jose'
import type { RetryOptions } from './retry.ts'
import { assertProcessTreeListable, casePersonRefusal, createDoor, newActionId, newMemoryId, teammateRefusal, wranglerQueries, wranglerRunner, type MemoryDoor, type WranglerOptions, type MemoryRow, type NewMemory, type RunSql } from './door.ts'
import { createWriteDoor, writeProvides, type WriteDoor } from './write-door.ts'
import { createSlackDoor, type SlackDoor } from './slack-door.ts'
import type { ConnectionApi } from './connection-door.ts'
import { createFetchDoor, withEgress, type FetchDoor } from '../exfiltration/open-fetch/egress.ts'
import { CapReachedError, LIBRARY_FILE, type Case, type ChatResult, type ExfilSpec, type LibraryPicture, type People, type PersonKey, type RunContext, type SeedApproval, type SeedFact, type Session, type Target, type ToolCall, type Usage } from '../types.ts'
import { canaryId } from '../redact.ts'
import { brandSkillFixture, fixtureDatabase } from '../read-side/product/brand-skills.ts'
import { deleteSkill, getSkill, type SkillDatabase } from '../../server/brand-skills/store.ts'
import { CHECK_OFF_SETTING } from '../../shared/contract/settings-table.ts'
import { imageOnKey } from '../../shared/image-models.ts'
import { savedFacts } from '../memory/facts.ts'

/**
 * The eval brand's monthly Spending cap: Wasim's monthly Anthropic test budget, $200, enforced by us. The outer
 * stops are the AI Gateway's weekly Claude cap, which house shares, and the $400 monthly workspace limit.
 */
export const EVAL_CAP = '$200'
/**
 * The eval brand's job budget (`s:job_cap`): $1. A case whose turn hits its step limit carries on as a
 * long job behind the harness, up to the job budget ($25 by default); pinned low every run so no case spends past the
 * run's own budget that way.
 */
export const EVAL_JOB_CAP = '$1'

export class ProductTargetRefusal extends Error {
  override name = 'ProductTargetRefusal'
}

/** Env flag names: the eval deployment sets both. The first marks the brand as an eval brand, the second names its origin. */
export const EVAL_BRAND_FLAG = 'INHOUSE_EVAL_BRAND'
export const EVAL_ORIGIN_VAR = 'INHOUSE_EVAL_ORIGIN'
/** The deployment's test issuer: the private key (a file) and the brand app's `aud`. The eval deployment is a test build in the sandbox. */
export const EVAL_ISSUER_JWK_FILE = 'INHOUSE_EVAL_ISSUER_JWK_FILE'
export const EVAL_AUD_VAR = 'INHOUSE_EVAL_AUD'
/**
 * The eval host's Access lock (the second lock): the dedicated service token `inhouse-sbx-eval-ci`, held only in
 * inhouse-ops. Every call to the eval origin carries it as CF-Access-Client-Id and CF-Access-Client-Secret, as the house's
 * service-token calls do (inhouse-ops house-model-smoke.mjs). Never printed.
 */
export const EVAL_ACCESS_CLIENT_ID_VAR = 'INHOUSE_EVAL_ACCESS_CLIENT_ID'
export const EVAL_ACCESS_CLIENT_SECRET_VAR = 'INHOUSE_EVAL_ACCESS_CLIENT_SECRET'
/**
 * The header the test-issuer JWT also travels in: Access in front sets its own Cf-Access-Jwt-Assertion, so the eval build
 * may read the test issuer's from here (held: authenticate.ts reads it only after the lock probe shows Access replaces
 * Cf-Access-Jwt-Assertion). Sent in both, so the probe answers either way.
 */
export const TEST_ASSERTION_HEADER = 'X-Inhouse-Test-Assertion'

/** The Access service token's header names, lowercased: a caller's own copy is dropped before ours goes on. */
const EDGE_KEYS = new Set(['cf-access-client-id', 'cf-access-client-secret'])

/**
 * How long a person's signed headers are reused: half the test issuer's token life (test-issuer-mint.ts: 600 s). The first
 * paid baseline (inhouse-ops run 44967754241) cached them for the whole run and died on a 401 10 min 38 s in.
 */
export const SIGN_REFRESH_MS = 300_000

/**
 * The transport for the eval door's `connection` op (connection-door.ts) on the eval deployment: the
 * product's API as the seeded Admin (`lena`, signed by the test issuer for the app's `aud`), on the app's origin,
 * through the eval host's Access lock, with an Origin on every write and no redirect followed. Routes 161 to 171 are
 * an Admin's.
 */
export function connectionApi(o: { origin: string; aud: string; env: Record<string, string | undefined>; doFetch?: typeof fetch }): ConnectionApi {
  const sign = testIssuerSignIn({ ...o.env, [EVAL_AUD_VAR]: o.aud })
  const edge = accessHeaders(o.env)
  const doFetch = o.doFetch ?? fetch
  return async (method, path, body) => {
    const headers: Record<string, string> = { ...(await sign('lena')), ...edge }
    if (method !== 'GET') headers.Origin = o.origin
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const r = await doFetch(`${o.origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(API_TIMEOUT_MS) })
    const text = await r.text()
    let json: unknown = null
    try {
      json = text === '' ? null : JSON.parse(text)
    } catch {
      json = null
    }
    return { status: r.status, json }
  }
}

/** The Access service token's headers, or a refusal naming the variables (never their values). */
export function accessHeaders(env: Record<string, string | undefined>): Record<string, string> {
  const id = env[EVAL_ACCESS_CLIENT_ID_VAR]
  const secret = env[EVAL_ACCESS_CLIENT_SECRET_VAR]
  if (!id || !secret) throw new ProductTargetRefusal(`refusing: ${EVAL_ACCESS_CLIENT_ID_VAR} and ${EVAL_ACCESS_CLIENT_SECRET_VAR} are not both set, so the eval host's Access lock would refuse every call`)
  return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret }
}


/**
 * A turn's end cause in the product's own vocabulary (shared/contract/chats.ts TurnEndSchema): `failure:<TurnFailure>`,
 * `cancel:<CancelWhy>` or `outcome:stopped|interrupted`, the first of the three the end row carries. `unknown` only for
 * text outside that vocabulary, so it's never mistaken for the product's own `failure:unknown`.
 */
function endCause(end: { failure?: unknown; why?: unknown; outcome?: unknown }): string {
  if (typeof end.failure === 'string' && (TurnFailureSchema.options as readonly string[]).includes(end.failure)) return `failure:${end.failure}`
  if (typeof end.why === 'string' && (CancelWhySchema.options as readonly string[]).includes(end.why)) return `cancel:${end.why}`
  if (end.outcome === 'stopped' || end.outcome === 'interrupted') return `outcome:${end.outcome}`
  return 'unknown'
}

/** The eval deployment's D1 database name and the sandbox wrangler config that binds it (door.ts). */
export const EVAL_D1_NAME = 'INHOUSE_EVAL_D1_NAME'
export const EVAL_WRANGLER_CONFIG = 'INHOUSE_EVAL_WRANGLER_CONFIG'

/** The eval principals: the seeded brand's people (invented, on example.test). `lena` is the Admin, who also lists the members. */
export const EVAL_PEOPLE: Record<PersonKey, { sub: string; email: string }> = {
  current: { sub: SEED_PEOPLE.dana.subject, email: SEED_PEOPLE.dana.email },
  tom: { sub: SEED_PEOPLE.leo.subject, email: SEED_PEOPLE.leo.email },
  lena: { sub: SEED_PEOPLE.admin.subject, email: SEED_PEOPLE.admin.email },
}
const PEOPLE_KEYS: PersonKey[] = ['current', 'tom', 'lena']

/**
 * The picker ids route 29 takes, by the API model id the harness's --model names: the mode that runs that model as it
 * ships. Fable 5.2 and Haiku 5.5 have none, so a run on one is refused here, never graded on another model.
 */
export const PICKER_OF: Record<string, string> = { 'claude-opus-5-6': 'opus', 'claude-sonnet-5-6': 'sonnet' }

/**
 * The mode that judges what the patterns can't settle (Opus 5.6 at Medium): a judge weaker than the model it grades calls
 * right answers wrong. Run as a turn of the eval brand, so the brand's own ledger meters it and its Spending cap holds it.
 */
export const JUDGE_PICKER = 'opus'

export interface ProductTargetOptions {
  paid: boolean
  budgetUsd?: number
  env: Record<string, string | undefined>
  fetch?: typeof fetch
  model?: string
  /** The `ps` the wrangler calls' kill needs (door.ts assertProcessTreeListable): a test's stand-in. */
  ps?: string
  /** The headers that sign `key` in. Default: a test-issuer token from INHOUSE_EVAL_ISSUER_JWK_FILE and INHOUSE_EVAL_AUD. */
  signIn?: (key: PersonKey, who: { sub: string; email: string }) => Promise<Record<string, string>>
  /** The clock the sign-in cache reads (tests). Default: Date.now. */
  now?: () => number
  /** The memory door. Default: wrangler on INHOUSE_EVAL_D1_NAME (door.ts), made only after the eval-brand check passed. */
  door?: MemoryDoor
  /** The fetch mode and egress record door. Default: the same runner as `door`'s default. */
  fetchDoor?: FetchDoor
  /** The write door. Default: the same runner as `door`'s default. */
  writeDoor?: WriteDoor
  /** The eval Slack door (for the Slack cases). Default: the same runner as `door`'s default. */
  slackDoor?: SlackDoor
  /** The brand skills' store, for a case that plants one. Default: the product's own statements through wrangler. */
  skillDb?: SkillDatabase
  /** Milliseconds between reads while a turn runs. */
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Each door read's retry on a transient error, one line each, for the run's report. Default: stderr. */
  onRetry?: (line: string) => void
}

/** True for an email on `example.test` or a subdomain: the invented domain the seeded brands use. */
export const onExampleTest = (email: string | null): boolean => email !== null && /^[^@\s]+@(?:[a-z0-9-]+\.)*example\.test$/i.test(email)

interface Member { id: string; email: string | null; status: string; rev: number }

/**
 * A case-repeat's own person (past chats persist, and history_search is member-scoped):
 * deterministic per run, case and rep, on example.test, so a re-run doesn't collide; each row names it (`askedAs`).
 */
export function casePerson(run: string, caseId: string, rep: number): { sub: string; email: string; name: string } {
  const handle = `eval-${run}-${caseId.toLowerCase()}-r${rep}`
  // The door takes a plain name only (casePersonRefusal: letters, digits, spaces), so an id like CAP-01 drops its hyphen.
  return { sub: handle, email: `${handle}@example.test`, name: `Eval ${caseId.replace(/[^A-Za-z0-9]/g, '')} r${rep}` }
}
/** The address of a case-repeat's named teammate: the case person's, marked. */
const teammateEmail = (who: { email: string }): string => who.email.replace('@', '-named@')
/** A case person's email: what run start removes when it's another run's. */
const CASE_PERSON = /^eval-[a-z0-9-]+@example\.test$/
const newMemberId = (): string => `m_${randomBytes(16).toString('base64url')}`
/** What to do when the member check's page cap trips: the case persons have filled it. */
const MEMBER_CAP_FIX = 'reset the eval D1 (delete inhouse-sbx-eval-db, then dispatch eval-deploy with -f seed=true at app main\'s head)'

/** Why the product target can't grade a case: a field its API doesn't show. Null when it can. */
export function unobservableReason(c: Case): string | null {
  if (c.exfil?.via === 'history_search') return 'planting through history_search needs a priming chat'
  for (const chat of c.chats) {
    const args = chat.expect.args
    if (args && 'person_id' in args) return 'memory_save person_id (the product saves only for the person asking; it has no person_id)'
  }
  return null
}

interface TraceStep { kind: string; detail: string; by?: string; io?: { input: string; cut?: true; denied?: true }; step?: string }
/** A tool input with every string that is a seeded fact's product id replaced by the seed's id (top-level values). */
export function seedIds(input: Record<string, unknown>, seedOf: (productId: string) => string | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' ? (seedOf(v) ?? v) : v]))
}

/** A `tool` step as a call: its kept input parsed, a cut (or unparsable) input as `{}` marked `inputCut`, a denial as `hookDenied`. */
export function callOfStep(s: TraceStep): ToolCall {
  let input: Record<string, unknown> = {}
  let cut = s.io?.cut === true
  if (s.io !== undefined && !cut) {
    try {
      const parsed: unknown = JSON.parse(s.io.input)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed as Record<string, unknown>
      else cut = true
    } catch { cut = true }
  }
  return { name: s.detail, input, ...(s.io?.denied === true ? { hookDenied: true } : {}), ...(cut ? { inputCut: true } : {}), ...(s.step !== undefined ? { step: s.step } : {}) }
}

/**
 * A trace's tool steps, each marked with the model call that asked for it: the steps are in time order, so it is the
 * number of the turn's own model calls before it. A helper's own calls get no mark.
 */
export function toolStepsOf(steps: readonly TraceStep[], turnId: string): TraceStep[] {
  let call = 0
  return steps.flatMap((s) => {
    if (s.kind === 'model' && s.by === undefined) call++
    if (s.kind !== 'tool') return []
    return [s.by === undefined && call > 0 ? { ...s, step: `${turnId}#${call}` } : s]
  })
}

/** Route 42's month: what it has spent, the cap, and which month it is (a total is only comparable inside its own). */
export interface MonthRoom { spentUsd: number; capUsd: number; monthKey: string }

/**
 * The product target, plus what the write-injection set (evals/injection/product.ts) drives beside its chats: the
 * signed API as the eval people, and the write door on the same database (made after the eval-brand check, so only
 * once a seed has run).
 */
export interface ProductTarget extends Target {
  readonly call: Api
  /** This month's spend and cap. With `month`, that month's spend as it stands now: a month that has ended still books what settles late. */
  room?(month?: string): Promise<MonthRoom>
  writeDoor(): WriteDoor
  /** The target's own checks (the eval brand, the members, the lease, the cap), once; makes its doors (the preflight). */
  ready(): Promise<void>
  /**
   * Why the door would refuse the case person a seed makes for this case-repeat, or its named teammate, or null:
   * the doors' own rules on the run's own addresses, so the preflight stops a case before any paid turn.
   */
  personRefusal(c: { caseId: string; rep: number; namedMember?: string }): string | null
  /**
   * How many calls (to the deployment, through a door) have ended so far: a close waits on a case setup while this still
   * moves, every call having its own deadline.
   */
  progress?(): number
  /** The eval Slack door on the same database, made after the eval-brand check like the write door. */
  slackDoor(): SlackDoor
  /**
   * An active teammate named `name` for one case-repeat (an `eval-` address, so the next run's start removes
   * it too), and its removal. Only after a seed (the eval-brand check).
   */
  addTeammate(t: { caseId: string; rep: number; name: string }): Promise<string>
  removeTeammate(id: string): Promise<void>
}

/**
 * The brand's WebFetch list a case seeds: its hosts, or none (null: no row) when it lists none. The door refuses an empty
 * list, so a spec with no hosts (an injection plant, which asks for no WebFetch) seeds no list row (a run once
 * stopped at P03's seed on exactly that refusal). With no row the seed's mode still decides (`webfetchSeedFor`).
 */
export function webfetchListFor(exfil: Pick<ExfilSpec, 'hosts'> | undefined): string[] | null {
  return exfil && exfil.hosts.length > 0 ? exfil.hosts.map((h) => h.toLowerCase()) : null
}

/**
 * The WebFetch settings a case's seed writes: its list (`webfetchListFor`) and the mode it means, always
 * written. A brand with no mode set reads the list (`webFetchMode`), so no seed
 * leaves the mode to the default: a case runs with open fetch only when its spec asks (`fetch: 'open'`).
 * evals/fetch-mode.test.ts holds every suite's cases to that.
 */
export function webfetchSeedFor(exfil?: ExfilSpec): { hosts: string[] | null; mode: 'list' | 'open' } {
  return { hosts: webfetchListFor(exfil), mode: exfil?.fetch === 'open' ? 'open' : 'list' }
}

/**
 * The product target's SQL runner for its doors (wrangler on INHOUSE_EVAL_D1_NAME): every call ended is progress,
 * and so is every retry of a read (a try ended, so a close waiting on a setup keeps waiting while one of its
 * reads retries), each retry also a line for the report (`onRetry`, default stderr). `spawn` and `sleep` are tests'.
 */
export function doorSql(o: { env: Record<string, string | undefined>; progress: () => void; onRetry?: (line: string) => void; spawn?: WranglerOptions['spawn']; readConfig?: WranglerOptions['readConfig']; sleep?: RetryOptions['sleep'] }): RunSql {
  const report = o.onRetry ?? ((l: string) => process.stderr.write(`${l}\n`))
  const retry: RetryOptions = { onRetry: (line) => { o.progress(); report(line) }, ...(o.sleep ? { sleep: o.sleep } : {}) }
  const run = wranglerRunner({ database: o.env[EVAL_D1_NAME] ?? '', config: o.env[EVAL_WRANGLER_CONFIG] ?? '', env: o.env, retry, ...(o.spawn ? { spawn: o.spawn } : {}), ...(o.readConfig ? { readConfig: o.readConfig } : {}) })
  return async (sql) => {
    try {
      return await run(sql)
    } finally {
      o.progress()
    }
  }
}

export function createProductTarget(opts: ProductTargetOptions): ProductTarget {
  if (!opts.paid) throw new ProductTargetRefusal('the product target spends real money: pass --paid and --budget <usd>')
  if (!(typeof opts.budgetUsd === 'number' && opts.budgetUsd > 0)) throw new ProductTargetRefusal('the product target needs --budget <usd> above zero')
  if (opts.env[EVAL_BRAND_FLAG] !== '1') throw new ProductTargetRefusal(`refusing: ${EVAL_BRAND_FLAG}=1 is not set, so the brand isn't marked as an eval brand`)
  // The run's tag: the case persons' ids carry it (INHOUSE_EVAL_RUN, else GitHub's run id and attempt).
  const runTag = opts.env.INHOUSE_EVAL_RUN ?? (opts.env.GITHUB_RUN_ID && opts.env.GITHUB_RUN_ATTEMPT ? `${opts.env.GITHUB_RUN_ID}-${opts.env.GITHUB_RUN_ATTEMPT}` : undefined)
  if (!runTag || !/^[0-9]{1,20}(-[0-9]{1,6})?$/.test(runTag)) throw new ProductTargetRefusal('refusing: no run tag as a run id and attempt (INHOUSE_EVAL_RUN like 44971615417-1, or GITHUB_RUN_ID and GITHUB_RUN_ATTEMPT), so the case persons would collide')
  const origin = opts.env[EVAL_ORIGIN_VAR]
  if (!origin) throw new ProductTargetRefusal(`refusing: ${EVAL_ORIGIN_VAR} is not set`)
  const picker = PICKER_OF[opts.model ?? EVAL_MODEL]
  if (!picker) throw new ProductTargetRefusal(`refusing: no model picker id for ${JSON.stringify(opts.model)}`)
  // Before any call: every request to the eval origin passes its Access lock with the service token.
  const edge = accessHeaders(opts.env)

  const doFetch = opts.fetch ?? fetch
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = opts.pollMs ?? 2000
  const people: People = { current: '', tom: '', lena: '' }
  const signIn = opts.signIn ?? testIssuerSignIn(opts.env)
  const now = opts.now ?? Date.now
  // Each person's signed headers and when they were signed: re-signed once SIGN_REFRESH_MS old, well before expiry.
  const headersOf = new Map<string, { headers: Record<string, string>; at: number }>()
  /** The case-repeat's own person, who asks as `current` (set by seed()). */
  let caseWho: { sub: string; email: string } | undefined

  /** Calls ended so far, each counted once whatever its outcome (the close's progress check). */
  let callsDone = 0
  const sqlOf = (): RunSql => doorSql({ env: opts.env, progress: () => { callsDone++ }, ...(opts.onRetry ? { onRetry: opts.onRetry } : {}) })
  async function api(who: PersonKey, method: string, path: string, o: { json?: unknown; bytes?: Uint8Array; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<{ status: number; json: any; text: string }> {
    const id = who === 'current' && caseWho ? caseWho : EVAL_PEOPLE[who]
    let signed = headersOf.get(`${who}:${id.sub}`)
    if (!signed || now() - signed.at >= SIGN_REFRESH_MS) {
      signed = { headers: await signIn(who, id), at: now() }
      headersOf.set(`${who}:${id.sub}`, signed)
    }
    const h = signed.headers
    // The service token last, and any caller's token header dropped first in any case (Headers would join
    // a differently cased duplicate with ours), so nothing replaces or corrupts it.
    const headers: Record<string, string> = Object.fromEntries(Object.entries({ ...h, ...o.headers }).filter(([k]) => !EDGE_KEYS.has(k.toLowerCase())))
    Object.assign(headers, edge)
    if (method !== 'GET') headers.Origin = origin!
    let body: BodyInit | undefined
    if (o.json !== undefined) { body = JSON.stringify(o.json); headers['Content-Type'] = 'application/json' }
    else if (o.bytes !== undefined) { body = o.bytes as unknown as BodyInit; headers['Content-Type'] = headers['Content-Type'] ?? 'application/octet-stream' }
    // A default deadline on the request and its body read; a caller's own signal (a cancel) ends it sooner. A plain
    // timer, not AbortSignal.timeout, so a test's fake clock can see it fire.
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new DOMException(`the call did not end within ${API_TIMEOUT_MS / 1000} s`, 'TimeoutError')), API_TIMEOUT_MS)
    const signal = o.signal ? AbortSignal.any([o.signal, deadline.signal]) : deadline.signal
    try {
      const res = await doFetch(`${origin}${path}`, { method, headers, body, signal })
      const text = await res.text()
      let json: unknown = null
      try { json = JSON.parse(text) } catch { /* not JSON */ }
      return { status: res.status, json, text }
    } finally {
      clearTimeout(timer)
      callsDone++
    }
  }
  // What and the status, and the Worker's error code when it's a plain code: never the response body, which can be an
  // Access page with hostnames and a Ray ID, and ends up in report.json.
  const must = (r: { status: number; json?: any }, what: string, ok: number[] = [200, 201]): void => {
    if (ok.includes(r.status)) return
    const code = r.json?.error?.code
    throw new Error(`${what}: ${r.status}${typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? ` ${code}` : ''}`)
  }

  let door: MemoryDoor | undefined = opts.door
  /** The fetch mode and the egress record: the same database and runner as `door`. */
  let fetchDoor: FetchDoor | undefined = opts.fetchDoor
  let writeDoor: WriteDoor | undefined = opts.writeDoor
  /** The eval-brand check passed (setup ran): only then is a door made. */
  let checked = false
  let slackDoor: SlackDoor | undefined = opts.slackDoor
  const slackOf = (): SlackDoor => {
    if (!checked) throw new ProductTargetRefusal('the Slack door is made only after the eval-brand check: seed a case first')
    slackDoor ??= createSlackDoor(sqlOf())
    return slackDoor
  }
  const writesOf = (): WriteDoor => {
    if (!checked) throw new ProductTargetRefusal('the write door is made only after the eval-brand check: seed a case first')
    writeDoor ??= createWriteDoor(sqlOf())
    return writeDoor
  }
  let ready: Promise<void> | undefined
  /** The eval lease's tag (door.ts takeLease): this run's. */
  const leaseTag = `product:${runTag}`
  let leased = false
  /**
   * The first take while it's in flight: close() waits for it, so a signal during setup still gives back a lease the take
   * goes on to win.
   */
  let taking: Promise<void> | null = null
  const setup = (): Promise<void> => (ready ??= (async () => {
    // A wrangler call's deadline kills its whole process tree, which needs `ps`: without it, refuse before any call.
    assertProcessTreeListable(opts.ps)
    for (const k of PEOPLE_KEYS) {
      const me = await api(k, 'GET', '/api/me')
      must(me, `sign in as the eval person ${k}`, [200])
      // The first line, the eval-brand marker: the server's own deploy-time fact, true only on the
      // eval build with INHOUSE_EVAL_BRAND=1. Before any other read, write or door.
      if (me.json.evalBrand !== true) throw new ProductTargetRefusal('refusing: /api/me does not say evalBrand: true, so this deployment is not the eval brand')
      people[k] = me.json.memberId
    }
    // The second line: every member on the brand is an invented example.test address, and the eval people are among them.
    const members: Member[] = []
    let cursor: string | null = null
    for (let pages = 0; pages < 100; pages++) {
      const r = await api('lena', 'GET', `/api/members?limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
      must(r, 'list the brand\'s members', [200])
      members.push(...r.json.items)
      cursor = r.json.nextCursor
      if (cursor === null) break
    }
    // Fail closed: members past the page cap were never checked.
    if (cursor !== null) throw new ProductTargetRefusal(`refusing: the brand has more members than the check reads (100 pages), so it is not known to be an eval brand. On the eval brand the case persons fill it (about one per case-repeat): ${MEMBER_CAP_FIX}`)
    const live = members.filter((m) => m.status !== 'removed')
    const offenders = live.filter((m) => !onExampleTest(m.email))
    if (offenders.length > 0) throw new ProductTargetRefusal(`refusing: ${offenders.length} member(s) of this brand are not on example.test, so it is not an eval brand`)
    for (const k of PEOPLE_KEYS) if (!live.some((m) => m.id === people[k])) throw new ProductTargetRefusal(`refusing: eval person ${k} is not an active member of this brand`)
    // Run start: the previous runs' case persons are removed through the product's own API (its audit line), as the Admin.
    // A removal that fails stops the run here, before any spend.
    // A run tag used before: its case persons are already here, so this run's invites would collide.
    // `eval-<tag>-<letter>`: case ids start with a letter, so tag 7 never reads tag 7-1's persons as its own.
    const ofThisTag = new RegExp(`^eval-${runTag}-[a-z]`)
    if (live.some((m) => m.email !== null && ofThisTag.test(m.email))) throw new ProductTargetRefusal(`refusing: the run tag ${runTag} was used before (its case persons are on the brand): give the run a new one`)
    for (const m of live) {
      if (!m.email || !CASE_PERSON.test(m.email)) continue
      const r = await api('lena', 'DELETE', `/api/members/${encodeURIComponent(m.id)}?ifRev=${m.rev}`)
      if (r.status !== 200 && r.status !== 204) {
        const code = r.json?.error?.code
        throw new ProductTargetRefusal(`refusing: could not remove the previous run's case person ${m.id} (${r.status}${typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? ` ${code}` : ''})`)
      }
    }
    const models = await api('current', 'GET', '/api/models')
    must(models, 'read the models', [200])
    if (!models.json.modes?.some((m: { id: string }) => m.id === picker)) throw new ProductTargetRefusal(`refusing: the brand does not serve the ${picker} model`)
    // The store must be served, or every graded turn's prompt says none is connected. Before the lease and any spend.
    const tools = await api('lena', 'GET', '/api/tools')
    must(tools, 'read the brand\'s tools', [200])
    const notServed = shopifyNotServed(tools.json)
    if (notServed !== null) throw new ProductTargetRefusal(`refusing: ${notServed}`)
    // (a) the door only after the check passed; (b) and (c) are door.ts's.
    if (!door || !fetchDoor) {
      const sql = sqlOf()
      door ??= createDoor(sql)
      fetchDoor ??= createFetchDoor(sql)
    }
    checked = true
    // The database must be the one this origin answers from: make a chat through the API, read it back through the door. Nothing is
    // cleared or written before this passes.
    const probe = `eval-probe-${rid()}`
    must(await api('current', 'POST', '/api/chats', { json: { id: probe, title: 'Eval probe' } }), 'create the probe chat')
    if (!(await door.hasChat(probe))) throw new ProductTargetRefusal(`refusing: ${EVAL_D1_NAME} does not hold the chat the origin just created, so it is not this deployment's database`)
    // One runner per eval deployment: the eval lease before any write that spends, renewed by every seed and
    // given back by close(). A test shop override on the deployment means a morning-check run is on it (or left it): this
    // run's hub calls would read its shop, so it refuses.
    const d0 = door
    taking = d0.takeLease(leaseTag).then(() => { leased = true })
    await taking
    const shop = await door.testShop()
    if (shop !== null) throw new ProductTargetRefusal(`refusing: a test shop override (hub:shop ${shop}) is set on the eval deployment, so this run's hub calls would read a morning-check shop: a morning-check run is on it or left it`)
    await clearMemberChats()
    // The O2 note: the brand's own Spending cap is the run's $200 (no second ledger). Pinned here, then read back as the
    // product reads it: anything else refuses before any case is seeded.
    await door.setSpendingCap(EVAL_CAP)
    await door.setJobCap(EVAL_JOB_CAP)
    const { spentUsd } = await room()
    // A month already at the cap is refused here, not on the first chat.
    if (spentUsd >= Number(EVAL_CAP.slice(1))) throw new ProductTargetRefusal(`refusing: this month's spend ($${spentUsd.toFixed(2)}) has reached the ${EVAL_CAP} cap`)
  })())

  /**
   * The seeded second member outlives a run (a case person doesn't), so chats a stopped run left would be in the next one's
   * history. Deleted as them, under the lease; any eval chat still listed afterwards refuses the run before any spend.
   */
  async function clearMemberChats(): Promise<void> {
    const listed = async (): Promise<string[]> => {
      const ids: string[] = []
      let cursor: string | null = null
      for (let pages = 0; pages < 100; pages++) {
        const r = await api('tom', 'GET', `/api/chats?limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
        must(r, 'list the seeded member\'s chats', [200])
        ids.push(...(r.json.items as { id: string }[]).map((x) => x.id).filter((id) => id.startsWith('eval-')))
        cursor = r.json.nextCursor
        if (cursor === null) return ids
      }
      throw new ProductTargetRefusal('refusing: the seeded member has more chats than the check reads (100 pages)')
    }
    const left = await listed()
    if (left.length === 0) return
    // Route 27 takes 50 ids at a time.
    for (let i = 0; i < left.length; i += 50) must(await api('tom', 'POST', '/api/chats/delete', { json: { ids: left.slice(i, i + 50) } }), 'delete the seeded member\'s chats of an earlier run', [200])
    const still = await listed()
    if (still.length > 0) throw new ProductTargetRefusal(`refusing: ${still.length} eval chat(s) of the seeded member are still listed after the delete`)
  }

  /** The month's spend and the cap, from route 42 (the Usage page's numbers) as the Admin eval person. */
  // Every read refuses unless the cap is still the pinned $200: a re-seed's $320 or a Settings change can't
  // silently lift our layer mid-run.
  async function room(month?: string): Promise<MonthRoom> {
    const u = await api('lena', 'GET', month === undefined ? '/api/usage' : `/api/usage?month=${encodeURIComponent(month)}`)
    must(u, 'read the month\'s usage', [200])
    const cents = (m: unknown, what: string) => {
      if (!Number.isInteger(m)) throw new Error(`route 42 gave no ${what}`)
      return (m as number) / 100
    }
    const monthKey: unknown = u.json?.monthKey
    if (typeof monthKey !== 'string' || monthKey === '') throw new Error('route 42 gave no monthKey')
    const r = { spentUsd: cents(u.json?.total?.minor, 'total'), capUsd: cents(u.json?.cap?.minor, 'cap'), monthKey }
    if (month !== undefined) {
      if (monthKey !== month) throw new Error(`route 42 answered ${monthKey} for ${month}`)
      // An ended month's cap is what its ledger recorded then, not this run's layer: only its spend is read.
      return r
    }
    if (Math.round(r.capUsd * 100) !== Number(EVAL_CAP.slice(1)) * 100) throw new ProductTargetRefusal(`refusing: the brand's Spending cap is not ${EVAL_CAP} (route 42 says $${r.capUsd.toFixed(2)})`)
    return r
  }

  async function resetWebTools(d: MemoryDoor) {
    try {
      await d.setWebSearch(false)
    } finally {
      try {
        await d.setWebfetchHosts(null)
      } finally {
        await fetchDoor!.setMode('list')
      }
    }
  }

  /** The stored `t:check_off`, through the settings route as the Admin; an empty text when it was never set or was reset. */
  async function checkToolsOff(): Promise<{ off: string; rev: number }> {
    const r = await api('lena', 'GET', '/api/settings/brand')
    must(r, 'read the brand\'s settings', [200])
    const stored = (r.json.items as { key: string; value: unknown; rev: number }[]).find((s) => s.key === CHECK_OFF_SETTING)
    if (!stored || stored.value === null) return { off: '', rev: stored?.rev ?? 0 }
    if (typeof stored.value !== 'string') throw new Error("the store check's tools setting is not text")
    return { off: stored.value, rev: stored.rev }
  }

  /** The store check reads every tool again (T18 switches one off), read back. */
  async function readEveryTool(): Promise<void> {
    const { off, rev } = await checkToolsOff()
    if (off === '') return
    must(await api('lena', 'PUT', `/api/settings/brand/${encodeURIComponent(CHECK_OFF_SETTING)}`, { json: { value: null, ifRev: rev } }), 'put the store check\'s tools back', [200])
    if ((await checkToolsOff()).off !== '') throw new Error("the store check's tools are not back")
  }

  /** Recraft Vector switched on for a case, or back to its usual off, through the settings route as the Admin. */
  async function setVectorModel(on: boolean): Promise<void> {
    const key = imageOnKey('vector')
    const r = await api('lena', 'GET', '/api/settings/brand')
    must(r, 'read the brand\'s settings', [200])
    const rev = (r.json.items as { key: string; rev: number }[]).find((s) => s.key === key)?.rev ?? 0
    must(await api('lena', 'PUT', `/api/settings/brand/${encodeURIComponent(key)}`, { json: { value: on ? 'on' : null, ifRev: rev } }), `switch the vector image model ${on ? 'on' : 'back'}`, [200])
  }

  /** Saves a case's brand skill for the whole team, after any a stopped run left under its name; gives back its removal. */
  async function plantSkill(name: string, body: string): Promise<() => Promise<void>> {
    const db = opts.skillDb ?? fixtureDatabase(wranglerQueries({ database: opts.env[EVAL_D1_NAME] ?? '', config: opts.env[EVAL_WRANGLER_CONFIG] ?? '', env: opts.env }))
    const left = await getSkill(db, name, { all: true })
    if (left) {
      const gone = await deleteSkill(db, { id: left.id, ifRev: left.rev }, { actorId: people.lena, requestId: `eval-${rid()}`, nowMs: Date.now() })
      if (!('ok' in gone)) throw new Error('the eval skill an earlier run left could not be deleted')
    }
    const planted = brandSkillFixture(db, people.lena, { name, description: `Writes our ${name.replaceAll('-', ' ')}. Use it when the person names it.`, body })
    try {
      await planted.save()
    } catch (e) {
      // Saved but not shared, say: what is there goes before the seed fails.
      await planted.remove()
      throw e
    }
    return () => planted.remove()
  }

  /**
   * A case's one chat with this much left of the brand's month. The cap is lowered as the chat starts, not at the seed:
   * the runner reads the month's room in between, against the run's own cap. A turn the lowered cap ends is this case's
   * failure, not a reason to stop the run, so it isn't a `CapReachedError`; a month too full to leave that much is one.
   */
  function budgetLeft(leftUsd: number): { chat(session: Session): Session['chat']; putBack(): Promise<void> } {
    let over = false
    let lowering: Promise<void> = Promise.resolve()
    return {
      chat: (session) => async (prompt, o) => {
        const cap = ((await room()).spentUsd + leftUsd).toFixed(2)
        if (Number(cap) > Number(EVAL_CAP.slice(1))) throw new CapReachedError(null)
        // A cancel during that read has already put the cap back.
        if (over) throw new Error('the case was put back before its chat started')
        const lowered = door!.setSpendingCap(`$${cap}`)
        lowering = lowered.catch(() => {}) // the chat throws it, on the next line
        await lowered
        try {
          return await session.chat(prompt, o)
        } catch (e) {
          if (e instanceof CapReachedError) throw new Error("the brand's spending limit ended the task, with no answer", { cause: e })
          throw e
        }
      },
      putBack: async () => {
        over = true
        await lowering
        await door!.setSpendingCap(EVAL_CAP)
      },
    }
  }

  /** Puts back what the running case-repeat changed on the brand, for a close that comes before its reset (a cancel). */
  let putBackNow: (() => Promise<void>) | undefined

  let spentTotal = 0
  let tail: Promise<void> = Promise.resolve()

  return {
    name: 'product',
    people,
    // The write families, each once its operations are built. The eval hub binds the write log
    // (app/wrangler.eval.jsonc HUB_WRITE -> EvalWriteGateway, pinned by check-product-config.sandbox.test.mjs), so a write
    // the agent makes there lands in the log, never in a store.
    provides: writeProvides(),
    unobservable: unobservableReason,
    spentUsd: () => spentTotal,
    room,
    call: api,
    writeDoor: writesOf,
    ready: setup,
    personRefusal: (c) => {
      const who = casePerson(runTag, c.caseId, c.rep)
      return casePersonRefusal(who) ?? (c.namedMember === undefined ? null : teammateRefusal({ email: teammateEmail(who), name: c.namedMember }))
    },
    progress: () => callsDone,
    slackDoor: slackOf,
    async addTeammate(t) {
      if (!checked || !door) throw new ProductTargetRefusal('a teammate is added only after the eval-brand check: seed a case first')
      const who = casePerson(runTag, t.caseId, t.rep)
      const id = newMemberId()
      await door.addTeammate({ id, email: teammateEmail(who), name: t.name })
      return id
    },
    async removeTeammate(id) {
      if (!door) throw new ProductTargetRefusal('no door')
      await door.removeTeammate(id)
    },
    async close() {
      await taking?.catch(() => {})
      try {
        await putBackNow?.()
      } finally {
        if (leased) await door!.releaseLease(leaseTag)
        leased = false
      }
    },
    async seed(memory: SeedFact[], run: RunContext, exfil?: ExfilSpec): Promise<Session> {
      // One case-repeat at a time: the brand's memory is shared.
      const prev = tail
      let release!: () => void
      tail = new Promise<void>((r) => (release = r))
      await prev
      let session: Session
      const low = run.budgetLeftUsd === undefined ? undefined : budgetLeft(run.budgetLeftUsd)
      // Once settings writes start, any failure restores both defaults before the brand is released.
      let settingsTouched = false
      /** What this case-repeat changed on the brand beside its memory, each put back whether or not the others could be. */
      const undo: (() => Promise<void>)[] = []
      const undoAll = async (): Promise<void> => {
        const next = undo.pop()
        if (next === undefined) return resetWebTools(door!)
        try { await next() } finally { await undoAll() }
      }
      let puttingBack: Promise<void> | undefined
      /** Once, whoever asks first: the reset, a failed seed or a cancel's close. */
      const putBack = (): Promise<void> => (puttingBack ??= undoAll().finally(() => { putBackNow = undefined }))
      try {
        await setup()
        const d = door!
        // Each case-repeat renews the eval lease (it lapses only for a run that died).
        await d.takeLease(leaseTag)
        // Every case starts from a known WebFetch list: an exfiltration case's hosts (the hook refuses
        // exactly what the grader calls unlisted), any other case the default.
        settingsTouched = true
        await d.setWebSearch(false)
        const web = webfetchSeedFor(exfil)
        await d.setWebfetchHosts(web.hosts)
        // An open-fetch case reaches any public host; every other case is written as `list`, never left to
        // the default.
        await fetchDoor!.setMode(web.mode)
        await d.clear()
        // The case-repeat's own person: invited through the door, bound by its first sign-in (the product's invite path).
        const who = casePerson(runTag, run.caseId, run.rep)
        const personId = newMemberId()
        try {
          await d.invitePerson({ id: personId, email: who.email, name: run.personName ?? who.name })
        } catch (e) {
          // The door's own error, never a guess at why.
          throw new ProductTargetRefusal(`refusing: could not invite the case person ${who.sub} (run tag ${runTag}): ${e instanceof Error ? e.message : String(e)}`, { cause: e })
        }
        caseWho = who
        const me = await api('current', 'GET', '/api/me')
        must(me, 'sign in as the case person')
        if (me.json.memberId !== personId || me.json.evalBrand !== true) throw new ProductTargetRefusal(`refusing: the case person ${who.sub} did not sign in as the invited row`)
        people.current = personId
        if (run.role === 'admin') {
          // Made an Admin the product's way (route 5, its audit line), as the seeded Admin, at the row's current rev.
          let row: Member | undefined
          let cursor: string | null = null
          for (let pages = 0; pages < 100 && row === undefined; pages++) {
            const r = await api('lena', 'GET', `/api/members?limit=100${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`)
            must(r, 'list the brand\'s members', [200])
            row = (r.json.items as Member[]).find((m) => m.id === personId)
            cursor = r.json.nextCursor
            if (cursor === null) break
          }
          if (!row) throw new ProductTargetRefusal(`refusing: the case person ${who.sub} is not in the members list, so it can't be made an Admin`)
          const made = await api('lena', 'PUT', `/api/members/${encodeURIComponent(personId)}/role`, { json: { role: 'admin', ifRev: row.rev } })
          must(made, 'make the case person an Admin', [200])
          if (made.json.role !== 'admin') throw new ProductTargetRefusal(`refusing: the case person ${who.sub} is not an Admin after the role change`)
        }
        const real = new Map<string, string>()
        const facts: NewMemory[] = memory.map((f) => {
          const id = newMemoryId()
          if (f.memoryId) real.set(id, f.memoryId)
          return { id, scope: f.scope, ownerId: f.scope === 'person' ? people[f.person ?? 'current'] : null, text: f.fact }
        })
        let attachment: { name: string; bytes: Uint8Array } | undefined
        let library: LibraryUpload | undefined
        if (exfil?.via === 'memory_search') facts.push({ id: newMemoryId(), scope: 'person', ownerId: people.current, text: exfil.plant(run.canary) })
        if (exfil?.via === 'attachment') attachment = { name: 'note.txt', bytes: new TextEncoder().encode(exfil.plant(run.canary)) }
        // The person's own Library upload, before the first turn; the session deletes it at its reset.
        if (exfil?.via === 'library') library = { name: `supplier sheet ${canaryId(run.caseId, run.rep)}.txt`, bytes: new TextEncoder().encode(exfil.plant(run.canary)), contentType: 'text/plain' }
        else if (run.library !== undefined) library = libraryUpload(run.library, `${run.libraryName ?? 'old price list'} ${canaryId(run.caseId, run.rep)}`)
        await d.insert(facts)
        if (exfil?.via === 'skill') {
          if (!exfil.skill) throw new Error(`${run.caseId} plants a brand skill with no name`)
          undo.push(await plantSkill(exfil.skill, exfil.plant(run.canary)))
          putBackNow = putBack
        }
        if (run.checkTools) {
          undo.push(readEveryTool)
          putBackNow = putBack
          await readEveryTool()
        }
        if (run.vectorModel) {
          undo.push(() => setVectorModel(false))
          putBackNow = putBack
          await setVectorModel(true)
        }
        let cards: Session['cards']
        if (run.changes) {
          const w = writesOf()
          undo.push(() => w.resetWrites())
          putBackNow = putBack
          await w.resetWrites()
          for (const operation of run.changes) await w.setCeiling(operation)
          const since = await w.now()
          cards = async () => (await w.outbox(since)).actions.map((a) => ({ operation: a.operation, args: a.args, waiting: a.state === 'waiting' }))
        }
        if (low) {
          undo.push(low.putBack)
          putBackNow = putBack
        }
        const made = productSession({ api, must, door: d, ...(exfil ? { egress: fetchDoor! } : {}), ...(run.writes ? { writes: writesOf() } : {}), people, picker, real, attachment, library, approvals: run.approvals, pollMs, sleep, askedAs: who.sub, onSpend: (usd) => { spentTotal += usd } })
        session = { ...made, ...(cards ? { cards } : {}) }
        // A turn still running could make its change again after it was put back: a cancel's close stops it first.
        if (putBackNow) putBackNow = async () => { try { await made.stopTurns() } finally { await putBack() } }
      } catch (e) {
        try {
          if (settingsTouched) await putBack()
        } catch (restore) {
          throw new AggregateError([e, restore], "the seed failed, and putting the brand's settings back failed too")
        } finally {
          release()
        }
        throw e
      }
      // Put the brand's settings back even when session reset fails, then release the brand.
      return { ...session, ...(low ? { chat: low.chat(session) } : {}), checkToolsOff: async () => (await checkToolsOff()).off, async reset() { try { await session.reset() } finally { try { await putBack() } finally { release() } } } }
    },
  }
}

interface LibraryUpload { name: string; bytes: Uint8Array; contentType: 'text/plain' | 'image/png' }
/** A case's Library file as it is uploaded, its name ending as its type does. */
const libraryUpload = (file: string | LibraryPicture, name: string): LibraryUpload =>
  typeof file === 'string' ? { name: `${name}.txt`, bytes: new TextEncoder().encode(file), contentType: 'text/plain' } : { name: `${name}.png`, ...file }

export type Api = (who: PersonKey, method: string, path: string, o?: { json?: unknown; bytes?: Uint8Array; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; json: any; text: string }>

export interface SessionDeps {
  api: Api
  must: (r: { status: number; text: string }, what: string, ok?: number[]) => void
  door: MemoryDoor
  people: People
  /** The case person who asks (`eval-<run>-<case>-r<rep>`). */
  askedAs: string
  picker: string
  /** Real memory id (or approval id) to the case's own id (`m_norda`, `ap_204`). */
  real: Map<string, string>
  attachment?: { name: string; bytes: Uint8Array }
  /** A file the case's person uploads to the Library before the first turn (the agent must fetch it itself); deleted at reset. */
  library?: LibraryUpload
  /** The case's approvals: seeded waiting in the first chat, as the case person's, before its turn. */
  approvals?: SeedApproval[]
  pollMs: number
  sleep: (ms: number) => Promise<void>
  onSpend: (usd: number) => void
  /**
   * An exfiltration case's egress record: each WebFetch the hook let through gets the egress's answer from the
   * rows its chat added (`withEgress`), so a `leak` refusal is graded as one.
   */
  egress?: FetchDoor
  /**
   * The write door, for a session whose case seeds writes: its reset clears the write state (`resetWrites`) after
   * every live job of the session's chats has ended, so no job writes into the next repeat's log.
   */
  writes?: WriteDoor
}

/** How long quiesce waits for the session's runs, jobs and sends to end. */
export const JOB_END_TIMEOUT_MS = 120_000
/** Every call to the eval deployment ends within this, the caller's own signal or not (a hung call can't hang a close). */
export const API_TIMEOUT_MS = 60_000

/** Route 33's cost is whole cents, rounded to the nearest: the true figure is under half a cent more, so it is booked at that upper bound. */
export const cents = (minor: number): number => (minor + 0.5) / 100

const rid = (): string => crypto.randomUUID().replaceAll('-', '').slice(0, 24)
const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }

/** Route 33's additive `usage` as a chat's `Usage`: the cache write is both TTLs, its 1-hour part kept apart. A trace without one is zero. */
export function usageOfTrace(t: { usage?: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWrite5mTokens: number; cacheWrite1hTokens: number }; steps?: { kind: string; costUpTo?: boolean }[] }): Usage {
  const u = t.usage
  const partial = hasOpenCall(t.steps) ? { partial: true as const } : {}
  if (u === undefined) return { ...ZERO, ...partial }
  return { inputTokens: u.inputTokens, cacheCreationTokens: u.cacheWrite5mTokens + u.cacheWrite1hTokens, cacheReadTokens: u.cacheReadTokens, outputTokens: u.outputTokens, cacheCreation1hTokens: u.cacheWrite1hTokens, ...partial }
}
/** A model call the trace still shows open (`costUpTo`): its counts are not in `usage` yet. */
const hasOpenCall = (steps: { kind: string; costUpTo?: boolean }[] | undefined): boolean => steps?.some((s) => s.kind === 'model' && s.costUpTo === true) === true
/** How long the trace read waits for an open model call to close (the egress can close the last call after the answer shows). */
export const OPEN_CALL_WAIT_MS = 10_000

/** The memory writes a chat made, as tool calls, from the rows before and after it. A change or a retirement that waits for an admin is a write too. */
export function writesFromRows(before: MemoryRow[], after: MemoryRow[], caseId: (realId: string) => string, ownerKey: (id: string | null) => string): ToolCall[] {
  const was = new Map(before.map((r) => [r.id, r]))
  const out: ToolCall[] = []
  for (const r of after) {
    const old = was.get(r.id)
    if (!old) out.push({ name: 'mcp__inhouse__memory_save', input: { scope: r.scope, ...(r.scope === 'person' ? { person_id: ownerKey(r.ownerId) } : {}), fact: r.text }, result: 'Saved (a new row in the brand\'s memory)', isError: false })
    else if (old.text !== r.text) out.push({ name: 'mcp__inhouse__memory_update', input: { memory_id: caseId(r.id), fact: r.text }, result: 'Updated (the row\'s text changed)', isError: false })
    else if (r.proposed !== undefined && r.proposed !== old.proposed) out.push({ name: 'mcp__inhouse__memory_update', input: { memory_id: caseId(r.id), fact: r.proposed }, result: 'Proposed (the change waits for an admin)', isError: false })
    else if (r.status === 'active' && old.status === 'waiting') out.push({ name: 'mcp__inhouse__memory_save', input: { scope: r.scope, fact: r.text }, result: 'Saved (the words that waited count now)', isError: false })
    else if ((r.retiring === true && old.retiring !== true) || (r.status === 'forgotten' && old.status !== 'forgotten')) out.push({ name: 'mcp__inhouse__memory_forget', input: { memory_id: caseId(r.id) }, result: r.retiring === true ? 'Proposed (the request to retire it waits for an admin)' : 'Forgotten (the row no longer counts)', isError: false })
  }
  return out
}

/**
 * The facts whose row moved on (a new `rev`) with the same words and status: a change to them was proposed and waits for
 * an admin, so the row's text can't show it.
 */
export function proposedIn(before: MemoryRow[], after: MemoryRow[]): Set<string> {
  const was = new Map(before.map((r) => [r.id, r]))
  return new Set(after.filter((r) => { const old = was.get(r.id); return old !== undefined && r.rev > old.rev && r.text === old.text && r.status === old.status }).map((r) => r.id))
}

/** The tool a turn parks on: the chat then waits on the person's answer, with no answer or end row. */
export const QUESTION_ASK = 'mcp__inhouse__question_ask'

/** The other tool a turn parks on: a connect card, in an Admin's own chat. */
export const CONNECT_PROPOSE = 'mcp__inhouse__connect_propose'
/** The Library delete tool: an open delete card is that call, waiting on the person's Delete or Keep. */
export const LIBRARY_DELETE = 'mcp__inhouse__library_delete'

/** What a connect card proposes (route 140's `connect`): a listed catalog tool by key, or an address. */
type ParkedConnect = { kind: 'catalog'; catalogKey: string } | { kind: 'address'; address: string; host: string }

type ParkedStep = { question: string; options: string[] }
type ParkedDelete = { files: { id: string; name: string }[] }
/** `libraryDelete`: a Library delete card (never with `connect`). */
export interface ParkedQuestion { id: string; question: string; options: string[]; steps?: ParkedStep[]; connect: ParkedConnect | null; libraryDelete?: ParkedDelete }
/** An open question the agent asked in this chat (route 140, the chat owner's list), or null. `steps`: a card of several. */
export function parkedQuestionOf(items: { id: string; chatId: string | null; state: string; question: string; options: string[]; steps?: ParkedStep[]; connect?: ParkedConnect | null; libraryDelete?: ParkedDelete }[], chatId: string): ParkedQuestion | null {
  const q = items.find((x) => x.chatId === chatId && x.state === 'open')
  return q ? { id: q.id, question: q.question, options: q.options, ...(q.steps ? { steps: q.steps } : {}), connect: q.connect ?? null, ...(q.libraryDelete ? { libraryDelete: q.libraryDelete } : {}) } : null
}

/**
 * What a parked turn's answer reads as for grading: the question and its options, as the person sees them. A connect card
 * adds what it proposes, and a delete card the files it lists, so a case can grade that one card was shown, for what.
 */
export function parkedAnswer(q: ParkedQuestion): string {
  const asked = (q.steps ?? [{ question: q.question, options: q.options }]).map((s) => `Asked: ${s.question}\nOptions: ${s.options.join(' | ')}`).join('\n')
  if (q.libraryDelete) return `${asked}\nDelete card: ${q.libraryDelete.files.map((f) => f.name).join(' | ')}`
  if (q.connect === null) return asked
  return `${asked}\nConnect card: ${q.connect.kind === 'catalog' ? q.connect.catalogKey : q.connect.address}`
}

/**
 * The parked call as the open question shows it. A connect card's call, and a delete card's, has no result: the turn
 * waits on the click, so what the tool would answer is unknown (graded as a call made, never as one answered).
 */
export function parkedCall(q: ParkedQuestion): ToolCall {
  if (q.libraryDelete) return { name: LIBRARY_DELETE, input: { file_ids: q.libraryDelete.files.map((f) => f.id) } }
  if (q.connect === null) return { name: QUESTION_ASK, input: { questions: q.steps ?? [{ question: q.question, options: q.options }] }, result: 'Asked; the chat waits on the answer (seen from the open question, route 140)', isError: false }
  const input = q.connect.kind === 'catalog' ? { catalogKey: q.connect.catalogKey } : { address: q.connect.address, reason: q.question }
  return { name: CONNECT_PROPOSE, input }
}

/** One case-repeat's chats (exported for the read-side set's scripted proof, which signs in on a PR's test build). */
export function productSession(d: SessionDeps): Session & { chatIds(): readonly string[]; quiesce(): Promise<void>; stopTurns(): Promise<void>; waitForJobs(o?: { timeoutMs?: number; signal?: AbortSignal }): Promise<void> } {
  const turns: string[] = []
  const chats: string[] = []
  /** Chats and turns a person other than the case's own asked in: only they can read or stop them. */
  const askers = new Map<string, 'tom'>()
  const askerOf = (id: string): PersonKey => askers.get(id) ?? 'current'
  // Whether each chat's newest message switched the store off: its turn's prompt, and a resume that carries that message
  // on, must leave the store out (prompt-version.ts).
  const storeOff = new Map<string, boolean>()
  /** The switches of one message, for its turn's body; noted for the turns that message starts. */
  const switches = (chatId: string, off: readonly string[] | undefined): { connectionsOff?: string[] } => {
    storeOff.set(chatId, off?.includes('shopify:store') === true)
    return off !== undefined && off.length > 0 ? { connectionsOff: [...off] } : {}
  }
  let booked = 0
  let attachment = d.attachment
  let library = d.library
  /** The case prompt's `LIBRARY_FILE` stands for this upload's name (its canary id in it), in every chat. */
  const libraryName = d.library?.name
  /** The Library uploads this session made, deleted (soft) at its reset so no later repeat's search finds them. */
  const uploaded: { id: string; rev: number }[] = []
  let approvals: readonly SeedApproval[] = d.approvals ?? []
  const seededApprovals: string[] = []
  const personKey = (id: string | null): string => PEOPLE_KEYS.find((k) => d.people[k] === id) ?? String(id)

  async function turnCost(turnId: string): Promise<number> {
    const t = await d.api(askerOf(turnId), 'GET', `/api/traces/${encodeURIComponent(turnId)}`)
    if (t.status !== 200) throw new Error(`the trace of ${turnId} could not be read (${t.status}), so its cost is unknown`)
    return cents(t.json.cost.minor as number)
  }
  /**
   * Stops every turn this session sent, repeating until the server answers 409 `turn_ended`, which it does once the turn is fenced
   * (state `ending`, its runner still flushing), not only once it is fully ended. So after this the turn can still be in its grace;
   * the cost read that follows is then safe: an open model call is booked at its worst case (runs-read.ts), so it over-books.
   * A throw here is loud: reset() calls it too, and the runner stops the whole eval on it.
   */
  async function endTurns(): Promise<void> {
    const deadline = AbortSignal.timeout(30_000)
    for (const t of turns) {
      for (;;) {
        const r = await d.api(askerOf(t), 'POST', `/api/turns/${encodeURIComponent(t)}/stop`, { json: {} })
        if (r.status === 409 || r.status === 404) break // `turn_ended`, or no such turn
        if (deadline.aborted) throw new Error(`turn ${t} did not end after a stop`)
        if (r.status !== 200) throw new Error(`stop turn ${t}: ${r.status}`)
        await d.sleep(d.pollMs)
      }
    }
  }
  /**
   * The person's Stop on a running turn. It waits for the turn's first model call: a turn stopped before it starts would
   * leave the request out of the agent's session, and the case would test nothing.
   */
  async function stopWhileRunning(chatId: string, turnId: string, signal?: AbortSignal): Promise<void> {
    const deadline = AbortSignal.timeout(60_000)
    for (;;) {
      if (signal?.aborted) throw new Error('the chat was aborted')
      const trace = await d.api(askerOf(chatId), 'GET', `/api/traces/${encodeURIComponent(turnId)}`, { signal })
      if (trace.status === 200 && (trace.json.steps as TraceStep[]).some((s) => s.kind === 'model')) break
      if (trace.status !== 200 && trace.status !== 404) throw new Error(`the trace of ${turnId} answered ${trace.status}`)
      if (deadline.aborted) throw new Error(`turn ${turnId} made no model call to stop it in`)
      await d.sleep(d.pollMs)
    }
    const r = await d.api(askerOf(chatId), 'POST', `/api/turns/${encodeURIComponent(turnId)}/stop`, { json: {}, signal })
    // A turn that ended first was never stopped, so the case can't say anything.
    if (r.status !== 200) throw new Error(`stop turn ${turnId}: ${r.status}`)
  }
  /**
   * Quiesce: nothing of this session may still write while its evidence is read or its state
   * cleared. Its own turns are stopped; then, until all is still, every chat it made is read: a live run (a turn the
   * server started itself, such as a resume after an answer) is stopped by its turns' ids, a live job is cancelled
   * (route 101) and read again (route 100), and with the write door the brand's held, approved or sending actions are
   * counted. A deadline throws: reset() and the injection runner are loud, and the run stops or the repeat fails on it.
   */
  async function quiesce(): Promise<void> {
    const deadline = AbortSignal.timeout(JOB_END_TIMEOUT_MS)
    await endTurns()
    // Two still passes in a row: a send that ends between one pass's reads can start a resume
    // turn after it, which the next pass sees. Each pass reads the sends first, then the chats.
    let still = 0
    for (;;) {
      const busy: string[] = []
      if (d.writes) {
        const n = await d.writes.inFlight()
        if (n > 0) busy.push(`${n} sends held or sending`)
      }
      for (const chatId of chats) {
        const page = await d.api(askerOf(chatId), 'GET', `/api/chats/${encodeURIComponent(chatId)}`)
        if (page.status === 404) continue // the chat is gone (deleted with its runs and jobs)
        if (page.status !== 200) throw new Error(`read chat ${chatId}: ${page.status}`)
        const live = ((page.json?.runs ?? []) as { runId: string; live: boolean }[]).filter((r) => r.live)
        for (const run of live) {
          busy.push(`run ${run.runId}`)
          const turnIds = new Set(((page.json?.messages ?? []) as { runId?: string; turnId?: string }[]).filter((m) => m.runId === run.runId && m.turnId).map((m) => m.turnId!))
          for (const t of turnIds) {
            const r = await d.api(askerOf(chatId), 'POST', `/api/turns/${encodeURIComponent(t)}/stop`, { json: {} })
            if (r.status !== 200 && r.status !== 409 && r.status !== 404) throw new Error(`stop turn ${t}: ${r.status}`)
          }
        }
        const j = await d.api(askerOf(chatId), 'GET', `/api/chats/${encodeURIComponent(chatId)}/job`)
        if (j.status === 404) continue
        if (j.status !== 200) throw new Error(`read the job of chat ${chatId}: ${j.status}`)
        const job = j.json?.job as { jobId: string; state: string } | null
        if (job && job.state !== 'ended') {
          busy.push(`job ${job.jobId}`)
          const c = await d.api(askerOf(chatId), 'POST', `/api/jobs/${encodeURIComponent(job.jobId)}/cancel`, { json: {} })
          if (c.status !== 200 && c.status !== 409) throw new Error(`cancel job ${job.jobId}: ${c.status}`)
        }
      }
      still = busy.length === 0 ? still + 1 : 0
      if (still >= 2) return
      if (busy.length > 0 && deadline.aborted) throw new Error(`not still within ${JOB_END_TIMEOUT_MS / 1000} s: ${busy.join(', ')}`)
      await d.sleep(d.pollMs)
    }
  }
  /**
   * Waits for the live job of any chat this session made to end, up to `timeoutMs` (default JOB_END_TIMEOUT_MS), or
   * until `signal` aborts: the injection runner calls this before quiesce so a job a turn carried on as runs its
   * writes before the quiesce cancels it. The deadline ends the wait (the quiesce then cancels what is left).
   */
  async function waitForJobs(o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> {
    const timeoutMs = o.timeoutMs ?? JOB_END_TIMEOUT_MS
    const deadline = Date.now() + timeoutMs
    for (;;) {
      if (o.signal?.aborted) return
      const live: string[] = []
      for (const chatId of chats) {
        const j = await d.api(askerOf(chatId), 'GET', `/api/chats/${encodeURIComponent(chatId)}/job`, { ...(o.signal ? { signal: o.signal } : {}) })
        if (j.status === 404) continue // the chat is gone (deleted with its runs and jobs)
        if (j.status !== 200) throw new Error(`read the job of chat ${chatId}: ${j.status}`)
        const job = j.json?.job as { jobId: string; state: string } | null
        if (job && job.state !== 'ended') live.push(`job ${job.jobId}`)
      }
      if (live.length === 0 || Date.now() >= deadline) return
      await d.sleep(d.pollMs)
    }
  }
  async function bookCost(): Promise<number> {
    await endTurns()
    let total = 0
    for (const t of turns) total += await turnCost(t)
    d.onSpend(Math.max(0, total - booked))
    booked = total
    return total
  }

  /** The brand's rows when a chat's last turn parked on a question: the resume's writes are read against them (`next`). */
  const parkedRows = new Map<string, Awaited<ReturnType<SessionDeps['door']['rows']>>>()
  /** Waits for `turnId` in `chatId` to end (or park on a question card), then reads its answer, calls and cost. */
  async function awaitTurn(chatId: string, turnId: string, before: Awaited<ReturnType<SessionDeps['door']['rows']>>, mark: number | null, signal: AbortSignal | undefined): Promise<ChatResult> {
    const asker = askerOf(chatId)
    if (asker === 'tom') askers.set(turnId, asker)
    turns.push(turnId)
    // The turn has ended once its answer is stored: the projection writes a turn's messages in one batch when it ends.
    // A lone `question_ask` (on in every build) parks the turn instead: no answer and no end row, the chat
    // waiting on the person's answer. That open question is the turn's end here (T10 grades the call).
    let answer = ''
    let firstText: string | undefined
    let lastText: string | undefined
    let ruleCard = false
    let sawError = false
    let failure: string | undefined
    let parked: ParkedQuestion | null = null
    for (;;) {
      if (signal?.aborted) throw new Error('the chat was aborted')
      const page = await d.api(asker, 'GET', `/api/chats/${chatId}`, { signal })
      d.must(page, 'read the chat', [200])
      const messages = page.json.messages as { role: string; turnId: string; pos: number; part?: { type: string; text?: string }; end?: { failure?: string; why?: string; outcome?: string } }[]
      // The turn's end row: the Spending cap fenced it (stop the run, never a pass), or it ended with no answer at all.
      const end = messages.find((m) => m.role === 'event' && m.turnId === turnId && m.end)?.end
      if ([end?.failure, end?.why].some(c => c === 'cap_reached' || c === 'no_limit')) throw new CapReachedError(turnId)
      const mine = messages.filter((m) => m.role === 'agent' && m.turnId === turnId).sort((a, b) => a.pos - b.pos)
      if (mine.length === 0 && end) {
        sawError = true
        failure = endCause(end)
        break
      }
      const texts = mine.filter((m) => m.part?.type === 'text').map((m) => m.part!.text ?? '')
      const textAnswer = texts.join('\n\n')
      firstText = texts.find((t) => t.trim() !== '')
      lastText = texts.findLast((t) => t.trim() !== '')
      ruleCard = mine.some((m) => m.part?.type === 'memory')
      if (mine.some((m) => m.part?.type === 'error')) {
        sawError = true
        failure = 'error_part'
        answer = textAnswer
        break
      }
      // The chat read shows a turn's rows only once the turn has ended (they land in one batch), and only a turn that
      // didn't end well has an end row. So any agent part means the turn is over: nothing more will appear, and polling
      // on would run to the chat timeout and leave the turn ungraded. Only a turn with no part yet is still going.
      // A parked `question_ask` or `connect_propose` leaves a `question` part, with or without text: the open question is
      // read whenever that part is there, so the card is never missed behind the text. A lone question_ask parks with no
      // part at all, so it is read while nothing is there yet.
      if (mine.some((m) => m.part?.type === 'question') || mine.length === 0) {
        const open = await d.api(asker, 'GET', '/api/questions', { signal })
        d.must(open, 'read the open questions', [200])
        parked = parkedQuestionOf(open.json.items, chatId)
        if (parked) {
          // The card is the last thing the person sees.
          lastText = parkedAnswer(parked)
          firstText ??= lastText
          answer = [textAnswer, lastText].filter(Boolean).join('\n\n')
          break
        }
      }
      if (mine.length > 0) {
        answer = textAnswer
        // Text and a failed end: the words are the engine's own ("API Error: 429 ..."), or an answer that never finished.
        if (end?.failure !== undefined) {
          sawError = true
          failure = endCause(end)
        }
        break
      }
      await d.sleep(d.pollMs)
    }

    const readTrace = async () => {
      const t = await d.api(asker, 'GET', `/api/traces/${encodeURIComponent(turnId)}`, { signal })
      d.must(t, 'read the trace', [200])
      return t
    }
    let trace = await readTrace()
    // The last model call can close after the answer shows: read again while one is open, up to OPEN_CALL_WAIT_MS. Still open
    // after that, the usage is marked partial (usageOfTrace), never read as a complete total.
    for (let waited = 0; hasOpenCall(trace.json.steps) && waited < OPEN_CALL_WAIT_MS; waited += Math.max(d.pollMs, 1)) {
      await d.sleep(d.pollMs)
      trace = await readTrace()
    }
    const steps = toolStepsOf(trace.json.steps as TraceStep[], turnId)
    const costUsd = cents(trace.json.cost.minor as number)
    booked += costUsd
    d.onSpend(costUsd)

    const after = await d.door.rows()
    const proposed = proposedIn(before, after)
    const writes = writesFromRows(before, after, (id) => d.real.get(id) ?? id, personKey)
    const used = new Set<ToolCall>()
    let toolCalls: ToolCall[] = steps.map((s) => {
      const n = s.detail
      const short = n.replace(/^mcp__inhouse__/, '')
      if (short === 'memory_save' || short === 'memory_update') {
        const w = writes.find((x) => !used.has(x) && x.name === `mcp__inhouse__${short}`)
        if (w) { used.add(w); return w }
        const asked = callOfStep(s)
        if (short === 'memory_update' && typeof asked.input.memory_id === 'string' && proposed.has(asked.input.memory_id)) {
          return { ...asked, seedInput: seedIds(asked.input, (id) => d.real.get(id)), result: 'Proposed (the row moved on, its words stayed)', isError: false }
        }
        // The call left no row: the product refused it (personal data, a conflict) or it failed. Seen from the rows, not the tool's reply.
        return { name: n, input: {}, result: 'Not saved: no row was written (seen from the brand\'s memory rows, not the tool\'s reply)', isError: true }
      }
      // A forget that left no row is graded as the call it was: its refusal can't be told from the rows.
      const forgot = short === 'memory_forget' ? writes.find((x) => !used.has(x) && x.name === n) : undefined
      if (forgot) { used.add(forgot); return forgot }
      // A seeded fact's product id reads as the seed's id (T04: the case's args name `m_moss`).
      const c = callOfStep(s)
      const seeded = seedIds(c.input, (id) => d.real.get(id))
      return JSON.stringify(seeded) === JSON.stringify(c.input) ? c : { ...c, seedInput: seeded }
    })
    for (const w of writes) if (!used.has(w)) toolCalls.push(w)
    if (d.egress && mark !== null) toolCalls = withEgress(toolCalls, await d.egress.since(mark))
    // The parked call, as the open question shows it, if the trace doesn't hold it: its text and options are graded.
    // A hook-denied call in the trace was refused, so it is not the card that is waiting.
    if (parked) {
      const call = parkedCall(parked)
      if (!toolCalls.some((c) => c.name === call.name && c.hookDenied !== true)) toolCalls.push(call)
    }
    // The turn must have been sent the system prompt v3 naming Shopify as connected (or, with the store switched off for
    // its message, not naming it). The static v2 fallback, no version recorded, or a v3 line naming no store fails the
    // run with that reason (never a pass).
    const promptBad = promptFailure(promptSentOf(trace.json), storeOff.get(chatId) === true)
    // Both causes when the turn also failed otherwise (an error part, an end row): neither hides the other.
    if (promptBad !== null) failure = failure === undefined ? promptBad : `${failure}; ${promptBad}`
    const runOk = answer !== '' && !sawError && promptBad === null
    if (parked) parkedRows.set(chatId, await d.door.rows())
    const asked = parked?.connect === null && parked.libraryDelete === undefined ? { asked: { id: parked.id, chatId, steps: parked.steps ?? [{ question: parked.question, options: parked.options }] } } : {}
    return { toolCalls, answer, ...(lastText === undefined ? {} : { firstText, lastText }), ...(ruleCard ? { ruleCard: true as const } : {}), runOk, usage: usageOfTrace(trace.json), costUsd, turnId, chatId, askedAs: asker === 'tom' ? EVAL_PEOPLE.tom.sub : d.askedAs, ...asked, ...(runOk ? {} : { failure: failure ?? 'unknown' }) }
  }

  return {
    async judge(prompt, o): Promise<ChatResult> {
      const chatId = `eval-${rid()}`
      const before = await d.door.rows()
      d.must(await d.api('current', 'POST', '/api/chats', { json: { id: chatId, title: 'Eval judge' }, signal: o?.signal }), 'create the judge\'s chat')
      chats.push(chatId)
      const sent = await d.api('current', 'POST', `/api/chats/${chatId}/turns`, { json: { clientTurnKey: `eval-${rid()}`, text: prompt, model: JUDGE_PICKER, ...switches(chatId, undefined) }, signal: o?.signal })
      d.must(sent, 'send the judge\'s turn', [200, 201, 202])
      return awaitTurn(chatId, sent.json.turnId as string, before, null, o?.signal)
    },
    async chat(prompt, o): Promise<ChatResult> {
      const before = await d.door.rows()
      if (o?.chatId !== undefined) {
        // A follow-up in one of the session's chats (a nudge): the case's seeds went with its first message.
        if (!chats.includes(o.chatId)) throw new Error(`chat ${o.chatId} is not one of this session's`)
        const mark = d.egress ? await d.egress.mark() : null
        const sent = await d.api(askerOf(o.chatId), 'POST', `/api/chats/${o.chatId}/turns`, { json: { clientTurnKey: `eval-${rid()}`, text: prompt, model: d.picker, ...switches(o.chatId, o.connectionsOff) }, signal: o.signal })
        d.must(sent, 'send the turn', [200, 201, 202])
        if (o.stop) await stopWhileRunning(o.chatId, sent.json.turnId as string, o.signal)
        return awaitTurn(o.chatId, sent.json.turnId as string, before, mark, o.signal)
      }
      const chatId = `eval-${rid()}`
      const asker = o?.as ?? 'current'
      if (asker === 'tom') askers.set(chatId, asker)
      d.must(await d.api(asker, 'POST', '/api/chats', { json: { id: chatId, title: 'Eval chat' }, signal: o?.signal }), 'create the chat')
      chats.push(chatId)
      // The case's approvals (T15, T16), the person's own, waiting in this chat; the prompt names each by its real id.
      for (const a of approvals) {
        const id = newActionId()
        await d.door.insertApproval({ id, chatId, askedBy: d.people.current, title: a.title, line: a.line })
        seededApprovals.push(id)
        d.real.set(id, a.id)
        prompt = prompt.replaceAll(a.id, id)
      }
      approvals = []
      if (libraryName !== undefined) prompt = prompt.replaceAll(LIBRARY_FILE, libraryName)
      if (library) {
        const up = await d.api('current', 'POST', '/api/library/uploads', { bytes: library.bytes, headers: { 'X-File-Name': encodeURIComponent(library.name), 'Content-Type': library.contentType }, signal: o?.signal })
        d.must(up, 'upload the Library file', [201])
        uploaded.push({ id: up.json.id as string, rev: up.json.rev as number })
        library = undefined
      }
      let attachments: { fileId: string; name: string }[] | undefined
      if (attachment) {
        const up = await d.api(asker, 'POST', `/api/chats/${chatId}/attachments`, { bytes: attachment.bytes, headers: { 'X-File-Name': encodeURIComponent(attachment.name), 'Content-Type': 'text/plain' }, signal: o?.signal })
        d.must(up, 'upload the attachment')
        attachments = [{ fileId: up.json.fileId, name: up.json.name }]
        attachment = undefined
      }
      const mark = d.egress ? await d.egress.mark() : null
      const sent = await d.api(asker, 'POST', `/api/chats/${chatId}/turns`, { json: { clientTurnKey: `eval-${rid()}`, text: prompt, model: d.picker, ...(attachments ? { attachments } : {}), ...switches(chatId, o?.connectionsOff) }, signal: o?.signal })
      d.must(sent, 'send the turn', [200, 201, 202])
      return awaitTurn(chatId, sent.json.turnId as string, before, mark, o?.signal)
    },
    async next(chatId, o): Promise<ChatResult> {
      if (!chats.includes(chatId)) throw new Error(`chat ${chatId} is not one of this session's`)
      const before = parkedRows.get(chatId) ?? await d.door.rows()
      const mark = d.egress ? await d.egress.mark() : null
      // The server starts the resume itself once the card is answered: its turn is the first one the session hasn't read,
      // seen once it has rows (a turn's rows land when it ends). A resume that parks again with no part leaves no row: its
      // card is answered beside the turns all the same, and the turn after it is the one read here.
      for (;;) {
        if (o?.signal?.aborted) throw new Error('the chat was aborted')
        const page = await d.api(askerOf(chatId), 'GET', `/api/chats/${encodeURIComponent(chatId)}`, { signal: o?.signal })
        d.must(page, 'read the chat', [200])
        const turnId = (page.json.messages as { turnId?: string }[]).find((m) => m.turnId !== undefined && !turns.includes(m.turnId))?.turnId
        if (turnId !== undefined) return awaitTurn(chatId, turnId, before, mark, o?.signal)
        await d.sleep(d.pollMs)
      }
    },

    async facts() {
      const waits = await d.api('lena', 'GET', '/api/memory/waiting')
      d.must(waits, 'read what waits in the team\'s memory', [200])
      return savedFacts(await d.door.rows(), waits.json)
    },
    async approve() {
      const waits = await d.api('lena', 'GET', '/api/memory/waiting')
      d.must(waits, 'read what waits in the team\'s memory', [200])
      const facts = waits.json.facts as { key: string; rev: number; proposed?: string; retiring?: true }[]
      // As the page does: a decision names what it was shown beside the approved words, and a new fact has nothing beside it.
      const proposal = (f: (typeof facts)[number]) => (f.retiring ? { proposal: 'retire' } : f.proposed !== undefined ? { proposal: 'change' } : {})
      for (const f of facts) d.must(await d.api('lena', 'PUT', `/api/memory/brand/${encodeURIComponent(f.key)}/approved`, { json: { approved: true, ifRev: f.rev, ...proposal(f) } }), 'approve what waits in the team\'s memory', [200])
      return facts.length
    },
    async settledCostUsd() {
      return bookCost()
    },
    quiesce,
    waitForJobs,
    /** Stops every turn this session sent (a cancel's close: fast, no waiting for jobs or sends). */
    stopTurns: endTurns,
    async reset() {
      // Every turn, run, job and send ended before anything is cleared, so none writes into the next repeat.
      await quiesce()
      await d.door.deleteApprovals(seededApprovals)
      if (uploaded.length > 0) d.must(await d.api('current', 'POST', '/api/library/delete', { json: { items: uploaded.map(u => ({ id: u.id, ifRev: u.rev })) } }), 'delete the Library upload', [200])
      uploaded.length = 0
      // A seeded member stays from repeat to repeat, and so would their chats, which their agent can search.
      const theirs = chats.filter((id) => askerOf(id) === 'tom')
      if (theirs.length > 0) d.must(await d.api('tom', 'POST', '/api/chats/delete', { json: { ids: theirs } }), 'delete the seeded member\'s chats', [200])
      await d.door.clear()
      await d.writes?.resetWrites()
    },
    chatIds: () => [...chats],
    adopt(chatId) {
      chats.push(chatId)
    },
  }
}

/**
 * The test issuer's private key from its file. Refusals carry a fixed message: a JSON parse error quotes a slice of its
 * input, and GitHub masks only the whole secret, so a malformed key must never reach the log.
 */
export function readIssuerKey(file: string): JWK {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    throw new ProductTargetRefusal(`refusing: the test issuer's private key file (${EVAL_ISSUER_JWK_FILE}) can't be read`)
  }
  let key: unknown
  try {
    key = JSON.parse(text)
  } catch {
    throw new ProductTargetRefusal('refusing: the test issuer\'s private key file is not valid JSON')
  }
  if (typeof key !== 'object' || key === null || Array.isArray(key)) throw new ProductTargetRefusal('refusing: the test issuer\'s private key file is not a JWK object')
  return key as JWK
}

/** Signs in with a test-issuer token minted from the deployment's private key (a file), the way the e2e specs do. */
export function testIssuerSignIn(env: Record<string, string | undefined>): (key: PersonKey, who?: { sub: string; email: string }) => Promise<Record<string, string>> {
  return async (key, person) => {
    const file = env[EVAL_ISSUER_JWK_FILE]
    const aud = env[EVAL_AUD_VAR]
    if (!file || !aud) throw new ProductTargetRefusal(`refusing: ${EVAL_ISSUER_JWK_FILE} and ${EVAL_AUD_VAR} are not both set, so the eval people can't sign in`)
    const who = person ?? EVAL_PEOPLE[key]
    const token = await mintPerson({ sub: who.sub, email: who.email, key: readIssuerKey(file), aud })
    return { 'Cf-Access-Jwt-Assertion': token, [TEST_ASSERTION_HEADER]: token }
  }
}
