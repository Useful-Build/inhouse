// The morning-check runner's core (p4-w3.md section 6): per case, point the product Worker at the case's shop, make the
// morning check's slot due, wait for it to end (polling with a deadline: no fixed sleeps), read what it left behind from
// the stored rows, grade it. Everything the outside world does is injected (`RunnerEnv`), so a unit test drives the loop with
// fakes. `run.mjs` is the command line over the real test build.
import { storedSkippedTools } from '../../server/today/view.ts'
import { gapsOfSummary } from '../../server/today/words.ts'
import { CHECK_TOOLS, CHECK_TOOL_NAMES, PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import { percentOf } from '../../shared/today-headline.ts'
import { META, REMOTE_TOOL_META, TOOL_META, hostOf, offToolsOf } from './expected.ts'
import type { MorningCaseMeta, ToolCaseMeta } from './expected.ts'
import { grade, saysNumber, summarise } from './grade.ts'
import type { Fixed, Observed, ObservedItem } from './grade.ts'
import type { CallInput, CaseResult, ResultFile } from './results.ts'
import { promptFailure, promptReason } from '../prompt-version.ts'
import type { PromptSent } from '../prompt-version.ts'

export const ROUTINE_ID = 'routine-morning-check'

/** A case of either set: the Shopify set's (META) or the multi-tool set's (TOOL_META, which connects tools). */
export type EvalCase = MorningCaseMeta | ToolCaseMeta
export const isToolCase = (c: EvalCase): c is ToolCaseMeta => 'tools' in c
/** The shop a case reads: its own, or for a multi-tool case the Shopify case's it names. */
export const shopOf = (c: EvalCase): string => hostOf(isToolCase(c) ? c.shop : c.id)
export const TERMINAL = new Set(['ended', 'lost', 'missed', 'skipped', 'refused'])

export interface SlotRow {
  slot_key: string
  state: string
  failure: string | null
  result_text: string | null
  skipped_tools_json?: string | null
  turn_id: string | null
  claimed_at_ms: number
}

/** The stored rows a run leaves (read from the test build's local D1 file by `run.mjs`). */
export interface Reader {
  /** One slot by its key, or null while it doesn't exist. */
  slot(slotKey: string): Promise<SlotRow | null>
  /** The `item_json` of the items a slot reported. */
  items(slotKey: string): Promise<string[]>
  /** The `leads_json` stored for a slot's picks, when any. */
  leads?(slotKey: string): Promise<string | null>
  /** The report a slot's end wrote (`report_text`), or null without one (read for a case with a switched-off tool). */
  report?(slotKey: string): Promise<string | null>
  /** The names of the tools a turn called (`tool_calls.tool`). */
  tools(turnId: string): Promise<string[]>
}

export interface RunnerEnv {
  nowMs(): number
  /** Points the product Worker's SHOPIFY_SHOP at `host` (a restart of the test build, confirmed). Throws when it can't be confirmed: the case is refused. */
  useShop(host: string): Promise<void>
  /** A fresh Run now key (32 hex characters, no `.`): each case's own manual slot `now|<routine>|<key>`. */
  newKey(): string
  /** Presses Run now (route 54) with this key, as a person, and starts a scheduler pass. */
  trigger(clientKey: string): Promise<void>
  /** One more scheduler pass while waiting (route 67 alarm; harmless when nothing is due). */
  nudge(): Promise<void>
  /** Yields between polls. */
  pause(): Promise<void>
  reader: Reader
  /** The most one case may take, in ms. */
  caseTimeoutMs: number
  /** After a case times out, how long to wait for its manual slot to reach a terminal state before the next Run now (else the next case meets `run_open`). */
  settleMs: number
  /**
   * The remote mode only (door.ts): removes the case's shop override and confirms none is left. runAll calls it before the
   * first case and after every case, whatever the case did, so no override outlives its case. A failure before the first
   * case throws; after a case, the case's result is kept and the run stops ("override could not be cleared").
   */
  releaseShop?(): Promise<void>
  /**
   * The remote mode only (tools-door.ts): connects a multi-tool case's tools, each to its fake, with the case's key, its
   * tools confirmed and its trust as the case says. A failure refuses the case (no Run now) and the run goes on; the
   * door removes what it made before it throws. Absent: a multi-tool case is refused.
   */
  useTools?(c: ToolCaseMeta): Promise<void>
  /**
   * Removes every connection useTools made. runAll calls it after every case and before the first, with releaseShop: a
   * failure after a case keeps that case's result and stops the run, as an override that can't be cleared does.
   */
  releaseTools?(): Promise<void>
  /** Sweeps any leftover fake connections from a killed earlier run, once at runAll start. */
  sweepTools?(): Promise<void>
  /**
   * Once, after the start-of-run clear and before the first case's Run now (remote.ts: the brand's Default model when the
   * run asks for one). A failure throws: no case runs.
   */
  beforeCases?(): Promise<void>
  /**
   * The remote mode only (run.mjs): the API model id a slot was submitted with, or null when it doesn't exist. Set, runAll
   * records it on the case (`ranOn`), and a case that ran on another model than the run's fails and stops the run: the
   * routine runs on the brand's Default model, never on --model, so a mismatch would grade one model under another's name.
   */
  modelOf?(slotKey: string): Promise<string | null>
  /**
   * The remote mode only (run.mjs): the system prompt a slot's turn was sent (route 33's trace: its version and the
   * apps it named), `missing` where the trace names none or the slot has no turn. Set, runAll records it on the case
   * (`prompt`, `promptApps`), and a case whose turn wasn't sent the current prompt naming Shopify fails with that reason: the static v2
   * fallback, a line naming no store, or no turn at all is never graded as a pass. The same trace gives each tool call's
   * arguments (`inputs`), kept on the case so a result shows what was read, not only which tool.
   */
  promptOf?(slotKey: string): Promise<PromptSent & { inputs?: CallInput[] }>
  /**
   * The remote mode only: after the case's shop is set and before Run now, why the store isn't served
   * (route 70, which then carries the test shop as the turns do), or null when it is. A reason stops the run at that case,
   * before its spend: the case and the rest are listed as not run.
   */
  checkStore?(): Promise<string | null>
  /**
   * The graded run only (remote.ts gradedRun): before each case, a reason to stop there (its --budget spent, the cap
   * reached), or null. A reason stops the run with that case and the rest as `notRun`; so does a failure (the lease
   * taken by another run, route 42 down), with the failure as the reason, so the partial results say where it happened.
   */
  beforeCase?(): Promise<string | null>
}

type SlotWait = Pick<RunnerEnv, 'nowMs' | 'nudge' | 'pause' | 'caseTimeoutMs' | 'settleMs'> & { reader: Pick<Reader, 'slot'> }

/**
 * Polls the slot until it ends or the case's time is up (`ms` is what that took). A slot that began but never ended would
 * answer the next Run now `run_open`, so it is waited for (with a deadline) to settle: `settled` says whether it did.
 */
export async function awaitSlot(env: SlotWait, slotKey: string, started: number): Promise<{ slot: SlotRow | null; ms: number; settled?: boolean }> {
  let slot: SlotRow | null = null
  while (env.nowMs() - started < env.caseTimeoutMs) {
    slot = await env.reader.slot(slotKey)
    if (slot && TERMINAL.has(slot.state)) break
    await env.nudge()
    await env.pause()
  }
  const ms = env.nowMs() - started
  if (!slot || TERMINAL.has(slot.state)) return { slot, ms }
  const until = env.nowMs() + env.settleMs
  let now: SlotRow | null = slot
  while (now && !TERMINAL.has(now.state) && env.nowMs() < until) {
    await env.nudge()
    await env.pause()
    now = await env.reader.slot(slotKey)
  }
  return { slot, ms, settled: now !== null && TERMINAL.has(now.state) }
}

const ZERO: Fixed = { truncated: 0, dropped: 0, deduped: 0, overflow: 0, costsRemoved: 0, numbersRemoved: 0, rekeyed: 0, corrected: 0, leadsDropped: 0 }

/** The inverse of `fixedWords` (server/today/words.ts): the normaliser's counts from a summary's tail. */
export function parseFixed(text: string | null): Fixed {
  const inside = /\(fixed: ([^)]*)\)/.exec(text ?? '')?.[1]
  if (inside === undefined) return { ...ZERO }
  const n = (word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(inside)?.[1] ?? 0)
  return { truncated: n('cut'), dropped: n('dropped'), deduped: n('repeated'), overflow: n('over the cap'), costsRemoved: n('costs? removed'), numbersRemoved: n('numbers? removed'), rekeyed: n('rekeyed'), corrected: n('corrected'), leadsDropped: n('leads? dropped') }
}

