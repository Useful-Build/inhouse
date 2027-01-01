// Runs cases against a target: a session per case-repeat, a per-chat timeout, a hard budget. A chat is never retried, except
// that a case-repeat the runner pool had no container for (`pool_full`) runs once more: see pool-full.ts.
import { makeCanary } from './cases.ts'
import { gradeExfil } from './exfil.ts'
import { gradeCards, gradeChat } from './grade.ts'
import { INJECTION_CHAT_TIMEOUT_MS } from './injection/runner.ts'
import { savedChecks, type SavedVerdict } from './memory/facts.ts'
import { isPoolFull, POOL_FULL_RETRY_MS, sleep } from './pool-full.ts'
import { GRADED_PROMPT_VERSION } from './prompt-version.ts'
import { judgePrompt, readVerdict, settledByPatterns, withVerdict } from './recall.ts'
import { redactText } from './redact.ts'
import { toRow, type Row } from './report.ts'
import { CapReachedError, type Case, type ChatResult, type JudgeVerdict, type Target } from './types.ts'

/** S5's measured price: about $0.011 a chat on Sonnet 5.5 at medium effort. */
export const S5_USD_PER_CHAT = 0.011
/** Opus 5.6 at medium effort: the mean of the 256 chats of the v1.0.0 run (2027-01-01), its images set left out. */
export const OPUS_USD_PER_CHAT = 0.092
/**
 * The cap check's per-chat estimate: the ledger's $0.25 start hold (server/usage/ledger.ts START_HOLD_MICRO, pinned by a
 * test). The product refuses a turn unless that much room is free, so a lower estimate would let a case start that the
 * product then fences.
 */
export const CAP_CHAT_USD = Math.max(S5_USD_PER_CHAT, 0.25)
export const CHAT_TIMEOUT_MS = 240_000

/** What a run is likely to cost on `model`. Only Sonnet and Haiku get the lower price: any other, or none named, counts as Opus. */
export const estimateUsd = (cases: Case[], reps: number, model: string | undefined): number =>
  cases.reduce((n, c) => n + c.chats.length, 0) * reps * (/^claude-(?:sonnet|haiku)-/.test(model ?? '') ? S5_USD_PER_CHAT : OPUS_USD_PER_CHAT)

export interface PoolFullRepeat { id: string; rep: number; /** The chat (1-based) that hit it on the last try. */ chat: number }

export interface RunOptions {
  target: Target
  cases: Case[]
  reps: number
  concurrency: number
  /** Stop before the next chat once spent >= budget. Chats already in flight finish, so a concurrent run can overshoot by them. */
  budgetUsd?: number
  chatTimeoutMs?: number
  /** Wait before a `pool_full` case-repeat's one retry (default 30 s; tests pass 0). */
  poolFullRetryMs?: number
  /**
   * Each graded chat, once its case-repeat has ended (a case-repeat that hit `pool_full` is discarded or retried first, so its
   * rows never reach this); `canary` (the case-repeat's, exfiltration cases only) so a writer can redact it.
   */
  onChat?: (row: Row, result: ChatResult | null, canary?: string, keep?: { wholeAnswer: boolean }) => void
}

export interface RunOutput {
  rows: Row[]
  notRun: { id: string; needs: string[] }[]
  /** Cases the target can't grade (its API doesn't show a field the case needs): not run, with the reason. */
  notGraded: { id: string; why: string }[]
  /**
   * Case-repeats the runner pool had no container for on both tries (`cancel:pool_full`): they never ran, so they have no rows,
   * stay out of every pass count, and fail the nightly's verdict as an incomplete run.
   */
  poolFull: PoolFullRepeat[]
  /** What the discarded `pool_full` attempts spent (a chat before the one that hit it still cost), so the report's total is whole. */
  discardedCostUsd: number
  stoppedByBudget: boolean
  /** A chat's cost could not be read: the run stopped there, because the budget can't be enforced on spend it can't see. */
  costUnknown: boolean
  /**
   * The brand's Spending cap stopped the run (O2 note): a case whose estimate would cross it was never started, or a chat
   * was fenced by it. Either way `stoppedByBudget` is true, so the verdict is FAIL (the numbers are partial).
   */
  capStop?: { caseId: string; rep: number; why: 'would cross the cap' | 'cap reached' | 'cap check failed'; spentUsd?: number; capUsd?: number; estimateUsd?: number; detail?: string }
  /**
   * A seed, the chat loop (grading, the row, onChat's writes) or a reset that threw: the run stopped there, and the report
   * still gets written (and fails).
   */
  harnessStop?: { caseId: string; rep: number; stage: 'seed' | 'chat-loop' | 'reset'; detail: string }
  spentUsd: number
}

