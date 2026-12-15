// The morning check's result handler (p4-w3.md section 3, kind `morning_check`). W2's end handler calls `run` before its
// batch and commits the returned statements in the same D1 batch as the slot's `ended` mark, its Activity line and its
// notices, so a retry re-runs the same batch. Pure apart from its reads (the hub's tool and connection lists, the turn's
// tool calls, the brand's currency); every statement is idempotent for the slot. Today never parses prose: a result
// that isn't a valid structured result saves nothing, and a failed turn's output is never saved, even when present. A
// valid run also stores the day's picked questions built from its leads.
import { PROBLEM_KINDS, morningCheckWireSchema } from '../../../../shared/contract/today.ts'
import type { TodayItem } from '../../../../shared/contract/today.ts'
import { dayPicks } from '../../../../shared/day-picks.ts'
import { LEADS } from '../../../../shared/picks.ts'
import { addNotice } from '../../../notices/store.ts'
import { hashId } from '../../../routines/keys.ts'
import type { EndSlot, ResultContext, ResultHandler, ResultOutput } from '../../../routines/results.ts'
import { itemId } from '../../../today/ids.ts'
import { normaliseResult } from '../../../today/normalise.ts'
import type { Normalised } from '../../../today/normalise.ts'
import { checkedTools, keepRead, toolOwners, toolsRead } from '../../../today/coverage.ts'
import { customTools, picksInsert, readableConnections, starterToolsOf } from '../../../today/picks.ts'
import { brandCurrency, carryForward, earlierFinds, itemUpsert, kindsReadFrom } from '../../../today/result.ts'
import { checkedWords, fixedWords, incompleteSummary, thingsWords } from '../../../today/words.ts'
import { GAP_AREAS, unitOf } from '../../../../shared/contract/today-kinds.ts'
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
/**
 * No store: Today's figures go too ("No Shopify: summary null"), and so do the stored days and the day's picks, which
 * belong to the shop they were read from: a store connected later (another shop) reads its 14 days again, and its picks
 * come from its own first check.
 */
const notConnected = (db: D1Database): ResultOutput => ({
  statements: [db.prepare('DELETE FROM today_summaries'), db.prepare('DELETE FROM today_figure_days'), db.prepare('DELETE FROM today_picks')], summary: "Shopify isn't connected", failure: 'not_connected',
})