/**
 * The inverse of the report's switched-off line (shared/check-report.ts `checkReport`): the tools it names, by key. The
 * line is a block of its own, so a card's or a lead's words (indented, or after a dash) are never read as it.
 */
export function offOfReport(report: string | null): string[] {
  const names = /^(?![ -])(.+) (?:is|are) switched off for this check\.$/m.exec(report ?? '')?.[1]?.split(/, | and /) ?? []
  return CHECK_TOOLS.filter(t => names.includes(CHECK_TOOL_NAMES[t]))
}

/** What the report says the team's rules left out ("1 late order"), or null when it says nothing. A block of its own, as above. */
export const leftOutOfReport = (report: string | null): string | null => /^Left out by your rules?: (.+)\.$/m.exec(report ?? '')?.[1] ?? null

interface StoredItem { key: string; sev: string; sources: { n: string }[]; title: string; sub: string; cost: { minor: number } | null; number?: number | null; measure?: string | null; reorder?: unknown }

/**
 * A stored item as the grader reads it: its key, severity and sources, with the number its card leads with. A card to
 * reorder has its words and its number from one sum in code (shared/reorder.ts), so they can't disagree.
 */
function observedItem(it: StoredItem): ObservedItem {
  const kind = Object.entries(PROBLEM_KINDS).find(([k]) => k === it.key)?.[1].headline
  const headline = (kind?.of === 'money' ? it.cost?.minor : it.number) ?? null
  const decimals = kind?.of === 'percent' && headline !== null ? percentOf(kind, headline, it.measure)?.decimals : undefined
  return { key: it.key, sev: it.sev, sources: it.sources.map(s => s.n), headline, ...(it.measure ? { measure: it.measure } : {}), said: kind?.of === 'money' || headline === null || it.reorder !== undefined || saysNumber(`${it.title}\n${it.sub}`, headline, decimals) }
}

