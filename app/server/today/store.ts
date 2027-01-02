// The `today` store slot: Today's read (route 57), the set-aside write (route 58) and a fix's claim (route 179). Every method
// takes data and returns data (the store contract in server/routes.ts). Reads parse each stored item again
// (`StoredTodayItemSchema`: a kind, area or severity a newer build stored still reads, for a rollback) and fail loud on
// a row that doesn't parse.
import type { Problem } from '../../shared/contract/problem.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today-kinds.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { StoredTodayItemSchema, TodaySummaryReadSchema } from '../../shared/contract/today.ts'
import type { Instant } from '../../shared/contract/common.ts'
import type { StoredTodayItem, TodayAnswer, TodayAside, TodayAsideReason, TodayFix, TodayHandled, TodaySummary } from '../../shared/contract/today.ts'
import { recordActivity } from '../activity/store.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditHook } from '../db/audit.ts'
import { writeStamp } from '../db/ids.ts'
import type { At, Outcome } from '../db/members.ts'
import { all, first, runBatch, storage, stmt } from '../db/sql.ts'
import type { Stmt } from '../db/sql.ts'
import { intlZone, prevDate } from '../routines/slots.ts'
import { stockDaysFor } from '../stock/day-levels.ts'
import { brandCurrency, brandZone, isKept, keptWords } from './result.ts'
import { askableAdmins, cansOf, restocksBefore, stopWasSent } from './can.ts'
import type { Restock } from './stopped.ts'
import type { CanCard } from './can.ts'
import { cardId, MORNING_CHECK_ROUTINE } from './ids.ts'
import { fixResult, fixSteps } from './fix-result.ts'
import { STARTING_MS, asideCards, busyOf, claimStmts, closeForAside, closedByAside, closedFixes, fixState, foundSince, kindOfItem, openFixes, restartStmt, turnKeyOf, viewFix } from './fixes.ts'
import type { FixNow, FixTasks, OpenFix, WithClaim } from './fixes.ts'
import { tieToAside, untieWithAside } from './rules-store.ts'
import { withdrawForSetAside } from '../outbox/fix-set-aside.ts'
import { cardProblem, toProblem } from './problem.ts'
import { brandConnections, readableOf, storedPicks } from './picks.ts'
import { SUMMARY_SERVED_MS } from './figures.ts'
import { checkTools, isKindTool, shortListed, toolOwners } from './coverage.ts'
import { byNewest, durationOf, endOf, nextCheckMs, offToolsOf, progressOf, receiptOf, shownStanding, skippedToolsOf, storedLeftOut, storedSkippedTools, storedStoppedMeta, todayView } from './view.ts'
import type { CallFacts, ProgressPlan, RoutineFacts, SlotFacts } from './view.ts'
import type { ConnectGateway, ReadGateway } from '../../hub/index/contract.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import { hashId } from '../routines/keys.ts'
import { safeError } from '../safe-error.ts'
import { pendingRetry } from '../routines/retry.ts'
import { CREATOR_PERSONAL, mayReadRunChat } from '../routines/run-access.ts'
import type { RunAccess } from '../routines/run-access.ts'

