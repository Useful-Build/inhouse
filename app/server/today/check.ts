// The store check's result handler (p4-w3.md section 3, kind `morning_check`): core Today code, which the Shopify pack's
// routine names as its handler (packs/ecommerce-shopify/routines/routine.ts), so the check reads every tool the brand
// connected, not the store alone. W2's end handler calls `run` before its batch and commits the returned statements in
// the same D1 batch as the slot's `ended` mark, its Activity line and its notices, so a retry re-runs the same batch.
// Pure apart from its reads (the hub's tool and connection lists, the turn's tool calls, the day's
// stored figures); every statement is idempotent for the slot. Today never parses prose: a result that isn't a
// valid structured result saves nothing, and a failed turn's output is never saved, even when present. A valid run
// also stores the day's picked questions built from its leads.
//
// What the run read, couldn't read and why comes from the hub's lists and the turn's own allowed calls, never from the
// model's claims: a tool connected but never called, or one whose login ended, is skipped, and its earlier cards stay.
import { ITEMS_MAX, KIND_KEYS, PROBLEM_KINDS, morningCheckWireSchema } from '../../shared/contract/today.ts'
import type { MorningCheckLead, TodayItem } from '../../shared/contract/today.ts'
import { dayPicks } from '../../shared/day-picks.ts'
import { LEADS } from '../../shared/picks.ts'
import { addNotice } from '../notices/store.ts'
import { hashId } from '../routines/keys.ts'
import type { EndOutcome, EndSlot, ResultContext, ResultHandler, ResultOutput } from '../routines/results.ts'
import { LOW_STOCK, besideLowStock, checkLowStock } from '../stock/card.ts'
import { itemId } from './ids.ts'
import { normaliseResult } from './normalise.ts'
import type { Normalised } from './normalise.ts'
import { KIND_TOOLS, checkTools, checkedTools, everyGap, isKindTool, keepRead, shortListed, skippedGaps, skippedTools, toolOwners, toolsRead, unreadAreas } from './coverage.ts'
import type { BrandConnection, SkippedTool } from './coverage.ts'
import { brandConnections, customTools, picksInsert, readableOf, starterToolsOf } from './picks.ts'
import type { FiguresRepick } from './figures-task.ts'
import { intlZone } from '../routines/slots.ts'
import { brandZone, carryForward, earlierFinds, itemUpsert, kindsReadFrom, salesChangeLead, withSalesLead } from './result.ts'
import { checkRunReport, resultReport, stoppedReport } from './report.ts'
import { checkedFixes, clearKinds } from './fix-close.ts'
import { clockWords, stoppedStepsOf } from './view.ts'
import type { CallFacts, ProgressPlan } from './view.ts'
import { cardLeftOut, heldToRules } from './rules.ts'
import { openRules } from './rules-store.ts'
import { leftOutLine } from '../../shared/contract/today-reasons.ts'
import { checkedWords, fixedWords, foundWords, incompleteSummary } from './words.ts'
import { gapOf, unitOf, unitParts } from '../../shared/contract/today-kinds.ts'
import type { ModelStop } from '../../shared/today-cards.ts'
import { CHECK_OFF_SETTING, checkToolsOff } from '../../shared/contract/settings-table.ts'
import type { CheckOffTool } from '../../shared/contract/settings-table.ts'
import { STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes } from '../../shared/protocol/index.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import type { ToolInfo } from '../../hub/index/contract.ts'

/** A gap whose unit no problem kind reads: only a lead does. */
const leadOnly = (g: string): boolean => {
  const u = unitOf(g)
  return u !== null && !KIND_KEYS.some(k => PROBLEM_KINDS[k].reads.includes(u))
}

/** The hub's connector name for a Shopify store (`ToolInfo.connector`). */
export const SHOPIFY = 'shopify'
const JOB = 'morning-check'

/**
 * Whether a run's query ended because the model service refused it or didn't answer, by the API status alone: 400 (what
 * the service answers at a spend limit), 401, 402 and 429, and every 5xx (the spend gate answers one itself when the
 * service gives nothing). 403, 404, 413 and 499 are left out: the gate answers those for reasons of its own. Known gap:
 * a 400 can also be a request that was wrong, which a status can't tell apart; running again is still the step.
 */