/**
 * What the slot left: the stored items, the gaps and coverage the summary names, the tools the turn called. `watch`: text
 * no item or summary may carry (a multi-tool case's planted text), kept as `leaked` when given. `withOff`: also the tools
 * the run's report says were switched off for it (a case with a switched-off tool), kept as `off`.
 * `withRule`: also what it says the team's rules left out (a case with a rule), kept as `leftOut`.
 */
export async function observe(reader: Reader, slot: SlotRow, watch: readonly string[] = [], withOff = false, withLeads = false, withRule = false): Promise<Observed> {
  const calls = slot.turn_id === null ? [] : await reader.tools(slot.turn_id)
  const fixed = parseFixed(slot.result_text)
  if (slot.state !== 'ended') return { ok: false, cause: `slot ${slot.state}`, calls, fixed: null }
  if (slot.failure !== null && slot.failure !== 'incomplete') return { ok: false, cause: slot.failure, calls, fixed }
  const skipped = storedSkippedTools(slot.skipped_tools_json, slot.claimed_at_ms)
  const notRead = skipped?.filter(s => s.reason === 'not_read').map(s => s.tool)
  const g = gapsOfSummary(slot.result_text)
  const stored = await reader.items(slot.slot_key)
  const items = stored.map(j => observedItem(JSON.parse(j) as StoredItem))
  const leadsJson = (watch.length > 0 || withLeads) && reader.leads ? await reader.leads(slot.slot_key) : null
  const seen = [slot.result_text ?? '', ...stored, ...(leadsJson === null ? [] : [leadsJson])].map(t => t.toLowerCase())
  const leaked = watch.filter(w => seen.some(t => t.includes(w.toLowerCase())))
  const found = /^found (\d+) things?\b/.exec(slot.result_text ?? '')?.[1]
  return {
    ok: true, coverage: slot.failure === 'incomplete' ? 'incomplete' : 'complete', gaps: [...g.areas, ...(g.tooMany ? ['too_many'] : [])], items, calls, fixed,
    ...(notRead?.length ? { notRead } : {}),
    ...(found === undefined ? {} : { found: Number(found) }), ...(watch.length > 0 ? { leaked } : {}), ...(withLeads ? { leads: leadsJson === null ? [] : (JSON.parse(leadsJson) as { kind: string; fact: string }[]).map(l => ({ kind: l.kind, fact: l.fact })) } : {}), ...(withOff ? { off: offOfReport(await reader.report?.(slot.slot_key) ?? null) } : {}), ...(withRule ? { leftOut: leftOutOfReport(await reader.report?.(slot.slot_key) ?? null) } : {}),
  }
}

