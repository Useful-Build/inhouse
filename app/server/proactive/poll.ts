// Stage 1 M5-P1b (N60): one poll of one check. E1 decides when a check is due and calls `runPoll` once per claimed due time;
// this file runs the accepted script through the hub's code mode and judges what comes back. No model call, no write: the
// answer is plain data for E1 (the candidates go to findings.ts's `planPoll`, the status to the check's `last_status`).
//
// - The script is compared with its accepted `script_hash` (SHA-256, hex) before anything is sent: a script changed since
//   an Admin accepted it is `failed` (`script_changed`) and the hub is never asked (N60; no hub change for that).
// - The call is code_run with a server scope whose job names the check (`proactive:poll:<check id>`, the hub's
//   codemode/poll.ts) and whose requestId names the attempt (its due time), so a retry of one attempt is counted once on
//   the hub's UTC day (N59: 150 a day inside the 300), and the warm isolate is the check's own. The options carry the
//   unattended context (N64): the channels an Admin listed for background reads and the check's `tools_json`, the only
//   tools the script may call; a check with no tools is refused before the hub (`refused`). `propose` is never sent.
// - The answer: the script's `result` must be `{ complete, items }` (shared/contract/watchlist.ts `PollResultSchema`), at
//   most 200 items. A script error, a refusal, or anything else is `failed` with its reason; Shopify paused or missing is
//   `paused` (the watchlist's status for "couldn't check", N56) with its reason. A hub that throws is not caught here: the
//   attempt's outcome is unknown, so E1 retries it with the same due time (counted once).
// - Each item's `entity` field is kept as given (never lower-cased or cut); missing, not a string, or longer than 200
//   characters drops the item. The rule (`rule_json`) is the server's: a number compares with a number, a string with a
//   string (code-unit order); an item whose field is missing or of the other type can't be judged. An item that passes is a
//   candidate.
// - Coverage: `complete` only when the script said so, every call it made succeeded (the hub counts the calls that threw,
//   `failedCalls`) and every item was kept and judged. Anything less is `incomplete`, so findings never resolve on it.
import type { CallerScope, CallToolOptions, CallToolValue, HubResult } from '../../hub/index/contract.ts'
import { PollResultSchema, WATCH_LIMITS } from '../../shared/contract/watchlist.ts'
import type { WatchRule, WatchStatus } from '../../shared/contract/watchlist.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'

/** The hub's poll job prefix (hub/codemode/poll.ts `POLL_JOB_PREFIX`; poll.test.ts pins the two together). */
export const POLL_JOB_PREFIX = 'proactive:poll:'
/** The script tool a poll calls. */
export const POLL_TOOL = 'code_run'

/** What a poll needs of its check (N56's row): never the check's name or anything a person typed. */
export interface PollCheck {
  id: string
  script: string
  scriptHash: string
  /** `tools_json`: the only tools the script may call. */
  tools: readonly string[]
  rule: WatchRule
  /** The item field naming the thing (N60). */
  entity: string
}

/** The hub's ReadGateway, as much as a poll uses. */
export interface PollHub {
  callTool(scope: CallerScope, name: string, args: unknown, options?: CallToolOptions): Promise<HubResult<CallToolValue>>
}

export interface PollDeps {
  hub: PollHub
  /** The channels an Admin listed for background reads (M5-K's list), read fresh for each poll. */
  slackChannels: readonly string[]
}

/** One attempt: the due time E1 claimed. A retry of the attempt passes the same one. */
export interface PollAttempt {
  dueMs: number
}

/** One item that passed the rule (findings.ts `Candidate`). */
export interface PollCandidate {
  entity: string
  item: Readonly<Record<string, unknown>>
}

export type PollReason =
  | 'script_changed'
  | 'shopify_paused'
  | 'shopify_missing'
  | 'quota'
  | 'refused'
  | 'hub_error'
  | 'script_error'
  | 'bad_answer'
  | 'bad_result'

export type PollOutcome =
  | {
      status: Extract<WatchStatus, 'complete' | 'incomplete'>
      /** Whether findings may resolve on this poll (the same as `status === 'complete'`). */
      complete: boolean
      candidates: PollCandidate[]
      /** Items the script returned, items dropped for their entity, and items whose rule field couldn't be judged. */
      items: number
      dropped: number
      unjudged: number
      calls: number
      failedCalls: number
    }
  | { status: Extract<WatchStatus, 'failed' | 'paused'>; reason: PollReason; hubAsked: boolean }

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return [...digest].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** The scope a poll's attempt is sent with: the check in the job, the attempt in the requestId. */
export function pollScope(checkId: string, attempt: PollAttempt): CallerScope {
  if (!Number.isSafeInteger(attempt.dueMs) || attempt.dueMs < 0) throw new Error('poll: the attempt needs a due time')
  return { kind: 'server', job: `${POLL_JOB_PREFIX}${checkId}`, requestId: `poll-${attempt.dueMs}` }
}