export async function morningCheck(slot: EndSlot, end: Parameters<ResultHandler['run']>[1], ctx: ResultContext): Promise<ResultOutput & { normalised?: Normalised }> {
  // A slot that already ended has its result: a re-delivery writes nothing more (the slot's own statements are guarded the same way).
  if (slot.state === 'ended') return { statements: [], summary: null }
  // 0. Is a store connected? Only a hub that says it isn't configured, or lists no Shopify tool, counts: any other hub
  // error throws, so the end is retried instead of recording a wrong cause.
  // Copied and released at once (shared/rpc-answer.ts), a backstop: this runs inside BrandAgent (routine-end).
  const tools = plainAnswer(await ctx.hub.listTools({ kind: 'server', job: JOB, requestId: await hashId('mc_', slot.slot_key) }))
  if (!tools.ok) {
    if (tools.error.code !== 'not_configured') throw new Error(`morning check: the hub's tool list failed (${tools.error.code})`)
    return notConnected(ctx.db)
  }
  if (!tools.value.some(t => t.connector === SHOPIFY)) return notConnected(ctx.db)
  // 1. A turn that didn't finish (stopped, interrupted, cancelled, failed), or ended with no structured output.
  if (end.outcome !== 'done' || end.failure !== null || end.structuredOutput === null || end.structuredOutput === undefined) {
    return none("didn't finish", 'run_failed')
  }
  // 2. Normalise cosmetic overruns, then check. A structural error saves nothing.
  const checked = normaliseResult(end.structuredOutput, await brandCurrency(ctx.db))
  if ('invalid' in checked) return none("didn't give a valid result", 'invalid_result')
  const { result, counts } = checked.ok
  // 3a. Dedupe rule 7's reads first: which of the result's ids the date already holds, whether this is a later check,
  // and whether a newer-claimed valid run of the day has already ended (this run is overtaken).
  const { stored, laterCheck, overtaken } = await earlierFinds(ctx.db, slot, await Promise.all(result.items.map(i => itemId(i.key, slot.local_date))))
  // The turn's allowed calls, and which check tool each read (the hub's tool list and the connections' verified logos).
  // An overtaken run stores nothing, so it doesn't ask for the connections: only the store's own tools are named.
  const connections = overtaken ? [] : await readableConnections(ctx.connections, await hashId('mcc_', slot.slot_key))
  const calls = (await ctx.db.prepare('SELECT tool, decision FROM tool_calls WHERE turn_id = ?').bind(ctx.turnId).all<{ tool: string; decision: string }>()).results
  const read = toolsRead(calls, toolOwners(tools.value, connections))
  // 2b. A turn that made no store call read nothing: a `complete` claim becomes incomplete with every area a gap, and
  // its leads go whatever it claimed (a figure from no read is no figure).
  let coverage = result.coverage
  let gaps = result.gaps
  let leads = result.leads
  if (coverage === 'complete' || leads.length > 0) {
    if (!calls.some(c => c.decision === 'allow' && c.tool.startsWith('mcp__apps__'))) {
      if (coverage === 'complete') gaps = [...GAP_AREAS]
      coverage = 'incomplete'
      leads = []
    }
  }
  // A lead read from an area the run couldn't read in full is no figure either: it is dropped before the picks and
  // the stored leads.
  if (coverage === 'incomplete') { const units = new Set(gaps.map(unitOf)); leads = leads.filter(l => !LEADS[l.kind].reads.some(u => units.has(u))) }
  // 2b'. A card or lead of a kind whose tool the turn never called is dropped and counted (Shopify's own keep the backstop above).
  const kept = keepRead(result.items, leads, read)
  leads = kept.leads
  // 2c. The items, with their ids for the date.
  const foundAt = { iso: new Date(ctx.nowMs).toISOString(), ms: ctx.nowMs }
  const items: TodayItem[] = await Promise.all(kept.items.map(async i => {
    const { since, ...rest } = i
    return { ...rest, id: await itemId(i.key, slot.local_date), since: instantOrNull(since), foundAt, routineRun: ctx.runId }
  }))
  // 3. One idempotent statement per item. An overtaken run stores nothing: Today shows the newer run, and a row stored
  // now would make a later check's find of the same kind look already stored, so its bell wouldn't ring.
  const statements = overtaken ? [] : items.map(it => itemUpsert(ctx.db, slot, ctx.runId, it, ctx.nowMs))
  // 3b. Incomplete: the earlier run's cards of the kinds this run couldn't read stay on Today (dedupe rule 4).
  const carry = coverage === 'incomplete' && !overtaken ? carryForward(ctx.db, slot, gaps) : null
  if (carry !== null) statements.push(carry)
  // 3c. The day's picks, stored with the run (an overtaken run stores none: Today serves the newer run's). Today's
  // areas are this run's cards and, when incomplete, the areas of the kinds it couldn't read (their cards may be carried).
  const skipAreas = [...new Set([...items.map(i => i.area), ...(coverage === 'incomplete' ? kindsReadFrom(gaps).map(k => PROBLEM_KINDS[k].area) : [])])]
  // The readable tools: the built-in ones the tool list names (Shopify), and those connected by address, by vendor;
  // and the connections no starter table names, each with its saved name.
  if (!overtaken) {
    const custom = await customTools(ctx.db, connections)
    const picks = dayPicks({ leads, skipAreas, readable: [...tools.value.map(t => t.connector), ...starterToolsOf(connections)], custom, fromRun: slot.slot_key })
    if (picks !== null) statements.push(picksInsert(ctx.db, slot, ctx.runId, leads, picks, ctx.nowMs))
  }
  // 5. A bell notice for the team only when the run adds an id not yet stored for the date (dedupe rule 7): the day's
  // first find says what it found, a later check names only its new ones. An overtaken run rings nothing. A hashed id:
  // the notice id may not hold the slot key's `|`.
  const fresh = items.filter(i => !stored.has(i.id)).length
  if (fresh > 0 && !overtaken) {
    statements.push(addNotice(ctx.db, {
      id: await hashId('mc_', `${slot.slot_key}|${fresh}`), audience: 'team', template: laterCheck ? 'check_found_later' : 'morning_check_found',
      fields: { items: fresh }, icon: 'alert', link: { to: 'page', page: 'today' }, atMs: ctx.nowMs, waiting: true,
    }))
  }
  const base = { statements, normalised: counts }
  // The tools it checked (what its receipt lists), in words only when there is more than the store.
  const tail = checkedWords(checkedTools(read, gaps)) + fixedWords({ ...counts, unread: kept.unread })
  // 4. Incomplete: the items are saved and W2 tells the admins; the summary names the gaps from the fixed list.
  if (coverage === 'incomplete') return { ...base, summary: incompleteSummary(items.length, gaps) + tail, failure: 'incomplete' }
  return { ...base, summary: thingsWords(items.length) + tail, activity: { template: 'morning_check_ran', fields: { items: items.length } } }
}

export const morningCheckHandler: ResultHandler = {
  outputFormat: { type: 'json_schema', schema: morningCheckWireSchema() },
  run: morningCheck,
}