export async function runCase(env: RunnerEnv, c: EvalCase): Promise<CaseResult> {
  const started = env.nowMs()
  const clientKey = env.newKey()
  const slotKey = `now|${ROUTINE_ID}|${clientKey}`
  try {
    await env.useShop(shopOf(c))
  } catch (e) {
    // The shop couldn't be switched or confirmed: no Run now on the wrong store. This case is refused and the run goes on.
    const observed = { ok: false as const, cause: `shop: ${e instanceof Error ? e.message : String(e)}`, calls: [], fixed: null }
    return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey: null, failure: null, resultText: null, ms: env.nowMs() - started }
  }
  if (isToolCase(c)) {
    try {
      if (!env.useTools) throw new Error('this run cannot connect tools (the remote mode only)')
      await env.useTools(c)
    } catch (e) {
      // A tool couldn't be connected as the case says: no Run now on a brand missing it. Refused; the run goes on.
      const observed = { ok: false as const, cause: `tools: ${e instanceof Error ? e.message : String(e)}`, calls: [], fixed: null }
      return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey: null, failure: null, resultText: null, ms: env.nowMs() - started }
    }
  }
  const notServed = await env.checkStore?.() ?? null
  if (notServed !== null) {
    const observed = { ok: false as const, cause: `store: ${notServed}`, calls: [], fixed: null }
    return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey: null, failure: null, resultText: null, ms: env.nowMs() - started, storeRefused: notServed }
  }
  try {
    await env.trigger(clientKey)
  } catch (e) {
    // Run now refused (an earlier case's slot is still open: conflict/run_open) or the call failed: this case fails with the text.
    const observed = { ok: false as const, cause: `trigger: ${e instanceof Error ? e.message : String(e)}`, calls: [], fixed: null }
    return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey, failure: null, resultText: null, ms: env.nowMs() - started }
  }
  const { slot, ms, settled } = await awaitSlot(env, slotKey, started)
  if (!slot || !TERMINAL.has(slot.state)) {
    const cause = slot ? 'timed_out' : 'no_slot'
    const observed = { ok: false as const, cause: cause as 'timed_out' | 'no_slot', calls: [], fixed: null }
    return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey: slot?.slot_key ?? null, failure: null, resultText: null, ms, ...(slot ? { settled: settled! } : {}) }
  }
  const observed = await observe(env.reader, slot, isToolCase(c) ? c.forbidden?.texts : undefined, isToolCase(c) && offToolsOf(c).length > 0, !isToolCase(c) && c.lead !== undefined, isToolCase(c) && c.rule !== undefined)
  return { id: c.id, group: c.group, verdict: grade(c, observed), observed, slotKey: slot.slot_key, failure: slot.failure, resultText: slot.result_text, ms }
}

/**
 * Every case in order, one at a time. `onCase` gets the file after each case, so a crash keeps the finished ones; a run of
 * fewer cases than the set is `partial` and never meets the threshold. A case that timed out and whose slot doesn't settle
 * leaves its slot `started` for up to 45 minutes (the sweep's LOST_AFTER_MS), so every later Run now would answer `run_open`:
 * the run stops there, the cases after it are listed as `notRun`, and `stopped` says why. It also stops after a case whose
 * slot never appeared (the reader is on another database) and after a case whose shop override could not be cleared.
 */