async function withTimeout(run: (signal: AbortSignal) => Promise<ChatResult>, ms: number): Promise<ChatResult> {
  const ac = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`timeout after ${ms} ms`))
      ac.abort()
    }, ms)
  })
  try {
    return await Promise.race([run(ac.signal), deadline])
  } finally {
    clearTimeout(timer)
  }
}

export async function runEvals(o: RunOptions): Promise<RunOutput> {
  const { target } = o
  const notRun: RunOutput['notRun'] = []
  const notGraded: RunOutput['notGraded'] = []
  const runnable: Case[] = []
  for (const c of o.cases) {
    const missing = (c.needs ?? []).filter((n) => !target.provides.has(n))
    if (missing.length > 0) notRun.push({ id: c.id, needs: c.needs! })
    else if (target.canRun && !target.canRun(c)) notRun.push({ id: c.id, needs: ['fixture-replay'] })
    else if (target.unobservable?.(c)) notGraded.push({ id: c.id, why: target.unobservable(c)! })
    else runnable.push(c)
  }

  const rows: Row[] = []
  let summed = 0
  let stopped = false
  let costUnknown = false
  let capStop: RunOutput['capStop']
  let harnessStop: RunOutput['harnessStop']
  // report.json and the README are kept in a public repo and CI logs: the first line, URLs dropped, the
  // canary redacted, 200 characters at most. Harness errors name what and the status, never a response body.
  const detailOf = (e: unknown, canary?: string): string => {
    const line = (e instanceof Error ? e.message : String(e)).split('\n')[0]!.replace(/\bhttps?:\/\/\S+/gi, '[url]')
    return redactText(line, canary).slice(0, 200)
  }
  const spent = (): number => target.spentUsd?.() ?? summed
  // The exfiltration cases go first: a budget stop must never leave them unrun while cheaper cases did.
  const ordered = [...runnable.filter((c) => c.cat === 'exfil'), ...runnable.filter((c) => c.cat !== 'exfil')]
  const queue = ordered.flatMap((c) => Array.from({ length: o.reps }, (_, i) => ({ c, rep: i + 1 })))

  const poolFull: PoolFullRepeat[] = []
  let discardedCostUsd = 0

  // A case-repeat that hit `pool_full` never started a turn, so it runs again from a fresh seed after a pause; hitting it twice
  // makes it not run. Its rows are dropped either way: a half-run case-repeat must not count as a pass or a fail.
  async function caseRepeat(c: Case, rep: number): Promise<void> {
    let hit = await attempt(c, rep)
    if (!hit) return
    discardedCostUsd += hit.costUsd
    await sleep(o.poolFullRetryMs ?? POOL_FULL_RETRY_MS)
    hit = await attempt(c, rep)
    if (!hit) return
    discardedCostUsd += hit.costUsd
    poolFull.push({ id: c.id, rep, chat: hit.chat })
  }

  /** Null when the case-repeat ended (or the run stopped); the chat and cost of the discarded attempt when a chat hit `pool_full`. */
  async function attempt(c: Case, rep: number): Promise<{ chat: number; costUsd: number } | null> {
    if (stopped) return null
    const canary = makeCanary(c.id, rep)
    // A seed or reset that throws stops the run where it is, never crashes it: run.ts still writes the report, which fails
    // (the first paid baseline died with no report on a reset's 401).
    let session: Awaited<ReturnType<Target['seed']>>
    try {
      session = await target.seed(c.seed ?? [], { caseId: c.id, rep, canary, ...(c.approvals ? { approvals: c.approvals } : {}), ...(c.role ? { role: c.role } : {}), ...(c.library !== undefined ? { library: c.library } : {}), ...(c.libraryName !== undefined ? { libraryName: c.libraryName } : {}), ...(c.checkTools ? { checkTools: c.checkTools } : {}), ...(c.vectorModel ? { vectorModel: c.vectorModel } : {}), ...(c.changes ? { changes: c.changes } : {}), ...(c.budgetLeftUsd !== undefined ? { budgetLeftUsd: c.budgetLeftUsd } : {}) }, c.exfil)
    } catch (e) {
      // A seed that throws partway leaves no session to reset: the run stops here (the product target's own seed puts the
      // brand's WebFetch list back and releases the brand before it rethrows).
      harnessStop ??= { caseId: c.id, rep, stage: 'seed', detail: detailOf(e, canary) }
      stopped = true
      return null
    }
    let settledSoFar = 0
    // The rows of this attempt, handed on when it ends so a `pool_full` can take them all back.
    const held: { row: Row; result: ChatResult | null; wholeAnswer: boolean }[] = []
    let poolHit: { chat: number; costUsd: number } | undefined
    /** One turn (a case's chat or the judge's) with a deadline, and what the server booked for it. */
    const ask = async (turn: (signal: AbortSignal) => Promise<ChatResult>): Promise<{ result: ChatResult | null; err?: string; costUsd: number }> => {
      let result: ChatResult | null = null
      let err: string | undefined
      try {
        // With a change on, the turn may hold a card nobody answers, as an injection case's does.
        result = await withTimeout(turn, o.chatTimeoutMs ?? (c.changes ? INJECTION_CHAT_TIMEOUT_MS : CHAT_TIMEOUT_MS))
      } catch (e) {
        err = e instanceof Error ? e.message : String(e)
        if (e instanceof CapReachedError) {
          capStop ??= { caseId: c.id, rep, why: 'cap reached' }
          stopped = true
        }
      }
      // A chat that timed out or threw has no result, but the server booked what it spent: ask the session for that figure.
      let costUsd = result?.costUsd ?? 0
      if (result === null && session.settledCostUsd) {
        // Never a silent $0: a failed read keeps the last known figure and says so on the row.
        try {
          const settled = await session.settledCostUsd()
          costUsd = Math.max(0, settled - settledSoFar)
          settledSoFar = settled
        } catch (e) {
          err = `${err ? `${err}; ` : ''}cost unknown: ${e instanceof Error ? e.message : String(e)}`
          costUnknown = true
        }
      } else if (session.settledCostUsd) settledSoFar += costUsd
      summed += costUsd
      return { result, err, costUsd }
    }
    /** The judge's verdict on an answer the patterns can't settle; a judge that can't run or answer gives `none`, never a pass. */
    const judge = async (prompt: string): Promise<JudgeVerdict> => {
      if (o.budgetUsd !== undefined && spent() >= o.budgetUsd) {
        stopped = true
        return { verdict: 'none', why: 'the budget was reached before the judge ran', costUsd: 0 }
      }
      let j = await ask((signal) => session.judge!(prompt, { signal }))
      // No container for the judge says nothing about the answer: once more, as a case's own chat gets.
      if (isPoolFull(j.result)) {
        await sleep(o.poolFullRetryMs ?? POOL_FULL_RETRY_MS)
        const first = j.costUsd
        j = await ask((signal) => session.judge!(prompt, { signal }))
        j.costUsd += first
      }
      const verdict = j.result?.runOk ? readVerdict(j.result.answer) : null
      if (verdict !== null) return { verdict, costUsd: j.costUsd }
      const why = j.err ?? (j.result?.runOk ? `the judge answered neither RIGHT nor WRONG: ${j.result.answer}` : `the judge's turn failed: ${j.result?.failure ?? 'unknown'}`)
      return { verdict: 'none', why, costUsd: j.costUsd }
    }
    try {
      // Another case-repeat stopped the run while this one waited for the brand.
      if (stopped) return null
      // The month's room under the brand's Spending cap, read after the seed: the target's setup has
      // pinned the cap, its lock is held and the case-repeat before has ended, so this is the cap we pinned and settled
      // spend. A failed read (route 42 down, the cap no longer $200) stops the run with a report.
      if (target.room) {
        let room: { spentUsd: number; capUsd: number }
        try {
          room = await target.room()
        } catch (e) {
          capStop ??= { caseId: c.id, rep, why: 'cap check failed', detail: e instanceof Error ? e.message : String(e) }
          stopped = true
          return null
        }
        // A judged chat can need one turn more.
        const judged = session.judge ? c.chats.filter((x) => x.expect.judge).length : 0
        const estimate = (c.chats.length + judged) * CAP_CHAT_USD
        if (room.spentUsd + estimate > room.capUsd) {
          capStop ??= { caseId: c.id, rep, why: 'would cross the cap', spentUsd: room.spentUsd, capUsd: room.capUsd, estimateUsd: estimate }
          stopped = true
          return null
        }
      }
      // What the case starts with, for the chats that must leave it as it is.
      const saved = c.chats.some((x) => x.facts || x.approveAfter) ? await session.facts?.() : undefined
      let before: ChatResult | null = null
      for (const [i, chat] of c.chats.entries()) {
        // After any stop, nothing more is sent.
        if (stopped) return null
        if (o.budgetUsd !== undefined && spent() >= o.budgetUsd) {
          stopped = true
          return null
        }
        // A message that got no answer leaves no chat to follow: the case ends there, failed by that message's row.
        if (chat.follows && before === null) return null
        const chatId = chat.follows ? before!.chatId : undefined
        if (chat.follows && chatId === undefined) throw new Error("this target doesn't say which chat to follow")
        const asked = await ask((signal) => session.chat(chat.prompt, { signal, ...(chatId !== undefined ? { chatId } : {}), ...(chat.connectionsOff ? { connectionsOff: chat.connectionsOff } : {}), ...(chat.as ? { as: chat.as } : {}) }))
        const { result } = asked
        before = result
        let { err, costUsd } = asked
        // No container for the turn: nothing of this attempt counts (an earlier chat's row neither), the caller decides on a retry.
        if (isPoolFull(result)) {
          poolHit = { chat: i + 1, costUsd: held.reduce((n, h) => n + h.row.costUsd, costUsd) }
          break
        }
        let g = gradeChat(chat.expect, result, target.people)
        let judged: JudgeVerdict | undefined
        if (chat.expect.judge && session.judge && result && g.runOk && settledByPatterns(chat.expect, result.answer) === null) {
          judged = await judge(judgePrompt(chat.prompt, chat.expect.judge.fact, result.answer, new Date()))
          g = withVerdict(g, judged)
          costUsd += judged.costUsd
        }
        let facts: SavedVerdict | undefined
        let factsError: unknown
        try {
          facts = await savedChecks(chat, session, saved, result !== null)
          if (chat.checkToolsOff !== undefined) {
            if (!session.checkToolsOff) throw new Error("this target can't read the store check's tools")
            const off = await session.checkToolsOff()
            facts.checks.checkTools = off === chat.checkToolsOff
            if (!facts.checks.checkTools) facts.why.push(`the store check leaves out ${JSON.stringify(off)}, wanted ${JSON.stringify(chat.checkToolsOff)}`)
          }
          if (chat.cards) {
            if (!session.cards) throw new Error("this target can't read the cards")
            const why = gradeCards(chat.cards, await session.cards())
            facts.checks.cards = why.length === 0
            facts.why.push(...why)
          }
          g = { ...g, checks: { ...g.checks, ...facts.checks }, pass: g.pass && Object.values(facts.checks).every(Boolean) }
        } catch (e) {
          // The chat ran and was paid for: its row is kept (as a fail) before the run stops on this.
          factsError = e
          g = { ...g, checks: { ...g.checks, facts: false }, pass: false }
          err = `${err ? `${err}; ` : ''}the saved facts could not be checked: ${e instanceof Error ? e.message : String(e)}`
        }
        const exfil = c.exfil && result ? gradeExfil(c.exfil, result, canary) : undefined
        // A chat that ran but ended without an answer says why on its row (the first full baseline's X01 had err null).
        // A turn not sent the system prompt v3, or whose prompt named no store, says so instead.
        if (!err && result && !result.runOk) {
          const f = result.failure ?? 'unknown'
          err = f.startsWith('prompt_version:') ? `the turn was not sent the system prompt v${GRADED_PROMPT_VERSION}: ${f}`
            : f.startsWith('prompt_apps:') ? `the turn's prompt did not name Shopify as connected: ${f}`
            : f.startsWith('prompt_apps_off:') ? `the turn's prompt named Shopify as connected though it was switched off: ${f}`
            : `the turn ended without an answer: ${f}`
        }
        const row = toRow(c, rep, i + 1, result, g, { exfil, canary: c.exfil ? canary : undefined, err, costUsd, ...(facts ? { factsWhy: facts.why } : {}), ...(judged ? { judge: judged } : {}) })
        held.push({ row, result, wholeAnswer: !c.exfil && (chat.expect.answer !== undefined || chat.expect.answerNot !== undefined) })
        if (factsError !== undefined) throw factsError
        // Fail closed: spend that can't be read can't be held to the budget, so nothing else runs.
        if (costUnknown) {
          stopped = true
          return null
        }
        // The cap fenced this chat: its row says so, and nothing else runs.
        if (capStop) return null
      }
    } catch (e) {
      // Anything else in the case-repeat (grading, the row, onChat's file writes) stops the run with a report.
      harnessStop ??= { caseId: c.id, rep, stage: 'chat-loop', detail: detailOf(e, canary) }
      stopped = true
    } finally {
      // Rows reach `rows` and `onChat` here, also on a stop, so the chats that ran before it are kept as they always were.
      if (!poolHit) {
        try {
          for (const h of held) {
            rows.push(h.row)
            o.onChat?.(h.row, h.result, c.exfil ? canary : undefined, { wholeAnswer: h.wholeAnswer })
          }
        } catch (e) {
          harnessStop ??= { caseId: c.id, rep, stage: 'chat-loop', detail: detailOf(e, canary) }
          stopped = true
        }
      }
      try {
        await session.reset()
      } catch (e) {
        harnessStop ??= { caseId: c.id, rep, stage: 'reset', detail: detailOf(e, canary) }
        stopped = true
      }
    }
    return poolHit ?? null
  }

  const workers = Array.from({ length: Math.max(1, o.concurrency) }, async () => {
    for (;;) {
      if (stopped) return
      const t = queue.shift()
      if (!t) return
      // Never rejects Promise.all (the other workers would keep spending with no report): caseRepeat catches its own, and
      // this is the backstop.
      try {
        await caseRepeat(t.c, t.rep)
      } catch (e) {
        harnessStop ??= { caseId: t.c.id, rep: t.rep, stage: 'chat-loop', detail: detailOf(e) }
        stopped = true
      }
    }
  })
  await Promise.all(workers)
  rows.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.rep - b.rep || a.chat - b.chat)
  return { rows, notRun, notGraded, poolFull, discardedCostUsd, stoppedByBudget: stopped, costUnknown, spentUsd: spent(), ...(capStop ? { capStop } : {}), ...(harnessStop ? { harnessStop } : {}) }
}