const modelUnavailable = (status: number | undefined): boolean => status !== undefined && ([400, 401, 402, 429].includes(status) || status >= 500)

/** Why the run's model call ended it: our own limit when the gate named one, else the model service by its status; null for any other end. */
const modelStopOf = (end: EndOutcome): ModelStop | null =>
  end.failure !== 'sdk_error' ? null : end.ownLimit ?? (modelUnavailable(end.apiStatus) ? 'model_unavailable' : null)

/** The instant an item's `since` names, or null when it isn't one (the SDK doesn't enforce `format`, L-7). */
const instantOrNull = (s: string | null) => {
  if (s === null) return null
  const ms = Date.parse(s)
  return Number.isNaN(ms) ? null : { iso: new Date(ms).toISOString(), ms }
}

/**
 * The store's figures, its stored figure days, and its sales and stock by variant belong to the shop they were read from:
 * with no store, Today shows none ("No Shopify: summary null"), and a store connected later (another shop) reads its own
 * 14 days again. What a person said about buying a product stays.
 */
const storeGone = (db: D1Database): D1PreparedStatement[] => ['today_summaries', 'today_figure_days', 'stock_sales_days', 'stock_levels'].map(t => db.prepare(`DELETE FROM ${t}`))

/**
 * Nothing the check can read: no store and no readable brand-wide tool. The figures go, and so do the day's picks, which
 * belong to the tools they were read from (a tool connected later gets its picks from its own first check).
 */
const storeCleared = (db: D1Database): D1PreparedStatement[] => [...storeGone(db), db.prepare('DELETE FROM today_picks')]
const notConnected = (db: D1Database): ResultOutput => ({
  statements: storeCleared(db), summary: "Shopify isn't connected", failure: 'not_connected', noFigures: true, report: stoppedReport('not_connected'),
})

/**
 * The hub's tools, by name and connector, and whether the list is short of a connection it couldn't read in time: none
 * when it says nothing is set up; any other hub error throws, so the end is retried. A short list is read once more, and
 * one still short goes through as it is (`shortListed`): a throw would retry the end, and a connection that errors every
 * time would hold it until the scheduler gives up on it.
 */
async function hubTools(ctx: ResultContext, slot: EndSlot): Promise<{ tools: Pick<ToolInfo, 'name' | 'connector'>[]; partial: boolean }> {
  const requestId = await hashId('mc_', slot.slot_key)
  const once = async () => {
    // Copied and released at once (shared/rpc-answer.ts), a backstop: this runs inside BrandAgent (routine-end).
    const tools = plainAnswer(await ctx.hub.listTools({ kind: 'server', job: JOB, requestId }))
    if (tools.ok) return { tools: checkTools(tools.value), partial: tools.partial === true }
    if (tools.error.code !== 'not_configured') throw new Error(`morning check: the hub's tool list failed (${tools.error.code})`)
    return { tools: [], partial: false }
  }
  const first = await once()
  return first.partial ? once() : first
}