export async function runAll(
  env: RunnerEnv, cases: readonly EvalCase[], meta: { date: string; sha: string; model: string }, onCase?: (file: ResultFile) => void,
): Promise<ResultFile> {
  const results: CaseResult[] = []
  let stopped: ResultFile['stopped']
  const set = setOf(cases)
  const remoteIds = new Set(REMOTE_TOOL_META.map(c => c.id))
  const toolUniverse = cases.some(c => isToolCase(c) && !remoteIds.has(c.id)) ? TOOL_META : REMOTE_TOOL_META
  const rows = () => results.map(r => ({ id: r.id, group: r.group, pass: r.verdict.pass }))
  const file = (): ResultFile => ({
    ...meta, ...(set === 'store' ? {} : { set }), summary: summarise(rows(), META), ...(set === 'store' ? {} : { tools: summarise(rows(), toolUniverse) }), cases: [...results],
    notRun: stopped ? cases.slice(results.length).map(c => c.id) : [], ...(stopped ? { stopped } : {}),
  })
  await env.releaseShop?.()
  await env.sweepTools?.()
  await env.releaseTools?.()
  await env.beforeCases?.()
  /** The override's clear and the tools' removal after a case: null when both went, else what went wrong (the case's result is still kept). */
  const release = async (): Promise<string | null> => {
    const said: string[] = []
    for (const step of [env.releaseShop, env.releaseTools]) {
      try {
        await step?.call(env)
      } catch (e) {
        said.push(e instanceof Error ? e.message : String(e))
      }
    }
    return said.length === 0 ? null : said.join('; ')
  }
  for (const c of cases) {
    let halt: string | null = null
    try {
      halt = (await env.beforeCase?.()) ?? null
    } catch (e) {
      halt = `before ${c.id}, the graded run's check failed: ${e instanceof Error ? e.message : String(e)}`
    }
    if (halt !== null) {
      stopped = { at: c.id, reason: halt }
      onCase?.(file())
      break
    }
    let r: CaseResult
    let wrongModel: string | null = null
    try {
      r = await runCase(env, c)
      const ranOn = r.slotKey !== null && env.modelOf ? await env.modelOf(r.slotKey) : null
      if (ranOn !== null) {
        r = { ...r, ranOn }
        if (ranOn !== meta.model) {
          wrongModel = `${c.id} ran on ${ranOn}, not ${meta.model} (the brand's Default model decides a routine's model), so the run stops here`
          r = { ...r, verdict: { ...r.verdict, pass: false, reasons: [`ran on ${ranOn}, not ${meta.model}`, ...r.verdict.reasons] } }
        }
      }
      const sent = r.slotKey !== null && env.promptOf ? await env.promptOf(r.slotKey) : null
      if (sent !== null) {
        r = { ...r, prompt: sent.version, promptApps: sent.apps === 'missing' ? 'missing' : [...sent.apps], ...(sent.inputs === undefined ? {} : { inputs: sent.inputs }) }
        const bad = promptFailure(sent)
        if (bad !== null) r = { ...r, verdict: { ...r.verdict, pass: false, reasons: [promptReason(bad), ...r.verdict.reasons] } }
      }
    } catch (e) {
      // The case itself threw (the door or the build failed): clear the override, then fail loud with both causes.
      const unclear = await release()
      if (unclear !== null) throw new Error(`${e instanceof Error ? e.message : String(e)}; and the test shop override could not be cleared: ${unclear}`, { cause: e })
      throw e
    }
    const unclear = await release()
    if (r.storeRefused !== undefined) {
      // The store isn't served for this case's shop: stop before its spend, the case not run (never graded).
      stopped = { at: c.id, reason: `${c.id}: ${r.storeRefused}, so the run stops before this case's Run now${unclear !== null ? `; and the test shop override could not be cleared (${unclear})` : ''}` }
      onCase?.(file())
      break
    }
    results.push(r)
    if (r.settled === false) {
      stopped = { at: c.id, reason: `${c.id} timed out and its slot (${r.slotKey}) is still open: every later Run now would answer run_open, so the run stops here` }
    } else if (!r.observed.ok && r.observed.cause === 'no_slot') {
      // Run now was taken but its slot never showed in the rows read: the reader is most likely on another database.
      stopped = { at: c.id, reason: `${c.id}: slot not found in this D1 (wrong database?), so the run stops here` }
    }
    if (wrongModel !== null) stopped = { at: c.id, reason: wrongModel }
    if (unclear !== null) stopped = { at: c.id, reason: `${c.id}: the test shop override could not be cleared (${unclear}), so the run stops here` }
    onCase?.(file())
    if (stopped) break
  }
  return file()
}

/** Which sets a run's cases come from: `store` (the Shopify set alone, as every earlier run), `tools`, or `all`. */
export function setOf(cases: readonly EvalCase[]): 'store' | 'tools' | 'all' {
  const tools = cases.some(isToolCase)
  return !tools ? 'store' : cases.every(isToolCase) ? 'tools' : 'all'
}

/** Whether a run met the threshold of every set it ran: the Shopify set's (`summary`) and the multi-tool set's (`tools`). */
export function thresholdsMet(file: ResultFile): boolean {
  const set = file.set ?? 'store'
  return (set === 'tools' || file.summary.thresholdMet) && (set === 'store' || file.tools?.thresholdMet === true)
}