const failed = (reason: PollReason, hubAsked: boolean): PollOutcome => ({ status: 'failed', reason, hubAsked })

/** A hub refusal as the poll's status and reason. */
function refusal(code: string): PollOutcome {
  if (code === 'paused') return { status: 'paused', reason: 'shopify_paused', hubAsked: true }
  if (code === 'not_configured') return { status: 'paused', reason: 'shopify_missing', hubAsked: true }
  if (code === 'rate_limited') return failed('quota', true)
  if (code === 'unattended_refused') return failed('refused', true)
  return failed('hub_error', true)
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

/** Whether an item passes the rule: true, false, or null when its field can't be judged (missing, or the other type). */
export function passes(rule: WatchRule, item: Readonly<Record<string, unknown>>): boolean | null {
  const v = Object.hasOwn(item, rule.field) ? item[rule.field] : undefined
  const want = rule.value
  if (typeof want === 'number' ? typeof v !== 'number' || !Number.isFinite(v) : typeof v !== 'string') return null
  const a = v as number | string
  switch (rule.op) {
    case '<': return a < want
    case '<=': return a <= want
    case '>': return a > want
    case '>=': return a >= want
    case '=': return a === want
    case '!=': return a !== want
  }
}

/** Judges a script's items: candidates, and what was dropped or couldn't be judged. */
export function judge(check: Pick<PollCheck, 'rule' | 'entity'>, items: readonly Record<string, unknown>[]): { candidates: PollCandidate[]; dropped: number; unjudged: number } {
  const candidates: PollCandidate[] = []
  let dropped = 0
  let unjudged = 0
  for (const item of items) {
    const entity = Object.hasOwn(item, check.entity) ? item[check.entity] : undefined
    if (typeof entity !== 'string' || entity.length === 0 || entity.length > WATCH_LIMITS.entityMax) {
      dropped++
      continue
    }
    const verdict = passes(check.rule, item)
    if (verdict === null) unjudged++
    else if (verdict) candidates.push({ entity, item })
  }
  return { candidates, dropped, unjudged }
}

/** Reads code_run's answer for a poll (hub/codemode/route.ts): `{ result | error, failedCalls, calls, ms }`, maybe framed. */
export function readAnswer(check: Pick<PollCheck, 'rule' | 'entity'>, data: unknown): PollOutcome {
  if (!isRecord(data)) return failed('bad_answer', true)
  if (typeof data.error === 'string') return failed('script_error', true)
  const failedCalls = data.failedCalls
  const calls = data.calls
  // Only a poll's answer carries `failedCalls`: one without it isn't a poll's, and can't vouch for its calls.
  if (!isCount(failedCalls) || !isCount(calls) || !Object.hasOwn(data, 'result')) return failed('bad_answer', true)
  const parsed = PollResultSchema.safeParse(data.result)
  if (!parsed.success) return failed('bad_result', true)
  const { candidates, dropped, unjudged } = judge(check, parsed.data.items)
  const complete = parsed.data.complete && failedCalls === 0 && dropped === 0 && unjudged === 0
  return { status: complete ? 'complete' : 'incomplete', complete, candidates, items: parsed.data.items.length, dropped, unjudged, calls, failedCalls }
}

/** One poll of one check (N60). */
export async function runPoll(deps: PollDeps, check: PollCheck, attempt: PollAttempt): Promise<PollOutcome> {
  if ((await sha256Hex(check.script)) !== check.scriptHash) return failed('script_changed', false)
  // A check that may call nothing reads nothing, so it can vouch for nothing (the hub refuses it too).
  if (check.tools.length === 0) return failed('refused', false)
  const scope = pollScope(check.id, attempt)
  const options: CallToolOptions = { unattended: { slackChannels: [...deps.slackChannels], tools: [...check.tools] } }
  // Copied and released at once (shared/rpc-answer.ts): E1 runs this inside BrandAgent.
  const r = plainAnswer(await deps.hub.callTool(scope, POLL_TOOL, { code: check.script }, options))
  if (!r.ok) return refusal(r.error.code)
  return readAnswer(check, r.value.data)
}