export async function morningCheck(slot: EndSlot, end: Parameters<ResultHandler['run']>[1], ctx: ResultContext): Promise<ResultOutput & { normalised?: Normalised }> {
  // A slot that already ended has its result: a re-delivery writes nothing more (the slot's own statements are guarded the same way).
  if (slot.state === 'ended') return { statements: [], summary: null }
  // 0. What can the check read? The store when the hub lists a Shopify tool; else any brand-wide connection it can read
  // now. With neither, nothing ran that Today could show.
  const { tools, partial } = await hubTools(ctx, slot)
  const shopify = tools.some(t => t.connector === SHOPIFY)
  // The tools an Admin switched off for the check, as the slot was made with them: the turn couldn't list or call their
  // connections, so here they stand as if never connected (no read, no gap, no skipped tool, and no earlier card kept).
  // The day's picks still ask about them: a person's own task reads them as before. A connection a short list left out
  // is unavailable to the check's account of its read (the picks still ask about it).
  const off = new Set(slot.toolsOff ?? [])
  const notOff = (all: readonly BrandConnection[]) => all.filter(c => c.logo === null || !off.has(c.logo))
  const inCheck = (all: readonly BrandConnection[]) => notOff(shortListed(all, tools, partial))
  /** The switched-off tools the brand has connected: the ones a report says were left out. */
  const offNamed = (all: readonly BrandConnection[]) => KIND_TOOLS.filter(t => off.has(t) && all.some(c => c.logo === t))
  const listConnections = async () => brandConnections(ctx.connections, await hashId('mcc_', slot.slot_key))
  // When Shopify isn't listed as readable, distinguish paused (keep its figures and open cards, report it skipped) from
  // disconnected (clear its figures). Fail loud if the hub can't answer, so the end retries.
  const isShopifyPaused = async (): Promise<boolean> => {
    if (shopify) return false
    const answer = plainAnswer(await ctx.connections.listAccounts({ kind: 'server', job: JOB, requestId: await hashId('mca_', slot.slot_key) }))
    if (!answer.ok) throw new Error(`morning check: the hub's account list failed (${answer.error.code})`)
    return answer.value.some(a => a.connector === SHOPIFY && a.configured && a.status.paused)
  }
  // With the store connected the check runs whatever else is, so the connections are asked for only once the turn's
  // result is in; without it, they decide whether there is anything to read at all.
  let connections: BrandConnection[] | null = shopify ? null : await listConnections()
  // A paused store keeps its figures and open cards and is reported skipped, so it takes the check's paused path even
  // when nothing else is readable; only a disconnected store or a brand with no readable check tool has nothing to run.
  const shopifyPaused = await isShopifyPaused()
  // Whether there is anything to read is the hub's word on each connection, never a short tool list's: a run that read
  // a tool the list left out goes on below, where that tool is `unavailable`.
  if (!shopify && !shopifyPaused && !readableOf(notOff(connections!)).some(c => isKindTool(c.logo))) {
    const skipped = skippedTools({ shopify: false, connections: notOff(connections!), read: new Set(), gaps: [] })
    if (skipped.length === 0) return notConnected(ctx.db)
    // A connected check tool that can't be read now names that tool, never "Shopify isn't connected": an incomplete
    // result with every unit of it a gap, and its reason on the slot for Today's role wording and reconnect prompt.
    const gaps = skippedGaps(skipped)
    const carry = carryForward(ctx.db, slot, gaps)
    return {
      statements: [...storeCleared(ctx.db), ...(carry === null ? [] : [carry])],
      summary: incompleteSummary(0, gaps) + checkedWords(skipped.map(s => s.tool)),
      failure: 'incomplete',
      noFigures: true,
      meta: { failedStep: null, readAreas: null, skippedTools: skipped },
      report: resultReport({ cards: [], more: [], checked: [], gaps, skipped, off: offNamed(connections!), leads: [], overtaken: false }),
    }
  }
  // A disconnected store clears its figures; a paused store keeps them (and skips the follow-up read).
  const storeOff: Pick<ResultOutput, 'noFigures'> & { statements: D1PreparedStatement[] } = shopify
    ? { statements: [] }
    : shopifyPaused ? { statements: [], noFigures: true } : { statements: storeGone(ctx.db), noFigures: true }
  const calls = (await ctx.db.prepare('SELECT n, hook, tool, decision FROM tool_calls WHERE turn_id = ? ORDER BY n').bind(ctx.turnId).all<CallFacts>()).results
  // A call is recorded when it is allowed, before it runs, so one that failed is told from the turn's own steps: a tool
  // that never answered was not read, whatever the result says.
  const unanswered = new Set(ctx.outcomes === undefined ? [] : await ctx.outcomes.failedTools(ctx.turnId))
  const answered = calls.filter(c => !unanswered.has(c.tool))
  const failedCalls = calls.filter(c => unanswered.has(c.tool))
  /** What the run read and couldn't, from the hub's lists and the turn's allowed calls that answered. */
  const account = (conns: readonly BrandConnection[], gaps: readonly string[]) => {
    const readable = readableOf(conns)
    const owners = toolOwners(tools, readable)
    const read = toolsRead(answered, owners)
    const plan: ProgressPlan = { owners, tools: [...(shopify ? ['shopify' as const] : []), ...readable.flatMap(c => (isKindTool(c.logo) ? [c.logo] : []))] }
    return { read, plan, owners, skipped: skippedTools({ shopify, shopifyPaused, connections: conns, read, gaps }) }
  }
  const metaOf = (skipped: readonly SkippedTool[], stopped: { failedStep: string | null; readAreas: string[] } | null): NonNullable<ResultOutput['meta']> =>
    ({ failedStep: stopped?.failedStep ?? null, readAreas: stopped?.readAreas ?? null, skippedTools: skipped })
  /** A run that saved nothing: what it was reading when it stopped, and the store's figures gone if the store is. */
  const failed = async (summary: string, failure: 'run_failed' | 'invalid_result', finished: boolean, modelStop: ModelStop | null = null): Promise<ResultOutput> => {
    const a = account(inCheck(connections ??= await listConnections()), [])
    // The model is asked again only once a read has answered, so a run it ended stopped on no tool.
    const stopped = stoppedStepsOf(calls, a.plan, finished || modelStop !== null)
    const why = modelStop ?? (failure === 'invalid_result' ? 'invalid' : 'didnt_finish')
    return { ...storeOff, summary, failure, ...(modelStop === null ? {} : { turnFailure: modelStop }), meta: metaOf(a.skipped, stopped), report: stoppedReport(why, stopped.failedStep) }
  }
  // 1. A turn that didn't finish (stopped, interrupted, cancelled, failed), or ended with no structured output.
  if (end.outcome !== 'done' || end.failure !== null || end.structuredOutput === null || end.structuredOutput === undefined) {
    return failed("didn't finish", 'run_failed', end.outcome === 'done' && end.failure === null, modelStopOf(end))
  }
  // How near the result came to the cap a turn's result may not pass, by size alone: none of its content is logged.
  console.log({ event: 'store_check_output', jsonBytes: jsonBytes(end.structuredOutput), maxBytes: STRUCTURED_OUTPUT_MAX_BYTES })
  // 2. Normalise cosmetic overruns, then check. A structural error saves nothing.
  const checked = normaliseResult(end.structuredOutput)
  if ('invalid' in checked) return failed("didn't give a valid result", 'invalid_result', true)
  const { counts } = checked.ok
  // Low stock is worked out in code from this check's own stock reads (stock/card.ts), never by the model: one it reports is
  // dropped, and so is what it says a rule left out of it.
  const { items: reported, more: moreKinds, ignored } = checked.ok.result
  const result = { ...checked.ok.result, items: reported.filter(i => i.key !== LOW_STOCK), more: moreKinds.filter(k => k !== LOW_STOCK), ignored: ignored.filter(e => e.kind !== LOW_STOCK) }
  const rules = slot.rules ?? []
  const stock = shopify ? await checkLowStock(ctx.db, slot.claimed_at_ms, rules) : null
  const lowStock = stock === null || stock === 'unread' ? null : stock.card
  // 3a. Dedupe rule 7's reads first: which of the result's ids the date already holds, whether this is a later check,
  // and whether a newer-claimed valid run of the day has already ended (this run is overtaken).
  const { stored, laterCheck, overtaken } = await earlierFinds(ctx.db, slot, await Promise.all([...result.items, ...(lowStock === null ? [] : [lowStock])].map(i => itemId(i.key, slot.local_date))))
  // An overtaken run stores nothing on Today, but its report is kept on its slot and names every tool it read, so it
  // asks for the connections as any run does.
  const everyConnection = connections ?? await listConnections()
  const conns = inCheck(everyConnection)
  // A gap the turn names in a switched-off tool is no gap: it wasn't there to read. A run incomplete only for such gaps is complete.
  let gaps: string[] = result.gaps.filter(g => { const u = unitOf(g); return u === null || !off.has(unitParts(u).tool) })
  let coverage = result.coverage === 'incomplete' && result.gaps.length > 0 && gaps.length === 0 ? 'complete' : result.coverage
  // What the team's rules left out, held to the rules its slot was made with. Of a kind whose tools the turn never called
  // there is nothing to say: that tool is unread. A kind something was left out of with no rule for it can't be told from
  // a clear one, so it counts as not read: the run is incomplete and the kind's earlier card stays.
  const { leftOut, refused } = heldToRules(keepRead(result.ignored.map(e => ({ ...e, key: e.kind })), [], account(conns, []).read, shopify).items, rules)
  if (stock !== null && stock !== 'unread') leftOut.push(...stock.leftOut)
  if (refused.length > 0) {
    console.warn({ event: 'store_check_rule_refused', kinds: refused, rules: rules.length })
    coverage = 'incomplete'
    gaps = [...new Set([...gaps, ...refused.flatMap(k => PROBLEM_KINDS[k].reads.map(gapOf))])]
  }
  // A gap no problem kind reads (Slack's messages, read only for a lead) costs only the leads read from it: alone it
  // never makes the run incomplete, and the report still names it.
  const leadUnits = new Set(gaps.filter(leadOnly).map(unitOf))
  let leads = result.leads.filter(l => !LEADS[l.kind].reads.some(u => leadUnits.has(u)))
  if (coverage === 'incomplete' && gaps.length > 0 && gaps.every(leadOnly)) coverage = 'complete'
  // 2b. A turn that got no answer from the hub read nothing: a `complete` claim becomes incomplete with every unit it could have
  // read a gap, and its leads go whatever it claimed (a figure from no read is no figure). It comes after both rules
  // above, so neither can turn a run that read nothing back into a complete one.
  if ((coverage === 'complete' || leads.length > 0) && !answered.some(c => c.decision === 'allow' && c.tool.startsWith('mcp__apps__'))) {
    if (coverage === 'complete') gaps = everyGap(shopify, conns)
    coverage = 'incomplete'
    leads = []
  }
  // An incomplete run with no gaps of its own names the tools it couldn't read at all (a paused store alone, say), by
  // what the turn did read, so its card lists what went unread rather than an empty overflow; a tool it read is no gap.
  if (coverage === 'incomplete' && gaps.length === 0) gaps = skippedGaps(account(conns, []).skipped)
  // 2b''. A connected tool the turn never read makes the run incomplete, with every unit of that tool a gap, so Today's
  // card names it beside any gap the run named itself. It comes after every rule above, so none can turn it back into a
  // complete run. Only a `not_read` tool: a paused, signed-out or unanswering one has its own notice and leaves the run
  // as it was. When that alone made a complete run incomplete and the run read a check tool, the card is the whole of
  // it: it rings no Admin and posts no alert (`noAlert`), unless a read was tried and failed. A run that read none of its check tools (a script, or only a
  // tool no kind reads) alerts like one that read nothing.
  let unreadOnly = false
  const { read: readSoFar, skipped: skippedSoFar, owners } = account(conns, gaps)
  const unreadTools = skippedSoFar.filter(s => s.reason === 'not_read')
  // The store is held to it area by area: one answered read doesn't vouch for the areas the turn never read.
  const areas = shopify ? unreadAreas(answered, failedCalls, owners) : { gaps: [], failed: false }
  if (unreadTools.length > 0 || areas.gaps.length > 0) {
    const tried = toolsRead(failedCalls, owners)
    unreadOnly = coverage === 'complete' && [...readSoFar].some(isKindTool) && !areas.failed && !unreadTools.some(s => tried.has(s.tool))
    coverage = 'incomplete'
    gaps = [...new Set([...gaps, ...areas.gaps, ...skippedGaps(unreadTools)])]
  }
  // Stock reads that didn't finish are a gap like any other: the earlier low stock card stays, and the card names them. On
  // their own they are no Admin's to fix, so they post no alert.
  if (stock === 'unread') {
    if (coverage === 'complete') unreadOnly = true
    coverage = 'incomplete'
    gaps = [...gaps, 'stock']
  }
  const { read, skipped } = account(conns, gaps)
  // A lead read from an area the run couldn't read in full is no figure either: it is dropped before the picks and
  // the stored leads.
  if (coverage === 'incomplete') { const units = new Set(gaps.map(unitOf)); leads = leads.filter(l => !LEADS[l.kind].reads.some(u => units.has(u))) }
  // 2b'. A card, lead or extra kind (`more`) of a kind whose tool the turn never called is dropped and counted (Shopify's
  // own keep the backstop above while the store is connected).
  const kept = keepRead(result.items, leads, read, shopify)
  const cards = kept.items.filter(i => {
    const out = cardLeftOut(rules, i)
    if (out !== null) leftOut.push(...out)
    return out === null
  })
  const keptMore = keepRead(result.more.map(key => ({ key })), [], read, shopify)
  const { cards: listed, over } = lowStock === null ? { cards, over: null } : besideLowStock(cards, ITEMS_MAX)
  const more = [...keptMore.items.map(m => m.key), ...(over === null ? [] : [over.key])]
  // Every unit the run couldn't read: the gaps it named, every unit of a tool it couldn't read at all, and a paused store's stock.
  const unread = [...gaps, ...skippedGaps(skipped), ...(shopifyPaused ? ['stock'] : [])]
  // The sales change stands only beside a run that read what that lead reads, as every lead does.
  const unreadUnits = new Set(unread.map(unitOf))
  const salesAllowed = shopify && !LEADS['sales-change'].reads.some(u => unreadUnits.has(u))
  leads = await withSalesChange(ctx.db, slot, kept.leads, salesAllowed)
  // 2c. The items, with their ids for the date.
  const foundAt = { iso: new Date(ctx.nowMs).toISOString(), ms: ctx.nowMs }
  const items: TodayItem[] = await Promise.all([
    ...listed.map(({ since, ...rest }) => ({ ...rest, since: instantOrNull(since) })), ...(lowStock === null ? [] : [lowStock]),
  ].map(async i => ({ ...i, id: await itemId(i.key, slot.local_date), foundAt, routineRun: ctx.runId })))
  // 3. One idempotent statement per item. An overtaken run stores nothing: Today shows the newer run, and a row stored
  // now would make a later check's find of the same kind look already stored, so its bell wouldn't ring.
  const statements = overtaken ? [] : [...storeOff.statements, ...items.map(it => itemUpsert(ctx.db, slot, ctx.runId, it, ctx.nowMs))]
  // 3b. The earlier run's cards of the units this run couldn't read stay on Today (dedupe rule 4), and so do those of the
  // kinds it found past the cap (`more`): they still hold, so their cards never go as if cleared. A tool it did read
  // clears the cards it didn't find again.
  const carry = overtaken ? null : carryForward(ctx.db, slot, unread, more)
  if (carry !== null) statements.push(carry)
  // 3b'. The fixes of the kinds it read and didn't find: a finished one is confirmed, a stopped one closes.
  if (!overtaken) {
    const clear = clearKinds({ read, unread: unreadUnits, found: new Set([...result.items.map(i => i.key), ...result.more, ...(lowStock === null ? [] : [LOW_STOCK]), ...leftOut.map(l => l.kind)]) })
    const clock = clockWords(slot.local_time ?? intlZone(await brandZone(ctx.db))(ctx.nowMs).time)
    for (const s of await checkedFixes(ctx.db, { clear, claimedAtMs: slot.claimed_at_ms, clock, nowMs: ctx.nowMs, tasks: ctx.tasks })) statements.push(ctx.db.prepare(s.sql).bind(...s.params))
  }
  // 3c. The day's picks, stored with the run (an overtaken run stores none: Today serves the newer run's). Today's
  // areas are this run's cards and, when incomplete, the areas of the kinds its gaps name (their cards may be carried).
  // A tool it never read leaves its areas open: its starters ask about it whatever the run did.
  const skipAreas = [...new Set([...items.map(i => i.area), ...(coverage === 'incomplete' ? kindsReadFrom(gaps).map(k => PROBLEM_KINDS[k].area) : [])])]
  // The readable tools: the built-in ones the tool list names (Shopify), and those connected by address, by vendor;
  // and the connections no starter table names, each with its saved name.
  let figuresRepick: FiguresRepick | undefined
  if (!overtaken) {
    const readable = readableOf(everyConnection)
    const custom = await customTools(ctx.db, readable)
    const picksInput = { leads, skipAreas, readable: [...tools.map(t => t.connector), ...starterToolsOf(readable)], custom }
    const picks = dayPicks({ ...picksInput, fromRun: slot.slot_key })
    if (picks !== null) statements.push(picksInsert(ctx.db, slot, ctx.runId, leads, picks, ctx.nowMs))
    // The day's first check (a weekend's only one) runs before its figures are read, so it has no sales change to
    // give: the figures task that follows deals its picks again, with this run's own inputs, once the day's summary
    // says there is one.
    if (picks !== null && salesAllowed && !leads.some(l => l.kind === 'sales-change')) figuresRepick = { localDate: slot.local_date, runId: ctx.runId, ...picksInput }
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
  // An overtaken run records no account of its read on its slot: Today never shows it. Nor does it read the figures: the
  // newer check's own figures task does, and one scheduled now would take its place (one task id) and drop its re-pick.
  const base = { statements, normalised: counts, ...(overtaken ? {} : { meta: metaOf(skipped, null), ...(leftOut.length > 0 ? { leftOut } : {}) }), ...(storeOff.noFigures || overtaken ? { noFigures: true as const } : {}), ...(figuresRepick ? { figuresRepick } : {}) }
  // The tools it checked (what its receipt lists), in words only when there is more than the store. Without the store,
  // a run that read nothing and named no gap still checked the tools it could have read.
  const named = checkedTools(read, gaps, shopify)
  const tail = checkedWords(named.length > 0 ? named : skipped.map(s => s.tool)) + fixedWords({ ...counts, unread: kept.unread + keptMore.unread })
  // The run's report, from the cards it stored (an overtaken run's stay off Today, and its report says so).
  const report = resultReport({ cards: items, more, checked: named, gaps, skipped, off: offNamed(everyConnection), leads, leftOut: leftOutLine(leftOut)?.text ?? null, overtaken })
  // What it found: a card for each item, and the kinds past the cap. Finding more than Today shows is no failure.
  const found = items.length + more.length
  // 4. Incomplete: the items are saved and W2 tells the admins; the summary names the gaps from the fixed list.
  if (coverage === 'incomplete') return { ...base, report, summary: incompleteSummary(found, gaps, items.length) + tail, failure: 'incomplete', ...(unreadOnly ? { noAlert: true as const } : {}) }
  return { ...base, report, summary: foundWords(found, items.length) + tail, activity: { template: 'morning_check_ran', fields: { items: found } } }
}

/**
 * The run's leads with the sales change worked out in code (result.ts `salesChangeLead`): the model's own sales-change
 * lead is replaced where it stood, or the code's is added last, or none stays when the figures show no clear move.
 * `allowed` false (no store, or a run that couldn't read what the lead reads): none.
 */
async function withSalesChange(db: D1Database, slot: EndSlot, leads: readonly MorningCheckLead[], allowed: boolean): Promise<MorningCheckLead[]> {
  return withSalesLead(leads, allowed ? await salesChangeLead(db, slot.local_date) : null)
}

/** The tools an Admin switched off for the check now (`t:check_off`, the routine sheet's "Reads" list): none when unset or reset. */
export async function checkToolsOffNow(db: D1Database): Promise<CheckOffTool[]> {
  const row = await db.prepare("SELECT value_json FROM settings WHERE owner = 'brand' AND key = ?").bind(CHECK_OFF_SETTING).first<{ value_json: string }>()
  return checkToolsOff(row ? JSON.parse(row.value_json) : null)
}

export const morningCheckHandler: ResultHandler = {
  outputFormat: { type: 'json_schema', schema: morningCheckWireSchema() },
  run: morningCheck,
  report: checkRunReport,
  toolsOff: checkToolsOffNow,
  rules: openRules,
}
