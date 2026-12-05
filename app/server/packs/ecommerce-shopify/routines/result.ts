// The morning check's result handler (p4-w3.md section 3, kind `morning_check`). W2's end handler calls `run` before its
// batch and commits the returned statements in the same D1 batch as the slot's `ended` mark, its Activity line and its
// notices, so a retry re-runs the same batch. Pure apart from its reads (the hub's tool list, the turn's tool calls, the
// brand's currency); every statement is idempotent for the slot. Today never parses prose: a result that isn't a valid
// structured result saves nothing, and a failed turn's output is never saved, even when present.
import { morningCheckWireSchema } from '../../../../shared/contract/today.ts'
import type { TodayItem } from '../../../../shared/contract/today.ts'
import { addNotice } from '../../../notices/store.ts'
import { hashId } from '../../../routines/keys.ts'
import type { EndSlot, ResultContext, ResultHandler, ResultOutput } from '../../../routines/results.ts'
import { itemId } from '../../../today/ids.ts'
import { normaliseResult } from '../../../today/normalise.ts'
import type { Normalised } from '../../../today/normalise.ts'
import { brandCurrency, carryForward, earlierFinds, itemUpsert } from '../../../today/result.ts'
import { fixedWords, incompleteSummary, thingsWords } from '../../../today/words.ts'
import { plainAnswer } from '../../../../shared/rpc-answer.ts'

/** The hub's connector name for a Shopify store (`ToolInfo.connector`). */
export const SHOPIFY = 'shopify'
const JOB = 'morning-check'

/** The instant an item's `since` names, or null when it isn't one (the SDK doesn't enforce `format`, L-7). */
const instantOrNull = (s: string | null) => {
  if (s === null) return null
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : { iso: new Date(ms).toISOString(), ms }
}

const none = (summary: string, failure: string): ResultOutput => ({ statements: [], summary, failure })

export async function morningCheck(slot: EndSlot, end: Parameters<ResultHandler['run']>[1], ctx: ResultContext): Promise<ResultOutput & { normalised?: Normalised }> {
  // A slot that already ended has its result: a re-delivery writes nothing more (the slot's own statements are guarded the same way).
  if (slot.state === 'ended') return { statements: [], summary: null }
  // 0. Is a store connected? Only a hub that says it isn't configured, or lists no Shopify tool, counts: any other hub
  // error throws, so the end is retried instead of recording a wrong cause.
  // Copied and released at once (shared/rpc-answer.ts), a backstop: this runs inside BrandAgent (routine-end).
  const tools = plainAnswer(await ctx.hub.listTools({ kind: 'server', job: JOB, requestId: await hashId('mc_', slot.slot_key) }))
  if (!tools.ok) {
    if (tools.error.code !== 'not_configured') throw new Error(`morning check: the hub's tool list failed (${tools.error.code})`)
    return none("Shopify isn't connected", 'not_connected')
  }
  if (!tools.value.some(t => t.connector === SHOPIFY)) return none("Shopify isn't connected", 'not_connected')
  // 1. A turn that didn't finish (stopped, interrupted, cancelled, failed), or ended with no structured output.
  if (end.outcome !== 'done' || end.failure !== null || end.structuredOutput === null || end.structuredOutput === undefined) {
    return none("didn't finish", 'run_failed')
  }
  // 2. Normalise cosmetic overruns, then check. A structural error saves nothing.
  const checked = normaliseResult(end.structuredOutput, await brandCurrency(ctx.db))
  if ('invalid' in checked) return none("didn't give a valid result", 'invalid_result')
  const { result, counts } = checked.ok
  // 2b. `complete` from a turn that made no store call is a claim without a read: incomplete, every area a gap.
  let coverage = result.coverage
  let gaps = result.gaps
  if (coverage === 'complete') {
    const calls = await ctx.db.prepare("SELECT COUNT(*) AS n FROM tool_calls WHERE turn_id = ? AND decision = 'allow' AND tool LIKE 'mcp\\_\\_apps\\_\\_%' ESCAPE '\\'").bind(ctx.turnId).first<{ n: number }>()
    if ((calls?.n ?? 0) === 0) {
      coverage = 'incomplete'
      gaps = ['orders', 'products', 'inventory', 'refunds', 'returns']
    }
  }
  // 3. One idempotent statement per item.
  const foundAt = { iso: new Date(ctx.nowMs).toISOString(), ms: ctx.nowMs }
  const items: TodayItem[] = await Promise.all(result.items.map(async i => {
    const { since, ...rest } = i
    return { ...rest, id: await itemId(i.key, slot.local_date), since: instantOrNull(since), foundAt, routineRun: ctx.runId }
  }))
  const statements = items.map(it => itemUpsert(ctx.db, slot, ctx.runId, it, ctx.nowMs))
  // 3b. Incomplete: the earlier run's cards of the kinds this run couldn't read stay on Today (dedupe rule 4).
  const carry = coverage === 'incomplete' ? carryForward(ctx.db, slot, gaps) : null
  if (carry !== null) statements.push(carry)
  // 5. A bell notice for the team only when the run adds an id not yet stored for the date (dedupe rule 7): the day's
  // first find says what it found, a later check names only its new ones. A run that ends behind a newer-claimed valid
  // run of the day rings nothing (Today shows the newer run's cards). A hashed id: the notice id may not hold the slot
  // key's `|`.
  const { stored, laterCheck, overtaken } = await earlierFinds(ctx.db, slot, items.map(i => i.id))
  const fresh = items.filter(i => !stored.has(i.id)).length
  if (fresh > 0 && !overtaken) {
    statements.push(addNotice(ctx.db, {
      id: await hashId('mc_', `${slot.slot_key}|${fresh}`), audience: 'team', template: laterCheck ? 'check_found_later' : 'morning_check_found',
      fields: { items: fresh }, icon: 'alert', link: { to: 'page', page: 'today' }, atMs: ctx.nowMs, waiting: true,
    }))
  }
  const base = { statements, normalised: counts }
  // 4. Incomplete: the items are saved and W2 tells the admins; the summary names the gaps from the fixed list.
  if (coverage === 'incomplete') return { ...base, summary: incompleteSummary(items.length, gaps) + fixedWords(counts), failure: 'incomplete' }
  return { ...base, summary: thingsWords(items.length) + fixedWords(counts), activity: { template: 'morning_check_ran', fields: { items: items.length } } }
}

export const morningCheckHandler: ResultHandler = {
  outputFormat: { type: 'json_schema', schema: morningCheckWireSchema() },
  run: morningCheck,
}