interface AsideRow {
  asked: number | null
  why: string | null
  item_id: string
  reason: 'snoozed' | 'dismissed' | 'declined' | 'done' | null
  by: string
  at_ms: number
  rev: number
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const record = (r: AsideRow): TodayAside => ({ reason: r.reason, ...(r.asked === null || r.reason !== 'done' ? {} : { asked: r.asked === 1 }), ...(r.why === null ? {} : { why: r.why }), at: instant(r.at_ms), by: r.by, loggedAt: instant(r.at_ms), rev: r.rev })

/**
 * Whether a record hides its item now: a snooze until the brand's next local day after `at`, a dismissal or a done for good
 * (`declined` is hidden too). A card that turned red (`redAtMs`) after it was snoozed or dismissed is back: the person
 * set aside the calmer one, and a red problem is never hidden unsaid. Set aside again since, it stays away.
 */
export function hides(r: Pick<AsideRow, 'reason' | 'at_ms'>, nowMs: number, zone: (ms: number) => { date: string }, redAtMs?: number): boolean {
  if (r.reason === null) return false
  if ((r.reason === 'snoozed' || r.reason === 'dismissed') && redAtMs !== undefined && redAtMs > r.at_ms) return false
  if (r.reason === 'snoozed') return zone(nowMs).date <= zone(r.at_ms).date
  return true
}

/** A fix the caller holds, for route 179. */
export interface StartedFix { kind: ProblemKey; chatId: string; startedBy: string; turnKey: string; send: boolean; /** For its first message: all the card lists was stopped already, and what earlier fixes of the kind added to stock. */ stopped: boolean; restocks: Restock[] }

interface Shown {
  /** The cards to list, in order: the shown run's items, the open and today's set-aside fixes' own cards it no longer has, then the status cards. */
  problems: Problem[]
  /** Which of them are the shown run's items (not status cards): what the handled list may hold. */
  itemIds: Set<string>
  /** The open fixes, by the id of the card each is on: the shown run's item of its kind, else the one it was started from. */
  fixed: Map<string, FixNow>
  /** The listed card of a kind with no open fix on it, and when it was last found: the one a closed fix may cover. */
  free: Map<string, Pick<ItemRow, 'found_claimed_at_ms'> & { id: string }>
  /** The cards the shown run doesn't have whose set-aside closed a fix today: handled, or listed again after an Undo. */
  setAside: Set<string>
  /** What each listed problem's button is worked out from, by its card's id: a status card, and a kind this build has no rule for, have none. */
  cards: Map<string, CanCard>
  /** Whether the shown run's items are today's, yesterday's beside today's failed or missing check (served as `previous`), or withheld beside a paused check. */
  standing: 'today' | 'previous' | 'paused'
  /** The scenes' fields the shown run and the running check give. */
  scene: Pick<TodayAnswer, 'progress' | 'receipt' | 'skippedTool' | 'skippedTools' | 'offTools' | 'leftOut' | 'durationMs' | 'stoppedMeta'>
  /** The shown run's items a later check of today found red after an earlier one found them amber. */
  escalated: Set<string>
  /** When each shown item that turned red today did. */
  redAt: Map<string, number>
  /** Which of them are items of the shown run or cards: every id the aside rows may name. */
  ids: string[]
  zone: (ms: number) => { date: string }
  /** The shown items a later check of today found first, and when their rows were stored. */
  newAt: Record<string, Instant>
  check: { lastAt: Instant | null; nextAt: Instant | null }
  /** The slot whose picks Today serves: the shown run's, or null when no run is shown or today's check found no store. */
  picksSlot: string | null
}

/**
 * The hub's lists: its tools and connections, for a running check's sources across every connected tool, and its
 * accounts, for the permissions a card's button needs (unknown without it). Absent (a test, a build without the
 * hub bound): the store's sources alone.
 */
export interface TodayHub { tools: Pick<ReadGateway, 'listTools'>; connections: Pick<ConnectGateway, 'listConnections'>; accounts?: Pick<ConnectGateway, 'listAccounts'> }

type RoutineSelect = { id: string; enabled: number; deleted_at_ms: number | null; days_mask: number; hour: number; minute: number; month_day: number | null; more_times: string | null; more_days_mask: number | null; updated_at_ms: number }
interface ItemRow { item_json: string; local_date: string; created_at_ms: number; first_slot_key: string | null; claimed_at_ms: number; found_claimed_at_ms: number | null }
const ITEM_ROW = 'item_json, local_date, created_at_ms, first_slot_key, claimed_at_ms, found_claimed_at_ms'

/** `tasks`: the BrandAgent, for what a fix's task is doing; needed as soon as a fix is open. */
export function todayStore({ db, hook = s => s, hub, tasks }: { db: D1Database; hook?: AuditHook; hub?: TodayHub; tasks?: FixTasks }) {
  const prep = (s: Stmt): D1PreparedStatement => db.prepare(s.sql).bind(...s.params)

  /**
   * The tools a running check can read, from the hub's lists, as the end reads them (check.ts). The card's sources are
   * cosmetic: a hub that can't answer now leaves the store's sources alone, logged, rather than failing Today.
   */
  async function progressPlan(turnId: string, off: readonly string[]): Promise<ProgressPlan | undefined> {
    if (hub === undefined) return undefined
    try {
      const requestId = await hashId('tdp_', turnId)
      // One read, unlike the end: a hanging connection costs the hub's whole list deadline each time and Today waits on
      // it. A short list leaves that connection out here, and the page's next read while the check runs asks again.
      const tools = plainAnswer(await hub.tools.listTools({ kind: 'server', job: 'today', requestId }))
      const listed = tools.ok ? checkTools(tools.value) : []
      if (!tools.ok && tools.error.code !== 'not_configured') {
        console.error({ event: 'today_progress_hub_failed', code: tools.error.code })
        return undefined
      }
      // A tool switched off for this run isn't one it reads: it never shows as waiting.
      const connections = shortListed(await brandConnections(hub.connections, requestId), listed, tools.ok && tools.partial === true)
      const readable = readableOf(connections).filter(c => c.logo === null || !off.includes(c.logo))
      const store = listed.some(t => t.connector === 'shopify')
      return { owners: toolOwners(listed, readable), tools: [...(store ? ['shopify' as const] : []), ...readable.flatMap(c => (isKindTool(c.logo) ? [c.logo] : []))] }
    } catch (e) {
      console.error({ event: 'today_progress_hub_failed', error: safeError(e) })
      return undefined
    }
  }

  /** The chat of each run that found a shown item, by run id, for a run any viewer may open (run-access.ts). */
  async function runChats(runIds: readonly string[]): Promise<Map<string, string>> {
    if (runIds.length === 0) return new Map()
    const rows = await all<RunAccess & { run_id: string; chat_id: string }>(db, stmt(
      `SELECT s.run_id, s.chat_id, s.turn_id, s.creator_id, ${CREATOR_PERSONAL} AS creator_personal FROM routine_slots s WHERE s.run_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(runIds)]),
    ))
    // No viewer is named here: a run only its creator may read (a team routine with personal connections) names no chat.
    return new Map(rows.filter(r => mayReadRunChat(r, '')).map(r => [r.run_id, r.chat_id]))
  }

  const itemsById = async (ids: readonly string[]): Promise<{ item: StoredTodayItem; row: ItemRow }[]> =>
    ids.length === 0 ? [] : (await all<ItemRow>(db, stmt(`SELECT ${ITEM_ROW} FROM today_items WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`, JSON.stringify(ids))))
      .map(r => ({ item: StoredTodayItemSchema.parse(JSON.parse(r.item_json)), row: r }))

  /**
   * The stored items of open fixes the shown run has no card for. Retention keeps an item while an open fix names it, so
   * one that's gone is broken data: logged, and that fix isn't shown, so the rest of Today still opens.
   */
  async function fixItems(fixes: readonly OpenFix[]): Promise<{ item: StoredTodayItem; row: ItemRow }[]> {
    const found = await itemsById(fixes.map(f => f.item_id))
    for (const f of fixes) if (!found.some(i => i.item.id === f.item_id)) console.error({ event: 'today_fix_item_gone', fixId: f.id, itemId: f.item_id })
    return found
  }

  async function shown(nowMs: number, viewerIsAdmin = false, open: readonly FixNow[] = []): Promise<Shown> {
    const tz = await brandZone(db)
    const zone = intlZone(tz)
    const today = zone(nowMs).date
    const routineRow = await first<RoutineSelect>(
      db, stmt('SELECT id, enabled, deleted_at_ms, days_mask, hour, minute, month_day, more_times, more_days_mask, updated_at_ms FROM routines WHERE id = ?', MORNING_CHECK_ROUTINE),
    )
    const routine: RoutineFacts | null = routineRow && {
      id: routineRow.id, enabled: routineRow.enabled === 1, deleted: routineRow.deleted_at_ms !== null,
      days_mask: routineRow.days_mask, hour: routineRow.hour, minute: routineRow.minute, month_day: routineRow.month_day,
      more_times: routineRow.more_times, more_days_mask: routineRow.more_days_mask, updatedAtMs: routineRow.updated_at_ms,
    }
    const slots = await all<SlotFacts>(db, stmt(
      `SELECT slot_key, local_date, local_time, state, reason, failure, result_text, claimed_at_ms, started_at_ms, ended_at_ms, turn_id,
          failed_step, read_areas_json, skipped_tools_json, left_out_json, submit_json FROM routine_slots
        WHERE routine_id = ? AND local_date IN (?, ?)`, MORNING_CHECK_ROUTINE, today, prevDate(today),
    ))
    const view = todayView({ nowMs, tz, routine, slots })
    const currency = await brandCurrency(db)
    const rows = view.shown === null ? [] : await all<ItemRow>(
      db, stmt(`SELECT ${ITEM_ROW} FROM today_items WHERE slot_key = ? AND json_extract(item_json, '$.noOrder') IS NOT 1 ORDER BY rowid`, view.shown.slot_key),
    )
    const items = rows.map(r => ({ item: StoredTodayItemSchema.parse(JSON.parse(r.item_json)), row: r }))
    const admins = viewerIsAdmin ? null : view.cards.length === 0 ? [] : await askableAdmins(db)
    // A failed check isn't final while its automatic second try is still to come: its card says when.
    const retry = view.cards.some(c => c.cause === 'failed') ? await pendingRetry(db, MORNING_CHECK_ROUTINE, nowMs) : null
    const retryAt = retry === null ? null : zone(retry.at_ms).time
    const cards = await Promise.all(view.cards.map(async c => cardProblem(c, await cardId(c.localDate, c.cause, c.hashed), currency, admins, retryAt)))
    const ofKind = new Map(items.map(i => [i.item.key, i.item.id]))
    // An answered fix holds nothing: it stands on its card only until a check that began after the answer, which brings the
    // card back as any other when it found the kind, and leaves it out when it couldn't read it.
    const fixes = open.filter(f => {
      if (f.state !== 'answered') return true
      const found = items.find(i => i.item.key === f.kind)
      return found !== undefined ? !foundSince(found.row, f.answered_at_ms!) : view.shown === null || view.shown.claimed_at_ms <= f.answered_at_ms!
    })
    // A kind the shown run found, or whose fix is open again, has its card already.
    const asideToday = (await asideCards(db, nowMs)).filter(a => zone(a.closed_at_ms).date === today && !ofKind.has(a.kind) && !fixes.some(f => f.kind === a.kind)).map(a => a.id)
    const kept = [...await fixItems(fixes.filter(f => !ofKind.has(f.kind))), ...await itemsById(asideToday)]
    const listed = new Set([...items, ...kept].map(i => i.item.id))
    const fixed = new Map(fixes.map(f => [ofKind.get(f.kind) ?? f.item_id, f] as const).filter(([id]) => listed.has(id)))
    const free = new Map([...items, ...kept].filter(i => !fixed.has(i.item.id)).map(i => [i.item.key, { id: i.item.id, found_claimed_at_ms: i.row.found_claimed_at_ms }]))
    const chats = await runChats([...items, ...kept].map(i => i.item.routineRun))
    const stockDays = new Map(await Promise.all([...items, ...kept].flatMap(({ item: { id, reorder } }) => (reorder === undefined ? [] : [stockDaysFor(db, reorder).then(days => [id, days] as const)]))))
    const problems = [...[...items, ...kept].map(i => {
      const chat = chats.get(i.item.routineRun)
      const days = stockDays.get(i.item.id)
      return { ...toProblem(i.item, currency, i.row.created_at_ms, nowMs, today, isKept(i.row) ? keptWords(i.row.found_claimed_at_ms!, today, zone) : undefined), ...(chat === undefined ? {} : { runChatId: chat }), ...(days === undefined ? {} : { stockDays: days }) }
    }), ...cards]
    // A later find: first stored by a run of today that isn't the day's first valid one (a row from before 0900 has no
    // first slot and carries no mark; neither does yesterday's run, nor a card of an earlier day kept for a tool that
    // couldn't be read since).
    const ofToday = items.filter(i => i.row.local_date === today)
    const newAt = Object.fromEntries(ofToday
      .filter(i => view.firstOfDay !== null && i.row.first_slot_key !== null && i.row.first_slot_key !== view.firstOfDay)
      .map(i => [i.item.id, instant(i.row.created_at_ms)]))
    const nextMs = nextCheckMs(routine, tz, nowMs)
    const check = {
      lastAt: view.shown === null ? null : instant(endOf(view.shown)),
      nextAt: nextMs === null ? null : instant(nextMs),
    }
    // The running check's turn: today's newest slot while it is claimed or started (its tool calls are its progress).
    const newestToday = [...slots].filter(sl => sl.local_date === today).sort(byNewest)[0]
    const runningTurn = newestToday && (newestToday.state === 'claimed' || newestToday.state === 'started') ? newestToday.turn_id ?? null : null
    const calls = runningTurn === null ? [] : await all<CallFacts>(db, stmt('SELECT n, hook, tool, decision FROM tool_calls WHERE turn_id = ? ORDER BY n', runningTurn))
    const runningOff = offToolsOf(newestToday ?? null)
    const plan = runningTurn === null ? undefined : await progressPlan(runningTurn, runningOff.map(t => t.tool))
    const progress = progressOf(slots, today, calls, plan)
    // The tools the shown run recorded it couldn't read, from the hub's word and its calls; a run from before it
    // recorded them names those its gaps cover.
    const skipped = (view.shown === null ? null : storedSkippedTools(view.shown.skipped_tools_json, endOf(view.shown))) ?? skippedToolsOf(view.cards)
    // A failed card's run: the step it stopped on and what it read before, when it recorded them.
    const failedCard = view.cards.find(c => c.cause === 'failed')
    const stoppedSlot = failedCard === undefined ? undefined : slots.find(sl => sl.slot_key === failedCard.hashed)
    const stopped = stoppedSlot === undefined ? null : storedStoppedMeta(stoppedSlot)
    const leftOut = storedLeftOut(view.shown?.left_out_json)
    const scene = {
      // A running or stopped check names what it left out itself: `offTools` below is the last finished run's.
      progress: progress && { ...progress, offTools: runningOff },
      receipt: receiptOf(view.shown, new Set(items.map(i => i.item.key)), skipped, leftOut),
      skippedTool: skipped[0]?.tool ?? null,
      skippedTools: skipped,
      offTools: offToolsOf(view.shown),
      leftOut,
      durationMs: durationOf(view.shown),
      stoppedMeta: stopped && { ...stopped, offTools: offToolsOf(stoppedSlot ?? null) },
    }
    const escalated = new Set(ofToday.filter(i => i.item.escalated === true).map(i => i.item.id))
    const redAt = new Map(items.flatMap(i => (i.item.redAtMs === undefined ? [] : [[i.item.id, i.item.redAtMs] as const])))
    // Today's check found no store: the shown run's picks ask about the shop it read, which may not be the one connected next.
    const storeGone = view.cards.some(c => c.localDate === today && c.cause === 'not_connected')
    const canCards = new Map([...items, ...kept].flatMap(({ item }) => (Object.hasOwn(PROBLEM_KINDS, item.key) ? [[item.id, { kind: item.key as ProblemKey, next: item.next, sources: item.sources }] as const] : [])))
    return { problems, fixed, free, setAside: new Set(asideToday), cards: canCards, itemIds: new Set(items.map(i => i.item.id)), standing: shownStanding(view, today), scene, escalated, redAt, ids: problems.map(p => p.id), zone, newAt, check, picksSlot: storeGone ? null : view.shown?.slot_key ?? null }
  }

  const asideRows = (ids: readonly string[]): Promise<AsideRow[]> => all<AsideRow>(db, stmt(
    'SELECT item_id, reason, asked, why, by, at_ms, rev FROM today_aside WHERE item_id IN (SELECT value FROM json_each(?))', JSON.stringify(ids),
  ))

  /**
   * The newest summary the figures task stored, while it is at most 7 days old (the client turns it
   * amber past a day); null when there is none, or when it is a tool's this build can't describe (`TodaySummaryReadSchema`).
   * A stored summary that doesn't parse throws.
   */
  async function summary(nowMs: number): Promise<TodaySummary | null> {
    const row = await first<{ as_of_ms: number; summary_json: string }>(db, stmt('SELECT as_of_ms, summary_json FROM today_summaries ORDER BY as_of_ms DESC LIMIT 1'))
    if (row === null || nowMs - row.as_of_ms > SUMMARY_SERVED_MS) return null
    return TodaySummaryReadSchema.parse(JSON.parse(row.summary_json))
  }

  return {
    /** Route 57: the cards to show (set aside ones left out) and the records of every card of the shown run. */
    async read(nowMs: number, viewerIsAdmin = false, viewerId: string | null = null): Promise<TodayAnswer> {
      const open = await openFixes(db, nowMs)
      // With no answer from the BrandAgent (it's being replaced, or overloaded) Today still opens, and every fix reads as at
      // work, so it isn't offered to anyone else.
      const busy = await busyOf(open, tasks).catch((err: unknown) => {
        console.error({ event: 'today_fix_state_unread', error: safeError(err) })
        return open.map(f => f.chat_id)
      })
      const s = await shown(nowMs, viewerIsAdmin, open.map(f => ({ ...f, state: fixState(f, busy.includes(f.chat_id), nowMs) })))
      const rows = await asideRows(s.ids)
      const fixed = await closedFixes(db, viewerId, nowMs, kind => s.free.get(kind))
      const covered = new Set(fixed.map(f => f.cardId))
      const byId = new Map(rows.map(r => [r.item_id, r]))
      // A card with an open fix is always listed as today's: one set aside before its fix was started, or yesterday's, too.
      const shownCards = s.problems.filter(p => { const r = byId.get(p.id); return s.fixed.has(p.id) || r === undefined || !hides(r, nowMs, s.zone, s.redAt.get(p.id)) })
      // Beside today's failed or missing check, the shown run's open items are yesterday's: `previous`, not today's cards.
      // Beside a store that isn't connected or a check that's off, they're neither: only the status card is listed.
      const previous = s.standing === 'previous' ? shownCards.filter(p => s.itemIds.has(p.id) && !s.fixed.has(p.id) && !covered.has(p.id)) : []
      const items = s.standing === 'today' ? shownCards : shownCards.filter(p => !s.itemIds.has(p.id) || s.fixed.has(p.id))
      const listed = new Set(shownCards.map(p => p.id))
      // The items a person set aside on the brand's local today (the "All handled" list): the shown run's, and one only its
      // fix still kept here. A status card isn't one.
      const today = s.zone(nowMs).date
      const handled: TodayHandled[] = s.problems.flatMap(p => {
        const r = byId.get(p.id)
        return r !== undefined && !listed.has(p.id) && (s.itemIds.has(p.id) || s.setAside.has(p.id)) && s.zone(r.at_ms).date === today ? [{ item: p, aside: record(r) }] : []
      })
      const [steps, can] = await Promise.all([
        fixSteps(db, open.map(f => f.chat_id), nowMs),
        cansOf({ db, hub: hub?.connections, accounts: hub?.accounts }, new Map([...s.cards].filter(([id]) => listed.has(id))), { id: viewerId, admin: viewerIsAdmin }, nowMs),
      ])
      return {
        items,
        fixes: Object.fromEntries([...s.fixed].map(([id, f]) => [id, viewFix(f, viewerId, fixResult(steps.get(f.chat_id) ?? []))])),
        fixed,
        can,
        aside: Object.fromEntries(rows.map(r => [r.item_id, record(r)])),
        newAt: Object.fromEntries(Object.entries(s.newAt).filter(([id]) => listed.has(id))),
        check: s.check,
        summary: await summary(nowMs),
        escalatedIds: items.filter(p => s.escalated.has(p.id)).map(p => p.id),
        handled,
        previous,
        ...s.scene,
        // The shown run's picks: the newest valid run's, built once at its end; none while today's check found no store.
        picks: s.picksSlot === null ? null : await storedPicks(db, s.picksSlot),
      }
    },

    /**
     * Route 58: one item's set-aside write, its `today.set_aside` audit line and (for a set-aside, not an Undo) its Activity
     * line, in one batch. A set-aside closes the open fix of the item's kind with it, and withdraws the cards still waiting in that fix's task. `rule`: the rule saved with a dismissal, which its Undo removes. `not_found` when the id isn't a card of the shown run or an item Today holds.
     */
    async setAside(w: { id: string; reason: TodayAsideReason | null; asked?: true | undefined; why?: string | undefined; rule?: string | undefined; ifRev: number }, at: At): Promise<Outcome<TodayAside, 'not_found'>> {
      const current = await shown(at.nowMs)
      const known = current.ids.includes(w.id) || (await first<{ one: number }>(db, stmt('SELECT 1 AS one FROM today_items WHERE id = ?', w.id))) !== null
      if (!known) return { refused: 'not_found' }
      const stamp = writeStamp(at.requestId)
      const asked = w.asked ? 1 : 0
      const why = w.why ?? null
      const change = w.ifRev === 0
        ? stmt(
          'INSERT INTO today_aside (item_id, reason, asked, why, by, at_ms, rev, req_id) SELECT ?, ?, ?, ?, ?, ?, 1, ? WHERE NOT EXISTS (SELECT 1 FROM today_aside WHERE item_id = ?)',
          w.id, w.reason, asked, why, at.actorId, at.nowMs, stamp, w.id,
        )
        : stmt('UPDATE today_aside SET reason = ?, asked = ?, why = ?, by = ?, at_ms = ?, rev = rev + 1, req_id = ? WHERE item_id = ? AND rev = ?', w.reason, asked, why, at.actorId, at.nowMs, stamp, w.id, w.ifRev)
      const line = auditInsert(
        { atMs: at.nowMs, actorId: at.actorId, args: { action: 'today.set_aside', itemId: w.id, reason: w.reason }, target: null, requestId: at.requestId },
        { table: 'today_aside', where: 'item_id = ?', params: [w.id], stamp },
      )
      const batch: D1PreparedStatement[] = [prep(change), prep(hook(line))]
      if (w.rule !== undefined) batch.push(prep(tieToAside(w.rule, w.id, stamp, at)))
      if (w.reason === null) batch.push(...await untieWithAside({ db, hook }, w.id, w.ifRev, stamp, at))
      else {
        const [withdraw, withdrawnLine] = withdrawForSetAside(closedByAside(w.id, stamp, at.nowMs), at)
        batch.push(prep(closeForAside(w.id, stamp, at.nowMs)), prep(withdraw), prep(hook(withdrawnLine)))
        const template = w.reason === 'done' ? 'today_done' : w.reason === 'snoozed' ? 'today_snoozed' : 'today_dismissed'
        batch.push(recordActivity(
          db, { template, fields: w.reason === 'done' ? {} : { item: w.id }, actorId: at.actorId, atMs: at.nowMs },
          { source: 'today-aside', key: `${w.id}|${w.ifRev + 1}` },
          { sql: 'EXISTS (SELECT 1 FROM today_aside WHERE item_id = ? AND req_id = ?)', params: [w.id, stamp] },
        ))
      }
      const [result] = await storage('D1', () => db.batch(batch))
      const now = await first<AsideRow>(db, stmt('SELECT item_id, reason, asked, why, by, at_ms, rev FROM today_aside WHERE item_id = ?', w.id))
      if (result.meta.changes > 0 && now) return { ok: record(now) }
      // Nothing matched: the row isn't at `ifRev` (a stale write, or a first write over an existing row).
      return now ? { conflict: record(now) } : { refused: 'not_found' }
    },

    /**
     * Route 179's claim: the item's kind and a task for it, taken together. A stopped fix is started again: the starter's
     * own in the same task, anyone else's closes as replaced and the caller gets a task of their own. An answered one is
     * over once anyone starts the problem again: it closes as replaced, for a new task. The caller's own fix that is at
     * work or waiting answers as it is; someone else's is `taken`. `send`: whether its turn has to go out (again), under
     * `turnKey`, which is new each time the fix is started and the same for two clicks of one start. `not_found` when no
     * item with a rule has that id, or the card was set aside in the same moment. `also` is written with the claim or not at all.
     */
    async startFix(itemId: string, at: At, also: WithClaim = () => []): Promise<{ fix: StartedFix } | { taken: TodayFix } | { refused: 'not_found' }> {
      const kind = await kindOfItem(db, itemId)
      if (kind === null) return { refused: 'not_found' }
      const current = async () => (await openFixes(db, at.nowMs)).find(f => f.kind === kind)
      const own = (f: OpenFix) => f.started_by === at.actorId && f.gone === 0
      const now = async (f: OpenFix): Promise<FixNow> => ({ ...f, state: fixState(f, (await busyOf([f], tasks)).length > 0, at.nowMs) })
      const found = await current()
      const before = found === undefined ? undefined : await now(found)
      const held = before !== undefined && (before.state === 'working' || before.state === 'waiting')
      if (held && !own(before)) return { taken: viewFix(before, at.actorId) }
      if (!held) await runBatch(db, before?.state === 'stopped' && own(before)
        ? [restartStmt(before, at.nowMs), ...also({ id: before.id, kind, chatId: before.chat_id, atMs: at.nowMs })] : claimStmts({ kind, itemId, replaces: before }, at, also))
      const after = await current()
      if (after === undefined) return { refused: 'not_found' }
      if (!own(after)) return { taken: viewFix(await now(after), at.actorId) }
      const send = after.waits_for === null && at.nowMs - after.started_at_ms < STARTING_MS
      return { fix: { kind, chatId: after.chat_id, startedBy: after.started_by, turnKey: turnKeyOf({ id: after.id, atMs: after.started_at_ms }), send, stopped: send && await stopWasSent(db, { kind, itemId }, at.nowMs), restocks: send ? await restocksBefore(db, kind, at.nowMs) : [] } }
    },
  }
}
export type TodayStore = ReturnType<typeof todayStore>
